"""Build the talking Rules Goblin: `uv run build.py` -> apps/worker/public/art/goblin-3d-v3.glb

The image-to-3D source is one sealed shell with painted-on eyes, teeth and spectacles. This swaps
the front of the face for a clean patch with real openings, adds the parts that belong behind and in
front of it, and bakes the facial poses as morph targets. Left/right mean the viewer's.
"""

from __future__ import annotations

import io
import sys
from pathlib import Path

import cv2
import numpy as np
import triangle
from matplotlib.path import Path as Poly
from PIL import Image
from pygltflib import (
    GLTF2, Accessor, Sparse, AccessorSparseIndices, AccessorSparseValues, Asset, Attributes,
    Buffer, BufferView, Image as GImage, Material, Mesh, Node, NormalMaterialTexture,
    PbrMetallicRoughness, Primitive, Sampler, Scene, Texture, TextureInfo,
)
from scipy.ndimage import distance_transform_edt, map_coordinates

import extract as ex
import hair as hr
import shape as sh
import views

HERE = Path(__file__).parent
OUT = HERE / "../../apps/worker/public/art/goblin-3d-v3.glb"

# Outline of the replaced face: inside the sideburns, under the cap, above the throat.
BORDER = np.array([
    (-0.285, 0.34), (-0.28, 0.2), (-0.25, 0.1), (-0.19, 0.01), (-0.1, -0.035), (0, -0.045),
    (0.1, -0.035), (0.19, 0.01), (0.25, 0.1), (0.28, 0.2), (0.29, 0.34), (0.285, 0.44),
    (0.27, 0.53), (0.2, 0.575), (0, 0.585), (-0.22, 0.575), (-0.275, 0.53), (-0.285, 0.44),
])
SEAM_DIP = 0.006
# Over the bare forehead and throat the patch lies on top instead, and fades out over this width.
FADE = 0.04


def faded(y):
    """Where along the border the patch fades out (1) rather than tucks under the hair (0)."""
    return np.maximum(sh.smoothstep(0.5, 0.54, y), sh.smoothstep(0.03, 0.0, y))


RNG = np.random.default_rng(7)


def resample(loop, n):
    p = np.r_[loop, loop[:1]]
    d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]
    t = np.linspace(0, d[-1], n, endpoint=False)
    return np.c_[np.interp(t, d, p[:, 0]), np.interp(t, d, p[:, 1])]


def normals(v, f, weld=None):
    fn = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    idx = f if weld is None else weld[f]
    n = np.zeros((idx.max() + 1, 3))
    for k in range(3):
        np.add.at(n, idx[:, k], fn)
    n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
    return n if weld is None else n[weld]


# ---------------------------------------------------------------- face patch


class Face:
    def __init__(self, fm: ex.FaceMap):
        self.zmap = cv2.GaussianBlur(fm.z, (0, 0), 5)
        # Extra smoothing where the wire was cut away.
        soft = cv2.GaussianBlur(cv2.dilate(fm.frame, ex.disc(8)).astype(float), (0, 0), 8)
        self.zmap = self.zmap * (1 - soft) + cv2.GaussianBlur(self.zmap, (0, 0), 14) * soft
        self.eyes = [sh.Eye(s, float(self.raw(np.array([s.xc]), s.mid(np.array([s.xc])))[0])) for s in (sh.EYE_L, sh.EYE_R)]

    def raw(self, x, y):
        px, py = ex.to_px(x, y)
        return map_coordinates(self.zmap, [py, px], order=1, mode="nearest")

    def z(self, x, y):
        z = self.raw(x, y)
        for e in self.eyes:
            r = np.hypot((x - e.center[0]) / 1.0, (y - e.center[1]) / 0.72)
            w = 1 - sh.smoothstep(0.072, 0.115, r)
            z = z * (1 - w) + e.lid_z(x, y) * w
        return z


def uv_of(x, y):
    return np.c_[(x - ex.X0) / (ex.X1 - ex.X0), (ex.Y1 - y) / (ex.Y1 - ex.Y0)]


