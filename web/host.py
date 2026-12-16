"""Runs the desktop app's own device operations for one web operator.

The recovery actions, diagnostic sessions, APK install, screenshots and the
display guard are the same functions the desktop app runs (scrcpy_remote and
cdc_guard_ops). They were written against a small UI surface -- ``ui``,
``worker``, ``after``, ``logline``, a few status variables, and the
``messagebox``/``filedialog`` modules -- and this class provides that surface
for a browser instead of a window:

* status variables and buttons become events pushed to the operator's page;
* ``messagebox.show*`` becomes a toast, and ``askyesno`` answers with the
  confirmation the operator already gave in the browser before the call;
* ``filedialog`` hands back uploaded files, or a save path whose file is
  offered to the browser as a download once the job writes it.

Several operators can be connected to one server, so every call records which
host it belongs to in a thread-local, and the module-level dialog and command
log hooks route through it.
"""

from __future__ import annotations

import itertools
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import uuid

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = ROOT / "desktop"          # the console reuses the desktop app's operations
if str(DESKTOP) not in sys.path:
    sys.path.insert(0, str(DESKTOP))

import scrcpy_remote as legacy  # noqa: E402
from cdc_guard_ops import GuardOpsMixin, toggle_display  # noqa: E402


_local = threading.local()


def current_host():
    return getattr(_local, "host", None)


def _bind(host, confirmed=None):
    _local.host = host
    if confirmed is not None:
        _local.confirmed = confirmed


def _confirmed():
    # Carried by the threads of the call that was confirmed, not stored on the
    # host, so a later click cannot lend its answer to an earlier dialog.
    return bool(getattr(_local, "confirmed", False))


# Methods of the desktop window that are UI, not operations (as cdc_qt.py
# excludes them when it builds its OperationsMixin).
_UI_METHODS = {
    "__init__", "_enable_dark_titlebar", "_build_style", "_build_dashboard_ui",
    "_sidebar_group", "_section_connection", "_section_remote",
    "_section_app_recovery", "_section_utilities", "_section_stream",
    "_section_status", "toggle_log", "_set_tunnel_state", "ui", "worker",
    "logline", "_adopt_scrcpy_window", "_resize_embedded_mirror",
    "_clear_mirror_embed", "on_close", "set_status", "active_serial",
    "require_serial", "after", "after_cancel",
}


class LegacyOpsMixin:
    """scrcpy_remote.ScrcpyRemote's operations, without its Tk window."""


for _name, _method in legacy.ScrcpyRemote.__dict__.items():
    if _name not in _UI_METHODS and (
            callable(_method) or isinstance(_method, (staticmethod, classmethod))):
        setattr(LegacyOpsMixin, _name, _method)


# ------------------------------------------------------------- adapters --
class WebVar:
    """StringVar surface; every change is pushed to the page."""

    def __init__(self, host, name, value=""):
        self._host, self._name, self._value = host, name, value

    def get(self):
        return self._value

    def set(self, value):
        self._value = "" if value is None else str(value)
        self._host.emit("var", {"name": self._name, "value": self._value})


class WebButton:
    """ttk.Button ``configure`` surface, used by the diagnostic session."""

    def __init__(self, host, name):
        self._host, self._name = host, name
        self.options = {}

    def configure(self, **options):
        self.options.update(options)
        self._host.emit("button", {"name": self._name,
                                   "text": self.options.get("text", ""),
                                   "state": str(self.options.get("state", "normal"))})

    config = configure


class _MessageBoxRouter:
    """Stands in for tkinter.messagebox in scrcpy_remote."""

    @staticmethod
    def _toast(level, message):
        host = current_host()
        if host is not None:
            host.emit("toast", {"level": level, "text": str(message)})
            host.flush_downloads()

    def showinfo(self, _title=None, message="", **_kw):
        self._toast("info", message)

    def showwarning(self, _title=None, message="", **_kw):
        self._toast("warning", message)

    def showerror(self, _title=None, message="", **_kw):
        self._toast("error", message)

    def askyesno(self, _title=None, message="", **_kw):
        # The page asks before it calls; the answer travels with the request.
        return current_host() is not None and _confirmed()



class _FileDialogRouter:
    """Stands in for tkinter.filedialog in scrcpy_remote."""

    def askopenfilenames(self, **_kw):
        host = current_host()
        return tuple(host.pending_uploads) if host else ()

    def askopenfilename(self, **kw):
        files = self.askopenfilenames(**kw)
        return files[0] if files else ""

    def asksaveasfilename(self, initialfile="download", **_kw):
        host = current_host()
        if host is None:
            return ""
        return host.reserve_download(initialfile)


