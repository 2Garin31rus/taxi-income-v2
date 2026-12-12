package app.taxi.income;

import android.accessibilityservice.AccessibilityService;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

public class TaxiService extends AccessibilityService {
    private final Handler h = new Handler(Looper.getMainLooper());
    private boolean pending = false;
    private boolean minimized = false;
    private WindowManager wm;
    private WindowManager.LayoutParams ovLp;
    private LinearLayout ovContainer;
    private TextView ovLabel;
    private TextView ovBtn;
    private String lastText = "";
    private String lastQ = "";
    private String lastPk = "";
    private String lastAppliedText = "";
    private boolean lastAppliedMin = false;
    private String activeAcceptedMsg = "";
    private long activeAcceptedAt = 0;
    private double activePredMid = 0;
    private String activeTariff = "";
    private int activeHour = -1;
    private int ovX = 0;
    private int ovY = -1;
    private boolean posLoaded = false;

    private static class EstimateResult {
        final int low;
        final int high;
        final boolean range;
        final double mid;
        EstimateResult(int low, int high, boolean range, double mid) {
            this.low = low;
            this.high = high;
            this.range = range;
            this.mid = mid;
        }
    }

    private final Runnable scan = new Runnable() {
        @Override
        public void run() {
            pending = false;
            try {
                doScan();
            } catch (Throwable ignored) {
            }
        }
    };

    private boolean isYandex(String pk) {
        return pk.startsWith("ru.yandex") || pk.startsWith("com.yandex");
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent e) {
        CharSequence p = e.getPackageName();
        if (p == null) return;
        String pk = p.toString();
        if (pk.equals(getPackageName())) return;
        if (!isYandex(pk)) {
            if (e.getEventType() == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
                    && !pk.equals("com.android.systemui") && !pk.contains("inputmethod") && !pk.contains("keyboard")) {
                notePkg(pk);
                removeOv();
            }
            return;
        }
        notePkg(pk);
        ensureIdleOverlay();
        if (!pending) {
            pending = true;
            h.postDelayed(scan, 40);
        }
    }

    @Override
    public void onInterrupt() {
        removeOv();
    }

    private void ensurePosLoaded() {
        if (posLoaded) return;
        posLoaded = true;
        try {
            SharedPreferences sp = getSharedPreferences("taxi", MODE_PRIVATE);
            ovX = sp.getInt("ov_x", 0);
            int savedY = sp.getInt("ov_y", -1);
            ovY = savedY >= 0 ? savedY : dp(76);
            activeAcceptedMsg = sp.getString("accepted_msg", "");
            activeAcceptedAt = sp.getLong("accepted_at", 0);
            activePredMid = sp.getFloat("active_pred_mid", 0f);
            activeTariff = sp.getString("active_tariff", "");
            activeHour = sp.getInt("active_hour", -1);
        } catch (Throwable ignored) {
            ovY = dp(76);
        }
    }

    private void savePosition() {
        try {
            SharedPreferences sp = getSharedPreferences("taxi", MODE_PRIVATE);
            sp.edit().putInt("ov_x", ovX).putInt("ov_y", ovY).apply();
        } catch (Throwable ignored) {
        }
    }

    private void saveAcceptedState(String msg, double predMid, String tariff, int hour) {
        activeAcceptedMsg = msg == null ? "" : msg;
        activeAcceptedAt = activeAcceptedMsg.isEmpty() ? 0 : System.currentTimeMillis();
        activePredMid = activeAcceptedMsg.isEmpty() ? 0 : predMid;
        activeTariff = activeAcceptedMsg.isEmpty() ? "" : (tariff == null ? "" : tariff);
        activeHour = activeAcceptedMsg.isEmpty() ? -1 : hour;
        try {
            SharedPreferences sp = getSharedPreferences("taxi", MODE_PRIVATE);
            sp.edit()
                    .putString("accepted_msg", activeAcceptedMsg)
                    .putLong("accepted_at", activeAcceptedAt)
                    .putFloat("active_pred_mid", (float) activePredMid)
                    .putString("active_tariff", activeTariff)
                    .putInt("active_hour", activeHour)
                    .apply();
        } catch (Throwable ignored) {
        }
    }