def build_face(face: Face):
    border = resample(BORDER, 220)
    loops = [sh.MOUTH.loop(70), sh.EYE_L.loop(34), sh.EYE_R.loop(34)]
    verts, segs, spans = [border], [], []
    n = len(border)
    segs.append(np.c_[np.arange(n), np.roll(np.arange(n), -1)])
    for pts, _ in loops:
        k = len(pts)
        segs.append(np.c_[np.arange(k), np.roll(np.arange(k), -1)] + n)
        spans.append((n, k))
        verts.append(pts)
        n += k
    holes = [(s.xc, float(s.mid(np.array(s.xc)))) for s in (sh.MOUTH, sh.EYE_L, sh.EYE_R)]
    t = triangle.triangulate(
        {"vertices": np.vstack(verts), "segments": np.vstack(segs), "holes": holes}, "pYYq28a0.00003"
    )
    xy, f = t["vertices"], t["triangles"]
    a = xy[f]
    flip = np.linalg.det(a[:, 1:] - a[:, :1]) < 0
    f[flip] = f[flip][:, ::-1]

    z = face.z(xy[:, 0], xy[:, 1])
    top = faded(xy[:, 1])
    z[: len(border)] -= SEAM_DIP * (1 - top[: len(border)])  # dive under the scan so the seam is covered
    rim_gap = np.min(np.linalg.norm(xy[:, None] - border[None], axis=2), axis=1)
    z += 0.004 * top * (1 - sh.smoothstep(FADE, 2 * FADE, rim_gap))
    P, UV, C = [np.c_[xy, z]], [uv_of(*xy.T)], [np.ones((len(xy), 3))]
    lip, lid, F = [np.zeros(len(xy))], [np.zeros(len(xy))], [f]
    total = len(xy)

    def rim(span, side, slit, profile, tag, closed_back):
        nonlocal total
        start, k = span
        base = P[0][start : start + k]
        gap = slit.gap(base[:, 0])
        prev = np.arange(start, start + k)
        tag[0][prev] = side
        full, dark = slit.gap(np.array(slit.xc)), False
        for into, back, shade, tint in profile:
            if shade is None:
                # Restart on the reserved black, fully rough texel block for the inside of the mouth.
                idx = np.arange(total, total + k)
                P.append(P[-1].copy())
                UV.append(np.full((k, 2), 0.01))
                C.append(np.ones((k, 3)))
                lip.append(side)
                lid.append(np.zeros(k))
                prev, total, dark = idx, total + k, True
                continue
            q = base.copy()
            q[:, 1] -= side * np.where(into > 0, np.minimum(into, gap * 0.3), into * np.clip(gap / full, 0.05, 1))
            q[:, 2] -= back
            uv_y = base[:, 1] + side * min(0.012, back * 0.5)
            idx = np.arange(total, total + k)
            P.append(q)
            UV.append(np.full((k, 2), 0.01) if dark else uv_of(base[:, 0], uv_y))
            C.append(np.ones((k, 3)) * shade * np.array(tint))
            for store in (lip, lid):
                store.append(side if store is tag else np.zeros(k))
            nx, nxp = np.roll(prev, -1), np.roll(idx, -1)
            # The hole lies on the left of the loop, so the inward strip faces the viewer.
            F.append(np.r_[np.c_[prev, nx, nxp], np.c_[prev, nxp, idx]])
            prev, total = idx, total + k
        if closed_back:
            c = P[-1].mean(0) - [0, 0, 0.05]
            P.append(c[None])
            UV.append(UV[-1][:1])
            C.append(np.full((1, 3), 0.02))
            lip.append(np.zeros(1))
            lid.append(np.zeros(1))
            F.append(np.c_[prev, np.roll(prev, -1), np.full(k, total)])
            total += 1

    pink, flesh, deep = (1, 0.86, 0.84), (1, 0.62, 0.55), (0.8, 0.35, 0.3)
    rim(spans[0], loops[0][1], sh.MOUTH, [
        (0.0035, 0.005, 0.95, pink), (0.004, 0.013, 0.8, pink), (0.0, 0.024, 0.55, flesh),
        (0, 0, None, None), (-0.012, 0.038, 1, flesh), (-0.035, 0.07, 0.8, flesh),
        (-0.05, 0.14, 0.4, flesh), (-0.03, 0.22, 0.2, flesh),
    ], lip, True)
    lids = [(0.0012, 0.003, 0.95, flesh), (0.0008, 0.007, 0.7, flesh), (-0.004, 0.014, 0.35, flesh), (-0.02, 0.03, 0.15, deep)]
    for i, slit in ((1, sh.EYE_L), (2, sh.EYE_R)):
        rim(spans[i], loops[i][1], slit, lids, lid, False)

    return dict(
        p=np.vstack(P), uv=np.vstack(UV), c=np.vstack(C), f=np.vstack(F).astype(int),
        border=len(border), lip=np.concatenate(lip), lid=np.concatenate(lid),
    )


def repainted_face(fm: ex.FaceMap):
    """The sharp face from `detail.py`, in the scan's colours: loosely inside, exactly at the seam."""
    if not FACE_DETAIL.exists():
        return fm.rgb
    new = np.array(Image.open(FACE_DETAIL).convert("RGB"))
    specks = np.zeros(new.shape[:2], np.uint8)
    for px, py, r in FACE_SPECKS:
        cv2.circle(specks, (px, py), r, 1, -1)
    new = ex.fill_skin(new, specks, 45).astype(np.float32)
    low = lambda im: cv2.GaussianBlur(im.astype(np.float32), (0, 0), 60)
    x, y = np.meshgrid(np.linspace(ex.X0, ex.X1, ex.N), np.linspace(ex.Y1, ex.Y0, ex.N))
    inside = Poly(BORDER).contains_points(np.c_[x.ravel(), y.ravel()]).reshape(x.shape)
    depth = distance_transform_edt(inside) / ex.N
    pull = 1 - 0.6 * sh.smoothstep(0.02, 0.16, depth)[..., None]
    return np.clip(new + (low(fm.rgb) - low(new)) * pull, 0, 255).astype(np.uint8)


