#!/usr/bin/env python3
"""
Local Wi-Fi Bridge for Arduino Yule Tree Lights
-----------------------------------------------
Serves the mobile companion web app (web/) over HTTP on your local network
and relays commands between Android Chrome and a serial port (either the
BC417/HC-05 outgoing Bluetooth COM port or Arduino Uno USB COM port).

Works with standard-library Python 3.9+ on Windows (via Win32 API) with no
pip packages required, and automatically uses pyserial on macOS/Linux if installed.
"""

from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
import json
import mimetypes
import os
from pathlib import Path
import queue
import socket
import subprocess
import sys
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

try:
    import serial as pyserial  # type: ignore
    import serial.tools.list_ports as pyserial_ports  # type: ignore
except ImportError:
    pyserial = None
    pyserial_ports = None

ROOT_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT_DIR / "web"


# --- Win32 Serial fallback (zero external dependencies on Windows) ---

if sys.platform == "win32":
    import winreg

    GENERIC_READ = 0x80000000
    GENERIC_WRITE = 0x40000000
    OPEN_EXISTING = 3
    INVALID_HANDLE_VALUE = wintypes.HANDLE(-1).value
    PURGE_RXCLEAR = 0x0008
    PURGE_TXCLEAR = 0x0004

    class DCB(ctypes.Structure):
        _fields_ = [
            ("DCBlength", wintypes.DWORD),
            ("BaudRate", wintypes.DWORD),
            ("Flags", wintypes.DWORD),
            ("wReserved", wintypes.WORD),
            ("XonLim", wintypes.WORD),
            ("XoffLim", wintypes.WORD),
            ("ByteSize", ctypes.c_ubyte),
            ("Parity", ctypes.c_ubyte),
            ("StopBits", ctypes.c_ubyte),
            ("XonChar", ctypes.c_char),
            ("XoffChar", ctypes.c_char),
            ("ErrorChar", ctypes.c_char),
            ("EofChar", ctypes.c_char),
            ("EvtChar", ctypes.c_char),
            ("wReserved1", wintypes.WORD),
        ]

    class COMMTIMEOUTS(ctypes.Structure):
        _fields_ = [
            ("ReadIntervalTimeout", wintypes.DWORD),
            ("ReadTotalTimeoutMultiplier", wintypes.DWORD),
            ("ReadTotalTimeoutConstant", wintypes.DWORD),
            ("WriteTotalTimeoutMultiplier", wintypes.DWORD),
            ("WriteTotalTimeoutConstant", wintypes.DWORD),
        ]

    class COMSTAT(ctypes.Structure):
        _fields_ = [
            ("Flags", wintypes.DWORD),
            ("cbInQue", wintypes.DWORD),
            ("cbOutQue", wintypes.DWORD),
        ]

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateFileW.restype = wintypes.HANDLE
    kernel32.CreateFileW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.LPVOID,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    ]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.GetCommState.argtypes = [wintypes.HANDLE, ctypes.POINTER(DCB)]
    kernel32.SetCommState.argtypes = [wintypes.HANDLE, ctypes.POINTER(DCB)]
    kernel32.SetCommTimeouts.argtypes = [wintypes.HANDLE, ctypes.POINTER(COMMTIMEOUTS)]
    kernel32.SetupComm.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD]
    kernel32.PurgeComm.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.ClearCommError.argtypes = [
        wintypes.HANDLE,
        ctypes.POINTER(wintypes.DWORD),
        ctypes.POINTER(COMSTAT),
    ]
    kernel32.ReadFile.argtypes = [
        wintypes.HANDLE,
        wintypes.LPVOID,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
        wintypes.LPVOID,
    ]
    kernel32.WriteFile.argtypes = [
        wintypes.HANDLE,
        wintypes.LPCVOID,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
        wintypes.LPVOID,
    ]

    class Win32Serial:
        def __init__(self, port: str, baudrate: int = 9600) -> None:
            dev = port if port.startswith(r"\\.") else rf"\\.\{port}"
            handle = kernel32.CreateFileW(
                dev,
                GENERIC_READ | GENERIC_WRITE,
                0,
                None,
                OPEN_EXISTING,
                0,
                None,
            )
            if handle == INVALID_HANDLE_VALUE:
                err = ctypes.get_last_error()
                raise OSError(err, f"Cannot open {port}: {ctypes.FormatError(err)}")
            self.handle = handle
            try:
                kernel32.SetupComm(self.handle, 4096, 4096)
                dcb = DCB()
                dcb.DCBlength = ctypes.sizeof(DCB)
                if not kernel32.GetCommState(self.handle, ctypes.byref(dcb)):
                    raise ctypes.WinError(ctypes.get_last_error())
                dcb.BaudRate = baudrate
                dcb.ByteSize = 8
                dcb.Parity = 0
                dcb.StopBits = 0
                # fBinary=1, fDtrControl=1 (ENABLE), fRtsControl=1 (ENABLE), no flow control
                dcb.Flags = (1 << 0) | (1 << 4) | (1 << 12)
                if not kernel32.SetCommState(self.handle, ctypes.byref(dcb)):
                    raise ctypes.WinError(ctypes.get_last_error())

                timeouts = COMMTIMEOUTS(20, 0, 50, 10, 500)
                if not kernel32.SetCommTimeouts(self.handle, ctypes.byref(timeouts)):
                    raise ctypes.WinError(ctypes.get_last_error())

                kernel32.PurgeComm(self.handle, PURGE_RXCLEAR | PURGE_TXCLEAR)
            except Exception:
                self.close()
                raise

        def in_waiting(self) -> int:
            errors = wintypes.DWORD(0)
            stat = COMSTAT()
            if not kernel32.ClearCommError(
                self.handle, ctypes.byref(errors), ctypes.byref(stat)
            ):
                raise ctypes.WinError(ctypes.get_last_error())
            return int(stat.cbInQue)

        def read_available(self) -> bytes:
            waiting = self.in_waiting()
            if waiting <= 0:
                return b""
            to_read = min(waiting, 1024)
            buf = ctypes.create_string_buffer(to_read)
            read_count = wintypes.DWORD(0)
            if not kernel32.ReadFile(
                self.handle, buf, to_read, ctypes.byref(read_count), None
            ):
                raise ctypes.WinError(ctypes.get_last_error())
            return buf.raw[: read_count.value]

        def write(self, data: bytes) -> int:
            written = wintypes.DWORD(0)
            if not kernel32.WriteFile(
                self.handle, data, len(data), ctypes.byref(written), None
            ):
                raise ctypes.WinError(ctypes.get_last_error())
            return int(written.value)

        def close(self) -> None:
            if self.handle and self.handle != INVALID_HANDLE_VALUE:
                kernel32.CloseHandle(self.handle)
                self.handle = None


