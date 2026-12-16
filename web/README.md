# Web console

The web console is Convrse Device Control in a browser. It runs on the CDM
gateway (cdm.convrse.ai) next to the CDM website, so operators need nothing on
their own computer: no SSH key, no adb, no scrcpy.

## Using it

1. On the CDM website, open the device and choose **ADB Tunnel**. Keep the
   dialog open; it shows the tunnel port, for example `17000`.
2. Open `https://cdm.convrse.ai/console/` and sign in.
3. Enter the tunnel port, choose **Connect**, then **Start mirror**.

Use a current Chrome or Edge. The screen is decoded with WebCodecs: Safari
needs 16.4 or later for the picture, and where a browser cannot decode the
sound the mirror runs silently. Safari and real phones have not been tested
end to end yet.

On a phone the console asks to be held sideways, then shows the box's picture
with a control rail beside it (touch pad, Back, Home, volume, keyboard) that
can be hidden; **More** holds the other panels.

Do not open the same device from the desktop app and the web console at the
same time: both use the gateway's ADB server.

## How it works

```
Browser ──HTTPS──► nginx (cdm.convrse.ai)
                     ├── /console/  ──► web console (127.0.0.1:8765)
                     └── /          ──► CDM website (unchanged)

web console ──► gateway ADB server (127.0.0.1:5038) ──► 127.0.0.1:<tunnel port> ──► device
```

- **nginx** terminates HTTPS, sends `/console/` to the console with the prefix
  stripped, and keeps WebSockets open for mirroring.
- **The server** (`server.py`, FastAPI) handles sign-in, sessions, uploads
  and downloads. `session.py` connects to the tunnel through the gateway's
  ADB server, the one the tablets trust. `host.py` runs the desktop app's
  own device operations from `../desktop`, so both forms behave the same.
- **Mirroring** (`mirror.py`, `scrcpy_proto.py`) starts
  `scrcpy-server` on the device and forwards its H.264 video, Opus audio and
  control channel over a WebSocket without re-encoding.
- **The browser app** (`client/`, React and TypeScript) decodes the video
  with WebCodecs, plays the audio, and sends touch, keyboard and remote keys.

## Running it locally

From the repository root:

```sh
pip install -r web/requirements.txt
cd web/client && npm ci && npm run build && cd ../..
python web/server.py            # http://127.0.0.1:8765
```

Tests: `cd web && pip install -r requirements-test.txt && python -m unittest
discover -s tests`, and `npm test` in `web/client`.

Local mode needs no sign-in and listens on 127.0.0.1 only. It opens the SSH
tunnel itself with the key the desktop app stores, so the CDM website's port is
all it needs. For client work, `npm run dev` in `web/client` proxies to the
local server. Local mode looks for adb in `desktop/scrcpy-runtime`, then on `PATH`.

## Deploying to the gateway

The package needs `desktop/scrcpy-runtime/scrcpy-server` on the building
computer. From the repository root:

```sh
bash web/deploy/package.sh                   # builds dist-deploy/cdc-web-<version>.tar.gz
scp dist-deploy/cdc-web-<version>.tar.gz ubuntu@cdm.convrse.ai:/tmp/
ssh ubuntu@cdm.convrse.ai
tar -xzOf /tmp/cdc-web-<version>.tar.gz ./web/deploy/install.sh > /tmp/install.sh
sudo bash /tmp/install.sh /tmp/cdc-web-<version>.tar.gz
```

`install.sh` puts each release in `/opt/cdc-web/releases/<version>`, points
`/opt/cdc-web/current` at it, installs the `cdc-web` systemd service and the
nginx location, and checks the result. It backs up the nginx site before
changing it and restores it if `nginx -t` fails. The three latest releases are
kept.

- Roll back: point `/opt/cdc-web/current` at the previous release and run
  `sudo systemctl restart cdc-web`.
- Logs: `sudo journalctl -u cdc-web`.

The service runs as `ubuntu`, the account that owns the gateway ADB server, so
it uses the same adb (`/home/ubuntu/bin/adb`). A different adb version would
restart the gateway server.

## Settings

The server reads `/etc/cdc-web/cdc-web.env` (mode 600). It is created by the
first install and never committed.

| Variable | Meaning |
| --- | --- |
| `CDC_WEB_MODE` | `gateway` on the server, `local` on a computer |
| `CDC_WEB_AUTH` | `password` (sign-in page) or `link` (secret path only nginx knows) |
| `CDC_WEB_PASSWORD` | Shared sign-in password, at least 10 characters |
| `CDC_WEB_PATH` | Where nginx serves the console, default `/console/` |
| `CDC_WEB_SECRET` | Key that signs session cookies |
| `CDC_WEB_TUNNEL_PORTS` | Ports Connect accepts on the gateway, default `17000-18999` |
| `CDC_ADB`, `CDC_SCRCPY_SERVER` | Paths to adb and scrcpy-server |

Changing the password signs everyone out. Run
`sudo systemctl restart cdc-web` after editing the file, and the installer
again if `CDC_WEB_PATH` or `CDC_WEB_AUTH` changed.

## Security

- HTTPS only; the console listens on 127.0.0.1 and is reached through nginx.
- Session cookies are signed, HttpOnly, Secure and SameSite=Strict, limited to
  the console's path, and expire after 12 hours. Signing out revokes them.
- Failed sign-ins are limited per visitor, slowed down and logged.
- WebSockets opened by another site's page are refused; pages cannot be
  framed and are not cached.
- On the gateway, Connect accepts only tunnel ports, and an operator can only
  select the device behind their own tunnel.
- Operations are an allow-list; key codes must be numeric; uploads must be
  `.apk` files under 1 GB and are deleted an hour later; downloads are limited
  to the operator's own files.
- The console only runs its own scripts (Content Security Policy), and nginx
  sends HSTS.
- The service cannot gain privileges (`NoNewPrivileges`).