def face_textures(fm: ex.FaceMap):
    """Seamless front-projected albedo, wrinkle normal and roughness for the patch."""
    h = ex.N
    yy, xx = np.mgrid[0:h, 0:h] / (h - 1)
    x, y = ex.X0 + xx * (ex.X1 - ex.X0), ex.Y1 - yy * (ex.Y1 - ex.Y0)
    hole = np.zeros((h, h), bool)
    for s in (sh.EYE_L, sh.EYE_R):
        ins = (x > s.x0 - 0.004) & (x < s.x1 + 0.004)
        hole |= ins & (y < np.maximum(s.upper(x) + 0.012, 0.0)) & (y > s.lower(x) - 0.001)
    lids = hole.copy()
    m = sh.MOUTH
    ins = (x > m.x0) & (x < m.x1)
    hole |= ins & (y < m.upper(x) + 0.004 + 0.008 * (x > 0.12)) & (y > m.lower(x))
    rgb = ex.fill_skin(repainted_face(fm), cv2.dilate(hole.astype(np.uint8), ex.disc(2)), 45).astype(np.float32)
    # Lids were painted pale pink; pull them back towards the surrounding olive skin.
    soft = cv2.GaussianBlur(lids.astype(np.float32), (0, 0), 6)[..., None]
    rgb *= 1 - soft * np.array([0.24, 0.16, 0.3], np.float32)

    # The portrait's top lip is hidden in shadow; give it the lower lip's colour in a thin band.
    d = y - m.upper(x)
    band = np.exp(-np.clip(d, 0, 1) ** 2 / 0.011**2) * (d > -0.02) * np.clip(1 - np.abs(m.xn(x)) ** 4, 0, 1)
    lipc = np.array([150, 96, 84], np.float32)
    lum = rgb.mean(-1, keepdims=True) / 110
    rgb = rgb * (1 - 0.55 * band[..., None]) + lipc * lum * 0.55 * band[..., None]
    rgb = np.clip(rgb, 0, 255)

    g = cv2.GaussianBlur(rgb.mean(-1), (0, 0), 1.2)
    height = g - cv2.GaussianBlur(g, (0, 0), 14)
    height = np.clip(height, -38, 38).astype(np.float32)
    dx, dy = cv2.Sobel(height, cv2.CV_32F, 1, 0), cv2.Sobel(height, cv2.CV_32F, 0, 1)
    nx, ny = -dx * 0.012, dy * 0.012
    nz = np.ones_like(nx)
    nrm = np.stack([nx, ny, nz], -1) / np.sqrt(nx**2 + ny**2 + 1)[..., None]
    lips = np.exp(-(np.clip(np.where(d > 0, d, np.maximum(m.lower(x) - y, 0)) , 0, 1) / 0.02) ** 2) * ins
    corner = (slice(0, 40), slice(0, 40))
    rgb[corner] = (46, 14, 12)
    nrm[corner] = (0, 0, 1)
    rough = np.clip(0.62 - height / 38 * 0.1 - 0.2 * lips, 0.3, 0.85)
    rough[corner] = 1
    mr = np.stack([np.ones_like(rough), rough, np.zeros_like(rough)], -1) * 255
    inside = Poly(BORDER).contains_points(np.c_[x.ravel(), y.ravel()]).reshape(x.shape)
    rim_gap = distance_transform_edt(inside) / h * (ex.X1 - ex.X0)
    alpha = 1 - faded(y) * (1 - sh.smoothstep(0.003, FADE, rim_gap))
    alpha[corner] = 1
    rgb = np.dstack([rgb, alpha * 255])
    return rgb.astype(np.uint8), ((nrm * 0.5 + 0.5) * 255).astype(np.uint8), mr.astype(np.uint8)


# ---------------------------------------------------------------- parts


def grid_faces(nu, nv, wrap=True):
    F = []
    for i in range(nv - 1):
        for j in range(nu if wrap else nu - 1):
            a, b = i * nu + j, i * nu + (j + 1) % nu
            F += [(a, b, b + nu), (a, b + nu, a + nu)]
    return np.array(F)


def ellipsoid(center, radii, power=1.0, nu=20, nv=13):
    th = np.linspace(0, 2 * np.pi, nu, endpoint=False)
    ph = np.linspace(-np.pi / 2, np.pi / 2, nv)
    sp = lambda v: np.sign(v) * np.abs(v) ** power
    P = np.array([[sp(np.cos(b)) * sp(np.sin(a)), sp(np.sin(b)), sp(np.cos(b)) * sp(np.cos(a))] for b in ph for a in th])
    return P * radii + center, grid_faces(nu, nv)


def tube(path, r, nu=10, closed=False):
    path = np.asarray(path, float)
    tan = (np.roll(path, -1, 0) - np.roll(path, 1, 0)) if closed else np.gradient(path, axis=0)
    tan /= np.linalg.norm(tan, axis=1, keepdims=True)
    n = np.cross(tan, [0.13, 0.21, 0.97])
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    b = np.cross(tan, n)
    a = np.linspace(0, 2 * np.pi, nu, endpoint=False)
    P = (path[:, None] + r * (np.cos(a)[None, :, None] * n[:, None] + np.sin(a)[None, :, None] * b[:, None])).reshape(-1, 3)
    F = grid_faces(nu, len(path))
    if closed:
        L = (len(path) - 1) * nu
        F = np.r_[F, [(L + j, L + (j + 1) % nu, (j + 1) % nu) for j in range(nu)], [(L + j, (j + 1) % nu, j) for j in range(nu)]]
    return P, F


def merge(parts):
    P, F, C, n = [], [], [], 0
    for (p, f), c in parts:
        P.append(p)
        F.append(f + n)
        C.append(np.broadcast_to(c, (len(p), 3)) if np.ndim(c) == 1 else c)
        n += len(p)
    p, f = np.vstack(P), np.vstack(F)
    nr = normals(p, f)
    return dict(p=p, f=f, n=nr, c=np.vstack(C))


def lip_front(face: Face, x):
    xx = np.clip(x, -0.17, 0.18)
    return np.minimum(face.raw(xx, sh.MOUTH.lower(xx) - 0.004), face.raw(xx, sh.MOUTH.upper(xx) + 0.004))