    private void recordLiveTelemetry(SharedPreferences sp, double liveSum, String tariff, int hour) {
        if (!(liveSum >= 50)) return;
        try {
            String tfKey = (tariff != null && !tariff.isEmpty())
                    ? tariff.toLowerCase(new Locale("ru"))
                    : (!activeTariff.isEmpty() ? activeTariff.toLowerCase(new Locale("ru")) : "_all");
            int hr = hour >= 0 ? hour : (activeHour >= 0 ? activeHour : currentHour());
            double ratio = 1.0;
            if (activePredMid >= 60) {
                ratio = liveSum / activePredMid;
                ratio = Math.max(0.65, Math.min(1.65, ratio));
            }
            JSONArray arr = new JSONArray(sp.getString("live_bias", "[]"));
            JSONObject item = new JSONObject();
            item.put("ts", System.currentTimeMillis());
            item.put("tariff", tfKey);
            item.put("hour", hr);
            item.put("liveSum", Math.round(liveSum));
            item.put("ratio", ratio);
            arr.put(item);
            while (arr.length() > 120) arr.remove(0);
            sp.edit().putString("live_bias", arr.toString()).apply();
        } catch (Throwable ignored) {
        }
    }

    private double computeLiveBias(SharedPreferences sp, String tfLow, int curHour) {
        try {
            JSONArray arr = new JSONArray(sp.getString("live_bias", "[]"));
            if (arr.length() == 0) return 1.0;
            long now = System.currentTimeMillis();
            List<Double> ratios = new ArrayList<>();
            List<Double> weights = new ArrayList<>();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject it = arr.optJSONObject(i);
                if (it == null) continue;
                long ageMin = Math.max(0L, (now - it.optLong("ts", now)) / 60000L);
                if (ageMin > 360) continue;
                double r = it.optDouble("ratio", 1.0);
                if (!(r >= 0.65 && r <= 1.65)) continue;
                String oTf = it.optString("tariff", "_all");
                int oHr = it.optInt("hour", curHour);
                double w = Math.exp(-ageMin / 120.0);
                if (!tfLow.isEmpty() && !"_all".equals(oTf)) {
                    w *= tfLow.equals(oTf) ? 2.5 : 0.4;
                }
                int hd = Math.abs(curHour - oHr);
                hd = Math.min(hd, 24 - hd);
                if (hd <= 2) w *= 1.3;
                ratios.add(r);
                weights.add(w);
            }
            if (ratios.isEmpty()) return 1.0;
            double wSum = 0, vSum = 0;
            for (int i = 0; i < ratios.size(); i++) {
                vSum += ratios.get(i) * weights.get(i);
                wSum += weights.get(i);
            }
            if (wSum <= 0) return 1.0;
            return Math.max(0.75, Math.min(1.45, vSum / wSum));
        } catch (Throwable ignored) {
            return 1.0;
        }
    }

    private void ensureIdleOverlay() {
        try {
            ensurePosLoaded();
            SharedPreferences sp = getSharedPreferences("taxi", MODE_PRIVATE);
            JSONObject c = new JSONObject(sp.getString("cfg", "{}"));
            if (!c.optBoolean("on", true)) {
                removeOv();
                return;
            }
            if (ovContainer == null) {
                String initial = isActiveRideKeepValid() ? activeAcceptedMsg : "";
                updateOv(initial);
            }
        } catch (Throwable ignored) {
        }
    }

    private boolean isActiveRideKeepValid() {
        if (activeAcceptedMsg == null || activeAcceptedMsg.isEmpty()) return false;
        return System.currentTimeMillis() - activeAcceptedAt < 3 * 60 * 60 * 1000L;
    }

    private void notePkg(String pk) {
        if (pk.equals(lastPk)) return;
        lastPk = pk;
        SharedPreferences sp = getSharedPreferences("taxi", MODE_PRIVATE);
        String old = sp.getString("pkgs", "");
        if (old.contains(pk)) return;
        String n = pk + (old.isEmpty() ? "" : ", " + old);
        if (n.length() > 200) n = n.substring(0, 200);
        sp.edit().putString("pkgs", n).apply();
    }

    private void collect(AccessibilityNodeInfo n, List<Logic.Item> out, int depth) {
        if (n == null || depth > 35) return;
        CharSequence t = n.getText();
        if (t == null || t.length() == 0) t = n.getContentDescription();
        if (t != null && t.length() > 0) {
            Rect r = new Rect();
            n.getBoundsInScreen(r);
            if (r.width() > 0 && r.height() > 0) out.add(new Logic.Item(t.toString().trim(), r.top, r.left, r.height()));
        }
        for (int i = 0; i < n.getChildCount(); i++) {
            AccessibilityNodeInfo child = n.getChild(i);
            if (child != null) collect(child, out, depth + 1);
        }
    }

    private void doScan() throws Exception {
        ensurePosLoaded();
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return;
        CharSequence rp = root.getPackageName();
        if (rp == null || !isYandex(rp.toString())) return;
        List<Logic.Item> items = new ArrayList<>();
        collect(root, items, 0);
        String text = Logic.rows(items);
        if (text.isEmpty()) return;
        SharedPreferences sp = getSharedPreferences("taxi", MODE_PRIVATE);
        if (!text.equals(lastText)) {
            lastText = text;
            sp.edit().putString("dump", text.length() > 3500 ? text.substring(0, 3500) : text).apply();
            if (Logic.isOrderScreen(text)) queue(sp, text);
        }
        JSONObject c = new JSONObject(sp.getString("cfg", "{}"));
        if (!c.optBoolean("on", true)) {
            removeOv();
            return;
        }

        String tariff = Logic.tariff(text);
        int curHour = currentHour();
        boolean isIncoming = Logic.isIncomingOrderScreen(text);
        if (isIncoming) {
            int surge = Logic.surge(text);
            double km = Logic.tripKm(text);
            boolean minExplicit = Logic.hasExplicitTripMin(text);
            int mins = Logic.tripMin(text);
            if (mins <= 0 && km > 0) {
                mins = estimateMinutesFromKm(km, curHour);
            }

            double baseFare = c.optDouble("baseFare", 120);
            double perKm = c.optDouble("perKm", 22);
            double perMin = c.optDouble("perMin", 8);
            double liveBias = computeLiveBias(sp, tariff == null ? "" : tariff.toLowerCase(new Locale("ru")), curHour);

            EstimateResult est = computePriceEstimate(c.optJSONArray("orders"), tariff, km, mins, minExplicit, surge, baseFare, perKm, perMin, liveBias);

            StringBuilder sb = new StringBuilder();
            if (est.range && est.high > est.low) {
                sb.append("~").append(est.low).append("–").append(est.high).append(" \u20bd");
            } else {
                sb.append("~").append(est.low).append(" \u20bd");
            }
            if (km > 0) sb.append(" · ").append(formatKm(km)).append(" км");
            if (mins > 0) sb.append(" · ").append(mins).append(" мин");
            if (!tariff.isEmpty()) sb.append(" · ").append(tariff);

            String msg = sb.toString();
            saveAcceptedState(msg, est.mid, tariff, curHour);
            sp.edit().putString("last", msg).apply();
            updateOv(msg);
            return;
        }

        double liveTripSum = Logic.liveTripPrice(text);
        if (liveTripSum >= 50) {
            recordLiveTelemetry(sp, liveTripSum, tariff, curHour);
            int liveRounded = (int) Math.round(liveTripSum / 10.0) * 10;
            String tfShow = !tariff.isEmpty() ? tariff : activeTariff;
            String liveMsg = "~" + liveRounded + " \u20bd · в пути" + (!tfShow.isEmpty() ? " · " + tfShow : "");
            saveAcceptedState(liveMsg, liveTripSum, tfShow, curHour);
            sp.edit().putString("last", liveMsg).apply();
            updateOv(liveMsg);
            return;
        }

        if (text.contains("Ваш доход") || text.contains("Детали заказа") || text.contains("Расчёт стоимости") || text.contains("Расчет стоимости")) {
            double doneSum = Logic.completedPrice(text);
            if (doneSum >= 50) {
                recordLiveTelemetry(sp, doneSum, tariff, curHour);
            }
            saveAcceptedState("", 0, "", -1);
            updateOv("");
            return;
        }

        if (isActiveRideKeepValid()) {
            updateOv(activeAcceptedMsg);
        } else {
            updateOv("");
        }
    }

    private int currentHour() {
        return Calendar.getInstance().get(Calendar.HOUR_OF_DAY);
    }

    private int estimateMinutesFromKm(double km, int hour) {
        double avgSpeedKmh = (hour >= 7 && hour <= 10) || (hour >= 17 && hour <= 20)
                ? 18.0
                : (hour >= 0 && hour < 6 ? 34.0 : 24.0);
        return Math.max(4, (int) Math.round((km / avgSpeedKmh) * 60.0));
    }

    private double computeFormulaFare(double baseFare, double perKm, double perMin, double km, int mins) {
        double effKm = km > 0 ? km : 4.0;
        double effMin = mins > 0 ? mins : 12.0;
        double paceRatio = (km > 0 && mins > 0) ? (mins / km) : 2.6;
        double trafficMult = paceRatio > 3.0 ? 1.14 : (paceRatio > 2.3 ? 1.06 : 1.0);
        return (baseFare + effKm * perKm + effMin * perMin) * trafficMult;
    }

    private EstimateResult computePriceEstimate(JSONArray orders, String tariff, double km, int mins, boolean minExplicit, int surge, double baseFare, double perKm, double perMin, double liveBias) {
        double formulaFare = computeFormulaFare(baseFare, perKm, perMin, km, mins);
        String tfLow = tariff == null ? "" : tariff.toLowerCase(new Locale("ru"));
        int curHour = currentHour();

        List<Double> candidates = new ArrayList<>();
        List<Double> weights = new ArrayList<>();
        List<Double> tariffRatios = new ArrayList<>();

        if (orders != null && orders.length() > 0) {
            for (int i = 0; i < orders.length(); i++) {
                JSONObject o = orders.optJSONObject(i);
                if (o == null) continue;
                double oSum = o.optDouble("sum", 0);
                if (!(oSum >= 50)) continue;
                double oKm = o.optDouble("km", 0);
                int oMin = o.optInt("min", 0);
                String oTf = o.optString("tariff", "").toLowerCase(new Locale("ru"));
                int oHour = o.optInt("hour", 12);

                double scaled = oSum;
                if (km > 0 && oKm > 0) {
                    double rKm = km / oKm;
                    if (rKm >= 0.25 && rKm <= 4.0) {
                        double timeBlend = (mins > 0 && oMin > 0) ? (mins / (double) oMin) : rKm;
                        double factor = 0.50 * rKm + 0.50 * Math.max(0.25, Math.min(4.0, timeBlend));
                        scaled = oSum * factor;
                    } else {
                        continue;
                    }
                } else if (mins > 0 && oMin > 0) {
                    double rMin = mins / (double) oMin;
                    if (rMin >= 0.25 && rMin <= 4.0) {
                        scaled = oSum * rMin;
                    } else {
                        continue;
                    }
                }

                if (!tfLow.isEmpty() && !oTf.isEmpty() && tfLow.equals(oTf)) {
                    double baseForHist = computeFormulaFare(baseFare, perKm, perMin, oKm, oMin);
                    if (baseForHist >= 60) {
                        double ratio = oSum / baseForHist;
                        if (ratio >= 0.55 && ratio <= 1.85) tariffRatios.add(ratio);
                    }
                }

                double w = 1.0;
                if (!tfLow.isEmpty() && !oTf.isEmpty()) {
                    w *= tfLow.equals(oTf) ? 3.2 : 0.3;
                }
                if (km > 0 && oKm > 0) {
                    w *= 1.0 / (1.0 + Math.abs(km - oKm) * 0.35);
                }
                if (mins > 0 && oMin > 0) {
                    w *= 1.0 / (1.0 + Math.abs(mins - oMin) * 0.08);
                }
                int hDiff = Math.abs(curHour - oHour);
                hDiff = Math.min(hDiff, 24 - hDiff);
                if (hDiff <= 3) w *= 1.25;

                candidates.add(scaled);
                weights.add(w);
            }
        }

        double bias = 1.0;
        if (tariffRatios.size() >= 2) {
            Collections.sort(tariffRatios);
            bias = tariffRatios.get(tariffRatios.size() / 2);
            bias = Math.max(0.7, Math.min(1.55, bias));
        }

        double calibratedFormula = formulaFare * bias;
        double finalCore = calibratedFormula;

        if (!candidates.isEmpty()) {
            List<Double> sortedVals = new ArrayList<>(candidates);
            Collections.sort(sortedVals);
            int trim = sortedVals.size() >= 6 ? Math.max(1, sortedVals.size() / 6) : 0;
            double wSum = 0;
            double vSum = 0;
            for (int i = trim; i < candidates.size() - trim; i++) {
                double val = candidates.get(i);
                double wt = weights.get(i);
                vSum += val * wt;
                wSum += wt;
            }
            if (wSum > 0) {
                double histCore = vSum / wSum;
                double trust = Math.min(0.84, 0.25 + candidates.size() * 0.06);
                finalCore = histCore * trust + calibratedFormula * (1.0 - trust);
            }
        }

        double totalFare = (Math.max(60.0, finalCore) + Math.max(0, surge)) * liveBias;
        int center = (int) Math.round(totalFare / 10.0) * 10;

        boolean heavyOrUncertain = (mins >= 32) || (!minExplicit && km >= 10) || (candidates.size() < 3 && km >= 12);
        if (!heavyOrUncertain) {
            return new EstimateResult(center, center, false, totalFare);
        }

        double spreadRatio = !minExplicit ? 0.14 : (mins >= 45 ? 0.11 : 0.08);
        int low = (int) Math.round((totalFare * (1.0 - spreadRatio)) / 10.0) * 10;
        int high = (int) Math.round((totalFare * (1.0 + spreadRatio)) / 10.0) * 10;
        low = Math.max(60, low);
        high = Math.max(low + 20, high);
        return new EstimateResult(low, high, true, totalFare);
    }

    private String formatKm(double km) {
        if (Math.abs(km - Math.round(km)) < 0.05) return String.valueOf(Math.round(km));
        return String.format(Locale.US, "%.1f", km);
    }

    private void queue(SharedPreferences sp, String text) {
        try {
            String hs = String.valueOf(text.hashCode());
            if (hs.equals(lastQ)) return;
            lastQ = hs;
            JSONArray a = new JSONArray(sp.getString("queue", "[]"));
            for (int i = 0; i < a.length(); i++) {
                if (a.getJSONObject(i).optString("h").equals(hs)) return;
            }
            JSONObject o = new JSONObject();
            o.put("ts", System.currentTimeMillis());
            o.put("h", hs);
            o.put("text", text);
            a.put(o);
            while (a.length() > 120) a.remove(0);
            sp.edit().putString("queue", a.toString()).apply();
        } catch (Exception ignored) {
        }
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density);
    }

    private void attachDragListener(View target) {
        final int[] startRaw = new int[2];
        final int[] startWin = new int[2];
        final boolean[] moved = new boolean[1];
        target.setOnTouchListener(new View.OnTouchListener() {
            @Override
            public boolean onTouch(View v, MotionEvent ev) {
                if (wm == null || ovLp == null || ovContainer == null) return false;
                switch (ev.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        startRaw[0] = Math.round(ev.getRawX());
                        startRaw[1] = Math.round(ev.getRawY());
                        startWin[0] = ovLp.x;
                        startWin[1] = ovLp.y;
                        moved[0] = false;
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        int dx = Math.round(ev.getRawX()) - startRaw[0];
                        int dy = Math.round(ev.getRawY()) - startRaw[1];
                        if (Math.abs(dx) > dp(4) || Math.abs(dy) > dp(4)) {
                            moved[0] = true;
                        }
                        if (moved[0]) {
                            int maxX = Math.max(dp(140), getResources().getDisplayMetrics().widthPixels / 2 - dp(40));
                            int maxY = Math.max(dp(200), getResources().getDisplayMetrics().heightPixels - dp(120));
                            ovLp.x = Math.max(-maxX, Math.min(maxX, startWin[0] + dx));
                            ovLp.y = Math.max(dp(16), Math.min(maxY, startWin[1] + dy));
                            ovX = ovLp.x;
                            ovY = ovLp.y;
                            try {
                                wm.updateViewLayout(ovContainer, ovLp);
                            } catch (Exception ignored) {
                            }
                        }
                        return true;
                    case MotionEvent.ACTION_UP:
                        if (moved[0]) {
                            savePosition();
                        } else {
                            minimized = !minimized;
                            lastAppliedMin = !minimized;
                            applyOvStyle(lastAppliedText);
                        }
                        return true;
                }
                return false;
            }
        });
    }

    private void ensureOvViews() {
        ensurePosLoaded();
        if (wm == null) wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        if (ovContainer != null) return;

        ovContainer = new LinearLayout(this);
        ovContainer.setOrientation(LinearLayout.HORIZONTAL);
        ovContainer.setGravity(Gravity.CENTER_VERTICAL);
        ovContainer.setPadding(dp(12), dp(6), dp(8), dp(6));

        ovLabel = new TextView(this);
        ovLabel.setTextSize(15);
        ovLabel.setTypeface(Typeface.DEFAULT_BOLD);
        ovLabel.setGravity(Gravity.CENTER_VERTICAL);
        ovLabel.setPadding(0, 0, dp(8), 0);

        ovBtn = new TextView(this);
        ovBtn.setTextSize(15);
        ovBtn.setTypeface(Typeface.DEFAULT_BOLD);
        ovBtn.setGravity(Gravity.CENTER);
        ovBtn.setMinWidth(dp(26));
        ovBtn.setMinHeight(dp(24));
        ovBtn.setPadding(dp(6), 0, dp(6), 0);

        attachDragListener(ovContainer);
        attachDragListener(ovLabel);
        attachDragListener(ovBtn);

        ovContainer.addView(ovLabel);
        ovContainer.addView(ovBtn);

        ovLp = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                PixelFormat.TRANSLUCENT);
        ovLp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        ovLp.x = ovX;
        ovLp.y = ovY >= 0 ? ovY : dp(76);
        wm.addView(ovContainer, ovLp);
    }

    private void applyOvStyle(String text) {
        ensureOvViews();
        GradientDrawable g = new GradientDrawable();
        g.setCornerRadius(dp(12));
        if (minimized) {
            ovLabel.setVisibility(View.GONE);
            g.setColor(Color.argb(175, 34, 34, 32));
            g.setStroke(dp(1), Color.argb(210, 242, 194, 48));
            ovContainer.setBackground(g);
            ovBtn.setTextColor(Color.rgb(242, 194, 48));
            ovBtn.setText(text.isEmpty() ? "□" : "□ " + text.split(" · ")[0]);
            return;
        }
        ovLabel.setVisibility(View.VISIBLE);
        if (text.isEmpty()) {
            g.setColor(Color.argb(135, 34, 34, 32));
            g.setStroke(dp(1), Color.argb(190, 242, 194, 48));
            ovContainer.setBackground(g);
            ovLabel.setTextColor(Color.argb(180, 242, 194, 48));
            ovLabel.setText("—");
            ovBtn.setTextColor(Color.argb(190, 242, 194, 48));
            ovBtn.setText("−");
        } else {
            g.setColor(Color.rgb(242, 194, 48));
            ovContainer.setBackground(g);
            ovLabel.setTextColor(Color.BLACK);
            ovLabel.setText(text);
            ovBtn.setTextColor(Color.BLACK);
            ovBtn.setText("−");
        }
    }

    private void updateOv(String text) {
        if (ovContainer != null && text.equals(lastAppliedText) && minimized == lastAppliedMin) return;
        lastAppliedText = text;
        lastAppliedMin = minimized;
        applyOvStyle(text);
    }

    private void removeOv() {
        lastAppliedText = "";
        if (ovContainer != null) {
            try {
                wm.removeView(ovContainer);
            } catch (Exception ignored) {
            }
            ovContainer = null;
            ovLabel = null;
            ovBtn = null;
            ovLp = null;
        }
    }

    @Override
    public void onDestroy() {
        removeOv();
        super.onDestroy();
    }
}
