"""scrcpy 4.1 wire format, checked against scrcpy's own test vectors
(app/tests/test_control_msg_serialize.c at tag v4.1)."""

from pathlib import Path
import struct
import sys
import unittest

WEB = Path(__file__).resolve().parents[1] / "web"
if str(WEB) not in sys.path:
    sys.path.insert(0, str(WEB))

import scrcpy_proto as p


class ControlSerializeTests(unittest.TestCase):
    def test_inject_keycode_matches_upstream_vector(self):
        self.assertEqual(
            p.inject_keycode(p.KEY_ACTION_UP, 66, repeat=5, metastate=0x41),
            bytes([0, 0x01, 0, 0, 0, 0x42, 0, 0, 0, 0x05, 0, 0, 0, 0x41]))

    def test_inject_text_matches_upstream_vector(self):
        self.assertEqual(
            p.inject_text("hello, world!"),
            bytes([1, 0, 0, 0, 0x0D]) + b"hello, world!")

    def test_inject_text_is_capped_at_300_bytes(self):
        message = p.inject_text("a" * 400)
        self.assertEqual(message[1:5], bytes([0, 0, 0x01, 0x2C]))
        self.assertEqual(len(message), 5 + 300)

    def test_inject_text_never_splits_a_character(self):
        message = p.inject_text("é" * 200)          # 2 bytes each
        length = struct.unpack(">I", message[1:5])[0]
        self.assertEqual(length, 300)
        message[5:].decode("utf-8")                  # must not raise
        message = p.inject_text("a" + "€" * 150)     # 1 + 3*n bytes
        message[5:].decode("utf-8")

    def test_inject_touch_matches_upstream_vector(self):
        self.assertEqual(
            p.inject_touch(p.MOTION_ACTION_DOWN, 0x1234567887654321, 100, 200,
                           1080, 1920, pressure=1.0,
                           action_button=p.BUTTON_PRIMARY, buttons=p.BUTTON_PRIMARY),
            bytes([2, 0x00,
                   0x12, 0x34, 0x56, 0x78, 0x87, 0x65, 0x43, 0x21,
                   0, 0, 0, 0x64, 0, 0, 0, 0xC8,
                   0x04, 0x38, 0x07, 0x80,
                   0xFF, 0xFF,
                   0, 0, 0, 0x01,
                   0, 0, 0, 0x01]))

    def test_touch_with_mouse_pointer_id(self):
        message = p.inject_touch(p.MOTION_ACTION_UP, p.POINTER_ID_MOUSE, 1, 2, 3, 4,
                                 pressure=0.0)
        self.assertEqual(message[2:10], b"\xff" * 8)
        self.assertEqual(message[22:24], b"\x00\x00")
        self.assertEqual(len(message), 32)

    def test_inject_scroll_matches_upstream_vector(self):
        self.assertEqual(
            p.inject_scroll(260, 1026, 1080, 1920, 16, -16, buttons=1),
            bytes([3,
                   0, 0, 0x01, 0x04, 0, 0, 0x04, 0x02,
                   0x04, 0x38, 0x07, 0x80,
                   0x7F, 0xFF,
                   0x80, 0x00,
                   0, 0, 0, 0x01]))

    def test_scroll_is_clamped(self):
        self.assertEqual(p.inject_scroll(0, 0, 1, 1, 99, -99)[13:17],
                         bytes([0x7F, 0xFF, 0x80, 0x00]))

    def test_back_or_screen_on_and_simple_messages(self):
        self.assertEqual(p.back_or_screen_on(p.KEY_ACTION_UP), bytes([4, 1]))
        self.assertEqual(p.simple(p.MSG_EXPAND_NOTIFICATION_PANEL), bytes([5]))
        self.assertEqual(p.simple(p.MSG_ROTATE_DEVICE), bytes([11]))
        self.assertEqual(p.set_display_power(False), bytes([10, 0]))
        self.assertEqual(p.get_clipboard(1), bytes([8, 1]))

    def test_set_clipboard_layout(self):
        message = p.set_clipboard(0x0102030405060708, "hi", paste=True)
        self.assertEqual(message, bytes([9, 1, 2, 3, 4, 5, 6, 7, 8, 1, 0, 0, 0, 2]) + b"hi")


