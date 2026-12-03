#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SDK_DIR="${ANDROID_SDK_ROOT:-/tmp/android-sdk}"
BUILD_TOOLS="$SDK_DIR/build-tools/34.0.0"
PLATFORM_JAR="$SDK_DIR/platforms/android-34/android.jar"
WORK_DIR="/tmp/kitta-apk-build"

if [ ! -f "$PLATFORM_JAR" ] || { [ ! -f "$BUILD_TOOLS/aapt2" ] && [ ! -f "$BUILD_TOOLS/aapt2.exe" ]; }; then
  echo "Android SDK 34 not found at $SDK_DIR" >&2
  exit 1
fi

# Resolve build-tools binaries across platforms (.exe/.bat on Windows).
bt() {
  local name="$1"
  for ext in "" ".exe" ".bat" ".cmd"; do
    if [ -f "$BUILD_TOOLS/$name$ext" ]; then
      printf '%s' "$BUILD_TOOLS/$name$ext"
      return 0
    fi
  done
  echo "Missing build-tools binary: $name" >&2
  return 1
}
AAPT2="$(bt aapt2)"
D8="$(bt d8)"
ZIPALIGN="$(bt zipalign)"
APKSIGNER="$(bt apksigner)"

if [ ! -f "$ROOT_DIR/dist/index.html" ]; then
  echo "dist/index.html not found â€” run 'npm run build' first." >&2
  exit 1
fi

rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR"/{res/mipmap-hdpi,res/mipmap-xhdpi,res/mipmap-xxhdpi,res/mipmap-xxxhdpi,res/values,gen,classes,dex,assets/www}

# 1. Copy compiled web bundle into assets/www
cp -r "$ROOT_DIR/dist/"* "$WORK_DIR/assets/www/"

# 2. Copy Android resources and launcher icons
cp "$ROOT_DIR/android-src/res/values/styles.xml" "$WORK_DIR/res/values/styles.xml"
cp "$ROOT_DIR/public/pwa-192x192.png" "$WORK_DIR/res/mipmap-hdpi/ic_launcher.png"
cp "$ROOT_DIR/public/pwa-192x192.png" "$WORK_DIR/res/mipmap-xhdpi/ic_launcher.png"
cp "$ROOT_DIR/public/pwa-512x512.png" "$WORK_DIR/res/mipmap-xxhdpi/ic_launcher.png"
cp "$ROOT_DIR/public/pwa-512x512.png" "$WORK_DIR/res/mipmap-xxxhdpi/ic_launcher.png"

# javac (not just java) is required for the optional icon resize step.
if command -v javac >/dev/null 2>&1 && [ -f "$ROOT_DIR/src/assets/images/kitta_mobile_ai_icon.jpg" ]; then
  cat > "$WORK_DIR/ResizeIcon.java" <<'EOF'
import java.awt.*;
import java.awt.geom.RoundRectangle2D;
import java.awt.image.BufferedImage;
import java.io.File;
import javax.imageio.ImageIO;

public class ResizeIcon {
  public static void main(String[] args) throws Exception {
    BufferedImage src = ImageIO.read(new File(args[0]));
    int[] sizes = {72, 96, 144, 192};
    String[] dirs = {"mipmap-hdpi", "mipmap-xhdpi", "mipmap-xxhdpi", "mipmap-xxxhdpi"};
    for (int i = 0; i < sizes.length; i++) {
      int s = sizes[i];
      BufferedImage out = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
      Graphics2D g = out.createGraphics();
      g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC);
      g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
      g.setClip(new RoundRectangle2D.Float(0, 0, s, s, s * 0.22f, s * 0.22f));
      g.drawImage(src, 0, 0, s, s, null);
      g.dispose();
      ImageIO.write(out, "png", new File(args[1] + "/" + dirs[i] + "/ic_launcher.png"));
    }
  }
}
EOF
  javac "$WORK_DIR/ResizeIcon.java"
  java -Djava.awt.headless=true -cp "$WORK_DIR" ResizeIcon \
    "$ROOT_DIR/src/assets/images/kitta_mobile_ai_icon.jpg" \
    "$WORK_DIR/res" || true
fi

# 3. Compile Android resources with aapt2
"$AAPT2" compile --dir "$WORK_DIR/res" -o "$WORK_DIR/compiled_res.zip"
"$AAPT2" link \
  -o "$WORK_DIR/unsigned.apk" \
  -I "$PLATFORM_JAR" \
  --manifest "$ROOT_DIR/android-src/AndroidManifest.xml" \
  -A "$WORK_DIR/assets" \
  --java "$WORK_DIR/gen" \
  "$WORK_DIR/compiled_res.zip"

# 4. Compile Java sources -> DEX
javac -encoding UTF-8 -source 11 -target 11 \
  -classpath "$PLATFORM_JAR" \
  -d "$WORK_DIR/classes" \
  "$ROOT_DIR/android-src/src/ai/kitta/mobile/MainActivity.java" \
  $(find "$WORK_DIR/gen" -name "*.java")

