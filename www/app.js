var K = "taxi2", S = null, tab = 0, pend = -1, meta = null, lastScreenStatus = "", updStatus = "", lastAutoCheck = 0;
var expOpen = false, manOpen = false;
var REPO_SLUG = "__REPO_SLUG__";
var CUR_BUILD = Number("__BUILD_RUN__") || 0;
var CUR_VER_NAME = "__VERSION_NAME__";
var IS_PRIVATE = "__IS_PRIVATE__" === "true";
var UPDATE_TOKEN = "__UPDATE_TOKEN__";
var UPDATE_MANIFEST_URL = "__UPDATE_MANIFEST_URL__";
var SUPABASE_URL = "__SUPABASE_URL__";
var SUPABASE_PUBLISHABLE_KEY = "__SUPABASE_PUBLISHABLE_KEY__";
var VK_APP_ID = "__VK_APP_ID__";
var AUTH_REDIRECT_URL = "taxi2://auth/callback";

var syncStatusMsg = "";
var marketStatsCache = [];
var authMsg = "";
var authBusy = false;
var cloudBackupBusy = false;

var adminNotice = null;
var adminNoticeDismissed = false;
var adminNoticeFetchedOnce = false;
var lastPresenceSentAt = 0;

try { S = JSON.parse(localStorage.getItem(K)); } catch (e) {}
S = S || {};
S.set = Object.assign({
  com: 10, tax: 4, cons: 8, fuel: 60, rent: 0, wear: 3,
  goal: 5000, norm: 700, low: 550, maxidle: 120, overlay: true,
  baseFare: 120, perKm: 22, perMin: 8, city: "Краснодар"
}, S.set || {});
S.o = Array.isArray(S.o) ? S.o : [];
S.exp = Array.isArray(S.exp) ? S.exp : [];
S.ss = S.ss || null;
S.syncQueue = Array.isArray(S.syncQueue) ? S.syncQueue : [];
S.contributorHash = S.contributorHash || ("contrib_" + Math.random().toString(36).slice(2) + "_" + Date.now().toString(36));
S.historyExported = !!S.historyExported;
S.auth = S.auth && typeof S.auth === "object" ? S.auth : null;

var TX = null;
function resolveTaxiPlugin() {
  try {
    var cp = window.Capacitor;
    if (!cp) return null;
    if (cp.Plugins && cp.Plugins.Taxi) return cp.Plugins.Taxi;
    if (typeof cp.registerPlugin === "function") return cp.registerPlugin("Taxi");
  } catch (e) {}
  return null;
}
TX = resolveTaxiPlugin();

function buildBackupSnapshot() {
  return {
    v: 9,
    savedAt: Date.now(),
    set: S.set,
    o: S.o,
    exp: S.exp,
    ss: S.ss || null,
    syncQueue: S.syncQueue,
    contributorHash: S.contributorHash,
    historyExported: !!S.historyExported
  };
}

function persistNativeDb() {
  if (!TX) TX = resolveTaxiPlugin();
  if (!TX || typeof TX.saveDb !== "function") return;
  try {
    var payload = JSON.stringify(Object.assign(buildBackupSnapshot(), {
      auth: S.auth || null
    }));
    TX.saveDb({ json: payload });
  } catch (e) {}
}

function save() {
  try { localStorage.setItem(K, JSON.stringify(S)); } catch (e) {}
  persistNativeDb();
  pushCfg();
  if (S.syncQueue.length && hasSupabaseConfig()) {
    flushMarketQueue();
  }
}

function mergeOrdersFromList(list) {
  if (!Array.isArray(list) || !list.length) return 0;
  var added = 0;
  list.forEach(function (x) {
    if (!x || !(Number(x.sum) > 0) || !x.t) return;
    var exists = S.o.some(function (cur) {
      return (x.id && cur.id && String(x.id) === String(cur.id))
        || (Math.abs(Number(cur.t) - Number(x.t)) < 60000 && Math.abs(Number(cur.sum) - Number(x.sum)) < 0.5);
    });
    if (!exists) { S.o.push(x); added++; }
  });
  if (added > 0) {
    S.o.sort(function (a, b) { return a.t - b.t; });
  }
  return added;
}

function mergeExpensesFromList(list) {
  if (!Array.isArray(list) || !list.length) return 0;
  var added = 0;
  list.forEach(function (exItem) {
    if (!exItem || !(Number(exItem.amount) > 0) || !exItem.t) return;
    var exists = S.exp.some(function (cur) {
      return (exItem.id && cur.id && String(cur.id) === String(exItem.id))
        || (Math.abs(Number(cur.t) - Number(exItem.t)) < 2000 && Math.abs(Number(cur.amount) - Number(exItem.amount)) < 0.01);
    });
    if (!exists) { S.exp.push(exItem); added++; }
  });
  return added;
}

function hydrateFromNativeDb() {
  if (!TX) TX = resolveTaxiPlugin();
  if (!TX || typeof TX.loadDb !== "function") return Promise.resolve();
  return TX.loadDb().then(function (r) {
    if (!r || !r.json) return;
    try {
      var d = JSON.parse(r.json);
      if (!d || typeof d !== "object") return;
      var changed = false;
      if ((!S.o || !S.o.length) && d.set && typeof d.set === "object") {
        S.set = Object.assign({}, S.set, d.set);
        changed = true;
      }
      if (!S.ss && d.ss) { S.ss = d.ss; changed = true; }
      if ((!S.exp || !S.exp.length) && Array.isArray(d.exp) && d.exp.length) {
        S.exp = d.exp.slice();
        changed = true;
      }
      if ((!S.syncQueue || !S.syncQueue.length) && Array.isArray(d.syncQueue) && d.syncQueue.length) {
        S.syncQueue = d.syncQueue.slice();
        changed = true;
      }
      if (d.contributorHash && S.contributorHash.indexOf("contrib_") === 0) {
        S.contributorHash = d.contributorHash;
        changed = true;
      }
      if (typeof d.historyExported === "boolean" && !S.historyExported && d.historyExported) {
        S.historyExported = true;
        changed = true;
      }
      if (!S.auth && d.auth && typeof d.auth === "object") {
        S.auth = d.auth;
        changed = true;
      }
      if (Array.isArray(d.o) && d.o.length) {
        if (mergeOrdersFromList(d.o) > 0) changed = true;
      }
      if (changed) {
        try { localStorage.setItem(K, JSON.stringify(S)); } catch (e) {}
        pushCfg();
        render();
      } else {
        persistNativeDb();
      }
    } catch (e) {}
  }).catch(function () {});
}

