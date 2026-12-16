"""The web console's gateway ADB route (the one the tablets accept)."""

import asyncio
import os
from pathlib import Path
import sys
import unittest
from unittest import mock

WEB = Path(__file__).resolve().parents[1]
DESKTOP = WEB.parent / "desktop"
for path in (str(DESKTOP), str(WEB)):
    if path not in sys.path:
        sys.path.insert(0, path)

import adb as web_adb  # noqa: E402
import session as web_session  # noqa: E402


class ForwardTests(unittest.TestCase):
    def _forward(self, output, port=None, returncode=0):
        adb = web_adb.Adb(binary="adb")
        calls = []

        async def fake_run(*args, **kwargs):
            calls.append(args)
            return web_adb.AdbResult(returncode, output)

        adb.run = fake_run
        result = asyncio.run(adb.forward("dev", "scrcpy_1", port))
        return result, calls

    def test_free_port_comes_from_the_server(self):
        port, calls = self._forward("41234")
        self.assertEqual(port, 41234)
        self.assertEqual(calls[0][:2], ("forward", "tcp:0"))

    def test_fixed_port_is_used_as_given(self):
        # Through the gateway route adb prints nothing useful; the port that
        # ssh forwards is the one that has to be used.
        port, calls = self._forward("", port=27190)
        self.assertEqual(port, 27190)
        self.assertEqual(calls[0][:2], ("forward", "tcp:27190"))

    def test_fixed_port_failure_raises(self):
        with self.assertRaises(RuntimeError):
            self._forward("error: cannot bind", port=27190, returncode=1)


class GatewayModeTests(unittest.TestCase):
    def _session(self):
        with mock.patch.object(web_session, "DeviceHost"):
            return web_session.OperatorSession(
                "s1", "op", web_session.MODE_LOCAL, emit=lambda m: None,
                loop=mock.Mock(), data_dir=Path(os.devnull).parent)

    def test_leaving_gateway_mode_restores_the_local_adb_server(self):
        session = self._session()
        proc = mock.Mock()
        proc.poll.return_value = None
        session.ssh_proc = proc
        session.gateway_route = True
        session.scrcpy_port = 27190
        with mock.patch.dict(os.environ, {"ADB_SERVER_SOCKET": "tcp:127.0.0.1:49300"}):
            session._leave_gateway_mode(proc)
            self.assertNotIn("ADB_SERVER_SOCKET", os.environ)
        proc.terminate.assert_called_once()
        self.assertFalse(session.gateway_route)
        self.assertIsNone(session.scrcpy_port)
        self.assertIsNone(session.ssh_proc)

    def test_a_stale_forward_does_not_tear_down_the_current_one(self):
        session = self._session()
        current, stale = mock.Mock(), mock.Mock()
        session.ssh_proc = current
        session.gateway_route = True
        session._leave_gateway_mode(stale)
        self.assertIs(session.ssh_proc, current)
        self.assertTrue(session.gateway_route)

    def test_route_text_names_the_gateway(self):
        session = self._session()
        session.target = "127.0.0.1:17002"
        session.remote_port = 17002
        session.gateway_route = True
        self.assertIn("Gateway ADB", session.route_text())
        self.assertIn("17002", session.route_text())


if __name__ == "__main__":
    unittest.main()