def _observe_command(event, command, result=None):
    host = current_host()
    if host is not None:
        host.observe_command(event, command, result)


legacy.messagebox = _MessageBoxRouter()
legacy.filedialog = _FileDialogRouter()
legacy.set_command_observer(_observe_command)


# ------------------------------------------------------------------ host --
class DeviceHost(LegacyOpsMixin, GuardOpsMixin):
    """One operator's view of one device, driven from the browser."""

    _ids = itertools.count(1)

    def __init__(self, emit, download_dir, sessions_dir=None):
        self.emit = emit                      # emit(kind, payload), thread-safe
        self.download_dir = Path(download_dir)
        self.download_dir.mkdir(parents=True, exist_ok=True)
        self.sessions_dir = sessions_dir
        self.serial = None
        self.pending_uploads = []
        self._pending_downloads = []
        self._download_lock = threading.Lock()
        self._timers = {}
        self._timer_ids = itertools.count(1)
        self._offered_files = {}            # download id -> path outside download_dir

        # State the operations expect, as cdc_qt.CdcMainWindow sets it up.
        self.devices = []
        self.scrcpy_proc = None
        self.ssh_proc = None
        self.ssh_port = None
        self.ssh_pem = None
        self.capture_proc = None
        self.capture_handle = None
        self.capture_dir = None
        self.capture_package = None
        self.capture_serial = None
        self.capture_pids = set()
        self.capture_started = None
        self.capture_deadline = None
        self.capture_packages = set()
        self.capture_stop_event = threading.Event()
        self.capture_metrics_handle = None
        self.capture_metrics_thread = None
        self.capture_input_proc = None
        self.capture_input_handle = None
        self.capture_timer_id = None
        self.last_network_totals = {}
        self.input_action_count = 0
        self.session_touch_downs = 0
        self.session_tracking_downs = 0
        self.session_clicks = 0
        self.session_keys = 0
        self._ai_guard_lock = threading.Lock()
        self._ai_guard_last_serial = None

        # Guard state, as cdc_v2.CdcV2Window keeps it.
        self._display_protection_enabled = False
        self._closing = False
        self._root_mode_by_serial = {}
        self._root_failure_reason_by_serial = {}
        self._guard_status_by_serial = {}
        self._guard_failure_reason_by_serial = {}
        self._guard_generation = 0
        self._ai_preferences_path_by_serial = {}

        self.status_var = WebVar(self, "status", "Ready")
        self.session_status_var = WebVar(self, "session_status", "No diagnostic session")
        self.session_detail_var = WebVar(self, "session_detail", "")
        self.current_app_var = WebVar(self, "current_app", "Foreground package: —")
        self.capture_btn = WebButton(self, "capture")

    # ---------- the UI surface the operations call ----------
    def ui(self, callback, *args, **kwargs):
        # No UI thread to hop to: the callbacks only set variables and raise
        # toasts, and both go out as events.
        _bind(self)
        callback(*args, **kwargs)

    def worker(self, callback):
        confirmed = _confirmed()

        def run():
            _bind(self, confirmed)
            try:
                callback()
            except Exception as exc:          # same contract as the desktop
                self.logline(f"[ERROR] {exc}")
            finally:
                self.flush_downloads()
        threading.Thread(target=run, daemon=True).start()

    def after(self, milliseconds, callback, *args):
        timer_id = next(self._timer_ids)
        confirmed = _confirmed()

        def fire():
            self._timers.pop(timer_id, None)
            if self._closing:
                return
            _bind(self, confirmed)
            try:
                callback(*args)
            except Exception as exc:
                self.logline(f"[ERROR] {exc}")
            finally:
                self.flush_downloads()

        timer = threading.Timer(max(0, milliseconds) / 1000.0, fire)
        timer.daemon = True
        self._timers[timer_id] = timer
        timer.start()
        return timer_id

    def after_cancel(self, timer_id):
        timer = self._timers.pop(timer_id, None)
        if timer is not None:
            timer.cancel()

    _SESSION_SAVED = re.compile(r"\[CDC Session\] Saved (.+?\.zip)\b")

    def logline(self, text):
        text = str(text).rstrip()
        self.emit("log", {"text": text})
        # A finished diagnostic session names its ZIP only here; offer it.
        match = self._SESSION_SAVED.search(text)
        if match and os.path.isfile(match.group(1)):
            self.offer_file(match.group(1))

    def offer_file(self, path):
        download_id = uuid.uuid4().hex
        self._offered_files[download_id] = Path(path)
        self.emit("download", {"id": download_id, "name": Path(path).name,
                               "size": Path(path).stat().st_size})

    def set_status(self, text):
        self.status_var.set(text)

    def active_serial(self):
        return self.serial or None

    def require_serial(self):
        if not self.serial:
            self.emit("toast", {"level": "warning",
                                "text": "No active device. Connect or refresh devices first."})
        return self.serial

    def observe_command(self, event, command, result=None):
        if event == "start":
            self.emit("log", {"text": "[EXEC] " + legacy.command_text(command)})
        elif result is not None:
            rc, _output, elapsed = result
            self.emit("log", {"text": f"[EXIT {rc}] {elapsed:.2f}s"})

    # ---------- guard surface ----------
    def _set_ai_pq_status(self, text, tone="idle"):
        self.emit("guard_status", {"text": text, "tone": tone})

    def _render_ai_evaluation(self, evaluation, supported_properties=None,
                              preference_booleans=None):
        supported = set(supported_properties) if supported_properties is not None else None
        rows = []
        for item in evaluation.toggles:
            text, tone = toggle_display(item, supported, preference_booleans)
            rows.append({"name": item.name, "value": text, "tone": tone})
        self.emit("guard_rows", {"rows": rows})

    # ---------- files ----------
    def reserve_download(self, filename):
        safe = os.path.basename(str(filename)) or "download"
        folder = self.download_dir / uuid.uuid4().hex
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / safe
        with self._download_lock:
            self._pending_downloads.append(path)
        return str(path)

    def flush_downloads(self):
        """Offer every reserved file the job has finished writing."""
        ready = []
        with self._download_lock:
            for path in list(self._pending_downloads):
                if path.is_file() and path.stat().st_size > 0:
                    self._pending_downloads.remove(path)
                    ready.append(path)
        for path in ready:
            self.emit("download", {"id": path.parent.name, "name": path.name,
                                   "size": path.stat().st_size})

    def download_path(self, download_id, name):
        offered = self._offered_files.get(download_id)
        if offered is not None:
            return offered if offered.is_file() and offered.name == os.path.basename(name) else None
        folder = (self.download_dir / os.path.basename(download_id)).resolve()
        path = (folder / os.path.basename(name)).resolve()
        if folder.parent != self.download_dir.resolve() or not path.is_file():
            return None
        return path

    # ---------- calling an operation from the page ----------
    def call(self, method_name, *args, confirmed=False, uploads=None, **kwargs):
        """Run one operation the way a button click would on the desktop."""
        self.pending_uploads = list(uploads or [])
        _bind(self, bool(confirmed))
        try:
            return getattr(self, method_name)(*args, **kwargs)
        finally:
            self.flush_downloads()

    # ---------- desktop-only conveniences, adapted ----------
    def run_claude(self):
        """Open Claude in a terminal on the machine running this server.

        Only meaningful when that machine is the operator's own (local mode);
        the app hides the button on a shared gateway.
        """
        serial = self.active_serial()
        environment = self._terminal_environment(serial)
        working_directory = str(ROOT)
        try:
            if os.name == "nt":
                wt = shutil.which("wt.exe", path=environment.get("PATH"))
                command = ([wt, "-d", working_directory, "powershell.exe", "-NoExit",
                            "-Command", "claude"] if wt else
                           ["powershell.exe", "-NoExit", "-Command", "claude"])
                self.logline("[TERMINAL] " + legacy.command_text(command))
                subprocess.Popen(command, cwd=working_directory, env=environment,
                                 creationflags=legacy._NEW_CONSOLE)
            elif sys.platform == "darwin":
                command = ["osascript", "-e",
                           f'tell application "Terminal" to do script "cd {working_directory} && claude"']
                self.logline("[TERMINAL] " + legacy.command_text(command))
                subprocess.Popen(command, env=environment)
            else:
                command = ["x-terminal-emulator", "-e", "claude"]
                self.logline("[TERMINAL] " + legacy.command_text(command))
                subprocess.Popen(command, env=environment)
        except Exception as exc:
            self.emit("toast", {"level": "error", "text": f"Could not open Claude:\n{exc}"})

    def close(self):
        self._closing = True
        for timer in list(self._timers.values()):
            timer.cancel()
        self._timers.clear()
        if self.capture_proc is not None:
            _bind(self)
            try:
                self.stop_debug_capture()
            except Exception:
                pass