def teeth(face: Face, upper: bool):
    widths = [0.03, 0.026, 0.024, 0.023] if upper else [0.021, 0.021, 0.022, 0.024]
    parts, gum = [], []
    zc = float(lip_front(face, np.array([0.005]))[0]) - 0.052
    arc = lambda x: zc - 4.6 * (x - 0.005) ** 2 - (0.0 if upper else 0.012)
    y_edge = (lambda x: 0.099 + 0.55 * (x - 0.005) ** 2) if upper else (lambda x: 0.088 + 0.75 * (x - 0.005) ** 2)
    for s in (-1, 1):
        x = 0.005
        for i, w in enumerate(widths):
            xc = x + s * w / 2
            x += s * (w + RNG.uniform(0.0003, 0.0028))
            hgt = (0.021 if upper else 0.018) * RNG.uniform(0.88, 1.1)
            edge = y_edge(xc) + RNG.uniform(-0.005, 0.005)
            if not upper and i == 3:
                edge += 0.011  # goblin's lower tusk
            p, f = ellipsoid([0, 0, 0], [w / 2, hgt, 0.0085], 0.55)
            t = p[:, 1] / hgt * (1 if upper else -1)  # -1 at the biting edge, +1 at the gum
            taper = 1 + (0.10 if i != 3 else 0.5) * np.minimum(t, 0) - 0.16 * np.maximum(t, 0)
            p[:, 0] *= taper
            roll, yaw = RNG.normal(0, 0.1), np.arctan(8.5 * (xc - 0.005))
            cr, sr, cy, sy = np.cos(roll), np.sin(roll), np.cos(yaw), np.sin(yaw)
            p = p @ np.array([[cr, sr, 0], [-sr, cr, 0], [0, 0, 1]]) @ np.array([[cy, 0, -sy], [0, 1, 0], [sy, 0, cy]])
            p += [xc, edge + (hgt if upper else -hgt), arc(xc)]
            ivory = np.array([0.4, 0.29, 0.135]) * RNG.uniform(0.7, 1.05)
            root = np.array([0.17, 0.085, 0.03])
            k = np.clip(0.5 * t + 0.35, 0, 1)[:, None] ** 1.5
            parts.append(((p, f), ivory * (1 - k) + root * k))
    xs = np.linspace(-0.1, 0.11, 22)
    off = 0.033 if upper else -0.03
    gum = np.c_[xs, [y_edge(x) + off for x in xs], arc(xs) - 0.004]
    p, f = tube(gum, 0.012, 12)
    parts.append(((p, f), np.array([0.2, 0.045, 0.04])))
    return merge(parts)


def tongue(face: Face):
    zc = float(lip_front(face, np.array([0.005]))[0])
    p, f = ellipsoid([0, 0, 0], [0.078, 0.021, 0.12], 0.9, 28, 17)
    p[:, 1] -= 0.012 * np.exp(-(p[:, 0] / 0.014) ** 2) * (p[:, 1] > 0)
    p[:, 1] += 0.016 * np.clip(-p[:, 2] / 0.12, 0, 1)
    c = np.array([0.13, 0.026, 0.024]) * (0.75 + 0.25 * np.clip(p[:, 2:] / 0.12, 0, 1))
    return merge([((p + [0.005, 0.066, zc - 0.185], f), c)])


def eyeball():
    # Cornea bulge; poles on Y are hidden behind the lids. UV is a straight front projection.
    p, f = ellipsoid([0, 0, 0], [1, 1, 1], 1.0, 48, 32)
    ang = np.arccos(np.clip(p[:, 2], -1, 1))
    p *= (1 + 0.035 * (1 - sh.smoothstep(0.1, 0.52, ang)))[:, None]
    uv = np.c_[0.5 + p[:, 0] * 0.5, 0.5 - p[:, 1] * 0.5]
    return dict(p=p * sh.EYE_RADIUS, f=f, n=normals(p, f), uv=np.clip(uv, 0, 1))


def eye_texture(size=768):
    yy, xx = np.mgrid[0:size, 0:size]
    x, y = (xx + 0.5) / size * 2 - 1, 1 - (yy + 0.5) / size * 2
    r, a = np.hypot(x, y), np.arctan2(y, x)
    noise = lambda s, amp: cv2.GaussianBlur(RNG.normal(0, 1, (size, size)).astype(np.float32), (0, 0), s) * s * amp
    base = np.array([176, 158, 128], np.float32) + noise(14, 9)[..., None]
    redness = sh.smoothstep(0.45, 0.95, r)[..., None]
    img = base * (1 - redness * np.array([0.1, 0.38, 0.4]))
    veins = np.zeros((size, size), np.float32)
    for _ in range(46):
        t, rr = RNG.uniform(0, 2 * np.pi), 0.98
        pts = []
        while rr > RNG.uniform(0.45, 0.62):
            pts.append((size / 2 * (1 + rr * np.cos(t)), size / 2 * (1 - rr * np.sin(t))))
            rr -= 0.018
            t += RNG.normal(0, 0.03)
        if len(pts) > 1:
            cv2.polylines(veins, [np.array(pts, np.float32).astype(np.int32)], False, float(RNG.uniform(0.2, 0.6)), 1, cv2.LINE_AA)
    veins = cv2.GaussianBlur(veins, (0, 0), 0.9)[..., None]
    img = img * (1 - veins) + np.array([150, 52, 40]) * veins

    R, pupil = 0.375, 0.145
    q = np.clip((r - pupil) / (R - pupil), 0, 1)
    ph = RNG.uniform(0, 6.28, 40)
    fib = sum(np.sin(a * k + p + q * RNG.normal(0, 1.6)) / k**0.5 for k, p in zip(RNG.integers(9, 130, 40), ph)) / 4
    iris = np.stack([np.interp(q, [0, 0.25, 0.6, 1], c) for c in ([66, 128, 94, 32], [35, 80, 55, 19], [8, 16, 10, 8])], -1)
    iris *= (1 + 0.3 * fib)[..., None]
    iris *= (0.9 + 0.45 * sh.smoothstep(0.1, -0.3, y))[..., None]  # light pooling low in the iris
    k = sh.smoothstep(R + 0.02, R - 0.015, r)[..., None]
    img = img * (1 - k) + iris * k
    ring = np.exp(-(((r - R) / 0.026) ** 2))[..., None]
    img *= 1 - 0.6 * ring
    img *= sh.smoothstep(pupil - 0.014, pupil + 0.014, r)[..., None] * 0.97 + 0.03
    return np.clip(img, 0, 255).astype(np.uint8)


