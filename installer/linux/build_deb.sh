#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
VERSION="${1:-$(tr -d '[:space:]' < "$ROOT_DIR/VERSION")}"
ARCH="amd64"
PKG_NAME="pulseplot"
STAGE_DIR="$ROOT_DIR/build/deb/${PKG_NAME}_${VERSION}_${ARCH}"
OUT_DIR="$ROOT_DIR/release"

rm -rf "$STAGE_DIR"
mkdir -p \
  "$STAGE_DIR/DEBIAN" \
  "$STAGE_DIR/opt/pulseplot/assets" \
  "$STAGE_DIR/opt/pulseplot/src" \
  "$STAGE_DIR/opt/pulseplot/vendor" \
  "$STAGE_DIR/usr/bin" \
  "$STAGE_DIR/usr/share/applications" \
  "$STAGE_DIR/usr/share/icons/hicolor/512x512/apps" \
  "$OUT_DIR"

# Copy application files
cp "$ROOT_DIR/app.py" "$STAGE_DIR/opt/pulseplot/"
cp "$ROOT_DIR/index.html" "$STAGE_DIR/opt/pulseplot/"
cp "$ROOT_DIR/styles.css" "$STAGE_DIR/opt/pulseplot/"
cp "$ROOT_DIR/VERSION" "$STAGE_DIR/opt/pulseplot/"
cp "$ROOT_DIR/requirements.txt" "$STAGE_DIR/opt/pulseplot/"
[ -f "$ROOT_DIR/THIRD_PARTY_LICENSES.txt" ] && cp "$ROOT_DIR/THIRD_PARTY_LICENSES.txt" "$STAGE_DIR/opt/pulseplot/"
cp -r "$ROOT_DIR/assets/." "$STAGE_DIR/opt/pulseplot/assets/"
cp -r "$ROOT_DIR/src/." "$STAGE_DIR/opt/pulseplot/src/"
cp -r "$ROOT_DIR/vendor/." "$STAGE_DIR/opt/pulseplot/vendor/"

# App icon
cp "$ROOT_DIR/assets/pulseplot.png" "$STAGE_DIR/usr/share/icons/hicolor/512x512/apps/pulseplot.png"

# Launcher binary
cat > "$STAGE_DIR/usr/bin/pulseplot" <<'EOF'
#!/usr/bin/env bash
export WEBKIT_DISABLE_DMABUF_RENDERER="${WEBKIT_DISABLE_DMABUF_RENDERER:-1}"
exec /opt/pulseplot/.venv/bin/python /opt/pulseplot/app.py "$@"
EOF
chmod 0755 "$STAGE_DIR/usr/bin/pulseplot"

# Desktop entry
cat > "$STAGE_DIR/usr/share/applications/pulseplot.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=PulsePlot
Comment=Real-time Crypto Chart & Technical Analysis Desktop Application
Exec=/usr/bin/pulseplot
Icon=pulseplot
Terminal=false
Categories=Finance;Utility;
StartupWMClass=PulsePlot
EOF
chmod 0644 "$STAGE_DIR/usr/share/applications/pulseplot.desktop"

# Debian control file
cat > "$STAGE_DIR/DEBIAN/control" <<EOF
Package: ${PKG_NAME}
Version: ${VERSION}
Section: utils
Priority: optional
Architecture: ${ARCH}
Maintainer: PulsePlot <noreply@pulseplot.local>
Depends: python3 (>= 3.9), python3-venv, python3-pip, python3-gi, python3-gi-cairo, gir1.2-gtk-3.0, gir1.2-webkit2-4.1 | gir1.2-webkit2-4.0
Description: Real-time Crypto Chart & Technical Analysis Desktop Application
 PulsePlot is a lightweight native desktop charting application powered by
 TradingView Lightweight Charts and WebView, featuring real-time WebSocket
 feeds, split layouts, precision CAD-style drawing tools, and local storage.
EOF

# Post-install script: create isolated venv with system GTK/WebKitGTK bindings
cat > "$STAGE_DIR/DEBIAN/postinst" <<'EOF'
#!/usr/bin/env bash
set -e
if [ "$1" = "configure" ]; then
  if [ ! -x /opt/pulseplot/.venv/bin/python ]; then
    /usr/bin/python3 -m venv --system-site-packages /opt/pulseplot/.venv
  fi
  /opt/pulseplot/.venv/bin/python -m pip install --quiet --upgrade pip || true
  /opt/pulseplot/.venv/bin/python -m pip install --quiet -r /opt/pulseplot/requirements.txt
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database -q /usr/share/applications || true
  fi
  if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
  fi
fi
EOF
chmod 0755 "$STAGE_DIR/DEBIAN/postinst"

# Post-remove script: clean up isolated venv
cat > "$STAGE_DIR/DEBIAN/postrm" <<'EOF'
#!/usr/bin/env bash
set -e
if [ "$1" = "remove" ] || [ "$1" = "purge" ]; then
  rm -rf /opt/pulseplot/.venv
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database -q /usr/share/applications || true
  fi
fi
EOF
chmod 0755 "$STAGE_DIR/DEBIAN/postrm"

OUT_DEB="$OUT_DIR/${PKG_NAME}_${VERSION}_${ARCH}.deb"
dpkg-deb --build --root-owner-group "$STAGE_DIR" "$OUT_DEB"
echo "Build complete: $OUT_DEB"
