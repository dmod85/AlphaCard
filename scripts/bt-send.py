#!/usr/bin/env python3
"""
bt-send.py <mac> <channel>
Reads binary data from stdin and sends it directly to a Bluetooth RFCOMM device.
Works as a regular user — no rfcomm device file or root required.

Connection failures (e.g. Errno 112 Host is down / Errno 110 Timeout) are
retried up to MAX_CONNECT_ATTEMPTS times before giving up, and the data is sent
in 4 KB chunks so the RFCOMM buffer does not choke.

Before closing, the socket is half-closed for writing (shutdown SHUT_WR) and we
wait a short drain time, so bytes still queued in the Bluetooth stack are not
cut off by an immediate close. The drain is LABEL_BT_DRAIN_MS milliseconds
(default 2500, the Pi's POST_SEND_FLUSH_SEC of 2.5 s; 0 = no drain). The socket
is closed exactly once (finish_send closes it; the finally block in main only
closes it if it is still open). Exit codes: 0 = sent, 1 = error.
"""
import os
import socket
import sys
import time

MAX_CONNECT_ATTEMPTS = 4
CONNECT_TIMEOUT_SEC = 15
SEND_TIMEOUT_SEC = 60
CHUNK_SIZE = 4096
DEFAULT_DRAIN_MS = 2500


def drain_ms():
    raw = os.environ.get("LABEL_BT_DRAIN_MS", "").strip()
    if not raw:
        return DEFAULT_DRAIN_MS
    try:
        value = float(raw)
    except ValueError:
        return DEFAULT_DRAIN_MS
    if value < 0 or value != value:  # negative or NaN
        return DEFAULT_DRAIN_MS
    return value


def close_quietly(sock):
    """Close a socket, ignoring errors. Safe to call more than once."""
    if sock is None:
        return
    try:
        sock.close()
    except Exception:
        pass


def finish_send(sock):
    """Half-close the write side, let queued bytes drain, then close."""
    try:
        sock.shutdown(socket.SHUT_WR)
    except OSError:
        # Some Bluetooth stacks reject a half-close; still drain before close.
        pass
    wait_ms = drain_ms()
    if wait_ms > 0:
        time.sleep(wait_ms / 1000.0)
    close_quietly(sock)


def connect_with_retry(mac, channel):
    last_err = None
    for attempt in range(1, MAX_CONNECT_ATTEMPTS + 1):
        sock = socket.socket(socket.AF_BLUETOOTH, socket.SOCK_STREAM, socket.BTPROTO_RFCOMM)
        try:
            sock.settimeout(CONNECT_TIMEOUT_SEC)
            sock.connect((mac, channel))
            return sock
        except OSError as e:
            last_err = e
            close_quietly(sock)
            print(
                f"BT connect attempt {attempt}/{MAX_CONNECT_ATTEMPTS} failed: {e}",
                file=sys.stderr,
            )
            if attempt < MAX_CONNECT_ATTEMPTS:
                time.sleep(attempt * 3)
    raise last_err


def send_chunked(sock, data):
    # Send in 4 KB chunks so the RFCOMM buffer does not choke
    view = memoryview(data)
    for offset in range(0, len(data), CHUNK_SIZE):
        sock.sendall(view[offset:offset + CHUNK_SIZE])


def main():
    if len(sys.argv) < 3:
        print("Usage: bt-send.py <mac> <channel>", file=sys.stderr)
        sys.exit(1)

    mac = sys.argv[1]
    channel = int(sys.argv[2])
    data = sys.stdin.buffer.read()

    sock = None
    try:
        sock = connect_with_retry(mac, channel)
        sock.settimeout(SEND_TIMEOUT_SEC)
        send_chunked(sock, data)
        # Let the printer finish draining the RFCOMM buffer before tearing down the link
        finish_send(sock)
        sock = None  # closed by finish_send
        print(f"Sent {len(data)} bytes to {mac} channel {channel}", file=sys.stderr)
    except Exception as e:
        print(f"BT send error: {e}", file=sys.stderr)
        sys.exit(1)
    finally:
        close_quietly(sock)


if __name__ == '__main__':
    main()
