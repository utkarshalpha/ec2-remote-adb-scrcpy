"""Convrse Device Control for the browser.

    python web/server.py                       # local mode, http://127.0.0.1:8765
    CDC_WEB_MODE=gateway CDC_WEB_PASSWORD=... python web/server.py --host 0.0.0.0

Local mode binds to 127.0.0.1 only and needs no login: it is the operator's own
computer, exactly like the desktop app. Gateway mode serves several operators
on cdm.convrse.ai and requires a login; put it behind HTTPS (nginx or similar).
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import sys
import time
from urllib.parse import quote, unquote, urlparse

# Operator names can be in any script: a console that cannot show a character
# must not turn a log line into a failed sign-in.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(errors="backslashreplace")

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DESKTOP = ROOT / "desktop"          # the console reuses the desktop app's operations
for path in (HERE, DESKTOP):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile, WebSocket  # noqa: E402
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from starlette.websockets import WebSocketDisconnect  # noqa: E402

import cdc_connection as conn  # noqa: E402
import scrcpy_remote as legacy  # noqa: E402
from mirror import TAG_VIDEO  # noqa: E402
from session import MODE_GATEWAY, MODE_LOCAL, OperatorSession  # noqa: E402

APP_VERSION = "2.8.0-web"
COOKIE = "cdc_session"
AUTH_PASSWORD = "password"
AUTH_LINK = "link"
AUTH_NONE = "none"
LINK_HEADER = "x-cdc-link"
SESSION_IDLE_SECONDS = 15 * 60
MAX_APK_BYTES = 1024 * 1024 * 1024        # 1 GB, generous for split bundles

# Operations a button may run, mapped to the desktop method behind it.
# confirm=True means the page must have asked the operator first.
OPERATIONS = {
    "screenshot": ("screenshot", False),
    "device_settings": ("open_device_settings", False),
    "restart_app": ("restart_current", False),
    "force_stop": ("force_stop_current", False),
    "clear_cache": ("clear_current_cache", False),
    "close_background": ("close_background_apps", True),
    "export_logs": ("save_recent_logs", False),
    "clear_data": ("clear_current_data", True),
    "open_cleanup": ("open_cleanup_app", False),
    "open_store": ("open_convrse_store", False),
    "diagnostic_session": ("toggle_debug_capture", False),
    "launch_claude": ("run_claude", False),
}
LOCAL_ONLY_OPERATIONS = {"launch_claude"}


class Settings:
    def __init__(self):
        self.mode = os.environ.get("CDC_WEB_MODE", MODE_LOCAL).strip().lower()
        if self.mode not in (MODE_LOCAL, MODE_GATEWAY):
            raise SystemExit(f"CDC_WEB_MODE must be local or gateway, not {self.mode!r}")
        # How people get in: "password" (one shared password on a sign-in
        # page), "link" (a long secret path that only nginx knows, which it
        # passes on as a header), or "none" (local mode on this computer).
        default_auth = AUTH_PASSWORD if self.mode == MODE_GATEWAY else AUTH_NONE
        self.auth = os.environ.get("CDC_WEB_AUTH", default_auth).strip().lower()
        if self.auth not in (AUTH_PASSWORD, AUTH_LINK, AUTH_NONE):
            raise SystemExit(f"CDC_WEB_AUTH must be password, link or none, not {self.auth!r}")
        if self.mode == MODE_GATEWAY and self.auth == AUTH_NONE:
            raise SystemExit("Gateway mode needs CDC_WEB_AUTH=password or link.")
        self.password = os.environ.get("CDC_WEB_PASSWORD", "")
        if self.auth == AUTH_PASSWORD and len(self.password) < 10:
            raise SystemExit("Password sign-in needs CDC_WEB_PASSWORD of at least 10 characters.")
        self.link_key = os.environ.get("CDC_WEB_LINK_KEY", "")
        if self.auth == AUTH_LINK and len(self.link_key) < 32:
            raise SystemExit("Link access needs CDC_WEB_LINK_KEY of at least 32 characters.")
        self.secret = (os.environ.get("CDC_WEB_SECRET") or secrets.token_hex(32)).encode()
        self.data_dir = Path(os.environ.get("CDC_WEB_DATA") or (conn.app_data_dir() / "web"))
        self.data_dir.mkdir(parents=True, exist_ok=True)
        if self.mode == MODE_GATEWAY:
            # On cdm.convrse.ai every adb call goes to the gateway's own ADB
            # server, the one whose key the tablets trust.
            os.environ["ADB_SERVER_SOCKET"] = os.environ.get(
                "CDC_WEB_ADB_SERVER_SOCKET",
                f"tcp:127.0.0.1:{conn.GATEWAY_ADB_PORT}")


settings = Settings()
app = FastAPI(title="Convrse Device Control", docs_url=None, redoc_url=None, openapi_url=None)
app.mount("/static", StaticFiles(directory=HERE / "static"), name="static")
# The browser app built from web/client (npm run build). Without a build the
# older static page is served instead.
CLIENT_DIST = HERE / "client" / "dist"
if (CLIENT_DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=CLIENT_DIST / "assets"), name="assets")


class LinkGuard:
    """With link access, answer only requests nginx forwarded from the secret path.

    nginx proxies /control/<key>/ and adds the key as a header.  Anything that
    reaches the server without it -- another path, or a direct connection to
    the port -- gets a plain 404, so the console does not reveal it exists.
    """

    def __init__(self, inner, key):
        self.inner, self.key = inner, key.encode()

    async def __call__(self, scope, receive, send):
        if scope["type"] in ("http", "websocket"):
            supplied = dict(scope.get("headers") or []).get(LINK_HEADER.encode(), b"")
            if not hmac.compare_digest(supplied, self.key):
                if scope["type"] == "websocket":
                    await send({"type": "websocket.close", "code": 4404})
                    return
                await send({"type": "http.response.start", "status": 404,
                            "headers": [(b"content-type", b"text/plain")]})
                await send({"type": "http.response.body", "body": b"Not found"})
                return
        await self.inner(scope, receive, send)


class SecurityHeaders:
    """Headers that keep the console out of frames and its pages out of caches."""

    HEADERS = [
        (b"x-frame-options", b"DENY"),
        (b"content-security-policy",
         b"script-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; "
         b"object-src 'none'"),
        (b"x-content-type-options", b"nosniff"),
        (b"referrer-policy", b"no-referrer"),
        (b"cross-origin-opener-policy", b"same-origin"),
    ]

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.inner(scope, receive, send)
            return
        cacheable = scope.get("path", "").startswith(("/assets/", "/static/"))

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                headers = list(message.get("headers") or [])
                headers += self.HEADERS
                if not cacheable:
                    headers.append((b"cache-control", b"no-store"))
                message = {**message, "headers": headers}
            await send(message)

        await self.inner(scope, receive, send_with_headers)


app.add_middleware(SecurityHeaders)
if settings.auth == AUTH_LINK:
    app.add_middleware(LinkGuard, key=settings.link_key)
sessions: dict[str, OperatorSession] = {}
sockets: dict[str, set[WebSocket]] = {}
last_seen: dict[str, float] = {}


# ------------------------------------------------------------------ auth --
# A session cookie is "<id>:<issued>:<operator>.<mac>", with the operator's name
# percent-encoded because cookie values must be plain ASCII.  It expires after
# SESSION_MAX_AGE, a signed-out id is refused until it would have expired, and
# the signing key includes the password, so changing the password signs
# everyone out.
SESSION_MAX_AGE = 12 * 3600
_SIGNING_KEY = hmac.new(settings.secret, b"cdc-session|" + settings.password.encode(),
                        hashlib.sha256).digest()
_revoked: dict[str, float] = {}             # session id -> when its cookie expires anyway


def _mac(value: str) -> str:
    return hmac.new(_SIGNING_KEY, value.encode(), hashlib.sha256).hexdigest()


def _sign(value: str) -> str:
    return f"{value}.{_mac(value)}"


def _unsign(token: str | None) -> str | None:
    if not token or "." not in token:
        return None
    value, mac = token.rsplit(".", 1)
    return value if hmac.compare_digest(mac, _mac(value)) else None


def _operator_from(token):
    value = _unsign(token)
    if not value:
        return None, None
    session_id, _, rest = value.partition(":")
    issued, _, operator = rest.partition(":")
    if not issued.isdigit():
        return None, None
    age = time.time() - int(issued)
    if age > SESSION_MAX_AGE or age < -60 or session_id in _revoked:
        return None, None
    return session_id, unquote(operator) or None


def _revoke(session_id):
    now = time.time()
    for stale in [sid for sid, until in _revoked.items() if until < now]:
        _revoked.pop(stale, None)
    _revoked[session_id] = now + SESSION_MAX_AGE


def _session_for(token, create_loop=None):
    session_id, operator = _operator_from(token)
    if not session_id:
        return None
    session = sessions.get(session_id)
    if session is None and create_loop is not None:
        session = OperatorSession(session_id, operator, settings.mode,
                                  lambda message, sid=session_id: _broadcast(sid, message),
                                  create_loop, settings.data_dir)
        sessions[session_id] = session
    last_seen[session_id] = time.time()
    return session


def _new_token(operator):
    return _sign(f"{secrets.token_hex(16)}:{int(time.time())}:{quote(operator, safe='')}")


def _same_origin(socket: WebSocket) -> bool:
    """Refuse sockets opened by another site's page (cross-site WebSocket hijacking).

    Browsers always send Origin on a WebSocket; it must name this host.
    """
    origin = socket.headers.get("origin")
    if origin is None:
        return True
    return urlparse(origin).netloc.lower() == (socket.headers.get("host") or "").lower()


def _require(request: Request) -> OperatorSession:
    session = _session_for(request.cookies.get(COOKIE), asyncio.get_running_loop())
    if session is None:
        raise HTTPException(status_code=401, detail="Sign in first")
    return session


def _broadcast(session_id, message):
    text = json.dumps(message, default=str)
    for socket in list(sockets.get(session_id, ())):
        asyncio.ensure_future(_safe_send(socket, text))


async def _safe_send(socket, text):
    try:
        await socket.send_text(text)
    except Exception:
        pass


# ----------------------------------------------------------------- pages --
NOT_BUILT = ("<!doctype html><title>Device Control</title><p>The browser app has not been "
             "built yet. Run <code>npm ci &amp;&amp; npm run build</code> in web/client.</p>")


def _index_html() -> str:
    built = CLIENT_DIST / "index.html"
    return built.read_text(encoding="utf-8") if built.is_file() else NOT_BUILT


def _cookie_options(request: Request) -> dict:
    # Behind nginx the console lives under a prefix (X-Forwarded-Prefix), so
    # the cookie is kept to that path and marked secure over HTTPS.
    https = (request.headers.get("x-forwarded-proto") or request.url.scheme) == "https"
    path = request.headers.get("x-forwarded-prefix") or "/"
    return {"httponly": True, "samesite": "strict", "secure": https, "path": path,
            "max_age": SESSION_MAX_AGE}


def _visitor_name() -> str:
    if settings.auth == AUTH_LINK:
        return f"web-{secrets.token_hex(2)}"
    return getpass.getuser()


# Redirects are relative, so they stay under whatever prefix nginx serves.
@app.get("/", response_class=HTMLResponse)
async def index(request: Request):
    token = request.cookies.get(COOKIE)
    if settings.auth != AUTH_PASSWORD and not _unsign(token):
        response = HTMLResponse(_index_html())
        response.set_cookie(COOKIE, _new_token(_visitor_name()), **_cookie_options(request))
        return response
    if not _unsign(token):
        return RedirectResponse("login")
    return HTMLResponse(_index_html())


@app.get("/login", response_class=HTMLResponse)
async def login_page():
    if settings.auth != AUTH_PASSWORD:
        return RedirectResponse("./")
    return HTMLResponse((HERE / "static" / "login.html").read_text(encoding="utf-8"))


_failed_logins: dict[str, list[float]] = {}


@app.post("/login")
async def login(request: Request, name: str = Form(...), password: str = Form(...)):
    # Behind nginx every request comes from 127.0.0.1; count attempts per
    # visitor (X-Real-IP), or one person's typos would lock everyone out.
    client = request.headers.get("x-real-ip") or (request.client.host if request.client else "?")
    recent = [t for t in _failed_logins.get(client, []) if time.time() - t < 300]
    if len(recent) >= 8:
        raise HTTPException(status_code=429, detail="Too many attempts; wait five minutes.")
    name = " ".join(name.split())[:40]
    if not name or not hmac.compare_digest(password.encode(), settings.password.encode()):
        _failed_logins[client] = recent + [time.time()]
        print(f"[auth] failed sign-in from {client}", flush=True)
        await asyncio.sleep(1)                  # slows down guessing
        return RedirectResponse("login?failed=1", status_code=303)
    print(f"[auth] {name} signed in from {client}", flush=True)
    response = RedirectResponse("./", status_code=303)
    response.set_cookie(COOKIE, _new_token(name), **_cookie_options(request))
    return response


@app.post("/logout")
async def logout(request: Request):
    session_id, _ = _operator_from(request.cookies.get(COOKIE))
    if session_id:
        _revoke(session_id)
    session = sessions.pop(session_id, None) if session_id else None
    if session is not None:
        await asyncio.to_thread(session.close)
    target = "login" if settings.auth == AUTH_PASSWORD else "./"
    response = RedirectResponse(target, status_code=303)
    response.delete_cookie(COOKIE, path=_cookie_options(request)["path"])
    return response


@app.get("/api/info")
async def info(request: Request):
    session = _require(request)
    return {"version": APP_VERSION, "mode": settings.mode, "auth": settings.auth,
            "operator": session.operator,
            "gateway": legacy.SSH_HOST, "adb": legacy.ADB,
            "local_only": sorted(LOCAL_ONLY_OPERATIONS) if settings.mode == MODE_GATEWAY else []}


# ------------------------------------------------------------ uploads etc --
# Installs run in the background for up to ten minutes, so an upload folder is
# kept for an hour and then removed by the next upload (or the next start).
UPLOAD_KEEP_SECONDS = 3600
_UPLOAD_FOLDER = re.compile(r"[0-9a-f]{16}")


def _sweep_uploads(now=None):
    root = settings.data_dir / "uploads"
    if not root.is_dir():
        return
    now = time.time() if now is None else now
    for folder in root.iterdir():
        # Only folders this server made: a 16-hex-digit name, a real directory.
        if not _UPLOAD_FOLDER.fullmatch(folder.name) or folder.is_symlink() or not folder.is_dir():
            continue
        try:
            if now - folder.stat().st_mtime > UPLOAD_KEEP_SECONDS:
                shutil.rmtree(folder)
        except OSError:
            pass


@app.post("/api/apk")
async def upload_apk(request: Request, files: list[UploadFile] = File(...)):
    session = _require(request)
    if not session.serial:
        raise HTTPException(status_code=409, detail="No active device")
    await asyncio.to_thread(_sweep_uploads)
    folder = settings.data_dir / "uploads" / secrets.token_hex(8)
    folder.mkdir(parents=True, exist_ok=True)
    paths, total = [], 0
    try:
        for upload in files:
            name = os.path.basename(upload.filename or "app.apk")
            if not name.lower().endswith(".apk"):
                raise HTTPException(status_code=400, detail=f"{name} is not an .apk")
            target = folder / name
            with target.open("wb") as handle:
                while chunk := await upload.read(1 << 20):
                    total += len(chunk)
                    if total > MAX_APK_BYTES:
                        raise HTTPException(status_code=413, detail="APK upload too large")
                    handle.write(chunk)
            paths.append(str(target))
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    await asyncio.to_thread(session.host.call, "install_apk", uploads=paths)
    return {"ok": True, "files": [os.path.basename(p) for p in paths]}


@app.post("/api/key")
async def import_key(request: Request, text: str = Form(""), file: UploadFile | None = File(None)):
    session = _require(request)
    if settings.mode != MODE_LOCAL:
        raise HTTPException(status_code=404, detail="The gateway needs no SSH key")
    try:
        if file is not None and file.filename:
            body = (await file.read()).decode("utf-8", "strict")
            path = conn.import_key_text(body)
        else:
            path = conn.import_key_text(text)
    except (conn.KeyImportError, UnicodeDecodeError) as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
    session.log(f"[Key] Stored at {path} with access limited to this account.")
    session.push_state()
    return {"ok": True}


@app.get("/api/download/{download_id}/{name}")
async def download(request: Request, download_id: str, name: str):
    session = _require(request)
    path = session.host.download_path(download_id, name)
    if path is None:
        raise HTTPException(status_code=404, detail="Not found")
    return FileResponse(path, filename=path.name)


# --------------------------------------------------------------- events --
@app.websocket("/ws/events")
async def events(socket: WebSocket):
    if not _same_origin(socket):
        await socket.close(code=4403)
        return
    session = _session_for(socket.cookies.get(COOKIE), asyncio.get_running_loop())
    if session is None:
        await socket.close(code=4401)
        return
    await socket.accept()
    sockets.setdefault(session.id, set()).add(socket)
    await socket.send_text(json.dumps(session.snapshot(), default=str))
    try:
        while True:
            message = json.loads(await socket.receive_text())
            last_seen[session.id] = time.time()
            asyncio.create_task(_handle(session, message))
    except (WebSocketDisconnect, RuntimeError, json.JSONDecodeError):
        pass
    finally:
        sockets.get(session.id, set()).discard(socket)
        if not sockets.get(session.id):
            session.set_usage(False)


async def _handle(session: OperatorSession, message: dict):
    command = message.get("cmd")
    try:
        if command == "connect":
            await asyncio.to_thread(session.connect, str(message.get("port", "")))
        elif command == "disconnect":
            await asyncio.to_thread(session.disconnect)
        elif command == "refresh":
            await asyncio.to_thread(session.refresh_devices)
        elif command == "select_device":
            await asyncio.to_thread(session.select_device, message.get("address"))
        elif command == "preset":
            await asyncio.to_thread(session.set_preset, str(message.get("name")),
                                    message.get("custom"))
        elif command == "display_protection":
            await asyncio.to_thread(session.set_display_protection, bool(message.get("enabled")))
        elif command == "guard_off":
            await asyncio.to_thread(session.run_guard, True, True)
        elif command == "guard_verify":
            await asyncio.to_thread(session.verify_guard)
        elif command == "usage":
            session.set_usage(bool(message.get("on")))
        elif command == "key":
            code = str(message.get("code", "")).strip()
            if not code.isdigit():
                session.emit("toast", {"level": "warning",
                                       "text": "Enter a numeric Android keyevent code, for example 66."})
                return
            await asyncio.to_thread(session.host.call, "send_keyevent", code)
        elif command == "op":
            name = str(message.get("name"))
            if name not in OPERATIONS:
                return
            if name in LOCAL_ONLY_OPERATIONS and settings.mode != MODE_LOCAL:
                session.emit("toast", {"level": "info",
                                       "text": "Launch Claude opens a terminal on your own computer, "
                                               "so it is only available in the local app."})
                return
            method, needs_confirm = OPERATIONS[name]
            confirmed = bool(message.get("confirmed")) if needs_confirm else False
            if needs_confirm and not confirmed:
                return
            await asyncio.to_thread(session.host.call, method, confirmed=confirmed)
            session.push_state()
        elif command == "state":
            session.push_state()
    except Exception as exc:
        session.log(f"[ERROR] {command}: {exc}")
        session.emit("toast", {"level": "error", "text": str(exc)})


# --------------------------------------------------------------- mirror --
@app.websocket("/ws/mirror")
async def mirror(socket: WebSocket):
    if not _same_origin(socket):
        await socket.close(code=4403)
        return
    session = _session_for(socket.cookies.get(COOKIE), asyncio.get_running_loop())
    if session is None:
        await socket.close(code=4401)
        return
    await socket.accept()
    queue: asyncio.Queue = asyncio.Queue(maxsize=600)

    async def send(data):
        # A slow browser must not stall the device socket: drop video rather
        # than build up seconds of latency, and ask for a fresh key frame.
        try:
            queue.put_nowait(data)
        except asyncio.QueueFull:
            # Keep codec setup, sessions, audio and status; drop only queued
            # video frames, then ask the device for a fresh key frame.
            kept = []
            while not queue.empty():
                item = queue.get_nowait()
                if isinstance(item, str) or item[0] != TAG_VIDEO:
                    kept.append(item)
            for item in kept[-500:]:
                queue.put_nowait(item)
            await session.control({"t": "reset_video"})

    async def writer():
        while True:
            data = await queue.get()
            if isinstance(data, str):
                await socket.send_text(data)
            else:
                await socket.send_bytes(data)

    writer_task = asyncio.create_task(writer())
    try:
        await session.start_mirror(send)
        while True:
            message = json.loads(await socket.receive_text())
            if message.get("t") == "stop":
                break
            await session.control(message)
    except (WebSocketDisconnect, RuntimeError, json.JSONDecodeError):
        pass
    except Exception as exc:
        session.log(f"[Mirror] {exc}")
        try:
            await socket.send_text(json.dumps({"type": "mirror", "state": "failed", "detail": str(exc)}))
        except Exception:
            pass
    finally:
        writer_task.cancel()
        await session.stop_mirror()
        try:
            await socket.close()
        except Exception:
            pass


# ------------------------------------------------------------- lifecycle --
async def _reap_idle_sessions():
    while True:
        await asyncio.sleep(60)
        now = time.time()
        for session_id in list(sessions):
            if sockets.get(session_id):
                continue
            if now - last_seen.get(session_id, now) > SESSION_IDLE_SECONDS:
                session = sessions.pop(session_id)
                await asyncio.to_thread(session.close)


@app.on_event("startup")
async def _startup():
    asyncio.create_task(_reap_idle_sessions())
    await asyncio.to_thread(_sweep_uploads)


@app.on_event("shutdown")
async def _shutdown():
    for session in list(sessions.values()):
        await asyncio.to_thread(session.close)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    if settings.mode == MODE_LOCAL and args.host not in ("127.0.0.1", "localhost", "::1"):
        raise SystemExit("Local mode has no login, so it only listens on 127.0.0.1.")
    import uvicorn
    print(f"Convrse Device Control web {APP_VERSION} · {settings.mode} mode · "
          f"http://{args.host}:{args.port}/")
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning", ws_max_size=1 << 20)


if __name__ == "__main__":
    main()
