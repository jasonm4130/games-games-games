"""Real hair: one short record per strand (root, bend, tip), grown where the scan painted hair.

The client draws each record as a camera-facing ribbon, so fourteen thousand strands cost a few hundred
kilobytes. Positions are in the rig's normalised space.
"""

from __future__ import annotations

import cv2
import numpy as np
from scipy.sparse import coo_matrix

import extract as ex
import shape as sh

RNG = np.random.default_rng(11)

SIDE_STRANDS = 9000
BROW_STRANDS = 850  # each
EDGE_STRANDS = 3000


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def hair_mask(head, albedo):
    """Head triangles the scan painted as grey hair: the sideburns and the back of the head."""
    size = albedo.shape[0]
    c = head["p"][head["f"]].mean(1)
    uv = np.clip((head["uv"][head["f"]].mean(1) * size).astype(int), 0, size - 1)
    col = cv2.blur(albedo, (5, 5))[uv[:, 1], uv[:, 0]].astype(float)
    grey = ((col.max(1) - col.min(1)) / np.maximum(col.max(1), 1) < 0.32) & (col.mean(1) > 60)
    x, y, z = np.abs(c[:, 0]), c[:, 1], c[:, 2]
    collar = np.where(z < 0, 0.045 - 0.14 * (z + 0.33), -0.055)
    back = (z < -0.02) & (y < 0.36)
    side = (x > 0.27) & (z < 0.24) & (y < 0.47)
    return grey & (back | side) & (y > collar) & (x < 0.5)


def ragged(head, mask):
    """The hair plus the shards of it that the scan coloured like skin along the jaw."""
    c = head["p"][head["f"]].mean(1)
    x, y, z = np.abs(c[:, 0]), c[:, 1], c[:, 2]
    return mask | ((x > 0.265) & (x < 0.42) & (y > -0.09) & (y < 0.16) & (z > -0.1) & (z < 0.27))


def soften(head, mask, rounds=60):
    """Melt the scan's solid locks into a smooth underlay for the strands to grow from."""
    _, weld = np.unique(np.round(head["p"], 5), axis=0, return_inverse=True)
    weld = weld.ravel()
    n = weld.max() + 1
    p = np.zeros((n, 3))
    p[weld] = head["p"]
    f = weld[head["f"]]
    e = np.vstack([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])
    adj = coo_matrix((np.ones(2 * len(e)), (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]])), (n, n)).tocsr()
    deg = np.maximum(np.asarray(adj.sum(1)).ravel(), 1)
    w = np.zeros(n)
    w[f[mask].ravel()] = 1
    # Close the gaps in the mask, or the vertices it missed stay behind as spikes.
    for _ in range(10):
        w = (adj @ w) / deg
    w = sh.smoothstep(0.3, 0.6, w)
    for _ in range(rounds):
        p += w[:, None] * 0.6 * ((adj @ p) / deg[:, None] - p)
    out = dict(head, p=p[weld])
    nr = np.zeros((n, 3))
    fn = np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]])
    for k in range(3):
        np.add.at(nr, f[:, k], fn)
    moved = w[weld] > 0
    out["n"] = np.where(moved[:, None], unit(nr)[weld], head["n"])
    return out


def scatter(head, mask, count):
    f = head["f"][mask]
    a, b, c = (head["p"][f[:, k]] for k in range(3))
    area = np.linalg.norm(np.cross(b - a, c - a), axis=1)
    # The sideburns frame the face, so they get most of the strands.
    weight = area * np.where((a[:, 2] > -0.14) & (np.abs(a[:, 0]) > 0.24), 3.2, 1.0)
    t = RNG.choice(len(f), count, p=weight / weight.sum())
    r1, r2 = np.sqrt(RNG.random(count)), RNG.random(count)
    w = np.c_[1 - r1, r1 * (1 - r2), r1 * r2]
    root = np.einsum("nk,nkd->nd", w, head["p"][f[t]])
    return root, unit(np.einsum("nk,nkd->nd", w, head["n"][f[t]]))


