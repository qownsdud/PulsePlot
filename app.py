import ctypes
import http.server
import json
import os
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import urllib.request
import webbrowser

if sys.platform.startswith("linux"):
    # Avoid WebKitGTK 2.42+ DMA-BUF/GBM compositor freezes & SIGTRAP crashes (notably on NVIDIA GPUs)
    os.environ.setdefault("WEBKIT_DISABLE_DMABUF_RENDERER", "1")

import webview

HOST = "127.0.0.1"
DEFAULT_PORT = 8765
WINDOW_TITLE = "PulsePlot"
GITHUB_REPO = "qownsdud/PulsePlot"

_lock_file_handle = None
_window_icons = []
_main_window = None
_current_theme = "dark"
_last_is_maximized = None
_update_lock = threading.Lock()
_update_state = {
    "status": "idle",
    "current_version": "1.0.0",
    "latest_version": None,
    "asset_name": None,
    "download_url": None,
    "release_url": f"https://github.com/{GITHUB_REPO}/releases/latest",
    "progress": 0,
    "error": None,
}


def get_resource_dir() -> str:
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return sys._MEIPASS
    return os.path.dirname(os.path.abspath(__file__))


def get_app_version() -> str:
    version_path = os.path.join(get_resource_dir(), "VERSION")
    try:
        with open(version_path, "r", encoding="utf-8-sig") as f:
            v = f.read().strip().lstrip("\ufeffvV")
            v = v.encode("ascii", "ignore").decode("ascii").strip()
            if v:
                return v
    except Exception:
        pass
    return "1.0.0"


def _parse_version(v: str) -> tuple:
    parts = []
    for token in (v or "").strip().lstrip("vV").split("."):
        digits = "".join(ch for ch in token if ch.isdigit())
        parts.append(int(digits) if digits else 0)
    return tuple(parts) or (0,)


def _set_update_state(**kwargs):
    with _update_lock:
        _update_state.update(kwargs)


def _get_update_state() -> dict:
    with _update_lock:
        return dict(_update_state)


def check_for_updates_worker():
    current_ver = get_app_version()
    _set_update_state(status="checking", current_version=current_ver, error=None)
    try:
        api_url = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
        req = urllib.request.Request(
            api_url,
            headers={
                "Accept": "application/vnd.github+json",
                "User-Agent": f"PulsePlot/{current_ver}",
            },
        )
        with urllib.request.urlopen(req, timeout=6) as resp:
            data = json.loads(resp.read().decode("utf-8"))

        tag_name = (data.get("tag_name") or "").strip()
        latest_ver = tag_name.lstrip("vV")
        release_url = data.get("html_url") or f"https://github.com/{GITHUB_REPO}/releases/latest"

        if not latest_ver or _parse_version(latest_ver) <= _parse_version(current_ver):
            _set_update_state(
                status="up_to_date",
                current_version=current_ver,
                latest_version=latest_ver or current_ver,
                release_url=release_url,
            )
            return

        assets = data.get("assets") or []
        chosen_asset = None
        if sys.platform == "win32":
            for a in assets:
                if (a.get("name") or "").lower().endswith("-windows-setup.exe"):
                    chosen_asset = a
                    break
        elif sys.platform.startswith("linux"):
            for a in assets:
                if (a.get("name") or "").lower().endswith("_amd64.deb"):
                    chosen_asset = a
                    break

        _set_update_state(
            status="available",
            current_version=current_ver,
            latest_version=latest_ver,
            asset_name=chosen_asset.get("name") if chosen_asset else None,
            download_url=chosen_asset.get("browser_download_url") if chosen_asset else None,
            release_url=release_url,
            progress=0,
            error=None,
        )
    except Exception as exc:
        _set_update_state(status="error", current_version=current_ver, error=str(exc))


def start_check_updates():
    state = _get_update_state()
    if state["status"] in ("checking", "downloading", "installing"):
        return
    # Set checking state synchronously before starting worker so UI polling does not stop prematurely
    _set_update_state(status="checking", current_version=get_app_version(), error=None)
    threading.Thread(target=check_for_updates_worker, daemon=True).start()