function $(i) { return document.getElementById(i); }
function f(n) { return Math.round(Number(n) || 0).toLocaleString("ru-RU") + " ₽"; }
function fExact(n) {
  var v = Number(n) || 0;
  return Math.abs(v % 1) < 0.005
    ? Math.round(v).toLocaleString("ru-RU") + " ₽"
    : v.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " ₽";
}
function p2(n) { return String(n).padStart(2, "0"); }
function day(t) { var d = new Date(t); return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()); }
function esc(x) { return String(x == null ? "" : x).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

function normPayType(val) {
  var s = String(val || "").toLowerCase();
  if (/нал|cash/i.test(s)) return "cash";
  return "card";
}

function expCatLabel(cat) {
  var map = {
    fuel: "Топливо/мойка",
    wash: "Мойка/уборка",
    food: "Еда/дорога",
    fine: "Штраф/парковка",
    other: "Прочее"
  };
  return map[cat] || "Прочее";
}

function calc(o) {
  var s = S.set;
  var sum = Number(o.sum) || 0, km = Number(o.km) || 0, ded = Number(o.ded) || 0, min = Number(o.min) || 0;
  var hasParsedCom = (o.com != null && o.com !== "" && isFinite(Number(o.com)));
  var c = hasParsedCom ? Number(o.com) : sum * (Number(s.com) || 0) / 100;
  var baseAfterCom = o._isNetSum ? sum : Math.max(0, sum - c);
  var t = baseAfterCom * (Number(s.tax) || 0) / 100;
  var fu = km * (Number(s.cons) || 0) / 100 * (Number(s.fuel) || 0);
  var w = km * (Number(s.wear) || 0);
  var net = o._isNetSum ? (sum - t - fu - w) : (sum - c - t - fu - w);

  // Enhanced price breakdown for Yandex Taxi (bundled minimums, surge, tariff classes)
  var tariff = (o.tariff || "").toLowerCase();
  var city = s.city || "Краснодар";

  // Tariff rates per city (minimum included time+km, then per km/min)
  // Source: taxi.yandex.com tariff pages (max prices as of 2026-12-26)
  var tariffRates = {
    // Москва / МО
    "эконом": { base: 199, minInc: 7, kmInc: 2, perKm: 19, perMin: 11 },
    "комфорт": { base: 249, minInc: 7, kmInc: 2, perKm: 25, perMin: 13 },
    "бизнес": { base: 399, minInc: 7, kmInc: 2, perKm: 39, perMin: 19 },
    "премьер": { base: 699, minInc: 10, kmInc: 5, perKm: 55, perMin: 29 },
    "элит": { base: 999, minInc: 10, kmInc: 5, perKm: 79, perMin: 39 },
    "экспресс": { base: 101, minInc: 3, kmInc: 1, perKm: 7, perMin: 5 },

    // Санкт-Петербург
    "эконом-spb": { base: 249, minInc: 7, kmInc: 2, perKm: 22, perMin: 13 },
    "комфорт-spb": { base: 329, minInc: 7, kmInc: 2, perKm: 29, perMin: 15 },
    "бизнес-spb": { base: 499, minInc: 7, kmInc: 2, perKm: 45, perMin: 22 },
    "премьер-spb": { base: 1019, minInc: 10, kmInc: 5, perKm: 41, perMin: 41 },

    // Краснодар - точные данные с официального сайта Yandex Taxi
    "эконом-краснодар": { base: 95, minInc: 2.7, kmInc: 0.9, perKm: 15, perMin: 7 },
    "комфорт-краснодар": { base: 118.75, minInc: 2.7, kmInc: 0.9, perKm: 18.75, perMin: 11 },
    "комфорт+а-краснодар": { base: 148.44, minInc: 2.7, kmInc: 0.9, perKm: 23.44, perMin: 12 },
    "бизнес-краснодар": { base: 280, minInc: 2.7, kmInc: 0.9, perKm: 25, perMin: 12 },
    "премьер-краснодар": { base: 370, minInc: 2.7, kmInc: 0.9, perKm: 36, perMin: 19 },
    "детский-краснодар": { base: 95, minInc: 2.7, kmInc: 0.9, perKm: 15, perMin: 7 },
    "грузовой-краснодар": { base: 704, minInc: 2.7, kmInc: 0.9, perKm: 30, perMin: 19 },
    "экспресс-краснодар": { base: 107, minInc: 3.3, kmInc: 1.1, perKm: 22, perMin: 12 },

    // Примечание: "Комфорт+" в интерфейсе называется "Комфорт+", но в parser.js это "Комфорт+"
    // Мы сохраняем ключ с плюсом для совместимости
    "комфорт+": { base: 148.44, minInc: 2.7, kmInc: 0.9, perKm: 23.44, perMin: 12 },
  };

  // Get tariff config (fallback to default settings)
  var key = tariff + (city === "Санкт-Петербург" ? "-spb" : city === "Краснодар" ? "-краснодар" : "");
  var rate = tariffRates[key] || {
    base: Number(s.baseFare) || 120,
    minInc: 5,
    kmInc: 1,
    perKm: Number(s.perKm) || 22,
    perMin: Number(s.perMin) || 8
  };

  // Calculate estimated price using Yandex logic:
  // Base fare covers minInc minutes + kmInc km
  // Extra time/distance charged at perMin/perKm rates
  var baseTime = Math.min(min, rate.minInc);
  var baseDist = Math.min(km, rate.kmInc);

  var extraTime = Math.max(0, min - rate.minInc);
  var extraDist = Math.max(0, km - rate.kmInc);

  var estimatedPrice = rate.base + (extraTime * rate.perMin) + (extraDist * rate.perKm);

  // Waiting time (if available from order)
  var waitTime = Number(o.wait || 0);
  // Free waiting time varies by city and tariff
  var freeWait = city === "Краснодар" && (tariff === "эконом" || tariff === "детский") ? 3 : 5;
  var waitCost = Math.max(0, waitTime - freeWait) * rate.perMin;

  // Surge multiplier (if available from order or screen)
  var surge = Number(o.surge || 1.0);

  // Phone order surcharge (up to 3%)
  var phoneSurcharge = o.pay && /^по телефону/i.test(o.pay) ? 0.03 : 0;

  // Extras: door-to-door, stops, pet/child seat, ski/snowboard
  var extras = 0;
  if (o.from && o.to && /Дверь/i.test(o.from + " " + o.to)) extras += 48;
  if (o.from && o.to && /Стоп/i.test(o.from + " " + o.to)) extras += 24;
  if (o.tariff && /Детский/i.test(o.tariff)) {
    // Детское кресло: 60-140₽ в зависимости от тарифа
    if (tariff.includes("бизнес")) extras += 140;
    else if (tariff.includes("премьер")) extras += 100;
    else if (tariff.includes("детский")) extras += 60;
    else extras += 100; // default
  }
  if (o.tariff && /Питомец/i.test(o.tariff)) extras += 100;
  if (o.tariff && /Лыж|Сноуборд/i.test(o.tariff)) extras += 100;

  var totalEstimated = Math.round((estimatedPrice + waitCost + extras) * (1 + phoneSurcharge) * surge);

  return {
    c: c,
    t: t,
    fu: fu,
    w: w,
    d: ded,
    net: net,
    estimatedPrice: estimatedPrice,
    waitCost: waitCost,
    surge: surge,
    phoneSurcharge: phoneSurcharge,
    extras: extras,
    totalEstimated: totalEstimated,
    rate: rate
  };
}

function dayExpenses(ds) {
  return (S.exp || []).filter(function (x) { return x && x.t && day(x.t) === ds; });
}

function stats(list) {
  var a = { n: list.length, sum: 0, cashSum: 0, cardSum: 0, net: 0, c: 0, t: 0, fu: 0, w: 0, d: 0, km: 0, r: 0, extraExp: 0, cashExp: 0, cardExp: 0 };
  list.forEach(function (o) {
    var k = calc(o);
    var s = Number(o.sum) || 0;
    a.sum += s;
    if (normPayType(o.pay) === "cash") a.cashSum += s;
    else a.cardSum += s;
    a.km += Number(o.km) || 0;
    a.net += k.net;
    a.c += k.c;
    a.t += k.t;
    a.fu += k.fu;
    a.w += k.w;
    a.d += k.d;
  });
  return a;
}

function dayList(ds) { return S.o.filter(function (x) { return x.t && day(x.t) === ds; }); }

function dayStats(ds) {
  var a = stats(dayList(ds));
  var exList = dayExpenses(ds);
  exList.forEach(function (e) {
    var amt = Number(e.amount) || 0;
    a.extraExp += amt;
    if (normPayType(e.pay) === "cash") a.cashExp += amt;
    else a.cardExp += amt;
  });
  if (a.n || a.extraExp > 0) {
    a.r = Number(S.set.rent) || 0;
    a.net = a.net - a.r - a.extraExp;
  }
  a.cashInHand = a.cashSum - a.cashExp;
  return a;
}

function row(l, v, cl) { return '<div class="r"><span>' + l + '</span><span class="' + (cl || "") + '">' + v + '</span></div>'; }

function isIntercityText(txt) {
  return /(?:автодорог[а-я]*|трасс[а-я]*|\bкм\b|шоссе|станиц[а-я]*|пос[её]лок|хутор|аул|республика\s+адыгея)/i.test(String(txt || ""));
}

function buildPriceHistory() {
  var items = [];
  S.o.forEach(function (o) {
    if (o.pre) return;
    var sum = Number(o.sum) || 0;
    if (!(sum >= 50)) return;
    var km = Number(o.km) || 0;
    var mins = Number(o.min) || 0;
    var hr = o.t ? new Date(Number(o.t)).getHours() : 12;
    items.push({
      sum: Math.round(sum),
      km: Number(km.toFixed(1)),
      min: Math.round(mins),
      tariff: String(o.tariff || "").toLowerCase(),
      hour: hr,
      intercity: isIntercityText((o.from || "") + " " + (o.to || ""))
    });
  });
  return items.slice(-300);
}

function cfgJson() {
  var s = S.set;
  return JSON.stringify({
    on: !!s.overlay,
    baseFare: Number(s.baseFare) || 120,
    perKm: Number(s.perKm) || 22,
    perMin: Number(s.perMin) || 8,
    orders: buildPriceHistory()
  });
}

function pushCfg() {
  if (!TX) TX = resolveTaxiPlugin();
  if (TX) try { TX.saveConfig({ json: cfgJson() }); } catch (e) {}
}

function cleanSupabaseUrl() {
  var u = String(SUPABASE_URL || "").trim();
  if (!u || u.indexOf("__") === 0) return "";
  u = u.replace(/\/+$/, "");
  u = u.replace(/\/rest\/v1(?:\/.*)?$/i, "");
  return u.replace(/\/+$/, "");
}

function hasSupabaseConfig() {
  return !!(
    cleanSupabaseUrl() &&
    SUPABASE_PUBLISHABLE_KEY && SUPABASE_PUBLISHABLE_KEY.indexOf("__") !== 0
  );
}

async function heartbeatPresence(force) {
  if (!hasSupabaseConfig() || !S.contributorHash) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  var now = Date.now();
  if (!force && (now - lastPresenceSentAt) < 60 * 1000) return;
  lastPresenceSentAt = now;

  var baseUrl = cleanSupabaseUrl();
  var url = baseUrl + "/rest/v1/app_presence?on_conflict=contributor_hash";
  var nowIso = new Date(now).toISOString();
  try {
    await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": SUPABASE_PUBLISHABLE_KEY,
        "Authorization": "Bearer " + SUPABASE_PUBLISHABLE_KEY,
        "Prefer": "resolution=merge-duplicates,return=minimal"
      },
      body: JSON.stringify([{
        contributor_hash: S.contributorHash,
        last_seen: nowIso
      }])
    });
  } catch (e) {}
}

function dismissAdminNotice() {
  adminNoticeDismissed = true;
  renderAdminNotice();
}

function renderAdminNotice() {
  var host = $("adminNoticeBox");
  if (!host) {
    var v = $("v");
    if (!v || !v.parentNode) return;
    host = document.createElement("div");
    host.id = "adminNoticeBox";
    v.parentNode.insertBefore(host, v);
  }
  if (adminNoticeDismissed || !adminNotice || !adminNotice.enabled) {
    host.innerHTML = "";
    return;
  }
  var txt = String(adminNotice.message || "").trim();
  if (!txt) {
    host.innerHTML = "";
    return;
  }
  var ttl = String(adminNotice.title || "Сообщение от администратора").trim() || "Сообщение от администратора";
  host.innerHTML = '<div class="c" style="border:1px solid rgba(255,200,70,.45);background:rgba(255,200,70,.08);margin-bottom:10px">'
    + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px">'
    + '<h2 style="margin:0">' + esc(ttl) + '</h2>'
    + '<button type="button" class="x" onclick="dismissAdminNotice()">Закрыть</button>'
    + '</div>'
    + '<div style="line-height:1.45;white-space:pre-line">' + esc(txt) + '</div>'
    + '</div>';
}

async function initAdminNoticeOnce() {
  if (adminNoticeFetchedOnce) {
    renderAdminNotice();
    return;
  }
  adminNoticeFetchedOnce = true;
  if (!hasSupabaseConfig()) return;
  var baseUrl = cleanSupabaseUrl();
  var url = baseUrl + "/rest/v1/app_notice?id=eq.1&select=enabled,title,message&limit=1";
  try {
    var resp = await fetch(url, {
      headers: {
        "apikey": SUPABASE_PUBLISHABLE_KEY,
        "Authorization": "Bearer " + SUPABASE_PUBLISHABLE_KEY
      },
      cache: "no-store"
    });
    if (!resp.ok) return;
    var rows = await resp.json().catch(function () { return []; });
    if (Array.isArray(rows) && rows.length) {
      adminNotice = rows[0];
      renderAdminNotice();
    }
  } catch (e) {}
}

function setAuthStatus(txt) {
  authMsg = txt;
  var el = $("authSt");
  if (el) el.textContent = txt;
}

function getUserBearerToken() {
  if (!S.auth || !S.auth.accessToken) return "";
  return String(S.auth.accessToken).trim();
}

async function refreshUserSessionIfNeeded() {
  if (!S.auth || !S.auth.refreshToken || !hasSupabaseConfig()) return false;
  var baseUrl = cleanSupabaseUrl();
  try {
    var resp = await fetch(baseUrl + "/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": SUPABASE_PUBLISHABLE_KEY,
        "Authorization": "Bearer " + SUPABASE_PUBLISHABLE_KEY
      },
      body: JSON.stringify({ refresh_token: S.auth.refreshToken })
    });
    if (!resp.ok) return false;
    var data = await resp.json().catch(function () { return null; });
    if (data && data.access_token) {
      applyAuthSession(data, S.auth.provider || "email");
      return true;
    }
  } catch (e) {}
  return false;
}

