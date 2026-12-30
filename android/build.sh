#!/bin/bash
# Builds and signs the Android app with free tools (Debian packages aapt, zipalign, apksigner, libandroid-23-java, and Google's R8).
#   R8=/path/r8.jar KEYSTORE=/path/minaret.jks KEYPASS_FILE=/path/password.txt ./build.sh out.apk
set -euo pipefail
cd "$(dirname "$0")"; OUT=$(realpath -m "$1"); T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; J=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
mkdir -p "$T/gen" "$T/cls"
aapt package -f -m -J "$T/gen" -M AndroidManifest.xml -S res -I "$J" -F "$T/a.apk"
javac -nowarn --release 8 -cp "$J" -d "$T/cls" $(find src "$T/gen" -name '*.java')
printf -- '-keepattributes *Annotation*\n-keep class com.minaret.staffportal.MainActivity { public protected *; }\n-keep class com.minaret.staffportal.InstallReceiver { public *; }\n-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }\n' >"$T/rules"
java -cp "$R8" com.android.tools.r8.R8 --release --min-api 24 --lib "$J" --pg-conf "$T/rules" --output "$T" $(find "$T/cls" -name '*.class')
(cd "$T" && aapt add a.apk classes.dex >/dev/null); zipalign -f 4 "$T/a.apk" "$T/b.apk"
apksigner sign --ks "$KEYSTORE" --ks-pass "file:$KEYPASS_FILE" --out "$OUT" "$T/b.apk"; rm -f "$OUT.idsig"
