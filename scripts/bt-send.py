#!/usr/bin/env python3
"""
bt-send.py <mac> <channel>
Reads binary data from stdin and sends it directly to a Bluetooth RFCOMM device.
Works as a regular user — no rfcomm device file or root required.

Before closing, the socket is half-closed for writing (shutdown SHUT_WR) and we
wait a short drain time, so bytes still queued in the Bluetooth stack are not
cut off by an immediate close. The drain is LABEL_BT_DRAIN_MS milliseconds
(default 1500, 0 = no drain). Exit codes are unchanged: 0 = sent, 1 = error.
"""
import os
import socket
import sys
import time

DEFAULT_DRAIN_MS = 1500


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
    sock.close()

def main():
    if len(sys.argv) < 3:
        print("Usage: bt-send.py <mac> <channel>", file=sys.stderr)
        sys.exit(1)

    mac = sys.argv[1]
    channel = int(sys.argv[2])
    data = sys.stdin.buffer.read()

    try:
        sock = socket.socket(socket.AF_BLUETOOTH, socket.SOCK_STREAM, socket.BTPROTO_RFCOMM)
        sock.settimeout(60)
        sock.connect((mac, channel))
        sock.sendall(data)
        finish_send(sock)
        print(f"Sent {len(data)} bytes to {mac} channel {channel}", file=sys.stderr)
    except Exception as e:
        print(f"BT send error: {e}", file=sys.stderr)
        sys.exit(1)

if __name__ == '__main__':
    main()
