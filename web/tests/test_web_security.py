"""Attacks the web console must refuse: stale or revoked cookies, other sites'
sockets and frames, and reaching past the operator's own tunnel."""

import os
from pathlib import Path
import sys
import time
import unittest
from unittest import mock

WEB = Path(__file__).resolve().parents[1]
DESKTOP = WEB.parent / "desktop"
for path in (str(DESKTOP), str(WEB)):
    if path not in sys.path:
        sys.path.insert(0, path)

from test_web_link_access import TestClient, load_server  # noqa: E402

import session as web_session  # noqa: E402

PASSWORD = "test-pass-1234"
NGINX = {"X-Forwarded-Prefix": "/", "X-Forwarded-Proto": "https", "X-Real-IP": "203.0.113.9"}


@unittest.skipIf(TestClient is None, "fastapi is not installed")
class SessionCookieTests(unittest.TestCase):
    def setUp(self):
        self.server = load_server(CDC_WEB_MODE="gateway", CDC_WEB_AUTH="password",
                                  CDC_WEB_PASSWORD=PASSWORD, CDC_WEB_SECRET="s" * 64)
        self.client = TestClient(self.server.app, base_url="https://testserver")

    def tearDown(self):
        sys.modules.pop("server", None)

    def _sign_in(self):
        response = self.client.post("/login", data={"name": "Operator", "password": PASSWORD},
                                    headers=NGINX, follow_redirects=False)
        self.assertEqual(response.status_code, 303)
        self.assertIn("Max-Age=43200", response.headers["set-cookie"])
        return response.cookies.get("cdc_session")

    def _info(self, token):
        return self.client.get("/api/info", headers={**NGINX, "Cookie": f"cdc_session={token}"})

    def test_a_fresh_cookie_works(self):
        self.assertEqual(self._info(self._sign_in()).status_code, 200)

    def test_an_expired_cookie_is_refused(self):
        token = self._sign_in()
        later = time.time() + self.server.SESSION_MAX_AGE + 5
        with mock.patch.object(self.server.time, "time", return_value=later):
            self.assertEqual(self._info(token).status_code, 401)

    def test_signing_out_revokes_the_cookie(self):
        token = self._sign_in()
        self.client.post("/logout", headers={**NGINX, "Cookie": f"cdc_session={token}"},
                         follow_redirects=False)
        self.assertEqual(self._info(token).status_code, 401)

    def test_a_forged_cookie_is_refused(self):
        forged = f"abcd:{int(time.time())}:Mallory.{'0' * 64}"
        self.assertEqual(self._info(forged).status_code, 401)

    def test_changing_the_password_signs_everyone_out(self):
        token = self._sign_in()
        changed = load_server(CDC_WEB_MODE="gateway", CDC_WEB_AUTH="password",
                              CDC_WEB_PASSWORD="another-pass-5678", CDC_WEB_SECRET="s" * 64)
        client = TestClient(changed.app, base_url="https://testserver")
        response = client.get("/api/info", headers={**NGINX, "Cookie": f"cdc_session={token}"})
        self.assertEqual(response.status_code, 401)

    def test_pages_cannot_be_framed_or_cached(self):
        response = self.client.get("/login", headers=NGINX)
        self.assertEqual(response.headers["x-frame-options"], "DENY")
        self.assertIn("frame-ancestors 'none'", response.headers["content-security-policy"])
        self.assertIn("script-src 'self'", response.headers["content-security-policy"])
        self.assertNotIn("<script>", response.text)      # inline scripts would be blocked
        self.assertEqual(response.headers["x-content-type-options"], "nosniff")
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(self.client.get("/static/login.js", headers=NGINX).status_code, 200)

    def test_sign_in_is_sideways_on_phones_from_the_start(self):
        page = self.client.get("/login", headers=NGINX).text
        self.assertIn("Turn your phone sideways", page)
        self.assertIn("(pointer: coarse) and (orientation: portrait) and (max-width: 600px)", page)
        script = self.client.get("/static/login.js", headers=NGINX).text
        self.assertIn('requestFullscreen', script)
        self.assertIn('lock("landscape")', script)

    def test_a_name_in_any_language_can_sign_in(self):
        name = "Vivek कुमार · Ünal"
        response = self.client.post("/login", data={"name": name, "password": PASSWORD},
                                    headers=NGINX, follow_redirects=False)
        self.assertEqual(response.status_code, 303)
        token = response.cookies.get("cdc_session")
        self.assertTrue(token.isascii())
        info = self._info(token)
        self.assertEqual(info.status_code, 200)
        self.assertEqual(info.json()["operator"], name)

    def test_old_uploads_are_removed_and_nothing_else(self):
        uploads = self.server.settings.data_dir / "uploads"
        old, fresh, foreign = (uploads / "0123456789abcdef", uploads / "fedcba9876543210",
                               uploads / "keep-me")
        for folder in (old, fresh, foreign):
            folder.mkdir(parents=True)
            (folder / "app.apk").write_bytes(b"x")
        now = time.time()
        stale = now - self.server.UPLOAD_KEEP_SECONDS - 60
        os.utime(old, (stale, stale))
        os.utime(foreign, (stale, stale))
        self.server._sweep_uploads(now=now)
        self.assertFalse(old.exists())
        self.assertTrue(fresh.exists())
        self.assertTrue(foreign.exists())

    def test_another_sites_socket_is_refused(self):
        token = self._sign_in()
        headers = {**NGINX, "Cookie": f"cdc_session={token}", "Origin": "https://evil.example"}
        with self.assertRaises(Exception):
            with self.client.websocket_connect("/ws/events", headers=headers) as socket:
                socket.receive_text()

    def test_the_consoles_own_socket_is_accepted(self):
        token = self._sign_in()
        headers = {**NGINX, "Cookie": f"cdc_session={token}", "Origin": "https://testserver"}
        with self.client.websocket_connect("/ws/events", headers=headers) as socket:
            self.assertIn('"type": "state"', socket.receive_text())


