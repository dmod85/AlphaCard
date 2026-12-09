#!/usr/bin/env python3
"""
Unit tests for scripts/bt-send.py (connect retries, chunked send, drain before
close, exit codes). socket and time are monkeypatched, so no Bluetooth is used.

  python3 scripts/bt-send.test.py
"""
import contextlib
import errno
import importlib.util
import io
import os
import socket
import sys
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("bt_send", os.path.join(HERE, "bt-send.py"))
bt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bt)

MAC = "28:D4:1E:54:3B:D7"


class FakeSocket:
    def __init__(self, events, connect_errors):
        self.events = events
        self.connect_errors = connect_errors
        self.sent = []
        self.closed = 0

    def settimeout(self, t):
        self.events.append(("settimeout", t))

    def connect(self, addr):
        self.events.append(("connect", addr))
        if self.connect_errors:
            err = self.connect_errors.pop(0)
            if err is not None:
                raise err

    def sendall(self, data):
        self.sent.append(bytes(data))
        self.events.append(("send", len(data)))

    def shutdown(self, how):
        self.events.append(("shutdown", how))

    def close(self):
        self.closed += 1
        self.events.append(("close",))


class Harness(unittest.TestCase):
    def setUp(self):
        self.events = []
        self.sockets = []
        self.connect_errors = []
        self.sleeps = []
        env = mock.patch.dict(os.environ, {}, clear=False)
        env.start()
        os.environ.pop("LABEL_BT_DRAIN_MS", None)
        self.addCleanup(env.stop)

        def make_socket(*args):
            s = FakeSocket(self.events, self.connect_errors)
            self.sockets.append(s)
            return s

        p1 = mock.patch.object(bt.socket, "socket", side_effect=make_socket)
        p2 = mock.patch.object(bt.time, "sleep", side_effect=lambda s: self.sleeps.append(s) or self.events.append(("sleep", s)))
        p1.start(); p2.start()
        self.addCleanup(p1.stop)
        self.addCleanup(p2.stop)

    def run_main(self, data=b"x" * 10000, argv=("bt-send.py", MAC, "1")):
        stdin = mock.Mock()
        stdin.buffer = io.BytesIO(data)
        err = io.StringIO()
        code = 0
        with mock.patch.object(sys, "argv", list(argv)), \
                mock.patch.object(sys, "stdin", stdin), \
                contextlib.redirect_stderr(err):
            try:
                bt.main()
            except SystemExit as e:
                code = e.code
        return code, err.getvalue()


class ConnectRetry(Harness):
    def test_retries_host_down_then_connects(self):
        self.connect_errors = [OSError(errno.EHOSTDOWN, "Host is down"), OSError(errno.ETIMEDOUT, "timed out")]
        sock = bt.connect_with_retry(MAC, 1)
        self.assertIs(sock, self.sockets[2])
        self.assertEqual(len(self.sockets), 3)
        self.assertEqual(self.sleeps, [3, 6])  # attempt * 3 between attempts
        self.assertEqual(self.sockets[0].closed, 1)
        self.assertEqual(self.sockets[1].closed, 1)
        self.assertEqual(self.sockets[2].closed, 0)

    def test_gives_up_after_4_attempts_and_raises_last_error(self):
        self.connect_errors = [OSError(errno.EHOSTDOWN, "Host is down")] * 4
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaises(OSError) as ctx:
            bt.connect_with_retry(MAC, 1)
        self.assertEqual(ctx.exception.errno, errno.EHOSTDOWN)
        self.assertEqual(len(self.sockets), 4)
        self.assertEqual(self.sleeps, [3, 6, 9])  # no sleep after the last attempt
        lines = err.getvalue().strip().splitlines()
        self.assertEqual(lines[0], "BT connect attempt 1/4 failed: [Errno 112] Host is down")
        self.assertEqual(lines[-1], "BT connect attempt 4/4 failed: [Errno 112] Host is down")
        self.assertTrue(all(s.closed == 1 for s in self.sockets))

    def test_connect_timeout_is_15s(self):
        bt.connect_with_retry(MAC, 1)
        self.assertIn(("settimeout", 15), self.events)