async function backupToCloud() {
  if (cloudBackupBusy) return;
  if (!hasSupabaseConfig()) {
    setAuthStatus("Ключи Supabase не подставлены в сборку.");
    return;
  }
  var token = getUserBearerToken();
  if (!token || !(S.auth && S.auth.userId)) {
    setAuthStatus("Сначала войдите по e-mail и паролю, чтобы сохранить бэкап в облаке.");
    return;
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    setAuthStatus("Нет сети — облачный бэкап недоступен.");
    return;
  }

  cloudBackupBusy = true;
  setAuthStatus("Сохраняю базу и настройки в облако…");
  var baseUrl = cleanSupabaseUrl();
  var endpoint = baseUrl + "/rest/v1/user_backups?on_conflict=user_id";
  var snap = buildBackupSnapshot();
  var bodyObj = {
    user_id: S.auth.userId,
    payload: snap,
    updated_at: new Date().toISOString()
  };

  try {
    var resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": SUPABASE_PUBLISHABLE_KEY,
        "Authorization": "Bearer " + token,
        "Prefer": "resolution=merge-duplicates,return=minimal"
      },
      body: JSON.stringify(bodyObj)
    });
    if (resp.status === 401 && await refreshUserSessionIfNeeded()) {
      token = getUserBearerToken();
      resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SUPABASE_PUBLISHABLE_KEY,
          "Authorization": "Bearer " + token,
          "Prefer": "resolution=merge-duplicates,return=minimal"
        },
        body: JSON.stringify(bodyObj)
      });
    }
    if (!resp.ok) {
      var errTxt = await resp.text().catch(function () { return ""; });
      throw new Error("HTTP " + resp.status + (errTxt ? " (" + errTxt.slice(0, 120) + ")" : ""));
    }
    setAuthStatus("Облачный бэкап сохранён ✅ (заказов: " + S.o.length + ", расходов: " + S.exp.length + ")");
  } catch (err) {
    setAuthStatus("Ошибка облачного бэкапа: " + (err && err.message || err));
  } finally {
    cloudBackupBusy = false;
  }
}

async function restoreFromCloud() {
  if (cloudBackupBusy) return;
  if (!hasSupabaseConfig()) {
    setAuthStatus("Ключи Supabase не подставлены в сборку.");
    return;
  }
  var token = getUserBearerToken();
  if (!token || !(S.auth && S.auth.userId)) {
    setAuthStatus("Сначала войдите по e-mail и паролю, чтобы восстановить бэкап.");
    return;
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    setAuthStatus("Нет сети — восстановление из облака недоступно.");
    return;
  }

  cloudBackupBusy = true;
  setAuthStatus("Загружаю бэкап из облака…");
  var baseUrl = cleanSupabaseUrl();
  var url = baseUrl + "/rest/v1/user_backups?user_id=eq." + encodeURIComponent(S.auth.userId) + "&select=payload,updated_at&limit=1";

  try {
    var resp = await fetch(url, {
      headers: {
        "apikey": SUPABASE_PUBLISHABLE_KEY,
        "Authorization": "Bearer " + token
      },
      cache: "no-store"
    });
    if (resp.status === 401 && await refreshUserSessionIfNeeded()) {
      token = getUserBearerToken();
      url = baseUrl + "/rest/v1/user_backups?user_id=eq." + encodeURIComponent(S.auth.userId) + "&select=payload,updated_at&limit=1";
      resp = await fetch(url, {
        headers: {
          "apikey": SUPABASE_PUBLISHABLE_KEY,
          "Authorization": "Bearer " + token
        },
        cache: "no-store"
      });
    }
    if (!resp.ok) {
      var errTxt = await resp.text().catch(function () { return ""; });
      throw new Error("HTTP " + resp.status + (errTxt ? " (" + errTxt.slice(0, 120) + ")" : ""));
    }
    var rows = await resp.json().catch(function () { return []; });
    if (!Array.isArray(rows) || !rows.length || !rows[0].payload) {
      setAuthStatus("В облаке пока нет сохранённого бэкапа для этого аккаунта.");
      return;
    }
    var d = rows[0].payload;
    if (d.set && typeof d.set === "object") {
      S.set = Object.assign({}, S.set, d.set);
    }
    if (!S.ss && d.ss) {
      S.ss = d.ss;
    }
    if (typeof d.historyExported === "boolean" && d.historyExported) {
      S.historyExported = true;
    }
    var addedOrders = Array.isArray(d.o) ? mergeOrdersFromList(d.o) : 0;
    var addedExp = Array.isArray(d.exp) ? mergeExpensesFromList(d.exp) : 0;
    save();
    render();
    setAuthStatus("Восстановлено из облака ✅ (новых заказов: " + addedOrders + ", расходов: " + addedExp + ")");
  } catch (err) {
    setAuthStatus("Ошибка восстановления: " + (err && err.message || err));
  } finally {
    cloudBackupBusy = false;
  }
}

function applyAuthSession(sessionData, providerLabel) {
  if (!sessionData) return;
  var user = sessionData.user || {};
  S.auth = {
    provider: providerLabel || (user.app_metadata && user.app_metadata.provider) || "email",
    userId: user.id || (S.auth && S.auth.userId) || "",
    email: user.email || (S.auth && S.auth.email) || "",
    accessToken: sessionData.access_token || "",
    refreshToken: sessionData.refresh_token || "",
    linkedContributorHash: S.contributorHash,
    signedInAt: Date.now()
  };
  save();
  if (tab === 4) render();
}

function parseAuthUrlFragment(rawUrl) {
  if (!rawUrl) return false;
  var str = String(rawUrl);
  var hashPart = str.indexOf("#") >= 0 ? str.split("#")[1] : "";
  var queryPart = str.indexOf("?") >= 0 ? str.split("?")[1].split("#")[0] : "";
  var params = new URLSearchParams(hashPart || queryPart || "");
  var accessToken = params.get("access_token");
  var refreshToken = params.get("refresh_token") || "";
  if (!accessToken) return false;
  var baseUrl = cleanSupabaseUrl();
  if (!baseUrl) {
    applyAuthSession({ access_token: accessToken, refresh_token: refreshToken }, "email");
    setAuthStatus("Вход выполнен.");
    return true;
  }
  fetch(baseUrl + "/auth/v1/user", {
    headers: {
      "apikey": SUPABASE_PUBLISHABLE_KEY,
      "Authorization": "Bearer " + accessToken
    }
  }).then(function (r) { return r.ok ? r.json() : null; }).then(function (u) {
    applyAuthSession({ access_token: accessToken, refresh_token: refreshToken, user: u || {} }, "email");
    setAuthStatus("Аккаунт привязан. Локальные заказы и база сохранены.");
  }).catch(function () {
    applyAuthSession({ access_token: accessToken, refresh_token: refreshToken }, "email");
    setAuthStatus("Вход выполнен.");
  });
  return true;
}

function initAuthDeepLinkListener() {
  parseAuthUrlFragment(window.location.href || "");
  window.addEventListener("hashchange", function () {
    parseAuthUrlFragment(window.location.href || "");
  });
  try {
    var capApp = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    if (capApp && typeof capApp.addListener === "function") {
      capApp.addListener("appUrlOpen", function (event) {
        if (event && event.url) parseAuthUrlFragment(event.url);
      });
    }
  } catch (e) {}
}

async function emailAuth(mode) {
  if (authBusy) return;
  if (!hasSupabaseConfig()) {
    setAuthStatus("Ключи Supabase не подставлены в сборку.");
    return;
  }
  var emailEl = $("authEmail");
  var passEl = $("authPass");
  var email = emailEl ? String(emailEl.value || "").trim() : "";
  var password = passEl ? String(passEl.value || "") : "";
  if (!email || !password) {
    setAuthStatus("Введите e-mail и пароль.");
    return;
  }
  if (password.length < 6) {
    setAuthStatus("Пароль должен быть не короче 6 символов.");
    return;
  }

  authBusy = true;
  setAuthStatus(mode === "signup" ? "Создаю аккаунт…" : "Выполняю вход…");
  var baseUrl = cleanSupabaseUrl();
  var endpoint = mode === "signup"
    ? (baseUrl + "/auth/v1/signup")
    : (baseUrl + "/auth/v1/token?grant_type=password");

  try {
    var resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": SUPABASE_PUBLISHABLE_KEY,
        "Authorization": "Bearer " + SUPABASE_PUBLISHABLE_KEY
      },
      body: JSON.stringify({ email: email, password: password })
    });
    var data = await resp.json().catch(function () { return {}; });
    if (!resp.ok) {
      throw new Error(data.msg || data.error_description || data.message || ("HTTP " + resp.status));
    }
    if (data && data.access_token) {
      applyAuthSession(data, "email");
      setAuthStatus(mode === "signup"
        ? "Аккаунт создан и привязан к вашим данным ✅"
        : "Вход выполнен, данные сохранены в аккаунте ✅");
    } else if (mode === "signup") {
      setAuthStatus("Аккаунт создан. Проверьте почту для подтверждения (если включено в Supabase) и войдите.");
    } else {
      setAuthStatus("Не удалось получить сессию.");
    }
  } catch (err) {
    setAuthStatus("Ошибка входа: " + (err && err.message || err));
  } finally {
    authBusy = false;
  }
}

function signOutAccount() {
  var oldHash = S.contributorHash;
  S.auth = null;
  S.contributorHash = oldHash;
  save();
  setAuthStatus("Вы вышли из аккаунта. Локальные заказы и оффлайн-режим сохранены.");
  render();
}

function authCard() {
  var warnHtml = '<div class="mu" style="margin-bottom:8px;line-height:1.4">'
    + 'Вход необязателен: без аккаунта приложение работает оффлайн, но при смене телефона без бэкапа история не перенесётся. При входе можно сохранять и восстанавливать заказы, расходы и настройки в облаке.'
    + '</div>';

  if (S.auth && (S.auth.email || S.auth.userId)) {
    var who = esc(S.auth.email || ("ID: " + String(S.auth.userId).slice(0, 8) + "…"));
    var prov = esc(String(S.auth.provider || "account").toUpperCase());
    return '<div class="c"><h2>Аккаунт и облачный бэкап</h2>'
      + '<div class="r"><span>Статус</span><span class="ok">Вошёл (' + prov + ')</span></div>'
      + '<div class="r"><span>Профиль</span><span>' + who + '</span></div>'
      + '<div class="g2" style="margin-top:8px"><button class="b s" style="margin:0" onclick="backupToCloud()">☁️ Сохранить в облако</button>'
      + '<button class="b s" style="margin:0" onclick="restoreFromCloud()">📥 Восстановить</button></div>'
      + '<div id="authSt" class="mu" style="margin-top:6px">' + esc(authMsg || "Данные защищены аккаунтом") + '</div>'
      + '<button class="b s" onclick="signOutAccount()">Выйти из аккаунта</button></div>';
  }

  return '<div class="c"><h2>Аккаунт (по желанию)</h2>'
    + warnHtml
    + '<div class="g2"><label>E-mail<input id="authEmail" type="email" inputmode="email" placeholder="driver@mail.ru"></label>'
    + '<label>Пароль<input id="authPass" type="password" placeholder="минимум 6 символов"></label></div>'
    + '<div class="g2" style="margin-top:8px"><button class="b s" style="margin:0" onclick="emailAuth(\'signin\')">Войти по e-mail</button>'
    + '<button class="b s" style="margin:0" onclick="emailAuth(\'signup\')">Создать аккаунт</button></div>'
    + '<div id="authSt" class="mu" style="margin-top:6px">' + esc(authMsg || "Работает анонимный оффлайн-режим") + '</div></div>';
}

