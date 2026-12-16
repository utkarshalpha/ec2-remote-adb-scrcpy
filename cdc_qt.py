#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""PySide6 desktop shell for Convrse Device Control.

The device operations remain shared with the proven CDC implementation while
Qt owns presentation, scheduling, dialogs, window embedding, and thread-safe UI
delivery.  This keeps the operational behavior stable and removes Tk's layout
and native-window limitations.
"""

import os
import re
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime


def _startup_trace(message):
    """Leave a small frozen-startup trail beside the EXE for field support."""
    if not getattr(sys, "frozen", False):
        return
    try:
        path = os.path.join(
            os.path.dirname(sys.executable), "Convrse-Device-Control-startup.log")
        with open(path, "a", encoding="utf-8") as handle:
            handle.write(f"{datetime.now():%Y-%m-%d %H:%M:%S.%f}  {message}\n")
    except OSError:
        pass


_startup_trace("Python entry loaded")

# The packaged Windows build must always use the native platform plugin.  This
# also shields the release from inherited test/automation environments that
# silently select Qt's non-windowed offscreen backend.
if getattr(sys, "frozen", False) and os.name == "nt":
    os.environ["QT_QPA_PLATFORM"] = "windows"

from PySide6.QtCore import QObject, Qt, QTimer, Signal
from PySide6.QtGui import QColor, QIcon, QPixmap, QTextCharFormat, QTextCursor
from PySide6.QtWidgets import (
    QApplication,
    QFileDialog,
    QFrame,
    QHBoxLayout,
    QLabel,
    QMainWindow,
    QMessageBox,
    QPushButton,
    QSplitter,
    QTextEdit,
    QVBoxLayout,
    QWidget,
)

_startup_trace("PySide6 imports complete")

import scrcpy_remote as legacy

_startup_trace("CDC operations module imported")


APP_NAME = legacy.APP_NAME
APP_SHORT_NAME = legacy.APP_SHORT_NAME
APP_VERSION = "V1.1"

BG = "#070C16"
BG_ALT = "#0B1220"
SIDEBAR = "#0C1423"
SURFACE = "#121D30"
SURFACE_2 = "#17243A"
SURFACE_3 = "#1C2C45"
BORDER = "#243653"
TEXT = "#F3F7FC"
MUTED = "#95A7C2"
SUBTLE = "#657A99"
BLUE = "#64A2FF"
BLUE_HOVER = "#82B5FF"
GREEN = "#43D6A3"
AMBER = "#F2C45E"
RED = "#FF7081"

AI_PQ_PROPERTIES = {
    "persist.vendor.rkpq.dc.enable": "0",
    "persist.vendor.rkpq.fe.enable": "0",
    "persist.vendor.rkpq.hwpq_aisd_enable": "0",
    "persist.vendor.rkpq.hwpq_lce_ratio": "0",
    "persist.vendor.rkpq.hwpq_shp_en": "0",
    "persist.vendor.rkpq.iptv_sr_enable": "0",
    "persist.vendor.rkpq.memc.enable": "0",
    "persist.vendor.rkpq.memc.stp.enable": "0",
    "persist.vendor.rkpq.sr.enable": "0",
    "vendor.hwc.hwpq_force_enable": "0",
    "vendor.tvinput.rkpq.vdpp_shp_en": "0",
}


def resource_path(relative_path):
    base = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base, relative_path)


APP_STYLESHEET = f"""
* {{
    font-family: "Segoe UI";
    font-size: 12px;
    color: {TEXT};
}}
QMainWindow, QWidget#Root {{ background: {BG}; }}
QWidget#Header, QWidget#Footer {{ background: {BG_ALT}; }}
QFrame#Sidebar {{ background: {SIDEBAR}; border: 1px solid #13213A; }}
QFrame#Card, QFrame#StageToolbar, QFrame#Console {{
    background: {SURFACE};
    border: 1px solid {BORDER};
    border-radius: 8px;
}}
QLabel#Brand {{
    background: {BLUE}; color: {BG}; font-size: 14px; font-weight: 800;
    border-radius: 6px; padding: 9px 12px;
}}
QLabel#Logo {{ background: white; border-radius: 8px; padding: 3px; }}
QLabel#AppTitle {{ font-size: 20px; font-weight: 700; color: {TEXT}; }}
QLabel#AppSubtitle, QLabel#Overline {{
    color: {BLUE}; font-size: 10px; font-weight: 700; letter-spacing: 1px;
}}
QLabel#CardTitle {{ font-size: 14px; font-weight: 700; color: {TEXT}; }}
QLabel#FieldLabel {{
    color: {SUBTLE}; font-size: 9px; font-weight: 700; letter-spacing: 0.8px;
}}
QLabel#Secondary {{ color: {MUTED}; }}
QLabel#Tertiary {{ color: {SUBTLE}; font-size: 10px; }}
QLabel#StageTitle {{ font-size: 18px; font-weight: 700; }}
QLabel#EmptyTitle {{ font-size: 21px; font-weight: 700; }}
QLabel#Package {{
    background: {BG_ALT}; border: 1px solid #1C2C46; border-radius: 5px;
    color: {MUTED}; font-family: "Cascadia Mono"; font-size: 10px; padding: 8px;
}}
QLabel#TunnelPill {{
    background: {SURFACE_2}; border: 1px solid {BORDER}; border-radius: 7px;
    color: {MUTED}; padding: 8px 12px; font-weight: 700;
}}
QLabel#TunnelPill[tone="online"] {{ color: {GREEN}; border-color: #245B50; }}
QLabel#TunnelPill[tone="pending"] {{ color: {AMBER}; border-color: #5B4C27; }}
QLabel#TunnelPill[tone="error"] {{ color: {RED}; border-color: #633044; }}
QLabel#StatusDot {{ color: {GREEN}; font-size: 10px; }}
QLabel#AiStatus {{
    background: {BG_ALT}; border: 1px solid {BORDER}; border-radius: 6px;
    color: {MUTED}; padding: 9px; font-weight: 700;
}}
QLabel#AiStatus[tone="online"] {{ color: {GREEN}; border-color: #245B50; }}
QLabel#AiStatus[tone="pending"] {{ color: {AMBER}; border-color: #5B4C27; }}
QLabel#AiStatus[tone="error"] {{ color: {RED}; border-color: #633044; }}
QLineEdit, QComboBox {{
    background: {BG_ALT}; border: 1px solid {BORDER}; border-radius: 5px;
    color: {TEXT}; padding: 7px 9px; min-height: 19px;
}}
QLineEdit:focus, QComboBox:focus {{ border: 1px solid {BLUE}; }}
QComboBox::drop-down {{ border: 0; width: 24px; }}
QComboBox QAbstractItemView {{
    background: {SURFACE_2}; border: 1px solid {BORDER}; selection-background-color: {SURFACE_3};
}}
QPushButton {{
    background: {SURFACE_2}; border: 1px solid {SURFACE_3}; border-radius: 7px;
    color: {TEXT}; padding: 7px 11px; min-height: 22px;
}}
QPushButton:hover {{ background: {SURFACE_3}; border-color: #395171; }}
QPushButton:pressed {{ background: #213451; }}
QPushButton:disabled {{ color: {SUBTLE}; background: #101A2B; border-color: #18263C; }}
QPushButton[role="primary"] {{
    background: {BLUE}; color: {BG}; border-color: {BLUE}; font-weight: 700;
}}
QPushButton[role="primary"]:hover {{ background: {BLUE_HOVER}; border-color: {BLUE_HOVER}; }}
QPushButton[role="danger"] {{ background: #462333; color: #FFB6C0; border-color: #673247; }}
QPushButton[role="danger"]:hover {{ background: {RED}; color: {BG}; border-color: {RED}; }}
QPushButton[role="quiet"] {{ background: transparent; color: {MUTED}; border-color: {BORDER}; }}
QPushButton[role="nav"] {{
    background: transparent; color: {MUTED}; border: 0; border-radius: 6px;
    padding: 8px 10px; font-weight: 600;
}}
QPushButton[role="nav"]:hover {{ background: {SURFACE_2}; color: {TEXT}; }}
QPushButton[role="nav"][active="true"] {{ background: {BLUE}; color: {BG}; }}
QPushButton#RemoteButton {{ min-height: 27px; }}
QFrame#CategoryNav {{
    background: {BG_ALT}; border: 1px solid {BORDER}; border-radius: 8px;
}}
QScrollArea {{ background: transparent; border: 0; }}
QScrollArea > QWidget > QWidget {{ background: transparent; }}
QScrollBar:vertical {{ background: transparent; width: 9px; margin: 2px; }}
QScrollBar::handle:vertical {{ background: #314563; border-radius: 4px; min-height: 34px; }}
QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical {{ height: 0; }}
QSplitter::handle {{ background: {BG}; }}
QSplitter::handle:vertical {{ height: 8px; }}
QSplitter::handle:horizontal {{ width: 8px; }}
QTextEdit#CommandConsole {{
    background: #050910; border: 0; border-radius: 6px; color: #B9C8DD;
    font-family: "Cascadia Mono"; font-size: 11px; padding: 8px;
}}
"""


def _set_role(widget, role):
    widget.setProperty("role", role)
    return widget


def _label(text, object_name=None):
    widget = QLabel(text)
    if object_name:
        widget.setObjectName(object_name)
    return widget


class UiBridge(QObject):
    requested = Signal(object, object, object)


class ValueAdapter:
    """Small compatibility adapter for the legacy StringVar surface."""

    def __init__(self, getter, setter):
        self._getter = getter
        self._setter = setter

    def get(self):
        return self._getter()

    def set(self, value):
        self._setter(str(value))


class ButtonAdapter:
    def __init__(self, button):
        self.widget = button

    def configure(self, **kwargs):
        if "text" in kwargs:
            self.widget.setText(str(kwargs["text"]))
        if "state" in kwargs:
            self.widget.setEnabled(kwargs["state"] not in ("disabled", False))


class ComboAdapter:
    def __init__(self, combo):
        self.widget = combo

    def __setitem__(self, key, value):
        if key != "values":
            raise KeyError(key)
        current = self.widget.currentText()
        self.widget.blockSignals(True)
        self.widget.clear()
        self.widget.addItems([str(item) for item in value])
        index = self.widget.findText(current)
        self.widget.setCurrentIndex(index)
        self.widget.blockSignals(False)


class QtMessageBoxAdapter:
    @staticmethod
    def _parent():
        return QApplication.activeWindow()

    @classmethod
    def showinfo(cls, title, message, **_kwargs):
        QMessageBox.information(cls._parent(), title, message)

    @classmethod
    def showwarning(cls, title, message, **_kwargs):
        QMessageBox.warning(cls._parent(), title, message)

    @classmethod
    def showerror(cls, title, message, **_kwargs):
        QMessageBox.critical(cls._parent(), title, message)

    @classmethod
    def askyesno(cls, title, message, **_kwargs):
        result = QMessageBox.question(
            cls._parent(), title, message,
            QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No,
            QMessageBox.StandardButton.No,
        )
        return result == QMessageBox.StandardButton.Yes


class QtFileDialogAdapter:
    @staticmethod
    def _filter(filetypes):
        return ";;".join(f"{label} ({pattern})" for label, pattern in (filetypes or []))

    @classmethod
    def askopenfilename(cls, title="Open", filetypes=None, **_kwargs):
        path, _selected = QFileDialog.getOpenFileName(
            QApplication.activeWindow(), title, "", cls._filter(filetypes))
        return path

    @classmethod
    def askopenfilenames(cls, title="Open", filetypes=None, **_kwargs):
        paths, _selected = QFileDialog.getOpenFileNames(
            QApplication.activeWindow(), title, "", cls._filter(filetypes))
        return tuple(paths)

    @classmethod
    def asksaveasfilename(cls, title="Save", initialfile="", defaultextension="",
                          filetypes=None, **_kwargs):
        suggested = initialfile
        path, _selected = QFileDialog.getSaveFileName(
            QApplication.activeWindow(), title, suggested, cls._filter(filetypes))
        if path and defaultextension and not os.path.splitext(path)[1]:
            path += defaultextension
        return path


class CommandConsole(QFrame):
    def __init__(self, parent=None):
        super().__init__(parent)
        self.setObjectName("Console")
        self.setMinimumHeight(145)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(9, 7, 9, 9)
        layout.setSpacing(6)

        header = QHBoxLayout()
        live = _label("●  LIVE", "Overline")
        header.addWidget(live)
        header.addStretch(1)

        copy_button = _set_role(QPushButton("Copy"), "quiet")
        copy_button.clicked.connect(self.copy_all)
        export_button = _set_role(QPushButton("Save"), "quiet")
        export_button.clicked.connect(self.export_log)
        clear_button = _set_role(QPushButton("Clear"), "quiet")
        clear_button.clicked.connect(self.clear)
        header.addWidget(copy_button)
        header.addWidget(export_button)
        header.addWidget(clear_button)
        layout.addLayout(header)

        self.output = QTextEdit()
        self.output.setObjectName("CommandConsole")
        self.output.setReadOnly(True)
        self.output.document().setMaximumBlockCount(12000)
        layout.addWidget(self.output, 1)

    def append_message(self, message, color=None):
        cursor = self.output.textCursor()
        cursor.movePosition(QTextCursor.MoveOperation.End)
        char_format = QTextCharFormat()
        char_format.setForeground(QColor(color or "#B9C8DD"))
        cursor.setCharFormat(char_format)
        timestamp = datetime.now().strftime("%H:%M:%S")
        cursor.insertText(f"{timestamp}  {message.rstrip()}\n")
        self.output.setTextCursor(cursor)
        self.output.ensureCursorVisible()

    def copy_all(self):
        QApplication.clipboard().setText(self.output.toPlainText())

    def clear(self):
        self.output.clear()

    def export_log(self):
        default = f"CDC-command-log-{datetime.now():%Y%m%d-%H%M%S}.txt"
        path, _selected = QFileDialog.getSaveFileName(
            self, "Export command console", default, "Text log (*.txt)")
        if path:
            if not os.path.splitext(path)[1]:
                path += ".txt"
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(self.output.toPlainText())


class OperationsMixin:
    """Receives the battle-tested non-visual CDC operations at module load."""


_UI_METHODS = {
    "__init__", "_enable_dark_titlebar", "_build_style", "_build_dashboard_ui",
    "_sidebar_group", "_section_connection", "_section_remote",
    "_section_app_recovery", "_section_utilities", "_section_stream",
    "_section_status", "toggle_log", "_set_tunnel_state", "ui", "worker",
    "logline", "_adopt_scrcpy_window", "_resize_embedded_mirror",
    "_clear_mirror_embed", "on_close",
}
for _method_name, _method in legacy.ScrcpyRemote.__dict__.items():
    if _method_name not in _UI_METHODS and (
            callable(_method) or isinstance(_method, (staticmethod, classmethod))):
        setattr(OperationsMixin, _method_name, _method)


class CdcMainWindow(OperationsMixin, QMainWindow):
    def __init__(self):
        _startup_trace("Main window construction started")
        super().__init__()
        self.setWindowTitle(f"{APP_NAME} · {APP_VERSION}")
        self.setWindowIcon(QIcon(resource_path("assets/convrse-logo.png")))
        self.resize(1500, 960)
        self.setMinimumSize(1024, 700)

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
        self.scrcpy_hwnd = None
        self.mirror_aspect = None
        self.session_touch_downs = 0
        self.session_tracking_downs = 0
        self.session_clicks = 0
        self.session_keys = 0
        self._timers = {}
        self._timer_sequence = 0
        self._ai_guard_lock = threading.Lock()
        self._ai_guard_last_serial = None

        self._bridge = UiBridge(self)
        self._bridge.requested.connect(
            self._execute_ui, Qt.ConnectionType.QueuedConnection)

        _startup_trace("Main window state initialized")
        self._build_ui()
        _startup_trace("Main window UI built")
        self._install_adapters()
        _startup_trace("Main window adapters installed")
        legacy.messagebox = QtMessageBoxAdapter
        legacy.filedialog = QtFileDialogAdapter
        legacy.set_command_observer(self._observe_command)

        self.ai_guard_timer = QTimer(self)
        self.ai_guard_timer.setInterval(12000)
        self.ai_guard_timer.timeout.connect(self._ai_pq_watchdog)
        self.ai_guard_timer.start()

        self.logline("[CDC] Qt operator console ready. Command telemetry is live.")
        self.after(150, self.refresh_devices)
        _startup_trace("Main window construction complete")

    # ---------- Qt UI ----------
    def _build_ui(self):
        root = QWidget()
        root.setObjectName("Root")
        self.setCentralWidget(root)
        outer = QVBoxLayout(root)
        outer.setContentsMargins(0, 0, 0, 0)
        outer.setSpacing(0)

        outer.addWidget(self._build_header())

        body = QSplitter(Qt.Orientation.Horizontal)
        body.setChildrenCollapsible(False)
        body.setHandleWidth(8)
        body.addWidget(self._build_sidebar())
        body.addWidget(self._build_workspace())
        body.setStretchFactor(0, 0)
        body.setStretchFactor(1, 1)
        body.setSizes([385, 1115])
        outer.addWidget(body, 1)
        self.main_splitter = body

    def _build_header(self):
        header = QWidget()
        header.setObjectName("Header")
        layout = QHBoxLayout(header)
        layout.setContentsMargins(18, 13, 18, 13)
        layout.setSpacing(13)
        logo = _label("", "Logo")
        logo.setFixedSize(50, 50)
        pixmap = QPixmap(resource_path("assets/convrse-logo.png"))
        logo.setPixmap(pixmap.scaled(
            42, 42, Qt.AspectRatioMode.KeepAspectRatio,
            Qt.TransformationMode.SmoothTransformation))
        logo.setAlignment(Qt.AlignmentFlag.AlignCenter)
        layout.addWidget(logo)

        titles = QVBoxLayout()
        titles.setSpacing(1)
        titles.addWidget(_label(APP_NAME, "AppTitle"))
        titles.addWidget(_label("DEVICE OPERATIONS  ·  V1", "AppSubtitle"))
        layout.addLayout(titles)
        layout.addStretch(1)

        self.status_label = _label("Ready", "Secondary")
        self.status_label.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        self.status_label.setMaximumWidth(360)
        layout.addWidget(self.status_label)

        status_wrap = QVBoxLayout()
        status_wrap.setSpacing(3)
        secure = _label("SECURE TUNNEL", "FieldLabel")
        secure.setAlignment(Qt.AlignmentFlag.AlignRight)
        status_wrap.addWidget(secure)
        self.tunnel_label = _label("Disconnected", "TunnelPill")
        self.tunnel_label.setProperty("tone", "idle")
        self.tunnel_label.setAlignment(Qt.AlignmentFlag.AlignCenter)
        status_wrap.addWidget(self.tunnel_label)
        layout.addLayout(status_wrap)
        return header

    def _category_page(self, *cards):
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(8)
        for card in cards:
            layout.addWidget(card)
        layout.addStretch(1)
        return page

    def _card(self, title):
        card = QFrame()
        card.setObjectName("Card")
        layout = QVBoxLayout(card)
        layout.setContentsMargins(11, 10, 11, 11)
        layout.setSpacing(8)
        layout.addWidget(_label(title, "CardTitle"))
        return card, layout

    # ---------- Rockchip AI-PQ guard ----------

    @staticmethod
    def _parse_getprop(output):
        values = {}
        for line in (output or "").splitlines():
            match = re.match(r"^\[([^]]+)\]: \[(.*)\]$", line.strip())
            if match:
                values[match.group(1)] = match.group(2)
        return values

    def _read_ai_pq_state(self, serial):
        result = legacy.adb_command(
            "shell", "getprop", serial=serial, timeout=30, telemetry=False)
        return result, self._parse_getprop(result[1])

    def _ensure_adb_root(self, serial):
        identity = legacy.adb_command(
            "shell", "id", serial=serial, timeout=15, telemetry=False)
        if identity[0] == 0 and "uid=0(root)" in identity[1]:
            return True
        result = legacy.adb_command("root", serial=serial, timeout=30)
        if result[0] != 0 or "cannot run as root" in result[1].lower():
            return False
        time.sleep(2.0)
        legacy.run_command([legacy.ADB, "connect", serial], timeout=20)
        identity = legacy.adb_command(
            "shell", "id", serial=serial, timeout=15, telemetry=False)
        return identity[0] == 0 and "uid=0(root)" in identity[1]

    def _ai_pq_watchdog(self):
        if self.active_serial():
            self.enforce_ai_pq_off(silent=True)

    def verify_ai_pq_state(self):
        serial = self.require_serial()
        if not serial:
            return
        self._set_ai_pq_status("Verifying device properties…", "pending")

        def job():
            result, values = self._read_ai_pq_state(serial)
            if result[0] != 0:
                self.ui(self._set_ai_pq_status, "Unable to read AI-PQ properties", "error")
                return
            drift = {
                name: values.get(name, "<missing>")
                for name, expected in AI_PQ_PROPERTIES.items()
                if values.get(name) != expected
            }
            if drift:
                detail = ", ".join(f"{name}={value}" for name, value in drift.items())
                self.logline("[AI-PQ] Enabled or inconsistent properties: " + detail)
                self.ui(
                    self._set_ai_pq_status,
                    f"Attention · {len(drift)} setting(s) are not off", "error")
            else:
                self.ui(
                    self._set_ai_pq_status,
                    f"Protected · {len(AI_PQ_PROPERTIES)}/{len(AI_PQ_PROPERTIES)} verified off",
                    "online")
        self.worker(job)

    def enforce_ai_pq_off(self, silent=False):
        serial = self.active_serial()
        if not serial:
            if not silent:
                self.require_serial()
            return
        if not self._ai_guard_lock.acquire(blocking=False):
            return
        if not silent:
            self._set_ai_pq_status("Enforcing hardware off-state…", "pending")

        def job():
            try:
                result, values = self._read_ai_pq_state(serial)
                if result[0] != 0:
                    self.ui(self._set_ai_pq_status, "Device property read failed", "error")
                    return
                drift = {
                    name: values.get(name, "<missing>")
                    for name, expected in AI_PQ_PROPERTIES.items()
                    if values.get(name) != expected
                }
                if not drift:
                    self.ui(
                        self._set_ai_pq_status,
                        f"Protected · {len(AI_PQ_PROPERTIES)}/{len(AI_PQ_PROPERTIES)} verified off",
                        "online")
                    return

                self.ui(
                    self._set_ai_pq_status,
                    f"Correcting {len(drift)} hardware setting(s)…", "pending")
                if not self._ensure_adb_root(serial):
                    self.logline("[AI-PQ] ADB root is required but could not be enabled.")
                    self.ui(self._set_ai_pq_status, "Root access unavailable", "error")
                    return

                legacy.adb_command(
                    "shell", "stop", "rkswpq_demo", serial=serial, timeout=20)
                failures = []
                for name, expected in AI_PQ_PROPERTIES.items():
                    set_result = legacy.adb_command(
                        "shell", "setprop", name, expected,
                        serial=serial, timeout=20)
                    if set_result[0] != 0:
                        failures.append(name)

                # Force the vendor display pipeline to consume the new values,
                # even when its UI toggle reports stale state.
                legacy.adb_command(
                    "shell", "setprop", "vendor.tvinput.rkpq.update_vdpp_cfg", "0",
                    serial=serial, timeout=20)
                legacy.adb_command(
                    "shell", "setprop", "vendor.tvinput.rkpq.update_vdpp_cfg", "1",
                    serial=serial, timeout=20)
                time.sleep(0.8)

                verify_result, verified = self._read_ai_pq_state(serial)
                remaining = {
                    name: verified.get(name, "<missing>")
                    for name, expected in AI_PQ_PROPERTIES.items()
                    if verified.get(name) != expected
                }
                if verify_result[0] != 0 or failures or remaining:
                    detail = ", ".join(
                        f"{name}={value}" for name, value in remaining.items())
                    self.logline(
                        "[AI-PQ] Verification failed after enforcement: " +
                        (detail or ", ".join(failures) or "device read failed"))
                    self.ui(
                        self._set_ai_pq_status,
                        f"Enforcement incomplete · {len(remaining) or len(failures)} remaining",
                        "error")
                    return

                self.logline(
                    f"[AI-PQ] Corrected {len(drift)} setting(s); hardware state verified off.")
                self.ui(
                    self._set_ai_pq_status,
                    f"Protected · corrected {len(drift)}, all verified off", "online")
            finally:
                self._ai_guard_lock.release()
        self.worker(job)

    # ---------- compatibility + telemetry ----------
    def _execute_ui(self, callback, args, kwargs):
        try:
            callback(*tuple(args), **dict(kwargs))
        except Exception as exc:
            self.console.append_message(f"[UI ERROR] {exc}", RED)

    def ui(self, callback, *args, **kwargs):
        self._bridge.requested.emit(callback, args, kwargs)

    def worker(self, callback):
        threading.Thread(target=callback, daemon=True).start()

    def after(self, milliseconds, callback, *args):
        self._timer_sequence += 1
        timer_id = self._timer_sequence
        timer = QTimer(self)
        timer.setSingleShot(True)

        def fire():
            self._timers.pop(timer_id, None)
            callback(*args)
            timer.deleteLater()

        timer.timeout.connect(fire)
        self._timers[timer_id] = timer
        timer.start(int(milliseconds))
        return timer_id

    def after_cancel(self, timer_id):
        timer = self._timers.pop(timer_id, None)
        if timer is not None:
            timer.stop()
            timer.deleteLater()

    def logline(self, text):
        color = "#B9C8DD"
        upper = text.upper()
        if "FAILED" in upper or "ERROR" in upper or "NOT FOUND" in upper:
            color = RED
        elif text.startswith("[SSH]"):
            color = "#79D8FF"
        elif text.startswith("[EXEC]"):
            color = BLUE
        elif "SAVED" in upper or "CONNECTED" in upper or "READY" in upper:
            color = GREEN
        self.ui(self.console.append_message, text, color)

    def _observe_command(self, event, command, result=None):
        if event == "start":
            self.logline("[EXEC] " + legacy.command_text(command))
            return
        rc, output, elapsed = result
        summary = f"[EXIT {rc}] {elapsed:.2f}s"
        if output:
            summary += "\n" + output
        self.logline(summary)

    # ---------- Qt-native scrcpy embedding ----------

    def run_claude(self):
        serial = self.active_serial()
        environment = self._terminal_environment(serial)
        working_directory = legacy.app_dir()
        if getattr(sys, "frozen", False) and os.path.basename(working_directory).lower() == "dist":
            working_directory = os.path.dirname(working_directory)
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
                subprocess.Popen(command, cwd=working_directory, env=environment)
            self.status_var.set("Claude terminal opened" + (f" for {serial}" if serial else ""))
        except Exception as exc:
            QtMessageBoxAdapter.showerror(APP_NAME, f"Could not open Claude:\n{exc}")

    def closeEvent(self, event):
        if self.capture_proc:
            if QtMessageBoxAdapter.askyesno(
                    APP_NAME, "A CDC diagnostic session is recording.\n\nStop and save it now?"):
                self.stop_debug_capture()
                QtMessageBoxAdapter.showinfo(
                    APP_NAME,
                    "The diagnostic ZIP is being saved. Close CDC again when saving finishes.")
            event.ignore()
            return
        if self.scrcpy_proc and self.scrcpy_proc.poll() is None:
            try:
                self.scrcpy_proc.terminate()
            except Exception:
                pass
        if self.ssh_proc and self.ssh_proc.poll() is None:
            try:
                self.ssh_proc.terminate()
            except Exception:
                pass
        legacy.set_command_observer(None)
        event.accept()
