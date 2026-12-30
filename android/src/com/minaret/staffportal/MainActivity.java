package com.minaret.staffportal;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.util.Base64;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.ref.WeakReference;

/** The staff portal in its own window. All rules, accounts and records stay on the server; the app keeps nothing but the browser's own storage. */
public class MainActivity extends Activity {
  private static final int PICK = 1, STORAGE = 2;
  private WebView web;
  private View cover, progress, offline;
  private Uri home;
  private String bridge;
  private boolean failed, shown;
  /** Without a connection the app tries again by itself, so nobody has to press the button. */
  private static final int AGAIN_MS = 10_000;
  private final Handler clock = new Handler(Looper.getMainLooper());
  private final Runnable again = new Runnable() { @Override public void run() { if (failed && shown) load(); } };
  private ValueCallback<Uri[]> picking;
  private static WeakReference<MainActivity> open = new WeakReference<>(null);

  /** Tells the page how the update of the app is going: loading, installing, confirm, cancelled, failed or newest. */
  static void tell(final String state, final int percent) {
    final MainActivity a = open.get(); if (a == null) return;
    a.runOnUiThread(new Runnable() { @Override public void run() { if (!a.isDestroyed()) a.web.evaluateJavascript("window.minaretUpdate && window.minaretUpdate('" + state + "'," + percent + ")", null); } });
  }