function makeOrderUid(o) {
  if (o && o.id) return String(o.id);
  return "ord_" + String(o.t || Date.now()) + "_" + String(Math.round((Number(o.sum) || 0) * 100));
}

function enqueueMarketOrder(o, overwrite) {
  if (!o || !(Number(o.sum) >= 50) || o.pre) return;
  var dt = new Date(Number(o.t) || Date.now());
  var rawMin = Number(o.min);
  var kmVal = Number(o.km) || 0;
  var durMin = rawMin > 0 ? Math.round(rawMin) : Math.max(1, Math.round(kmVal * 2.5) || 1);
  if (durMin < 1) durMin = 1;
  if (durMin > 480) durMin = 480;

  var payload = {
    contributor_hash: S.contributorHash,
    client_order_uid: makeOrderUid(o),
    city: (S.set && S.set.city) ? String(S.set.city) : "Краснодар",
    tariff: o.tariff ? String(o.tariff) : "базовый",
    distance_km: kmVal,
    duration_min: durMin,
    gross_price: Number(o.sum) || 0,
    surge: Number(o.surge) || 1,
    order_hour: dt.getHours(),
    day_of_week: dt.getDay(),
    created_at: dt.toISOString()
  };
  var idx = S.syncQueue.findIndex(function (item) {
    return item && item.client_order_uid === payload.client_order_uid;
  });
  if (idx === -1) {
    S.syncQueue.push(payload);
  } else if (overwrite) {
    S.syncQueue[idx] = payload;
  } else {
    return;
  }
  try { localStorage.setItem(K, JSON.stringify(S)); } catch (e) {}
  persistNativeDb();
}

function setSyncUiStatus(txt) {
  syncStatusMsg = txt;
  var el = $("sbSyncSt");
  if (el) el.textContent = txt;
}

async function flushMarketQueue() {
  var baseUrl = cleanSupabaseUrl();
  if (!baseUrl || !(SUPABASE_PUBLISHABLE_KEY && SUPABASE_PUBLISHABLE_KEY.indexOf("__") !== 0)) {
    setSyncUiStatus("Ключи Supabase ещё не подставлены в сборку (в очереди: " + S.syncQueue.length + ").");
    return;
  }
  if (!S.syncQueue.length) {
    setSyncUiStatus("Очередь пуста — все заказы синхронизированы.");
    await fetchMarketStats();
    return;
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    setSyncUiStatus("Нет сети — в очереди на отправку: " + S.syncQueue.length);
    return;
  }

  var totalSent = 0;
  while (S.syncQueue.length > 0) {
    var batch = S.syncQueue.slice(0, 25);
    var endpoint = baseUrl + "/rest/v1/market_orders?on_conflict=contributor_hash,client_order_uid";
    try {
      var resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SUPABASE_PUBLISHABLE_KEY,
          "Authorization": "Bearer " + SUPABASE_PUBLISHABLE_KEY,
          "Prefer": "resolution=ignore-duplicates,return=minimal"
        },
        body: JSON.stringify(batch)
      });
      if (!resp.ok) {
        var errTxt = await resp.text().catch(function () { return ""; });
        throw new Error("HTTP " + resp.status + (errTxt ? " (" + errTxt.slice(0, 140) + ")" : ""));
      }
      var sentUids = {};
      batch.forEach(function (x) { sentUids[x.client_order_uid] = 1; });
      S.syncQueue = S.syncQueue.filter(function (x) { return !sentUids[x.client_order_uid]; });
      totalSent += batch.length;
      try { localStorage.setItem(K, JSON.stringify(S)); } catch (e) {}
      persistNativeDb();
    } catch (e) {
      setSyncUiStatus("Офлайн / пауза отправки (" + (e && e.message || e) + "). В очереди: " + S.syncQueue.length);
      return;
    }
  }

  setSyncUiStatus("Синхронизировано с market_orders (отправлено записей: " + totalSent + "). В очереди: 0");
  await fetchMarketStats();
}

async function fetchMarketStats() {
  var baseUrl = cleanSupabaseUrl();
  if (!baseUrl || !(SUPABASE_PUBLISHABLE_KEY && SUPABASE_PUBLISHABLE_KEY.indexOf("__") !== 0)) return;
  var url = baseUrl + "/rest/v1/market_stats?select=city,tariff,order_hour,sample_count,avg_rub_per_km,avg_rub_per_min,avg_price&limit=50";
  try {
    var resp = await fetch(url, {
      headers: {
        "apikey": SUPABASE_PUBLISHABLE_KEY,
        "Authorization": "Bearer " + SUPABASE_PUBLISHABLE_KEY
      },
      cache: "no-store"
    });
    if (!resp.ok) return;
    var rows = await resp.json();
    if (Array.isArray(rows)) {
      marketStatsCache = rows;
      if (tab === 2) render();
    }
  } catch (e) {}
}

async function syncNowForce() {
  if (!hasSupabaseConfig()) {
    setSyncUiStatus("Ключи Supabase не подставлены в сборку (в очереди: " + S.syncQueue.length + ").");
    return;
  }
  setSyncUiStatus("Синхронизирую… (в очереди: " + S.syncQueue.length + ")");
  await flushMarketQueue();
  await fetchMarketStats();
  if (S.syncQueue.length === 0 && !marketStatsCache.length && syncStatusMsg.indexOf("Офлайн") === -1) {
    setSyncUiStatus("Очередь пуста, но market_stats пока вернул 0 строк.");
  }
}

function getEligibleHistoryCount() {
  return (S.o || []).filter(function (o) {
    return o && !o.pre && Number(o.sum) >= 50 && o.t;
  }).length;
}

async function exportOldOrdersOnce() {
  if (!hasSupabaseConfig()) {
    setSyncUiStatus("Ключи Supabase не подставлены в сборку.");
    return;
  }
  var eligible = (S.o || []).filter(function (o) {
    return o && !o.pre && Number(o.sum) >= 50 && o.t;
  });
  if (!eligible.length) {
    setSyncUiStatus("В локальной базе нет прошлых заказов для выгрузки.");
    return;
  }
  if (S.historyExported) {
    var okRepeat = confirm("Архив прошлых заказов (" + eligible.length + " шт.) уже выгружался ранее. Выгрузить ещё раз (дубликаты база проигнорирует)?");
    if (!okRepeat) return;
  } else {
    var okFirst = confirm("Выгрузить в общую базу старые заказы (" + eligible.length + " шт.) один раз, чтобы обучить модель цен?");
    if (!okFirst) return;
  }

  var beforeQ = S.syncQueue.length;
  eligible.forEach(function (ord) {
    enqueueMarketOrder(ord, true);
  });
  S.historyExported = true;
  try { localStorage.setItem(K, JSON.stringify(S)); } catch (e) {}
  persistNativeDb();

  var addedToQ = S.syncQueue.length - beforeQ;
  setSyncUiStatus("Поставлено из архива: " + addedToQ + " (всего в очереди: " + S.syncQueue.length + "). Отправляю…");
  await flushMarketQueue();
  render();
}

function setUpdMsg(msg) {
  updStatus = msg;
  var el = $("updSt");
  if (el) el.textContent = msg;
}

async function checkAndUpdate(silent) {
  // Skip auto-update for store flavor (RuStore compliance)
  if (IS_PRIVATE === "true") {
    if (!silent) setUpdMsg("Автообновление отключено для RuStore-сборки.");
    return;
  }

  var now = Date.now();
  if (silent && (now - lastAutoCheck) < 15 * 60 * 1000) return;
  if (silent) lastAutoCheck = now;

  if (!REPO_SLUG || REPO_SLUG.indexOf("__") === 0) {
    if (!silent) setUpdMsg("Репозиторий не задан в сборке.");
    return;
  }

  if (!silent) setUpdMsg("Проверяю релиз latest…");
  try {
    var headers = { "Accept": "application/vnd.github+json" };
    var hasToken = !!(UPDATE_TOKEN && UPDATE_TOKEN.indexOf("__") !== 0);
    if (hasToken) headers["Authorization"] = "Bearer " + UPDATE_TOKEN;

    var resp = await fetch("https://api.github.com/repos/" + REPO_SLUG + "/releases/latest", { headers: headers, cache: "no-store" });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    var rel = await resp.json();
    var assets = Array.isArray(rel.assets) ? rel.assets : [];
    var apkAsset = assets.find(function (a) { return a && a.name && /\.apk$/i.test(a.name); }) || assets[0];
    var dlUrl = (apkAsset && (hasToken ? (apkAsset.url || apkAsset.browser_download_url) : (apkAsset.browser_download_url || apkAsset.url)))
      || ("https://github.com/" + REPO_SLUG + "/releases/latest/download/taxi.apk");

    var remoteCode = 0;
    var notesText = String(rel.body || "");
    var mCode = notesText.match(/versionCode[:\s=]+(\d+)/i);
    if (mCode) remoteCode = Number(mCode[1]);
    if (!remoteCode) {
      var title = String(rel.name || rel.tag_name || "");
      var mBuild = title.match(/code\s*(\d+)|build\s*(\d+)/i);
      if (mBuild) remoteCode = Number(mBuild[1] || mBuild[2]);
    }

    if (CUR_BUILD > 0 && remoteCode > 0 && remoteCode <= CUR_BUILD) {
      if (!silent) setUpdMsg("Установлена актуальная версия (" + (CUR_VER_NAME || "build " + CUR_BUILD) + ", code " + CUR_BUILD + ").");
      return;
    }

    if (!TX) TX = resolveTaxiPlugin();
    if (!TX || typeof TX.downloadAndInstall !== "function") return;
    setUpdMsg("Скачиваю обновление" + (remoteCode ? " (code " + remoteCode + ")" : "") + "…");
    var r2 = await TX.downloadAndInstall({ url: dlUrl, fileName: "taxi.apk", token: hasToken ? UPDATE_TOKEN : "" });
    setUpdMsg("Запущен установщик (" + (r2 && r2.bytes ? Math.round(r2.bytes / 1024) + " КБ" : "готово") + ")");
  } catch (err) {
    if (!silent) setUpdMsg("Ошибка обновления: " + (err && err.message || err));
  }
}