class GatewayReachTests(unittest.TestCase):
    def _session(self):
        with mock.patch.object(web_session, "DeviceHost"):
            session = web_session.OperatorSession(
                "s1", "op", web_session.MODE_GATEWAY, emit=mock.Mock(),
                loop=mock.Mock(), data_dir=Path(os.devnull).parent)
        session.emit = mock.Mock()
        return session

    def test_only_tunnel_ports_can_be_connected(self):
        session = self._session()
        with mock.patch.object(session, "_connect_adb") as connect:
            for port in ("4000", "5038", "22", "8765"):
                session.connect(port)
            connect.assert_not_called()
        self.assertIsNone(session.remote_port)

    def test_a_tunnel_port_is_accepted(self):
        session = self._session()
        with mock.patch.object(session, "_connect_adb") as connect, \
                mock.patch.object(session, "push_state"):
            session.connect("17000")
        connect.assert_called_once_with("127.0.0.1:17000")

    def test_another_operators_device_cannot_be_selected(self):
        session = self._session()
        session.devices = [{"address": "127.0.0.1:17000", "label": "SN1"}]
        session.select_device("127.0.0.1:17001")
        self.assertNotEqual(session.host.serial, "127.0.0.1:17001")


class SlowRelayTests(unittest.TestCase):
    """Through the CDM relay, adb connect gives up at 10 s just before the
    device arrives; the console must wait for it rather than fail."""

    def setUp(self):
        patcher = mock.patch.object(web_session, "TARGETS", web_session.TargetRegistry())
        patcher.start()
        self.addCleanup(patcher.stop)

    def _session(self):
        with mock.patch.object(web_session, "DeviceHost"):
            session = web_session.OperatorSession(
                "slow", "op", web_session.MODE_GATEWAY, emit=mock.Mock(),
                loop=mock.Mock(), data_dir=Path(os.devnull).parent)
        session.emit = mock.Mock()
        session.status = mock.Mock()
        return session

    def _adb(self, device_lists):
        lists = iter(device_lists)

        def fake(*args, **kwargs):
            if args[0] == "connect":
                return 0, "failed to connect to 127.0.0.1:17000", 10.0
            return 0, "List of devices attached\n" + next(lists, device_lists[-1]), 0.1
        return fake

    def test_a_device_that_arrives_after_adb_gives_up_is_used(self):
        session = self._session()
        arriving = ["", "127.0.0.1:17000\tdevice"]
        with mock.patch.object(web_session.legacy, "adb_command", side_effect=self._adb(arriving)), \
                mock.patch.object(web_session.time, "sleep"), \
                mock.patch.object(session, "refresh_devices",
                                  side_effect=lambda **k: setattr(session.host, "serial", "127.0.0.1:17000")):
            session._connect_adb("127.0.0.1:17000")
        self.assertEqual(session.target, "127.0.0.1:17000")

    def test_a_device_that_never_arrives_fails(self):
        session = self._session()
        with mock.patch.object(web_session.legacy, "adb_command", side_effect=self._adb([""])), \
                mock.patch.object(web_session.time, "sleep"):
            with self.assertRaises(RuntimeError):
                session._connect_adb("127.0.0.1:17000")

    def test_an_unauthorized_device_says_why(self):
        session = self._session()
        with mock.patch.object(web_session.legacy, "adb_command",
                               side_effect=self._adb(["127.0.0.1:17000\tunauthorized"])), \
                mock.patch.object(web_session.time, "sleep"):
            with self.assertRaisesRegex(RuntimeError, "ADB key"):
                session._connect_adb("127.0.0.1:17000")


class SharedDeviceTests(unittest.TestCase):
    """Two operators on one box: the first to leave must not drop the other."""

    def setUp(self):
        patcher = mock.patch.object(web_session, "TARGETS", web_session.TargetRegistry())
        patcher.start()
        self.addCleanup(patcher.stop)

    def _session(self, session_id):
        with mock.patch.object(web_session, "DeviceHost"):
            session = web_session.OperatorSession(
                session_id, "op", web_session.MODE_GATEWAY, emit=mock.Mock(),
                loop=mock.Mock(), data_dir=Path(os.devnull).parent)
        session.emit = mock.Mock()
        session.push_state = mock.Mock()
        session.stop_mirror_sync = mock.Mock()
        return session

    def _connected(self, session_id):
        session = self._session(session_id)
        with mock.patch.object(session, "refresh_devices"), \
                mock.patch.object(web_session.legacy, "adb_command",
                                  return_value=(0, "connected to 127.0.0.1:17000", 0)):
            session.host.serial = "127.0.0.1:17000"
            session._connect_adb("127.0.0.1:17000")
        return session

    def test_only_the_last_session_disconnects_the_device(self):
        first, second = self._connected("a"), self._connected("b")
        with mock.patch.object(web_session.legacy, "adb_command",
                               return_value=(0, "", 0)) as adb:
            first.disconnect()
            self.assertNotIn(mock.call("disconnect", "127.0.0.1:17000", timeout=20),
                             adb.call_args_list)
            second.disconnect()
            adb.assert_any_call("disconnect", "127.0.0.1:17000", timeout=20)


if __name__ == "__main__":
    unittest.main()
