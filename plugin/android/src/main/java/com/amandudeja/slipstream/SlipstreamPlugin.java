package com.amandudeja.slipstream;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.plugin.WebView;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.util.UUID;

/**
 * The native part of Slipstream on Android. It keeps track of which downloaded
 * version should load, tells Capacitor which folder to serve, and rolls back to
 * the last version that worked if a new one doesn't call ready() in time.
 * Downloading, checking and unpacking happen in JavaScript (src/core.js).
 */
@CapacitorPlugin(name = "Slipstream")
public class SlipstreamPlugin extends Plugin {
    private static final String PREFS = "SlipstreamPlugin";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Runnable timer;

    private SharedPreferences prefs() { return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
    private File base() { return new File(getContext().getFilesDir(), "slipstream"); }

    private JSONObject read(String key) {
        String s = prefs().getString(key, null);
        if (s == null) return null;
        try { return new JSONObject(s); } catch (JSONException e) { return null; }
    }
    private void write(String key, JSONObject value) {
        SharedPreferences.Editor e = prefs().edit();
        if (value == null) e.remove(key); else e.putString(key, value.toString());
        e.commit();
    }

    /** The folder Capacitor serves on the next launch: a downloaded one, or the built-in files. */
    private void persistServerPath(String name) {
        SharedPreferences.Editor e = getContext().getSharedPreferences(WebView.WEBVIEW_PREFS_NAME, Context.MODE_PRIVATE).edit();
        if (name == null) e.putString(WebView.CAP_SERVER_PATH, "public");
        else e.putString(WebView.CAP_SERVER_PATH, new File(base(), name).getPath());
        e.commit();
    }

    @Override
    public void load() {
        if (prefs().getString("deviceId", null) == null) prefs().edit().putString("deviceId", UUID.randomUUID().toString()).commit();
        if (read("pending") == null) return;
        int attempts = prefs().getInt("attempts", 0);
        if (attempts >= 1) { rollBack(true); return; }
        prefs().edit().putInt("attempts", attempts + 1).commit();
        int timeout = getConfig().getInt("readyTimeout", 10000);
        timer = () -> { if (read("pending") != null) rollBack(true); };
        handler.postDelayed(timer, timeout);
    }

    private void rollBack(boolean reloadNow) {
        JSONObject pending = read("pending");
        if (pending == null) return;
        JSONObject rolled = new JSONObject();
        try { rolled.put("bundle", pending.optString("bundle")); rolled.put("version", pending.optString("version")); } catch (JSONException ignored) { }
        write("rolledBack", rolled);
        write("pending", null);
        prefs().edit().putInt("attempts", 0).commit();
        JSONObject current = read("current");
        final String name = current == null ? null : current.optString("name", null);
        persistServerPath(name);
        if (reloadNow && getBridge() != null) {
            handler.post(() -> {
                if (name == null) getBridge().setServerAssetPath("public");
                else getBridge().setServerBasePath(new File(base(), name).getPath());
                getBridge().reload();
            });
        }
    }

    private static Object orNull(JSONObject o) { return o == null ? JSONObject.NULL : o; }

    @PluginMethod
    public void getState(PluginCall call) {
        JSObject r = new JSObject();
        r.put("deviceId", prefs().getString("deviceId", ""));
        r.put("platform", "android");
        String version = "";
        try { version = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName; } catch (Exception ignored) { }
        r.put("nativeVersion", version);
        r.put("current", orNull(read("current")));
        r.put("pending", orNull(read("pending")));
        r.put("rolledBack", orNull(read("rolledBack")));
        r.put("directory", "DATA");
        r.put("base", "slipstream");
        JSObject cfg = new JSObject();
        cfg.put("server", getConfig().getString("server", ""));
        cfg.put("app", getConfig().getString("app", ""));
        cfg.put("channel", getConfig().getString("channel", "production"));
        cfg.put("publicKey", getConfig().getString("publicKey", ""));
        r.put("config", cfg);
        call.resolve(r);
    }

    @PluginMethod
    public void setNext(PluginCall call) {
        String name = call.getString("name"), bundle = call.getString("bundle"), version = call.getString("version");
        if (name == null || !name.startsWith("ss-") || name.contains("/") || bundle == null || version == null) { call.reject("setNext needs name, bundle and version"); return; }
        if (!new File(new File(base(), name), "index.html").exists()) { call.reject("The downloaded version has no index.html"); return; }
        JSONObject p = new JSONObject();
        try { p.put("name", name); p.put("bundle", bundle); p.put("version", version); } catch (JSONException ignored) { }
        write("pending", p);
        prefs().edit().putInt("attempts", 0).commit();
        persistServerPath(name);
        call.resolve();
    }

    @PluginMethod
    public void confirm(PluginCall call) {
        JSONObject pending = read("pending");
        JSObject r = new JSObject();
        if (pending == null || prefs().getInt("attempts", 0) < 1) { r.put("applied", JSONObject.NULL); call.resolve(r); return; }
        if (timer != null) handler.removeCallbacks(timer);
        write("current", pending);
        write("pending", null);
        prefs().edit().putInt("attempts", 0).commit();
        r.put("applied", pending);
        call.resolve(r);
    }

    @PluginMethod
    public void reset(PluginCall call) {
        write("current", null);
        write("pending", null);
        prefs().edit().putInt("attempts", 0).commit();
        persistServerPath(null);
        call.resolve();
    }

    @PluginMethod
    public void clearRolledBack(PluginCall call) {
        write("rolledBack", null);
        call.resolve();
    }
}