function updCard() {
  var verLine = (CUR_VER_NAME && CUR_VER_NAME.indexOf("__") !== 0 ? "Версия " + CUR_VER_NAME : "Сборка")
    + (CUR_BUILD ? " (code " + CUR_BUILD + ")" : "");
  return '<div class="c"><h2>Обновление приложения</h2>'
    + '<div id="updSt" class="mu">' + (updStatus || (verLine + " · автопроверка при входе")) + '</div>'
    + '<button class="b s" onclick="checkAndUpdate(false)">Проверить и обновить сейчас</button></div>';
}

function ovCard() {
  if (!TX) TX = resolveTaxiPlugin();
  if (!TX) return '<div class="c"><h2>Плашка цены на экране Яндекса</h2><div class="mu">Мост к плагину Taxi не найден.</div></div>';
  return '<div class="c"><h2>Плашка цены на экране Яндекса</h2><div id="ov" class="mu">Проверяю…</div>'
    + '<button class="b s" onclick="importDumps(true)">Забрать данные с экрана Яндекса сейчас</button>'
    + '<button class="b s" onclick="ovToggle()">' + (S.set.overlay ? 'Скрывать плашку' : 'Постоянная плашка в Яндексе') + '</button>'
    + '<button class="b s" onclick="TX.openSettings()">Открыть специальные возможности</button>'
    + '<button class="b s" onclick="ovDump()">Показать, что видит служба на экране</button><div id="dp" style="margin-top:8px"></div>'
    + '<div class="mu" style="margin-top:8px">Виджет перетаскивается пальцем, показывает итоговую цену без разбивки надбавок и сохраняет расчёт по принятому заказу.</div></div>';
}

function ovStatus() {
  if (!TX) TX = resolveTaxiPlugin();
  if (!TX) return;
  TX.status().then(function (r) {
    var e = $("ov");
    if (e) e.innerHTML = (r.enabled ? 'Служба чтения экрана включена ✅' : 'Служба выключена. Включите «Такси доход» в специальных возможностях. Если пункт неактивен: Настройки → Приложения → Такси доход → ⋮ → «Разрешить ограниченные настройки».') + (r.pkgs ? '<br>Видны приложения: ' + esc(r.pkgs) : '');
  }).catch(function () {});
}

function ovToggle() { S.set.overlay = !S.set.overlay; save(); render(); }

function ovDump() {
  if (!TX) TX = resolveTaxiPlugin();
  if (!TX) return;
  TX.status().then(function (r) {
    var e = $("dp");
    if (!e) return;
    e.innerHTML = '<textarea id="dt" rows="10"></textarea>';
    $("dt").value = "Последняя цена: " + (r.last || "нет") + "\n\nПоследний экран Яндекса:\n" + (r.dump || "пока ничего не видно, откройте Яндекс Про");
    try { navigator.clipboard.writeText($("dt").value); } catch (x) {}
  });
}

function importDumps(manual) {
  if (!TX) TX = resolveTaxiPlugin();
  if (!TX) return Promise.resolve();
  return TX.takeDumps().then(function (r) {
    var q = [];
    try { q = JSON.parse(r.json); } catch (e) {}
    if (!Array.isArray(q) || !q.length) {
      if (manual) {
        lastScreenStatus = "Новых экранов заказа в очереди службы пока нет.";
        var sc = $("sc"); if (sc) sc.textContent = lastScreenStatus;
      }
      return;
    }
    var totalInQ = q.length;
    var parsed = [];
    var junkCount = 0;
    q.forEach(function (x) {
      var p = parseOrder(x.text || "");
      p._ts = Number(x.ts) || Date.now();
      if (p._junk) junkCount++;
      else parsed.push(p);
    });
    if (!parsed.length) {
      if (manual) {
        lastScreenStatus = "Экранов в очереди: " + totalInQ + " (пропущено как служебные/списки: " + junkCount + ").";
        var sc = $("sc"); if (sc) sc.textContent = lastScreenStatus;
      }
      return;
    }
    batchAdd(groupP(parsed), !manual, totalInQ, junkCount);
  }).catch(function () {});
}

document.addEventListener("visibilitychange", function () {
  if (!document.hidden) {
    hydrateFromNativeDb();
    importDumps(false);
    flushMarketQueue();
    heartbeatPresence(false);
    setTimeout(function () { checkAndUpdate(true); }, 1500);
  }
});
window.addEventListener("online", function () {
  flushMarketQueue();
  heartbeatPresence(false);
});
setInterval(function () {
  if (!document.hidden) {
    if (!TX) TX = resolveTaxiPlugin();
    if (TX) importDumps(false);
    heartbeatPresence(false);
  }
}, 3000);

var MM = new Map();
function metrics() {
  MM = new Map();
  var l = S.o.filter(function (o) { return !o.pre && o.t; }).sort(function (a, b) { return a.t - b.t; });
  var mx = (Number(S.set.maxidle) || 120) * 60000;
  l.forEach(function (o, i) {
    var n = l[i + 1], k = calc(o), idle = null;
    if (n) {
      var g = (n.min ? n.t - n.min * 60000 : n.t) - o.t;
      if (g >= 0 && g <= mx) idle = Math.round(g / 60000);
    }
    var hr = (Number(o.min) > 0) ? ((Number(o.min) + (idle || 0)) / 60) : 0;
    MM.set(o, { net: k.net, idle: idle, hrs: hr, rate: hr > 0 ? k.net / hr : null, st: o.t - ((Number(o.min) || 0) * 60000) });
  });
  return l;
}

function vd(r) { return r == null ? "mu" : r >= S.set.norm ? "ok" : r >= S.set.low ? "wr" : "bad"; }
function rateTag(o) {
  var m = MM.get(o);
  if (!m || m.rate == null) return "";
  return '<b class="' + vd(m.rate) + '">● ' + Math.round(m.rate) + ' ₽/час</b><br>';
}
function rateLine(d) {
  var ds = day(Date.now());
  var statsObj = d || dayStats(ds);
  if (S.ss) {
    var mins = Math.max(1, Math.floor((Date.now() - S.ss) / 60000));
    var hrsShift = mins / 60;
    if (mins >= 5) {
      var shiftPace = statsObj.net / hrsShift;
      return '<div class="' + vd(shiftPace) + '" style="margin-top:6px;font-weight:600">Темп смены: ≈ ' + Math.round(shiftPace) + ' ₽/час · норма ' + S.set.norm + '</div>';
    }
  }
  var h = 0, n = 0;
  dayList(ds).forEach(function (o) {
    var m = MM.get(o);
    if (m && m.hrs > 0) { h += m.hrs; n += m.net; }
  });
  return h > 0 ? '<div class="' + vd(n / h) + '" style="margin-top:6px;font-weight:600">≈ ' + Math.round(n / h) + ' ₽/час · норма ' + S.set.norm + '</div>' : '';
}

function vBase() {
  var h = buildPriceHistory();
  var oldCount = getEligibleHistoryCount();
  var localHtml = !h.length
    ? '<div class="c mu">База заказов пока пуста. Завершённые заказы с экрана Яндекса будут накапливаться здесь и повышать точность оценки цены нового заказа.</div>'
    : (function () {
        var avg = Math.round(h.reduce(function (acc, x) { return acc + x.sum; }, 0) / h.length);
        var byTf = {};
        h.forEach(function (x) {
          var tf = x.tariff || "без тарифа";
          var a = byTf[tf] || (byTf[tf] = { n: 0, sum: 0 });
          a.n++; a.sum += x.sum;
        });
        var tfRows = Object.keys(byTf).map(function (k) {
          return row(esc(k) + ' <span class="mu">' + byTf[k].n + ' зак.</span>', '~' + Math.round(byTf[k].sum / byTf[k].n) + ' ₽');
        }).join("");
        return '<div class="c"><h2>База цен по заказам</h2>' + row("Всего заказов в базе", h.length) + ' ' + row("Средняя цена заказа", "~" + avg + " ₽") + '</div>'
          + '<div class="c"><h2>Средняя цена по тарифам</h2>' + tfRows + '</div>';
      })();

  var mRowsHtml = marketStatsCache.length
    ? marketStatsCache.slice(0, 15).map(function (r) {
        var label = esc((r.city || "Город") + " · " + (r.tariff || "тариф") + (r.order_hour != null ? " (" + r.order_hour + "ч)" : ""));
        var val = "~" + Math.round(Number(r.avg_price) || 0) + " ₽ · " + (Number(r.avg_rub_per_km) || 0).toFixed(1) + " ₽/км";
        return row(label + ' <span class="mu">' + (Number(r.sample_count) || 0) + ' зак.</span>', val);
      }).join("")
    : '<div class="mu" style="margin-top:6px">Данных в market_stats пока нет или идёт ожидание сети.</div>';

  var oldBtnLabel = S.historyExported
    ? ("Архив прошлых заказов выгружен (" + oldCount + " зак.) — выгрузить ещё раз")
    : ("Выгрузить старые заказы в базу 1 раз (" + oldCount + " зак.)");

  var cloudHtml = '<div class="c"><h2>Облачная синхронизация (Supabase)</h2>'
    + '<div id="sbSyncSt" class="mu" style="margin-bottom:6px">' + esc(syncStatusMsg || ("В очереди: " + S.syncQueue.length + " · " + (hasSupabaseConfig() ? "ключи подключены" : "ключи не заданы"))) + '</div>'
    + mRowsHtml
    + '<button class="b s" onclick="syncNowForce()">Синхронизировать очередь сейчас</button>'
    + (oldCount > 0 ? '<button class="b s" onclick="exportOldOrdersOnce()">' + esc(oldBtnLabel) + '</button>' : '')
    + '</div>';

  return localHtml + cloudHtml;
}

function bk(title, fn) {
  var G = {};
  MM.forEach(function (m, o) {
    if (m.rate == null) return;
    var k = fn(o, m), a = G[k] || (G[k] = { k: k, n: 0, net: 0, hrs: 0 });
    a.n++; a.net += m.net; a.hrs += m.hrs;
  });
  var l = Object.keys(G).map(function (k) { return G[k]; }).filter(function (a) { return a.n >= 3; }).sort(function (a, b) { return (b.net / b.hrs) - (a.net / a.hrs); });
  return l.length ? '<div class="c"><h2>' + title + '</h2>' + l.map(function (a) { var r = a.net / a.hrs; return row(esc(a.k) + ' <span class="mu">' + a.n + ' зак.</span>', '<b class="' + vd(r) + '">● ' + Math.round(r) + ' ₽/ч</b>'); }).join("") + '</div>' : '';
}

function bkAll() {
  var DN = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
  var h = bk("По времени суток", function (o, m) { var x = new Date(m.st).getHours(); return x < 6 || x >= 23 ? "Ночь 23–6" : x < 11 ? "Утро 6–11" : x < 17 ? "День 11–17" : "Вечер 17–23"; })
    + bk("По дням недели", function (o) { return DN[new Date(o.t).getDay()]; })
    + bk("По тарифам", function (o) { return o.tariff || "Без тарифа"; });
  return h || '<div class="c mu">Аналитика по времени и тарифам появится, когда накопится хотя бы по 3 заказа с известной длительностью</div>';
}

