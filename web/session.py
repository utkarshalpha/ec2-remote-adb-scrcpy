"""One operator's connection, device, mirror and usage, kept on the server.

Two modes, chosen when the server starts:

* ``local``   -- runs on the operator's own computer. Like the desktop app it
                 opens ``ssh -L`` to cdm.convrse.ai with the stored key, then
                 ``adb connect`` to the private local socket.
* ``gateway`` -- runs on cdm.convrse.ai itself, where every leased 17xxx port
                 is already a local listener. No key and no SSH: it connects
                 ADB straight to 127.0.0.1:<leased port>.

Either way the leased port is a lease, not an address: the device behind it is
identified by its serial before anything acts on it, and the serial is what the
lease registry uses to warn when two operators open the same device.
"""

from __future__ import annotations

import asyncio
from collections import deque
from dataclasses import asdict
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = ROOT / "desktop"          # the console reuses the desktop app's operations
if str(DESKTOP) not in sys.path:
    sys.path.insert(0, str(DESKTOP))

import cdc_connection as conn  # noqa: E402
import cdc_stream  # noqa: E402
import cdc_usage as usage  # noqa: E402
import scrcpy_remote as legacy  # noqa: E402
from cdc_ai_guard import AUTO_ENFORCE_ON_CONNECT  # noqa: E402

import scrcpy_proto as proto  # noqa: E402
from host import DeviceHost  # noqa: E402


MODE_LOCAL = "local"
MODE_GATEWAY = "gateway"


def _tunnel_port_range():
    """Ports the CDM website leases for device tunnels (CDC_WEB_TUNNEL_PORTS)."""
    text = os.environ.get("CDC_WEB_TUNNEL_PORTS", "17000-18999")
    low, _, high = text.partition("-")
    return int(low), int(high or low)
USAGE_INTERVAL_SECONDS = 2.0

# Same candidates the desktop reads for the project shown beside the serial.
PROJECT_PROPERTY_KEYS = (
    "persist.convrse.project",
    "persist.convrse.site",
    "persist.sys.convrse.project",
    "ro.convrse.project",
)
ENCODER_FAILURE_MARKERS = (
    "video encoder", "failed to create encoder", "mediacodec", "codec error",
    "encoder error", "could not configure codec",
)


# ------------------------------------------------------------------ leases --
class LeaseRegistry:
    """Who has which device open, across every operator on this server."""

    def __init__(self):
        self._lock = threading.Lock()
        self._holders: dict[str, dict[str, dict]] = {}   # serial -> session id -> info

    def claim(self, serial, session_id, operator):
        with self._lock:
            holders = self._holders.setdefault(serial, {})
            others = [dict(info) for sid, info in holders.items() if sid != session_id]
            holders[session_id] = {"operator": operator, "since": time.time()}
            return others

    def release(self, serial, session_id):
        with self._lock:
            holders = self._holders.get(serial)
            if holders:
                holders.pop(session_id, None)
                if not holders:
                    self._holders.pop(serial, None)

    def holders(self, serial):
        with self._lock:
            return {sid: dict(info) for sid, info in self._holders.get(serial, {}).items()}


LEASES = LeaseRegistry()


class TargetRegistry:
    """Which sessions use each ADB address on the shared gateway server.

    `adb disconnect` drops the device for every client of that server, so a
    session only disconnects the address when it is the last one using it.
    """

    def __init__(self):
        self._lock = threading.Lock()
        self._users: dict[str, set[str]] = {}

    def add(self, target, session_id):
        with self._lock:
            self._users.setdefault(target, set()).add(session_id)

    def release(self, target, session_id) -> bool:
        """Forget this session's use; True when nobody else is using the address."""
        with self._lock:
            users = self._users.get(target, set())
            users.discard(session_id)
            if users:
                return False
            self._users.pop(target, None)
            return True


TARGETS = TargetRegistry()


