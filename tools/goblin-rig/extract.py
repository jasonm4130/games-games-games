"""Stage 1: read the source GLB and rasterise a front-on depth + albedo map of the face."""

from __future__ import annotations

import io
from dataclasses import dataclass

import cv2
import numpy as np
from PIL import Image
from pygltflib import GLTF2

# Face map window in the rig's normalised space (see GOBLIN_LANDMARKS), front is +Z.
X0, X1, Y0, Y1 = -0.36, 0.36, -0.12, 0.60
N = 1440


@dataclass
class Source:
    gltf: GLTF2
    pos: np.ndarray  # normalised positions
    nrm: np.ndarray
    uv: np.ndarray
    faces: np.ndarray
    images: list[np.ndarray]  # RGB albedo, normal, metallic-roughness
    center: np.ndarray
    half: float


def load(path: str) -> Source:
    g = GLTF2().load(path)
    blob = g.binary_blob()
    prim = g.meshes[0].primitives[0]

    def acc(i: int) -> np.ndarray:
        a = g.accessors[i]
        v = g.bufferViews[a.bufferView]
        n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[a.type]
        dt = {5126: np.float32, 5125: np.uint32, 5123: np.uint16}[a.componentType]
        off = (v.byteOffset or 0) + (a.byteOffset or 0)
        stride = v.byteStride or n * dt().itemsize
        raw = np.ndarray((a.count, n), dt, blob, off, (stride, dt().itemsize))
        return raw.copy()

    pos = acc(prim.attributes.POSITION).astype(float)
    lo, hi = pos.min(0), pos.max(0)
    center, half = (lo + hi) / 2, float((hi - lo).max() / 2)
    images = []
    for im in g.images:
        v = g.bufferViews[im.bufferView]
        images.append(
            np.array(Image.open(io.BytesIO(blob[v.byteOffset : v.byteOffset + v.byteLength])).convert("RGB"))
        )
    return Source(
        g,
        (pos - center) / half,
        acc(prim.attributes.NORMAL).astype(float),
        acc(prim.attributes.TEXCOORD_0).astype(float),
        acc(prim.indices).reshape(-1, 3).astype(int),
        images,
        center,
        half,
    )


def atlas_coverage(uv: np.ndarray, faces: np.ndarray, size: int) -> np.ndarray:
    m = np.zeros((size, size), np.uint8)
    for t in np.round(uv[faces] * size * 16).astype(np.int32):
        cv2.fillConvexPoly(m, t, 255, lineType=cv2.LINE_8, shift=4)
    return m


def to_px(x, y):
    return (np.asarray(x) - X0) / (X1 - X0) * (N - 1), (Y1 - np.asarray(y)) / (Y1 - Y0) * (N - 1)


@dataclass
class FaceMap:
    z: np.ndarray
    rgb: np.ndarray
    raw_z: np.ndarray
    frame: np.ndarray


def rasterise(src: Source) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    P = src.pos[src.faces]
    keep = (
        (P[:, :, 0].max(1) > X0)
        & (P[:, :, 0].min(1) < X1)
        & (P[:, :, 1].max(1) > Y0)
        & (P[:, :, 1].min(1) < Y1)
        & (P[:, :, 2].max(1) > 0)
    )
    zb = np.full((N, N), -9.0)
    uvb = np.zeros((N, N, 2))
    for f in np.where(keep)[0]:
        t = P[f]
        px, py = to_px(t[:, 0], t[:, 1])
        a, b = max(int(px.min()), 0), min(int(np.ceil(px.max())), N - 1)
        q, r = max(int(py.min()), 0), min(int(np.ceil(py.max())), N - 1)
        d = (py[1] - py[2]) * (px[0] - px[2]) + (px[2] - px[1]) * (py[0] - py[2])
        if b < a or r < q or abs(d) < 1e-9:
            continue
        gx, gy = np.meshgrid(np.arange(a, b + 1), np.arange(q, r + 1))
        l0 = ((py[1] - py[2]) * (gx - px[2]) + (px[2] - px[1]) * (gy - py[2])) / d
        l1 = ((py[2] - py[0]) * (gx - px[2]) + (px[0] - px[2]) * (gy - py[2])) / d
        l2 = 1 - l0 - l1
        z = l0 * t[0, 2] + l1 * t[1, 2] + l2 * t[2, 2]
        sub = zb[q : r + 1, a : b + 1]
        ok = (np.minimum(np.minimum(l0, l1), l2) >= -1e-6) & (z > sub)
        sub[ok] = z[ok]
        u = src.uv[src.faces[f]]
        uvb[q : r + 1, a : b + 1][ok] = (
            l0[ok, None] * u[0] + l1[ok, None] * u[1] + l2[ok, None] * u[2]
        )
    return zb, uvb, zb > -5


def disc(r: int) -> np.ndarray:
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))


def sample(img: np.ndarray, uvb: np.ndarray) -> np.ndarray:
    s = img.shape[0]
    return cv2.remap(
        img,
        (uvb[..., 0] * s - 0.5).astype(np.float32),
        (uvb[..., 1] * s - 0.5).astype(np.float32),
        cv2.INTER_LINEAR,
    )


