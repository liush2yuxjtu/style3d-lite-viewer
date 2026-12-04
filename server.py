#!/usr/bin/env python3
"""
Style3D Lite Viewer — hardened, ultra-light local HTTP server (Python 3 stdlib only).

Security & resource model:
- Loopback-only binding (127.0.0.1, localhost, ::1) with exact Host & Origin checks.
- Per-launch session token injected into index.html and required on all /api/* routes.
- Zero default filesystem scanning; files come only from explicit CLI args, explicit
  --scan <dir>, or user drag-and-drop/file picker uploads.
- Isolated worker subprocesses for garment, avatar, and texture extraction with
  concurrency semaphore, timeout, and output byte caps so server RSS stays bounded.
- Atomic ref-counted upload replacement + byte-bounded LRU cache + texture whitelist.
"""

import argparse
import atexit
import errno
import gc
import hashlib
import json
import os
import secrets
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import webbrowser
from collections import OrderedDict
from dataclasses import dataclass, field
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Dict, List, Optional, Set, Tuple

APP_ROOT = Path(__file__).resolve().parent
PUBLIC_DIR = APP_ROOT / "public"
VENDOR_DIR = APP_ROOT / "vendor"
PARSER_SCRIPT = str(APP_ROOT / "sproj_parser.py")

MAX_UPLOAD_BYTES = 256 * 1024 * 1024
MAX_WORKER_STDOUT_BYTES = 64 * 1024 * 1024
WORKER_TIMEOUT_S = 20
SOCKET_TIMEOUT_S = 15
BUNDLE_CACHE_MAX_ENTRIES = 4
BUNDLE_CACHE_MAX_BYTES = 32 * 1024 * 1024

LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}

# Fixed static allowlist (closes path-traversal & directory-swap windows)
STATIC_ALLOWLIST: Dict[str, Tuple[Path, str, str]] = {
    "/style.css": (PUBLIC_DIR / "style.css", "text/css; charset=utf-8", "no-store"),
    "/viewer.js": (PUBLIC_DIR / "viewer.js", "application/javascript; charset=utf-8", "no-store"),
    "/vendor/three.module.min.js": (VENDOR_DIR / "three.module.min.js", "application/javascript; charset=utf-8", "public, max-age=86400"),
    "/vendor/OrbitControls.js": (VENDOR_DIR / "OrbitControls.js", "application/javascript; charset=utf-8", "public, max-age=86400"),
    "/vendor/GLTFLoader.js": (VENDOR_DIR / "GLTFLoader.js", "application/javascript; charset=utf-8", "public, max-age=86400"),
    "/vendor/OBJLoader.js": (VENDOR_DIR / "OBJLoader.js", "application/javascript; charset=utf-8", "public, max-age=86400"),
    "/vendor/GLTFExporter.js": (VENDOR_DIR / "GLTFExporter.js", "application/javascript; charset=utf-8", "public, max-age=86400"),
    "/vendor/BufferGeometryUtils.js": (VENDOR_DIR / "BufferGeometryUtils.js", "application/javascript; charset=utf-8", "public, max-age=86400"),
    "/vendor/draco/draco_wasm_wrapper.js": (VENDOR_DIR / "draco" / "draco_wasm_wrapper.js", "application/javascript; charset=utf-8", "public, max-age=86400"),
    "/vendor/draco/draco_decoder.wasm": (VENDOR_DIR / "draco" / "draco_decoder.wasm", "application/wasm", "public, max-age=86400"),
}

CSP_HEADER = (
    "default-src 'self'; "
    "img-src 'self' data: blob:; "
    "style-src 'self' 'unsafe-inline'; "
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; "
    "connect-src 'self' blob:; "
    "object-src 'none'; "
    "base-uri 'none'; "
    "frame-ancestors 'none'"
)