"$D8" \
  --min-api 26 \
  --lib "$PLATFORM_JAR" \
  --output "$WORK_DIR/dex" \
  $(find "$WORK_DIR/classes" -name "*.class")

# 5. Package all dex outputs into APK (classes.dex, classes2.dex, â€¦)
if command -v zip >/dev/null 2>&1; then
  (cd "$WORK_DIR/dex" && zip -q -u "$WORK_DIR/unsigned.apk" classes*.dex)
else
  # Windows fallback: JDK jar produces a compatible zip archive.
  (cd "$WORK_DIR/dex" && jar uf "$WORK_DIR/unsigned.apk" classes*.dex)
fi

# 5a. Package ARM64 JNI and llama.cpp shared libraries.
NATIVE_LIB_DIR="$ROOT_DIR/android-src/native/arm64-v8a"
NATIVE_BUILD_LIB="$ROOT_DIR/android-src/native/arm64-v8a/libkitta_native.so"
APK_NATIVE_DIR="$WORK_DIR/native/lib/arm64-v8a"

mkdir -p "$APK_NATIVE_DIR"

for lib in libggml-base.so libggml-cpu.so libggml.so libllama.so libmtmd.so; do
  if [ ! -f "$NATIVE_LIB_DIR/$lib" ]; then
    echo "Missing native dependency: $NATIVE_LIB_DIR/$lib" >&2
    exit 1
  fi
  cp "$NATIVE_LIB_DIR/$lib" "$APK_NATIVE_DIR/"
done

if [ ! -f "$NATIVE_BUILD_LIB" ]; then
  echo "Missing JNI library: $NATIVE_BUILD_LIB" >&2
  exit 1
fi

cp "$NATIVE_BUILD_LIB" "$APK_NATIVE_DIR/"

if command -v zip >/dev/null 2>&1; then
  (cd "$WORK_DIR/native" && zip -q -u "$WORK_DIR/unsigned.apk" lib/arm64-v8a/*.so)
else
  (cd "$WORK_DIR/native" && jar uf "$WORK_DIR/unsigned.apk" lib/arm64-v8a/*.so)
fi

# 5b. aapt2 on Windows emits asset entries with '\' separators, which
# Android's AssetManager cannot resolve â€” normalize them to '/' before
# alignment and signing. No-op on Linux/macOS builds.
PYTHON_BIN=""
for candidate in python3 python py; do
  if command -v "$candidate" >/dev/null 2>&1; then
    PYTHON_BIN="$candidate"
    break
  fi
done
if [ -n "$PYTHON_BIN" ]; then
  "$PYTHON_BIN" "$ROOT_DIR/scripts/normalize-apk-paths.py" "$WORK_DIR/unsigned.apk"
else
  echo "warning: python not found â€” skipping APK entry-name normalization" >&2
fi

# 6. Zipalign on 4-byte boundary
"$ZIPALIGN" -f -p 4 "$WORK_DIR/unsigned.apk" "$WORK_DIR/aligned.apk"

# 7. Sign APK. Requires a keystore and passwords supplied via environment
# variables (never committed). Upgrades install cleanly when the same keystore
# is reused; override the keystore path with KITTA_KEYSTORE.
KEYSTORE="${KITTA_KEYSTORE:-}"
KEYSTORE_PASS="${KITTA_KEYSTORE_PASS:-}"
KEY_PASS="${KITTA_KEY_PASS:-}"

if [ -z "$KEYSTORE" ] || [ -z "$KEYSTORE_PASS" ] || [ -z "$KEY_PASS" ]; then
  echo "ERROR: APK signing requires KITTA_KEYSTORE, KITTA_KEYSTORE_PASS, and KITTA_KEY_PASS env vars." >&2
  echo "  Generate a keystore first, e.g.:" >&2
  echo "    keytool -genkeypair -v -keystore \$HOME/.kitta-release.keystore -storepass <your-keystore-pass>" >&2
  echo "        -alias kitta -keypass <your-key-pass> -keyalg RSA -keysize 2048 -validity 10000" >&2
  echo "  Then export KITTA_KEYSTORE, KITTA_KEYSTORE_PASS, KITTA_KEY_PASS before building." >&2
  exit 1
fi

if [ ! -f "$KEYSTORE" ]; then
  echo "ERROR: Keystore not found at $KEYSTORE" >&2
  exit 1
fi

"$APKSIGNER" sign \
  --v4-signing-enabled false \
  --ks "$KEYSTORE" \
  --ks-pass pass:"$KEYSTORE_PASS" \
  --key-pass pass:"$KEY_PASS" \
  --ks-key-alias kitta \
  --out "$ROOT_DIR/kitta-mobile-ai.apk" \
  "$WORK_DIR/aligned.apk"

# 8. Verify APK signature
"$APKSIGNER" verify --verbose "$ROOT_DIR/kitta-mobile-ai.apk"
ls -lh "$ROOT_DIR/kitta-mobile-ai.apk"