class ChunkedSendAndDrain(Harness):
    def test_sends_in_4kb_chunks_then_shutdown_drain_close_once(self):
        data = bytes(range(256)) * 40  # 10240 bytes -> 4096 + 4096 + 2048
        code, err = self.run_main(data)
        self.assertEqual(code, 0)
        sock = self.sockets[0]
        self.assertEqual([len(c) for c in sock.sent], [4096, 4096, 2048])
        self.assertEqual(b"".join(sock.sent), data)
        names = [e[0] for e in self.events]
        # order: sends ... shutdown, drain sleep 2.5 s, close
        self.assertEqual(names[-3:], ["shutdown", "sleep", "close"])
        self.assertEqual(self.events[-3], ("shutdown", socket.SHUT_WR))
        self.assertEqual(self.sleeps, [2.5])
        self.assertEqual(sock.closed, 1, "closed exactly once (finally must not close again)")
        self.assertIn(("settimeout", 60), self.events)
        self.assertIn(f"Sent {len(data)} bytes to {MAC} channel 1", err)

    def test_drain_env_zero_disables_and_custom_value(self):
        os.environ["LABEL_BT_DRAIN_MS"] = "0"
        self.run_main(b"abc")
        self.assertEqual(self.sleeps, [])
        self.sleeps.clear()
        os.environ["LABEL_BT_DRAIN_MS"] = "1000"
        self.run_main(b"abc")
        self.assertEqual(self.sleeps, [1.0])

    def test_drain_default_and_junk(self):
        for raw, exp in [(None, 2500), ("", 2500), ("junk", 2500), ("-5", 2500), ("0", 0), ("4000", 4000)]:
            if raw is None:
                os.environ.pop("LABEL_BT_DRAIN_MS", None)
            else:
                os.environ["LABEL_BT_DRAIN_MS"] = raw
            self.assertEqual(bt.drain_ms(), exp, repr(raw))

    def test_shutdown_oserror_is_ignored_and_drain_still_runs(self):
        code_holder = {}
        orig = FakeSocket.shutdown

        def bad_shutdown(self_, how):
            self_.events.append(("shutdown-failed",))
            raise OSError(errno.ENOTCONN, "Transport endpoint is not connected")

        with mock.patch.object(FakeSocket, "shutdown", bad_shutdown):
            code, err = self.run_main(b"abc")
        self.assertEqual(code, 0)
        self.assertEqual(self.sleeps, [2.5])
        self.assertEqual(self.sockets[0].closed, 1)
        self.assertNotIn("BT send error", err)
        FakeSocket.shutdown = orig


class Failures(Harness):
    def test_all_connect_attempts_fail_exit_1_with_final_bt_send_error(self):
        self.connect_errors = [OSError(errno.EHOSTDOWN, "Host is down")] * 4
        code, err = self.run_main(b"abc")
        self.assertEqual(code, 1)
        lines = err.strip().splitlines()
        self.assertEqual(sum(l.startswith("BT connect attempt") for l in lines), 4)
        self.assertEqual(lines[-1], "BT send error: [Errno 112] Host is down")
        self.assertTrue(all(s.closed == 1 for s in self.sockets))
        self.assertEqual(self.sleeps, [3, 6, 9])  # no drain after a failed connect

    def test_send_failure_exit_1_closes_socket_without_drain(self):
        def boom(self_, data):
            raise OSError(errno.ETIMEDOUT, "timed out")

        with mock.patch.object(FakeSocket, "sendall", boom):
            code, err = self.run_main(b"abc")
        self.assertEqual(code, 1)
        self.assertIn("BT send error: [Errno 110] timed out", err)
        self.assertEqual(self.sockets[0].closed, 1)
        self.assertEqual(self.sleeps, [])

    def test_usage_error_exit_1(self):
        code, err = self.run_main(argv=("bt-send.py",))
        self.assertEqual(code, 1)
        self.assertIn("Usage:", err)


if __name__ == "__main__":
    unittest.main(verbosity=2)
