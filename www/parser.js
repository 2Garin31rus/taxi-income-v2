var BASE = new URL("ocr/", location.href).href;
var wk = null;
var MON = {
  "января": 0, "февраля": 1, "марта": 2, "апреля": 3, "мая": 4, "июня": 5,
  "июля": 6, "августа": 7, "сентября": 8, "октября": 9, "ноября": 10, "декабря": 11
};
var NUM = "[^\\d\\n]*?(\\d[\\d \\u00a0\\u202f]*(?:[.,]\\d{1,2})?)";

function nm(t, re) {
  var m = t.match(re);
  if (!m) return null;
  var v = parseFloat(m[1].replace(/[\s\u00a0\u202f]/g, "").replace(",", "."));
  return isFinite(v) ? v : null;
}

function cleanNoiseText(t) {
  return String(t || "")
    .replace(/[\u2212\u2013\u2014]/g, "-")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/\b(?:Оцените,\s*как\s*всё\s*прошло|Начисления\s+по\s+заказу|Вы\s+находитесь\s+здесь\??|Я\s+здесь|Уточнить|Помощь)\b[^\n]*/gi, "")
    .replace(/^(?:\s*от\s+\d[\d\s]*\s*₽\s*)+$/gim, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function classifyScreen(t) {
  if (!t) return "IGNORE";
  if (/последние\s+заказы/i.test(t) && !/расч[её]т\s+стоимости|детали\s+заказа/i.test(t)) {
    return "LIST";
  }
  if (/расч[её]т\s+стоимости|детали\s+заказа|оплата\s+от\s+пассажира|номер\s+заказа|длительность\s+поездки/i.test(t)) {
    return "BREAKDOWN";
  }
  if (/ваш\s+доход|заверш[её]н|баллы\s+лояльности/i.test(t)) {
    return "SUMMARY";
  }
  return "OTHER";
}

function isJunkPlaceText(s) {
  return /^(?:заверш[её]н(?:о|а|ы)?|ваш\s+доход|баллы\s+лояльности|баллы\s+приоритета|начисления(?:\s+по\s+заказу)?|расч[её]т\s+стоимости|оплата(?:\s+от\s+пассажира)?|комисси[а-я]*(?:\s+и\s+услуги\s+сервиса)?|автоплатежи|итого|детали\s+заказа|номер\s+заказа|длительность(?:\s+поездки)?|пробег|статус|тариф|безналичные|наличные|\??)$/i.test(String(s || "").trim());
}

function cleanFieldAddr(s) {
  var out = cleanNoiseText(s)
    .replace(/\b(?:Оплата\s+от\s+пассажира|Комиссия\s+и\s+услуги\s+сервиса|Автоплатежи|Итого|Ваш\s+доход|Баллы\s+лояльности|Баллы\s+приоритета|Начисления(?:\s+по\s+заказу)?|Расч[её]т\s+стоимости|Детали\s+заказа|Номер\s+заказа|Длительность(?:\s+поездки)?|Пробег|Статус|Тариф|Заверш[её]н(?:о|а|ы)?)\b[\s\S]*$/i, "")
    .replace(/\s*\n+\s*/g, ", ")
    .replace(/\s+/g, " ")
    .slice(0, 100)
    .trim();
  if (!out || isJunkPlaceText(out)) return "";
  return out;
}

function parseDurationToMinutes(rawText) {
  var du = rawText.match(/Длительность(?:\s+поездки)?[^\d\n]*?(\d{1,3}):(\d{2})(?::(\d{2}))?/i);
  if (du) {
    var a = +du[1], b = +du[2], c = du[3] != null ? +du[3] : null;
    if (c != null) {
      return a * 60 + b + Math.round(c / 60);
    }
    return Math.round(a + b / 60);
  }
  var hm = rawText.match(/(\d+)\s*ч(?:ас(?:а|ов)?)?\s*(\d+)\s*мин/i);
  if (hm) return (+hm[1]) * 60 + (+hm[2]);
  var hOnly = rawText.match(/(\d+)\s*ч(?:ас(?:а|ов)?)\b/i);
  if (hOnly && !/мин/i.test(hOnly[0])) return (+hOnly[1]) * 60;
  return nm(rawText, /(\d+)\s*мин/i);
}

function parseOrder(raw) {
  var t = cleanNoiseText(raw);
  var kind = classifyScreen(t);
  var o = { _screenKind: kind };
  if (kind === "LIST" || kind === "IGNORE") {
    o._junk = true;
    return o;
  }

  o.sum = nm(t, new RegExp("Оплата\\s+от\\s+пассажир[а-я]*" + NUM, "i"));
  o.com = nm(t, new RegExp("Комисси[а-я]*\\s*(?:и\\s+услуги\\s+сервиса)?[^\\d\\n-]*?(-?\\d[\\d \\u00a0\\u202f]*(?:[.,]\\d{1,2})?)", "i"));
  if (o.com != null) o.com = Math.abs(o.com);
  o.ded = nm(t, new RegExp("Автоплатеж[а-я]*[^\\d\\n-]*?(-?\\d[\\d \\u00a0\\u202f]*(?:[.,]\\d{1,2})?)", "i"));
  if (o.ded != null) o.ded = Math.abs(o.ded);
  o.income = nm(t, new RegExp("Ваш\\s+доход" + NUM, "i"));
  o.total = nm(t, new RegExp("Итого" + NUM, "i"));
  if (o.sum == null && o.income != null) {
    o.sum = o.income;
    o._isNetSum = true;
  } else if (o.sum == null && o.total != null) {
    o.sum = o.total;
    o._isNetSum = true;
  }
  o.km = nm(t, /Пробег[^\d\n]*?(\d+(?:[.,]\d+)?)/i);
  if (o.km == null && kind === "BREAKDOWN") o.km = nm(t, /(\d+(?:[.,]\d+)?)\s*км/i);
  o.min = parseDurationToMinutes(t);
  var id = t.match(/Номер\s+заказа[^\d\n]*?(\d{5,})/i);
  if (id) o.id = id[1].trim();
  var tf = t.match(/(?:^|\n)\s*Тариф\s*\n+\s*([^\n]+)|Тариф[ \t]+([\p{L}][\p{L}+ ]*)|(Комфорт\+|Комфорт|Эконом|Бизнес|Премьер|Элит|Минивэн|Детский|Доставка|Курьер|Грузовой|Экспресс)/iu);
  if (tf) o.tariff = (tf[1] || tf[2] || tf[3] || "").trim().slice(0, 25);
  var m = t.match(/(\d{1,2})\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)[^\n]*?(\d{1,2})[:.](\d{2})(?:[^\n]*?·[ \t]*([^\n]+))?/iu);
  if (m) {
    var n = new Date(), y = n.getFullYear(), d = new Date(y, MON[m[2].toLowerCase()], +m[1], +m[3], +m[4]);
    if (d - n > 864e5) d = new Date(y - 1, d.getMonth(), d.getDate(), d.getHours(), d.getMinutes());
    o.t = d.getTime();
    o._fromExplicitDate = true;
    if (m[5] && !o.tariff) o.tariff = m[5].trim().slice(0, 25);
  }
  var payLine = t.match(/(?:^|\n)\s*Оплата\s*\n+\s*([^\n]+)/i);
  if (payLine && !/от\s+пассажира/i.test(payLine[1]) && !isJunkPlaceText(payLine[1])) o.pay = payLine[1].trim().slice(0, 25);
  else if (/Безналичн|Оплата\s+карто/i.test(t)) o.pay = "Безналичные";
  else if (/Наличн/i.test(t)) o.pay = "Наличные";

  // Waiting time (minutes)
  var waitMatch = t.match(/Ожидание[^\d\n]*?(\d+)\s*мин/i);
  if (waitMatch) o.wait = Number(waitMatch[1]);
  
  // Surge multiplier (e.g., "Коэффициент 1.5" or "Спрос 1.2x")
  var surgeMatch = t.match(/(?:Коэффициент|Спрос)[^\d\n]*?(\d+(?:[.,]\d+)?)\s*[xх]?/i);
  if (surgeMatch) o.surge = parseFloat(surgeMatch[1].replace(",", "."));
  
  var stopRe = "(?=\\n\\s*Куда\\b|\\n\\s*Завершен|\\n\\s*Завершён|\\n\\s*Ваш\\s+доход|\\n\\s*Баллы\\s+лояльности|\\n\\s*Баллы\\s+приоритета|\\n\\s*Оплата\\s+от\\s+пассажира|\\n\\s*Комисси[а-я]*|\\n\\s*Автоплатежи|\\n\\s*Итого|\\n\\s*Расч[её]т\\s+стоимости|\\n\\s*Детали\\s+заказа|$)";
  var aSame = t.match(new RegExp("(?:^|\\n)\\s*Откуда[ \\t]+([^\\n]+)" + stopRe, "i"));
  var aNext = t.match(new RegExp("(?:^|\\n)\\s*Откуда[ \\t]*\\n+([\\s\\S]*?)" + stopRe, "i"));
  var bSame = t.match(new RegExp("(?:^|\\n)\\s*Куда[ \\t]+([^\\n]+)" + stopRe, "i"));
  var bNext = t.match(new RegExp("(?:^|\\n)\\s*Куда[ \\t]*\\n+([\\s\\S]*?)" + stopRe, "i"));
  var aMatch = aSame || aNext;
  var bMatch = bSame || bNext;
  if (aMatch) o.from = cleanFieldAddr(aMatch[1]);
  if (bMatch) o.to = cleanFieldAddr(bMatch[1]);

  var sp = nm(t, new RegExp("Стоимость\\s+поездки" + NUM, "i"));
  o.pre = /Завершить/.test(t) && sp != null && o.income == null && o.total == null && o.sum == null;
  if (o.pre) {
    o.sum = sp;
  }

  return o;
}

