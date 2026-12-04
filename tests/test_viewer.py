#!/usr/bin/env python3
"""Self-contained unit and integration tests for Style3D Lite Viewer.

Uses synthetic in-memory/tempdir .sproj archives — requires no private garments.
"""

from __future__ import annotations

import http.client
import json
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import sproj_parser  # noqa: E402


# Minimal valid 1x1 RGB PNG
PNG_1X1 = (
    b"\x89PNG\r\n\x1a\n"
    b"\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
    b"\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0"
    b"\x00\x00\x00\x00IEND\xaeB`\x82"
)


def _compress_zstd(raw: bytes) -> bytes:
    zstd_bin = shutil.which("zstd")
    if zstd_bin:
        res = subprocess.run([zstd_bin, "-q", "-c"], input=raw, capture_output=True, check=True)
        return res.stdout
    import zstandard  # type: ignore

    return zstandard.ZstdCompressor().compress(raw)


def _pack_geomesh_v6(
    positions: list[tuple[float, float, float]],
    uvs: list[tuple[float, float, float]],
    tris: list[tuple[int, int, int]],
) -> bytes:
    buf = bytearray()
    buf += struct.pack("<Q", len(positions))
    for x, y, z in positions:
        buf += struct.pack("<3f", x, y, z)
    buf += struct.pack("<Q", len(positions))
    for _ in positions:
        buf += struct.pack("<3f", 0.0, 0.0, 1.0)
    buf += struct.pack("<Q", len(uvs))
    for u, v, w in uvs:
        buf += struct.pack("<3f", u, v, w)
    for _ in range(3):
        buf += struct.pack("<Q", len(tris))
        for a, b, c in tris:
            buf += struct.pack("<3I", a, b, c)
    return bytes(buf)


def build_synthetic_sproj(
    out_path: Path,
    *,
    bad_tri_index: bool = False,
    non_finite_json: bool = False,
    duplicate_project_json: bool = False,
    extra_entries: int = 0,
) -> Path:
    """Create a valid minimal synthetic Style3D .sproj archive."""
    positions = [
        (0.0, 0.0, 0.0),
        (100.0, 0.0, 0.0),
        (100.0, 100.0, 0.0),
        (0.0, 100.0, 0.0),
    ]
    uvs = [
        (0.0, 0.0, 0.0),
        (100.0, 0.0, 0.0),
        (100.0, 100.0, 0.0),
        (0.0, 100.0, 0.0),
    ]
    tris = [(0, 1, 2), (0, 2, 99 if bad_tri_index else 3)]
    geo_blob = _pack_geomesh_v6(positions, uvs, tris)
    sbin_zst = _compress_zstd(geo_blob)

    proj = {
        "appVersion": "SyntheticTest 1.0",
        "_objectsArrays": [
            [
                {"_id": 1, "garment": 2, "avatars": []},
                {"_id": 2, "_name": "SyntheticTee", "clothPieces": [10], "colorWaySet": 50},
                {
                    "_id": 10,
                    "_name": "FrontPanel",
                    "fabric": 20,
                    "mesh2D": 11,
                    "mesh3D": 12,
                    "transform": 13,
                    "fabricTransform": 14,
                },
                {
                    "_id": 11,
                    "geoMesh": {
                        "geoMeshData": {"offset": 0, "size": len(geo_blob)},
                    },
                },
                {
                    "_id": 12,
                    "transform": 13,
                    "positions": {},
                },
                {
                    "_id": 13,
                    "matrix": [
                        1, 0, 0, 0,
                        0, 1, 0, 0,
                        0, 0, 1, 0,
                        0, 1000, 0, 1,
                    ],
                },
                {
                    "_id": 14,
                    "matrix": [
                        1, 0, 0, 0,
                        0, 1, 0, 0,
                        0, 0, 1, 0,
                        0, 0, 0, 1,
                    ],
                },
                {"_id": 20, "_name": "CottonJersey", "materialFront": 30},
                {
                    "_id": 30,
                    "colorInfo": {"color": [0.9, 0.9, 0.9, 1.0]},
                    "roughness": 0.75,
                    "metalness": 0.0,
                    "alpha": 1.0,
                    "diffuseTexture": 40,
                },
                {
                    "_id": 31,
                    "colorInfo": {"color": [0.8, 0.1, 0.1, 1.0]},
                    "roughness": 0.7,
                    "metalness": 0.0,
                    "alpha": 1.0,
                    "diffuseTexture": 40,
                },
                {
                    "_id": 40,
                    "textureName": "albedo.png",
                    "width": 100.0,
                    "height": 100.0,
                    "angle": 0.0,
                    "offset": [0.0, 0.0],
                },
                {"_id": 50, "colorWays": [51, 52], "currentIndex": 0},
                {"_id": 51, "_name": "Base", "fabricInfoMap": []},
                {"_id": 52, "_name": "Crimson", "fabricInfoMap": [[20, 53]]},
                {"_id": 53, "materialFront": 31},
            ]
        ],
    }

    proj_text = json.dumps(proj)
    if non_finite_json:
        proj_text = proj_text.replace("0.75", "NaN")

    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("project.json", proj_text.encode("utf-8"))
        if duplicate_project_json:
            zf.writestr("project.json", b"{}")
        zf.writestr("sbin0", sbin_zst)
        zf.writestr("albedo.png", PNG_1X1)
        zf.writestr("not_an_image.png", b"PLAIN_TEXT_NOT_PNG")
        for i in range(extra_entries):
            zf.writestr(f"pad_{i}.txt", b"x")
    return out_path


