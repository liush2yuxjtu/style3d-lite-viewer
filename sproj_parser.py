#!/usr/bin/env python3
"""
Ultra-lightweight hardened native parser for Style3D (.sproj) garment files (v4).
Uses Python 3 stdlib + system `zstd` CLI (zero third-party pip dependencies).
Enforces strict ZIP/Zstd decompression budgets, binary bounds checks, and image
magic validation. Extracts draped 3D garment meshes, 2D pattern layouts, PBR
fabric materials & physics, colorways, 3D buttons, zipper teeth patches &
slider/puller hardware, and lazy-loaded avatar meshes.
"""

import base64
import gc
import io
import json
import math
import os
import shutil
import struct
import subprocess
import time
import zipfile
from typing import Any, BinaryIO, Dict, List, Optional, Set, Tuple, Union

ZSTD_MAGIC = b"\x28\xb5\x2f\xfd"
SUBPROCESS_TIMEOUT_S = 20

# Hard resource caps to prevent zip-bombs / zstd-bombs / malformed-binary OOM
MAX_ZIP_ENTRIES = 2048
MAX_PROJECT_JSON_BYTES = 128 * 1024 * 1024
MAX_SBIN_COMPRESSED_BYTES = 256 * 1024 * 1024
MAX_SBIN_DECOMPRESSED_BYTES = 256 * 1024 * 1024
MAX_TEXTURE_BYTES = 32 * 1024 * 1024
MAX_GEOMESH_VERTS = 2_000_000
MAX_GEOMESH_TRIS = 4_000_000


def _reject_non_finite(token: str) -> None:
    raise ValueError(f"Non-finite JSON constant rejected: {token}")


def _find_zstd() -> Optional[str]:
    for candidate in (shutil.which("zstd"), "/opt/homebrew/bin/zstd", "/usr/local/bin/zstd", "/usr/bin/zstd"):
        if candidate and os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return None


def _read_zip_member_limited(zf: zipfile.ZipFile, name: str, max_bytes: int) -> bytes:
    """Stream-read a ZIP entry with a hard decompressed byte cap (zip-bomb safe)."""
    info = zf.getinfo(name)
    if info.file_size > max_bytes:
        raise ValueError(f"ZIP entry '{name}' exceeds size limit ({max_bytes} bytes)")
    chunks: List[bytes] = []
    total = 0
    with zf.open(info, "r") as fp:
        while True:
            chunk = fp.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise ValueError(f"ZIP entry '{name}' decompressed size exceeds limit ({max_bytes} bytes)")
            chunks.append(chunk)
    return b"".join(chunks)


