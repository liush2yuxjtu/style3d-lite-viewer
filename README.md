# Style3D Lite Viewer

An ultra-lightweight, zero-dependency, offline-first local 3D viewer and physics diagnostic inspector for **Style3D (`.sproj`)** garment archives — built to inspect draped 3D garments, fabrics, buttons, zippers, and physics metrics directly in the browser without launching Style3D Studio.

## Why This Exists

Opening a `.sproj` file in Style3D Studio just to inspect a draped garment, check seam fit, or export a `.glb` consumes gigabytes of RAM and tens of seconds of startup time. **Style3D Lite Viewer** parses the native `.sproj` container directly in short-lived isolated worker processes and streams compact binary geometry straight to a local Three.js WebGL viewport:

- **Low steady server RAM** — parsing runs in isolated worker subprocesses (`sproj_parser.py`) so CPython arenas are returned to the OS immediately after each parse; steady server RSS stays around ~15–25 MB on macOS/Linux.
- **Zero cloud / CDN calls** — Three.js r170 and Google Draco 1.5.7 WASM are vendored locally in `vendor/` (~1.2 MB total).
- **Native draped physics inspection** — decodes Style3D's saved 3D draped vertex coordinates (`mesh3D.positions.pointCloud`) alongside the 2D rest pattern (`geoMeshData`) to compute real physics diagnostics directly from the saved simulation.

## Features

- **Native `.sproj` Decoder (`sproj_parser.py`)**
  - Extracts `project.json`, Zstandard-compressed `sbin0` binary blobs, and PBR textures (diffuse, normal, roughness, metalness, opacity).
  - Decodes `geoMeshData` v6 2D pattern topology and Draco-compressed 3D draped point clouds with exact column-major `Matrix4` transforms.
  - Supports garment details: **colorways** (cleanly layered on an immutable baseline), **3D buttons** (barycentrically anchored on host triangles with multi-material sub-meshes), **zipper tapes, barycentrically bound teeth patches, and 3D slider/puller hardware**, and **lazy-loaded avatar mannequins**.
- **7 Shading & Physics Diagnostic Modes**
  - **Textured** (PBR), **Clay**, **Pieces**, **Normals**
  - **Strain Map (`S`)** — computes saved 3D edge stretch vs. 2D rest pattern edge length.
  - **Wrinkle Map (`K`)** — computes per-vertex dihedral fold angles across interior shared edges.
  - **Air-Gap / Ease Map (`G`)** — builds an exact 3D Triangle BVH over all avatar body meshes to measure signed clearance in millimeters (even at large standoffs > 200 mm).
- **Interactive Inspection & Export**
  - **2D Pattern ↔ 3D Drape morph slider**, **Explode Pieces**, **Piece Solo / Focus / Visibility**, **Seam Outlines (`O`)**, **Turntable Spin (`Space`)** (garment + avatar locked to a shared stage group), and **Wind & Poke Play (`P`)** for interactive cloth preview.
  - **Clean `.glb` Export** — exports textured PBR meshes with `KHR_texture_transform` UV transforms, zero diagnostic `COLOR_0` vertex colors, and zero selection emissive artifacts (even when triggered from Normals/Strain/Wrinkle/Air-Gap mode).
  - **Local `.glb`, `.gltf`, and `.obj` drag-and-drop** — self-contained local files up to 128 MB (remote external URIs in `.gltf` are blocked).

## Requirements

- **Python 3.9+** (standard library only — no `pip install` required)
- **Zstandard decompressor** — either the `zstd` CLI on `PATH` (recommended) or Python's `zstandard` package:
  - **macOS (Homebrew):** `brew install zstd`
  - **Ubuntu / Debian:** `sudo apt install zstd`
  - **Fedora:** `sudo dnf install zstd`
  - **Windows (winget):** `winget install Facebook.Zstandard` (or `pip install zstandard`)
- Any modern browser with **WebGL 2** enabled

## Quickstart

```bash
git clone https://github.com/liush2yuxjtu/style3d-lite-viewer.git
cd style3d-lite-viewer

# Launch viewer (opens http://127.0.0.1:8765/ in your browser)
./view-style3d /path/to/garment.sproj

# Or run directly with python3 (works on Windows, macOS, and Linux)
python3 server.py /path/to/garment1.sproj /path/to/garment2.sproj
```

You can also start with no arguments and drag-and-drop `.sproj`, `.glb`, or `.obj` files onto the browser window (or click **Open…**).

### CLI Options

