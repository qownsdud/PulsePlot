#!/usr/bin/env bash
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/pulseplot"
BIN_DIR="$HOME/.local/bin"
APP_DIR="$HOME/.local/share/applications"

echo "=================================================="
echo "  PulsePlot Ubuntu Installer (Environment-Aware)"
echo "=================================================="
echo ""

# 1. Inspect OS & install only missing native WebKitGTK / Python3 system packages
echo "[1/4] Checking system dependencies (Python 3 + WebKitGTK)..."
MISSING_PKGS=()

if ! command -v python3 >/dev/null 2>&1; then
  MISSING_PKGS+=(python3)
fi

if ! python3 -c "import venv" >/dev/null 2>&1; then
  MISSING_PKGS+=(python3-venv)
fi

if ! python3 -c "import gi; gi.require_version('Gtk', '3.0')" >/dev/null 2>&1; then
  MISSING_PKGS+=(python3-gi python3-gi-cairo gir1.2-gtk-3.0)
fi

# Ubuntu 24.04 uses webkit2-4.1; Ubuntu 22.04 uses webkit2-4.0
if ! python3 -c "import gi; gi.require_version('WebKit2', '4.1')" >/dev/null 2>&1 && \
   ! python3 -c "import gi; gi.require_version('WebKit2', '4.0')" >/dev/null 2>&1; then
  if apt-cache show gir1.2-webkit2-4.1 >/dev/null 2>&1; then
    MISSING_PKGS+=(gir1.2-webkit2-4.1)
  else
    MISSING_PKGS+=(gir1.2-webkit2-4.0)
  fi
fi

if [ "${#MISSING_PKGS[@]}" -gt 0 ]; then
  echo "Installing missing system packages: ${MISSING_PKGS[*]}"
  sudo apt-get update -qq
  sudo apt-get install -y "${MISSING_PKGS[@]}"
else
  echo "All required system packages are already installed."
fi

# 2. Copy application files into isolated install directory (never pollutes existing Node/Python/conda)
echo "[2/4] Copying PulsePlot files to $INSTALL_DIR ..."
mkdir -p "$INSTALL_DIR/assets" "$INSTALL_DIR/src" "$INSTALL_DIR/vendor" "$BIN_DIR" "$APP_DIR"
cp -f "$SRC_DIR/app.py" "$INSTALL_DIR/"
cp -f "$SRC_DIR/index.html" "$INSTALL_DIR/"
cp -f "$SRC_DIR/styles.css" "$INSTALL_DIR/"
cp -f "$SRC_DIR/VERSION" "$INSTALL_DIR/"
cp -f "$SRC_DIR/requirements.txt" "$INSTALL_DIR/"
[ -f "$SRC_DIR/THIRD_PARTY_LICENSES.txt" ] && cp -f "$SRC_DIR/THIRD_PARTY_LICENSES.txt" "$INSTALL_DIR/"
cp -rf "$SRC_DIR/assets/." "$INSTALL_DIR/assets/"
cp -rf "$SRC_DIR/src/." "$INSTALL_DIR/src/"
cp -rf "$SRC_DIR/vendor/." "$INSTALL_DIR/vendor/"

# 3. Create isolated venv (using --system-site-packages for native GTK/WebKitGTK bindings)
echo "[3/4] Setting up isolated Python environment..."
if [ ! -x "$INSTALL_DIR/.venv/bin/python" ]; then
  /usr/bin/python3 -m venv --system-site-packages "$INSTALL_DIR/.venv"
fi
"$INSTALL_DIR/.venv/bin/python" -m pip install --upgrade pip >/dev/null 2>&1 || true
"$INSTALL_DIR/.venv/bin/python" -m pip install --quiet -r "$INSTALL_DIR/requirements.txt"

# 4. Create launcher & .desktop entry (updates in place, no duplicate shortcuts)
echo "[4/4] Creating desktop launcher..."
cat > "$BIN_DIR/pulseplot" <<EOF
#!/usr/bin/env bash
export WEBKIT_DISABLE_DMABUF_RENDERER="\${WEBKIT_DISABLE_DMABUF_RENDERER:-1}"
exec "$INSTALL_DIR/.venv/bin/python" "$INSTALL_DIR/app.py" "\$@"
EOF
chmod +x "$BIN_DIR/pulseplot"

DESKTOP_ENTRY="$APP_DIR/pulseplot.desktop"
cat > "$DESKTOP_ENTRY" <<EOF
[Desktop Entry]
Type=Application
Name=PulsePlot
Comment=Real-time Crypto Chart & Technical Analysis Desktop Application
Exec=$BIN_DIR/pulseplot
Icon=$INSTALL_DIR/assets/pulseplot.png
Terminal=false
Categories=Finance;Utility;
StartupWMClass=PulsePlot
EOF
chmod +x "$DESKTOP_ENTRY"

if [ -d "$HOME/Desktop" ]; then
  rm -f "$HOME/Desktop/ChartApp.desktop"
  cp -f "$DESKTOP_ENTRY" "$HOME/Desktop/PulsePlot.desktop"
  chmod +x "$HOME/Desktop/PulsePlot.desktop"
  if command -v gio >/dev/null 2>&1; then
    gio set "$HOME/Desktop/PulsePlot.desktop" metadata::trusted true 2>/dev/null || true
  fi
fi

echo ""
echo "Installation complete! Launch 'PulsePlot' from your Application Menu or Desktop."