function refTime(o) { return Number(o._ts) || Number(o.t) || Date.now(); }

function sameOrderGroup(x, p) {
  if (x.id && p.id && String(x.id) === String(p.id)) return true;
  if (Math.abs(refTime(x) - refTime(p)) >= 25 * 60000) return false;
  if (x._screenKind && p._screenKind && x._screenKind === p._screenKind && x._screenKind === "SUMMARY") {
    var xAmt = Number(x.sum || x.income || 0), pAmt = Number(p.sum || p.income || 0);
    if (x.t && p.t && Math.abs(Number(x.t) - Number(p.t)) < 60000 && Math.abs(xAmt - pAmt) < 0.5) return true;
    return false;
  }
  var xVals = [x.sum, x.income, x.total].filter(function (v) { return v != null && isFinite(Number(v)) && Number(v) >= 50; }).map(Number);
  var pVals = [p.sum, p.income, p.total].filter(function (v) { return v != null && isFinite(Number(v)) && Number(v) >= 50; }).map(Number);
  for (var i = 0; i < xVals.length; i++) {
    for (var j = 0; j < pVals.length; j++) {
      if (Math.abs(xVals[i] - pVals[j]) < 1.0) return true;
    }
  }
  if (x.t && p.t && Math.abs(Number(x.t) - Number(p.t)) < 120000 && (x.tariff || "") === (p.tariff || "")) return true;
  return !!(p._screenKind === "BREAKDOWN" && Math.abs(refTime(x) - refTime(p)) < 10 * 60000 && (x.sum >= 50 || x.income >= 50));
}

function groupP(ps) {
  var gs = [];
  ps.forEach(function (raw) {
    var p = Object.assign({}, raw);
    if (p._junk) return;
    var inc = p.income != null ? p.income : p.total;
    if (inc == null && p.sum == null && !p.id && !p.km && !p.min && p.com == null && !p.ded) {
      if (p.pre) gs.push(p);
      return;
    }
    var g = gs.filter(function (x) { return sameOrderGroup(x, p); })[0];
    if (g) mergeRich(g, p);
    else gs.push(p);
  });
  return gs;
}

function mergeRich(ex, n) {
  var changed = false;
  var nInc = n.income != null ? n.income : n.total;
  if (n.id && ex.id !== n.id) { ex.id = n.id; changed = true; }
  if (n.t && (!ex.t || (n._fromExplicitDate && !ex._fromExplicitDate))) { ex.t = n.t; if (n._fromExplicitDate) ex._fromExplicitDate = true; changed = true; }
  if (n.sum != null && Number(n.sum) >= 50) {
    if (Math.abs(Number(ex.sum || 0) - Number(n.sum)) > 0.01) { ex.sum = Number(n.sum); changed = true; }
  } else if (nInc != null && Number(nInc) >= 50 && (!(Number(ex.sum) >= 50))) {
    ex.sum = Number(nInc); changed = true;
  }
  if (n._isNetSum) ex._isNetSum = true;
  if (n.km != null && Number(n.km) > 0 && Math.abs(Number(ex.km || 0) - Number(n.km)) > 0.01) { ex.km = Number(n.km); changed = true; }
  if (n.min != null && Number(n.min) > 0 && Number(ex.min || 0) !== Number(n.min)) { ex.min = Number(n.min); changed = true; }
  if (n.com != null && Number(n.com) >= 0 && (ex.com == null || Math.abs(Number(ex.com) - Number(n.com)) > 0.01)) { ex.com = Number(n.com); changed = true; }
  if (n.ded != null && Number(n.ded) > 0 && Math.abs(Number(ex.ded || 0) - Number(n.ded)) > 0.01) { ex.ded = Number(n.ded); changed = true; }
  if (n.tariff && (!ex.tariff || ex.tariff.length < n.tariff.length)) { ex.tariff = n.tariff; changed = true; }
  if (n.pay && !ex.pay) { ex.pay = n.pay; changed = true; }
  var nf = shortPlace(n.from);
  var nt = shortPlace(n.to);
  if (nf && (!ex.from || ex.from.length < nf.length)) { ex.from = nf; changed = true; }
  if (nt && (!ex.to || ex.to.length < nt.length)) { ex.to = nt; changed = true; }
  if (n._ts && (!ex._ts || Number(n._ts) > Number(ex._ts))) ex._ts = Number(n._ts);
  if (ex.pre && !n.pre && (n.com != null || nInc != null || n.id || n.km > 0)) { delete ex.pre; changed = true; }
  return changed;
}

function finalizeParsed(o) {
  if (o._junk) return o;
  var inc = o.income != null ? o.income : o.total;
  if (o.sum == null && inc != null) {
    o.sum = inc;
    o._isNetSum = true;
  } else if (o.sum != null && inc != null && Math.abs(Number(o.sum) - Number(inc)) < 0.02) {
    o._isNetSum = true;
  }
  if (!o.t) o.t = Number(o._ts) || Date.now();
  return o;
}

function shortPlace(a) {
  var s = String(a || "").trim();
  if (!s) return "";
  s = s.replace(/\b(?:оплата\s+от\s+пассажира|комисси[а-я]*(?:\s+и\s+услуги\s+сервиса)?|автоплатежи|итого|ваш\s+доход|баллы\s+лояльности|баллы\s+приоритета|начисления(?:\s+по\s+заказу)?|расч[её]т\s+стоимости|детали\s+заказа|номер\s+заказа|длительность(?:\s+поездки)?|пробег|статус|тариф|заверш[её]н(?:о|а|ы)?)\b[\s\S]*$/i, "").trim();
  if (!s || isJunkPlaceText(s)) return "";
  s = s.replace(/\b(?:внутригородской\s+округ|городской\s+округ|микрорайон|мкр\.?|район|р-н|округ|подъезд\s*\d+)\b[^,]*/gi, "");
  var parts = s.split(",").map(function (p) { return p.trim(); }).filter(function (p) { return p && !isJunkPlaceText(p); });
  if (!parts.length) return "";
  if (parts.length >= 2 && /^краснодар$/i.test(parts[0])) return parts[1];
  return parts[0];
}

function findMatchingOrderIdx(n) {
  if (n.id) {
    var byId = S.o.findIndex(function (x) { return x.id && String(x.id) === String(n.id); });
    if (byId >= 0) return byId;
  }
  var nRef = Number(n._ts) || Number(n.t) || Date.now();
  var nInc = n.income != null ? n.income : n.total;
  return S.o.findIndex(function (x) {
    var xRef = Number(x._ts) || Number(x.t) || 0;
    var dt = Math.abs(xRef - nRef);
    if (dt > 25 * 60000) return false;
    if (x.t && n.t && Math.abs(Number(x.t) - Number(n.t)) < 60000 && (x.tariff || "") === (n.tariff || "")) {
      var xAmt = Number(x.sum || 0), nAmt = Number(n.sum || nInc || 0);
      if (xAmt >= 50 && nAmt >= 50 && Math.abs(xAmt - nAmt) < 1.0) return true;
    }
    if (Number(x.sum) >= 50 && Number(n.sum) >= 50 && Math.abs(Number(x.sum) - Number(n.sum)) < 1.0 && dt < 10 * 60000) return true;
    if (nInc != null && Number(nInc) >= 50 && Number(x.sum) >= 50 && Math.abs(Number(x.sum) - Number(nInc)) < 1.0 && dt < 10 * 60000) return true;
    if (n._screenKind === "BREAKDOWN" && dt < 8 * 60000 && (Number(x.sum) >= 50 || (x.t && n.t && Math.abs(Number(x.t) - Number(n.t)) < 300000))) {
      return true;
    }
    return false;
  });
}

function batchAdd(gs, q, totalInQ, junkCount) {
  var ad = 0, upd = 0, sk = 0, pr = 0;
  var newlyAdded = [];
  gs.forEach(function (raw) {
    if (raw && raw._junk) { sk++; return; }
    var o = finalizeParsed(Object.assign({}, raw));
    if (o._junk) { sk++; return; }
    var inc = o.income != null ? o.income : o.total;
    if (o.sum == null && !(o.km > 0 || o.min > 0 || o.id)) { sk++; return; }
    if (o.pre && inc == null) { pr++; return; }
    var n = {
      t: o.t,
      _ts: Number(o._ts) || o.t || Date.now(),
      _fromExplicitDate: !!o._fromExplicitDate,
      _isNetSum: !!o._isNetSum,
      _screenKind: o._screenKind || "",
      sum: o.sum != null ? o.sum : 0,
      km: o.km || 0,
      min: o.min || 0,
      com: o.com != null ? o.com : null,
      ded: o.ded || 0,
      id: o.id || "",
      tariff: o.tariff || "",
      pay: o.pay || "",
      from: shortPlace(o.from) || "",
      to: shortPlace(o.to) || ""
    };
    var existingIdx = findMatchingOrderIdx(n);
    if (existingIdx >= 0) {
      if (mergeRich(S.o[existingIdx], n)) upd++;
      return;
    }
    if (!(Number(n.sum) >= 50)) { sk++; return; }
    S.o.push(n);
    newlyAdded.push(n);
    ad++;
  });
  lastScreenStatus = "С экрана (" + (totalInQ || gs.length) + "): добавлено " + ad + ", дополнено " + upd + (pr ? ", в пути " + pr : "") + ((sk + (junkCount || 0)) > 0 ? ", пропущено " + (sk + (junkCount || 0)) : "");
  var sc = $("sc"); if (sc) sc.textContent = lastScreenStatus;
  if (q && !ad && !upd) return;
  newlyAdded.forEach(function (item) { enqueueMarketOrder(item); });
  S.o.sort(function (a, b) { return a.t - b.t; }); save(); render();
  sc = $("sc"); if (sc) sc.textContent = lastScreenStatus;
}

function render() {
  var h = ""; meta = meta || null; metrics();
  if (tab == 0) h = vShift();
  else if (tab == 1) h = vOrders();
  else if (tab == 2) h = vBase();
  else if (tab == 3) h = vHist();
  else h = vSet();
  $("v").innerHTML = h;
  renderAdminNotice();
  if (tab == 4) ovStatus();
  $("nav").innerHTML = ["🚕|Смена", "📋|Заказы", "💰|База цен", "📊|История", "⚙️|Настр."].map(function (x, i) {
    var p = x.split("|");
    return '<button class="' + (i == tab ? "on" : "") + '" onclick="go(' + i + ')"><span>' + p[0] + '</span>' + p[1] + '</button>';
  }).join("");
  tick(); showMeta();
}