async function ocr(fl) {
  var arr = fl.length !== undefined ? Array.from(fl) : [fl];
  if (!arr.length) return;
  var e = $("oc");
  if (e) e.textContent = "Загружаю распознавание (запасной режим)…";
  try {
    if (!window.Tesseract) await new Promise(function (res, rej) {
      var sc = document.createElement("script");
      sc.src = BASE + "tesseract.min.js";
      sc.onload = res;
      sc.onerror = function () { rej(new Error("не загрузился tesseract.min.js")); };
      document.head.appendChild(sc);
    });
    if (!window.LCK) {
      if (e) e.textContent = "Проверяю файл языка…";
      var lr = await fetch(BASE + "lang/rus.traineddata"), lb = lr.ok ? await lr.arrayBuffer() : null;
      if (!lb || lb.byteLength < 1000000) throw new Error("файл языка не найден");
      window.LCK = 1;
    }
    if (!wk) wk = await Promise.race([
      Tesseract.createWorker("rus", 1, {
        workerPath: BASE + "worker.min.js",
        corePath: BASE,
        langPath: BASE + "lang",
        gzip: false,
        cacheMethod: "none",
        workerBlobURL: false,
        errorHandler: function (x) { var y = $("oc"); if (y) y.textContent = "Ошибка: " + (x && x.message || x); },
        logger: function (m) {
          window.LST = m.status;
          var x = $("oc");
          if (x) x.textContent = m.status === "recognizing text" ? "Распознаю… " + Math.round(m.progress * 100) + "%" : "Подготовка: " + m.status + " " + Math.round((m.progress || 0) * 100) + "%";
        }
      }),
      new Promise(function (_, rej) { setTimeout(function () { rej(new Error("таймаут OCR")); }, 150000); })
    ]);
    var ps = [];
    for (var i = 0; i < arr.length; i++) {
      var r = await wk.recognize(arr[i]);
      ps.push(parseOrder(r.data.text));
      var q = $("oc");
      if (q && arr.length > 1) q.textContent = "Распознано " + (i + 1) + " из " + arr.length;
    }
    var gs = groupP(ps);
    if (gs.length > 1) batchAdd(gs, false);
    else done(finalizeParsed(gs[0] || ps[0] || {}));
  } catch (x) {
    wk = null;
    var y = $("oc");
    if (y) y.textContent = "Ошибка распознавания: " + (x && x.message || x);
  }
}
