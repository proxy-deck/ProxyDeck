#!/usr/bin/env bash
set -euo pipefail

APP_NAME="${APP_NAME:-ProxyDeck}"
BUNDLE_ID="${BUNDLE_ID:-com.proxydeck.app}"
MIN_SYSTEM_VERSION="${MIN_SYSTEM_VERSION:-11.0}"
ICON_SRC="${ICON_SRC:-build/appicon.png}"
ICNS_OVERRIDE="${ICNS_OVERRIDE:-build/darwin/icons.icns}"

BIN_DIR="${1:-bin}"
OUT_DIR="${2:-${BIN_DIR}}"

if [[ -n "${APP_VERSION:-}" ]]; then
  VERSION="${APP_VERSION#v}"
elif [[ -f "build/config.yml" ]]; then
  VERSION="$(awk '/^info:/{in_info=1; next} in_info && /^[^[:space:]]/{in_info=0} in_info && /^[[:space:]]+version:/{sub(/^[[:space:]]+version:[[:space:]]*/, ""); gsub(/["'\''[:space:]]/, ""); print; exit}' build/config.yml)"
  VERSION="${VERSION:-0.1.0}"
else
  VERSION="0.1.0"
fi

MAIN_BIN="${BIN_DIR}/${APP_NAME}"
HELPER_BIN="${BIN_DIR}/proxydeck-helper"

if [[ ! -f "${MAIN_BIN}" ]]; then
  echo "错误: 未找到主程序二进制: ${MAIN_BIN}" >&2
  exit 1
fi
if [[ ! -f "${HELPER_BIN}" ]]; then
  echo "错误: 未找到守护进程二进制: ${HELPER_BIN}" >&2
  exit 1
fi

APP_PATH="${OUT_DIR}/${APP_NAME}.app"
CONTENTS_DIR="${APP_PATH}/Contents"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"

mkdir -p "${OUT_DIR}"
rm -rf "${APP_PATH}"
mkdir -p "${MACOS_DIR}" "${RESOURCES_DIR}"

cp "${MAIN_BIN}" "${MACOS_DIR}/${APP_NAME}"
cp "${HELPER_BIN}" "${MACOS_DIR}/proxydeck-helper"
chmod 755 "${MACOS_DIR}/${APP_NAME}" "${MACOS_DIR}/proxydeck-helper"

ICON_KEY=""
if [[ -f "${ICNS_OVERRIDE}" ]]; then
  cp "${ICNS_OVERRIDE}" "${RESOURCES_DIR}/icons.icns"
  ICON_KEY=$'  <key>CFBundleIconFile</key>\n  <string>icons.icns</string>'
elif [[ -f "${ICON_SRC}" ]]; then
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "${TMP_DIR}"' EXIT
  ICONSET_DIR="${TMP_DIR}/icons.iconset"
  mkdir -p "${ICONSET_DIR}"

  for size in 16 32 128 256 512; do
    sips -z "${size}" "${size}" "${ICON_SRC}" --out "${ICONSET_DIR}/icon_${size}x${size}.png" >/dev/null
    size2x=$((size * 2))
    sips -z "${size2x}" "${size2x}" "${ICON_SRC}" --out "${ICONSET_DIR}/icon_${size}x${size}@2x.png" >/dev/null
  done

  iconutil -c icns "${ICONSET_DIR}" -o "${RESOURCES_DIR}/icons.icns"
  ICON_KEY=$'  <key>CFBundleIconFile</key>\n  <string>icons.icns</string>'
fi

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g' -e "s/'/\&apos;/g"
}

ESC_APP_NAME="$(xml_escape "${APP_NAME}")"
ESC_BUNDLE_ID="$(xml_escape "${BUNDLE_ID}")"
ESC_VERSION="$(xml_escape "${VERSION}")"
ESC_MIN_SYSTEM_VERSION="$(xml_escape "${MIN_SYSTEM_VERSION}")"

cat > "${CONTENTS_DIR}/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleExecutable</key>
  <string>${ESC_APP_NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>${ESC_BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${ESC_APP_NAME}</string>
  <key>CFBundleDisplayName</key>
  <string>${ESC_APP_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${ESC_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${ESC_VERSION}</string>
${ICON_KEY}
  <key>LSMinimumSystemVersion</key>
  <string>${ESC_MIN_SYSTEM_VERSION}</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
</dict>
</plist>
PLIST

if command -v codesign >/dev/null 2>&1; then
  if [ -f "${RESOURCES_DIR}/proxydeck-helper" ]; then
    codesign --force --sign - "${RESOURCES_DIR}/proxydeck-helper"
  fi
  codesign --force --sign - "${MACOS_DIR}/${APP_NAME}"
  codesign --force --sign - "${APP_PATH}"
fi

echo "==> Packaged ${APP_PATH} (version ${VERSION})"