def install_update_worker():
    state = _get_update_state()
    url = state.get("download_url")
    asset_name = state.get("asset_name")
    release_url = state.get("release_url")

    if not url or not asset_name:
        if release_url:
            webbrowser.open(release_url)
        _set_update_state(status="idle")
        return

    try:
        _set_update_state(status="downloading", progress=0, error=None)
        dest_path = os.path.join(tempfile.gettempdir(), asset_name)
        req = urllib.request.Request(url, headers={"User-Agent": f"PulsePlot/{get_app_version()}"})
        with urllib.request.urlopen(req, timeout=60) as resp:
            total = int(resp.headers.get("Content-Length") or 0)
            downloaded = 0
            with open(dest_path, "wb") as out:
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    out.write(chunk)
                    downloaded += len(chunk)
                    if total > 0:
                        pct = min(99, int((downloaded * 100) / total))
                        _set_update_state(progress=pct)

        _set_update_state(status="installing", progress=100)

        if sys.platform == "win32":
            subprocess.Popen(
                [dest_path, "/SP-", "/SILENT", "/CLOSEAPPLICATIONS", "/RESTARTAPPLICATIONS"],
                close_fds=True,
            )
            def _exit_soon():
                try:
                    if _main_window is not None:
                        _main_window.destroy()
                except Exception:
                    pass
                os._exit(0)
            threading.Timer(0.6, _exit_soon).start()
        elif sys.platform.startswith("linux") and asset_name.endswith(".deb"):
            subprocess.Popen(["pkexec", "apt-get", "install", "-y", dest_path], close_fds=True)
        else:
            if release_url:
                webbrowser.open(release_url)
    except Exception as exc:
        _set_update_state(status="error", error=str(exc))


def start_install_update():
    state = _get_update_state()
    if state["status"] in ("downloading", "installing"):
        return
    threading.Thread(target=install_update_worker, daemon=True).start()


def _try_acquire_lock(lock_path: str):
    """Try to acquire a non-blocking exclusive OS file lock (released automatically on exit)."""
    f = open(lock_path, "a+b")
    try:
        if sys.platform == "win32":
            import msvcrt
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return f
    except OSError:
        try:
            f.close()
        except Exception:
            pass
        return None


def acquire_storage_dir() -> str:
    """Acquire an unlocked WebView2 storage directory so multiple windows can run simultaneously."""
    global _lock_file_handle
    if sys.platform == "win32":
        root = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
        base = os.path.join(root, "PulsePlot")
        legacy = os.path.join(root, "ChartApp")
    else:
        root = os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share")
        base = os.path.join(root, "pulseplot")
        legacy = os.path.join(root, "chartapp")

    # Preserve existing user drawings & settings when migrating from legacy ChartApp folder
    if not os.path.exists(base) and os.path.exists(legacy):
        try:
            os.rename(legacy, base)
        except OSError:
            base = legacy

    os.makedirs(base, exist_ok=True)

    for slot in range(1, 32):
        folder_name = "webview_data" if slot == 1 else f"webview_data_{slot}"
        candidate = os.path.join(base, folder_name)
        os.makedirs(candidate, exist_ok=True)
        lock_file = _try_acquire_lock(os.path.join(candidate, ".instance.lock"))
        if lock_file is not None:
            _lock_file_handle = lock_file
            return candidate

    # Fallback unique directory
    fallback = os.path.join(base, f"webview_data_{os.getpid()}")
    os.makedirs(fallback, exist_ok=True)
    return fallback


