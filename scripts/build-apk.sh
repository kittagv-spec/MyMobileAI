#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SDK_DIR="${ANDROID_SDK_ROOT:-/tmp/android-sdk}"
BUILD_TOOLS="$SDK_DIR/build-tools/34.0.0"
PLATFORM_JAR="$SDK_DIR/platforms/android-34/android.jar"
WORK_DIR="/tmp/kitta-apk-build"

if [ ! -f "$PLATFORM_JAR" ] || [ ! -x "$BUILD_TOOLS/aapt2" ]; then
  echo "Android SDK 34 not found at $SDK_DIR" >&2
  exit 1
fi

if [ ! -f "$ROOT_DIR/dist/index.html" ]; then
  echo "Web bundle not found at $ROOT_DIR/dist/index.html. Run 'npm run build' first." >&2
  exit 1
fi

if ! command -v javac >/dev/null 2>&1; then
  echo "JDK compiler 'javac' not found in PATH. Install OpenJDK 17+." >&2
  exit 1
fi

rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR"/{res/mipmap-hdpi,res/mipmap-xhdpi,res/mipmap-xxhdpi,res/mipmap-xxxhdpi,res/values,gen,classes,dex,assets/www}

# 1. Copy compiled web bundle into assets/www (excluding any AI Studio upload artifacts)
cp -r "$ROOT_DIR/dist/"* "$WORK_DIR/assets/www/"
rm -rf "$WORK_DIR/assets/www/assets/aistudio"

# 2. Copy Android resources and launcher icons
cp "$ROOT_DIR/android-src/res/values/styles.xml" "$WORK_DIR/res/values/styles.xml"
cp "$ROOT_DIR/public/pwa-192x192.png" "$WORK_DIR/res/mipmap-hdpi/ic_launcher.png"
cp "$ROOT_DIR/public/pwa-192x192.png" "$WORK_DIR/res/mipmap-xhdpi/ic_launcher.png"
cp "$ROOT_DIR/public/pwa-512x512.png" "$WORK_DIR/res/mipmap-xxhdpi/ic_launcher.png"
cp "$ROOT_DIR/public/pwa-512x512.png" "$WORK_DIR/res/mipmap-xxxhdpi/ic_launcher.png"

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
"$BUILD_TOOLS/aapt2" compile --dir "$WORK_DIR/res" -o "$WORK_DIR/compiled_res.zip"
"$BUILD_TOOLS/aapt2" link \
  -o "$WORK_DIR/unsigned.apk" \
  -I "$PLATFORM_JAR" \
  --manifest "$ROOT_DIR/android-src/AndroidManifest.xml" \
  -A "$WORK_DIR/assets" \
  --java "$WORK_DIR/gen" \
  "$WORK_DIR/compiled_res.zip"

# 4. Compile Java sources -> DEX
javac -source 11 -target 11 \
  -classpath "$PLATFORM_JAR" \
  -d "$WORK_DIR/classes" \
  "$ROOT_DIR/android-src/src/ai/kitta/mobile/MainActivity.java" \
  $(find "$WORK_DIR/gen" -name "*.java")

"$BUILD_TOOLS/d8" \
  --min-api 26 \
  --lib "$PLATFORM_JAR" \
  --output "$WORK_DIR/dex" \
  $(find "$WORK_DIR/classes" -name "*.class")

# 5. Package classes*.dex into APK and verify POSIX forward-slash entry paths before zipalign/apksigner
(cd "$WORK_DIR/dex" && zip -q -u "$WORK_DIR/unsigned.apk" classes*.dex)
if unzip -Z1 "$WORK_DIR/unsigned.apk" | grep -q '\\\\'; then
  echo "ERROR: unsigned.apk contains Windows backslash entry paths!" >&2
  exit 1
fi
unzip -Z1 "$WORK_DIR/unsigned.apk" | grep -qx 'assets/www/index.html'

# 6. Zipalign on 4-byte boundary
"$BUILD_TOOLS/zipalign" -f -p 4 "$WORK_DIR/unsigned.apk" "$WORK_DIR/aligned.apk"

# 7. Sign APK using configured persistent keystore (env vars) or a persistent local debug keystore (gitignored via *.keystore)
KEYSTORE="${KITTA_KEYSTORE_PATH:-${KITTA_KEYSTORE:-$ROOT_DIR/.kitta-debug.keystore}}"
KEYSTORE_PASS="${KITTA_KEYSTORE_PASS:-kittamobileai}"
KEY_PASS="${KITTA_KEY_PASS:-$KEYSTORE_PASS}"
KEY_ALIAS="${KITTA_KEY_ALIAS:-kitta}"

if [ ! -f "$KEYSTORE" ]; then
  if [ -n "${KITTA_KEYSTORE_PATH:-}${KITTA_KEYSTORE:-}" ]; then
    echo "Configured keystore not found at $KEYSTORE" >&2
    exit 1
  fi
  echo "Notice: Generating persistent local debug keystore at $KEYSTORE (gitignored). Set KITTA_KEYSTORE_PATH for release signing."
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -storepass "$KEYSTORE_PASS" \
    -alias "$KEY_ALIAS" \
    -keypass "$KEY_PASS" \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -dname "CN=Kitta Mobile AI, OU=Mobile, O=Kitta, L=Bengaluru, ST=KA, C=IN" >/dev/null 2>&1
fi

"$BUILD_TOOLS/apksigner" sign \
  --v4-signing-enabled false \
  --ks "$KEYSTORE" \
  --ks-pass "pass:$KEYSTORE_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --ks-key-alias "$KEY_ALIAS" \
  --out "$ROOT_DIR/kitta-mobile-ai.apk" \
  "$WORK_DIR/aligned.apk"

# 8. Verify APK signature and forward-slash entry paths
"$BUILD_TOOLS/apksigner" verify --verbose "$ROOT_DIR/kitta-mobile-ai.apk"
if unzip -Z1 "$ROOT_DIR/kitta-mobile-ai.apk" | grep -q '\\\\'; then
  echo "ERROR: APK contains Windows backslash entry paths!" >&2
  exit 1
fi
unzip -Z1 "$ROOT_DIR/kitta-mobile-ai.apk" | grep -qx 'assets/www/index.html'
ls -lh "$ROOT_DIR/kitta-mobile-ai.apk"