function showMeta() {
  var e = $("mt"); if (!e || !meta) return;
  var a = [];
  if (meta.id) a.push("№" + meta.id);
  if (meta.tariff) a.push(meta.tariff);
  if (meta.pay) a.push(meta.pay);
  if (meta.t) a.push(fd(meta.t));
  e.innerHTML = esc(a.join(" · ")) + (meta.from || meta.to ? "<br>" + esc(shortPlace(meta.from) || "?") + " → " + esc(shortPlace(meta.to) || "?") : "");
}
function fd(t) { var d = new Date(t); return p2(d.getDate()) + "." + p2(d.getMonth() + 1) + " " + p2(d.getHours()) + ":" + p2(d.getMinutes()); }
function toggleBox(which) {
  if (which === "exp") expOpen = !expOpen;
  if (which === "man") manOpen = !manOpen;
  render();
}
function go(i) { tab = i; pend = -1; render(); if (i === 2) fetchMarketStats(); }

function vShift() {
  var ds = day(Date.now());
  var d = dayStats(ds);
  var g = Number(S.set.goal) || 0;
  var left = Math.max(0, g - d.net);
  var pc = g > 0 ? Math.min(100, Math.max(0, d.net / g * 100)) : 0;
  var exList = dayExpenses(ds).slice().reverse();

  var expRowsHtml = exList.length
    ? exList.map(function (e) {
        var idx = S.exp.indexOf(e);
        return '<div class="r"><span>' + esc(expCatLabel(e.category)) + ' · <span class="mu">' + (normPayType(e.pay) === "cash" ? "нал" : "безнал") + '</span></span>'
          + '<span><b>−' + fExact(e.amount) + '</b><button class="x" onclick="delExpense(' + idx + ')">✕</button></span></div>';
      }).join("")
    : '<div class="mu" style="margin-top:6px">Доп. расходов за сегодня нет</div>';

  var expBodyHtml = expOpen
    ? '<div class="g2"><label>Сумма, ₽<input id="exSum" type="number" step="any" inputmode="decimal" placeholder="300"></label>'
      + '<label>Категория<select id="exCat"><option value="fuel">Топливо/мойка</option><option value="food">Еда/дорога</option><option value="fine">Штраф/парковка</option><option value="other">Прочее</option></select></label></div>'
      + '<div class="g2" style="margin-top:8px"><label>Оплата<select id="exPay"><option value="cash">Наличными</option><option value="card">Безнал</option></select></label>'
      + '<div style="display:flex;align-items:flex-end"><button class="b s" style="margin:0;width:100%" onclick="addExpense()">+ Записать расход</button></div></div>'
      + '<div id="exMsg" class="mu" style="margin-top:6px"></div>'
      + '<div style="margin-top:8px">' + expRowsHtml + '</div>'
    : '<div class="mu" style="margin-top:4px">' + (exList.length ? ('За сегодня расходов: ' + exList.length + ' · ' + f(d.extraExp) + ' (нажмите, чтобы открыть)') : 'Нажмите, чтобы записать расход') + '</div>';

  var manBodyHtml = manOpen
    ? '<div class="g"><label>Сумма, ₽<input id="s" type="number" step="any" inputmode="decimal"></label><label>Км<input id="k" type="number" step="any" inputmode="decimal"></label><label>Минут<input id="m" type="number" step="any" inputmode="decimal"></label></div>'
      + '<div class="g2" style="margin-top:8px"><label>Оплата<select id="py"><option value="card">Безнал</option><option value="cash">Наличные</option></select></label><label>Комиссия, ₽<input id="cm" type="number" step="any" inputmode="decimal"></label></div>'
      + '<div style="margin-top:8px"><label>Автоплатежи, ₽<input id="dd" type="number" step="any" inputmode="decimal"></label></div><div id="mt" class="mu" style="margin-top:8px"></div>'
      + '<button class="b" onclick="add()">Добавить заказ</button>'
      + '<label class="b s" style="color:var(--tx);font-size:15px">📷 Запасной вариант: из скриншотов<input type="file" accept="image/*" multiple onchange="ocr(this.files)"></label><div id="oc" class="mu" style="margin-top:8px"></div>'
    : '<div class="mu" style="margin-top:4px">Нажмите, чтобы ввести заказ вручную или из скриншота</div>';

  return '<div class="c big"><div class="mu">Чистыми сегодня</div><div class="n ' + (d.net >= 0 ? "ok" : "bad") + '">' + f(d.net) + '</div>'
    + '<div class="pb"><i style="width:' + pc + '%"></i></div><div class="mu">' + (left > 0 ? 'До цели ' + f(g) + ' осталось ' + f(left) : 'Цель ' + f(g) + ' выполнена 🎉') + rateLine(d) + '</div>'
    + '<div style="margin-top:10px;padding-top:8px;border-top:1px solid rgba(255,255,255,.08)">'
    + row("Наличные (заказы)", f(d.cashSum), "ok")
    + row("Безнал (заказы)", f(d.cardSum))
    + row("Нал на руках (после трат налом)", f(d.cashInHand), d.cashInHand >= 0 ? "ok" : "bad")
    + '</div></div>'
    + '<div class="c"><div id="tm" class="mu" style="margin-bottom:6px"></div><button class="b s" style="margin:0" onclick="shift()">' + (S.ss ? 'Закончить смену' : 'Начать смену') + '</button></div>'
    + '<div class="c"><h2 style="cursor:pointer;display:flex;justify-content:space-between;align-items:center" onclick="toggleBox(\'exp\')"><span>Быстрый расход сегодня</span><span>' + (expOpen ? '▾' : '▸') + '</span></h2>' + expBodyHtml + '</div>'
    + '<div class="c"><h2>Живой экран Яндекса</h2><div id="sc" class="mu">' + (TX ? (lastScreenStatus || "Плашка считает входящие заказы, следит за поездкой в пути и сохраняет расчёт.") : "Работает в APK через службу специальных возможностей.") + '</div>'
    + (TX ? '<button class="b s" onclick="importDumps(true)">Забрать завершённые с экрана</button>' : '') + '</div>'
    + '<div class="c"><h2 style="cursor:pointer;display:flex;justify-content:space-between;align-items:center" onclick="toggleBox(\'man\')"><span>Ручной ввод / запасной вариант</span><span>' + (manOpen ? '▾' : '▸') + '</span></h2>' + manBodyHtml + '</div>'
    + '<div class="c"><h2>Расходы сегодня</h2>' + row("Выручка грязными", fExact(d.sum)) + row("Наличные / Безнал", f(d.cashSum) + " / " + f(d.cardSum)) + row("Комиссия", "−" + fExact(d.c)) + row("Налог", "−" + fExact(d.t)) + row("Бензин (по км)", "−" + fExact(d.fu)) + row("Износ и ТО", "−" + fExact(d.w)) + row("Доп. расходы", "−" + fExact(d.extraExp)) + (d.d ? row("Автоплатежи (справочно)", fExact(d.d)) : "") + row("Аренда авто", "−" + fExact(d.r)) + '</div>';
}

function addExpense() {
  var amt = num("exSum");
  var msg = $("exMsg");
  if (!(amt > 0)) {
    if (msg) msg.textContent = "Введите сумму расхода больше 0";
    return;
  }
  var catEl = $("exCat");
  var payEl = $("exPay");
  S.exp.push({
    id: "exp_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
    t: Date.now(),
    amount: amt,
    category: catEl ? catEl.value : "other",
    pay: payEl ? payEl.value : "cash"
  });
  save();
  render();
}

function delExpense(idx) {
  if (idx < 0 || idx >= S.exp.length) return;
  S.exp.splice(idx, 1);
  save();
  render();
}

function shift() { if (S.ss) { S.ss = null; } else { S.ss = Date.now(); } save(); render(); }
function tick() {
  var e = $("tm"); if (!e) return;
  if (!S.ss) { e.textContent = "Смена не начата"; return; }
  var m = Math.floor((Date.now() - S.ss) / 60000), d = dayStats(day(Date.now()));
  e.textContent = "Смена идёт " + Math.floor(m / 60) + " ч " + m % 60 + " мин" + (m > 5 ? " · " + f(d.net / (m / 60)) + "/час чистыми" : "");
}
setInterval(tick, 30000);

function num(i) { var el = $(i); if (!el) return 0; var x = parseFloat(String(el.value).replace(",", ".")); return isFinite(x) ? x : 0; }
function add() {
  var s = num("s"); if (!(s > 0)) { var oc = $("oc"); if (oc) oc.textContent = "Введите сумму заказа"; return; }
  var t = meta && meta.t ? meta.t : Date.now(), cr = String($("cm").value).trim();
  var manualCom = cr === "" ? null : num("cm");
  var pyEl = $("py");
  var chosenPay = (meta && meta.pay) ? meta.pay : (pyEl ? pyEl.value : "card");
  var o = { t: t, _ts: Date.now(), _isNetSum: !!(meta && meta._isNetSum), sum: s, km: num("k"), min: num("m"), com: manualCom, ded: num("dd"), pay: chosenPay };
  var pre = meta && meta.pre;
  if (meta) {
    o.id = meta.id || ""; o.tariff = meta.tariff || ""; o.pay = meta.pay || chosenPay;
    o.from = shortPlace(meta.from || ""); o.to = shortPlace(meta.to || "");
    if (meta.com != null && meta.com !== "") o.com = Number(meta.com);
    if (pre) o.pre = 1;
  }
  var existingIdx = findMatchingOrderIdx(o);
  if (existingIdx >= 0) {
    mergeRich(S.o[existingIdx], o);
    enqueueMarketOrder(S.o[existingIdx]);
    meta = null; S.o.sort(function (a, b) { return a.t - b.t; }); save(); render();
    return;
  }
  S.o.push(o);
  enqueueMarketOrder(o);
  S.o.sort(function (a, b) { return a.t - b.t; }); meta = null; save(); render();
}

function compactRoute(from, to) {
  var a = shortPlace(from);
  var b = shortPlace(to);
  if (!a && !b) return "";
  return (a ? esc(a) + " → " : "→ ") + esc(b || "?");
}

function vOrders() {
  var l = S.o.slice().reverse().slice(0, 40);
  if (!l.length) return '<div class="c mu">Заказов ещё нет. Откройте завершённый заказ в Яндексе — данные подтянутся с экрана.</div>';
  return '<div class="c"><h2>Последние заказы</h2>' + l.map(function (o) {
    var i = S.o.indexOf(o), k = calc(o);
    var payBadge = normPayType(o.pay) === "cash" ? "нал" : "безнал";
    var metaLine = [payBadge];
    if (o.id) metaLine.push("№" + o.id);
    if (o.km) metaLine.push(o.km + " км");
    if (o.min) metaLine.push(o.min + " мин");
    if (o.com != null && Number(o.com) > 0) metaLine.push("ком. " + fExact(o.com));
    var routeLine = compactRoute(o.from, o.to);
    return '<div class="r"><span>' + fd(o.t) + (o.tariff ? ' · ' + esc(o.tariff) : '') + ' · ' + fExact(o.sum) + '<br>' + rateTag(o)
      + (metaLine.length ? '<span class="mu">' + esc(metaLine.join(" · ")) + '</span>' : '')
      + (routeLine ? '<br><span class="mu">' + routeLine + '</span>' : '')
      + '</span><span><b class="' + (k.net >= 0 ? "ok" : "bad") + '">' + f(k.net) + '</b><button class="x" onclick="del(' + i + ')">' + (pend == i ? 'точно?' : '✕') + '</button></span></div>';
  }).join("") + '</div>';
}
function del(i) { if (pend == i) { S.o.splice(i, 1); pend = -1; save(); } else pend = i; render(); }