def _find_own_hwnd_windows():
    """Find the top-level HWND belonging to the current process."""
    if sys.platform != "win32":
        return 0
    user32 = ctypes.windll.user32
    my_pid = os.getpid()
    found = [0]

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    def enum_cb(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd):
            return True
        pid = ctypes.c_ulong(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value == my_pid:
            buf = ctypes.create_unicode_buffer(256)
            user32.GetWindowTextW(hwnd, buf, 256)
            if buf.value == WINDOW_TITLE:
                found[0] = hwnd
                return False
        return True

    user32.EnumWindows(enum_cb, 0)
    return found[0]


def _sync_frontend_maximized_state(is_maximized: bool):
    if _main_window is None:
        return
    try:
        flag = "true" if is_maximized else "false"
        _main_window.evaluate_js(
            f"document.body && document.body.classList.toggle('window-maximized', {flag});"
        )
    except Exception:
        pass


def apply_windows_titlebar_theme(theme: str):
    """Sync this window's native Windows 10/11 title bar, bezel, and maximized corners with app theme."""
    global _current_theme, _last_is_maximized
    _current_theme = "light" if theme == "light" else "dark"

    if sys.platform != "win32":
        return
    try:
        dwmapi = ctypes.windll.dwmapi
        user32 = ctypes.windll.user32
        hwnd = _find_own_hwnd_windows()
        if not hwnd:
            return

        is_light = _current_theme == "light"
        is_maximized = bool(user32.IsZoomed(hwnd))
        _last_is_maximized = is_maximized

        dark_mode = ctypes.c_int(0 if is_light else 1)
        dwmapi.DwmSetWindowAttribute(hwnd, 20, ctypes.byref(dark_mode), ctypes.sizeof(dark_mode))
        dwmapi.DwmSetWindowAttribute(hwnd, 19, ctypes.byref(dark_mode), ctypes.sizeof(dark_mode))

        # Windows COLORREF format is 0x00BBGGRR (matches --bg-panel and --text)
        caption_color = ctypes.c_int(0x00FDF9F8 if is_light else 0x002D221E)
        text_color = ctypes.c_int(0x00221713 if is_light else 0x00DCD4D1)
        dwmapi.DwmSetWindowAttribute(hwnd, 35, ctypes.byref(caption_color), ctypes.sizeof(caption_color))
        dwmapi.DwmSetWindowAttribute(hwnd, 36, ctypes.byref(text_color), ctypes.sizeof(text_color))

        # DWMWA_WINDOW_CORNER_PREFERENCE (33): let DWM handle maximized corners naturally (0),
        # and use slight corner rounding (DWMWCP_ROUNDSMALL = 3) in normal windowed mode.
        corner_pref = ctypes.c_int(0 if is_maximized else 3)
        dwmapi.DwmSetWindowAttribute(hwnd, 33, ctypes.byref(corner_pref), ctypes.sizeof(corner_pref))

        # DWMWA_BORDER_COLOR (34): match caption color when maximized so left/right/top edges
        # never show a bright 1px gap or default border; use thin bezel color in windowed mode.
        if is_maximized:
            border_color = ctypes.c_uint(0x00FDF9F8 if is_light else 0x002D221E)
        else:
            border_color = ctypes.c_uint(0x00C9BCB6 if is_light else 0x00574943)
        dwmapi.DwmSetWindowAttribute(hwnd, 34, ctypes.byref(border_color), ctypes.sizeof(border_color))

        _sync_frontend_maximized_state(is_maximized)
    except Exception:
        pass


def pick_port(host: str, preferred: int) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        if s.connect_ex((host, preferred)) != 0:
            return preferred
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind((host, 0))
        return s.getsockname()[1]


class ChartRequestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=get_resource_dir(), **kwargs)

    def end_headers(self):
        if self.path.startswith("/vendor/"):
            self.send_header("Cache-Control", "public, max-age=86400")
        else:
            self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()

    def log_message(self, format, *args):
        pass


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class DesktopApi:
    def set_theme(self, theme: str):
        apply_windows_titlebar_theme(theme)

    def get_update_status(self):
        return _get_update_state()

    def check_updates(self):
        start_check_updates()
        return _get_update_state()

    def start_update(self):
        start_install_update()
        return _get_update_state()

    def open_release_page(self):
        url = _get_update_state().get("release_url")
        if url:
            webbrowser.open(url)


