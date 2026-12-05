# PulsePlot

**PulsePlot** is a lightweight, real-time native desktop charting & technical analysis application built with TradingView Lightweight Charts™ and native OS WebView (`pywebview`).

## Features

- **Real-Time Market Data**: Low-latency Binance WebSocket feeds with automatic reconnect and 2-tier local caching (in-memory + IndexedDB).
- **Multi-Chart Split Layouts**: Single, 2-pane (horizontal/vertical), and 4-pane (2×2) synchronized workspaces.
- **Precision CAD-Style Drawing Tools**: Brush, Trendline, Polyline, Horizontal Line, Parallel Channel, Horizontal Channel, Fibonacci Retracement, Long/Short Position, Circle, Magnet snap, multi-select (`Ctrl+Drag`), copy/paste/duplicate (`Ctrl+C/V/D`), and unified Undo (`Ctrl+Z`).
- **Indicators**: Volume and Wilder's RMA RSI (14) with O(1) incremental live updates.
- **Native Desktop Experience**: Dark & Light themes synced with Windows 11 titlebar, multi-window support, and USD/KRW display currency switching.

## Download & Install

Download the latest installers from the **[Releases](../../releases)** page:

### Windows (64-bit)
1. Download `PulsePlot-<version>-Windows-Setup.exe`.
2. Run the installer and follow the setup wizard.
   > **Note (Windows SmartScreen)**: Because this release is not yet signed with a paid EV code-signing certificate, Windows Defender SmartScreen may show *"Windows protected your PC"*. Click **More info → Run anyway** to proceed.
3. Uninstall anytime from **Windows Settings → Apps → Installed apps → PulsePlot**.

### Ubuntu / Linux (amd64)
1. Download `pulseplot_<version>_amd64.deb`.
2. Install via terminal (automatically resolves GTK/WebKitGTK dependencies):
   ```bash
   sudo apt update
   sudo apt install ./pulseplot_<version>_amd64.deb
   ```
3. Launch **PulsePlot** from your Application Menu or run `pulseplot` in terminal.
4. Uninstall anytime via:
   ```bash
   sudo apt remove pulseplot
   ```

## Build from Source

### Windows
```powershell
.\build_windows.ps1
```
Produces `dist\PulsePlot\PulsePlot.exe` (and `release\PulsePlot-<version>-Windows-Setup.exe` if Inno Setup 6 is installed).

### Ubuntu / Linux
```bash
chmod +x installer/linux/build_deb.sh
./installer/linux/build_deb.sh
```

## License & Attribution

This product includes **TradingView Lightweight Charts™** (Apache License 2.0) and **pywebview** (BSD-3-Clause). See [`THIRD_PARTY_LICENSES.txt`](./THIRD_PARTY_LICENSES.txt) for full license texts.
