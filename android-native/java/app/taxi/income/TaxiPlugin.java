package app.taxi.income;

import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "Taxi")
public class TaxiPlugin extends Plugin {
    private SharedPreferences sp() {
        return getContext().getSharedPreferences("taxi", Context.MODE_PRIVATE);
    }

    private File dbFile() {
        return new File(getContext().getFilesDir(), "taxi_db.json");
    }

    @PluginMethod
    public void saveDb(PluginCall call) {
        String json = call.getString("json");
        if (json == null) {
            call.reject("json is null");
            return;
        }
        try (FileOutputStream out = new FileOutputStream(dbFile())) {
            out.write(json.getBytes(StandardCharsets.UTF_8));
            out.flush();
            call.resolve();
        } catch (Exception ex) {
            call.reject("saveDb failed: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void loadDb(PluginCall call) {
        JSObject r = new JSObject();
        File f = dbFile();
        if (!f.exists()) {
            r.put("json", "");
            call.resolve(r);
            return;
        }
        try (FileInputStream in = new FileInputStream(f);
             BufferedReader br = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
            r.put("json", sb.toString());
            call.resolve(r);
        } catch (Exception ex) {
            r.put("json", "");
            call.resolve(r);
        }
    }

    @PluginMethod
    public void saveBackupFile(PluginCall call) {
        String json = call.getString("json");
        String fileName = call.getString("fileName", "taxi-backup.json");
        if (json == null) {
            call.reject("json is null");
            return;
        }
        if (!fileName.endsWith(".json")) fileName = fileName + ".json";
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        Context ctx = getContext();

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
                values.put(MediaStore.Downloads.MIME_TYPE, "application/json");
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) {
                    call.reject("Cannot create download entry");
                    return;
                }
                try (OutputStream out = ctx.getContentResolver().openOutputStream(uri)) {
                    if (out == null) {
                        call.reject("Cannot open output stream");
                        return;
                    }
                    out.write(bytes);
                    out.flush();
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("path", "Загрузки/" + fileName);
                call.resolve(res);
                return;
            }

            File dlDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            if (!dlDir.exists() && !dlDir.mkdirs()) {
                dlDir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            }
            File outFile = new File(dlDir, fileName);
            try (FileOutputStream out = new FileOutputStream(outFile)) {
                out.write(bytes);
                out.flush();
            }
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("path", outFile.getAbsolutePath());
            call.resolve(res);
        } catch (Exception ex) {
            call.reject("saveBackupFile failed: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void saveConfig(PluginCall call) {
        String j = call.getString("json");
        if (j != null) sp().edit().putString("cfg", j).apply();
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        String en = Settings.Secure.getString(getContext().getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
        boolean on = en != null && en.contains(getContext().getPackageName() + "/");
        JSObject r = new JSObject();
        r.put("enabled", on);
        r.put("dump", sp().getString("dump", ""));
        r.put("last", sp().getString("last", ""));
        r.put("pkgs", sp().getString("pkgs", ""));
        call.resolve(r);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    @PluginMethod
    public void takeDumps(PluginCall call) {
        String q = sp().getString("queue", "[]");
        sp().edit().putString("queue", "[]").apply();
        JSObject r = new JSObject();
        r.put("json", q);
        call.resolve(r);
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String urlStr = call.getString("url");
        String fileName = call.getString("fileName", "taxi.apk");
        final String token = call.getString("token", "");
        if (urlStr == null || urlStr.trim().isEmpty()) {
            call.reject("URL is empty");
            return;
        }
        if (!fileName.endsWith(".apk")) fileName = fileName + ".apk";
        final String finalUrl = urlStr.trim();
        final String finalName = fileName;

        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                try {
                    File dir = new File(getContext().getCacheDir(), "updates");
                    if (!dir.exists() && !dir.mkdirs()) {
                        call.reject("Cannot create updates dir");
                        return;
                    }
                    File outFile = new File(dir, finalName);
                    URL url = new URL(finalUrl);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setInstanceFollowRedirects(true);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    conn.setRequestProperty("User-Agent", "TaxiIncomeUpdater");
                    if (token != null && !token.isEmpty()) {
                        conn.setRequestProperty("Authorization", "Bearer " + token);
                        if (finalUrl.contains("api.github.com")) {
                            conn.setRequestProperty("Accept", "application/octet-stream");
                        }
                    }
                    conn.connect();
                    int code = conn.getResponseCode();
                    if (code < 200 || code >= 300) {
                        call.reject("Download HTTP " + code);
                        return;
                    }
                    long totalBytes = 0;
                    try (InputStream in = conn.getInputStream();
                         FileOutputStream out = new FileOutputStream(outFile)) {
                        byte[] buf = new byte[16384];
                        int len;
                        while ((len = in.read(buf)) != -1) {
                            out.write(buf, 0, len);
                            totalBytes += len;
                        }
                        out.flush();
                    }
                    if (totalBytes < 100000) {
                        call.reject("Downloaded file is too small");
                        return;
                    }
                    Context ctx = getContext();
                    Uri apkUri;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                        apkUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", outFile);
                    } else {
                        apkUri = Uri.fromFile(outFile);
                    }
                    Intent intent = new Intent(Intent.ACTION_VIEW);
                    intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    ctx.startActivity(intent);

                    JSObject res = new JSObject();
                    res.put("ok", true);
                    res.put("bytes", totalBytes);
                    call.resolve(res);
                } catch (Exception ex) {
                    call.reject("Update failed: " + ex.getMessage());
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        }).start();
    }
}
