"""One scrcpy session for one browser: device sockets in, WebSocket frames out.

The browser decodes H.264 and Opus itself (WebCodecs), so the server never
transcodes: it reads scrcpy's packets and forwards them with a one-byte tag.
That keeps the gateway's CPU flat no matter how many operators are mirroring.

Frames sent to the browser (binary WebSocket messages):

    0x01 session      u32 width, u32 height
    0x02 video config raw codec config (SPS/PPS in Annex B)
    0x03 video packet u8 key flag, u64 pts (us), payload
    0x04 audio config raw codec config (OpusHead)
    0x05 audio packet u64 pts (us), payload

Status and errors go as JSON text messages.
"""

from __future__ import annotations

import asyncio
import contextlib
import struct
from dataclasses import dataclass, field

import scrcpy_proto as proto


TAG_SESSION = 0x01
TAG_VIDEO_CONFIG = 0x02
TAG_VIDEO = 0x03
TAG_AUDIO_CONFIG = 0x04
TAG_AUDIO = 0x05

CONNECT_ATTEMPTS = 100          # scrcpy's own client retries this many times
CONNECT_DELAY = 0.1


class MirrorError(RuntimeError):
    pass


@dataclass
class MirrorInfo:
    device_name: str = ""
    video_codec: str = ""
    audio_codec: str = ""
    width: int = 0
    height: int = 0


async def _read_exactly(reader: asyncio.StreamReader, size: int) -> bytes:
    try:
        return await reader.readexactly(size)
    except asyncio.IncompleteReadError as exc:
        raise MirrorError("The device closed the stream") from exc


