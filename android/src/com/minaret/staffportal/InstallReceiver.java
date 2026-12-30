package com.minaret.staffportal;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/** Android's answers while a new version of this app is being installed. Only the system can send them: the receiver is not exported. */
public class InstallReceiver extends BroadcastReceiver {
  @Override public void onReceive(Context c, Intent i) {
    int status = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
      Intent ask = i.getParcelableExtra(Intent.EXTRA_INTENT);
      if (ask != null) { MainActivity.tell("confirm", 100); c.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return; }
    }
    if (status == PackageInstaller.STATUS_SUCCESS) return;
    MainActivity.tell(status == PackageInstaller.STATUS_FAILURE_ABORTED ? "cancelled" : "failed", 0);
  }
}