class StreamParseTests(unittest.TestCase):
    def test_session_packet(self):
        header = bytes([0x80, 0, 0, 1]) + struct.pack(">II", 1920, 1080)
        self.assertTrue(p.is_session(header))
        session = p.parse_session(header)
        self.assertEqual((session.width, session.height, session.client_resized),
                         (1920, 1080, True))

    def test_session_with_zero_size_is_rejected(self):
        with self.assertRaises(p.ProtocolError):
            p.parse_session(bytes([0x80, 0, 0, 0]) + struct.pack(">II", 0, 1080))

    def test_media_header_flags_and_pts(self):
        pts = 123_456_789
        header = struct.pack(">QI", (1 << 61) | pts, 4096)
        media = p.parse_media_header(header)
        self.assertFalse(p.is_session(header))
        self.assertEqual((media.pts, media.config, media.key_frame, media.size),
                         (pts, False, True, 4096))

    def test_config_packet_has_no_pts(self):
        media = p.parse_media_header(struct.pack(">QI", 1 << 62, 30))
        self.assertTrue(media.config)
        self.assertIsNone(media.pts)

    def test_media_parser_refuses_a_session_header(self):
        with self.assertRaises(p.ProtocolError):
            p.parse_media_header(bytes([0x80]) + bytes(11))

    def test_device_name_and_codec(self):
        self.assertEqual(p.parse_device_name(b"H96_Max_M9" + bytes(54)), "H96_Max_M9")
        self.assertEqual(p.parse_codec_id(struct.pack(">I", p.CODEC_H264)), p.CODEC_H264)
        self.assertEqual(p.CODEC_NAMES[p.CODEC_OPUS], "opus")
        with self.assertRaises(p.ProtocolError):
            p.parse_device_name(b"short")


class DeviceMessageTests(unittest.TestCase):
    def test_partial_messages_wait_for_the_rest(self):
        buffer = bytearray([0, 0, 0, 0, 5]) + b"hel"
        self.assertEqual(p.parse_device_messages(buffer), [])
        buffer += b"lo" + bytes([1]) + struct.pack(">Q", 7) + bytes([2, 0, 1, 0, 2, 9, 9])
        messages = p.parse_device_messages(buffer)
        self.assertEqual([(m.type, m.text, m.sequence) for m in messages],
                         [(0, "hello", 0), (1, "", 7)])
        self.assertEqual(buffer, bytearray())

    def test_unknown_message_is_an_error(self):
        with self.assertRaises(p.ProtocolError):
            p.parse_device_messages(bytearray([77]))


class ServerCommandTests(unittest.TestCase):
    def test_command_pins_the_version_and_forward_tunnel(self):
        command = p.server_command(0x1A2B3C, p.StreamOptions(max_size=1280, max_fps=30))
        self.assertEqual(command[:5], [
            "CLASSPATH=/data/local/tmp/scrcpy-server.jar", "app_process", "/",
            "com.genymobile.scrcpy.Server", "4.1"])
        self.assertIn("scid=001a2b3c", command)
        self.assertIn("tunnel_forward=true", command)
        self.assertIn("max_size=1280", command)
        self.assertIn("audio_source=output", command)   # never the microphone
        self.assertEqual(p.socket_name(0x1A2B3C), "scrcpy_001a2b3c")

    def test_native_size_and_no_audio(self):
        options = p.StreamOptions(max_size=0, audio=False)
        command = p.server_command(1, options)
        self.assertFalse(any(arg.startswith("max_size=") for arg in command))
        self.assertIn("audio=false", command)
        self.assertEqual(p.socket_order(options), ["video", "control"])
        self.assertEqual(p.socket_order(p.StreamOptions()), ["video", "audio", "control"])

    def test_scid_is_31_bit(self):
        for _ in range(200):
            self.assertTrue(0 < p.new_scid() < (1 << 31))


if __name__ == "__main__":
    unittest.main()
