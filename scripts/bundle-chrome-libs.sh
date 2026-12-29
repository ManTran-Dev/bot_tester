#!/usr/bin/env bash
# Bundles the shared libraries and fonts that Playwright's headless Chromium needs,
# so it can run on the minimal Cloud Run Node.js base image (Ubuntu 22.04) without a Dockerfile.
# Output: ./chrome-runtime/{lib,fonts,fonts.conf}
set -euo pipefail
cd "$(dirname "$0")/.."
SHELL_BIN=$(ls -d node_modules/playwright-core/.local-browsers/chromium_headless_shell-*/chrome-linux/headless_shell | head -1)
rm -rf chrome-runtime && mkdir -p chrome-runtime
docker run --rm -v "$PWD":/w -w /w ubuntu:22.04 bash -c '
set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
apt-get install -y -qq --no-install-recommends \
  libglib2.0-0 libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libdbus-1-3 \
  libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 \
  libasound2 libatspi2.0-0 libx11-6 libxcb1 libxext6 libexpat1 libfontconfig1 libfreetype6 \
  fonts-liberation fonts-dejavu-core fonts-noto-cjk >/dev/null
mkdir -p chrome-runtime/lib chrome-runtime/fonts
# Copy every resolved dependency except the core glibc libraries present on every image.
ldd '"$SHELL_BIN"' | awk "/=> \\// {print \$3}" | sort -u | while read -r so; do
  case "$(basename "$so")" in
    libc.so*|libm.so*|libdl.so*|libpthread.so*|librt.so*|ld-linux*|libgcc_s.so*|libstdc++.so*) ;;
    *) cp -L "$so" chrome-runtime/lib/ ;;
  esac
done
# NSS loads these via dlopen.
cp -L /usr/lib/x86_64-linux-gnu/libsoftokn3.so /usr/lib/x86_64-linux-gnu/libfreebl3.so \
      /usr/lib/x86_64-linux-gnu/libfreeblpriv3.so /usr/lib/x86_64-linux-gnu/libnssckbi.so chrome-runtime/lib/ 2>/dev/null || true
cp -L /usr/lib/x86_64-linux-gnu/nss/*.so chrome-runtime/lib/ 2>/dev/null || true
cp -L /usr/lib/x86_64-linux-gnu/libsqlite3.so.0 chrome-runtime/lib/ 2>/dev/null || true
cp /usr/share/fonts/truetype/liberation/*.ttf chrome-runtime/fonts/
cp /usr/share/fonts/truetype/dejavu/*.ttf chrome-runtime/fonts/
cp /usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc chrome-runtime/fonts/ 2>/dev/null || true
chown -R '"$(id -u):$(id -g)"' chrome-runtime
'
cat > chrome-runtime/fonts.conf <<'EOF'
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir prefix="relative">fonts</dir>
  <cachedir>/tmp/fontconfig-cache</cachedir>
  <alias><family>sans-serif</family><prefer><family>Liberation Sans</family><family>DejaVu Sans</family></prefer></alias>
  <alias><family>serif</family><prefer><family>Liberation Serif</family><family>DejaVu Serif</family></prefer></alias>
  <alias><family>monospace</family><prefer><family>Liberation Mono</family><family>DejaVu Sans Mono</family></prefer></alias>
</fontconfig>
EOF
echo "Bundled libs:"; ls chrome-runtime/lib | wc -l; du -sh chrome-runtime
LD_LIBRARY_PATH=chrome-runtime/lib ldd "$SHELL_BIN" | grep "not found" || echo "All dependencies resolved"