def _decompress_sbin(raw: bytes) -> bytes:
    """Decompress Zstd sbin0 with strict streaming output cap & timeout."""
    if raw[:4] != ZSTD_MAGIC:
        if len(raw) > MAX_SBIN_DECOMPRESSED_BYTES:
            raise ValueError("sbin0 exceeds maximum allowed size")
        return raw

    zstd_bin = _find_zstd()
    if zstd_bin:
        proc = subprocess.Popen(
            [zstd_bin, "-d", "--stdout"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None
        # Feed input on a small writer thread while streaming stdout with hard cap
        import threading

        write_err: List[BaseException] = []

        def _feed() -> None:
            try:
                assert proc.stdin is not None
                mv = memoryview(raw)
                step = 1024 * 1024
                for off in range(0, len(mv), step):
                    proc.stdin.write(mv[off : off + step])
                proc.stdin.close()
            except BrokenPipeError:
                pass
            except BaseException as exc:
                write_err.append(exc)

        feeder = threading.Thread(target=_feed, daemon=True)
        feeder.start()

        out_chunks: List[bytes] = []
        total = 0
        deadline = time.monotonic() + SUBPROCESS_TIMEOUT_S
        try:
            while True:
                if time.monotonic() > deadline:
                    proc.kill()
                    raise RuntimeError("zstd decompression timed out")
                chunk = proc.stdout.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_SBIN_DECOMPRESSED_BYTES:
                    proc.kill()
                    raise ValueError("zstd decompressed output exceeds size limit")
                out_chunks.append(chunk)
            rem = max(0.5, deadline - time.monotonic())
            ret = proc.wait(timeout=rem)
            feeder.join(timeout=2.0)
            if ret != 0:
                err_txt = proc.stderr.read(4096).decode("utf-8", "replace").strip()
                raise RuntimeError(f"zstd decompression failed: {err_txt}")
            if write_err:
                raise write_err[0]
            return b"".join(out_chunks)
        except Exception:
            try:
                proc.kill()
                proc.wait(timeout=2.0)
            except Exception:
                pass
            raise
        finally:
            for pipe in (proc.stdin, proc.stdout, proc.stderr):
                if pipe is not None:
                    try:
                        pipe.close()
                    except Exception:
                        pass

    try:
        import zstandard  # type: ignore

        dctx = zstandard.ZstdDecompressor(max_window_size=128 * 1024 * 1024)
        chunks: List[bytes] = []
        total = 0
        with dctx.stream_reader(io.BytesIO(raw)) as reader:
            while True:
                chunk = reader.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_SBIN_DECOMPRESSED_BYTES:
                    raise ValueError("zstd decompressed output exceeds size limit")
                chunks.append(chunk)
        return b"".join(chunks)
    except ImportError as exc:
        raise RuntimeError("zstd CLI or python 'zstandard' package is required to read .sproj sbin0") from exc


def _validate_indices_in_range(idx_bytes: bytes, max_exclusive: int, label: str) -> None:
    if not idx_bytes:
        return
    count = len(idx_bytes) // 4
    if count == 0:
        return
    vals = struct.unpack_from(f"<{count}I", idx_bytes, 0)
    if max(vals) >= max_exclusive:
        raise ValueError(f"Out-of-range index in {label} (max={max(vals)}, limit={max_exclusive})")


def _parse_geomesh_v6(buf: bytes) -> Dict[str, Any]:
    """Parse Style3D geoMeshData v6 binary block with strict bounds & index validation."""
    n = len(buf)
    if n < 48:
        return {"nv": 0, "nn": 0, "nuv": 0, "nf": 0, "pos_bytes": b"", "norm_bytes": b"", "uv_bytes": b"", "tri_pos_bytes": b"", "tri_uv_bytes": b""}

    def _read_vec3_section(pos: int, max_items: int, elem_bytes: int, label: str) -> Tuple[int, bytes, int]:
        if pos + 8 > n:
            raise ValueError(f"Truncated geoMeshData header for {label}")
        cnt = struct.unpack_from("<Q", buf, pos)[0]
        pos += 8
        if cnt > max_items:
            raise ValueError(f"Excessive count in geoMeshData {label}: {cnt}")
        byte_len = cnt * elem_bytes
        if pos + byte_len > n:
            raise ValueError(f"Truncated geoMeshData payload for {label}")
        return int(cnt), buf[pos : pos + byte_len], pos + byte_len

    pos = 0
    nv, pos_bytes, pos = _read_vec3_section(pos, MAX_GEOMESH_VERTS, 12, "positions")
    nn, norm_bytes, pos = _read_vec3_section(pos, MAX_GEOMESH_VERTS, 12, "normals")
    nuv, uv_bytes, pos = _read_vec3_section(pos, MAX_GEOMESH_VERTS, 12, "uvs")
    nf, tri_pos_bytes, pos = _read_vec3_section(pos, MAX_GEOMESH_TRIS, 12, "tri_pos")
    nf_n, _, pos = _read_vec3_section(pos, MAX_GEOMESH_TRIS, 12, "tri_norm")

    tri_uv_bytes = b""
    if pos < n:
        nf_uv, tri_uv_bytes, pos = _read_vec3_section(pos, MAX_GEOMESH_TRIS, 12, "tri_uv")
        if nf_uv != 0 and nf_uv != nf:
            raise ValueError(f"Mismatched UV face count ({nf_uv} != {nf})")

    if nv > 0 and nf > 0:
        _validate_indices_in_range(tri_pos_bytes, nv, "tri_pos")
    if nuv > 0 and tri_uv_bytes:
        _validate_indices_in_range(tri_uv_bytes, nuv, "tri_uv")

    return {
        "nv": nv,
        "nn": nn,
        "nuv": nuv,
        "nf": nf,
        "pos_bytes": pos_bytes,
        "norm_bytes": norm_bytes,
        "uv_bytes": uv_bytes,
        "tri_pos_bytes": tri_pos_bytes,
        "tri_uv_bytes": tri_uv_bytes,
    }


def _extract_pointcloud(sbin: bytes, ref: Optional[Dict[str, Any]]) -> Tuple[str, bytes]:
    """
    Extract pointCloud slice as:
      - ('empty', b'') when explicitly absent or 0-length
      - ('draco', raw_draco_bytes) or ('float32', raw_f32_bytes)
    Raises ValueError on corrupt/negative/out-of-bounds payloads.
    """
    if not ref or "offset" not in ref or "size" not in ref:
        return ("empty", b"")
    off = int(ref["offset"])
    sz = int(ref["size"])
    if off < 0 or sz < 0 or off + sz > len(sbin):
        raise ValueError(f"Invalid pointCloud slice: offset={off}, size={sz}")
    if sz <= 8:
        return ("empty", b"")
    chunk = sbin[off : off + sz]
    payload_len = struct.unpack_from("<Q", chunk, 0)[0]
    if payload_len == 0:
        return ("empty", b"")
    if 8 + payload_len > sz:
        # Check if payload_len is a float32 vertex count
        if payload_len * 12 == sz - 8:
            return ("float32", chunk[8:])
        raise ValueError(f"Truncated pointCloud payload: declared={payload_len}, avail={sz - 8}")
    body = chunk[8 : 8 + payload_len]
    if body.startswith(b"RFJBQ08"):
        try:
            decoded = base64.b64decode(body, validate=True)
        except Exception as exc:
            raise ValueError("Invalid base64 Draco pointCloud") from exc
        if not decoded.startswith(b"DRACO"):
            raise ValueError("Decoded pointCloud missing DRACO header")
        return ("draco", decoded)
    if body.startswith(b"DRACO"):
        return ("draco", body)
    if payload_len * 12 == sz - 8:
        return ("float32", chunk[8:])
    raise ValueError("Unrecognized pointCloud encoding")


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


def _safe_matrix16(mat: Any) -> List[float]:
    if isinstance(mat, list) and len(mat) == 16:
        out = [_safe_float(x, 0.0) for x in mat]
        if all(math.isfinite(x) for x in out):
            return out
    return [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]


def _extract_texture_info(
    objs: Dict[int, Dict[str, Any]], tex_id: Any, zip_names: Set[str], allowed_textures: Set[str]
) -> Optional[Dict[str, Any]]:
    if not isinstance(tex_id, int) or tex_id not in objs:
        return None
    t = objs[tex_id]
    name = t.get("textureName") or ""
    if not isinstance(name, str) or not name or name not in zip_names:
        return None
    low = name.lower()
    if not low.endswith((".png", ".jpg", ".jpeg", ".webp")):
        return None
    allowed_textures.add(name)
    mr = t.get("matrixInfoRepeat") or {}
    off_raw = t.get("offset") or mr.get("offset") or [0.0, 0.0]
    ox = _safe_float(off_raw[0], 0.0) if isinstance(off_raw, list) and len(off_raw) >= 2 else 0.0
    oy = _safe_float(off_raw[1], 0.0) if isinstance(off_raw, list) and len(off_raw) >= 2 else 0.0
    return {
        "name": name,
        "width": _safe_float(t.get("width") or mr.get("width") or 100.0, 100.0),
        "height": _safe_float(t.get("height") or mr.get("height") or 100.0, 100.0),
        "angle": _safe_float(t.get("angle") or mr.get("angle") or 0.0, 0.0),
        "offset": [ox, oy],
        "flipX": bool(t.get("flipX", mr.get("flipX", False))),
        "flipY": bool(t.get("flipY", mr.get("flipY", False))),
    }


def _extract_material(
    objs: Dict[int, Dict[str, Any]], mat_id: Any, zip_names: Set[str], allowed_textures: Set[str]
) -> Dict[str, Any]:
    mat = objs.get(mat_id) if isinstance(mat_id, int) else None
    if not mat:
        return {
            "color": [0.92, 0.92, 0.92, 1.0],
            "roughness": 0.8,
            "metalness": 0.0,
            "alpha": 1.0,
            "diffuse": None,
            "normal": None,
            "normalStrength": 1.0,
        }
    col = (mat.get("colorInfo") or {}).get("color") or [1.0, 1.0, 1.0, 1.0]
    if not isinstance(col, list) or len(col) < 3:
        col = [1.0, 1.0, 1.0, 1.0]
    elif len(col) == 3:
        col = [col[0], col[1], col[2], 1.0]
    return {
        "color": [_safe_float(c, 1.0) for c in col[:4]],
        "roughness": _safe_float(mat.get("roughness", 0.8), 0.8),
        "metalness": _safe_float(mat.get("metalness", 0.0), 0.0),
        "alpha": _safe_float(mat.get("alpha", 1.0), 1.0),
        "diffuse": _extract_texture_info(objs, mat.get("diffuseTexture"), zip_names, allowed_textures),
        "normal": _extract_texture_info(objs, mat.get("normalTexture"), zip_names, allowed_textures),
        "normalStrength": _safe_float(mat.get("normalMapStrength", 1.0), 1.0),
    }


class BinaryPacker:
    """Packs 4-byte-aligned binary slices for zero-copy TypedArray views in JS."""

    def __init__(self) -> None:
        self._parts: List[bytes] = []
        self._offset = 0

    def add(self, data: bytes) -> Dict[str, int]:
        pad = (-self._offset) & 3
        if pad:
            self._parts.append(b"\x00" * pad)
            self._offset += pad
        start = self._offset
        self._parts.append(data)
        self._offset += len(data)
        return {"offset": start, "length": len(data)}

    def pack_with_header(self, meta: Dict[str, Any]) -> bytes:
        meta_bytes = json.dumps(meta, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
        pad = (-len(meta_bytes)) & 3
        if pad:
            meta_bytes += b" " * pad
        header = struct.pack("<I", len(meta_bytes))
        return b"".join([header, meta_bytes, *self._parts])


def _open_zip(source: Union[str, bytes, BinaryIO]) -> zipfile.ZipFile:
    if isinstance(source, (bytes, bytearray, memoryview)):
        return zipfile.ZipFile(io.BytesIO(source), "r")
    return zipfile.ZipFile(source, "r")


def _load_project_and_sbin(zf: zipfile.ZipFile) -> Tuple[Dict[str, Any], Dict[int, Dict[str, Any]], bytes, Set[str]]:
    infos = zf.infolist()
    if len(infos) > MAX_ZIP_ENTRIES:
        raise ValueError(f"Archive contains too many entries ({len(infos)} > {MAX_ZIP_ENTRIES})")
    name_counts: Dict[str, int] = {}
    for info in infos:
        name_counts[info.filename] = name_counts.get(info.filename, 0) + 1
    for critical in ("project.json", "sbin0"):
        if name_counts.get(critical, 0) != 1:
            raise ValueError(f"Invalid Style3D .sproj archive (expected single '{critical}' entry)")

    zip_names = set(name_counts.keys())
    proj_bytes = _read_zip_member_limited(zf, "project.json", MAX_PROJECT_JSON_BYTES)
    proj = json.loads(proj_bytes.decode("utf-8"), parse_constant=_reject_non_finite)
    if not isinstance(proj, dict):
        raise ValueError("Invalid project.json root object")

    objs: Dict[int, Dict[str, Any]] = {}
    for arr in proj.get("_objectsArrays", []):
        if isinstance(arr, list):
            for obj in arr:
                if isinstance(obj, dict) and "_id" in obj:
                    oid = obj["_id"]
                    if isinstance(oid, int):
                        objs[oid] = obj

    sbin_raw = _read_zip_member_limited(zf, "sbin0", MAX_SBIN_COMPRESSED_BYTES)
    sbin = _decompress_sbin(sbin_raw)
    del sbin_raw, proj_bytes
    return proj, objs, sbin, zip_names


def _closest_point_bary_2d(
    px: float, py: float, x0: float, y0: float, x1: float, y1: float, x2: float, y2: float
) -> Tuple[float, Tuple[float, float, float]]:
    """Exact closest point on 2D triangle -> (dist_sq, (w0, w1, w2))."""
    abx, aby = x1 - x0, y1 - y0
    acx, acy = x2 - x0, y2 - y0
    apx, apy = px - x0, py - y0
    d1 = abx * apx + aby * apy
    d2 = acx * apx + acy * apy
    if d1 <= 0.0 and d2 <= 0.0:
        return apx * apx + apy * apy, (1.0, 0.0, 0.0)

    bpx, bpy = px - x1, py - y1
    d3 = abx * bpx + aby * bpy
    d4 = acx * bpx + acy * bpy
    if d3 >= 0.0 and d4 <= d3:
        return bpx * bpx + bpy * bpy, (0.0, 1.0, 0.0)

    vc = d1 * d4 - d3 * d2
    if vc <= 0.0 and d1 >= 0.0 and d3 <= 0.0:
        v = d1 / (d1 - d3)
        qx, qy = x0 + v * abx, y0 + v * aby
        return (px - qx) ** 2 + (py - qy) ** 2, (1.0 - v, v, 0.0)

    cpx, cpy = px - x2, py - y2
    d5 = abx * cpx + aby * cpy
    d6 = acx * cpx + acy * cpy
    if d6 >= 0.0 and d5 <= d6:
        return cpx * cpx + cpy * cpy, (0.0, 0.0, 1.0)

    vb = d5 * d2 - d1 * d6
    if vb <= 0.0 and d2 >= 0.0 and d6 <= 0.0:
        w = d2 / (d2 - d6)
        qx, qy = x0 + w * acx, y0 + w * acy
        return (px - qx) ** 2 + (py - qy) ** 2, (1.0 - w, 0.0, w)

    va = d3 * d6 - d5 * d4
    if va <= 0.0 and (d4 - d3) >= 0.0 and (d5 - d6) >= 0.0:
        w = (d4 - d3) / ((d4 - d3) + (d5 - d6))
        qx, qy = x1 + w * (x2 - x1), y1 + w * (y2 - y1)
        return (px - qx) ** 2 + (py - qy) ** 2, (0.0, 1.0 - w, w)

    denom = va + vb + vc
    if abs(denom) < 1e-12:
        return apx * apx + apy * apy, (1.0, 0.0, 0.0)
    inv = 1.0 / denom
    v = vb * inv
    w = vc * inv
    return 0.0, (1.0 - v - w, v, w)


def _point_bary_in_2d_mesh(px: float, py: float, host_pos: Tuple[float, ...], host_tri: Tuple[int, ...]) -> Tuple[List[int], List[float]]:
    """Find exact containing or nearest triangle point and barycentric weights in host 2D mesh."""
    best_verts = [int(host_tri[0]), int(host_tri[1]), int(host_tri[2])]
    best_bary = [1.0, 0.0, 0.0]
    best_d2 = float("inf")
    nf = len(host_tri) // 3
    for t in range(nf):
        i0, i1, i2 = host_tri[t * 3], host_tri[t * 3 + 1], host_tri[t * 3 + 2]
        d2, bw = _closest_point_bary_2d(
            px,
            py,
            host_pos[i0 * 3],
            host_pos[i0 * 3 + 1],
            host_pos[i1 * 3],
            host_pos[i1 * 3 + 1],
            host_pos[i2 * 3],
            host_pos[i2 * 3 + 1],
        )
        if d2 < best_d2:
            best_d2 = d2
            best_verts = [int(i0), int(i1), int(i2)]
            best_bary = [float(bw[0]), float(bw[1]), float(bw[2])]
            if d2 <= 1e-10:
                break
    return best_verts, best_bary


def parse_sproj_garment(source: Union[str, bytes, BinaryIO], display_name: str = "") -> bytes:
    """
    Parse a Style3D .sproj into a compact binary bundle (v4):
      [u32 header_len][JSON metadata padded to 4B][4B-aligned binary buffers]
    """
    t0 = time.perf_counter()
    with _open_zip(source) as zf:
        proj, objs, sbin, zip_names = _load_project_and_sbin(zf)

    root = objs.get(1)
    if not root:
        root = next((o for o in objs.values() if "garment" in o and "avatars" in o), {})

    garment_id = root.get("garment")
    garment = objs.get(garment_id, {}) if isinstance(garment_id, int) else {}

    allowed_textures: Set[str] = set()

    # Collect all colorways with bounded activeColorway index + preserved material slots
    colorways: List[Dict[str, Any]] = []
    active_button_mats: Dict[int, List[Optional[int]]] = {}
    active_zipper_cw: Dict[int, Dict[str, Any]] = {}

    cws_id = garment.get("colorWaySet")
    cws = objs.get(cws_id, {}) if isinstance(cws_id, int) else {}
    cw_ids = cws.get("colorWays") or []
    raw_cw_idx = int(cws.get("currentIndex", 0) or 0)
    active_cw_idx = raw_cw_idx if 0 <= raw_cw_idx < len(cw_ids) else 0

    for idx, cwid in enumerate(cw_ids):
        cw = objs.get(cwid, {})
        fab_overrides: Dict[str, Dict[str, Any]] = {}
        piece_uv_mats: Dict[str, List[float]] = {}
        for pair in cw.get("fabricInfoMap") or []:
            if isinstance(pair, list) and len(pair) == 2:
                fid, fiid = pair
                fi = objs.get(fiid, {})
                mfront = fi.get("materialFront")
                mback = fi.get("materialBack")
                if isinstance(mfront, int):
                    md = _extract_material(objs, mfront, zip_names, allowed_textures)
                    if isinstance(mback, int) and mback != mfront:
                        md["backColor"] = _extract_material(objs, mback, zip_names, allowed_textures)["color"]
                    fab_overrides[str(fid)] = md
        for pair in cw.get("clothPieceFabricMatrixMap") or []:
            if isinstance(pair, list) and len(pair) == 2 and isinstance(pair[1], list) and pair[1]:
                first_m = pair[1][0]
                if isinstance(first_m, list) and len(first_m) == 16:
                    piece_uv_mats[str(pair[0])] = _safe_matrix16(first_m)
        if idx == active_cw_idx:
            for pair in cw.get("buttonStyleInfoMap") or []:
                if isinstance(pair, list) and len(pair) == 2:
                    bsid, bci = pair
                    mats = objs.get(bci, {}).get("materials") or []
                    if isinstance(mats, list) and mats:
                        # P1 fix: preserve None slots so subMesh material indices never shift
                        active_button_mats[bsid] = [int(m) if isinstance(m, int) and m > 0 else None for m in mats]
            for pair in cw.get("zipperStyleInfoMap") or []:
                if isinstance(pair, list) and len(pair) == 2:
                    zsid, zci = pair
                    zinfo = objs.get(zci, {})
                    if zinfo:
                        active_zipper_cw[zsid] = zinfo
        colorways.append(
            {
                "id": cwid,
                "name": cw.get("_name") or f"Colorway {idx}",
                "fabrics": fab_overrides,
                "pieceFabricMatrices": piece_uv_mats,
            }
        )

    # Identify all zipper clothPiece IDs up front (even if already listed in garment.clothPieces!)
    zipper_cp_ids: Set[int] = set()
    for zid in garment.get("zippers") or []:
        zobj = objs.get(zid, {})
        for side_key in ("leftPiece", "rightPiece"):
            zp = objs.get(zobj.get(side_key), {})
            zcp = zp.get("clothPiece")
            if isinstance(zcp, int) and zcp in objs:
                zipper_cp_ids.add(zcp)

    piece_order: List[int] = []
    seen_pids: Set[int] = set()
    for pid in garment.get("clothPieces") or []:
        if isinstance(pid, int) and pid in objs and pid not in seen_pids:
            piece_order.append(pid)
            seen_pids.add(pid)
    for zcp in sorted(zipper_cp_ids):
        if zcp not in seen_pids:
            piece_order.append(zcp)
            seen_pids.add(zcp)

    packer = BinaryPacker()
    pieces_meta: List[Dict[str, Any]] = []
    fabrics_meta: Dict[str, Dict[str, Any]] = {}
    button_meshes_meta: Dict[str, Dict[str, Any]] = {}
    buttons_meta: List[Dict[str, Any]] = []
    zipper_patches_meta: List[Dict[str, Any]] = []
    zipper_hardware_meta: List[Dict[str, Any]] = []
    piece_id_to_idx: Dict[int, int] = {}
    piece_2d_cache: Dict[int, Tuple[Tuple[float, ...], Tuple[int, ...]]] = {}
    total_verts = 0
    total_tris = 0

    for cpid in piece_order:
        cp = objs.get(cpid)
        if not cp:
            continue
        is_zipper = cpid in zipper_cp_ids
        m2d = objs.get(cp.get("mesh2D"), {})
        m3d = objs.get(cp.get("mesh3D"), {})

        gm_ref = (m2d.get("geoMesh") or {}).get("geoMeshData") or (m2d.get("coarseGeoMesh") or {}).get("geoMeshData")
        if not gm_ref or int(gm_ref.get("size", 0)) < 48:
            continue
        gm_off = int(gm_ref["offset"])
        gm_sz = int(gm_ref["size"])
        if gm_off < 0 or gm_sz < 48 or gm_off + gm_sz > len(sbin):
            raise ValueError(f"Invalid geoMeshData slice on piece {cpid}")
        gm = _parse_geomesh_v6(sbin[gm_off : gm_off + gm_sz])
        if gm["nv"] == 0 or gm["nf"] == 0:
            continue

        pc_ref = (m3d.get("positions") or {}).get("pointCloud")
        pc_enc, pc_bytes = _extract_pointcloud(sbin, pc_ref)
        if pc_enc == "empty":
            pc_enc = "rest2d"
            pc_bytes = gm["pos_bytes"]

        tr_mat = _safe_matrix16(objs.get(m3d.get("transform"), {}).get("matrix"))
        cp_tr_mat = _safe_matrix16(objs.get(cp.get("transform"), {}).get("matrix"))
        # Store baseline fabricTransform separately; colorway overrides apply on top in viewer
        base_fab_mat = _safe_matrix16(objs.get(cp.get("fabricTransform"), {}).get("matrix"))

        fab_id = cp.get("fabric")
        fab_key = str(fab_id) if fab_id is not None else "default"
        if fab_key not in fabrics_meta:
            fab = objs.get(fab_id, {}) if isinstance(fab_id, int) else {}
            mat_id = fab.get("materialFront")
            mat_data = _extract_material(objs, mat_id, zip_names, allowed_textures)
            back_id = fab.get("materialBack")
            if fab.get("hasBackMaterial") and isinstance(back_id, int) and back_id != mat_id:
                mat_data["backColor"] = _extract_material(objs, back_id, zip_names, allowed_textures)["color"]
            phys = objs.get(fab.get("physicalProperty"), {}) if isinstance(fab.get("physicalProperty"), int) else {}
            fabrics_meta[fab_key] = {
                "id": fab_id,
                "name": fab.get("_name") or "Default Fabric",
                **mat_data,
                "physics": {
                    "preset": phys.get("subName") or phys.get("className") or "Default",
                    "weightGsm": _safe_float(phys.get("weight", 0.0)),
                    "thicknessMm": _safe_float(phys.get("thickness", 0.0)),
                    "stretchWarp": _safe_float(phys.get("stretchWarpRatio", 0.0)),
                    "stretchWeft": _safe_float(phys.get("stretchWeftRatio", 0.0)),
                    "bendingWarp": _safe_float(phys.get("bendingWarpRatio", 0.0)),
                    "bendingWeft": _safe_float(phys.get("bendingWeftRatio", 0.0)),
                    "bendingBias": _safe_float(phys.get("bendingBiasRatio", 0.0)),
                    "shearing": _safe_float(phys.get("shearing", 0.0)),
                    "frictionStatic": _safe_float(phys.get("staticFrictionCoefficient", 0.0)),
                    "frictionDynamic": _safe_float(phys.get("dynamicFrictionCoefficient", 0.0)),
                },
            }

        sim_prop = objs.get(cp.get("simProperty"), {}) if isinstance(cp.get("simProperty"), int) else {}
        cp_prop = objs.get(cp.get("clothPieceProperty"), {}) if isinstance(cp.get("clothPieceProperty"), int) else {}

        draco_slice = packer.add(pc_bytes)
        pos2d_slice = packer.add(gm["pos_bytes"])
        uv_slice = packer.add(gm["uv_bytes"])
        tri_pos_slice = packer.add(gm["tri_pos_bytes"])
        uv_same_as_pos = gm["tri_uv_bytes"] == gm["tri_pos_bytes"] or not gm["tri_uv_bytes"]
        tri_uv_slice = None if uv_same_as_pos else packer.add(gm["tri_uv_bytes"])

        total_verts += gm["nv"]
        total_tris += gm["nf"]

        piece_idx = len(pieces_meta)
        piece_id_to_idx[cpid] = piece_idx
        if is_zipper:
            piece_2d_cache[cpid] = (
                struct.unpack_from(f"<{gm['nv']*3}f", gm["pos_bytes"], 0),
                struct.unpack_from(f"<{gm['nf']*3}I", gm["tri_pos_bytes"], 0),
            )

        pieces_meta.append(
            {
                "id": cpid,
                "name": cp.get("_name") or f"Piece_{cpid}",
                "fabricId": fab_key,
                "fabricName": fabrics_meta[fab_key]["name"],
                "isZipper": is_zipper,
                "isInverted": bool(cp.get("isInverted", False)),
                "isFlipOrientationally3D": bool(cp.get("isFlipOrientationally3D", False)),
                "nv": gm["nv"],
                "nuv": gm["nuv"],
                "nf": gm["nf"],
                "pcEncoding": pc_enc,
                "sim": {
                    "particleDistanceMm": _safe_float(cp_prop.get("particleDistance", 0.0)),
                    "collisionLayer": int(sim_prop.get("collisionLayer", 0) or 0),
                    "thicknessMm": _safe_float(sim_prop.get("thickness", 0.0)),
                    "shrinkageWarp": _safe_float(sim_prop.get("shrinkageWarpRatio", 1.0), 1.0),
                    "shrinkageWeft": _safe_float(sim_prop.get("shrinkageWeftRatio", 1.0), 1.0),
                    "pressure": _safe_float(sim_prop.get("pressure", 0.0)),
                    "isFrozen": bool(sim_prop.get("isFrozen", False)),
                    "isSolidify": bool(sim_prop.get("isSolidify", False)),
                    "isStrengthen": bool(sim_prop.get("isStrengthen", False)),
                },
                "matrix3D": tr_mat,
                "matrix2D": cp_tr_mat,
                "fabricMatrix": base_fab_mat,
                "buffers": {
                    "pc3d": draco_slice,
                    "pos2d": pos2d_slice,
                    "uv": uv_slice,
                    "triPos": tri_pos_slice,
                    "triUv": tri_uv_slice,
                },
            }
        )

        # Extract 3D buttons anchored to this cloth piece
        for bid in cp.get("buttons") or []:
            bobj = objs.get(bid)
            if not bobj:
                continue
            fverts = bobj.get("faceVertices")
            bary = bobj.get("barycentric")
            bsid = bobj.get("buttonStyle")
            if not (isinstance(fverts, list) and len(fverts) == 3 and isinstance(bary, list) and len(bary) == 3):
                continue
            fv_ints = [int(v) for v in fverts]
            if any(v < 0 or v >= gm["nv"] for v in fv_ints):
                continue
            style_key = str(bsid)
            if style_key not in button_meshes_meta and isinstance(bsid, int) and bsid in objs:
                bstyle = objs[bsid]
                dm = objs.get(bstyle.get("dynamicMesh"), {})
                bgm_ref = (dm.get("geoMesh") or {}).get("geoMeshData")
                if bgm_ref and int(bgm_ref.get("size", 0)) >= 48:
                    boff, bsz = int(bgm_ref["offset"]), int(bgm_ref["size"])
                    if 0 <= boff and boff + bsz <= len(sbin):
                        bgm = _parse_geomesh_v6(sbin[boff : boff + bsz])
                        if bgm["nv"] > 0 and bgm["nf"] > 0:
                            cw_mats = active_button_mats.get(bsid) or []
                            sub_list = []
                            for s_idx, smid in enumerate(dm.get("subMeshes") or []):
                                sm = objs.get(smid, {})
                                sf = int(sm.get("startFace", 0))
                                fc = int(sm.get("faceCount", 0))
                                if sf < 0 or fc <= 0 or sf + fc > bgm["nf"]:
                                    continue
                                cw_override = cw_mats[s_idx] if s_idx < len(cw_mats) else None
                                mat_id = cw_override if cw_override is not None else sm.get("material")
                                sub_list.append(
                                    {
                                        "startFace": sf,
                                        "faceCount": fc,
                                        "material": _extract_material(objs, mat_id, zip_names, allowed_textures),
                                    }
                                )
                            button_meshes_meta[style_key] = {
                                "styleId": bsid,
                                "name": bstyle.get("_name") or f"Button_{bsid}",
                                "nv": bgm["nv"],
                                "nf": bgm["nf"],
                                "subMeshes": sub_list,
                                "buffers": {
                                    "pos": packer.add(bgm["pos_bytes"]),
                                    "tri": packer.add(bgm["tri_pos_bytes"]),
                                },
                            }
            if style_key in button_meshes_meta:
                buttons_meta.append(
                    {
                        "id": bid,
                        "name": bobj.get("_name") or f"Button_{bid}",
                        "pieceIdx": piece_idx,
                        "styleKey": style_key,
                        "faceVertices": fv_ints,
                        "barycentric": [_safe_float(w, 1 / 3) for w in bary],
                        "angle": _safe_float(bobj.get("angle", 0.0)),
                        "invert": bool(bobj.get("invert", False)),
                    }
                )

    # Extract Zipper Teeth Patches (respecting triUv if different!) + 3D Slider & Puller
    for zid in garment.get("zippers") or []:
        zobj = objs.get(zid, {})
        zstyle_id = zobj.get("style")
        zstyle = objs.get(zstyle_id, {}) if isinstance(zstyle_id, int) else {}
        zprop = objs.get(zobj.get("property"), {}) if isinstance(zobj.get("property"), int) else {}
        zcw = active_zipper_cw.get(zstyle_id, {}) if isinstance(zstyle_id, int) else {}

        teeth_mat_id = zcw.get("pullTeethMaterial")
        teeth_mat = _extract_material(objs, teeth_mat_id, zip_names, allowed_textures)
        if teeth_mat.get("diffuse"):
            teeth_mat["diffuse"]["width"] = 1.0
            teeth_mat["diffuse"]["height"] = 1.0
            teeth_mat["diffuse"]["angle"] = 0.0
        if teeth_mat.get("normal"):
            teeth_mat["normal"]["width"] = 1.0
            teeth_mat["normal"]["height"] = 1.0

        for side_key in ("leftPiece", "rightPiece"):
            zp = objs.get(zobj.get(side_key), {})
            zcp_id = zp.get("clothPiece")
            pat = objs.get(zp.get("patch"), {})
            if not (isinstance(zcp_id, int) and zcp_id in piece_id_to_idx and zcp_id in piece_2d_cache and pat):
                continue
            pgm_ref = (pat.get("geoMesh") or {}).get("geoMeshData")
            if not pgm_ref or int(pgm_ref.get("size", 0)) < 48:
                continue
            poff, psz = int(pgm_ref["offset"]), int(pgm_ref["size"])
            if poff < 0 or poff + psz > len(sbin):
                continue
            pgm = _parse_geomesh_v6(sbin[poff : poff + psz])
            if pgm["nv"] == 0 or pgm["nf"] == 0:
                continue
            host_pos2d, host_tri = piece_2d_cache[zcp_id]
            p_pos2d = struct.unpack_from(f"<{pgm['nv']*3}f", pgm["pos_bytes"], 0)
            p_uvs = struct.unpack_from(f"<{pgm['nuv']*3}f", pgm["uv_bytes"], 0)
            p_tri_pos = struct.unpack_from(f"<{pgm['nf']*3}I", pgm["tri_pos_bytes"], 0)
            p_tri_uv = (
                struct.unpack_from(f"<{pgm['nf']*3}I", pgm["tri_uv_bytes"], 0)
                if pgm["tri_uv_bytes"]
                else p_tri_pos
            )

            # Build per-vertex binding; if tri_uv != tri_pos, expand per triangle corner cleanly
            if p_tri_uv == p_tri_pos:
                bind_verts: List[int] = []
                bind_bary: List[float] = []
                uv2_vals: List[float] = []
                for vi in range(pgm["nv"]):
                    fv, bw = _point_bary_in_2d_mesh(p_pos2d[vi * 3], p_pos2d[vi * 3 + 1], host_pos2d, host_tri)
                    bind_verts.extend(fv)
                    bind_bary.extend(bw)
                    uv2_vals.append(p_uvs[vi * 3] if vi * 3 < len(p_uvs) else 0.0)
                    uv2_vals.append(p_uvs[vi * 3 + 1] if vi * 3 + 1 < len(p_uvs) else 0.0)
                out_nv = pgm["nv"]
                out_tri_bytes = pgm["tri_pos_bytes"]
            else:
                v_cache = [
                    _point_bary_in_2d_mesh(p_pos2d[vi * 3], p_pos2d[vi * 3 + 1], host_pos2d, host_tri)
                    for vi in range(pgm["nv"])
                ]
                bind_verts = []
                bind_bary = []
                uv2_vals = []
                for c_idx in range(len(p_tri_pos)):
                    fv, bw = v_cache[p_tri_pos[c_idx]]
                    ui = p_tri_uv[c_idx]
                    bind_verts.extend(fv)
                    bind_bary.extend(bw)
                    uv2_vals.append(p_uvs[ui * 3] if ui * 3 < len(p_uvs) else 0.0)
                    uv2_vals.append(p_uvs[ui * 3 + 1] if ui * 3 + 1 < len(p_uvs) else 0.0)
                out_nv = len(p_tri_pos)
                out_tri_bytes = struct.pack(f"<{out_nv}I", *range(out_nv))

            zipper_patches_meta.append(
                {
                    "id": pat.get("_id"),
                    "name": pat.get("_name") or f"ZipperPatch_{side_key}",
                    "hostPieceIdx": piece_id_to_idx[zcp_id],
                    "nv": out_nv,
                    "nf": pgm["nf"],
                    "material": teeth_mat,
                    "buffers": {
                        "bindVerts": packer.add(struct.pack(f"<{len(bind_verts)}I", *bind_verts)),
                        "bindBary": packer.add(struct.pack(f"<{len(bind_bary)}f", *bind_bary)),
                        "uv": packer.add(struct.pack(f"<{len(uv2_vals)}f", *uv2_vals)),
                        "tri": packer.add(out_tri_bytes),
                    },
                }
            )

        on_left = bool(zprop.get("isSliderOnLeft", True))
        host_zp = objs.get(zobj.get("leftPiece" if on_left else "rightPiece"), {})
        host_cp_id = host_zp.get("clothPiece")
        if isinstance(host_cp_id, int) and host_cp_id in piece_id_to_idx and host_cp_id in piece_2d_cache:
            host_pos2d, host_tri = piece_2d_cache[host_cp_id]
            xs = host_pos2d[0::3]
            ys = host_pos2d[1::3]
            min_y, max_y = min(ys), max(ys)
            inner_x = max(xs) if on_left else min(xs)
            ratio = max(0.0, min(1.0, _safe_float(zprop.get("sliderRatioOnEdge", 1.0), 1.0)))
            if zprop.get("reverseZipDirection"):
                ratio = 1.0 - ratio
            anchor_y = min_y + (max_y - min_y) * ratio
            a_fv, a_bw = _point_bary_in_2d_mesh(inner_x, anchor_y, host_pos2d, host_tri)
            dy_step = -5.0 if anchor_y - 5.0 >= min_y else 5.0
            t_fv, t_bw = _point_bary_in_2d_mesh(inner_x, anchor_y + dy_step, host_pos2d, host_tri)

            slider_obj = objs.get(zstyle.get("slider"), {})
            puller_obj = objs.get(zstyle.get("puller"), {})
            connect_pt = slider_obj.get("connectPoint") or [0.0, -7.36, 4.19]

            hw_parts = []
            for part_name, part_obj, mat_ids, local_off in (
                ("slider", slider_obj, zcw.get("sliderMaterials") or [], [0.0, 0.0, 0.0]),
                ("puller", puller_obj, zcw.get("pullerMaterials") or [], [_safe_float(c, 0.0) for c in connect_pt[:3]]),
            ):
                ms = objs.get(part_obj.get("modelStyle"), {})
                dms = ms.get("dynamicMeshs") or []
                for dm_idx, dm_id in enumerate(dms):
                    dm = objs.get(dm_id, {})
                    hgm_ref = (dm.get("geoMesh") or {}).get("geoMeshData")
                    if not hgm_ref or int(hgm_ref.get("size", 0)) < 48:
                        continue
                    hoff, hsz = int(hgm_ref["offset"]), int(hgm_ref["size"])
                    if hoff < 0 or hoff + hsz > len(sbin):
                        continue
                    hgm = _parse_geomesh_v6(sbin[hoff : hoff + hsz])
                    if hgm["nv"] == 0 or hgm["nf"] == 0:
                        continue
                    mid = mat_ids[dm_idx] if dm_idx < len(mat_ids) and isinstance(mat_ids[dm_idx], int) else (
                        mat_ids[0] if mat_ids and isinstance(mat_ids[0], int) else None
                    )
                    hmat = _extract_material(objs, mid, zip_names, allowed_textures)
                    if mid is None:
                        hmat["color"] = [0.78, 0.80, 0.84, 1.0]
                        hmat["metalness"] = 0.8
                        hmat["roughness"] = 0.28
                    hw_parts.append(
                        {
                            "name": f"{zobj.get('_name', 'Zipper')}_{part_name}_{dm_idx}",
                            "nv": hgm["nv"],
                            "nf": hgm["nf"],
                            "localOffsetMm": local_off,
                            "material": hmat,
                            "buffers": {
                                "pos": packer.add(hgm["pos_bytes"]),
                                "tri": packer.add(hgm["tri_pos_bytes"]),
                            },
                        }
                    )
            if hw_parts:
                zipper_hardware_meta.append(
                    {
                        "id": zid,
                        "name": zobj.get("_name") or f"Zipper_{zid}",
                        "hostPieceIdx": piece_id_to_idx[host_cp_id],
                        "anchorVerts": a_fv,
                        "anchorBary": a_bw,
                        "tangentVerts": t_fv,
                        "tangentBary": t_bw,
                        "tangentSign": -1.0 if dy_step < 0 else 1.0,
                        "parts": hw_parts,
                    }
                )

    has_avatar = bool(root.get("avatars"))
    avatar_name = ""
    if has_avatar:
        av = objs.get(root["avatars"][0], {})
        avatar_name = av.get("_name") or "Avatar"

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)

    meta = {
        "format": "style3d-sproj-lite-v4",
        "fileName": display_name or proj.get("_fileName") or "Garment",
        "garmentName": garment.get("_name") or proj.get("_fileName") or "Garment",
        "appVersion": proj.get("_appVersion") or "",
        "saveTime": proj.get("_saveTime") or "",
        "parseMs": elapsed_ms,
        "pieceCount": len(pieces_meta),
        "buttonCount": len(buttons_meta),
        "zipperPatchCount": len(zipper_patches_meta),
        "zipperHardwareCount": len(zipper_hardware_meta),
        "totalVerts": total_verts,
        "totalTris": total_tris,
        "hasAvatar": has_avatar,
        "avatarName": avatar_name,
        "allowedTextures": sorted(allowed_textures),
        "simInfo": {
            "animState": int(root.get("animState", 0) or 0),
            "simulationType": int(root.get("simulationType", 0) or 0),
            "seamPairs": len(garment.get("connectPairs") or []),
            "animationFrames": len(root.get("animationRecords") or []),
        },
        "fabrics": fabrics_meta,
        "colorways": colorways,
        "activeColorway": active_cw_idx,
        "pieces": pieces_meta,
        "buttonMeshes": button_meshes_meta,
        "buttons": buttons_meta,
        "zipperPatches": zipper_patches_meta,
        "zipperHardware": zipper_hardware_meta,
    }

    result = packer.pack_with_header(meta)
    del proj, objs, sbin
    gc.collect()
    return result


def parse_sproj_avatar(source: Union[str, bytes, BinaryIO], include_accessories: bool = False) -> bytes:
    """Lazy-load avatar body meshes (type 0) and optionally hair/shoes (type 1, 2)."""
    t0 = time.perf_counter()
    with _open_zip(source) as zf:
        proj, objs, sbin, _ = _load_project_and_sbin(zf)

    root = objs.get(1) or next((o for o in objs.values() if "avatars" in o), {})
    packer = BinaryPacker()
    meshes_meta: List[Dict[str, Any]] = []

    for aid in root.get("avatars") or []:
        av = objs.get(aid, {})
        av_mat = _safe_matrix16(objs.get(av.get("transform"), {}).get("matrix"))

        for smid in av.get("currentSkinnedMeshes") or []:
            sm = objs.get(smid, {})
            sm_type = int(sm.get("type", 0))
            if not include_accessories and sm_type != 0:
                continue
            dm = objs.get(sm.get("mesh"), {})
            gm_ref = (dm.get("geoMesh") or {}).get("geoMeshData")
            if not gm_ref or int(gm_ref.get("size", 0)) < 48:
                continue
            off, sz = int(gm_ref["offset"]), int(gm_ref["size"])
            if off < 0 or off + sz > len(sbin):
                continue
            gm = _parse_geomesh_v6(sbin[off : off + sz])
            if gm["nv"] == 0 or gm["nf"] == 0:
                continue

            pos_slice = packer.add(gm["pos_bytes"])
            tri_slice = packer.add(gm["tri_pos_bytes"])
            meshes_meta.append(
                {
                    "id": smid,
                    "name": sm.get("_name") or f"AvatarMesh_{smid}",
                    "type": sm_type,
                    "nv": gm["nv"],
                    "nf": gm["nf"],
                    "matrix": av_mat,
                    "buffers": {"pos": pos_slice, "tri": tri_slice},
                }
            )

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    meta = {"format": "style3d-avatar-lite-v1", "parseMs": elapsed_ms, "meshes": meshes_meta}
    result = packer.pack_with_header(meta)
    del proj, objs, sbin
    gc.collect()
    return result


def read_sproj_texture(source: Union[str, bytes, BinaryIO], tex_name: str) -> Optional[Tuple[bytes, str]]:
    """Read a validated image texture from .sproj with strict size & magic-byte checks."""
    low = tex_name.lower()
    if not low.endswith((".png", ".jpg", ".jpeg", ".webp")):
        return None
    with _open_zip(source) as zf:
        if tex_name not in zf.namelist():
            return None
        data = _read_zip_member_limited(zf, tex_name, MAX_TEXTURE_BYTES)

    # Validate actual image magic bytes
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return data, "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return data, "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return data, "image/webp"
    return None


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("Usage: python3 sproj_parser.py [--garment|--avatar|--avatar-acc|--tex] <file.sproj> [arg]", file=sys.stderr)
        sys.exit(1)

    mode = "summary"
    args = sys.argv[1:]
    if args[0] in ("--garment", "--avatar", "--avatar-acc", "--tex"):
        mode = args[0]
        args = args[1:]

    target = args[0]
    if mode == "--tex":
        if len(args) < 2:
            sys.exit(2)
        tex = read_sproj_texture(target, args[1])
        if not tex:
            sys.exit(3)
        data, mime = tex
        hdr = json.dumps({"mime": mime}).encode("utf-8")
        sys.stdout.buffer.write(struct.pack("<I", len(hdr)) + hdr + data)
        sys.exit(0)

    disp = args[1] if len(args) > 1 else os.path.basename(target)
    try:
        if mode == "--garment":
            sys.stdout.buffer.write(parse_sproj_garment(target, disp))
        elif mode == "--avatar":
            sys.stdout.buffer.write(parse_sproj_avatar(target, include_accessories=False))
        elif mode == "--avatar-acc":
            sys.stdout.buffer.write(parse_sproj_avatar(target, include_accessories=True))
        else:
            blob = parse_sproj_garment(target, disp)
            hlen = struct.unpack_from("<I", blob, 0)[0]
            hdr = json.loads(blob[4 : 4 + hlen])
            print(
                f"Parsed {hdr['fileName']}: {hdr['pieceCount']} pieces, {hdr['buttonCount']} buttons, "
                f"{hdr['zipperPatchCount']} zipperPatches, {hdr['zipperHardwareCount']} zipperHw, "
                f"{hdr['totalVerts']} verts, {hdr['totalTris']} tris, "
                f"parse={hdr['parseMs']} ms, compact bundle={len(blob)/1024:.1f} KB"
            )
    except (ValueError, zipfile.BadZipFile, json.JSONDecodeError, KeyError, struct.error) as exc:
        print(f"Invalid .sproj archive: {exc}", file=sys.stderr)
        sys.exit(2)