def read_device_identity(serial):
    """Ask the device who it is -- the same reads the desktop app makes."""
    props = {}
    for key in ("ro.serialno", "ro.product.model", "ro.product.device",
                "ro.build.version.release"):
        rc, out, _elapsed = legacy.adb_command(
            "shell", "getprop", key, serial=serial, timeout=15, telemetry=False)
        props[key] = (out or "").strip() if rc == 0 else ""
    if not any(props.values()):
        return None
    project = ""
    for key in PROJECT_PROPERTY_KEYS:
        rc, out, _elapsed = legacy.adb_command(
            "shell", "getprop", key, serial=serial, timeout=10, telemetry=False)
        value = (out or "").strip() if rc == 0 else ""
        if value:
            project = value
            break
    return conn.DeviceIdentity(
        serial=props.get("ro.serialno", ""), model=props.get("ro.product.model", ""),
        name=props.get("ro.product.device", ""),
        android=props.get("ro.build.version.release", ""), project=project)


def identity_payload(identity):
    if identity is None:
        return None
    return {"serial": identity.serial, "model": identity.model, "name": identity.name,
            "android": identity.android, "project": identity.project,
            "label": identity.label(), "details": identity.details()}


def capabilities_payload(caps):
    return {"width": caps.width, "height": caps.height, "refresh_hz": caps.refresh_hz,
            "sdk": caps.sdk, "h264_encoder": caps.h264_encoder,
            "probe_error": caps.probe_error}


def usage_payload(sample, network_history, message=usage.WAITING_MESSAGE):
    """One reading as the page draws it: graph values plus the shared wording."""
    scale = usage.network_scale(network_history)
    return {
        "values": ({key: usage.history_value(key, sample)
                    for key in (*usage.METRIC_KEYS, "network_tx")} if sample else None),
        "rows": {key: usage.row_text(key, sample) for key in usage.METRIC_KEYS},
        "views": {key: asdict(usage.detail_view(key, sample, scale, message))
                  for key in usage.METRIC_KEYS},
        "network_scale": scale,
        "serial": sample.serial if sample else "",
    }


