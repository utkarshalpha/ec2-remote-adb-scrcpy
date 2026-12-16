# Convrse Device Control — desktop app

The native app for Windows and Apple Silicon macOS (PySide6/Qt). Version 2.8.0
is the one installed on the operators' computers. Its device operations
(`scrcpy_remote.py`, `cdc_guard_ops.py`, `cdc_stream.py`, `cdc_usage.py`,
`cdc_connection.py`, `cdc_ai_guard.py`) are also what the
[web console](../web/README.md) runs.

## Interface

- Mirror-first native Qt workspace that opens maximized and remains usable down
  to 820×500.
- Aspect-fit mirroring with no cropping; Full screen, F11, and mirror
  double-click enter focus mode, while Escape exits it.
- Fixed, consistent control sizing: 40 px connection actions, 36 px sidebar
  actions, and 38 px app-bar controls.
- One control panel on the right of the mirror: Device, Remote control, App
  recovery, Tools and Display processing on a single scrolling page. A Tablet
  card joins it when a tablet is connected (see Tablets).
- The remote pad uses line icons rather than text symbols: Back, Home,
  Recent apps, Menu, OK, Power, Mute, Screenshot and Settings, with volume as a
  vertical rocker beside them and the media keys underneath.
- The menu bar stays out of the workspace until Alt is pressed. The command log
  is a thin collapsed strip until Ctrl+J is pressed.
- **View › Show usage** (Ctrl+U) adds a Usage card to the left pane: live CPU,
  GPU, memory, storage and network of the connected device, with two-minute
  graphs in the style of Task Manager. Memory and storage show occupied and
  available side by side. It polls once every 2 s with a single `adb shell`,
  only while the card is on screen, and starts over when the leased port
  begins answering for a different serial.

## Connection

1. Choose the `.pem` key on the installer's **SSH key** page (skipped when this
   computer already has one). To change it later, press Alt, then
   **File › Add or change SSH key**.
2. Enter a shared port such as `17000` or `17003`.
3. Click **Connect**.
4. CDC automatically establishes and verifies the rooted Display Guard.
5. Click **Start mirror** after protection and stream detection complete.

CDC first forwards the gateway's own ADB server (port 5038) plus one scrcpy
port, points ADB at it with `ADB_SERVER_SOCKET`, and connects to
`127.0.0.1:PORT` as the gateway sees it. That is the only route the tablets
accept: they trust the gateway's ADB key, not each PC's. scrcpy runs with
`--force-adb-forward --port N` over the second forward. Because the gateway's
ADB server is shared by every operator, the device list shows only this
session's device. If the gateway route does not answer, CDC falls back to the
2.6 route: a private local socket forwarded to the leased port, with ADB on
this PC. Windows OpenSSH Client is required.

## Tablets

When the connected device reports `ro.build.characteristics=tablet` (or has a
Samsung `SM-T/X/P` or Lenovo `TB` model name), the Remote tab shows a
**Tablet** card and hides what only the media players use: the media keys and
the Display processing card. Display protection is skipped on tablets.

- Battery level, charger and screen state, including **cover closed** on
  Samsung, which refuses a remote wake while its book cover is shut.
- Auto-rotate on/off, Rotate (a quarter turn, then held), Wake, Lock.
- **Ring** plays a ringtone at full volume until stopped, then restores the
  volume. While mirroring a tablet on Android 13+, audio is captured with
  `--audio-source playback --audio-dup`, so the tablet's own speaker keeps
  playing and the ring is heard on site, not only on the PC. **Find-me** opens the notification panel with a CDM message and the
  serial. Both are also under **Device** in the menu bar (Ctrl+R, Ctrl+M), with
  **Battery and screen** (Ctrl+P).
- **Device › Recent devices** lists the last 20 connections with serial, model,
  date, time and the port that was leased then. Clicking one copies its serial;
  the port is shown for context only, because it was a lease.
- The Usage card falls to zero and holds when the device disconnects or stops
  answering, instead of freezing on its last readings.

## Production features

- Five reviewed H.264 profiles: Low 640×360/20 FPS/0.75 Mbps, Balanced
  960×540/25 FPS/1.5 Mbps, Normal 1280×720/30 FPS/5 Mbps, Native
  30 FPS/8 Mbps, and Max native/up to 60 FPS/12 Mbps.
- A hidden-until-selected Custom profile with resolution, FPS, and 0.75–12
  Mbps controls. Editing fields never restarts the mirror; Apply performs one
  restart.
- Android playback audio is routed to the PC with Opus at 128 kbps and a 200 ms
  buffer. CDC never selects a microphone source.
- Per-device stream capability detection and verified hardware H.264 selection,
  with a one-time automatic-encoder fallback when a hardware encoder fails.
