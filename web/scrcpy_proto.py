"""The scrcpy 4.1 wire protocol, as plain functions.

The desktop app hands everything to scrcpy.exe. A browser cannot run it, so the
web server speaks the protocol itself: it starts the same server jar on the
device, reads the video and audio sockets, and writes control messages. The
layouts here come from scrcpy v4.1 (app/src/control_msg.c, demuxer.c and
doc/develop.md). The protocol is internal to scrcpy and changes between
versions, which is why the version is pinned and checked against the jar.

Nothing here does I/O, so every byte layout is unit tested.
"""

from __future__ import annotations

from dataclasses import dataclass
import random
import struct


SCRCPY_VERSION = "4.1"
DEVICE_SERVER_PATH = "/data/local/tmp/scrcpy-server.jar"
DEVICE_NAME_LENGTH = 64
HEADER_SIZE = 12

CODEC_H264 = 0x68323634
CODEC_H265 = 0x68323635
CODEC_AV1 = 0x00617631
CODEC_OPUS = 0x6F707573
CODEC_AAC = 0x00616163
CODEC_FLAC = 0x666C6163
CODEC_RAW = 0x00726177
CODEC_NAMES = {
    CODEC_H264: "h264", CODEC_H265: "h265", CODEC_AV1: "av1",
    CODEC_OPUS: "opus", CODEC_AAC: "aac", CODEC_FLAC: "flac", CODEC_RAW: "raw",
}

_FLAG_SESSION = 1 << 63
_FLAG_CONFIG = 1 << 62
_FLAG_KEY_FRAME = 1 << 61
_PTS_MASK = _FLAG_KEY_FRAME - 1

# Control message types, in the order of enum sc_control_msg_type.
MSG_INJECT_KEYCODE = 0
MSG_INJECT_TEXT = 1
MSG_INJECT_TOUCH = 2
MSG_INJECT_SCROLL = 3
MSG_BACK_OR_SCREEN_ON = 4
MSG_EXPAND_NOTIFICATION_PANEL = 5
MSG_EXPAND_SETTINGS_PANEL = 6
MSG_COLLAPSE_PANELS = 7
MSG_GET_CLIPBOARD = 8
MSG_SET_CLIPBOARD = 9
MSG_SET_DISPLAY_POWER = 10
MSG_ROTATE_DEVICE = 11
MSG_RESET_VIDEO = 17

INJECT_TEXT_MAX = 300
CLIPBOARD_TEXT_MAX = (1 << 18) - 14

# Android constants used by the control messages.
KEY_ACTION_DOWN = 0
KEY_ACTION_UP = 1
MOTION_ACTION_DOWN = 0
MOTION_ACTION_UP = 1
MOTION_ACTION_MOVE = 2
MOTION_ACTION_CANCEL = 3
BUTTON_PRIMARY = 1
POINTER_ID_MOUSE = (1 << 64) - 1          # UINT64_C(-1)
POINTER_ID_GENERIC_FINGER = (1 << 64) - 2

DEVICE_MSG_CLIPBOARD = 0
DEVICE_MSG_ACK_CLIPBOARD = 1
DEVICE_MSG_UHID_OUTPUT = 2


class ProtocolError(ValueError):
    pass


# ------------------------------------------------------------ server args --
def new_scid() -> int:
    """A random 31-bit id, so two sessions on one device never collide."""
    return random.randrange(1, 1 << 31)


def socket_name(scid: int) -> str:
    return f"scrcpy_{scid:08x}"


@dataclass
class StreamOptions:
    """What the desktop app passes to scrcpy.exe, as server parameters."""

    max_size: int = 0                 # 0 = device native
    max_fps: int = 30
    video_bit_rate: int = 5_000_000
    video_codec: str = "h264"
    video_encoder: str = ""           # empty = let the device choose
    audio: bool = True
    audio_source: str = "output"
    audio_codec: str = "opus"
    audio_bit_rate: int = 128_000
    control: bool = True
    stay_awake: bool = False
    clipboard_autosync: bool = True