def spectacles(face: Face):
    """Half-moon reading glasses, low on the nose so the eyes look over them."""
    wire, glass = [], []
    ends = {}
    t = np.linspace(0, 2 * np.pi, 72, endpoint=False)
    for s, cx in ((-1, -0.183), (1, 0.193)):
        x = cx + 0.104 * np.cos(t)
        sn = np.sin(t)
        y = 0.312 + np.where(sn > 0, 0.058, 0.074) * np.sign(sn) * np.abs(sn) ** 0.9
        ring_z = face.raw(x, y)
        A = np.c_[x, y, np.ones(len(x))]
        co = np.linalg.lstsq(A, ring_z, rcond=None)[0]
        # Flatten the tilt, then push the lens plane clear of the skin.
        co[:2] *= [0.55, 0.35]
        gx, gy = np.meshgrid(np.linspace(-1, 1, 21), np.linspace(-1, 1, 21))
        m = gx**2 + gy**2 <= 1
        ix, iy = cx + 0.104 * gx[m], 0.312 + 0.066 * gy[m]
        near = np.abs(ix) > 0.095
        co[2] += np.max(face.z(ix, iy)[near] - (co[0] * ix + co[1] * iy + co[2])[near]) + 0.012
        plane = lambda X, Y, c=co: c[0] * X + c[1] * Y + c[2]
        z = plane(x, y)
        wire.append(tube(np.c_[x, y, z], 0.0044, 10, True))
        rings = [np.c_[cx + (x - cx) * k, 0.312 + (y - 0.312) * k, plane(x, y) + 0.01 * (1 - k * k)] for k in (0.02, 0.35, 0.7, 0.97)]
        glass.append((np.vstack(rings), grid_faces(72, 4)))
        ends[s] = (np.array([cx + s * 0.104, 0.318, plane(cx + s * 0.104, 0.318)]), np.array([cx - s * 0.1, 0.33, plane(cx - s * 0.1, 0.33)]))
    # Bridge over the nose.
    a, b = ends[-1][1], ends[1][1]
    u = np.linspace(0, 1, 26)[:, None]
    br = a * (1 - u) + b * u
    arch = np.sin(np.pi * u[:, 0])
    br[:, 1] += 0.03 * arch
    br[:, 2] = np.maximum(br[:, 2] + 0.02 * arch, face.raw(br[:, 0], br[:, 1]) + 0.006)
    br[:, 2] = np.convolve(np.pad(br[:, 2], 3, mode="edge"), np.ones(7) / 7, "valid")
    wire.append(tube(br, 0.0046, 10))
    # Arms back to the ears.
    for s in (-1, 1):
        p0 = ends[s][0]
        k = np.array([p0, [s * 0.312, 0.345, p0[2] - 0.03], [s * 0.345, 0.375, 0.2], [s * 0.385, 0.4, 0.04], [s * 0.39, 0.4, -0.08]])
        tt = np.linspace(0, 1, 34)
        d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(k, axis=0), axis=1))]
        d /= d[-1]
        from scipy.interpolate import PchipInterpolator

        wire.append(tube(np.c_[[PchipInterpolator(d, k[:, i])(tt) for i in range(3)]].T, 0.0046, 10))
    w = merge([(p, np.ones(3)) for p in wire])
    g = merge([(p, np.ones(3)) for p in glass])
    return w, g


# ---------------------------------------------------------------- original head


def trim_head(src: ex.Source, fm: ex.FaceMap):
    """Drop the skin the patch replaces and every scrap of the old spectacles."""
    c = src.pos[src.faces].mean(1)
    inner = BORDER * 1.0
    ctr = inner.mean(0)
    inner = ctr + (inner - ctr) * 0.965
    inner[:, 1] -= np.sign(inner[:, 1] - ctr[1]) * 1.2 * FADE * faded(BORDER[:, 1])
    in_patch = Poly(inner).contains_points(c[:, :2]) & (c[:, 2] > 0.12)
    px, py = ex.to_px(c[:, 0], c[:, 1])
    ok = (px > 0) & (px < ex.N - 1) & (py > 0) & (py < ex.N - 1)
    fr = np.zeros(len(c), bool)
    skin = map_coordinates(fm.z, [py[ok], px[ok]], order=1)
    fr[ok] = (c[ok, 2] > skin + 0.008) & (c[ok, 1] > 0.24) & (c[ok, 1] < 0.48)
    keep = ~(in_patch | fr)
    used = np.unique(src.faces[keep])
    remap = np.full(len(src.pos), -1)
    remap[used] = np.arange(len(used))
    return dict(p=src.pos[used], n=src.nrm[used], uv=src.uv[used], f=remap[src.faces[keep]])