class TestSprojParser(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="s3d_test_"))

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_parse_valid_synthetic_sproj(self) -> None:
        sproj = build_synthetic_sproj(self.tmp / "valid.sproj")
        bundle = sproj_parser.parse_sproj_garment(str(sproj), "valid.sproj")
        hlen = struct.unpack_from("<I", bundle, 0)[0]
        header = json.loads(bundle[4 : 4 + hlen].decode("utf-8"))

        self.assertEqual(header["garmentName"], "SyntheticTee")
        self.assertEqual(header["pieceCount"], 1)
        self.assertEqual(header["pieces"][0]["name"], "FrontPanel")
        self.assertEqual(header["pieces"][0]["nv"], 4)
        self.assertEqual(header["pieces"][0]["nf"], 2)
        self.assertIn("albedo.png", header["allowedTextures"])
        self.assertEqual(len(header["colorways"]), 2)

        # Valid PNG texture extraction works
        tex = sproj_parser.read_sproj_texture(str(sproj), "albedo.png")
        self.assertIsNotNone(tex)
        assert tex is not None
        data, mime = tex
        self.assertEqual(mime, "image/png")
        self.assertEqual(data, PNG_1X1)

        # Fake image fails magic validation (returns None)
        self.assertIsNone(sproj_parser.read_sproj_texture(str(sproj), "not_an_image.png"))

    def test_reject_non_finite_json(self) -> None:
        sproj = build_synthetic_sproj(self.tmp / "nan.sproj", non_finite_json=True)
        with self.assertRaises(ValueError):
            sproj_parser.parse_sproj_garment(str(sproj))

    def test_reject_duplicate_project_json(self) -> None:
        sproj = build_synthetic_sproj(self.tmp / "dup.sproj", duplicate_project_json=True)
        with self.assertRaises(ValueError):
            sproj_parser.parse_sproj_garment(str(sproj))

    def test_reject_out_of_bounds_geomesh_index(self) -> None:
        sproj = build_synthetic_sproj(self.tmp / "oob.sproj", bad_tri_index=True)
        with self.assertRaises(ValueError):
            sproj_parser.parse_sproj_garment(str(sproj))

    def test_reject_excessive_zip_entries(self) -> None:
        sproj = build_synthetic_sproj(
            self.tmp / "many.sproj",
            extra_entries=sproj_parser.MAX_ZIP_ENTRIES + 5,
        )
        with self.assertRaises(ValueError):
            sproj_parser.parse_sproj_garment(str(sproj))


