"""Orthographic pictures of the head's bare texture, and painting them back onto its atlas."""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

SIZE = 1024


@dataclass
class View:
    name: str
    yaw: float  # degrees; 0 looks at the face, 90 at the viewer's right side
    pitch: float
    centre: tuple[float, float, float]
    span: float  # width of the picture in rig units
    prompt: str

    def basis(self):
        a, b = np.radians(self.yaw), np.radians(self.pitch)
        fwd = np.array([np.sin(a) * np.cos(b), np.sin(b), np.cos(a) * np.cos(b)])  # towards the camera
        right = np.array([np.cos(a), 0, -np.sin(a)])
        return right, np.cross(fwd, right), fwd

    def project(self, p):
        r, u, f = self.basis()
        q = p - np.array(self.centre)
        k = SIZE / self.span
        return q @ r * k + SIZE / 2 - 0.5, SIZE / 2 - 0.5 - q @ u * k, q @ f


def raster(px, py, attrs, size, depth=None):
    """Interpolates per-corner `attrs` (T, 3, C) over triangles; nearest wins when `depth` is given."""
    out = np.zeros((size, size, attrs.shape[2]), np.float32)
    zb = np.full((size, size), -1e9, np.float32)
    lo = np.maximum(np.floor(np.c_[px.min(1), py.min(1)]).astype(int), 0)
    hi = np.minimum(np.ceil(np.c_[px.max(1), py.max(1)]).astype(int), size - 1)
    det = (py[:, 1] - py[:, 2]) * (px[:, 0] - px[:, 2]) + (px[:, 2] - px[:, 1]) * (py[:, 0] - py[:, 2])
    for t in np.where((hi >= lo).all(1) & (np.abs(det) > 1e-9))[0]:
        (a, c), (b, d) = lo[t], hi[t]
        gx, gy = np.arange(a, b + 1)[None], np.arange(c, d + 1)[:, None]
        x, y, k = px[t], py[t], det[t]
        l0 = ((y[1] - y[2]) * (gx - x[2]) + (x[2] - x[1]) * (gy - y[2])) / k
        l1 = ((y[2] - y[0]) * (gx - x[2]) + (x[0] - x[2]) * (gy - y[2])) / k
        l2 = 1 - l0 - l1
        z = l0 * depth[t, 0] + l1 * depth[t, 1] + l2 * depth[t, 2] if depth is not None else np.zeros_like(l0)
        box = zb[c : d + 1, a : b + 1]
        ok = (np.minimum(np.minimum(l0, l1), l2) >= -1e-4) & (z > box)
        if not ok.any():
            continue
        box[ok] = z[ok]
        out[c : d + 1, a : b + 1][ok] = l0[ok, None] * attrs[t, 0] + l1[ok, None] * attrs[t, 1] + l2[ok, None] * attrs[t, 2]
    return out, zb


def shoot(view: View, parts):
    """The bare textures as this view sees them, with the shared depth buffer. `parts` is (mesh, texture)s."""
    img = np.full((SIZE, SIZE, 3), 128, np.uint8)
    depth = np.full((SIZE, SIZE), -1e9, np.float32)
    for mesh, texture in parts:
        px, py, z = view.project(mesh["p"])
        f = mesh["f"]
        f = f[mesh["n"][f].mean(1) @ view.basis()[2] > -0.2]
        uv, zb = raster(px[f], py[f], mesh["uv"][f], SIZE, z[f])
        h, w = texture.shape[:2]
        seen = cv2.remap(texture, uv[..., 0] * w - 0.5, uv[..., 1] * h - 0.5, cv2.INTER_LINEAR)
        front = zb > depth
        img[front] = seen[front]
        depth[front] = zb[front]
    return img, depth


def texel_map(mesh, size):
    """Position and normal of every atlas texel."""
    f = mesh["f"]
    uv = mesh["uv"][f] * size - 0.5
    attrs = np.concatenate([mesh["p"][f], mesh["n"][f], np.ones((len(f), 3, 1))], -1)
    out, _ = raster(uv[..., 0], uv[..., 1], attrs, size)
    return out[..., :3], out[..., 3:6], out[..., 6] > 0


def smoothstep(a, b, v):
    t = np.clip((v - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def match_colour(new, old, seen, sigma=26):
    """Keeps the new picture's fine detail and the old one's overall colour."""
    w = seen.astype(np.float32)
    blur = lambda im: cv2.GaussianBlur(im.astype(np.float32) * w[..., None], (0, 0), sigma) / np.maximum(
        cv2.GaussianBlur(w, (0, 0), sigma), 1e-3
    )[..., None]
    return np.clip(new.astype(np.float32) + blur(old) - blur(new), 0, 255)


def paint(view: View, picture, zb, atlas, texels, best):
    """Blends a picture into `atlas` where this view saw the surface more squarely than any before (`best`)."""
    pos, nrm, used = texels
    ys, xs = np.where(used)
    p, n = pos[ys, xs], nrm[ys, xs]
    px, py, z = view.project(p)
    n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-6)
    inside = (px > 6) & (px < SIZE - 7) & (py > 6) & (py < SIZE - 7)
    xi, yi = np.clip(np.round(px).astype(int), 0, SIZE - 1), np.clip(np.round(py).astype(int), 0, SIZE - 1)
    far = cv2.erode(np.where(zb < -1e8, 1e3, zb).astype(np.float32), np.ones((3, 3)))
    front = z > far[yi, xi] - 0.012
    seen = cv2.erode((zb > -1e8).astype(np.uint8), np.ones((9, 9)))
    edge = np.minimum(np.minimum(px, SIZE - px), np.minimum(py, SIZE - py))
    w = smoothstep(0.25, 0.6, n @ view.basis()[2]) * front * inside * seen[yi, xi] * smoothstep(6, 90, edge)
    # OpenCV caps a row at 32767, so look the texels up as a block.
    grid = lambda v: np.resize(v.astype(np.float32), (-(-len(v) // 4096), 4096))
    col = cv2.remap(picture.astype(np.float32), grid(px), grid(py), cv2.INTER_CUBIC).reshape(-1, 3)[: len(px)]
    gain = smoothstep(-0.05, 0.12, w - best[ys, xs]) * w
    atlas[ys, xs] = np.clip(atlas[ys, xs] * (1 - gain[:, None]) + np.clip(col, 0, 255) * gain[:, None], 0, 255)
    best[ys, xs] = np.maximum(best[ys, xs], w)