def relief(rgb, strength, fine=0.9, coarse=9):
    """Tangent-plane slopes read from a texture's light and dark: pores, creases, weave."""
    g = cv2.GaussianBlur(rgb.astype(np.float32).mean(-1), (0, 0), fine)
    height = np.clip(g - cv2.GaussianBlur(g, (0, 0), coarse), -30, 30)
    return -cv2.Sobel(height, cv2.CV_32F, 1, 0) * strength, cv2.Sobel(height, cv2.CV_32F, 0, 1) * strength


def repainted_head(head, alb, nrm):
    """The atlas from `detail.py`, with its new detail pressed into the scan's normal map."""
    if not HEAD_DETAIL.exists():
        return alb, nrm
    new = np.array(Image.open(HEAD_DETAIL).convert("RGB"))
    cov = cv2.erode(ex.atlas_coverage(head["uv"], head["f"], ATLAS), ex.disc(1)) > 0
    idx = distance_transform_edt(~cov, return_distances=False, return_indices=True)
    new = new[idx[0], idx[1]]
    side = nrm.shape[0]
    small = cv2.resize(new, (side, side), interpolation=cv2.INTER_AREA)
    dx, dy = relief(small, 0.0045)
    n = nrm.astype(np.float32) / 127.5 - 1
    n[..., 0] += dx
    n[..., 1] += dy
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    new = cv2.resize(new, (ATLAS_SHIPPED, ATLAS_SHIPPED), interpolation=cv2.INTER_AREA)
    return new, ((n * 0.5 + 0.5) * 255).astype(np.uint8)


def skin_mask(src: ex.Source, alb):
    """Which atlas texels are bare skin, by place and colour; the client scatters light through them."""
    pos, _, used = views.texel_map(dict(p=src.pos, n=src.nrm, uv=src.uv, f=src.faces), alb.shape[0])
    x, y, z = np.abs(pos[..., 0]), pos[..., 1], pos[..., 2]
    r, g, b = (cv2.blur(alb, (9, 9)).astype(float) + 1).transpose(2, 0, 1)
    warm = (r > 0.98 * g) & (r / g < 1.9) & (g / b > 1.12)
    neck = (y > -0.32) & (x < 0.2) & (z > 0) & (y < -0.02) & (g / b > 1.25)
    m = used & ((warm & (y > -0.1)) | neck) & (y < 0.66) & (np.linalg.norm(pos - BELL, axis=-1) > 0.1)
    m = cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_CLOSE, ex.disc(6))
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, ex.disc(4))
    return cv2.GaussianBlur(cv2.dilate(m, ex.disc(3)).astype(np.float32), (0, 0), 2)


def repair_atlas(src: ex.Source):
    """Bleed island colour into the gutters (the crack lines) and stop skin reading as metal."""
    cov = ex.atlas_coverage(src.uv, src.faces, 2048)
    good = cv2.erode(cov, ex.disc(1)) > 0
    idx = distance_transform_edt(~good, return_distances=False, return_indices=True)
    alb, nrm, mr = (im[idx[0], idx[1]] for im in src.images)
    # Only the cap bell is metal.
    c = src.pos[src.faces].mean(1)
    bell = (np.linalg.norm(c - BELL, axis=1) < 0.1)
    keep = np.zeros((2048, 2048), np.uint8)
    for t in np.round(src.uv[src.faces[bell]] * 2048 * 16).astype(np.int32):
        cv2.fillConvexPoly(keep, t, 1, shift=4)
    mr = mr.copy()
    mr[..., 2] = np.where(keep > 0, mr[..., 2], 0)
    mr[..., 1] = np.where(keep > 0, mr[..., 1], np.clip(mr[..., 1], 120, 235))
    # Cap colour that bled onto the temples and collar.
    stray = np.zeros((2048, 2048), np.uint8)
    skin = (c[:, 1] < 0.52) & (c[:, 0] < 0.3)
    skin |= (c[:, 1] < 0.52) & (c[:, 0] < 0.42) & (c[:, 2] > 0.02) & (c[:, 1] > 0.3)
    for t in np.round(src.uv[src.faces[skin]] * 2048 * 16).astype(np.int32):
        cv2.fillConvexPoly(stray, t, 1, shift=4)
    a = alb.astype(np.float32)
    red = (stray > 0) & (a[..., 0] > 60) & (a[..., 0] > 2.4 * a[..., 1])
    red = cv2.dilate(red.astype(np.uint8), ex.disc(3)) & stray
    alb = alb.copy()
    alb[red > 0] = np.array([142, 128, 100]) * (0.75 + 0.25 * np.random.default_rng(1).random((int(red.sum()), 1)))
    return alb, nrm, mr


# Side of `detail.py`'s head texture, and of the one shipped: a bigger upload stalls the page, and the
# portrait is too small on screen to show the difference.
ATLAS = 3072
ATLAS_SHIPPED = 2048
FACE_DETAIL = HERE / "detail" / "face.webp"
# Grit the repaint left on the skin: x, y, radius in pixels.
FACE_SPECKS = [(1325, 562, 24), (571, 487, 15), (278, 713, 12), (133, 600, 10), (1206, 575, 9)]
HEAD_DETAIL = HERE / "detail" / "atlas.webp"
BELL = np.array([0.62, 0.2, 0.05])

