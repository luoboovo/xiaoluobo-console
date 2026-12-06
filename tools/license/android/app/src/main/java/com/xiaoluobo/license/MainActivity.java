package com.xiaoluobo.license;

// 小萝卜授权助手（安卓版）：一个 WebView，界面和电脑版共用（assets 里的 index.html / app.js），
// 签名逻辑在 license-core.js；这里只负责加密保存（安卓密钥库）、联网、选文件、剪贴板。
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public class MainActivity extends Activity {
    // 网页从这个假的 https 地址加载（内容来自 assets），这样浏览器的加密功能可用。
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String KEY_ALIAS = "xiaoluobo-license-tool";
    private static final int PICK = 1, SAVE = 2;
    private static final String BUCKET_HOST = "xiaoluobo-update-1300851355.cos.ap-shanghai.myqcloud.com";

    private WebView web;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Handler main = new Handler(Looper.getMainLooper());
    private String pickId, saveId, saveText;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.parseColor("#e8f0f6"));
        getWindow().getDecorView().setSystemUiVisibility(android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.addJavascriptInterface(new Bridge(), "XLBNative");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!ORIGIN.equals(uri.getScheme() + "://" + uri.getHost())) return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", null, null);
                String path = uri.getPath() == null || uri.getPath().equals("/") ? "index.html" : uri.getPath().substring(1);
                try {
                    return new WebResourceResponse(mime(path), "utf-8", getAssets().open("web/" + path));
                } catch (Exception e) {
                    return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null);
                }
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setMessage(message).setPositiveButton("好", (d, w) -> result.confirm()).setOnCancelListener(d -> result.confirm()).show();
                return true;
            }
            @Override
            public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setMessage(message)
                        .setPositiveButton("确定", (d, w) -> result.confirm())
                        .setNegativeButton("取消", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel()).show();
                return true;
            }
        });
        setContentView(web);
        web.loadUrl(ORIGIN + "/index.html");
    }

    private static String mime(String path) {
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".js")) return "text/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    // —— 安卓密钥库：私钥和腾讯云密钥用 AES-GCM 加密后存本机，钥匙本身不出密钥库 ——
    private SecretKey storeKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build());
        return gen.generateKey();
    }

    private File file(String name) {
        if (!name.matches("[A-Za-z0-9._-]{1,60}")) throw new IllegalArgumentException("bad name");
        return new File(getFilesDir(), name);
    }

    private static byte[] readAll(InputStream in, int limit) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) {
            out.write(buf, 0, n);
            if (out.size() > limit) throw new Exception("文件太大");
        }
        in.close();
        return out.toByteArray();
    }

    private void writeFile(File target, byte[] data) throws Exception {
        File temp = new File(target.getPath() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(temp)) { out.write(data); out.getFD().sync(); }
        if (!temp.renameTo(target)) throw new Exception("保存失败");
    }

    private static String ok(Object value) {
        try { return new JSONObject().put("ok", true).put("value", value == null ? JSONObject.NULL : value).toString(); }
        catch (Exception e) { return "{\"ok\":false,\"error\":\"内部错误\"}"; }
    }
    private static String fail(Exception e) {
        try { return new JSONObject().put("ok", false).put("error", e.getMessage() == null ? e.toString() : e.getMessage()).toString(); }
        catch (Exception x) { return "{\"ok\":false,\"error\":\"内部错误\"}"; }
    }

    private void done(String id, boolean success, String payload) {
        main.post(() -> web.evaluateJavascript("window.__xlbDone(" + JSONObject.quote(id) + "," + success + "," + JSONObject.quote(payload == null ? "" : payload) + ")", null));
    }

    private class Bridge {
        @JavascriptInterface public String version() {
            try { return ok(getPackageManager().getPackageInfo(getPackageName(), 0).versionName); } catch (Exception e) { return fail(e); }
        }
        @JavascriptInterface public String copy(String text) {
            try {
                main.post(() -> ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("激活码", text)));
                return ok(true);
            } catch (Exception e) { return fail(e); }
        }
        @JavascriptInterface public String read(String name) {
            try {
                File f = file(name);
                return ok(f.exists() ? new String(readAll(new java.io.FileInputStream(f), 32 << 20), StandardCharsets.UTF_8) : "");
            } catch (Exception e) { return fail(e); }
        }
        @JavascriptInterface public String write(String name, String text) {
            try { writeFile(file(name), text.getBytes(StandardCharsets.UTF_8)); return ok(true); } catch (Exception e) { return fail(e); }
        }
        @JavascriptInterface public String remove(String name) {
            try { file(name + ".bin").delete(); file(name).delete(); return ok(true); } catch (Exception e) { return fail(e); }
        }
        @JavascriptInterface public String secretWrite(String name, String text) {
            try {
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.ENCRYPT_MODE, storeKey());
                byte[] iv = c.getIV(), body = c.doFinal(text.getBytes(StandardCharsets.UTF_8));
                String data = Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(body, Base64.NO_WRAP);
                writeFile(file(name + ".bin"), data.getBytes(StandardCharsets.UTF_8));
                return ok(true);
            } catch (Exception e) { return fail(new Exception("加密保存失败：" + e.getMessage())); }
        }
        @JavascriptInterface public String secretRead(String name) {
            try {
                File f = file(name + ".bin");
                if (!f.exists()) return ok("");
                String[] parts = new String(readAll(new java.io.FileInputStream(f), 1 << 20), StandardCharsets.UTF_8).split(":");
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.DECRYPT_MODE, storeKey(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
                return ok(new String(c.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8));
            } catch (Exception e) { return fail(new Exception("读不出保存的钥匙，请重新导入")); }
        }

        // 异步：结果通过 window.__xlbDone(id, ok, json) 回到网页。
        @JavascriptInterface public void start(String id, String method, String argsJson) {
            try {
                JSONObject args = new JSONObject(argsJson);
                switch (method) {
                    case "http": pool.execute(() -> http(id, args)); break;
                    case "pickText": main.post(() -> {
                        pickId = id;
                        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                        startActivityForResult(i, PICK);
                    }); break;
                    case "saveText": main.post(() -> {
                        saveId = id; saveText = args.optString("text");
                        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/json").putExtra(Intent.EXTRA_TITLE, args.optString("name"));
                        startActivityForResult(i, SAVE);
                    }); break;
                    default: done(id, false, "不支持的操作");
                }
            } catch (Exception e) { done(id, false, e.getMessage()); }
        }
    }

    // 只连自家存储桶和兑换码云函数。
    private void http(String id, JSONObject args) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(args.getString("url"));
            boolean allowed = BUCKET_HOST.equals(url.getHost()) || url.getHost().endsWith(".tencentscf.com"); // 存储桶 + 兑换码云函数
            if (!"https".equals(url.getProtocol()) || !allowed) throw new Exception("不允许连接这个地址");
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setUseCaches(false);
            String method = args.getString("method");
            conn.setRequestMethod(method);
            JSONObject headers = args.optJSONObject("headers");
            if (headers != null) for (Iterator<String> it = headers.keys(); it.hasNext(); ) {
                String k = it.next();
                if (k.equalsIgnoreCase("host") || k.equalsIgnoreCase("content-length")) continue; // 系统自己会带，和签名里的一样
                conn.setRequestProperty(k, headers.getString(k));
            }
            if (!args.isNull("body") && args.has("body")) {
                byte[] body = args.getString("body").getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(body.length);
                try (OutputStream out = conn.getOutputStream()) { out.write(body); }
            }
            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : (method.equals("HEAD") ? null : conn.getInputStream());
            String text = in == null ? "" : new String(readAll(in, 4 << 20), StandardCharsets.UTF_8);
            done(id, true, new JSONObject().put("status", status).put("text", text).toString());
        } catch (Exception e) {
            done(id, false, "连不上腾讯云：" + (e.getMessage() == null ? e.toString() : e.getMessage()));
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private String displayName(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Exception ignored) {}
        return uri.getLastPathSegment();
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (request == PICK && pickId != null) {
            String id = pickId; pickId = null;
            if (uri == null) { done(id, true, ""); return; }
            pool.execute(() -> {
                try {
                    String text = new String(readAll(getContentResolver().openInputStream(uri), 8 << 20), StandardCharsets.UTF_8);
                    done(id, true, new JSONObject().put("name", displayName(uri)).put("text", text).toString());
                } catch (Exception e) { done(id, false, "读不了这个文件：" + e.getMessage()); }
            });
        } else if (request == SAVE && saveId != null) {
            String id = saveId, text = saveText; saveId = null; saveText = null;
            if (uri == null) { done(id, true, ""); return; }
            pool.execute(() -> {
                try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                    out.write(text.getBytes(StandardCharsets.UTF_8));
                    done(id, true, JSONObject.quote(displayName(uri)));
                } catch (Exception e) { done(id, false, "保存失败：" + e.getMessage()); }
            });
        }
    }

    @Override
    protected void onDestroy() {
        pool.shutdownNow();
        super.onDestroy();
    }
}