@dataclass
class MirrorSession:
    """Owns the forward, the server process and the three sockets."""

    adb: "object"                     # web.adb.Adb
    serial: str
    server_jar: str
    options: proto.StreamOptions
    send: "callable"                  # async (bytes | str) -> None
    log: "callable" = print
    forward_port: int | None = None   # fixed port for the gateway route
    info: MirrorInfo = field(default_factory=MirrorInfo)

    def __post_init__(self):
        self.scid = proto.new_scid()
        self.local_port = None
        self._server = None
        self._sockets: dict[str, tuple[asyncio.StreamReader, asyncio.StreamWriter]] = {}
        self._tasks: list[asyncio.Task] = []
        self._control_lock = asyncio.Lock()
        self._clipboard_sequence = 0
        self.closed = asyncio.Event()

    # ---------- start ----------
    async def start(self) -> MirrorInfo:
        await self.adb.push(self.serial, self.server_jar, proto.DEVICE_SERVER_PATH)
        self.local_port = await self.adb.forward(
            self.serial, proto.socket_name(self.scid), self.forward_port)
        self._server = await self.adb.spawn_shell(
            self.serial, proto.server_command(self.scid, self.options))
        self._tasks.append(asyncio.create_task(self._drain_server_output()))
        try:
            await self._connect_sockets()
        except Exception:
            await self.stop()
            raise
        for name in self._sockets:
            if name == "video":
                self._tasks.append(asyncio.create_task(self._pump_video()))
            elif name == "audio":
                self._tasks.append(asyncio.create_task(self._pump_audio()))
            elif name == "control":
                self._tasks.append(asyncio.create_task(self._pump_device_messages()))
        return self.info

    async def _open(self):
        return await asyncio.open_connection("127.0.0.1", self.local_port)

    async def _connect_sockets(self):
        order = proto.socket_order(self.options)
        # The first socket proves the server is listening: with a forward
        # tunnel the connect succeeds even when nothing is there, so success is
        # the dummy byte arriving, not the connect returning.
        for _attempt in range(CONNECT_ATTEMPTS):
            reader, writer = await self._open()
            try:
                dummy = await asyncio.wait_for(reader.read(1), timeout=2)
            except asyncio.TimeoutError:
                dummy = b""
            if dummy:
                break
            writer.close()
            if self._server is not None and self._server.returncode is not None:
                raise MirrorError("scrcpy-server exited before it accepted a connection")
            await asyncio.sleep(CONNECT_DELAY)
        else:
            raise MirrorError("scrcpy-server did not start on the device")
        self._sockets[order[0]] = (reader, writer)
        for name in order[1:]:
            self._sockets[name] = await self._open()
        meta = await _read_exactly(reader, proto.DEVICE_NAME_LENGTH)
        self.info.device_name = proto.parse_device_name(meta)

    async def _drain_server_output(self):
        stream = self._server.stdout
        while True:
            line = await stream.readline()
            if not line:
                break
            text = line.decode("utf-8", "replace").rstrip()
            if text:
                self.log(f"[scrcpy] {text}")
        self.closed.set()

    # ---------- pumps ----------
    async def _pump_video(self):
        reader, _writer = self._sockets["video"]
        try:
            codec = proto.parse_codec_id(await _read_exactly(reader, 4))
            self.info.video_codec = proto.CODEC_NAMES.get(codec, hex(codec))
            if codec != proto.CODEC_H264:
                raise MirrorError(f"Browser playback needs H.264, device sent {self.info.video_codec}")
            while True:
                header = await _read_exactly(reader, proto.HEADER_SIZE)
                if proto.is_session(header):
                    session = proto.parse_session(header)
                    self.info.width, self.info.height = session.width, session.height
                    await self.send(struct.pack(">BII", TAG_SESSION, session.width, session.height))
                    continue
                media = proto.parse_media_header(header)
                payload = await _read_exactly(reader, media.size)
                if media.config:
                    await self.send(bytes([TAG_VIDEO_CONFIG]) + payload)
                else:
                    await self.send(struct.pack(">BBQ", TAG_VIDEO, 1 if media.key_frame else 0,
                                                media.pts) + payload)
        except (MirrorError, proto.ProtocolError, ConnectionError) as exc:
            await self._fail(str(exc))

    async def _pump_audio(self):
        reader, _writer = self._sockets["audio"]
        try:
            codec = proto.parse_codec_id(await _read_exactly(reader, 4))
            # 0 means audio is disabled for this device (Android 10 and older,
            # or capture refused) and 1 means it failed to start; either way
            # the picture carries on without it.
            if codec in (0, 1):
                await self.send('{"type":"audio","state":"unavailable"}')
                return
            self.info.audio_codec = proto.CODEC_NAMES.get(codec, hex(codec))
            while True:
                media = proto.parse_media_header(await _read_exactly(reader, proto.HEADER_SIZE))
                payload = await _read_exactly(reader, media.size)
                if media.config:
                    await self.send(bytes([TAG_AUDIO_CONFIG]) + payload)
                else:
                    await self.send(struct.pack(">BQ", TAG_AUDIO, media.pts) + payload)
        except (MirrorError, proto.ProtocolError, ConnectionError):
            # Audio ending is not a reason to drop the picture.
            pass

    async def _pump_device_messages(self):
        reader, _writer = self._sockets["control"]
        buffer = bytearray()
        try:
            while True:
                chunk = await reader.read(65536)
                if not chunk:
                    break
                buffer += chunk
                for message in proto.parse_device_messages(buffer):
                    if message.type == proto.DEVICE_MSG_CLIPBOARD:
                        import json
                        await self.send(json.dumps({"type": "clipboard", "text": message.text}))
        except (proto.ProtocolError, ConnectionError):
            pass

    async def _fail(self, message):
        self.log(f"[Mirror] {message}")
        with contextlib.suppress(Exception):
            import json
            await self.send(json.dumps({"type": "mirror", "state": "failed", "detail": message}))
        self.closed.set()

    # ---------- control ----------
    async def control(self, message: bytes):
        entry = self._sockets.get("control")
        if entry is None:
            return
        async with self._control_lock:
            _reader, writer = entry
            writer.write(message)
            await writer.drain()

    def next_clipboard_sequence(self) -> int:
        self._clipboard_sequence += 1
        return self._clipboard_sequence

    # ---------- stop ----------
    async def stop(self):
        for task in self._tasks:
            task.cancel()
        for _reader, writer in self._sockets.values():
            with contextlib.suppress(Exception):
                writer.close()
        self._sockets.clear()
        if self._server is not None and self._server.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                self._server.kill()
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self._server.wait(), timeout=3)
        if self.local_port:
            with contextlib.suppress(Exception):
                await self.adb.remove_forward(self.serial, self.local_port)
            self.local_port = None
        self.closed.set()
