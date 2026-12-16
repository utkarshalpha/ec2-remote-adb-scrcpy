#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Stream presets and device capabilities, shared by the desktop and the web.

The same five reviewed presets, the same Custom limits and the same parsing of
``wm size``, ``dumpsys display`` and the encoder list, so a "Balanced" mirror is
the same stream whichever app started it.
"""

from collections import OrderedDict
from dataclasses import dataclass
import hashlib
import re


@dataclass(frozen=True)
class StreamPreset:
    """One reviewed video target. A max size of zero means device-native."""

    resolution: str
    max_size: int
    bitrate_bps: int
    max_fps: int | None


@dataclass(frozen=True)
class DeviceStreamCapabilities:
    """Per-device facts used to resolve Native, Max and encoder selection."""

    width: int | None = None
    height: int | None = None
    refresh_hz: float | None = None
    sdk: int | None = None
    h264_encoder: str | None = None
    probe_error: str | None = None


@dataclass(frozen=True)
class ResolvedStreamConfig:
    name: str
    resolution: str
    max_size: int
    bitrate_bps: int
    max_fps: int
    h264_encoder: str | None = None


STREAM_PRESETS = OrderedDict([
    ("Low", StreamPreset("640 \u00d7 360", 640, 750_000, 20)),
    ("Balanced", StreamPreset("960 \u00d7 540", 960, 1_500_000, 25)),
    ("Normal", StreamPreset("1280 \u00d7 720", 1280, 5_000_000, 30)),
    ("Native", StreamPreset("Device native", 0, 8_000_000, 30)),
    ("Max", StreamPreset("Device native", 0, 12_000_000, None)),
])
CUSTOM_PRESET = "Custom"
PROFILE_NAMES = (*STREAM_PRESETS.keys(), CUSTOM_PRESET)
DEFAULT_PRESET = "Balanced"

CUSTOM_RESOLUTIONS = OrderedDict([
    ("640 \u00d7 360", 640),
    ("960 \u00d7 540", 960),
    ("1280 \u00d7 720", 1280),
    ("1920 \u00d7 1080", 1920),
    ("Device native", 0),
])
CUSTOM_FPS_OPTIONS = (20, 25, 30, 60)
DEFAULT_CUSTOM_MAX_SIZE = 960
DEFAULT_CUSTOM_FPS = 60
DEFAULT_CUSTOM_BITRATE_MBPS = 4.0

AUDIO_SOURCE = "output"
AUDIO_CODEC = "opus"
AUDIO_BITRATE = "128K"
AUDIO_BUFFER_MS = 200


def bitrate_label(bitrate_bps):
    value = float(bitrate_bps) / 1_000_000
    return f"{value:g} Mbps"


def limited_resolution_label(max_size, capabilities, fallback="Device native"):
    width = capabilities.width
    height = capabilities.height
    if not width or not height:
        return fallback
    if max_size <= 0 or max(width, height) <= max_size:
        return f"{width} \u00d7 {height}"
    scale = float(max_size) / max(width, height)
    limited_width = max(2, int(round((width * scale) / 2.0)) * 2)
    limited_height = max(2, int(round((height * scale) / 2.0)) * 2)
    return f"{limited_width} \u00d7 {limited_height}"


def custom_device_key(serial):
    identity = (serial or "default").strip() or "default"
    return hashlib.sha256(identity.encode("utf-8")).hexdigest()[:16]


def parse_wm_size(output):
    matches = re.findall(
        r"(?:Physical|Override) size:\s*(\d+)x(\d+)", output or "")
    if not matches:
        matches = re.findall(r"(?<!\d)(\d{3,5})x(\d{3,5})(?!\d)", output or "")
    if not matches:
        return None, None
    width, height = map(int, matches[-1])
    return (width, height) if width > 0 and height > 0 else (None, None)


def parse_refresh_rate(output):
    patterns = (
        r"mActiveSfDisplayMode=.*?(?:fps|refreshRate)=([\d.]+)",
        r"mActiveModeId=.*?renderFrameRate=([\d.]+)",
        r"refreshRate=([\d.]+)",
        r"\bfps=([\d.]+)",
    )
    for pattern in patterns:
        match = re.search(pattern, output or "", re.IGNORECASE)
        if match:
            value = float(match.group(1))
            if 1.0 <= value <= 240.0:
                return value
    return None


def parse_h264_hardware_encoder(output):
    for line in (output or "").splitlines():
        normalized = line.strip()
        if "--video-codec=h264" not in normalized or "(hw)" not in normalized:
            continue
        if "(alias)" in normalized.lower():
            continue
        match = re.search(
            r"--video-encoder=(?:['\"])?([^'\"\s]+)", normalized)
        if match:
            return match.group(1)
    return None


def profile_label(name, preset, capabilities):
    """"Balanced · 960 × 540 · 25 FPS · 1.5 Mbps · H.264", as both apps show it."""
    resolution = limited_resolution_label(
        preset.max_size, capabilities, preset.resolution)
    return (f"{name} · {resolution} · {effective_fps(preset, capabilities)} FPS · "
            f"{bitrate_label(preset.bitrate_bps)} · H.264")


def effective_fps(preset, capabilities):
    """Max follows the panel's refresh rate, held between 15 and 60."""
    if preset.max_fps is not None:
        return preset.max_fps
    refresh = capabilities.refresh_hz or 60.0
    return max(15, min(60, int(round(refresh))))


def custom_preset(max_size, fps, bitrate_mbps):
    """A Custom profile held to the same limits the desktop controls allow."""
    if max_size not in CUSTOM_RESOLUTIONS.values():
        max_size = DEFAULT_CUSTOM_MAX_SIZE
    if fps not in CUSTOM_FPS_OPTIONS:
        fps = DEFAULT_CUSTOM_FPS
    bitrate_mbps = max(0.75, min(12.0, float(bitrate_mbps)))
    label = next(name for name, size in CUSTOM_RESOLUTIONS.items() if size == max_size)
    return StreamPreset(
        resolution=label, max_size=max_size,
        bitrate_bps=int(round(bitrate_mbps * 1_000_000)), max_fps=int(fps))


def resolve_stream_config(selected, capabilities, custom=None, encoder_bypassed=False):
    preset = (custom if selected == CUSTOM_PRESET and custom is not None
              else STREAM_PRESETS.get(selected, STREAM_PRESETS[DEFAULT_PRESET]))
    return ResolvedStreamConfig(
        name=selected if selected in PROFILE_NAMES else DEFAULT_PRESET,
        resolution=limited_resolution_label(preset.max_size, capabilities, preset.resolution),
        max_size=preset.max_size,
        bitrate_bps=preset.bitrate_bps,
        max_fps=effective_fps(preset, capabilities),
        h264_encoder=None if encoder_bypassed else capabilities.h264_encoder,
    )