def get_process_rss_mb() -> Optional[float]:
    """Return current server process RSS in MB, or None if unavailable on this OS."""
    if sys.platform.startswith("linux"):
        try:
            with open(f"/proc/{os.getpid()}/status", "r", encoding="utf-8") as fp:
                for line in fp:
                    if line.startswith("VmRSS:"):
                        return round(int(line.split()[1]) / 1024.0, 1)
        except Exception:
            pass
    try:
        out = subprocess.check_output(["ps", "-o", "rss=", "-p", str(os.getpid())], text=True, timeout=2).strip()
        if out.isdigit():
            return round(int(out) / 1024.0, 1)
    except Exception:
        pass
    return None


class BundleLRU:
    """Byte- and entry-bounded LRU cache with in-flight parse deduplication."""

    def __init__(self, max_entries: int = BUNDLE_CACHE_MAX_ENTRIES, max_bytes: int = BUNDLE_CACHE_MAX_BYTES) -> None:
        self._lock = threading.Lock()
        self._max_entries = max_entries
        self._max_bytes = max_bytes
        self._total_bytes = 0
        self._cache: "OrderedDict[Tuple[str, int, int, str], bytes]" = OrderedDict()
        self._inflight: Dict[Tuple[str, int, int, str], threading.Event] = {}

    def get(self, key: Tuple[str, int, int, str]) -> Optional[bytes]:
        with self._lock:
            val = self._cache.get(key)
            if val is not None:
                self._cache.move_to_end(key)
            return val

    def put(self, key: Tuple[str, int, int, str], data: bytes) -> None:
        if len(data) > self._max_bytes:
            return
        with self._lock:
            if key in self._cache:
                self._total_bytes -= len(self._cache.pop(key))
            self._cache[key] = data
            self._total_bytes += len(data)
            self._cache.move_to_end(key)
            while len(self._cache) > self._max_entries or self._total_bytes > self._max_bytes:
                _, evicted = self._cache.popitem(last=False)
                self._total_bytes -= len(evicted)

    def acquire_inflight(self, key: Tuple[str, int, int, str]) -> Tuple[bool, threading.Event]:
        with self._lock:
            ev = self._inflight.get(key)
            if ev is not None:
                return False, ev
            ev = threading.Event()
            self._inflight[key] = ev
            return True, ev

    def release_inflight(self, key: Tuple[str, int, int, str]) -> None:
        with self._lock:
            ev = self._inflight.pop(key, None)
            if ev is not None:
                ev.set()


BUNDLE_CACHE = BundleLRU()
WORKER_SEMAPHORE = threading.Semaphore(2)


def _exec_worker_bounded(cmd: List[str], max_stdout: int = MAX_WORKER_STDOUT_BYTES) -> bytes:
    """Run an isolated parser worker with concurrency cap, timeout, and bounded stdout."""
    with WORKER_SEMAPHORE:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        assert proc.stdout is not None and proc.stderr is not None
        chunks: List[bytes] = []
        total = 0
        deadline = time.monotonic() + WORKER_TIMEOUT_S
        try:
            while True:
                if time.monotonic() > deadline:
                    proc.kill()
                    raise TimeoutError("Parser worker timed out")
                chunk = proc.stdout.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_stdout:
                    proc.kill()
                    raise ValueError("Parser output exceeds maximum size")
                chunks.append(chunk)
            ret = proc.wait(timeout=max(0.5, deadline - time.monotonic()))
            if ret != 0:
                stderr_preview = proc.stderr.read(2048).decode("utf-8", "replace").strip()
                if os.environ.get("STYLE3D_LITE_VERBOSE") and stderr_preview:
                    print(f"[worker error] {stderr_preview}", file=sys.stderr, flush=True)
                if ret == 2:
                    raise ValueError("Invalid .sproj archive")
                raise RuntimeError("Failed to parse .sproj file")
            return b"".join(chunks)
        except Exception:
            try:
                proc.kill()
                proc.wait(timeout=2.0)
            except Exception:
                pass
            raise
        finally:
            for pipe in (proc.stdout, proc.stderr):
                if pipe is not None:
                    try:
                        pipe.close()
                    except Exception:
                        pass


