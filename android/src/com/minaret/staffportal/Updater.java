package com.minaret.staffportal;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Fetches the newest app from the portal's own address and hands it to Android. Android itself refuses a file that is not signed with the
 * same key as this app, so a changed file cannot take its place.
 */
final class Updater {
  private static final long MOST = 50L * 1024 * 1024;
  private static boolean running;

  static void start(final Context any, final Uri home) {
    final Context c = any.getApplicationContext();
    synchronized (Updater.class) { if (running) return; running = true; }
    new Thread(new Runnable() { @Override public void run() {
      File f = new File(c.getCacheDir(), "update.apk");
      try {
        MainActivity.tell("loading", 0); fetch(home, f);
        PackageManager pm = c.getPackageManager();
        PackageInfo next = pm.getPackageArchiveInfo(f.getPath(), 0), now = pm.getPackageInfo(c.getPackageName(), 0);
        if (next == null || !c.getPackageName().equals(next.packageName)) throw new IOException("not this app");
        if (next.versionCode <= now.versionCode) { MainActivity.tell("newest", 100); return; }
        MainActivity.tell("installing", 100); install(c, f);
      } catch (Exception e) { MainActivity.tell("failed", 0); }
      finally { f.delete(); synchronized (Updater.class) { running = false; } }
    } }, "update").start();
  }

  private static void fetch(Uri home, File to) throws IOException {
    HttpURLConnection h = (HttpURLConnection) new URL(home + "/app/Minaret-Staff.apk").openConnection();
    h.setInstanceFollowRedirects(false); h.setUseCaches(false); h.setConnectTimeout(20000); h.setReadTimeout(30000);
    try {
      if (h.getResponseCode() != 200) throw new IOException("status " + h.getResponseCode());
      long all = h.getContentLength(), done = 0; int shown = -1; byte[] b = new byte[16384];
      try (InputStream in = h.getInputStream(); OutputStream out = new FileOutputStream(to)) {
        for (int n; (n = in.read(b)) > 0;) {
          out.write(b, 0, n); done += n; if (done > MOST) throw new IOException("too large");
          int p = all > 0 ? (int) (done * 100 / all) : 0; if (p / 5 != shown) { shown = p / 5; MainActivity.tell("loading", p); }
        }
      }
      if (all > 0 && done != all) throw new IOException("cut off");
    } finally { h.disconnect(); }
  }

  private static void install(Context c, File f) throws IOException {
    PackageInstaller pi = c.getPackageManager().getPackageInstaller();
    for (PackageInstaller.SessionInfo old : pi.getMySessions()) try { pi.abandonSession(old.getSessionId()); } catch (RuntimeException e) { /* already gone */ }
    PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
    p.setAppPackageName(c.getPackageName()); p.setSize(f.length());
    // From Android 12 on, an app that installed itself before may update itself without another question. Older phones ask once each time.
    if (Build.VERSION.SDK_INT >= 31) try { PackageInstaller.SessionParams.class.getMethod("setRequireUserAction", int.class).invoke(p, 2); } catch (ReflectiveOperationException e) { /* then Android asks */ }
    int id = pi.createSession(p);
    PackageInstaller.Session s = pi.openSession(id);
    try {
      try (InputStream in = new FileInputStream(f); OutputStream out = s.openWrite("app", 0, f.length())) {
        byte[] b = new byte[65536]; for (int n; (n = in.read(b)) > 0;) out.write(b, 0, n); s.fsync(out);
      }
      // Android adds its answer to this intent, so it must be changeable (FLAG_MUTABLE). It names one receiver of this app and nothing else.
      int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? 0x02000000 : 0);
      s.commit(PendingIntent.getBroadcast(c, id, new Intent(c, InstallReceiver.class), flags).getIntentSender());
    } catch (IOException | RuntimeException e) { s.abandon(); throw e; }
    finally { s.close(); }
  }
  private Updater() { }
}