def list_serial_ports() -> list[dict[str, str]]:
    if pyserial_ports is not None:
        return [
            {"port": p.device, "label": p.description or p.device}
            for p in pyserial_ports.comports()
        ]

    if sys.platform != "win32":
        return []

    friendly: dict[str, str] = {}
    try:
        ps = subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-Command",
                "Get-CimInstance Win32_SerialPort | ForEach-Object { \"$($_.DeviceID)|$($_.Name)\" }",
            ],
            capture_output=True,
            text=True,
            timeout=3,
        )
        if ps.returncode == 0:
            for line in ps.stdout.splitlines():
                if "|" in line:
                    dev, name = line.split("|", 1)
                    friendly[dev.strip()] = name.strip()
    except Exception:
        pass

    ports: list[dict[str, str]] = []
    try:
        with winreg.OpenKey(
            winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DEVICEMAP\SERIALCOMM"
        ) as key:
            idx = 0
            while True:
                try:
                    reg_name, port_name, _ = winreg.EnumValue(key, idx)
                    idx += 1
                    label = friendly.get(port_name)
                    if not label:
                        label = "Bluetooth Serial" if "Bth" in reg_name else reg_name
                    ports.append({"port": port_name, "label": label})
                except OSError:
                    break
    except OSError:
        pass

    ports.sort(key=lambda item: (0 if "Arduino" in item["label"] else 1, item["port"]))
    return ports


class SerialBridge:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.conn = None
        self.port_name: str | None = None
        self.last_line: str = ""
        self.subscribers: list[queue.Queue[dict]] = []
        self.sub_lock = threading.Lock()
        self._stop = threading.Event()
        self._reader_thread = threading.Thread(target=self._poll_loop, daemon=True)
        self._reader_thread.start()

    def subscribe(self) -> queue.Queue[dict]:
        q: queue.Queue[dict] = queue.Queue(maxsize=64)
        with self.sub_lock:
            self.subscribers.append(q)
        return q

    def unsubscribe(self, q: queue.Queue[dict]) -> None:
        with self.sub_lock:
            if q in self.subscribers:
                self.subscribers.remove(q)

    def broadcast(self, payload: dict) -> None:
        with self.sub_lock:
            for q in list(self.subscribers):
                try:
                    q.put_nowait(payload)
                except queue.Full:
                    pass

    def status_dict(self) -> dict:
        with self.lock:
            return {
                "connected": self.conn is not None,
                "port": self.port_name,
                "lastLine": self.last_line,
            }

    def connect(self, port: str, baudrate: int = 9600) -> dict:
        self.disconnect()
        if pyserial is not None:
            new_conn = pyserial.Serial(port, baudrate=baudrate, timeout=0.05)
        elif sys.platform == "win32":
            new_conn = Win32Serial(port, baudrate=baudrate)
        else:
            raise RuntimeError("Install pyserial on non-Windows platforms: pip install pyserial")

        with self.lock:
            self.conn = new_conn
            self.port_name = port
            self.last_line = ""

        # Arduino Uno resets over USB DTR; wait briefly and request current state
        time.sleep(1.8 if "COM" in port else 0.3)
        try:
            self.send_cmd("STATUS")
        except Exception:
            pass

        st = self.status_dict()
        self.broadcast({"status": st})
        return st

    def disconnect(self) -> None:
        with self.lock:
            if self.conn is not None:
                try:
                    self.conn.close()
                except Exception:
                    pass
                self.conn = None
                self.port_name = None
        self.broadcast({"status": self.status_dict()})

    def send_cmd(self, cmd: str) -> None:
        payload = (cmd.strip() + "\n").encode("ascii", errors="ignore")
        with self.lock:
            if self.conn is None:
                raise RuntimeError("Not connected to any COM port.")
            self.conn.write(payload)

    def _poll_loop(self) -> None:
        buf = ""
        while not self._stop.is_set():
            chunk = b""
            with self.lock:
                if self.conn is not None:
                    try:
                        if pyserial is not None:
                            waiting = self.conn.in_waiting
                            if waiting:
                                chunk = self.conn.read(waiting)
                        else:
                            chunk = self.conn.read_available()
                    except Exception:
                        try:
                            self.conn.close()
                        except Exception:
                            pass
                        self.conn = None
                        self.port_name = None
                        self.broadcast({"status": {"connected": False, "port": None}})
            if chunk:
                buf += chunk.decode("utf-8", errors="ignore")
                while "\n" in buf:
                    line, buf = buf.split("\n", 1)
                    line = line.strip()
                    if line:
                        with self.lock:
                            self.last_line = line
                        self.broadcast({"line": line})
            else:
                time.sleep(0.025)