def clump(root, tip, size, pull):
    """Draw neighbouring tips together so the hair falls in locks rather than as a brush."""
    centre = root[RNG.choice(len(root), max(len(root) // size, 1), replace=False)]
    from scipy.spatial import cKDTree

    _, lead = cKDTree(root).query(centre)
    _, mine = cKDTree(centre).query(root)
    target = tip[lead[mine]] + (root - root[lead[mine]]) * 0.25
    k = (pull * RNG.uniform(0.4, 1, len(root)))[:, None]
    shade = RNG.normal(0, 0.16, len(centre))[mine]
    return tip * (1 - k) + target * k, shade


def side_hair(head, mask, count=SIDE_STRANDS):
    p, n = scatter(head, mask, count)
    s = np.sign(p[:, 0])
    behind = sh.smoothstep(0.0, -0.2, p[:, 2])[:, None]
    fall = np.c_[0.32 * s, -np.ones(len(p)), np.full(len(p), 0.05)] * (1 - behind)
    fall += np.c_[0.3 * s, -0.8 * np.ones(len(p)), np.full(len(p), -0.55)] * behind
    low = 1 - sh.smoothstep(-0.02, 0.42, p[:, 1])
    length = (0.05 + 0.085 * low) * RNG.uniform(0.6, 1.25, len(p))
    wild = RNG.random(len(p)) < 0.06
    length *= np.where(wild, 1.35, 1)
    way = unit(unit(fall) + n * RNG.uniform(0.2, 0.55, len(p))[:, None] + RNG.normal(0, 0.13, p.shape))
    way[wild] = unit(way[wild] + n[wild] * 0.6 + RNG.normal(0, 0.3, (int(wild.sum()), 3)))
    mid = way * length[:, None] * 0.5 + n * 0.012
    tip = way * length[:, None] * 0.8 + unit(fall) * length[:, None] * 0.3 - [0, 0.012, 0]
    # Slow waves shared by neighbours, so locks bend together.
    wave = np.c_[np.sin(p[:, 1] * 31 + p[:, 2] * 17), np.zeros(len(p)), np.cos(p[:, 1] * 23 + p[:, 0] * 29)]
    mid += wave * 0.2 * length[:, None]
    tip -= wave * 0.12 * length[:, None]
    tip, shade = clump(p, p + tip, 34, 0.75)
    return p - n * 0.004, mid, tip - p, n, RNG.uniform(0.0009, 0.0017, len(p)), shade


def brow_hair(face, side):
    arch = sh.curve([(0.07, 0.522), (0.12, 0.533), (0.18, 0.534), (0.24, 0.515), (0.295, 0.482)])
    u = RNG.beta(1.15, 1.25, BROW_STRANDS)
    ax = 0.072 + u * 0.215
    thick = 0.021 * (1 - 0.45 * u) * (0.55 + 0.45 * np.minimum(u / 0.12, 1))
    x, y = side * ax, arch(ax) + RNG.normal(0, 0.55, BROW_STRANDS).clip(-1.1, 1.1) * thick
    e = 0.004
    z = face.z(x, y)
    n = unit(np.c_[face.z(x - e, y) - face.z(x + e, y), face.z(x, y - e) - face.z(x, y + e), np.full(len(x), 2 * e)])
    above = np.clip((y - arch(ax)) / 0.021, -1, 1)
    way = np.c_[side * (0.5 + 0.9 * u), 0.75 * (1 - u) ** 1.5 - 0.5 * u - 0.45 * above * (1 - 0.4 * u), np.zeros(len(x))]
    way = unit(unit(way) + n * RNG.uniform(0.25, 0.6, len(x))[:, None] + RNG.normal(0, 0.12, (len(x), 3)))
    wild = RNG.random(len(x)) < 0.07
    length = RNG.uniform(0.028, 0.055, len(x)) * np.where(wild, 1.6, 1)
    droop = np.c_[side * 0.25 * np.ones(len(x)), -0.35 * np.ones(len(x)), np.zeros(len(x))] * length[:, None]
    root = np.c_[x, y, z] - n * 0.002
    mid = way * length[:, None] * 0.55
    tip = way * length[:, None] + droop * RNG.uniform(0.2, 0.9, (len(x), 1))
    tip, shade = clump(root, root + tip, 12, 0.35)
    return root, mid, tip - root, n, RNG.uniform(0.0008, 0.0014, len(x)), shade * 0.6


def front_edge(head, mask):
    """The hair triangles nearest the face, where a real hairline is thickest."""
    c = head["p"][head["f"]].mean(1)
    edge = np.zeros(len(c), bool)
    # The scan is torn on this side; growing hair over the tear hides it.
    torn = (c[:, 0] < -0.255) & (c[:, 0] > -0.42) & (c[:, 1] > 0.04) & (c[:, 1] < 0.47) & (c[:, 2] > 0)
    mask = mask | torn
    for side in (-1, 1):
        for y in np.arange(0.0, 0.48, 0.02):
            row = mask & (c[:, 0] * side > 0.2) & (np.abs(c[:, 1] - y) < 0.015)
            if row.any():
                edge |= row & (c[:, 2] > c[row, 2].max() - 0.06)
    return edge


def grow(head, mask, face):
    sets = [side_hair(head, mask), side_hair(head, front_edge(head, mask), EDGE_STRANDS), brow_hair(face, -1), brow_hair(face, 1)]
    root, mid, tip, n, width, shade = (np.concatenate(v) for v in zip(*sets))
    tint = np.clip(RNG.normal(0.5, 0.17, len(root)) + shade, 0.02, 1)
    zero = np.zeros(len(root))
    poses = sh.poses(*face.eyes)
    lift = poses["browUpL"](root, zero) + poses["browUpR"](root, zero)
    knit = poses["browDown"](root, zero)
    # Shuffled, so the client can draw any prefix as an even thinning.
    order = RNG.permutation(len(root))
    return dict(root=root, mid=mid, tip=tip, n=n, look=np.c_[width, tint], lift=lift, knit=knit), order