```text
usage: server.py [-h] [--host HOST] [--port PORT] [--scan DIR] [--no-open] [files ...]

positional arguments:
  files        Optional .sproj file(s) to register at launch

options:
  --host HOST  Loopback bind host: 127.0.0.1, localhost, or ::1 (default: 127.0.0.1)
  --port PORT  Bind port 0..65535 (default: 8765; falls back to an ephemeral port on EADDRINUSE)
  --scan DIR   Explicit directory to scan for .sproj files (repeatable; disabled by default)
  --no-open    Do not auto-open browser
```

### Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `S` | Strain Map (3D draped vs. 2D rest) |
| `K` | Wrinkle Dihedral Fold Map |
| `G` | Exact BVH Air-Gap vs. Avatar (mm) |
| `O` | Toggle Pattern Seam Outlines |
| `W` | Toggle Wireframe |
| `A` | Toggle Lazy-Loaded Avatar |
| `P` | Toggle Interactive Wind & Poke Play |
| `Space` | Toggle Turntable Spin |
| `1` / `2` / `3` / `4` / `R` | Front / Back / Left / Right / Reset Camera |

## `.sproj` Format Architecture

A Style3D `.sproj` file is a standard ZIP archive containing:

1. `project.json` — `_objectsArrays` scene graph defining pattern pieces (`clothPiece`), fabrics, colorways, buttons, zippers, avatar parts, and binary offset pointers into `sbin0`.
2. `sbin0` — Zstandard-compressed binary blob storing:
   - `geoMeshData` (v6): `[u64 nv][nv × vec3f pos][u64 nn][nn × vec3f norm][u64 nuv][nuv × vec3f uv][u64 nf][nf × uvec3 tri_pos][u64 nf_n][nf_n × uvec3 tri_norm][u64 nf_uv][nf_uv × uvec3 tri_uv]`
   - `mesh3D.positions.pointCloud`: `[u64 len][Base64-encoded Draco point cloud]` in local millimeters, transformed to world space via `mesh3D.transform.matrix` (column-major `Matrix4`, scaled by `0.001` to meters).
3. Embedded textures (`.png`, `.jpg`, `.webp`) referenced by fabric, button, and zipper materials.

## Security Model

Style3D Lite Viewer is designed strictly as a **local loopback desktop tool**:

- **Loopback-only binding**: Refuses any `--host` outside `127.0.0.1`, `localhost`, and `::1`.
- **Per-launch session token**: Generates a random `X-S3D-Token` injected into `/` and required on all `/api/*` endpoints (and `?token=` for `/api/tex`).
- **Host & Origin validation**: Enforces exact bound `Host` and `Origin` checks to mitigate DNS rebinding and cross-origin local requests.
- **No default disk scanning & no arbitrary path API**: Only files passed on the CLI, explicitly added via `--scan DIR`, or uploaded via the browser are accessible; `/api/files` never exposes absolute local paths.
- **Bounded isolated parsing**: Archive parsing runs in a concurrency-limited subprocess with strict timeouts, stdout caps, ZIP entry/member size limits, streaming bounded Zstd decompression, non-finite JSON rejection, texture whitelisting, and image magic-byte validation.
- **Strict browser CSP**: `default-src 'self'` with no external network fetches; `.gltf` external remote URIs are blocked by a `LoadingManager` URL modifier.

## External Format Notes

- **`.sproj`**: Full native support including draped 3D geometry, 2D patterns, fabrics, colorways, buttons, zippers, avatar, and all physics diagnostic modes.
- **`.glb` / `.obj`**: Supported via drag-and-drop or **Open…** for quick geometry inspection.
- **`.gltf`**: Self-contained files (embedded data URIs) up to 128 MB are supported; external `.bin` or image URI sidecars are intentionally blocked in the browser for isolation.
- **UV Transform Note**: For fabrics with uniform scale (`width == height`) or zero rotation (`angle == 0`), Three.js texture transforms and glTF `KHR_texture_transform` are mathematically identical; non-uniform scale combined with non-zero rotation may exhibit minor UV-order differences in some third-party glTF viewers.

## Running Tests

```bash
python3 -m unittest discover -s tests -v
```

The test suite generates synthetic `.sproj` archives in temporary directories and verifies the binary parser, archive safety limits, HTTP security headers/auth/host/origin/upload handling, and JS geometry math without requiring any proprietary garment files.

## Benchmarking Methodology

Because parse time and memory usage depend heavily on triangle count, texture resolution, and hardware, this README avoids hard-coded universal latency numbers. To measure on your own `.sproj` files:

1. Launch `./view-style3d --no-open /path/to/your.sproj`.
2. Inspect the top HUD pills (`Load … ms`, `Tris …`, `Server … MB`, `FPS …`) or query `/api/stats` with the session token.

## License

MIT License — see [LICENSE](LICENSE).

Vendored third-party libraries (Three.js r170 and Google Draco 1.5.7) and their full licenses and checksums are documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