# ----------------------------------------------------------------- session --
class OperatorSession:
    def __init__(self, session_id, operator, mode, emit, loop, data_dir):
        self.id = session_id
        self.operator = operator
        self.mode = mode
        self._emit_raw = emit
        self.loop = loop
        self.data_dir = Path(data_dir)
        self.host = DeviceHost(self.emit, self.data_dir / "downloads" / session_id)
        self.lock = threading.RLock()

        self.remote_port = None
        self.local_port = None
        self.ssh_proc = None
        self.target = None                      # ADB address of the tunnel
        # Local mode only: the 2.8 gateway route runs adb on cdm.convrse.ai's
        # own ADB server (the one the tablets trust) through ssh, and scrcpy
        # through one forwarded port from the 27183-27299 block.
        self.gateway_route = False
        self.scrcpy_port = None
        self.identity = None
        self.devices = []                       # [{address, identity}]
        self.identities = {}                    # address -> DeviceIdentity
        self.claimed_serial = None

        self.preset = cdc_stream.DEFAULT_PRESET
        self.custom = {}                        # device key -> StreamPreset
        self.capabilities = {}                  # address -> DeviceStreamCapabilities
        self.encoder_bypass = set()
        self.mirror = None
        self.mirror_state = "stopped"
        self._mirror_restarted_for_encoder = False

        self.usage_wanted = False
        self._usage_thread = None
        self._usage_stop = threading.Event()
        self.closed = False

    # ---------- events ----------
    def emit(self, kind, payload=None):
        if self.closed:
            return
        message = {"type": kind, **(payload or {})}
        try:
            self.loop.call_soon_threadsafe(self._emit_raw, message)
        except RuntimeError:
            pass                                # loop already stopped

    def log(self, text):
        self.host.logline(text)

    def status(self, text):
        self.host.set_status(text)

    @property
    def serial(self):
        return self.host.serial

    def snapshot(self):
        """Everything the page needs to draw itself after a reload."""
        serial = self.serial
        caps = self.capabilities.get(serial) if serial else None
        return {
            "type": "state",
            "mode": self.mode,
            "operator": self.operator,
            "remote_port": self.remote_port,
            "local_port": self.local_port,
            "connected": bool(self.target),
            "route": self.route_text(),
            "device": serial,
            "identity": identity_payload(self.identities.get(serial)) if serial else None,
            "devices": [{"address": d["address"], "label": d["label"]} for d in self.devices],
            "preset": self.preset,
            "presets": self.preset_labels(),
            "custom": self.custom_payload(),
            "capabilities": capabilities_payload(caps) if caps else None,
            "mirror_state": self.mirror_state,
            "display_protection": self.host._display_protection_enabled,
            "has_key": conn.has_stored_key() if self.mode == MODE_LOCAL else None,
            "capture_running": self.host.capture_proc is not None,
            "status": self.host.status_var.get(),
            "current_app": self.host.current_app_var.get(),
            "session_status": self.host.session_status_var.get(),
            "session_detail": self.host.session_detail_var.get(),
        }

    def push_state(self):
        self.emit("state", {k: v for k, v in self.snapshot().items() if k != "type"})

    def route_text(self):
        if not self.target:
            return "Not connected"
        if self.mode == MODE_GATEWAY:
            return f"{self.target}  ·  on cdm.convrse.ai"
        if self.gateway_route:
            return f"Gateway ADB  →  cdm.convrse.ai:{self.remote_port}"
        return conn.describe_route(self.local_port, self.remote_port, "cdm.convrse.ai")

    # ---------- connection ----------
    def connect(self, port_text):
        with self.lock:
            if self.target:
                self.disconnect()
            remote = conn.parse_endpoint(port_text)
            if remote is None:
                self.emit("toast", {"level": "warning",
                                    "text": "Enter the ADB port the CDM website shows, for example 17002."})
                return
            if self.mode == MODE_GATEWAY:
                # On the gateway only leased tunnel ports are devices; anything
                # else on 127.0.0.1 (the CDM site, adb itself) is off limits.
                low, high = _tunnel_port_range()
                if not low <= remote <= high:
                    self.emit("toast", {"level": "warning",
                                        "text": f"Use the tunnel port the CDM website shows "
                                                f"({low}–{high}), for example 17000."})
                    return
            self.remote_port = remote
            self.emit("tunnel", {"text": "Connecting…", "tone": "pending"})
            try:
                if self.mode == MODE_LOCAL and conn.is_port_in_use(remote):
                    # The operator already ran the website's own ssh command:
                    # that forward is symmetric, so use it rather than fight it.
                    self.log(f"[SSH] Using the tunnel already open on 127.0.0.1:{remote}.")
                    self.local_port = remote
                    target = f"127.0.0.1:{remote}"
                elif self.mode == MODE_LOCAL:
                    # Gateway route first: it is the only one the tablets
                    # accept.  The direct route stays as the fallback.
                    if self._connect_via_gateway(remote):
                        self.push_state()
                        return
                    self.log("[SSH] Gateway ADB route did not reach the device; "
                             "trying the direct route.")
                    target = self._open_ssh_tunnel(remote)
                else:
                    target = f"127.0.0.1:{remote}"
                self._connect_adb(target)
            except Exception as exc:
                self._fail_connection(str(exc))
                return
            self.push_state()

    def _open_ssh_tunnel(self, remote):
        ssh = self._ssh_executable()
        local = conn.find_free_local_port()
        command = conn.build_ssh_command(ssh, str(conn.stored_key_path()), local, remote, legacy.SSH_HOST)
        self.log("[SSH] " + legacy.command_text(command))
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        self.ssh_proc = subprocess.Popen(
            command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, text=True, errors="replace",
            creationflags=creationflags)
        threading.Thread(target=self._watch_ssh, args=(self.ssh_proc,), daemon=True).start()
        self.local_port = local
        for _ in range(40):
            if conn.is_port_in_use(local):
                return f"127.0.0.1:{local}"
            if self.ssh_proc.poll() is not None:
                raise RuntimeError("SSH exited before the tunnel came up — check the key and the port.")
            time.sleep(0.25)
        raise RuntimeError("The SSH tunnel never came up.")

    def _ssh_executable(self):
        if not conn.has_stored_key():
            raise RuntimeError("Add the cdm.convrse.ai SSH key first (File › Add or change SSH key).")
        ssh = shutil.which("ssh.exe") or shutil.which("ssh")
        if not ssh:
            raise RuntimeError("OpenSSH Client is not installed on this computer.")
        return ssh

    def _connect_via_gateway(self, remote):
        """Run adb on the gateway's server.  True once the device answered."""
        ssh = self._ssh_executable()
        adb_port = conn.find_free_local_port()
        scrcpy_port = conn.find_free_scrcpy_port()
        command = conn.build_gateway_ssh_command(
            ssh, str(conn.stored_key_path()), adb_port, scrcpy_port, legacy.SSH_HOST)
        self.log("[SSH] " + legacy.command_text(command))
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.Popen(
            command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, text=True, errors="replace",
            creationflags=creationflags)
        self.ssh_proc = proc
        threading.Thread(target=self._watch_ssh, args=(proc,), daemon=True).start()
        for _ in range(40):
            if proc.poll() is not None or conn.is_port_in_use(adb_port):
                break
            time.sleep(0.25)
        if proc.poll() is not None or not conn.is_port_in_use(adb_port):
            self.log("[SSH] Gateway route: the forward never came up.")
            self._leave_gateway_mode(proc)
            return False
        os.environ["ADB_SERVER_SOCKET"] = conn.gateway_server_socket(adb_port)
        self.gateway_route = True
        self.scrcpy_port = scrcpy_port
        self.local_port = adb_port
        try:
            self._connect_adb(conn.gateway_device_address(remote))
        except RuntimeError as exc:
            self.log(f"[SSH] Gateway route: {exc}")
            self.target = None
            self._leave_gateway_mode(proc)
            return False
        return True

    def _leave_gateway_mode(self, proc=None):
        """Point adb back at the local server and drop the gateway forward.

        As in the desktop app this must happen as soon as the forward dies:
        with ADB_SERVER_SOCKET still naming a dead local port, the next adb
        call would start a fresh local server on that port.
        """
        if proc is not None and self.ssh_proc is not proc:
            return
        if self.gateway_route:
            os.environ.pop("ADB_SERVER_SOCKET", None)
        self.gateway_route = False
        self.scrcpy_port = None
        proc, self.ssh_proc = self.ssh_proc, None
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
            except OSError:
                pass

    def _watch_ssh(self, proc):
        for line in proc.stdout:
            if line.strip():
                self.log("[SSH] " + line.rstrip())
        if proc is self.ssh_proc and not self.closed:
            self.log("[SSH] Tunnel closed.")
            self.emit("tunnel", {"text": "Disconnected", "tone": "idle"})
            with self.lock:
                self._drop_device()
                self.target = None
                if self.gateway_route:
                    self._leave_gateway_mode(proc)
                else:
                    self.ssh_proc = None
            self.push_state()

    def _target_state(self, target):
        rc, out, _elapsed = legacy.adb_command("devices", timeout=15, telemetry=False)
        for line in out.splitlines()[1:]:
            parts = line.split()
            if len(parts) >= 2 and parts[0] == target:
                return parts[1]
        return None

    def _connect_adb(self, target):
        rc, out, _elapsed = legacy.adb_command("connect", target, timeout=40)
        answered = rc == 0 and any(word in out.lower() for word in ("connected", "already"))
        if not answered:
            # Through the CDM relay the handshake can outlast adb connect's own
            # 10 s limit: adb reports "failed to connect" and the device turns
            # up a second later.  Give it that time before calling it a failure.
            for _ in range(20):
                state = self._target_state(target)
                if state == "device":
                    answered = True
                    break
                if state == "unauthorized":
                    raise RuntimeError(
                        "The device has not accepted this server's ADB key. "
                        "For a tablet, use CDM wireless pairing first.")
                time.sleep(1)
        if not answered:
            raise RuntimeError(
                "No device answered on that port. The lease may have expired — "
                "open a fresh tunnel on the CDM website and use the port it shows now.")
        self.target = target
        if self.mode == MODE_GATEWAY:
            TARGETS.add(target, self.id)
        for _ in range(40):
            self.refresh_devices(preferred=target)
            if self.serial:
                break
            time.sleep(1)
        if not self.serial:
            raise RuntimeError("No device appeared on the tunnel after 40s.")
        live = "Live" if self.mode == MODE_LOCAL else "Active"
        self.emit("tunnel", {"text": f"{live} on {self.remote_port}", "tone": "online"})
        self.status("Connected")

    def _fail_connection(self, message):
        self.log(f"[Connect] {message}")
        self.emit("tunnel", {"text": "Connection failed", "tone": "error"})
        self.emit("toast", {"level": "error", "text": message})
        self.disconnect(quiet=True)

    def disconnect(self, quiet=False):
        with self.lock:
            self.stop_mirror_sync()
            target = self.target
            self._drop_device()
            # Disconnect while the forward is still up, so the shared gateway
            # server is left tidy, then close the forward.
            last_user = TARGETS.release(target, self.id) if target else False
            if target and (self.mode != MODE_GATEWAY or last_user):
                legacy.adb_command("disconnect", target, timeout=20)
            elif target:
                self.log(f"[ADB] {target} stays connected; another session is using it.")
            if self.gateway_route:
                self._leave_gateway_mode()
            elif self.ssh_proc is not None:
                proc, self.ssh_proc = self.ssh_proc, None
                try:
                    proc.terminate()
                except OSError:
                    pass
            self.target = None
            self.local_port = None
            if not quiet:
                self.emit("tunnel", {"text": "Disconnected", "tone": "idle"})
                self.status("Disconnected")
            self.push_state()

    # ---------- devices ----------
    def refresh_devices(self, preferred=None):
        rc, out, _elapsed = legacy.adb_command("devices", timeout=20, telemetry=False)
        addresses = []
        for line in out.splitlines()[1:]:
            parts = line.split()
            if len(parts) >= 2 and parts[1] == "device":
                addresses.append(parts[0])
        # Only the device behind this operator's own tunnel belongs to them;
        # on a shared gateway, everyone else's devices are in the same list.
        if self.target:
            addresses = [a for a in addresses if a == self.target]
        for address in addresses:
            if address not in self.identities:
                identity = read_device_identity(address)
                if identity:
                    self.identities[address] = identity
        for address in list(self.identities):
            if address not in addresses:
                self.identities.pop(address, None)
        self.devices = [{"address": a, "label": self.identities[a].label() if a in self.identities else a}
                        for a in addresses]
        choice = preferred if preferred in addresses else (
            self.serial if self.serial in addresses else (addresses[0] if addresses else None))
        if choice != self.serial:
            self.select_device(choice)
        else:
            self.push_state()

    def select_device(self, address):
        with self.lock:
            if address == self.serial:
                return
            # Only the device behind this operator's own tunnel can be chosen;
            # the gateway's ADB server also lists everyone else's.
            if address is not None and address not in {d["address"] for d in self.devices}:
                return
            self.stop_mirror_sync()
            self._release_lease()
            self.host.serial = address
            self.host._guard_generation += 1
            self.host._root_mode_by_serial.pop(address, None)
            identity = self.identities.get(address)
            if identity and identity.serial:
                others = LEASES.claim(identity.serial, self.id, self.operator)
                self.claimed_serial = identity.serial
                if others:
                    names = ", ".join(sorted({o["operator"] for o in others}))
                    self.emit("toast", {
                        "level": "warning",
                        "text": f"{identity.serial} is already open by {names}. "
                                "You are both on the same screen — check before acting."})
                    self.log(f"[Lease] {identity.serial} is also open by {names}.")
            self.push_state()
            if address:
                self.mirror_state = "ready"
                threading.Thread(target=self._probe_capabilities, args=(address,), daemon=True).start()
                if self.host._display_protection_enabled:
                    self.run_guard(apply_all=AUTO_ENFORCE_ON_CONNECT)
            else:
                self.mirror_state = "stopped"

    def _drop_device(self):
        self._release_lease()
        self.host.serial = None
        self.devices = []
        self.identities.clear()
        self.mirror_state = "stopped"

    def _release_lease(self):
        if self.claimed_serial:
            LEASES.release(self.claimed_serial, self.id)
            self.claimed_serial = None

    # ---------- stream settings ----------
    def _device_key(self):
        return cdc_stream.custom_device_key(self.serial)

    def custom_preset(self):
        return self.custom.get(self._device_key()) or cdc_stream.custom_preset(
            cdc_stream.DEFAULT_CUSTOM_MAX_SIZE, cdc_stream.DEFAULT_CUSTOM_FPS,
            cdc_stream.DEFAULT_CUSTOM_BITRATE_MBPS)

    def custom_payload(self):
        preset = self.custom_preset()
        return {"max_size": preset.max_size, "fps": preset.max_fps,
                "bitrate_mbps": preset.bitrate_bps / 1_000_000,
                "resolutions": [{"label": k, "value": v} for k, v in cdc_stream.CUSTOM_RESOLUTIONS.items()],
                "fps_options": list(cdc_stream.CUSTOM_FPS_OPTIONS)}

    def preset_labels(self):
        caps = self.capabilities.get(self.serial) or cdc_stream.DeviceStreamCapabilities()
        labels = [{"name": name, "label": cdc_stream.profile_label(name, preset, caps)}
                  for name, preset in cdc_stream.STREAM_PRESETS.items()]
        labels.append({"name": cdc_stream.CUSTOM_PRESET,
                       "label": cdc_stream.profile_label("Custom", self.custom_preset(), caps)})
        return labels

    def set_preset(self, name, custom=None):
        if name not in cdc_stream.PROFILE_NAMES:
            return
        if custom is not None:
            self.custom[self._device_key()] = cdc_stream.custom_preset(
                int(custom.get("max_size", 960)), int(custom.get("fps", 60)),
                float(custom.get("bitrate_mbps", 4.0)))
        changed = name != self.preset or custom is not None
        self.preset = name
        self.push_state()
        if changed and self.mirror is not None:
            self.restart_mirror()

    def resolved_config(self):
        caps = self.capabilities.get(self.serial) or cdc_stream.DeviceStreamCapabilities()
        return cdc_stream.resolve_stream_config(
            self.preset, caps, self.custom_preset(), self.serial in self.encoder_bypass)

    def _probe_capabilities(self, serial):
        if serial in self.capabilities:
            return
        errors = []
        rc, out, _e = legacy.adb_command("shell", "wm", "size", serial=serial, timeout=20, telemetry=False)
        width, height = cdc_stream.parse_wm_size(out if rc == 0 else "")
        if not width:
            errors.append("display size unavailable")
        rc, out, _e = legacy.adb_command("shell", "dumpsys", "display", serial=serial, timeout=30, telemetry=False)
        refresh = cdc_stream.parse_refresh_rate(out if rc == 0 else "")
        if refresh is None:
            errors.append("refresh rate unavailable")
        rc, out, _e = legacy.adb_command("shell", "getprop", "ro.build.version.sdk", serial=serial,
                                         timeout=15, telemetry=False)
        sdk = int(out.strip()) if rc == 0 and out.strip().isdigit() else None
        encoder = None
        try:
            jar = self._server_jar()
            push = legacy.adb_command("push", jar, proto.DEVICE_SERVER_PATH, serial=serial,
                                      timeout=60, telemetry=False)
            if push[0] == 0:
                rc, out, _e = legacy.adb_command(
                    "shell", *proto.server_command(proto.new_scid(), proto.StreamOptions())[:5],
                    "list_encoders=true", serial=serial, timeout=50, telemetry=False)
                encoder = cdc_stream.parse_h264_hardware_encoder(out)
            if not encoder:
                errors.append("hardware H.264 probe unavailable")
        except Exception as exc:
            errors.append(f"encoder probe failed: {exc}")
        caps = cdc_stream.DeviceStreamCapabilities(
            width=width, height=height, refresh_hz=refresh, sdk=sdk,
            h264_encoder=encoder, probe_error="; ".join(errors) or None)
        self.capabilities[serial] = caps
        if caps.probe_error:
            self.log(f"[Stream] {serial}: {caps.probe_error}; safe fallbacks enabled.")
        else:
            self.log(f"[Stream] {serial}: {width}x{height} @ {refresh:g} Hz · {encoder}.")
        if serial == self.serial:
            self.push_state()

    @staticmethod
    def _server_jar():
        from adb import find_server_jar
        return find_server_jar()

    # ---------- display guard ----------
    def set_display_protection(self, enabled):
        self.host._display_protection_enabled = bool(enabled)
        if not enabled:
            self.host._guard_generation += 1
            self.host._set_ai_pq_status("Off · mirror starts without display protection", "idle")
            self.log("[AI-PQ] Display protection disabled by the user.")
        else:
            self.log("[AI-PQ] Display protection enabled by the user.")
            if self.serial:
                self.run_guard(apply_all=True)
        self.push_state()
        self._start_watchdog()

    def run_guard(self, apply_all=True, force=False):
        if not self.serial:
            self.emit("toast", {"level": "info", "text": "Connect a device first."})
            return
        self.host.call("enforce_ai_pq_off", silent=True, apply_all=apply_all, force=force,
                       on_complete=lambda success: self.host.call("verify_ai_pq_state") if force else None)

    def verify_guard(self):
        self.host.call("verify_ai_pq_state")

    def _start_watchdog(self):
        # 15 s, only while protection is on, as on the desktop.
        if getattr(self, "_watchdog", None) is not None:
            return
        def loop():
            while not self.closed and self.host._display_protection_enabled:
                time.sleep(15)
                if self.closed or not self.host._display_protection_enabled:
                    break
                if self.serial:
                    try:
                        self.host.call("_ai_pq_watchdog")
                    except Exception as exc:
                        self.log(f"[AI-PQ] watchdog: {exc}")
            self._watchdog = None
        self._watchdog = threading.Thread(target=loop, daemon=True)
        self._watchdog.start()

    # ---------- usage ----------
    def set_usage(self, wanted):
        self.usage_wanted = bool(wanted)
        if self.usage_wanted and (self._usage_thread is None or not self._usage_thread.is_alive()):
            self._usage_stop.clear()
            self._usage_thread = threading.Thread(target=self._usage_loop, daemon=True)
            self._usage_thread.start()
        elif not self.usage_wanted:
            self._usage_stop.set()

    def _usage_loop(self):
        sampler = usage.UsageSampler()
        sampled = None
        failures = 0
        network = deque(maxlen=usage.HISTORY_LENGTH * 2)

        def reset(message):
            network.clear()
            self.emit("usage_reset", {"empty": usage_payload(None, network, message)})
        while not self._usage_stop.is_set() and not self.closed:
            started = time.monotonic()
            serial = self.serial
            if serial != sampled:
                sampled, failures = serial, 0
                sampler.reset()
                reset(usage.WAITING_MESSAGE if serial else usage.NO_DEVICE_MESSAGE)
            if not serial:
                self.emit("usage_status", {"text": "No device", "tone": "idle"})
            else:
                rc, out, _e = legacy.adb_command("shell", usage.USAGE_SCRIPT, serial=serial,
                                                 timeout=8, telemetry=False)
                if serial != self.serial:
                    continue
                try:
                    sample = sampler.feed(out)
                except usage.UsageParseError as exc:
                    failures += 1
                    if failures == 3:
                        self.log(f"[Usage] {serial} is not answering: {exc}")
                    self.emit("usage_status", {
                        "text": "Not answering" if failures >= 2 else "Retrying…",
                        "tone": "error" if failures >= 2 else "pending"})
                else:
                    failures = 0
                    if sample.device_changed:
                        reset(usage.WAITING_MESSAGE)
                        self.log(f"[Usage] {serial} now answers as {sample.serial}: the lease "
                                 "moved to another device, so its usage starts over.")
                    network.extend((sample.net_rx_bps, sample.net_tx_bps))
                    self.emit("usage", usage_payload(sample, network))
                    self.emit("usage_status", {"text": f"Live · {USAGE_INTERVAL_SECONDS:g} s",
                                               "tone": "online"})
            self._usage_stop.wait(max(0.0, USAGE_INTERVAL_SECONDS - (time.monotonic() - started)))

    # ---------- mirror ----------
    def stream_options(self):
        config = self.resolved_config()
        return config, proto.StreamOptions(
            max_size=config.max_size, max_fps=config.max_fps,
            video_bit_rate=config.bitrate_bps, video_encoder=config.h264_encoder or "",
            audio=True, audio_source=cdc_stream.AUDIO_SOURCE, audio_codec=cdc_stream.AUDIO_CODEC,
            audio_bit_rate=128_000)

    def set_mirror_state(self, state, detail=""):
        self.mirror_state = state
        self.emit("mirror_state", {"state": state, "detail": detail})

    async def start_mirror(self, send):
        """Start scrcpy for the selected device; ``send`` writes to the mirror socket."""
        from adb import Adb
        from mirror import MirrorSession
        if not self.serial:
            raise RuntimeError("No device selected")
        await self.stop_mirror()
        config, options = self.stream_options()
        self.set_mirror_state("starting", f"{config.name} · {config.resolution} · {config.max_fps} FPS")
        lines = []

        def server_log(text):
            lines.append(text)
            del lines[:-80]
            if any(word in text for word in ("ERROR", "WARN", "Exception")):
                self.log(text)

        adb = Adb(binary=legacy.ADB)
        session = MirrorSession(adb=adb, serial=self.serial, server_jar=self._server_jar(),
                                options=options, send=send, log=server_log,
                                forward_port=self.scrcpy_port if self.gateway_route else None)
        self.mirror = session
        try:
            info = await session.start()
        except Exception as exc:
            self.mirror = None
            text = "\n".join(lines).lower()
            if (options.video_encoder and not self._mirror_restarted_for_encoder
                    and any(marker in text for marker in ENCODER_FAILURE_MARKERS)):
                # Same one-time fallback as the desktop: retry without forcing
                # the probed hardware encoder.
                self.encoder_bypass.add(self.serial)
                self._mirror_restarted_for_encoder = True
                self.log(f"[Stream] {self.serial}: forced encoder failed; retrying with the device default.")
                return await self.start_mirror(send)
            self.set_mirror_state("failed", str(exc))
            raise
        self._mirror_restarted_for_encoder = False
        self.set_mirror_state("running", f"{info.device_name} · {config.name}")
        asyncio.create_task(self._watch_mirror(session))
        return info

    async def _watch_mirror(self, session):
        await session.closed.wait()
        if self.mirror is session:
            self.mirror = None
            await session.stop()
            self.set_mirror_state("ready", "Mirror stopped")

    async def stop_mirror(self):
        session, self.mirror = self.mirror, None
        if session is not None:
            await session.stop()
            if self.serial:
                self.set_mirror_state("ready", "Mirror stopped")

    def stop_mirror_sync(self):
        if self.mirror is None:
            return
        future = asyncio.run_coroutine_threadsafe(self.stop_mirror(), self.loop)
        try:
            future.result(timeout=10)
        except Exception:
            pass

    def restart_mirror(self):
        self.emit("mirror_restart", {})

    async def control(self, message: dict):
        """A control event from the page, checked and encoded server-side."""
        session = self.mirror
        if session is None:
            return
        kind = message.get("t")
        if kind == "touch":
            data = proto.inject_touch(
                int(message["a"]), proto.POINTER_ID_MOUSE if message.get("mouse", True)
                else proto.POINTER_ID_GENERIC_FINGER,
                int(message["x"]), int(message["y"]), int(message["w"]), int(message["h"]),
                pressure=1.0 if int(message["a"]) != proto.MOTION_ACTION_UP else 0.0,
                action_button=proto.BUTTON_PRIMARY if int(message["a"]) != proto.MOTION_ACTION_MOVE else 0,
                buttons=0 if int(message["a"]) == proto.MOTION_ACTION_UP else proto.BUTTON_PRIMARY)
        elif kind == "scroll":
            data = proto.inject_scroll(int(message["x"]), int(message["y"]), int(message["w"]),
                                       int(message["h"]), float(message.get("dx", 0)),
                                       float(message.get("dy", 0)))
        elif kind == "key":
            data = proto.inject_keycode(int(message["a"]), int(message["code"]),
                                        int(message.get("repeat", 0)), int(message.get("meta", 0)))
        elif kind == "text":
            data = proto.inject_text(str(message.get("s", "")))
        elif kind == "back":
            data = proto.back_or_screen_on(int(message.get("a", proto.KEY_ACTION_DOWN)))
        elif kind == "clipboard":
            data = proto.set_clipboard(session.next_clipboard_sequence(),
                                       str(message.get("s", "")), bool(message.get("paste", True)))
        elif kind == "rotate":
            data = proto.simple(proto.MSG_ROTATE_DEVICE)
        elif kind == "reset_video":
            data = proto.simple(proto.MSG_RESET_VIDEO)
        else:
            return
        self.host.input_action_count += 1 if kind in ("touch", "key", "back") else 0
        await session.control(data)

    # ---------- teardown ----------
    def close(self):
        self.closed = True
        self._usage_stop.set()
        self.host.close()
        try:
            self.disconnect(quiet=True)
        except Exception:
            pass