# Hand-placed strokes over what the ridge detector cannot see: the wire fused to the nose, and the
# spectacle wire the texture projection painted onto the skin behind it.
WIRE_FUSED = [
    [(-0.055, 0.40), (-0.04, 0.43), (0.0, 0.443), (0.04, 0.435), (0.075, 0.40)],
    [(-0.045, 0.40), (-0.055, 0.35), (-0.08, 0.32), (-0.125, 0.30)],
    [(0.08, 0.40), (0.088, 0.35), (0.115, 0.325), (0.15, 0.30)],
]
WIRE_PAINTED = [
    [(-0.285, 0.385), (-0.297, 0.35), (-0.29, 0.315), (-0.27, 0.285), (-0.24, 0.268), (-0.2, 0.263),
     (-0.16, 0.27), (-0.12, 0.295), (-0.1, 0.32), (-0.087, 0.36), (-0.078, 0.375), (-0.055, 0.365)],
    [(-0.055, 0.372), (-0.02, 0.39), (0.03, 0.388), (0.07, 0.365), (0.1, 0.325), (0.13, 0.29)],
    [(0.13, 0.29), (0.17, 0.275), (0.21, 0.262), (0.25, 0.27), (0.28, 0.295), (0.295, 0.33), (0.34, 0.325)],
    [(0.04, 0.42), (0.07, 0.39), (0.11, 0.345)],
    [(0.275, 0.345), (0.335, 0.345), (0.34, 0.33), (0.285, 0.322)],
]
# Colour the projection smeared down the sides of the nose.
NOSE_SMEAR = [
    [(-0.055, 0.253), (-0.02, 0.236), (0.02, 0.228), (0.06, 0.237), (0.105, 0.258)],
    [(-0.107, 0.3), (-0.108, 0.25)],
    [(0.132, 0.295), (0.128, 0.255)],
]


def strokes(lines, width: float) -> np.ndarray:
    m = np.zeros((N, N), np.uint8)
    for line in lines:
        px, py = to_px(*np.array(line).T)
        pts = np.round(np.c_[px, py]).astype(np.int32)
        cv2.polylines(m, [pts], False, 1, int(width * (N - 1) / (X1 - X0)))
    return m


def fill_skin(rgb: np.ndarray, hole: np.ndarray, shift_px: int = 70) -> np.ndarray:
    """Fill holes with a smooth blend of their surroundings, then re-seed pore and wrinkle detail
    borrowed from neighbouring intact skin."""
    img, w = rgb.astype(np.float32), (hole == 0).astype(np.float32)
    base = img * w[..., None]
    todo = 1 - w
    for sigma in (4, 8, 16, 32, 64):
        ws = cv2.GaussianBlur(w, (0, 0), sigma)
        est = cv2.GaussianBlur(img * w[..., None], (0, 0), sigma) / np.maximum(ws, 1e-6)[..., None]
        take = todo * np.clip((ws - 0.12) / 0.2, 0, 1)
        base += est * take[..., None]
        todo -= take
    base += est * todo[..., None]
    edge = cv2.GaussianBlur((hole > 0).astype(np.float32), (0, 0), 2.5)[..., None]
    base = base * edge + np.where(hole[..., None] > 0, base, img) * (1 - edge)
    base = np.where(hole[..., None] > 0, cv2.GaussianBlur(base, (0, 0), 2), base)
    detail = base - cv2.GaussianBlur(base, (0, 0), 9)
    return np.clip(base + np.roll(detail, -shift_px, axis=0) * edge, 0, 255).astype(np.uint8)


def build_face_map(src: Source) -> FaceMap:
    zb, uvb, hit = rasterise(src)
    ppu = (N - 1) / (X1 - X0)
    yy = Y1 - np.arange(N)[:, None] / ppu
    xx = X0 + np.arange(N)[None, :] / ppu

    # Spectacle wire: a thin ridge standing proud of the skin around the eyes.
    z32 = np.where(hit, zb, 0).astype(np.float32)
    opened = cv2.morphologyEx(z32, cv2.MORPH_OPEN, disc(int(0.02 * ppu)))
    band = (yy > 0.255) & (yy < 0.475) & (np.abs(xx) > 0.03)
    frame = ((z32 - opened > 0.012) & band).astype(np.uint8)
    frame = cv2.dilate(frame, disc(5)) | strokes(WIRE_FUSED, 0.032)

    cov = atlas_coverage(src.uv, src.faces, src.images[0].shape[0])
    cov = cv2.erode(cov, disc(2))
    bad = (sample(cov, uvb) < 250) & hit
    rgb = sample(src.images[0], uvb)
    rgb = cv2.inpaint(rgb, (bad & hit).astype(np.uint8), 4, cv2.INPAINT_TELEA)
    rgb = fill_skin(rgb, frame | strokes(WIRE_PAINTED, 0.021) | strokes(NOSE_SMEAR, 0.013))

    lo, hi = -0.1, 0.8
    z8 = np.clip((z32 - lo) / (hi - lo), 0, 1).astype(np.float32)
    zc = cv2.inpaint((z8 * 65535).astype(np.uint16), frame, 6, cv2.INPAINT_NS).astype(float)
    z = zc / 65535 * (hi - lo) + lo
    return FaceMap(z, rgb, zb, frame)


if __name__ == "__main__":
    import sys

    s = load(sys.argv[1])
    m = build_face_map(s)
    out = sys.argv[2]
    np.savez_compressed(f"{out}/facemap.npz", z=m.z, rgb=m.rgb, raw=m.raw_z, frame=m.frame)
    Image.fromarray(m.rgb).save(f"{out}/face_rgb.png")
    g = np.clip((m.z - 0.1) / 0.55, 0, 1) * 255
    Image.fromarray(g.astype(np.uint8)).save(f"{out}/face_z.png")