def server_command(scid: int, options: StreamOptions) -> list[str]:
    """The ``adb shell`` argv that starts the pushed jar for a forward tunnel."""
    params = [
        f"scid={scid:08x}",
        "log_level=info",
        f"video_bit_rate={int(options.video_bit_rate)}",
        f"video_codec={options.video_codec}",
        "tunnel_forward=true",
    ]
    if options.max_size:
        params.append(f"max_size={int(options.max_size)}")
    if options.max_fps:
        params.append(f"max_fps={int(options.max_fps)}")
    if options.video_encoder:
        params.append(f"video_encoder={options.video_encoder}")
    if options.audio:
        params += [
            f"audio_bit_rate={int(options.audio_bit_rate)}",
            f"audio_codec={options.audio_codec}",
            f"audio_source={options.audio_source}",
        ]
    else:
        params.append("audio=false")
    if not options.control:
        params.append("control=false")
    if options.stay_awake:
        params.append("stay_awake=true")
    if not options.clipboard_autosync:
        params.append("clipboard_autosync=false")
    return [
        f"CLASSPATH={DEVICE_SERVER_PATH}", "app_process", "/",
        "com.genymobile.scrcpy.Server", SCRCPY_VERSION, *params,
    ]


def socket_order(options: StreamOptions) -> list[str]:
    """Sockets are opened video, audio, control -- skipping disabled ones."""
    order = ["video"]
    if options.audio:
        order.append("audio")
    if options.control:
        order.append("control")
    return order


# ---------------------------------------------------------------- streams --
def parse_device_name(data: bytes) -> str:
    if len(data) < DEVICE_NAME_LENGTH:
        raise ProtocolError("Device metadata is truncated")
    return data[:DEVICE_NAME_LENGTH].split(b"\0", 1)[0].decode("utf-8", "replace")


def parse_codec_id(data: bytes) -> int:
    if len(data) < 4:
        raise ProtocolError("Codec id is truncated")
    return struct.unpack(">I", data[:4])[0]


@dataclass
class Session:
    """Sent once per capture session; a new one arrives on rotation."""

    width: int
    height: int
    client_resized: bool


@dataclass
class MediaHeader:
    pts: int | None        # None for config packets (SPS/PPS, Opus header)
    config: bool
    key_frame: bool
    size: int


def is_session(header: bytes) -> bool:
    return bool(header[0] & 0x80)


def parse_session(header: bytes) -> Session:
    if len(header) < HEADER_SIZE or not is_session(header):
        raise ProtocolError("Not a session packet")
    width, height = struct.unpack(">II", header[4:12])
    if not width or not height:
        raise ProtocolError(f"Invalid session size {width}x{height}")
    return Session(width, height, bool(header[3] & 1))


def parse_media_header(header: bytes) -> MediaHeader:
    if len(header) < HEADER_SIZE or is_session(header):
        raise ProtocolError("Not a media packet header")
    pts_flags, size = struct.unpack(">QI", header[:12])
    config = bool(pts_flags & _FLAG_CONFIG)
    return MediaHeader(
        pts=None if config else pts_flags & _PTS_MASK,
        config=config,
        key_frame=bool(pts_flags & _FLAG_KEY_FRAME),
        size=size,
    )


# -------------------------------------------------------- control: client --
def _position(x: int, y: int, width: int, height: int) -> bytes:
    # The screen size is the frame size the client saw; the server rejects an
    # event whose size does not match the current frame, which is how a click
    # made just before a rotation is dropped instead of landing in the wrong
    # place.
    return struct.pack(">iiHH", int(x), int(y), int(width) & 0xFFFF, int(height) & 0xFFFF)


def _float_to_u16fp(value: float) -> int:
    value = max(0.0, min(1.0, float(value)))
    return 0xFFFF if value >= 1.0 else int(value * 0x10000)


def _float_to_i16fp(value: float) -> int:
    value = max(-1.0, min(1.0, float(value)))
    raw = 0x7FFF if value >= 1.0 else int(value * 0x8000)
    return raw & 0xFFFF