BRIDGE = SerialBridge()


class BridgeHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:
        # Keep console output clean and readable
        pass

    def _send_json(self, code: int, data: dict) -> None:
        body = json.dumps(data).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]

        if path == "/api/ports":
            st = BRIDGE.status_dict()
            self._send_json(
                HTTPStatus.OK,
                {
                    "ports": list_serial_ports(),
                    "connected": st["connected"],
                    "connectedPort": st["port"],
                    "lastLine": st["lastLine"],
                },
            )
            return

        if path == "/api/status":
            self._send_json(HTTPStatus.OK, BRIDGE.status_dict())
            return

        if path == "/api/events":
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.end_headers()

            q = BRIDGE.subscribe()
            try:
                init_msg = json.dumps({"status": BRIDGE.status_dict()})
                self.wfile.write(f"data: {init_msg}\n\n".encode("utf-8"))
                self.wfile.flush()
                while True:
                    try:
                        item = q.get(timeout=15)
                        msg = json.dumps(item)
                        self.wfile.write(f"data: {msg}\n\n".encode("utf-8"))
                    except queue.Empty:
                        self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                BRIDGE.unsubscribe(q)
            return

        # Serve static files from web/
        rel = "index.html" if path == "/" else path.lstrip("/")
        target = (WEB_DIR / rel).resolve()
        if not str(target).startswith(str(WEB_DIR.resolve())) or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "Not found")
            return

        mime, _ = mimetypes.guess_type(str(target))
        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        try:
            body = self._read_json()
        except Exception:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON body"})
            return

        if path == "/api/connect":
            port = str(body.get("port", "")).strip()
            if not port:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Missing COM port"})
                return
            try:
                st = BRIDGE.connect(port)
                self._send_json(HTTPStatus.OK, st)
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if path == "/api/disconnect":
            BRIDGE.disconnect()
            self._send_json(HTTPStatus.OK, BRIDGE.status_dict())
            return

        if path == "/api/cmd":
            cmd = str(body.get("cmd", "")).strip()
            if not cmd:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Empty command"})
                return
            try:
                BRIDGE.send_cmd(cmd)
                self._send_json(HTTPStatus.OK, {"ok": True})
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Unknown endpoint")


def get_lan_ips() -> list[str]:
    ips: set[str] = set()
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            ips.add(s.getsockname()[0])
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            addr = info[4][0]
            if not addr.startswith("127."):
                ips.add(addr)
    except OSError:
        pass
    return sorted(ips)


def main() -> None:
    parser = argparse.ArgumentParser(description="Yule Tree Lights Wi-Fi Bridge")
    parser.add_argument("--host", default="0.0.0.0", help="Bind address (default 0.0.0.0)")
    parser.add_argument("--port", type=int, default=8765, help="HTTP port (default 8765)")
    parser.add_argument("--serial", default="", help="Optional COM port to auto-connect")
    args = parser.parse_args()

    if args.serial:
        try:
            BRIDGE.connect(args.serial)
            print(f"[Bridge] Auto-connected to {args.serial}")
        except Exception as exc:
            print(f"[Bridge] Could not auto-connect to {args.serial}: {exc}")

    server = ThreadingHTTPServer((args.host, args.port), BridgeHandler)
    print("\n=== Yule Tree Lights Bridge Running ===")
    print(f"Local PC URL:   http://localhost:{args.port}")
    for ip in get_lan_ips():
        print(f"Android Chrome: http://{ip}:{args.port}")
    print("\nDetected Serial Ports:")
    for p in list_serial_ports():
        print(f"  - {p['port']}: {p['label']}")
    print("\nPress Ctrl+C to stop.\n")

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
    finally:
        BRIDGE.disconnect()
        server.server_close()


if __name__ == "__main__":
    main()
