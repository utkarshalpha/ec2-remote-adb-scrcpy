#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""The RK3576 display guard, without any UI.

Moved out of the Qt window unchanged so the desktop app and the web server run
the same code: the same root detection, the same setprop order, the same
byte-preserving rewrite of the Settings cache. A host class supplies the few
things the guard needs from its surroundings:

    ui(callback, *args)          run a status update where the UI lives
    worker(job)                  run a job off the UI thread
    after(ms, callback, *args)   schedule a retry
    logline(text)                append to the command log
    active_serial(), require_serial()
    detect_foreground_package(serial)       (from scrcpy_remote.ScrcpyRemote)
    _set_ai_pq_status(text, tone), _render_ai_evaluation(plan, evaluation, ...)
    _display_protection_enabled, _ai_guard_lock and the per-serial caches
"""

import os
import re
import subprocess
import tempfile
import time
import uuid
from xml.etree import ElementTree

import scrcpy_remote as legacy
from cdc_ai_guard import (
    AI_DISPLAY_TOGGLES,
    CapabilityLevel,
    ToggleState,
    evaluate_getprop_mapping,
    parse_shared_preferences_booleans,
    plan_guard_on_connection,
    sync_ai_display_preferences_off,
)


AI_SETTINGS_PACKAGE = "com.android.tv.settings"
AI_SETTINGS_COMPONENT = f"{AI_SETTINGS_PACKAGE}/.MainSettings"
AI_SETTINGS_PREFS_DIR = (
    f"/data/user_de/0/{AI_SETTINGS_PACKAGE}/shared_prefs"
)
AI_SETTINGS_PREFS_PATH = (
    f"{AI_SETTINGS_PREFS_DIR}/{AI_SETTINGS_PACKAGE}_preferences.xml"
)
AI_SETTINGS_PREFS_BACKUP_PATH = f"{AI_SETTINGS_PREFS_PATH}.bak"


def toggle_display(item, supported=None, preference_booleans=None):
    """The (text, tone) one guard toggle shows, in either app."""
    cached_on = (
        preference_booleans is not None
        and preference_booleans.get(item.preference_key) is True)
    if cached_on:
        return "ON · cached", "error"
    if supported is not None and item.property_key not in supported:
        return "N/A", "idle"
    if item.state is ToggleState.OFF:
        return "OFF", "online"
    if item.state is ToggleState.ON:
        return "ON", "error"
    if item.state is ToggleState.MISSING:
        return "MISSING", "error"
    return str(item.raw_value or "UNKNOWN"), "error"


class GuardOpsMixin:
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

    def _root_access_mode(self, serial):
        cached = self._root_mode_by_serial.get(serial)
        if cached:
            cached_identity = legacy.adb_command(
                *self._root_command_args(cached, "id"),
                serial=serial, timeout=15, telemetry=False)
            if cached_identity[0] == 0 and "uid=0(root)" in cached_identity[1]:
                return cached
            self._root_mode_by_serial.pop(serial, None)

        diagnostics = []
        identity = legacy.adb_command(
            "shell", "id", serial=serial, timeout=15, telemetry=False)
        if identity[0] == 0 and "uid=0(root)" in identity[1]:
            self._root_mode_by_serial[serial] = "adb"
            self._root_failure_reason_by_serial.pop(serial, None)
            return "adb"
        diagnostics.append(self._adb_result_output(identity) or "adbd is not root")
        su_identity = legacy.adb_command(
            "shell", "su", "0", "id",
            serial=serial, timeout=15, telemetry=False)
        if su_identity[0] == 0 and "uid=0(root)" in su_identity[1]:
            self._root_mode_by_serial[serial] = "su"
            self._root_failure_reason_by_serial.pop(serial, None)
            return "su"
        diagnostics.append(self._adb_result_output(su_identity) or "su root was denied")

        root_result = legacy.adb_command(
            "root", serial=serial, timeout=35, telemetry=False)
        root_output = self._adb_result_output(root_result)
        diagnostics.append(root_output or f"adb root exit code {root_result[0]}")
        if root_result[0] == 0 and "cannot run as root" not in root_output.casefold():
            time.sleep(2.0)
            legacy.run_command([legacy.ADB, "connect", serial], timeout=20)
            rooted_identity = legacy.adb_command(
                "shell", "id", serial=serial, timeout=20, telemetry=False)
            if rooted_identity[0] == 0 and "uid=0(root)" in rooted_identity[1]:
                self._root_mode_by_serial[serial] = "adb"
                self._root_failure_reason_by_serial.pop(serial, None)
                return "adb"
            diagnostics.append(
                self._adb_result_output(rooted_identity)
                or "device did not reconnect as root")

        combined = " · ".join(
            dict.fromkeys(" ".join(item.split()) for item in diagnostics if item))
        lowered = combined.casefold()
        if any(token in lowered for token in (
                "offline", "no devices", "device not found", "closed", "timeout")):
            reason = "Device offline or SSH/ADB tunnel unavailable"
        elif "cannot run as root" in lowered or "permission denied" in lowered:
            reason = "Device is not rooted or root permission was denied"
        else:
            reason = "Root identity could not be verified"
        if combined:
            reason += f" · {combined[:180]}"
        self._root_failure_reason_by_serial[serial] = reason
        return None

    @staticmethod
    def _root_setprop_args(mode, name, value):
        if mode == "su":
            return "shell", "su", "0", "setprop", name, value
        return "shell", "setprop", name, value

    @staticmethod
    def _root_command_args(mode, *args):
        if mode == "su":
            return "shell", "su", "0", *args
        if mode == "adb":
            return "shell", *args
        raise ValueError(f"Unsupported root mode: {mode!r}")

    @staticmethod
    def _adb_result_output(result):
        return str(result[1] if len(result) > 1 else "").strip()

    def _checked_adb(
            self, *args, serial, operation, timeout=20, telemetry=False):
        result = legacy.adb_command(
            *args, serial=serial, timeout=timeout, telemetry=telemetry)
        if result[0] != 0:
            detail = self._adb_result_output(result) or f"exit code {result[0]}"
            raise RuntimeError(f"{operation}: {detail}")
        return self._adb_result_output(result)

    def _checked_root_adb(
            self, serial, root_mode, *args, operation, timeout=20):
        return self._checked_adb(
            *self._root_command_args(root_mode, *args),
            serial=serial,
            operation=operation,
            timeout=timeout,
        )

    def _root_path_exists(self, serial, root_mode, path):
        result = legacy.adb_command(
            *self._root_command_args(root_mode, "test", "-e", path),
            serial=serial, timeout=15, telemetry=False)
        output = self._adb_result_output(result)
        if result[0] == 0:
            return True
        if result[0] == 1 and not output:
            return False
        raise RuntimeError(
            "Could not inspect rooted device path: "
            + (output or f"exit code {result[0]}"))

    def _current_android_user(self, serial):
        result = legacy.adb_command(
            "shell", "am", "get-current-user",
            serial=serial, timeout=15, telemetry=False)
        output = self._adb_result_output(result)
        match = re.search(r"\b(\d+)\b", output)
        if result[0] == 0 and match:
            return int(match.group(1))
        fallback = legacy.adb_command(
            "shell", "cmd", "activity", "get-current-user",
            serial=serial, timeout=15, telemetry=False)
        fallback_output = self._adb_result_output(fallback)
        match = re.search(r"\b(\d+)\b", fallback_output)
        if fallback[0] == 0 and match:
            return int(match.group(1))
        detail = fallback_output or output or "no response"
        raise RuntimeError(f"Could not determine Android user: {detail}")

    def _resolve_ai_preferences_path(self, serial, root_mode):
        cached = self._ai_preferences_path_by_serial.get(serial)
        if cached and self._root_path_exists(serial, root_mode, cached):
            return cached
        user_id = self._current_android_user(serial)
        filename = f"{AI_SETTINGS_PACKAGE}_preferences.xml"
        candidates = (
            f"/data/user_de/{user_id}/{AI_SETTINGS_PACKAGE}/shared_prefs/{filename}",
            f"/data/user/{user_id}/{AI_SETTINGS_PACKAGE}/shared_prefs/{filename}",
            f"/data/data/{AI_SETTINGS_PACKAGE}/shared_prefs/{filename}"
            if user_id == 0 else "",
        )
        for candidate in candidates:
            if candidate and self._root_path_exists(serial, root_mode, candidate):
                self._ai_preferences_path_by_serial[serial] = candidate
                return candidate
        raise RuntimeError(
            f"Settings preferences were not found for Android user {user_id}")

    def _adb_binary_command(self, serial, *args, timeout=20):
        command = [legacy.ADB, "-s", serial, *map(str, args)]
        try:
            process = subprocess.run(
                command,
                capture_output=True,
                timeout=timeout,
                creationflags=getattr(legacy, "_NO_WINDOW", 0),
            )
        except FileNotFoundError as exc:
            raise RuntimeError("ADB executable was not found") from exc
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("ADB binary read timed out") from exc
        except OSError as exc:
            raise RuntimeError(f"ADB binary read failed: {exc}") from exc
        return process.returncode, process.stdout, process.stderr

    def _read_root_file_bytes(self, serial, root_mode, path):
        root_prefix = ("su", "0") if root_mode == "su" else ()
        result = self._adb_binary_command(
            serial, "exec-out", *root_prefix, "cat", path, timeout=20)
        if result[0] != 0:
            detail = result[2].decode("utf-8", errors="replace").strip()
            raise RuntimeError(
                "Could not read Settings preferences: "
                + (detail or f"exit code {result[0]}"))
        return result[1]

    def _settings_process_ids(self, serial):
        result = legacy.adb_command(
            "shell", "pidof", AI_SETTINGS_PACKAGE,
            serial=serial, timeout=15, telemetry=False)
        output = self._adb_result_output(result)
        if result[0] == 1 and not output:
            return ()
        if result[0] != 0:
            raise RuntimeError(
                "Could not inspect the Settings process: "
                + (output or f"exit code {result[0]}"))
        process_ids = tuple(output.split())
        if not process_ids or any(not item.isdigit() for item in process_ids):
            raise RuntimeError("Settings returned an invalid process identifier")
        return process_ids

    def _settings_is_foreground(self, serial):
        package, diagnostics = self.detect_foreground_package(serial)
        if not package:
            detail = (diagnostics or "").strip().splitlines()
            suffix = f": {detail[-1]}" if detail else ""
            raise RuntimeError("Could not determine the foreground package" + suffix)
        return package == AI_SETTINGS_PACKAGE

    def _force_stop_settings(self, serial):
        self._checked_adb(
            "shell", "am", "force-stop", AI_SETTINGS_PACKAGE,
            serial=serial,
            operation="Could not stop Settings before cache synchronization",
        )
        for attempt in range(6):
            if not self._settings_process_ids(serial):
                return
            if attempt < 5:
                time.sleep(0.25)
        raise RuntimeError("Settings remained running after force-stop")

    def _restore_remote_context(
            self, serial, root_mode, target_path, reference_path):
        restore_result = legacy.adb_command(
            *self._root_command_args(root_mode, "restorecon", target_path),
            serial=serial, timeout=20, telemetry=False)
        if restore_result[0] == 0:
            return "restorecon"
        chcon_result = legacy.adb_command(
            *self._root_command_args(
                root_mode, "chcon", f"--reference={reference_path}", target_path),
            serial=serial, timeout=20, telemetry=False)
        if chcon_result[0] == 0:
            return "chcon"
        details = (
            self._adb_result_output(chcon_result)
            or self._adb_result_output(restore_result)
            or "restorecon and chcon failed"
        )
        raise RuntimeError(f"Could not restore Settings file context: {details}")

    def _write_root_preferences_atomically(
            self, serial, root_mode, xml_data, preferences_path=None):
        preferences_path = preferences_path or AI_SETTINGS_PREFS_PATH
        preferences_dir = preferences_path.rsplit("/", 1)[0]
        payload = xml_data.encode("utf-8") if isinstance(xml_data, str) else xml_data
        token = uuid.uuid4().hex
        remote_stage = f"/data/local/tmp/cdc-ai-prefs-{token}.xml"
        remote_temp = (
            f"{preferences_dir}/.cdc-ai-prefs-{token}.tmp"
        )
        local_path = None
        replaced = False
        try:
            with tempfile.NamedTemporaryFile(
                    mode="wb", prefix="cdc-ai-prefs-", suffix=".xml",
                    delete=False) as handle:
                local_path = handle.name
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())

            self._checked_adb(
                "push", local_path, remote_stage,
                serial=serial,
                operation="Could not stage Settings preferences",
                timeout=30,
            )
            self._checked_root_adb(
                serial, root_mode, "cp", remote_stage, remote_temp,
                operation="Could not copy staged Settings preferences",
            )
            self._checked_root_adb(
                serial, root_mode, "chown", "system:system", remote_temp,
                operation="Could not restore Settings preference ownership",
            )
            self._checked_root_adb(
                serial, root_mode, "chmod", "0660", remote_temp,
                operation="Could not restore Settings preference permissions",
            )
            self._restore_remote_context(
                serial, root_mode, remote_temp, preferences_path)
            self._checked_root_adb(
                serial, root_mode, "mv", "-f", remote_temp,
                preferences_path,
                operation="Could not atomically replace Settings preferences",
            )
            replaced = True

            # The atomic move preserves the context applied to the temporary
            # inode. Ask Android to normalize it once more when restorecon is
            # available; failure is safe because the pre-move context was
            # already verified through restorecon/chcon.
            legacy.adb_command(
                *self._root_command_args(
                    root_mode, "restorecon", preferences_path),
                serial=serial, timeout=20, telemetry=False)
            self._checked_root_adb(
                serial, root_mode, "sync",
                operation="Could not flush Settings preferences",
                timeout=30,
            )
        finally:
            if local_path:
                try:
                    os.unlink(local_path)
                except FileNotFoundError:
                    pass
            legacy.adb_command(
                "shell", "rm", "-f", remote_stage,
                serial=serial, timeout=15, telemetry=False)
            if not replaced:
                legacy.adb_command(
                    *self._root_command_args(
                        root_mode, "rm", "-f", remote_temp),
                    serial=serial, timeout=15, telemetry=False)

    @staticmethod
    def _ui_text_center(xml_data, expected_text):
        try:
            root = ElementTree.fromstring(xml_data)
        except (ElementTree.ParseError, TypeError) as exc:
            raise RuntimeError("Could not parse the Settings UI hierarchy") from exc
        expected = " ".join(expected_text.split()).casefold()
        for node in root.iter():
            labels = (node.get("text", ""), node.get("content-desc", ""))
            if not any(" ".join(label.split()).casefold() == expected for label in labels):
                continue
            bounds = re.fullmatch(
                r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]",
                node.get("bounds", ""),
            )
            if not bounds:
                continue
            left, top, right, bottom = map(int, bounds.groups())
            if right > left and bottom > top:
                return (left + right) // 2, (top + bottom) // 2
        raise RuntimeError(f"Settings item not found: {expected_text}")

    def _tap_settings_text(self, serial, expected_text):
        remote_dump = f"/data/local/tmp/cdc-ai-nav-{uuid.uuid4().hex}.xml"
        try:
            self._checked_adb(
                "shell", "uiautomator", "dump", remote_dump,
                serial=serial,
                operation=f"Could not inspect Settings for {expected_text}",
                timeout=30,
            )
            result = self._adb_binary_command(
                serial, "exec-out", "cat", remote_dump, timeout=20)
            if result[0] != 0:
                detail = result[2].decode("utf-8", errors="replace").strip()
                raise RuntimeError(
                    f"Could not read Settings UI for {expected_text}: "
                    + (detail or f"exit code {result[0]}"))
            x, y = self._ui_text_center(result[1], expected_text)
            self._checked_adb(
                "shell", "input", "tap", str(x), str(y),
                serial=serial,
                operation=f"Could not open Settings item {expected_text}",
            )
        finally:
            legacy.adb_command(
                "shell", "rm", "-f", remote_dump,
                serial=serial, timeout=15, telemetry=False)

    def _navigate_settings_display(self, serial):
        output = self._checked_adb(
            "shell", "am", "start", "-n", AI_SETTINGS_COMPONENT,
            serial=serial,
            operation="Could not reopen Settings",
            timeout=30,
        )
        if "error" in output.casefold():
            raise RuntimeError(f"Could not reopen Settings: {output}")
        time.sleep(2.0)
        self._tap_settings_text(serial, "Device Preferences")
        time.sleep(2.0)
        self._tap_settings_text(serial, "Display")
        time.sleep(2.0)

    def _synchronize_ai_preferences_off(
            self, serial, root_mode, *, refresh_for_runtime_change=False):
        preferences_path = self._resolve_ai_preferences_path(serial, root_mode)
        backup_path = f"{preferences_path}.bak"
        if self._root_path_exists(
                serial, root_mode, backup_path):
            raise RuntimeError(
                "Settings preference backup exists; cache synchronization aborted")

        source_xml = self._read_root_file_bytes(
            serial, root_mode, preferences_path)
        try:
            initial_sync_result = sync_ai_display_preferences_off(source_xml)
        except ValueError as exc:
            raise RuntimeError(f"Unsafe Settings preference XML: {exc}") from exc
        if not initial_sync_result.changed and not refresh_for_runtime_change:
            return ()

        process_ids = self._settings_process_ids(serial)
        was_foreground = (
            self._settings_is_foreground(serial) if process_ids else False)

        stopped = False
        operation_error = None
        try:
            if process_ids:
                self._force_stop_settings(serial)
                stopped = True
            if self._root_path_exists(
                    serial, root_mode, backup_path):
                raise RuntimeError(
                    "Settings preference backup appeared; cache synchronization aborted")

            # Re-read only after the Settings process is confirmed stopped.
            # This prevents an unrelated SharedPreferences update made between
            # the initial drift check and force-stop from being overwritten by
            # an older snapshot.
            source_xml = self._read_root_file_bytes(
                serial, root_mode, preferences_path)
            try:
                sync_result = sync_ai_display_preferences_off(source_xml)
            except ValueError as exc:
                raise RuntimeError(
                    f"Unsafe Settings preference XML after stop: {exc}"
                ) from exc
            if sync_result.changed:
                self._write_root_preferences_atomically(
                    serial, root_mode, sync_result.xml_data, preferences_path)

            verified_xml = self._read_root_file_bytes(
                serial, root_mode, preferences_path)
            try:
                verified_result = sync_ai_display_preferences_off(verified_xml)
            except ValueError as exc:
                raise RuntimeError(
                    f"Could not validate synchronized Settings preferences: {exc}"
                ) from exc
            if verified_result.changed:
                raise RuntimeError(
                    "Settings preference verification still reports enabled controls")
            if verified_xml != sync_result.xml_data:
                raise RuntimeError(
                    "Settings preference verification did not match the exact "
                    "validated payload")
        except Exception as exc:
            operation_error = exc

        navigation_error = None
        if stopped and was_foreground:
            try:
                self._navigate_settings_display(serial)
            except Exception as exc:
                navigation_error = exc

        if operation_error is not None:
            if navigation_error is not None:
                self.logline(
                    f"[AI-PQ] Settings reopen also failed: {navigation_error}")
            raise operation_error
        if navigation_error is not None:
            raise navigation_error

        if sync_result.changed_keys:
            self.logline(
                "[AI-PQ] Settings preference cache synchronized off: "
                + ", ".join(sync_result.changed_keys))
        return sync_result.changed_keys

    def _ai_pq_watchdog(self):
        serial = self.active_serial()
        is_tablet = getattr(self, "_is_tablet", None)
        if (self._display_protection_enabled and serial
                and not (is_tablet and is_tablet(serial))):
            self.enforce_ai_pq_off(silent=True)

    @staticmethod
    def _supported_property_keys(plan):
        return {item.property_key for item in plan.supported_properties}

    @staticmethod
    def _protected_plan_status(plan):
        supported_count = len(plan.supported_toggle_specs)
        if plan.capability is CapabilityLevel.FULL:
            return "Protected · 7/7 controls off", "online"
        if plan.capability is CapabilityLevel.PARTIAL:
            return (
                f"Protected · {supported_count}/7 supported controls off",
                "pending",
            )
        return "Not available on this firmware", "idle"

    @staticmethod
    def _short_error(error, limit=180):
        detail = " ".join(str(error).split()) or "unknown error"
        return detail if len(detail) <= limit else detail[:limit - 1] + "…"

    def _record_guard_failure(self, serial, reason):
        reason = self._short_error(reason)
        self._guard_status_by_serial[serial] = "failed"
        self._guard_failure_reason_by_serial[serial] = reason
        self.logline(f"[AI-PQ] Protection failed on {serial}: {reason}")
        self.ui(self._set_ai_pq_status, f"Protection failed · {reason}", "error")

    def _read_ai_preference_booleans(self, serial, root_mode):
        preferences_path = self._resolve_ai_preferences_path(serial, root_mode)
        xml_data = self._read_root_file_bytes(serial, root_mode, preferences_path)
        try:
            values = parse_shared_preferences_booleans(xml_data)
        except ValueError as exc:
            raise RuntimeError(f"Unsupported Settings preference schema: {exc}") from exc
        missing = [
            spec.preference_key
            for spec in AI_DISPLAY_TOGGLES
            if spec.preference_key not in values
        ]
        if missing:
            raise RuntimeError(
                "Settings preference schema is missing: " + ", ".join(missing))
        return preferences_path, values

    def _stop_vendor_pq_service(self, serial, root_mode):
        service = legacy.adb_command(
            "shell", "getprop", "init.svc.rkswpq_demo",
            serial=serial, timeout=15, telemetry=False)
        state = self._adb_result_output(service).casefold()
        if service[0] != 0 or not state or state == "stopped":
            return
        self._checked_root_adb(
            serial, root_mode, "stop", "rkswpq_demo",
            operation="Could not stop vendor picture-processing service")
        time.sleep(0.35)
        check = legacy.adb_command(
            "shell", "getprop", "init.svc.rkswpq_demo",
            serial=serial, timeout=15, telemetry=False)
        if self._adb_result_output(check).casefold() == "running":
            raise RuntimeError("Vendor picture-processing service remained running")

    def _pulse_vendor_pipeline(self, serial, root_mode, raw_values):
        update_key = "vendor.tvinput.rkpq.update_vdpp_cfg"
        if not str(raw_values.get(update_key, "")).strip():
            return
        for value in ("0", "1"):
            result = legacy.adb_command(
                *self._root_setprop_args(root_mode, update_key, value),
                serial=serial, timeout=20, telemetry=False)
            if result[0] != 0:
                detail = self._adb_result_output(result) or f"exit code {result[0]}"
                raise RuntimeError(f"Display pipeline update pulse failed: {detail}")
            if value == "0":
                time.sleep(0.25)

    def _apply_runtime_off_baseline(
            self, serial, root_mode, properties_to_apply, initial_values):
        failures = {}
        for name, expected in properties_to_apply.items():
            result = legacy.adb_command(
                *self._root_setprop_args(root_mode, name, expected),
                serial=serial, timeout=20, telemetry=False)
            if result[0] != 0:
                failures[name] = (
                    self._adb_result_output(result) or f"exit code {result[0]}")
            time.sleep(0.15)
        if failures:
            name, detail = next(iter(failures.items()))
            raise RuntimeError(f"Property write denied for {name}: {detail}")

        self._pulse_vendor_pipeline(serial, root_mode, initial_values)
        time.sleep(0.8)
        verify_result, verified_values = self._read_ai_pq_state(serial)
        if verify_result[0] != 0:
            detail = self._adb_result_output(verify_result) or "ADB/tunnel read failed"
            raise RuntimeError(f"Runtime verification failed: {detail}")

        remaining = {
            name: expected
            for name, expected in properties_to_apply.items()
            if str(verified_values.get(name, "")).strip() != expected
        }
        if remaining:
            for name, expected in remaining.items():
                result = legacy.adb_command(
                    *self._root_setprop_args(root_mode, name, expected),
                    serial=serial, timeout=20, telemetry=False)
                if result[0] != 0:
                    detail = self._adb_result_output(result) or f"exit code {result[0]}"
                    raise RuntimeError(f"Property retry denied for {name}: {detail}")
                time.sleep(0.15)
            self._pulse_vendor_pipeline(serial, root_mode, verified_values)
            time.sleep(0.8)
            verify_result, verified_values = self._read_ai_pq_state(serial)
            if verify_result[0] != 0:
                raise RuntimeError("ADB/tunnel failed during property retry verification")
            remaining = {
                name: expected
                for name, expected in remaining.items()
                if str(verified_values.get(name, "")).strip() != expected
            }
            if remaining:
                raise RuntimeError(
                    "Firmware ignored property correction: " + ", ".join(remaining))

        time.sleep(2.0)
        stable_result, stable_values = self._read_ai_pq_state(serial)
        if stable_result[0] != 0:
            raise RuntimeError("ADB/tunnel failed during stability verification")
        reverted = [
            name
            for name, expected in properties_to_apply.items()
            if str(stable_values.get(name, "")).strip() != expected
        ]
        if reverted:
            raise RuntimeError(
                "Firmware reverted property after verification: " + ", ".join(reverted))
        return plan_guard_on_connection(serial, stable_values), stable_values

    def verify_ai_pq_state(self):
        serial = self.require_serial()
        if not serial:
            return
        if not self._ai_guard_lock.acquire(blocking=False):
            self._set_ai_pq_status("Protection update already in progress", "pending")
            return
        self._set_ai_pq_status("Verifying runtime and rooted Settings cache…", "pending")

        def job():
            try:
                result, values = self._read_ai_pq_state(serial)
                if result[0] != 0:
                    detail = self._adb_result_output(result) or "ADB/tunnel read failed"
                    self._record_guard_failure(serial, detail)
                    return
                plan = plan_guard_on_connection(serial, values)
                if not plan.compatible:
                    self._guard_status_by_serial[serial] = "not_applicable"
                    self.ui(
                        self._set_ai_pq_status,
                        "Not applicable · supported display controls were not found",
                        "idle")
                    return
                root_mode = self._root_access_mode(serial)
                if not root_mode:
                    self._record_guard_failure(
                        serial,
                        self._root_failure_reason_by_serial.get(
                            serial, "Root access unavailable"))
                    return
                try:
                    _path, preference_values = self._read_ai_preference_booleans(
                        serial, root_mode)
                except Exception as exc:
                    self._record_guard_failure(serial, exc)
                    return
                evaluation = evaluate_getprop_mapping(values)
                self.ui(
                    self._render_ai_evaluation,
                    evaluation,
                    self._supported_property_keys(plan),
                    preference_values,
                )
                cached_on = [name for name, enabled in preference_values.items() if enabled]
                if plan.correction_map or cached_on:
                    parts = []
                    if plan.correction_map:
                        parts.append(f"{len(plan.correction_map)} runtime")
                    if cached_on:
                        parts.append(f"{len(cached_on)} Settings cache")
                    reason = "Mismatch detected · " + " + ".join(parts)
                    self._guard_status_by_serial[serial] = "failed"
                    self._guard_failure_reason_by_serial[serial] = reason
                    self.ui(self._set_ai_pq_status, reason, "error")
                    return
                self._guard_status_by_serial[serial] = "protected"
                self._guard_failure_reason_by_serial.pop(serial, None)
                self.ui(
                    self._set_ai_pq_status,
                    "Verified · runtime and Settings cache are off",
                    "online")
            finally:
                self._ai_guard_lock.release()

        self.worker(job)

    def enforce_ai_pq_off(
            self, silent=False, on_complete=None, apply_all=False, force=False):
        # ``force`` is the operator pressing the button themselves. The
        # display-protection toggle governs whether this runs automatically on
        # connect; it must not veto an explicit request.
        if apply_all and not force and not self._display_protection_enabled:
            if on_complete:
                self.ui(on_complete, True)
            return
        serial = self.active_serial()
        if not serial:
            if not silent:
                self.require_serial()
            if on_complete:
                self.ui(on_complete, False)
            return
        if not self._ai_guard_lock.acquire(blocking=False):
            if (on_complete or apply_all) and not self._closing:
                self.after(
                    250, self.enforce_ai_pq_off,
                    silent, on_complete, apply_all, force)
            return
        if not silent:
            self._set_ai_pq_status("Enforcing rooted display baseline…", "pending")

        def job():
            success = False
            try:
                if apply_all and not self._display_protection_enabled:
                    success = True
                    return
                result, values = self._read_ai_pq_state(serial)
                if result[0] != 0:
                    detail = self._adb_result_output(result) or "ADB/tunnel read failed"
                    self._record_guard_failure(serial, detail)
                    return
                plan = plan_guard_on_connection(serial, values)
                evaluation = evaluate_getprop_mapping(values)
                self.ui(
                    self._render_ai_evaluation,
                    evaluation,
                    self._supported_property_keys(plan),
                )
                if not plan.compatible:
                    self._guard_status_by_serial[serial] = "not_applicable"
                    self._guard_failure_reason_by_serial.pop(serial, None)
                    self.ui(
                        self._set_ai_pq_status,
                        "Not applicable · supported display controls were not found",
                        "idle")
                    success = True
                    return

                if apply_all and not self._display_protection_enabled:
                    success = True
                    return

                root_mode = self._root_access_mode(serial)
                if not root_mode:
                    self._record_guard_failure(
                        serial,
                        self._root_failure_reason_by_serial.get(
                            serial, "Root access unavailable"))
                    return

                try:
                    self._stop_vendor_pq_service(serial, root_mode)
                    properties_to_apply = (
                        plan.application_map if apply_all else plan.correction_map)
                    verified_plan = plan
                    verified_values = values
                    if properties_to_apply:
                        self.ui(
                            self._set_ai_pq_status,
                            f"Applying {len(properties_to_apply)} rooted setting(s)…",
                            "pending")
                        verified_plan, verified_values = self._apply_runtime_off_baseline(
                            serial, root_mode, properties_to_apply, values)

                    self._synchronize_ai_preferences_off(
                        serial,
                        root_mode,
                        refresh_for_runtime_change=(
                            apply_all or bool(plan.correction_map)),
                    )
                    _path, preference_values = self._read_ai_preference_booleans(
                        serial, root_mode)
                    final_result, final_values = self._read_ai_pq_state(serial)
                    if final_result[0] != 0:
                        raise RuntimeError(
                            "ADB/tunnel failed during final rooted verification")
                    verified_plan = plan_guard_on_connection(serial, final_values)
                    cached_on = [
                        name for name, enabled in preference_values.items() if enabled]
                    if verified_plan.correction_map:
                        raise RuntimeError(
                            "Runtime values are not off: "
                            + ", ".join(verified_plan.correction_map))
                    if cached_on:
                        raise RuntimeError(
                            "Settings cache remained on: " + ", ".join(cached_on))
                except Exception as exc:
                    self._record_guard_failure(serial, exc)
                    return

                final_evaluation = evaluate_getprop_mapping(final_values)
                self.ui(
                    self._render_ai_evaluation,
                    final_evaluation,
                    self._supported_property_keys(verified_plan),
                    preference_values,
                )
                self._guard_status_by_serial[serial] = "protected"
                self._guard_failure_reason_by_serial.pop(serial, None)
                status, tone = self._protected_plan_status(verified_plan)
                self.ui(self._set_ai_pq_status, status, tone)
                self.logline(
                    f"[AI-PQ] {serial}: runtime, rooted Settings cache and "
                    "stability read-back verified off.")
                success = True
            finally:
                self._ai_guard_lock.release()
                if on_complete:
                    self.ui(on_complete, success)

        self.worker(job)
