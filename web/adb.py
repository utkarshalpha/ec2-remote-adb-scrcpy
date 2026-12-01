"""ADB for the web server, asynchronous so one slow device never stalls others.

On a laptop the bundled ``scrcpy-runtime/adb.exe`` is used, exactly like the
desktop app. On the CDM gateway (Linux) it is whatever ``adb`` is on PATH, or
``CDC_ADB`` when set.
"""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
import shutil
import sys


ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / "scrcpy-runtime"


def find_adb() -> str:
    configured = os.environ.get("CDC_ADB")
    if configured:
        return configured
    bundled = RUNTIME / ("adb.exe" if os.name == "nt" else "adb")
    if bundled.is_file():
        return str(bundled)
    on_path = shutil.which("adb")
    if on_path:
        return on_path
    raise FileNotFoundError("adb was not found; set CDC_ADB or install platform-tools")


def find_server_jar() -> str:
    configured = os.environ.get("CDC_SCRCPY_SERVER")
    candidates = [configured] if configured else []
    candidates += [str(RUNTIME / "scrcpy-server"), "/usr/local/share/scrcpy/scrcpy-server",
                   "/usr/share/scrcpy/scrcpy-server"]
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return candidate
    raise FileNotFoundError("scrcpy-server 4.1 was not found; set CDC_SCRCPY_SERVER")


_NO_WINDOW = 0x08000000 if os.name == "nt" else 0


class AdbResult:
    __slots__ = ("returncode", "output")

    def __init__(self, returncode: int, output: str):
        self.returncode = returncode
        self.output = output

    @property
    def ok(self) -> bool:
        return self.returncode == 0

    def __iter__(self):            # rc, out = await adb.run(...)
        yield self.returncode
        yield self.output


class Adb:
    def __init__(self, binary: str | None = None, observer=None):
        self.binary = binary or find_adb()
        # observer(command_text, result) feeds the command log, like the app's
        # telemetry; quiet calls (usage polling) pass telemetry=False.
        self.observer = observer

    def _argv(self, serial, args):
        argv = [self.binary]
        if serial:
            argv += ["-s", serial]
        return argv + [str(arg) for arg in args]

    async def run(self, *args, serial: str | None = None, timeout: float = 60,
                  telemetry: bool = True, stdin: bytes | None = None) -> AdbResult:
        argv = self._argv(serial, args)
        try:
            proc = await asyncio.create_subprocess_exec(
                *argv,
                stdin=asyncio.subprocess.PIPE if stdin is not None else asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                creationflags=_NO_WINDOW)
        except FileNotFoundError:
            result = AdbResult(127, f"Not found: {self.binary}")
        else:
            try:
                out, _ = await asyncio.wait_for(proc.communicate(stdin), timeout=timeout)
                result = AdbResult(proc.returncode, out.decode("utf-8", "replace").strip())
            except asyncio.TimeoutError:
                proc.kill()
                await proc.wait()
                result = AdbResult(124, "Command timed out")
        if telemetry and self.observer:
            self.observer(argv, result)
        return result

    async def shell(self, serial: str, command: str, timeout: float = 60,
                    telemetry: bool = True) -> AdbResult:
        return await self.run("shell", command, serial=serial, timeout=timeout,
                              telemetry=telemetry)

    async def connect(self, target: str) -> AdbResult:
        return await self.run("connect", target, timeout=20)

    async def disconnect(self, target: str) -> AdbResult:
        return await self.run("disconnect", target, timeout=15)

    async def devices(self) -> list[tuple[str, str]]:
        result = await self.run("devices", timeout=15, telemetry=False)
        rows = []
        for line in result.output.splitlines()[1:]:
            parts = line.split()
            if len(parts) >= 2:
                rows.append((parts[0], parts[1]))
        return rows

    async def push(self, serial: str, local: str, remote: str) -> AdbResult:
        result = await self.run("push", local, remote, serial=serial, timeout=120)
        if not result.ok:
            raise RuntimeError(f"adb push failed: {result.output}")
        return result

    async def forward(self, serial: str, abstract_name: str, port: int | None = None) -> int:
        """Forward a local port to the device socket and return the port.

        With no ``port`` the ADB server picks a free one.  Through the gateway
        route the server is on cdm.convrse.ai, so the forward opens there and
        only the scrcpy port that ssh also forwards reaches this machine.
        """
        local = f"tcp:{port}" if port else "tcp:0"
        result = await self.run("forward", local, f"localabstract:{abstract_name}",
                                serial=serial, timeout=20)
        if port:
            if not result.ok:
                raise RuntimeError(f"adb forward failed: {result.output}")
            return port
        text = result.output.strip().splitlines()[-1] if result.output.strip() else ""
        if not result.ok or not text.isdigit():
            raise RuntimeError(f"adb forward failed: {result.output}")
        return int(text)

    async def remove_forward(self, serial: str, port: int) -> AdbResult:
        return await self.run("forward", "--remove", f"tcp:{port}", serial=serial,
                              timeout=15, telemetry=False)

    async def spawn_shell(self, serial: str, argv: list[str]) -> asyncio.subprocess.Process:
        """A long-running ``adb shell`` (the scrcpy server) with merged output."""
        return await asyncio.create_subprocess_exec(
            *self._argv(serial, ["shell", *argv]),
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT, creationflags=_NO_WINDOW)


def platform_name() -> str:
    return "windows" if os.name == "nt" else sys.platform