  @Override protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    setContentView(R.layout.main);
    open = new WeakReference<>(this);
    home = Uri.parse(getString(R.string.address));
    bridge = read(R.raw.bridge);
    cover = findViewById(R.id.cover); progress = findViewById(R.id.progress); offline = findViewById(R.id.offline);
    findViewById(R.id.retry).setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { open(); } });
    web = new WebView(this);
    ((FrameLayout) findViewById(R.id.root)).addView(web, 0, new FrameLayout.LayoutParams(-1, -1));
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    // Holds the key of this phone, so that it stays registered.
    s.setDomStorageEnabled(true); s.setDatabaseEnabled(true);
    s.setAllowFileAccess(false); s.setAllowContentAccess(true); s.setGeolocationEnabled(false);
    s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    s.setUserAgentString(s.getUserAgentString() + " MinaretStaffApp/1.4");
    CookieManager.getInstance().setAcceptCookie(true);
    CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
    web.addJavascriptInterface(new Bridge(), "MinaretApp");
    web.setWebViewClient(new Pages());
    web.setWebChromeClient(new Chooser());
    if (saved == null || web.restoreState(saved) == null) open();
  }

  private void open() {
    offline.setVisibility(View.GONE); progress.setVisibility(View.VISIBLE); cover.setVisibility(View.VISIBLE); load();
  }
  private void load() {
    failed = false; clock.removeCallbacks(again);
    String now = web.getUrl();
    web.loadUrl(now != null && ours(Uri.parse(now)) ? now : home.toString());
  }
  private void fail() { failed = true; progress.setVisibility(View.GONE); offline.setVisibility(View.VISIBLE); cover.setVisibility(View.VISIBLE); clock.removeCallbacks(again); if (shown) clock.postDelayed(again, AGAIN_MS); }
  private boolean ours(Uri u) { return "https".equals(u.getScheme()) && home.getHost().equalsIgnoreCase(u.getHost()) && u.getPort() == -1; }

  private class Pages extends WebViewClient {
    /** Only the portal opens inside the app, because only the portal may use the bridge. Everything else goes to the phone. */
    @Override public boolean shouldOverrideUrlLoading(WebView v, String url) {
      Uri u = Uri.parse(url);
      if (ours(u)) return false;
      String scheme = u.getScheme();
      if ("https".equals(scheme) || "http".equals(scheme) || "tel".equals(scheme) || "mailto".equals(scheme)) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException e) { /* nothing on this phone opens it */ }
      }
      return true;
    }
    @Override public void onPageStarted(WebView v, String url, Bitmap icon) { v.evaluateJavascript(bridge, null); }
    @Override public void onPageFinished(WebView v, String url) {
      v.evaluateJavascript(bridge, null);
      if (!failed) cover.setVisibility(View.GONE);
      CookieManager.getInstance().flush();
    }
    @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) { if (r.isForMainFrame()) fail(); }
    @Override public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse e) { if (r.isForMainFrame() && e.getStatusCode() >= 500) fail(); }
  }

  private class Chooser extends WebChromeClient {
    @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams p) {
      if (picking != null) picking.onReceiveValue(null);
      picking = done;
      boolean pictures = p.getAcceptTypes().length > 0;
      for (String t : p.getAcceptTypes()) pictures &= t.trim().startsWith("image/");
      Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(pictures ? "image/*" : "*/*");
      try { startActivityForResult(i, PICK); } catch (ActivityNotFoundException e) { picking = null; return false; }
      return true;
    }
  }
  @Override protected void onActivityResult(int request, int result, Intent data) {
    super.onActivityResult(request, result, data);
    if (request != PICK || picking == null) return;
    picking.onReceiveValue(result == RESULT_OK && data != null && data.getData() != null ? new Uri[] { data.getData() } : null);
    picking = null;
  }

  /** What the page may ask of the phone: to save a file it has made, to print, and to bring the app itself up to date. */
  private class Bridge {
    @JavascriptInterface public void update() { Updater.start(MainActivity.this, home); }
    @JavascriptInterface public void save(String base64, String name, String type) {
      final String clean = name == null || name.trim().isEmpty() ? "minaret-file" : name.replaceAll("[^\\p{L}\\p{N} ._()-]", "_").replaceAll("^\\.+", "_");
      if (Build.VERSION.SDK_INT < 29 && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
        requestPermissions(new String[] { Manifest.permission.WRITE_EXTERNAL_STORAGE }, STORAGE); say(getString(R.string.allow_storage)); return;
      }
      try {
        byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
        if (bytes.length == 0) throw new IOException("empty");
        String mime = type == null || type.isEmpty() ? "application/octet-stream" : type.split(";")[0].trim();
        if (Build.VERSION.SDK_INT >= 29) store(bytes, clean, mime); else storeOld(bytes, clean);
        say(getString(R.string.saved, clean));
      } catch (IOException | RuntimeException e) { say(getString(R.string.not_saved)); }
    }
    @JavascriptInterface public void print(final String title) {
      runOnUiThread(new Runnable() { @Override public void run() {
        String job = title == null || title.isEmpty() ? getString(R.string.app_name) : title;
        ((PrintManager) getSystemService(Context.PRINT_SERVICE)).print(job, web.createPrintDocumentAdapter(job), new PrintAttributes.Builder().build());
      } });
    }
  }
  private void store(byte[] bytes, String name, String mime) throws IOException {
    ContentValues v = new ContentValues();
    v.put("_display_name", name); v.put("mime_type", mime); v.put("relative_path", Environment.DIRECTORY_DOWNLOADS); v.put("is_pending", 1);
    Uri u = getContentResolver().insert(Uri.parse("content://media/external/downloads"), v);
    if (u == null) throw new IOException("no place");
    try (OutputStream o = getContentResolver().openOutputStream(u)) { if (o == null) throw new IOException("no stream"); o.write(bytes); }
    catch (IOException e) { getContentResolver().delete(u, null, null); throw e; }
    ContentValues done = new ContentValues(); done.put("is_pending", 0); getContentResolver().update(u, done, null, null);
  }
  private void storeOld(byte[] bytes, String name) throws IOException {
    File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), f = new File(dir, name);
    if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no folder");
    int dot = name.lastIndexOf('.');
    for (int n = 1; f.exists(); n++) f = new File(dir, dot > 0 ? name.substring(0, dot) + " (" + n + ")" + name.substring(dot) : name + " (" + n + ")");
    try (OutputStream o = new FileOutputStream(f)) { o.write(bytes); }
  }
  private void say(final String text) { runOnUiThread(new Runnable() { @Override public void run() { Toast.makeText(MainActivity.this, text, Toast.LENGTH_LONG).show(); } }); }
  private String read(int id) {
    try (InputStream in = getResources().openRawResource(id)) {
      ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] b = new byte[4096];
      for (int n; (n = in.read(b)) > 0;) out.write(b, 0, n);
      return out.toString("UTF-8");
    } catch (IOException e) { throw new IllegalStateException(e); }
  }

  @Override public void onBackPressed() { if (cover.getVisibility() != View.VISIBLE && web.canGoBack()) web.goBack(); else moveTaskToBack(true); }
  @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }
  @Override protected void onPause() { super.onPause(); shown = false; clock.removeCallbacks(again); web.onPause(); CookieManager.getInstance().flush(); }
  @Override protected void onResume() { super.onResume(); shown = true; web.onResume(); if (failed) load(); }
  @Override protected void onDestroy() { clock.removeCallbacks(again); ((FrameLayout) web.getParent()).removeView(web); web.destroy(); super.onDestroy(); }
}