# ---------------------------------------------------------------- glTF writer


class Writer:
    def __init__(self):
        self.g = GLTF2(asset=Asset(version="2.0", generator="goblin-rig"), scene=0, scenes=[Scene(nodes=[])])
        self.g.samplers = [Sampler(magFilter=9729, minFilter=9987, wrapS=33071, wrapT=33071)]
        self.blob = bytearray()

    def view(self, data: bytes, target=None):
        while len(self.blob) % 4:
            self.blob.append(0)
        self.g.bufferViews.append(BufferView(buffer=0, byteOffset=len(self.blob), byteLength=len(data), target=target))
        self.blob += data
        return len(self.g.bufferViews) - 1

    def acc(self, a, kind, target=34962):
        a = np.asarray(a)
        ct = {np.dtype(np.float32): 5126, np.dtype(np.uint32): 5125, np.dtype(np.uint16): 5123}[a.dtype]
        acc = Accessor(bufferView=self.view(a.tobytes(), target), componentType=ct, count=len(a), type=kind)
        if kind == "VEC3":
            acc.min, acc.max = a.min(0).tolist(), a.max(0).tolist()
        self.g.accessors.append(acc)
        return len(self.g.accessors) - 1

    def sparse(self, a, eps):
        a = a.astype(np.float32)
        i = np.where(np.abs(a).max(1) > eps)[0]
        if len(i) == 0:
            i = np.array([0])
        v = np.where(np.abs(a[i]) > eps * 0.2, a[i], 0).astype(np.float32)
        sp = Sparse(
            count=len(i),
            indices=AccessorSparseIndices(bufferView=self.view(i.astype(np.uint32).tobytes()), componentType=5125),
            values=AccessorSparseValues(bufferView=self.view(v.tobytes())),
        )
        lo, hi = np.minimum(v.min(0), 0), np.maximum(v.max(0), 0)
        self.g.accessors.append(Accessor(componentType=5126, count=len(a), type="VEC3", sparse=sp, min=lo.tolist(), max=hi.tolist()))
        return len(self.g.accessors) - 1

    def texture(self, rgb, quality=88):
        b = io.BytesIO()
        Image.fromarray(rgb).save(b, "WEBP", quality=quality, method=6, exact=True)
        self.g.images.append(GImage(bufferView=self.view(b.getvalue()), mimeType="image/webp"))
        self.g.textures.append(Texture(sampler=0, extensions={"EXT_texture_webp": {"source": len(self.g.images) - 1}}))
        return len(self.g.textures) - 1

    def material(self, name, color=(1, 1, 1, 1), rough=1.0, metal=0.0, tex=None, nrm=None, mr=None, **kw):
        self.g.materials.append(Material(
            name=name,
            pbrMetallicRoughness=PbrMetallicRoughness(
                baseColorFactor=list(color), roughnessFactor=rough, metallicFactor=metal,
                baseColorTexture=TextureInfo(index=tex) if tex is not None else None,
                metallicRoughnessTexture=TextureInfo(index=mr) if mr is not None else None,
            ),
            normalTexture=NormalMaterialTexture(index=nrm) if nrm is not None else None,
            **kw,
        ))
        return len(self.g.materials) - 1

    def mesh(self, name, m, mat, targets=None):
        at = Attributes(POSITION=self.acc(m["p"].astype(np.float32), "VEC3"), NORMAL=self.acc(m["n"].astype(np.float32), "VEC3"))
        if "uv" in m:
            at.TEXCOORD_0 = self.acc(m["uv"].astype(np.float32), "VEC2")
        if "c" in m:
            at.COLOR_0 = self.acc(m["c"].astype(np.float32), "VEC3")
        pr = Primitive(attributes=at, indices=self.acc(m["f"].astype(np.uint32).ravel(), "SCALAR", 34963), material=mat)
        me = Mesh(name=name, primitives=[pr])
        if targets:
            pr.targets = [{"POSITION": self.sparse(dp, 1e-5), "NORMAL": self.sparse(dn, 4e-3)} for dp, dn in targets.values()]
            me.weights = [0.0] * len(targets)
            me.extras = {"targetNames": list(targets)}
        self.g.meshes.append(me)
        return len(self.g.meshes) - 1

    def strands(self, name, hair, order, scale, move):
        """One point per strand; the client expands them into ribbons."""
        g = {k: v[order] for k, v in hair.items()}
        f32 = lambda v: v.astype(np.float32)
        at = Attributes(POSITION=self.acc(f32(move(g["root"])), "VEC3"), NORMAL=self.acc(f32(g["n"]), "VEC3"))
        for key, attr in (("mid", "_MID"), ("tip", "_TIP"), ("lift", "_LIFT"), ("knit", "_KNIT")):
            setattr(at, attr, self.acc(f32(g[key] * scale), "VEC3"))
        at._LOOK = self.acc(f32(g["look"] * [scale, 1]), "VEC2")
        self.g.meshes.append(Mesh(name=name, primitives=[Primitive(attributes=at, mode=0)]))
        return len(self.g.meshes) - 1

    def node(self, name, mesh=None, t=None, parent=None):
        self.g.nodes.append(Node(name=name, mesh=mesh, translation=None if t is None else [float(v) for v in t], children=[]))
        i = len(self.g.nodes) - 1
        (self.g.scenes[0].nodes if parent is None else self.g.nodes[parent].children).append(i)
        return i

    def save(self, path):
        self.g.buffers = [Buffer(byteLength=len(self.blob))]
        self.g.set_binary_blob(bytes(self.blob))
        self.g.save_binary(str(path))


