"""Private-link access: the console answers only through nginx's secret path."""

import importlib
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

WEB = Path(__file__).resolve().parents[1]
DESKTOP = WEB.parent / "desktop"
for path in (str(DESKTOP), str(WEB)):
    if path not in sys.path:
        sys.path.insert(0, path)

try:
    from fastapi.testclient import TestClient
except (ImportError, RuntimeError):  # pragma: no cover - web/test requirements not installed
    TestClient = None

KEY = "k" * 40


def load_server(**env):
    data = tempfile.mkdtemp()
    values = {"CDC_WEB_DATA": data, **env}
    with mock.patch.dict(os.environ, values, clear=False):
        for name in ("CDC_WEB_AUTH", "CDC_WEB_LINK_KEY", "CDC_WEB_PASSWORD", "CDC_WEB_MODE"):
            if name not in env:
                os.environ.pop(name, None)
        sys.modules.pop("server", None)
        server = importlib.import_module("server")
    # Gateway mode points adb at the gateway server; keep the test process clean.
    os.environ.pop("ADB_SERVER_SOCKET", None)
    return server


@unittest.skipIf(TestClient is None, "fastapi is not installed")
class LinkAccessTests(unittest.TestCase):
    def setUp(self):
        self.server = load_server(CDC_WEB_MODE="gateway", CDC_WEB_AUTH="link",
                                  CDC_WEB_LINK_KEY=KEY)
        self.client = TestClient(self.server.app, base_url="https://testserver")
        self.through_nginx = {"X-CDC-Link": KEY, "X-Forwarded-Prefix": "/control/" + KEY + "/",
                              "X-Forwarded-Proto": "https"}

    def tearDown(self):
        sys.modules.pop("server", None)

    def test_requests_without_the_key_get_not_found(self):
        for path in ("/", "/api/info", "/login", "/static/convrse-logo.png"):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 404, path)
        response = self.client.get("/", headers={"X-CDC-Link": "wrong"})
        self.assertEqual(response.status_code, 404)

    def test_the_page_opens_without_signing_in(self):
        response = self.client.get("/", headers=self.through_nginx)
        self.assertEqual(response.status_code, 200)
        cookie = response.headers["set-cookie"]
        self.assertIn("Path=/control/" + KEY + "/", cookie)
        self.assertIn("Secure", cookie)
        self.assertIn("HttpOnly", cookie)

    def test_info_reports_link_access_and_a_visitor_name(self):
        # The cookie is kept to the /control/<key>/ prefix, which nginx strips
        # before the request arrives, so pass it on by hand here.
        page = self.client.get("/", headers=self.through_nginx)
        token = page.cookies.get("cdc_session") or page.headers["set-cookie"].split(";")[0].split("=", 1)[1]
        headers = {**self.through_nginx, "Cookie": f"cdc_session={token}"}
        info = self.client.get("/api/info", headers=headers).json()
        self.assertEqual(info["auth"], "link")
        self.assertTrue(info["operator"].startswith("web-"))

    def test_login_page_sends_you_back_to_the_console(self):
        response = self.client.get("/login", headers=self.through_nginx, follow_redirects=False)
        self.assertEqual(response.status_code, 307)
        self.assertEqual(response.headers["location"], "./")

    def test_websocket_without_the_key_is_refused(self):
        with self.assertRaises(Exception):
            with self.client.websocket_connect("/ws/events"):
                pass


@unittest.skipIf(TestClient is None, "fastapi is not installed")
class SettingsTests(unittest.TestCase):
    def tearDown(self):
        sys.modules.pop("server", None)

    def test_a_short_link_key_is_refused(self):
        with self.assertRaises(SystemExit):
            load_server(CDC_WEB_MODE="gateway", CDC_WEB_AUTH="link", CDC_WEB_LINK_KEY="short")

    def test_gateway_mode_cannot_run_open(self):
        with self.assertRaises(SystemExit):
            load_server(CDC_WEB_MODE="gateway", CDC_WEB_AUTH="none")

    def test_password_mode_redirects_relative_to_the_prefix(self):
        server = load_server(CDC_WEB_MODE="gateway", CDC_WEB_PASSWORD="p" * 16)
        client = TestClient(server.app)
        response = client.get("/", follow_redirects=False)
        self.assertEqual(response.headers["location"], "login")


@unittest.skipIf(TestClient is None, "fastapi is not installed")
class PasswordBehindNginxTests(unittest.TestCase):
    PASSWORD = "test-pass-1234"

    def setUp(self):
        self.server = load_server(CDC_WEB_MODE="gateway", CDC_WEB_AUTH="password",
                                  CDC_WEB_PASSWORD=self.PASSWORD)
        self.client = TestClient(self.server.app, base_url="https://testserver")
        self.nginx = {"X-Forwarded-Prefix": "/console/", "X-Forwarded-Proto": "https"}

    def tearDown(self):
        sys.modules.pop("server", None)

    def _login(self, password, ip="203.0.113.5"):
        return self.client.post("/login", data={"name": "Operator", "password": password},
                                headers={**self.nginx, "X-Real-IP": ip}, follow_redirects=False)

    def test_the_right_password_signs_in_under_the_prefix(self):
        response = self._login(self.PASSWORD)
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], "./")
        self.assertIn("Path=/console/", response.headers["set-cookie"])

    def test_a_wrong_password_goes_back_to_the_form(self):
        response = self._login("nope-nope-nope")
        self.assertEqual(response.headers["location"], "login?failed=1")
        self.assertNotIn("set-cookie", response.headers)

    def test_lockout_is_per_visitor_not_for_everyone(self):
        for _ in range(8):
            self._login("wrong-password", ip="198.51.100.1")
        self.assertEqual(self._login("wrong-password", ip="198.51.100.1").status_code, 429)
        self.assertEqual(self._login(self.PASSWORD, ip="198.51.100.2").status_code, 303)


if __name__ == "__main__":
    unittest.main()