- Media-box remote controls with unsupported phone-only buttons removed.
- Direct APK install/update, Convrse Store, CleanUp, and Claude launch.
- Automatic foreground-package detection.
- Force stop, restart, cache-only clearing, confirmed data clearing, and cached
  background-process cleanup.
- Rockchip RK3576 AI-PQ guard covering DC, feature extraction, AI scene
  detection, local contrast, sharpening, IPTV/SR and MEMC properties.
- Display Guard gates mirroring until root identity, runtime properties, rooted
  Settings preferences, and a stability read-back are verified. Manual drift is
  corrected automatically; failures identify offline, non-rooted, unsupported,
  denied, ignored, or reverted states instead of showing a false green result.
- Automatic 30-minute diagnostic sessions after ADB connects.
- Continuous logcat, foreground transitions, PID/memory/network metrics, raw
  input events, crash markers, final screenshot, and a local diagnostic ZIP.

Session ZIPs are saved under `Documents\CDC Sessions`.

## Layout of this folder

| Path | What it is |
| --- | --- |
| `cdc_v2.py` | The app and its window (Windows entry point) |
| `cdc_macos.py` | Apple Silicon entry point |
| `cdc_qt.py` | Base window, adapters and styles the 2.8 window builds on |
| `cdc_usage.py`, `cdc_usage_panel.py` | Live device usage and its card |
| `cdc_tablet.py`, `cdc_icons.py` | Tablet card and line icons |
| `scrcpy_remote.py` | Device operations (ADB, scrcpy, apps, tools) |
| `cdc_guard_ops.py`, `cdc_ai_guard.py` | Display Guard (Rockchip AI-PQ) |
| `cdc_connection.py`, `cdc_stream.py` | SSH key handling and stream profiles |
| `tests/` | Unit tests (`python -m unittest discover -s tests`) |
| `docs/` | Release, Mac build and session test references |
| `convrse-device-control.spec`, `version_info.txt`, `installer/`, `build-release.ps1` | Windows build |
| `convrse-device-control-macos.spec`, `entitlements-macos.plist`, `build-macos-arm64.sh`, `Build-Mac-Apple-Silicon.command` | Mac build |
| `assets/` | App icons |

Not committed: the scrcpy runtimes (`scrcpy-runtime/`,
`scrcpy-runtime-macos-arm64/`), build output (`dist/`, `build*/`, `versions/`),
private keys, signing identities, device logs, diagnostic ZIPs, caches and
virtual environments.

## Safety

- Clear Data always shows the detected package and requires confirmation.
- Android System UI, Settings, and the active launcher are protected.
- Cache-only clearing uses `run-as`; unsupported release apps fall back to the
  Android App Info screen instead of deleting data.
- AI properties are read first, enforced with paced rooted writes, synchronized
  with the vendor Settings cache, and independently verified again.

## Build

Before packaging, create a `scrcpy-runtime` directory in this folder and
place one complete Windows scrcpy distribution in it (`scrcpy.exe`,
`scrcpy-server`, `adb.exe` and every DLL shipped with that release). Keep all
of it from the same release; mixing versions can make startup or audio/video
negotiation fail.

The release build, installer and versioning are described in
[docs/RELEASE.md](docs/RELEASE.md).

In a frozen one-file build, CDC resolves tools in this order:

1. The bundled `sys._MEIPASS\scrcpy-runtime` directory.
2. The root of `sys._MEIPASS` for compatibility with older packages.
3. An external `scrcpy-runtime` directory beside the installed executable.
4. A tool placed directly beside the executable.
5. The system `PATH`.

For an unpackaged development run, an external `scrcpy-runtime` directory is
preferred, but placing the tools beside the script or on `PATH` remains
supported.

For development, run `pip install -r requirements.txt`, then
`python cdc_v2.py` from this folder.

## Apple Silicon macOS edition

The macOS package is built separately from the Windows one and targets
M-series Macs only. It bundles the verified official scrcpy 4.1 Apple Silicon runtime, ADB,
audio support, CDC profiles, SSH handling, diagnostics, and Display Guard.
End users open the DMG, drag **Convrse Device Control** to Applications, and
double-click it; Python, Homebrew, and Terminal are not required.

Build it once on an M-series Mac by double-clicking
`Build-Mac-Apple-Silicon.command` or running:

```sh
bash build-macos-arm64.sh
```

The resulting installer is written to `versions/macos/v2.8.0` in this folder. The control app and
scrcpy mirror use separate native Mac windows because the Windows HWND
embedding mechanism has no safe Cocoa equivalent. See
`docs/MACOS-APPLE-SILICON.md` for signing, notarization, and distribution details.
