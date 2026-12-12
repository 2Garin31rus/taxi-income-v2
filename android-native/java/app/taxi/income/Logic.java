package app.taxi.income;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class Logic {
    public static class Item {
        public String t;
        public int top, left, h;
        public Item(String t, int top, int left, int h) { this.t = t; this.top = top; this.left = left; this.h = h; }
    }

    static final Pattern SURGE = Pattern.compile("\\+[\\s\\u00a0\\u202f]*(\\d{1,3}(?:[\\s\\u00a0\\u202f]\\d{3})*|\\d+)(?:[.,](\\d{1,2}))?[\\s\\u00a0\\u202f]*\u20bd?");
    static final Pattern TRIP_DUR = Pattern.compile("Длительность(?:\\s+поездки)?[^\\d\\n]*?(\\d{1,3}):(\\d{2})(?::(\\d{2}))?", Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    static final Pattern KM_PAT = Pattern.compile("(\\d+(?:[.,]\\d+)?)\\s*км");
    static final Pattern MIN_PAT = Pattern.compile("(\\d+)\\s*мин");
    static final Pattern TARIFF_PAT = Pattern.compile("(Комфорт\\+|Комфорт|Эконом|Бизнес|Премьер|Элит|Минивэн|Детский|Доставка|Курьер|Грузовой|Экспресс)", Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    static final Pattern LIVE_PRICE = Pattern.compile("(?:Стоимость\\s+поездки(?:\\s+с\\s+учетом\\s+пробок)?|Итого|Ваш\\s+доход)[^\\d\\n]*?(\\d[\\d \\u00a0\\u202f]*(?:[.,]\\d{1,2})?)\\s*\u20bd?", Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    static final String[] ORDER_MARK = {"Ваш доход", "Расчёт стоимости", "Расчет стоимости", "Номер заказа", "Пробег", "Длительность поездки", "Оплата от пассажира", "Детали заказа"};

    static void flush(StringBuilder sb, List<Item> row) {
        if (row.isEmpty()) return;
        Collections.sort(row, (a, b) -> Integer.compare(a.left, b.left));
        for (int i = 0; i < row.size(); i++) {
            if (i > 0) sb.append(' ');
            sb.append(row.get(i).t);
        }
        sb.append('\n');
    }

    public static String rows(List<Item> in) {
        List<Item> l = new ArrayList<>(in);
        Collections.sort(l, (a, b) -> a.top != b.top ? Integer.compare(a.top, b.top) : Integer.compare(a.left, b.left));
        StringBuilder sb = new StringBuilder();
        List<Item> row = new ArrayList<>();
        int rt = 0;
        for (Item it : l) {
            int tol = Math.max(10, it.h / 2);
            if (!row.isEmpty() && it.top - rt > tol) { flush(sb, row); row.clear(); }
            if (row.isEmpty()) rt = it.top;
            row.add(it);
        }
        flush(sb, row);
        return sb.toString().trim();
    }

    private static boolean isPickupLine(String lineLow) {
        return lineLow.contains("подач") || lineLow.contains("до точки") || lineLow.contains("к клиенту") || lineLow.contains("к пассажиру");
    }

    public static int surge(String t) {
        if (t == null) return 0;
        String norm = t.replace('\u2212', '-');
        Matcher m = SURGE.matcher(norm);
        int best = 0;
        while (m.find()) {
            int start = Math.max(0, m.start() - 40);
            String ctx = norm.substring(start, m.end()).toLowerCase(new Locale("ru"));
            if (ctx.contains("балл") || ctx.contains("лояльност") || ctx.contains("приоритет") || ctx.contains("баланс") || ctx.contains("комисс")) continue;
            boolean hasRuble = m.group(0).contains("\u20bd") || ctx.contains("принять") || ctx.contains("коэф");
            if (!hasRuble) continue;
            String s = m.group(1).replaceAll("[\\s\\u00a0\\u202f]", "");
            try {
                int v = (int) Math.round(Double.parseDouble(s.replace(',', '.')));
                if (v >= 10 && v < 50000 && v > best) best = v;
            } catch (Exception ignored) {}
        }
        return best;
    }

    private static double parseAmount(String raw) {
        if (raw == null) return 0;
        String clean = raw.replaceAll("[\\s\\u00a0\\u202f]", "").replace(',', '.');
        try {
            double v = Double.parseDouble(clean);
            return (v >= 50 && v < 200000) ? v : 0;
        } catch (Exception ignored) {
            return 0;
        }
    }

    public static double liveTripPrice(String t) {
        if (t == null || t.isEmpty()) return 0;
        if (!t.contains("В пути") && !t.contains("Стоимость поездки") && !t.contains("Завершить")) return 0;
        Matcher m = LIVE_PRICE.matcher(t);
        if (m.find()) {
            return parseAmount(m.group(1));
        }
        return 0;
    }

    public static double completedPrice(String t) {
        if (t == null || t.isEmpty()) return 0;
        Matcher m = LIVE_PRICE.matcher(t);
        while (m.find()) {
            double v = parseAmount(m.group(1));
            if (v >= 50) return v;
        }
        return 0;
    }

    public static double tripKm(String t) {
        if (t == null) return 0;
        String[] lines = t.split("\\r?\\n");
        double bestTripKm = 0;
        double fallbackKm = 0;
        for (String line : lines) {
            String low = line.toLowerCase(new Locale("ru"));
            boolean pickup = isPickupLine(low);
            Matcher m = KM_PAT.matcher(line);
            while (m.find()) {
                try {
                    double v = Double.parseDouble(m.group(1).replace(',', '.'));
                    if (v > 0 && v < 1000) {
                        if (!pickup && v > bestTripKm) bestTripKm = v;
                        if (v > fallbackKm) fallbackKm = v;
                    }
                } catch (Exception ignored) {}
            }
        }
        if (bestTripKm > 0) return bestTripKm;
        return fallbackKm;
    }

    public static boolean hasExplicitTripMin(String t) {
        if (t == null || t.isEmpty()) return false;
        if (TRIP_DUR.matcher(t).find()) return true;
        String[] lines = t.split("\\r?\\n");
        for (String line : lines) {
            String low = line.toLowerCase(new Locale("ru"));
            if (isPickupLine(low)) continue;
            if (MIN_PAT.matcher(line).find()) return true;
        }
        return false;
    }

    public static int tripMin(String t) {
        if (t == null) return 0;
        Matcher dur = TRIP_DUR.matcher(t);
        if (dur.find()) {
            try {
                int a = Integer.parseInt(dur.group(1));
                int b = Integer.parseInt(dur.group(2));
                int total = dur.group(3) != null
                        ? (a * 60 + b + (int) Math.round(Integer.parseInt(dur.group(3)) / 60.0))
                        : (int) Math.round(a + b / 60.0);
                if (total > 0 && total < 1440) return total;
            } catch (Exception ignored) {}
        }
        String[] lines = t.split("\\r?\\n");
        int bestTripMin = 0;
        int fallbackMin = 0;
        for (String line : lines) {
            String low = line.toLowerCase(new Locale("ru"));
            boolean pickup = isPickupLine(low);
            Matcher m = MIN_PAT.matcher(line);
            while (m.find()) {
                try {
                    int v = Integer.parseInt(m.group(1));
                    if (v > 0 && v < 1440) {
                        if (!pickup && v > bestTripMin) bestTripMin = v;
                        if (v > fallbackMin) fallbackMin = v;
                    }
                } catch (Exception ignored) {}
            }
        }
        if (bestTripMin > 0) return bestTripMin;
        return fallbackMin;
    }

    public static String tariff(String t) {
        if (t == null) return "";
        Matcher m = TARIFF_PAT.matcher(t);
        return m.find() ? m.group(1) : "";
    }

    public static boolean isIncomingOrderScreen(String t) {
        if (t == null || t.isEmpty()) return false;
        if (t.contains("Предзаказы") || t.contains("Обновили предзаказы")) return false;
        if (t.contains("Поехали") || t.contains("Сбросить") || t.contains("Варианты маршрута")) return false;
        if (t.contains("На месте") || t.contains("В пути") || t.contains("Завершить") || t.contains("Ваш доход") || t.contains("Детали заказа")) return false;
        return t.contains("Принять") || t.contains("Пропустить") || t.contains("подача");
    }

    public static boolean isOrderScreen(String t) {
        if (t == null || t.isEmpty()) return false;
        if (t.toLowerCase(new Locale("ru")).contains("последние заказы")
                && !t.contains("Расчёт стоимости") && !t.contains("Расчет стоимости") && !t.contains("Детали заказа")) {
            return false;
        }
        for (String m : ORDER_MARK) if (t.contains(m)) return true;
        return false;
    }
}