def meshes(src: ex.Source, fm: ex.FaceMap):
    face = Face(fm)
    alb, nrm, mr = repair_atlas(src)
    head, patch = trim_head(src, fm), build_face(face)
    hairy = hr.hair_mask(head, alb)
    head = hr.soften(head, hr.ragged(head, hairy))
    level = patch["p"].copy()
    level[: patch["border"], 2] += SEAM_DIP * (1 - faded(patch["p"][: patch["border"], 1]))  # shade the seam as if it had not been tucked under
    patch["n"] = normals(level, patch["f"])
    return head, patch, alb, nrm, mr, face, hairy


def main(out: Path):
    src = ex.load(str(HERE / "source.glb"))
    fm = ex.build_face_map(src)
    head, patch, alb, nrm, mr, face, hairy = meshes(src, fm)
    strands, order = hr.grow(head, hairy, face)

    def targets(m, lip, lid, weld=None):
        base = normals(m["p"], m["f"], weld)
        out = {}
        for name, fn in sh.poses(*face.eyes).items():
            d = fn(m["p"], lip, lid=lid)
            if np.abs(d).max() > 1e-4:
                moved = np.abs(d).max(1) > 0
                dn = normals(m["p"] + d, m["f"], weld) - base
                near = np.zeros(len(d), bool)
                near[m["f"][moved[m["f"]].any(1)].ravel()] = True
                out[name] = (d * src.half, dn * near[:, None])
        return out

    zero = np.zeros(len(head["p"]))
    weld = np.unique(np.round(head["p"], 5), axis=0, return_inverse=True)[1].ravel()
    head_t = targets(head, zero, zero, weld)
    patch_t = targets(patch, patch["lip"], patch["lid"])

    world = lambda p: p * src.half + src.center
    w = Writer()
    fa, fn, fr = face_textures(fm)
    mr[..., 0] = skin_mask(src, alb) * 255
    alb, nrm = repainted_head(head, alb, nrm)
    skin = w.material("Head", tex=w.texture(alb), nrm=w.texture(nrm, 85), mr=w.texture(mr, 80), metal=1.0, doubleSided=True)
    fmat = w.material("Face", tex=w.texture(fa, 92), nrm=w.texture(fn), mr=w.texture(fr, 80), metal=1.0, doubleSided=True,
                      alphaMode="BLEND")
    # Low specular: the scene's unshadowed back lights would otherwise glare through the head.
    dull = lambda f: {"KHR_materials_specular": {"specularFactor": f}}
    mouth = w.material("Mouth", rough=0.4, extensions=dull(0.45))
    flesh = w.material("Tongue", rough=0.6, extensions=dull(0.08))
    # All of the eye's shine comes from the wet coat, so the pupil stays black.
    clear = {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": 0.02}, **dull(0.0)}
    w.g.extensionsUsed = ["KHR_materials_clearcoat", "KHR_materials_specular", "EXT_texture_webp"]
    w.g.extensionsRequired = ["EXT_texture_webp"]
    eye = w.material("Eye", rough=0.9, tex=w.texture(eye_texture(), 90), extensions=clear)
    gold = w.material("Wire", (0.83, 0.58, 0.24, 1), 0.26, 1.0)
    lens = w.material("Lens", (0.9, 0.95, 0.92, 0.1), 0.04, 0.0, alphaMode="BLEND")

    for m in (head, patch):
        m["p"] = world(m["p"])
    w.node("Head", w.mesh("Head", head, skin, head_t))
    w.node("Face", w.mesh("Face", patch, fmat, patch_t))
    w.node("Hair", w.strands("Hair", strands, order, src.half, world))

    # Rigid parts hang off the neck pivot so the client can turn them with one rotation.
    pivot = np.array([0.0, -0.1, -0.02])
    rigid = w.node("HeadRigid", t=world(pivot))
    jaw = w.node("Jaw", t=(sh.JAW_HINGE - pivot) * src.half, parent=rigid)

    def part(name, m, mat, origin, parent, t=None):
        m = dict(m, p=(m["p"] - origin) * src.half)
        w.node(name, w.mesh(name, m, mat), t, parent)

    part("TeethUpper", teeth(face, True), mouth, pivot, rigid)
    part("TeethLower", teeth(face, False), mouth, sh.JAW_HINGE, jaw)
    part("Tongue", tongue(face), flesh, sh.JAW_HINGE, jaw)
    wire, glass = spectacles(face)
    wire.pop("c"), glass.pop("c")
    part("SpecWire", wire, gold, pivot, rigid)
    part("SpecLens", glass, lens, pivot, rigid)
    ball = eyeball()
    for name, e in zip(("EyeL", "EyeR"), face.eyes):
        part(name, ball, eye, np.zeros(3), rigid, (e.center - pivot) * src.half)

    w.save(out)
    print(f"{out.name}: {out.stat().st_size / 1e6:.2f} MB, head {len(head['f'])} + face {len(patch['f'])} tris,"
          f" poses head={list(head_t)} face={len(patch_t)}")


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else OUT)