function vHist() {
  var ds = {};
  S.o.forEach(function (o) { if (o.t) ds[day(o.t)] = 1; });
  (S.exp || []).forEach(function (e) { if (e && e.t) ds[day(e.t)] = 1; });
  var keys = Object.keys(ds).sort().reverse();
  var now = new Date(), mk = now.getFullYear() + "-" + p2(now.getMonth() + 1), ms = 0, mg = 0, dn = 0, best = null, worst = null;
  var rows = keys.map(function (k) {
    var a = dayStats(k);
    if (k.slice(0, 7) == mk) { ms += a.net; mg += a.sum; dn++; }
    if (!best || a.net > best.net) best = { k: k, net: a.net };
    if (!worst || a.net < worst.net) worst = { k: k, net: a.net };
    return row(k.slice(8) + "." + k.slice(5, 7) + ' <span class="mu">' + a.n + ' зак., ' + f(a.sum) + '</span>', f(a.net), a.net >= 0 ? "ok" : "bad");
  }).join("");
  var wk = 0, w7 = Date.now() - 7 * 864e5;
  keys.forEach(function (k) { var pt = new Date(k + "T12:00:00").getTime(); if (pt >= w7) wk += dayStats(k).net; });
  return '<div class="c"><h2>Итоги</h2>' + row("За 7 дней", f(wk)) + row("За месяц", f(ms)) + row("Выручка за месяц", f(mg)) + row("Рабочих дней в месяце", dn)
    + (best ? row("Лучший день", best.k.slice(8) + "." + best.k.slice(5, 7) + " · " + f(best.net)) + row("Худший день", worst.k.slice(8) + "." + worst.k.slice(5, 7) + " · " + f(worst.net)) : "") + '</div>'
    + bkAll() + (rows ? '<div class="c"><h2>По дням</h2>' + rows + '</div>' : '<div class="c mu">История пока пуста</div>')
    + '<label class="b s" style="color:var(--tx);font-size:16px">⬆️ Импорт CSV (отчёт парка)<input type="file" accept=".csv,.txt" onchange="imp(this.files[0])"></label>'
    + '<button class="b s" onclick="exp()">⬇️ Выгрузить заказы в CSV</button>'
    + '<button class="b s" onclick="expJson()">💾 Сохранить бэкап JSON</button>'
    + '<label class="b s" style="color:var(--tx);font-size:16px">📂 Импорт бэкапа JSON<input type="file" accept=".json,application/json" onchange="impJson(this.files[0])"></label>'
    + '<div id="im" class="mu" style="margin-top:8px"></div>';
}

function exp() {
  var t = "дата;номер;сумма;км;минут;тариф;оплата;комиссия;автоплатежи;чистыми\n" + S.o.map(function (o) {
    var k = calc(o);
    return [day(o.t), o.id || "", o.sum, o.km, o.min || 0, o.tariff || "", o.pay || "", k.c.toFixed(2).replace(".", ","), (o.ded || 0), Math.round(k.net)].join(";");
  }).join("\n");
  var e = $("im");
  e.innerHTML = '<textarea id="csv" rows="8"></textarea>';
  $("csv").value = t;
  var ok = function () { e.insertAdjacentHTML("afterbegin", "Скопировано, вставьте в заметки или таблицу<br>"); };
  try { navigator.clipboard.writeText(t).then(ok, function () {}); } catch (x) {}
}

function copyJsonBackup() {
  var ta = $("jbackup");
  var st = $("jcopySt");
  if (!ta) return;
  var txt = ta.value || "";
  if (!txt) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt).then(function () {
      if (st) st.textContent = "Скопировано в буфер обмена ✅";
    }, function () {
      ta.select();
      try { document.execCommand("copy"); if (st) st.textContent = "Скопировано в буфер обмена ✅"; } catch (e) {}
    });
  } else {
    ta.select();
    try { document.execCommand("copy"); if (st) st.textContent = "Скопировано в буфер обмена ✅"; } catch (e) {}
  }
}

function expJson() {
  var raw = JSON.stringify({ v: 9, exportedAt: Date.now(), set: S.set, o: S.o, exp: S.exp, syncQueue: S.syncQueue, contributorHash: S.contributorHash, historyExported: !!S.historyExported, auth: S.auth || null }, null, 2);
  var e = $("im");
  var fname = "taxi-backup-" + day(Date.now()) + ".json";
  if (!TX) TX = resolveTaxiPlugin();

  var renderFallback = function (note) {
    if (!e) return;
    e.innerHTML = '<div>' + esc(note) + '</div>'
      + '<button type="button" class="b s" onclick="copyJsonBackup()">📋 Копировать JSON</button>'
      + '<div id="jcopySt" class="mu" style="margin-top:6px"></div>'
      + '<textarea id="jbackup" rows="6" readonly style="margin-top:6px"></textarea>';
    $("jbackup").value = raw;
  };

  if (TX && typeof TX.saveBackupFile === "function") {
    if (e) e.textContent = "Сохраняю файл бэкапа…";
    TX.saveBackupFile({ fileName: fname, json: raw }).then(function (r) {
      renderFallback("Файл бэкапа сохранён ✅ (" + esc((r && r.path) || fname) + "). Также можно скопировать текст ниже:");
    }).catch(function () {
      renderFallback("Не удалось записать файл напрямую — скопируйте JSON ниже:");
    });
    return;
  }

  renderFallback("Бэкап готов — скопируйте JSON ниже:");
}

function impJson(file) {
  if (!file) return;
  var r = new FileReader();
  r.onload = function () {
    try {
      var d = JSON.parse(String(r.result));
      if (!d || typeof d !== "object") throw new Error("некорректный JSON");
      if (d.set && typeof d.set === "object") S.set = Object.assign({}, S.set, d.set);
      if (Array.isArray(d.exp)) {
        mergeExpensesFromList(d.exp);
      }
      var added = Array.isArray(d.o) ? mergeOrdersFromList(d.o) : 0;
      save(); render();
      var im = $("im"); if (im) im.textContent = "Бэкап импортирован (новых заказов: " + added + ")";
    } catch (err) {
      var im = $("im"); if (im) im.textContent = "Ошибка импорта JSON: " + (err && err.message || err);
    }
  };
  r.readAsText(file);
}

function imp(file) {
  if (!file) return;
  var r = new FileReader();
  r.onload = function () {
    var L = String(r.result).split(/\r?\n/).filter(function (x) { return x.trim(); });
    if (!L.length) return;
    var sep = (L[0].split(";").length > L[0].split(",").length) ? ";" : ",";
    var H = L[0].toLowerCase().split(sep), hd = H.some(function (x) { return isNaN(parseFloat(x)); }), ci = 0, si = 1, ki = 2;
    if (hd) { H.forEach(function (x, i) { if (/дат/.test(x)) ci = i; else if (/сумм|цен|стоим|доход/.test(x)) si = i; else if (/км|дист/.test(x)) ki = i; }); L.shift(); }
    var n = 0;
    L.forEach(function (l) {
      var c = l.split(sep), s = parseFloat((c[si] || "").replace(/\s/g, "").replace(",", ".")), k = parseFloat((c[ki] || "0").replace(",", ".")) || 0;
      if (!(s > 0)) return;
      var m = (c[ci] || "").match(/(\d{1,4})[.\-\/](\d{1,2})[.\-\/](\d{1,4})/), t = Date.now();
      if (m) { var a = +m[1], b = +m[2], y = +m[3]; t = a > 31 ? new Date(a, b - 1, y, 12).getTime() : new Date(y, b - 1, a, 12).getTime(); }
      S.o.push({ t: t, sum: s, km: k, min: 0 }); n++;
    });
    S.o.sort(function (a, b) { return a.t - b.t; }); save(); render();
    var im = $("im"); if (im) im.textContent = "Добавлено заказов: " + n;
  };
  r.readAsText(file);
}

function vSet() {
  var F = [
    ["com", "Комиссия сервиса и парка, % (если не захвачена)"],
    ["tax", "Налог, % (с дохода после комиссии)"],
    ["cons", "Расход, л на 100 км"],
    ["fuel", "Цена бензина, ₽/л"],
    ["rent", "Аренда авто, ₽ за день"],
    ["wear", "Износ и ТО, ₽ за км"],
    ["goal", "Цель на день, ₽ чистыми"],
    ["norm", "Норма, ₽ чистыми в час"],
    ["low", "Нижняя граница «среднего», ₽/час"],
    ["maxidle", "Простой дольше, мин, считать перерывом"],
    ["baseFare", "База цены заказа, ₽"],
    ["perKm", "Цена за км, ₽"],
    ["perMin", "Цена за мин, ₽"]
  ];
  return authCard()
    + '<div class="c"><h2>Настройки и оценка цены</h2><div class="g2">' + F.map(function (x) { return '<label>' + x[1] + '<input type="number" step="any" inputmode="decimal" value="' + S.set[x[0]] + '" oninput="st(\'' + x[0] + '\',this.value)"></label>'; }).join("") + '</div></div>'
    + ovCard() + updCard() + '<button class="b s" onclick="if(confirm(\'Удалить все заказы?\')){S.o=[];S.exp=[];S.syncQueue=[];S.historyExported=false;save();render()}">Удалить все заказы</button>';
}
function st(k, v) { var x = parseFloat(String(v).replace(",", ".")); S.set[k] = isFinite(x) ? x : 0; save(); }

(function () {
  var stEl = document.createElement("style");
  stEl.textContent =
    "select{background:#1e1e1c!important;color:#f3f3ef!important;border:1px solid rgba(255,255,255,.16)!important;border-radius:10px!important;padding:8px 10px!important;width:100%!important;font-size:15px!important;}" +
    "select option{background:#1e1e1c!important;color:#f3f3ef!important;}";
  document.head.appendChild(stEl);
})();

initAuthDeepLinkListener();
render();
initAdminNoticeOnce();
hydrateFromNativeDb().then(function () {
  importDumps(false);
  flushMarketQueue();
  heartbeatPresence(true);
  setTimeout(function () { checkAndUpdate(true); }, 1500);
});