def apply_windows_icon():
    """Apply PulsePlot.ico to this window's native title bar and Windows taskbar button."""
    if sys.platform != "win32":
        return
    try:
        ico_path = os.path.join(get_resource_dir(), "assets", "pulseplot.ico")
        if not os.path.isfile(ico_path):
            return
        hwnd = _find_own_hwnd_windows()
        if not hwnd:
            return

        user32 = ctypes.windll.user32
        user32.LoadImageW.restype = ctypes.c_void_p
        user32.LoadImageW.argtypes = [
            ctypes.c_void_p,
            ctypes.c_wchar_p,
            ctypes.c_uint,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_uint,
        ]
        user32.SendMessageW.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.c_size_t,
            ctypes.c_void_p,
        ]

        IMAGE_ICON = 1
        LR_LOADFROMFILE = 0x0010
        WM_SETICON = 0x0080
        ICON_SMALL = 0
        ICON_BIG = 1
        SM_CXSMICON = 49
        SM_CYSMICON = 50
        SM_CXICON = 11
        SM_CYICON = 12

        cx_sm = user32.GetSystemMetrics(SM_CXSMICON) or 16
        cy_sm = user32.GetSystemMetrics(SM_CYSMICON) or 16
        cx_lg = user32.GetSystemMetrics(SM_CXICON) or 32
        cy_lg = user32.GetSystemMetrics(SM_CYICON) or 32

        hicon_sm = user32.LoadImageW(None, ico_path, IMAGE_ICON, cx_sm, cy_sm, LR_LOADFROMFILE)
        hicon_lg = user32.LoadImageW(None, ico_path, IMAGE_ICON, cx_lg, cy_lg, LR_LOADFROMFILE)

        if hicon_sm:
            _window_icons.append(hicon_sm)
            user32.SendMessageW(hwnd, WM_SETICON, ICON_SMALL, hicon_sm)
        if hicon_lg:
            _window_icons.append(hicon_lg)
            user32.SendMessageW(hwnd, WM_SETICON, ICON_BIG, hicon_lg)
    except Exception:
        pass


