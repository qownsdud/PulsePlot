import ctypes
import http.server
import os
import socket
import socketserver
import sys
import threading
import webview

HOST = "127.0.0.1"
DEFAULT_PORT = 8765
WINDOW_TITLE = "PulsePlot"

_lock_file_handle = None
_window_icons = []


def get_resource_dir() -> str:
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return sys._MEIPASS
    return os.path.dirname(os.path.abspath(__file__))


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


def apply_windows_titlebar_theme(theme: str):
    """Sync this window's native Windows 10/11 title bar color with app Dark/Light theme."""
    if sys.platform != "win32":
        return
    try:
        dwmapi = ctypes.windll.dwmapi
        hwnd = _find_own_hwnd_windows()
        if not hwnd:
            return

        is_light = theme == "light"
        dark_mode = ctypes.c_int(0 if is_light else 1)
        dwmapi.DwmSetWindowAttribute(hwnd, 20, ctypes.byref(dark_mode), ctypes.sizeof(dark_mode))
        dwmapi.DwmSetWindowAttribute(hwnd, 19, ctypes.byref(dark_mode), ctypes.sizeof(dark_mode))

        # Windows COLORREF format is 0x00BBGGRR (matches --bg-panel and --text)
        caption_color = ctypes.c_int(0x00FDF9F8 if is_light else 0x002D221E)
        text_color = ctypes.c_int(0x00221713 if is_light else 0x00DCD4D1)
        dwmapi.DwmSetWindowAttribute(hwnd, 35, ctypes.byref(caption_color), ctypes.sizeof(caption_color))
        dwmapi.DwmSetWindowAttribute(hwnd, 36, ctypes.byref(text_color), ctypes.sizeof(text_color))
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


def main():
    if sys.platform == "win32":
        try:
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("PulsePlot.Desktop.App")
        except Exception:
            pass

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

    def on_shown():
        fit_window_to_screen_windows()
        apply_windows_titlebar_theme("dark")
        apply_windows_icon()

    window.events.shown += on_shown

    try:
        webview.start(private_mode=False, storage_path=storage_path)
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