def _utf8_truncated(text: str, limit: int) -> bytes:
    data = text.encode("utf-8")
    if len(data) <= limit:
        return data
    # Never cut a multi-byte character in half: the input is valid UTF-8, so
    # the only thing "ignore" can drop is the partial character at the cut.
    return data[:limit].decode("utf-8", "ignore").encode("utf-8")


def inject_keycode(action: int, keycode: int, repeat: int = 0, metastate: int = 0) -> bytes:
    return struct.pack(">BBIII", MSG_INJECT_KEYCODE, action, keycode, repeat, metastate)


def inject_text(text: str) -> bytes:
    data = _utf8_truncated(text, INJECT_TEXT_MAX)
    return struct.pack(">BI", MSG_INJECT_TEXT, len(data)) + data


def inject_touch(action: int, pointer_id: int, x: int, y: int, width: int, height: int,
                 pressure: float = 1.0, action_button: int = 0, buttons: int = 0) -> bytes:
    return (struct.pack(">BBQ", MSG_INJECT_TOUCH, action, pointer_id & ((1 << 64) - 1))
            + _position(x, y, width, height)
            + struct.pack(">HII", _float_to_u16fp(pressure), action_button, buttons))


def inject_scroll(x: int, y: int, width: int, height: int,
                  hscroll: float, vscroll: float, buttons: int = 0) -> bytes:
    # Values arrive in [-16, 16] and are normalised to [-1, 1] on the wire.
    return (struct.pack(">B", MSG_INJECT_SCROLL)
            + _position(x, y, width, height)
            + struct.pack(">HHI", _float_to_i16fp(hscroll / 16),
                          _float_to_i16fp(vscroll / 16), buttons))


def back_or_screen_on(action: int) -> bytes:
    return struct.pack(">BB", MSG_BACK_OR_SCREEN_ON, action)


def set_clipboard(sequence: int, text: str, paste: bool) -> bytes:
    data = _utf8_truncated(text, CLIPBOARD_TEXT_MAX)
    return struct.pack(">BQBI", MSG_SET_CLIPBOARD, sequence, 1 if paste else 0, len(data)) + data


def get_clipboard(copy_key: int = 0) -> bytes:
    return struct.pack(">BB", MSG_GET_CLIPBOARD, copy_key)


def set_display_power(on: bool) -> bytes:
    return struct.pack(">BB", MSG_SET_DISPLAY_POWER, 1 if on else 0)


def simple(message_type: int) -> bytes:
    """Messages with no payload: panels, rotate, reset video."""
    return bytes([message_type])


# -------------------------------------------------------- control: device --
@dataclass
class DeviceMessage:
    type: int
    text: str = ""
    sequence: int = 0


def parse_device_messages(buffer: bytearray) -> list[DeviceMessage]:
    """Take every complete message off the front of ``buffer``, in place."""
    messages = []
    while buffer:
        kind = buffer[0]
        if kind == DEVICE_MSG_CLIPBOARD:
            if len(buffer) < 5:
                break
            length = struct.unpack(">I", buffer[1:5])[0]
            if len(buffer) < 5 + length:
                break
            messages.append(DeviceMessage(kind, text=bytes(buffer[5:5 + length]).decode("utf-8", "replace")))
            del buffer[:5 + length]
        elif kind == DEVICE_MSG_ACK_CLIPBOARD:
            if len(buffer) < 9:
                break
            messages.append(DeviceMessage(kind, sequence=struct.unpack(">Q", buffer[1:9])[0]))
            del buffer[:9]
        elif kind == DEVICE_MSG_UHID_OUTPUT:
            if len(buffer) < 5:
                break
            size = struct.unpack(">H", buffer[3:5])[0]
            if len(buffer) < 5 + size:
                break
            del buffer[:5 + size]          # keyboard LEDs; nothing to show
        else:
            raise ProtocolError(f"Unknown device message type {kind}")
    return messages