class TestServerSecurityAndProtocol(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="s3d_srv_"))
        self.sproj = build_synthetic_sproj(self.tmp / "sample.sproj")
        self.proc = subprocess.Popen(
            [sys.executable, str(ROOT / "server.py"), "--no-open", "--host", "127.0.0.1", "--port", "0", str(self.sproj)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        line = ""
        deadline = time.time() + 10.0
        while time.time() < deadline:
            assert self.proc.stdout is not None
            line = self.proc.stdout.readline()
            if "http://127.0.0.1:" in line:
                break
        m = re.search(r"http://127\.0\.0\.1:(\d+)/", line)
        self.assertIsNotNone(m, f"Server failed to print URL: {line}")
        assert m is not None
        self.port = int(m.group(1))
        self.base = f"http://127.0.0.1:{self.port}"

        with urllib.request.urlopen(self.base + "/") as resp:
            self.index_html = resp.read().decode("utf-8")
            self.index_headers = resp.headers
        tm = re.search(r'<meta name="s3d-token" content="([^"]+)"', self.index_html)
        self.assertIsNotNone(tm)
        assert tm is not None
        self.token = tm.group(1)

    def tearDown(self) -> None:
        self.proc.terminate()
        try:
            self.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
        if self.proc.stdout:
            self.proc.stdout.close()
        if self.proc.stderr:
            self.proc.stderr.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_security_headers_and_auth(self) -> None:
        self.assertIn("default-src 'self'", self.index_headers.get("Content-Security-Policy", ""))
        self.assertEqual(self.index_headers.get("X-Content-Type-Options"), "nosniff")

        # Missing token -> 401
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(self.base + "/api/files")
        self.assertEqual(ctx.exception.code, 401)

        # Cross-origin -> 403
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(
                urllib.request.Request(
                    self.base + "/api/files",
                    headers={"X-S3D-Token": self.token, "Origin": "https://evil.example"},
                )
            )
        self.assertEqual(ctx.exception.code, 403)

        # DNS rebinding Host -> 403
        conn = http.client.HTTPConnection("127.0.0.1", self.port)
        conn.request("GET", "/api/files", headers={"Host": f"evil.example:{self.port}", "X-S3D-Token": self.token})
        resp = conn.getresponse()
        self.assertEqual(resp.status, 403)
        conn.close()

        # Removed /api/open -> 404
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(
                urllib.request.Request(
                    self.base + "/api/open",
                    data=b"{}",
                    headers={"X-S3D-Token": self.token},
                    method="POST",
                )
            )
        self.assertEqual(ctx.exception.code, 404)

    def test_files_schema_and_texture_whitelist(self) -> None:
        req = urllib.request.Request(self.base + "/api/files", headers={"X-S3D-Token": self.token})
        with urllib.request.urlopen(req) as r:
            files = json.loads(r.read().decode("utf-8"))["files"]
        self.assertEqual(len(files), 1)
        self.assertEqual(set(files[0].keys()), {"id", "name", "sizeBytes", "source"})
        self.assertEqual(files[0]["name"], "sample.sproj")
        fid = files[0]["id"]

        # Load garment bundle to populate texture whitelist
        req = urllib.request.Request(f"{self.base}/api/garment.bin?id={fid}", headers={"X-S3D-Token": self.token})
        with urllib.request.urlopen(req) as r:
            bundle = r.read()
        self.assertGreater(len(bundle), 32)

        # Whitelisted texture succeeds with no-store
        with urllib.request.urlopen(f"{self.base}/api/tex?id={fid}&name=albedo.png&token={self.token}") as r:
            self.assertEqual(r.read(), PNG_1X1)
            self.assertEqual(r.headers.get("Cache-Control"), "no-store")

        # Non-whitelisted archive member blocked
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(f"{self.base}/api/tex?id={fid}&name=project.json&token={self.token}")
        self.assertIn(ctx.exception.code, (403, 404))

    def test_upload_protocol_hardening(self) -> None:
        # 1. Transfer-Encoding rejected (501)
        conn = http.client.HTTPConnection("127.0.0.1", self.port)
        conn.request(
            "POST",
            "/api/upload?name=chunked.sproj",
            body=b"0\r\n\r\n",
            headers={
                "X-S3D-Token": self.token,
                "Transfer-Encoding": "chunked",
                "Origin": self.base,
            },
        )
        resp = conn.getresponse()
        self.assertEqual(resp.status, 501)
        conn.close()

        # 2. Duplicate Content-Length rejected (400)
        sock = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        raw_req = (
            f"POST /api/upload?name=dup.sproj HTTP/1.1\r\n"
            f"Host: 127.0.0.1:{self.port}\r\n"
            f"Origin: {self.base}\r\n"
            f"X-S3D-Token: {self.token}\r\n"
            f"Content-Length: 4\r\n"
            f"Content-Length: 4\r\n"
            f"Connection: close\r\n\r\nabcd"
        ).encode("ascii")
        sock.sendall(raw_req)
        raw_resp = sock.recv(4096)
        sock.close()
        self.assertIn(b"400 ", raw_resp)

        # 3. Valid upload succeeds, then invalid upload with same name returns 400 and does NOT break existing file
        valid_bytes = self.sproj.read_bytes()
        req = urllib.request.Request(
            f"{self.base}/api/upload?name=uploaded.sproj",
            data=valid_bytes,
            headers={"X-S3D-Token": self.token, "Origin": self.base, "Content-Type": "application/octet-stream"},
            method="POST",
        )
        with urllib.request.urlopen(req) as r:
            fid = r.headers.get("X-File-Id")
            self.assertTrue(fid)

        # Invalid replacement fails with 400
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(
                urllib.request.Request(
                    f"{self.base}/api/upload?name=uploaded.sproj",
                    data=b"NOT_A_ZIP_FILE",
                    headers={"X-S3D-Token": self.token, "Origin": self.base, "Content-Type": "application/octet-stream"},
                    method="POST",
                )
            )
        self.assertEqual(ctx.exception.code, 400)

        # Original uploaded file still loads cleanly
        req = urllib.request.Request(f"{self.base}/api/garment.bin?id={fid}", headers={"X-S3D-Token": self.token})
        with urllib.request.urlopen(req) as r:
            self.assertGreater(len(r.read()), 32)

    def test_refuse_non_loopback_host(self) -> None:
        res = subprocess.run(
            [sys.executable, str(ROOT / "server.py"), "--no-open", "--host", "0.0.0.0", "--port", "0"],
            capture_output=True,
            text=True,
        )
        self.assertEqual(res.returncode, 2)
        self.assertIn("Refusing non-loopback host", res.stderr)


class TestGeometryMathInNode(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node"), "node is required for JS geometry unit tests")
    def test_dihedral_fold_and_bvh_distance(self) -> None:
        """Extract and test computeWeldedPieceDiagnostics + BVH directly from public/viewer.js."""
        js_src = (ROOT / "public" / "viewer.js").read_text(encoding="utf-8")

        def extract_fn(src: str, signature: str) -> str:
            start = src.index(signature)
            brace = src.index("{", start)
            depth = 0
            for idx in range(brace, len(src)):
                ch = src[idx]
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        return src[start : idx + 1]
            raise RuntimeError(f"Unclosed function {signature}")

        fn_ramp = extract_fn(js_src, "function sampleRamp(")
        fn_diag = extract_fn(js_src, "function computeWeldedPieceDiagnostics(")
        fn_closest = extract_fn(js_src, "function closestPointOnTriangle(")
        fn_aabb = extract_fn(js_src, "function aabbDistSq(")
        fn_bvh = extract_fn(js_src, "function buildAvatarBVH(")
        fn_query = extract_fn(js_src, "function queryBVHSignedDistance(")

        script = f"""
const MM_TO_M = 0.001;
const STRAIN_STOPS = [[0,0,0,1],[1,1,0,0]];
const WRINKLE_STOPS = [[0,0,0,1],[1,1,0,0]];
const _bvhStack = new Int32Array(256);
const _tmpClosest = new Float32Array(3);
{fn_ramp}
{fn_diag}
{fn_closest}
{fn_aabb}
{fn_bvh}
{fn_query}

// 1. Flat 2-triangle quad -> 0 deg dihedral fold
const flat3d = new Float32Array([0,0,0, 1,0,0, 1,1,0, 0,1,0]);
const flat2d = new Float32Array([0,0,0, 1000,0,0, 1000,1000,0, 0,1000,0]);
const flatIdx = new Uint32Array([0,1,2, 0,2,3]);
const flatRes = computeWeldedPieceDiagnostics(flat3d, flat2d, flatIdx, 1.0, 1.0);
const flatMaxDeg = Math.max(...flatRes.curvRad) * 180 / Math.PI;
if (Math.abs(flatMaxDeg) > 1e-3) throw new Error('Expected 0 deg on flat quad, got ' + flatMaxDeg);

// 2. 90-degree folded 2-triangle hinge (all vertices touch boundary!) -> 90 deg preserved!
const fold3d = new Float32Array([0,0,0, 1,0,0, 0,1,0, 0,0,1]);
const fold2d = new Float32Array([0,0,0, 1000,0,0, 0,1000,0, -1000,0,0]);
const foldIdx = new Uint32Array([0,1,2, 0,2,3]);
const foldRes = computeWeldedPieceDiagnostics(fold3d, fold2d, foldIdx, 1.0, 1.0);
const foldMaxDeg = Math.max(...foldRes.curvRad) * 180 / Math.PI;
if (Math.abs(foldMaxDeg - 90) > 1e-2) throw new Error('Expected 90 deg on folded hinge, got ' + foldMaxDeg);

// 3. BVH exact global signed distance > 200mm (no spatial grid truncation!)
const avPos = new Float32Array([0,0,0, 1,0,0, 0,1,0]);
const avIdx = new Uint32Array([0,1,2]);
const bvh = buildAvatarBVH(avPos, avIdx);
const dOut = queryBVHSignedDistance(bvh, 0.2, 0.2, 0.25);
if (Math.abs(dOut * 1000 - 250.0) > 1e-3) throw new Error('Expected +250mm, got ' + (dOut * 1000));
const dIn = queryBVHSignedDistance(bvh, 0.2, 0.2, -0.05);
if (Math.abs(dIn * 1000 - (-50.0)) > 1e-3) throw new Error('Expected -50mm, got ' + (dIn * 1000));
console.log('NODE_GEOMETRY_MATH_OK');
"""
        res = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
        self.assertIn("NODE_GEOMETRY_MATH_OK", res.stdout)


if __name__ == "__main__":
    unittest.main()