def fit_window_to_screen_windows():
    """Ensure the native Windows window fits inside the monitor work area and is centered."""
    if sys.platform != "win32":
        return
    try:
        hwnd = _find_own_hwnd_windows()
        if not hwnd:
            return

        class _RECT(ctypes.Structure):
            _fields_ = [
                ("left", ctypes.c_long),
                ("top", ctypes.c_long),
                ("right", ctypes.c_long),
                ("bottom", ctypes.c_long),
            ]

        class _MONITORINFO(ctypes.Structure):
            _fields_ = [
                ("cbSize", ctypes.c_ulong),
                ("rcMonitor", _RECT),
                ("rcWork", _RECT),
                ("dwFlags", ctypes.c_ulong),
            ]

        user32 = ctypes.windll.user32
        user32.MonitorFromWindow.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        user32.MonitorFromWindow.restype = ctypes.c_void_p
        user32.GetMonitorInfoW.argtypes = [ctypes.c_void_p, ctypes.POINTER(_MONITORINFO)]
        user32.GetMonitorInfoW.restype = ctypes.c_bool
        user32.GetWindowRect.argtypes = [ctypes.c_void_p, ctypes.POINTER(_RECT)]
        user32.GetWindowRect.restype = ctypes.c_bool
        user32.SetWindowPos.argtypes = [
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_uint,
        ]
        user32.SetWindowPos.restype = ctypes.c_bool

        MONITOR_DEFAULTTOPRIMARY = 1
        hmon = user32.MonitorFromWindow(hwnd, MONITOR_DEFAULTTOPRIMARY)
        if not hmon:
            return

        mi = _MONITORINFO()
        mi.cbSize = ctypes.sizeof(_MONITORINFO)
        if not user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
            return

        rect = _RECT()
        if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
            return

        work = mi.rcWork
        work_w = max(640, work.right - work.left)
        work_h = max(480, work.bottom - work.top)

        cur_w = max(640, rect.right - rect.left)
        cur_h = max(480, rect.bottom - rect.top)

        # Clamp size to fit comfortably inside the monitor's usable work area
        target_w = min(cur_w, max(640, work_w - 32))
        target_h = min(cur_h, max(480, work_h - 32))

        target_x = work.left + max(0, (work_w - target_w) // 2)
        target_y = work.top + max(0, (work_h - target_h) // 2)

        SWP_NOZORDER = 0x0004
        SWP_NOACTIVATE = 0x0010
        user32.SetWindowPos(hwnd, None, target_x, target_y, target_w, target_h, SWP_NOZORDER | SWP_NOACTIVATE)
    except Exception:
        pass


def _load_linux_icon_pixbufs():
    """Load multi-size pixbufs (<=128px) so X11 _NET_WM_ICON never exceeds XMaxRequestSize."""
    icon_path = os.path.join(get_resource_dir(), "assets", "pulseplot.png")
    if not os.path.isfile(icon_path):
        return []
    try:
        from gi.repository import GdkPixbuf
        pixbufs = []
        for size in (16, 32, 48, 64, 128):
            pb = GdkPixbuf.Pixbuf.new_from_file_at_scale(icon_path, size, size, True)
            if pb is not None:
                pixbufs.append(pb)
        return pixbufs
    except Exception:
        return []


def configure_linux_desktop_identity():
    """Set GLib/GDK/GTK app identity & icon so Ubuntu/GNOME docks group the window under PulsePlot."""
    if not sys.platform.startswith("linux"):
        return
    try:
        import gi
        gi.require_version("Gdk", "3.0")
        gi.require_version("Gtk", "3.0")
        from gi.repository import GLib, Gdk, Gtk

        GLib.set_prgname("pulseplot")
        GLib.set_application_name(WINDOW_TITLE)
        Gdk.set_program_class(WINDOW_TITLE)

        pixbufs = _load_linux_icon_pixbufs()
        if pixbufs:
            Gtk.Window.set_default_icon_list(pixbufs)
    except Exception:
        pass


def apply_linux_window_icon(window):
    """Apply multi-size icon list directly to the GTK window for X11/GNOME dock & Alt-Tab."""
    if not sys.platform.startswith("linux") or window is None:
        return
    try:
        from gi.repository import GLib
        pixbufs = _load_linux_icon_pixbufs()
        native = getattr(window, "native", None)
        if pixbufs and native is not None:
            GLib.idle_add(native.set_icon_list, pixbufs)
    except Exception:
        pass


def main():
    global _main_window
    _set_update_state(current_version=get_app_version())

    if sys.platform == "win32":
        try:
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("PulsePlot.Desktop.App")
        except Exception:
            pass
    elif sys.platform.startswith("linux"):
        configure_linux_desktop_identity()

    port = pick_port(HOST, DEFAULT_PORT)
    server = ThreadingHTTPServer((HOST, port), ChartRequestHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    url = f"http://{HOST}:{port}/"
    storage_path = acquire_storage_dir()

    init_w, init_h = 1280, 800
    init_x, init_y = None, None
    min_w, min_h = 800, 520
    try:
        screens = webview.screens
        if screens:
            s = screens[0]
            init_w = min(1360, max(720, int(s.width * 0.85)))
            init_h = min(860, max(520, int(s.height * 0.85)))
            min_w = min(900, int(s.width * 0.7))
            min_h = min(560, int(s.height * 0.7))
            init_x = max(0, (s.width - init_w) // 2)
            init_y = max(0, (s.height - init_h) // 2)
    except Exception:
        pass

    window = webview.create_window(
        title=WINDOW_TITLE,
        url=url,
        width=init_w,
        height=init_h,
        x=init_x,
        y=init_y,
        min_size=(min_w, min_h),
        background_color="#131722",
        js_api=DesktopApi(),
    )

    _main_window = window

    def on_window_state_changed(*_args):
        if sys.platform != "win32":
            return
        try:
            hwnd = _find_own_hwnd_windows()
            if not hwnd:
                return
            is_max = bool(ctypes.windll.user32.IsZoomed(hwnd))
            if is_max != _last_is_maximized:
                apply_windows_titlebar_theme(_current_theme)
        except Exception:
            pass

    def on_shown():
        fit_window_to_screen_windows()
        apply_windows_titlebar_theme(_current_theme)
        apply_windows_icon()
        apply_linux_window_icon(window)
        threading.Timer(1.5, start_check_updates).start()

    window.events.shown += on_shown
    window.events.maximized += on_window_state_changed
    window.events.restored += on_window_state_changed
    window.events.resized += on_window_state_changed

    try:
        webview.start(private_mode=False, storage_path=storage_path)
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