def _run_parser_isolated(flag: str, file_path: str, display_name: str = "") -> bytes:
    st = os.stat(file_path)
    cache_key = (file_path, st.st_mtime_ns, st.st_size, flag)
    cached = BUNDLE_CACHE.get(cache_key)
    if cached is not None:
        return cached

    is_leader, ev = BUNDLE_CACHE.acquire_inflight(cache_key)
    if not is_leader:
        ev.wait(timeout=WORKER_TIMEOUT_S + 2)
        cached = BUNDLE_CACHE.get(cache_key)
        if cached is not None:
            return cached
        raise RuntimeError("Concurrent parse failed")

    try:
        out = _exec_worker_bounded([sys.executable, PARSER_SCRIPT, flag, file_path, display_name])
        BUNDLE_CACHE.put(cache_key, out)
        return out
    finally:
        BUNDLE_CACHE.release_inflight(cache_key)


def _run_texture_worker(file_path: str, tex_name: str) -> Tuple[bytes, str]:
    raw = _exec_worker_bounded([sys.executable, PARSER_SCRIPT, "--tex", file_path, tex_name], max_stdout=34 * 1024 * 1024)
    if len(raw) < 4:
        raise ValueError("Invalid texture payload")
    hlen = struct.unpack_from("<I", raw, 0)[0]
    if 4 + hlen > len(raw):
        raise ValueError("Truncated texture payload")
    hdr = json.loads(raw[4 : 4 + hlen].decode("utf-8"))
    return raw[4 + hlen :], str(hdr.get("mime", "application/octet-stream"))


@dataclass
class ManagedFile:
    fid: str
    name: str
    path: str
    size_bytes: int
    source: str
    is_temp: bool = False
    refcount: int = 0
    retired: bool = False
    allowed_textures: Set[str] = field(default_factory=set)


class FileRegistry:
    """Thread-safe, ref-counted registry for CLI/opt-in disk files and atomic temp uploads."""

    def __init__(self, explicit_paths: List[str], scan_dirs: List[str]) -> None:
        self._lock = threading.Lock()
        self._files: Dict[str, ManagedFile] = {}
        self._order: List[str] = []
        self._uploaded_id: Optional[str] = None
        atexit.register(self.cleanup_all_temps)

        for p in explicit_paths:
            self.register_path(p)
        for d in scan_dirs:
            self._scan_dir(Path(d).expanduser())

    def _make_id(self, key: str) -> str:
        return hashlib.sha1(key.encode("utf-8")).hexdigest()[:12]

    def register_path(self, raw_path: str) -> Optional[str]:
        p = Path(raw_path).expanduser().resolve()
        if not p.is_file() or p.suffix.lower() != ".sproj":
            return None
        fid = self._make_id(str(p))
        with self._lock:
            if fid not in self._files:
                self._files[fid] = ManagedFile(
                    fid=fid, name=p.name, path=str(p), size_bytes=p.stat().st_size, source="disk", is_temp=False
                )
                self._order.append(fid)
        return fid

    def _scan_dir(self, base: Path) -> None:
        if not base.is_dir():
            return
        try:
            entries = sorted(base.iterdir(), key=lambda x: x.stat().st_mtime if x.exists() else 0, reverse=True)
            count = 0
            for entry in entries:
                if entry.is_file() and entry.suffix.lower() == ".sproj":
                    self.register_path(str(entry))
                    count += 1
                    if count >= 40:
                        break
        except PermissionError:
            pass

    def commit_validated_upload(
        self, name: str, tmp_path: str, content_sha1: str, size_bytes: int, allowed_textures: Set[str]
    ) -> str:
        """Atomically register an already-validated upload temp file and retire any previous upload."""
        fid = "upload_" + content_sha1[:12]
        unlink_now: Optional[str] = None
        with self._lock:
            old_id = self._uploaded_id
            if old_id and old_id in self._files:
                old_rec = self._files.pop(old_id)
                self._order = [x for x in self._order if x != old_id]
                old_rec.retired = True
                if old_rec.is_temp and old_rec.refcount == 0 and old_rec.path != tmp_path:
                    unlink_now = old_rec.path
            self._uploaded_id = fid
            self._files[fid] = ManagedFile(
                fid=fid,
                name=name or "uploaded.sproj",
                path=tmp_path,
                size_bytes=size_bytes,
                source="upload",
                is_temp=True,
                allowed_textures=set(allowed_textures),
            )
            self._order.insert(0, fid)
        if unlink_now and os.path.exists(unlink_now):
            try:
                os.unlink(unlink_now)
            except OSError:
                pass
        gc.collect()
        return fid

    def update_allowed_textures(self, fid: str, allowed: Set[str]) -> None:
        with self._lock:
            rec = self._files.get(fid)
            if rec:
                rec.allowed_textures.update(allowed)

    def acquire(self, fid: str) -> Optional[ManagedFile]:
        with self._lock:
            rec = self._files.get(fid)
            if not rec:
                return None
            rec.refcount += 1
            return rec

    def release(self, rec: ManagedFile) -> None:
        unlink_path: Optional[str] = None
        with self._lock:
            rec.refcount = max(0, rec.refcount - 1)
            if rec.retired and rec.is_temp and rec.refcount == 0:
                unlink_path = rec.path
        if unlink_path and os.path.exists(unlink_path):
            try:
                os.unlink(unlink_path)
            except OSError:
                pass

    def list_files(self) -> List[Dict[str, object]]:
        """Privacy-safe file list: exposes ONLY session id, basename, size, and source."""
        with self._lock:
            return [
                {
                    "id": self._files[fid].fid,
                    "name": self._files[fid].name,
                    "sizeBytes": self._files[fid].size_bytes,
                    "source": self._files[fid].source,
                }
                for fid in self._order
                if fid in self._files
            ]

    def cleanup_all_temps(self) -> None:
        with self._lock:
            paths = [rec.path for rec in self._files.values() if rec.is_temp]
            self._files.clear()
            self._order.clear()
        for p in paths:
            if os.path.exists(p):
                try:
                    os.unlink(p)
                except OSError:
                    pass


class LiteHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        server_address: Tuple[str, int],
        handler_cls: type,
        registry: FileRegistry,
        session_token: str,
        bind_host: str,
    ) -> None:
        self.address_family = socket.AF_INET6 if ":" in server_address[0] else socket.AF_INET
        super().__init__(server_address, handler_cls)
        self.registry = registry
        self.session_token = session_token
        self.bind_host = bind_host
        self.actual_port = self.server_address[1]
        self.allowed_hosts = self._build_allowed_hosts(bind_host, self.actual_port)
        self.allowed_origins = {f"http://{h}" for h in self.allowed_hosts}
        self._index_html_bytes = self._render_index_html()

    @staticmethod
    def _build_allowed_hosts(bind_host: str, port: int) -> Set[str]:
        hosts: Set[str] = set()
        if bind_host in ("127.0.0.1", "localhost"):
            hosts.add(f"127.0.0.1:{port}")
            hosts.add(f"localhost:{port}")
        elif bind_host == "::1":
            hosts.add(f"[::1]:{port}")
            hosts.add(f"localhost:{port}")
        return hosts

    def _render_index_html(self) -> bytes:
        raw = (PUBLIC_DIR / "index.html").read_text(encoding="utf-8")
        token_meta = f'<meta name="s3d-token" content="{self.session_token}" />'
        if '<meta name="s3d-token"' in raw:
            return raw.encode("utf-8")
        return raw.replace("</head>", f"  {token_meta}\n</head>", 1).encode("utf-8")


class ViewerHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server: LiteHTTPServer  # type: ignore[assignment]

    def setup(self) -> None:
        super().setup()
        self.connection.settimeout(SOCKET_TIMEOUT_S)

    def log_message(self, format: str, *args: object) -> None:
        if os.environ.get("STYLE3D_LITE_VERBOSE"):
            super().log_message(format, *args)

    def _validate_request_boundary(self) -> Optional[Tuple[int, str]]:
        """Enforce strict exact Host & Origin match against the bound loopback socket."""
        raw_host = (self.headers.get("Host") or "").strip().lower()
        if not raw_host or raw_host not in self.server.allowed_hosts:
            return (HTTPStatus.FORBIDDEN, "Forbidden host")

        raw_origin = self.headers.get("Origin")
        if raw_origin is not None:
            origin = raw_origin.strip().lower()
            if origin not in self.server.allowed_origins:
                return (HTTPStatus.FORBIDDEN, "Forbidden origin")
        return None

    def _validate_api_token(self, qs: Dict[str, List[str]], allow_query: bool = False) -> bool:
        hdr_tok = (self.headers.get("X-S3D-Token") or "").strip()
        if hdr_tok and secrets.compare_digest(hdr_tok, self.server.session_token):
            return True
        if allow_query:
            q_tok = (qs.get("token") or [""])[0].strip()
            if q_tok and secrets.compare_digest(q_tok, self.server.session_token):
                return True
        return False

    def _send_bytes(
        self,
        status: int,
        content_type: str,
        data: bytes,
        extra_headers: Optional[Dict[str, str]] = None,
        cache_control: str = "no-store",
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache_control)
        self.send_header("X-Content-Type-Options", "nosniff")
        if self.close_connection:
            self.send_header("Connection", "close")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def _send_json(self, status: int, obj: object) -> None:
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send_bytes(status, "application/json; charset=utf-8", raw)

    def _send_error_json(self, status: int, code: str, message: str, close_conn: bool = False) -> None:
        if close_conn:
            self.close_connection = True
        self._send_json(status, {"code": code, "error": message})

    def _parse_single_content_length(self) -> Tuple[Optional[int], Optional[Tuple[int, str, str]]]:
        if self.headers.get("Transfer-Encoding"):
            return None, (HTTPStatus.NOT_IMPLEMENTED, "UNSUPPORTED_TRANSFER_ENCODING", "Transfer-Encoding is not supported")
        cl_headers = self.headers.get_all("Content-Length") or []
        if len(cl_headers) == 0:
            return None, (HTTPStatus.LENGTH_REQUIRED, "LENGTH_REQUIRED", "Content-Length header is required")
        if len(cl_headers) > 1:
            return None, (HTTPStatus.BAD_REQUEST, "DUPLICATE_CONTENT_LENGTH", "Duplicate Content-Length headers")
        raw = cl_headers[0].strip()
        if not raw.isdigit():
            return None, (HTTPStatus.BAD_REQUEST, "INVALID_CONTENT_LENGTH", "Invalid Content-Length header")
        length = int(raw)
        if length > MAX_UPLOAD_BYTES:
            return None, (
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                "PAYLOAD_TOO_LARGE",
                f"Upload exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit",
            )
        return length, None

    def do_GET(self) -> None:
        boundary_err = self._validate_request_boundary()
        if boundary_err:
            self._send_error_json(boundary_err[0], "FORBIDDEN_ORIGIN", boundary_err[1], close_conn=True)
            return

        try:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)
        except ValueError:
            self._send_error_json(HTTPStatus.BAD_REQUEST, "BAD_URL", "Malformed request URL", close_conn=True)
            return

        try:
            if path in ("/", "/index.html"):
                self._send_bytes(
                    HTTPStatus.OK,
                    "text/html; charset=utf-8",
                    self.server._index_html_bytes,
                    extra_headers={"Content-Security-Policy": CSP_HEADER},
                    cache_control="no-store",
                )
                return

            if path in STATIC_ALLOWLIST:
                fpath, mime, cc = STATIC_ALLOWLIST[path]
                if not fpath.is_file():
                    self._send_error_json(HTTPStatus.NOT_FOUND, "NOT_FOUND", "Asset not found")
                    return
                self._send_bytes(HTTPStatus.OK, mime, fpath.read_bytes(), cache_control=cc)
                return

            if path.startswith("/api/"):
                allow_q = path == "/api/tex"
                if not self._validate_api_token(qs, allow_query=allow_q):
                    self._send_error_json(HTTPStatus.UNAUTHORIZED, "UNAUTHORIZED", "Missing or invalid session token")
                    return

            if path == "/api/files":
                self._send_json(HTTPStatus.OK, {"files": self.server.registry.list_files(), "rssMb": get_process_rss_mb()})
                return

            if path == "/api/stats":
                self._send_json(HTTPStatus.OK, {"rssMb": get_process_rss_mb()})
                return

            if path == "/api/garment.bin":
                fid = (qs.get("id") or [""])[0]
                rec = self.server.registry.acquire(fid)
                if not rec:
                    self._send_error_json(HTTPStatus.NOT_FOUND, "FILE_NOT_FOUND", "Requested garment not found")
                    return
                try:
                    bundle = _run_parser_isolated("--garment", rec.path, rec.name)
                    hlen = struct.unpack_from("<I", bundle, 0)[0]
                    hdr = json.loads(bundle[4 : 4 + hlen].decode("utf-8"))
                    self.server.registry.update_allowed_textures(fid, set(hdr.get("allowedTextures") or []))
                finally:
                    self.server.registry.release(rec)
                self._send_bytes(HTTPStatus.OK, "application/octet-stream", bundle)
                return

            if path == "/api/avatar.bin":
                fid = (qs.get("id") or [""])[0]
                acc = (qs.get("accessories") or ["0"])[0] == "1"
                rec = self.server.registry.acquire(fid)
                if not rec:
                    self._send_error_json(HTTPStatus.NOT_FOUND, "FILE_NOT_FOUND", "Requested garment not found")
                    return
                try:
                    bundle = _run_parser_isolated("--avatar-acc" if acc else "--avatar", rec.path)
                finally:
                    self.server.registry.release(rec)
                self._send_bytes(HTTPStatus.OK, "application/octet-stream", bundle)
                return

            if path == "/api/tex":
                fid = (qs.get("id") or [""])[0]
                tname = (qs.get("name") or [""])[0]
                rec = self.server.registry.acquire(fid)
                if not rec or not tname:
                    if rec:
                        self.server.registry.release(rec)
                    self._send_error_json(HTTPStatus.NOT_FOUND, "TEXTURE_NOT_FOUND", "Texture not found")
                    return
                try:
                    if tname not in rec.allowed_textures:
                        self._send_error_json(HTTPStatus.NOT_FOUND, "TEXTURE_NOT_ALLOWED", "Texture not referenced by garment")
                        return
                    data, mime = _run_texture_worker(rec.path, tname)
                finally:
                    self.server.registry.release(rec)
                self._send_bytes(HTTPStatus.OK, mime, data, cache_control="no-store")
                return

            self._send_error_json(HTTPStatus.NOT_FOUND, "NOT_FOUND", "Not found")
        except TimeoutError:
            self._send_error_json(HTTPStatus.GATEWAY_TIMEOUT, "PARSE_TIMEOUT", "Parsing timed out")
        except ValueError:
            self._send_error_json(HTTPStatus.BAD_REQUEST, "INVALID_ARCHIVE", "Invalid or unsupported .sproj archive")
        except Exception:
            self._send_error_json(HTTPStatus.INTERNAL_SERVER_ERROR, "SERVER_ERROR", "Unable to process request")

    def do_POST(self) -> None:
        boundary_err = self._validate_request_boundary()
        if boundary_err:
            self._send_error_json(boundary_err[0], "FORBIDDEN_ORIGIN", boundary_err[1], close_conn=True)
            return

        try:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)
        except ValueError:
            self._send_error_json(HTTPStatus.BAD_REQUEST, "BAD_URL", "Malformed request URL", close_conn=True)
            return

        if not self._validate_api_token(qs, allow_query=False):
            self._send_error_json(HTTPStatus.UNAUTHORIZED, "UNAUTHORIZED", "Missing or invalid session token", close_conn=True)
            return

        if path != "/api/upload":
            self._send_error_json(HTTPStatus.NOT_FOUND, "NOT_FOUND", "Unknown POST endpoint", close_conn=True)
            return

        length, cl_err = self._parse_single_content_length()
        if cl_err or length is None:
            status, code, msg = cl_err or (HTTPStatus.BAD_REQUEST, "BAD_REQUEST", "Invalid request")
            self._send_error_json(status, code, msg, close_conn=True)
            return
        if length == 0:
            self._send_error_json(HTTPStatus.BAD_REQUEST, "EMPTY_UPLOAD", "Uploaded file is empty", close_conn=True)
            return

        raw_name = (qs.get("name") or ["uploaded.sproj"])[0]
        clean_name = os.path.basename(raw_name.replace("\\", "/")) or "uploaded.sproj"

        hasher = hashlib.sha1()
        remaining = length
        tmp_fd, tmp_path = tempfile.mkstemp(prefix="s3d_lite_", suffix=".sproj")
        committed = False
        try:
            with os.fdopen(tmp_fd, "wb") as tf:
                while remaining > 0:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        self._send_error_json(HTTPStatus.BAD_REQUEST, "INCOMPLETE_UPLOAD", "Upload stream ended early", close_conn=True)
                        return
                    hasher.update(chunk)
                    tf.write(chunk)
                    remaining -= len(chunk)

            # Validate & parse BEFORE atomically committing to FileRegistry!
            bundle = _run_parser_isolated("--garment", tmp_path, clean_name)
            hlen = struct.unpack_from("<I", bundle, 0)[0]
            hdr = json.loads(bundle[4 : 4 + hlen].decode("utf-8"))
            allowed_tex = set(hdr.get("allowedTextures") or [])
            fid = self.server.registry.commit_validated_upload(clean_name, tmp_path, hasher.hexdigest(), length, allowed_tex)
            committed = True
            self._send_bytes(HTTPStatus.OK, "application/octet-stream", bundle, extra_headers={"X-File-Id": fid})
        except TimeoutError:
            self._send_error_json(HTTPStatus.GATEWAY_TIMEOUT, "PARSE_TIMEOUT", "Parsing uploaded .sproj timed out", close_conn=True)
        except ValueError:
            self._send_error_json(HTTPStatus.BAD_REQUEST, "INVALID_ARCHIVE", "Uploaded file is not a valid .sproj archive", close_conn=True)
        except Exception:
            self._send_error_json(HTTPStatus.INTERNAL_SERVER_ERROR, "UPLOAD_ERROR", "Unable to parse uploaded .sproj file", close_conn=True)
        finally:
            if not committed and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass


def main() -> None:
    parser = argparse.ArgumentParser(description="Style3D Lite Viewer — ultra-light local 3D garment viewer")
    parser.add_argument("files", nargs="*", help="Optional .sproj file(s) to register at launch")
    parser.add_argument("--host", default="127.0.0.1", help="Loopback bind host: 127.0.0.1, localhost, or ::1")
    parser.add_argument("--port", type=int, default=8765, help="Bind port 0..65535 (default: 8765)")
    parser.add_argument("--scan", action="append", default=[], metavar="DIR", help="Explicit directory to scan for .sproj files (repeatable)")
    parser.add_argument("--no-open", action="store_true", help="Do not auto-open browser")
    args = parser.parse_args()

    if args.host not in LOOPBACK_HOSTS:
        print(f"Refusing non-loopback host '{args.host}'. Allowed: 127.0.0.1, localhost, ::1", file=sys.stderr)
        sys.exit(2)
    if not (0 <= args.port <= 65535):
        print(f"Invalid port '{args.port}'. Must be in 0..65535.", file=sys.stderr)
        sys.exit(2)

    registry = FileRegistry(args.files, scan_dirs=args.scan)
    session_token = secrets.token_urlsafe(24)

    try:
        server = LiteHTTPServer((args.host, args.port), ViewerHandler, registry, session_token, args.host)
    except OSError as exc:
        if exc.errno == errno.EADDRINUSE and args.port != 0:
            server = LiteHTTPServer((args.host, 0), ViewerHandler, registry, session_token, args.host)
        else:
            raise

    host_disp = f"[{args.host}]" if ":" in args.host else args.host
    url = f"http://{host_disp}:{server.actual_port}/"
    rss = get_process_rss_mb()
    rss_str = f"{rss} MB" if rss is not None else "N/A"
    print(f"Style3D Lite Viewer running at {url} (PID {os.getpid()}, RSS {rss_str})", flush=True)
    print(f"Registered {len(registry.list_files())} .sproj file(s). Use drag-and-drop or Open… to load more.", flush=True)

    if not args.no_open:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Style3D Lite Viewer.")
    finally:
        registry.cleanup_all_temps()
        server.server_close()


if __name__ == "__main__":
    main()
