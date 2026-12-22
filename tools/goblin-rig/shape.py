"""Face curves and facial poses, all in the rig's normalised space.

Every pose is a pure displacement field of position, so the rebuilt face patch and the untouched
head around it move identically at their shared border.
"""

from __future__ import annotations

import numpy as np
from scipy.interpolate import PchipInterpolator


def curve(points):
    x, y = np.array(points).T
    f = PchipInterpolator(x, y)
    return lambda q: f(np.clip(q, x[0], x[-1]))


def smoothstep(a, b, v):
    t = np.clip((v - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


class Slit:
    """An opening between an upper and a lower curve that meet at both corners."""

    def __init__(self, left, right, upper, lower):
        self.x0, self.x1 = left[0], right[0]
        self.upper = curve([left, *upper, right])
        self.lower = curve([left, *lower, right])
        self.xc, self.hw = (self.x0 + self.x1) / 2, (self.x1 - self.x0) / 2

    def xn(self, x):
        return (x - self.xc) / self.hw

    def gap(self, x):
        return np.maximum(self.upper(x) - self.lower(x), 0)

    def mid(self, x):
        return (self.upper(x) + self.lower(x)) / 2

    def loop(self, n):
        """Closed contour, anticlockwise from the left corner: lower edge then upper edge."""
        t = (1 - np.cos(np.linspace(0, np.pi, n + 1))) / 2
        t = 0.5 * t + 0.5 * np.linspace(0, 1, n + 1)
        x = self.x0 + t * (self.x1 - self.x0)
        lo = np.c_[x[:-1], self.lower(x[:-1])]
        up = np.c_[x[:0:-1], self.upper(x[:0:-1])]
        side = np.r_[-np.ones(n), np.ones(n)]
        side[0] = side[n] = 0
        return np.r_[lo, up], side


MOUTH = Slit(
    (-0.215, 0.148),
    (0.225, 0.147),
    [(-0.18, 0.145), (-0.15, 0.137), (-0.1, 0.129), (-0.05, 0.122), (0, 0.119), (0.05, 0.12),
     (0.1, 0.1235), (0.15, 0.132), (0.2, 0.143)],
    [(-0.18, 0.13), (-0.15, 0.115), (-0.1, 0.099), (-0.05, 0.088), (0, 0.085), (0.05, 0.088),
     (0.1, 0.099), (0.15, 0.115), (0.2, 0.134)],
)
EYE_L = Slit(
    (-0.248, 0.4),
    (-0.098, 0.397),
    [(-0.235, 0.409), (-0.215, 0.422), (-0.19, 0.4315), (-0.165, 0.435), (-0.14, 0.431), (-0.115, 0.415)],
    [(-0.235, 0.394), (-0.21, 0.389), (-0.185, 0.386), (-0.16, 0.386), (-0.135, 0.388), (-0.112, 0.393)],
)
EYE_R = Slit(
    (0.103, 0.4),
    (0.252, 0.398),
    [(0.118, 0.414), (0.14, 0.429), (0.165, 0.435), (0.19, 0.4335), (0.215, 0.426), (0.238, 0.411)],
    [(0.118, 0.394), (0.145, 0.389), (0.17, 0.386), (0.2, 0.385), (0.225, 0.387), (0.24, 0.391)],
)

EYE_RADIUS = 0.098
LID_CLEARANCE = 0.0055
JAW_HINGE = np.array([0.005, 0.2, 0.0])
JAW_ANGLE = 0.2


class Eye:
    def __init__(self, slit: Slit, surface_z: float):
        self.slit = slit
        y = float(slit.mid(np.array(slit.xc)))
        self.center = np.array([slit.xc, y, surface_z - EYE_RADIUS + 0.004])

    def lid_z(self, x, y):
        r = EYE_RADIUS + LID_CLEARANCE
        rho2 = (x - self.center[0]) ** 2 + (y - self.center[1]) ** 2
        return self.center[2] + np.sqrt(np.maximum(r * r - rho2, 0.0004))


def _side(p, lip):
    """-1 below the mouth line, +1 above it; rim vertices carry an explicit side."""
    return np.where(lip != 0, lip, np.where(p[:, 1] < MOUTH.mid(p[:, 0]), -1.0, 1.0))


def _edge_dist(p, side):
    y = p[:, 1]
    return np.where(side < 0, MOUTH.lower(p[:, 0]) - y, y - MOUTH.upper(p[:, 0])).clip(0)


def _front(p):
    return smoothstep(0.02, 0.2, p[:, 2])


def _mouth_falloff(p, rx=0.33, ry=0.13):
    m = np.hypot((p[:, 0] - MOUTH.xc) / rx, (p[:, 1] - MOUTH.mid(p[:, 0])) / ry)
    return (1 - smoothstep(0.25, 1.0, m)) * _front(p)


def jaw_open(p, lip, **_):
    side = _side(p, lip)
    xn = np.abs(MOUTH.xn(p[:, 0]))
    arch = 1 - np.clip(xn, 0, 1) ** 2.6
    below = MOUTH.mid(p[:, 0]) - p[:, 1]
    w = arch + (1 - arch) * smoothstep(0.0, 0.13, below)
    w = np.where(side < 0, w, 0)
    w = w * smoothstep(-0.17, -0.03, p[:, 1])
    w = w * (1 - smoothstep(0.26, 0.4, np.abs(p[:, 0]))) * smoothstep(-0.08, 0.2, p[:, 2])
    q = p - JAW_HINGE
    c, s = np.cos(JAW_ANGLE), np.sin(JAW_ANGLE)
    d = np.c_[np.zeros(len(p)), q[:, 1] * c - q[:, 2] * s - q[:, 1], q[:, 1] * s + q[:, 2] * c - q[:, 2]]
    d = d * w[:, None]
    # Opening tightens the corners and stretches the cheeks inwards a little.
    f = _mouth_falloff(p)
    d[:, 0] -= 0.016 * np.sign(MOUTH.xn(p[:, 0])) * np.clip(xn, 0, 1) ** 2 * f
    d[:, 1] -= 0.008 * np.clip(xn, 0, 1) ** 2 * f
    return d


def _lip_shift(p, lip, up, down, reach=0.055):
    side = _side(p, lip)
    w = (1 - smoothstep(0, reach, _edge_dist(p, side))) * _front(p)
    inside = np.abs(MOUTH.xn(p[:, 0])) < 1
    return np.where(inside, np.where(side < 0, up, down) * w, 0)


def lips_close(p, lip, **_):
    g = MOUTH.gap(p[:, 0])
    d = np.zeros_like(p)
    d[:, 1] = _lip_shift(p, lip, 0.6 * g, -0.38 * g)
    d[:, 2] = _lip_shift(p, lip, 0.004, -0.002)
    return d


def lip_tuck(p, lip, **_):
    """Lower lip drawn up and back under the top teeth, for "f" and "v"."""
    g = MOUTH.gap(p[:, 0])
    arch = 1 - np.clip(np.abs(MOUTH.xn(p[:, 0])), 0, 1) ** 2
    d = np.zeros_like(p)
    d[:, 1] = _lip_shift(p, lip, 0.62 * g, 0.006) * np.where(_side(p, lip) < 0, 1, arch)
    d[:, 2] = _lip_shift(p, lip, -0.022, 0.003, 0.04) * arch
    return d


def pucker(p, lip, **_):
    w = _mouth_falloff(p, 0.44, 0.15)
    xn = np.clip(MOUTH.xn(p[:, 0]), -1.4, 1.4)
    d = np.zeros_like(p)
    d[:, 0] = -(p[:, 0] - MOUTH.xc) * 0.54 * w
    d[:, 1] = -0.95 * (MOUTH.mid(p[:, 0]) - MOUTH.mid(np.array(MOUTH.xc))) * w
    d[:, 2] = 0.034 * w * np.exp(-(xn * 1.1) ** 2)
    return d


def wide(p, lip, **_):
    w = _mouth_falloff(p, 0.36, 0.12)
    xn = np.clip(MOUTH.xn(p[:, 0]), -1.2, 1.2)
    d = np.zeros_like(p)
    d[:, 0] = 0.02 * xn * w
    d[:, 1] = 0.004 * np.abs(xn) * w
    d[:, 2] = -0.012 * np.abs(xn) * w
    return d


def _corners(p, r=0.11):
    c = 0
    for x, s in ((MOUTH.x0, -1), (MOUTH.x1, 1)):
        rr = np.hypot(p[:, 0] - x, p[:, 1] - 0.148)
        c = c + s * (1 - smoothstep(0, r, rr)) * _front(p)
    return c


def smile(p, lip, **_):
    c = _corners(p)
    cheek = 0
    for x in (-0.22, 0.23):
        cheek = cheek + (1 - smoothstep(0, 0.12, np.hypot(p[:, 0] - x, p[:, 1] - 0.25))) * _front(p)
    d = np.zeros_like(p)
    d[:, 0] = 0.016 * c
    d[:, 1] = 0.022 * np.abs(c) + 0.014 * cheek
    d[:, 2] = -0.006 * np.abs(c) + 0.014 * cheek
    return d


def frown(p, lip, **_):
    c = _corners(p)
    return np.c_[-0.006 * c, -0.022 * np.abs(c), 0.002 * np.abs(c)]


def lip_raise(p, lip, **_):
    arch = 1 - np.clip(np.abs(MOUTH.xn(p[:, 0])), 0, 1) ** 2
    d = np.zeros_like(p)
    d[:, 1] = _lip_shift(p, lip, 0.0, 0.017, 0.07) * arch
    return d


def _blink(p, eye: Eye, lid):
    s = eye.slit
    x, y = p[:, 0], p[:, 1]
    inside = (x > s.x0) & (x < s.x1)
    g = s.gap(x)
    upper = np.where(lid != 0, lid > 0, y > s.mid(x))
    du, dl = (y - s.upper(x)).clip(0), (s.lower(x) - y).clip(0)
    w = np.where(upper, 1 - smoothstep(0, 0.05, du), 1 - smoothstep(0, 0.03, dl))
    w = w * inside * (p[:, 2] > 0.1)
    dy = np.where(upper, -0.86 * g, 0.16 * g) * w
    # Slide over the eyeball rather than through it.
    dz = (eye.lid_z(x, y + dy) - eye.lid_z(x, y)) * np.minimum(1, w * 1.6)
    return np.c_[np.zeros(len(p)), dy, dz]


def _brow(p, xs, ys, ry=0.075):
    w = 0
    for x in xs:
        w = np.maximum(w, 1 - smoothstep(0.15, 1, np.hypot((p[:, 0] - x) / 0.15, (p[:, 1] - ys) / ry)))
    return w * _front(p)


def poses(eye_l: Eye, eye_r: Eye):
    def brow_up(x):
        def f(p, lip, **_):
            w = _brow(p, [x], 0.52)
            return np.c_[0 * w, 0.026 * w, 0.004 * w]

        return f

    def brow_down(p, lip, **_):
        w = _brow(p, [-0.13, 0.13], 0.51)
        return np.c_[-0.012 * np.sign(p[:, 0]) * w * smoothstep(0, 0.05, np.abs(p[:, 0])), -0.019 * w, 0.006 * w]

    return {
        "jawOpen": jaw_open,
        "lipsClose": lips_close,
        "lipTuck": lip_tuck,
        "pucker": pucker,
        "wide": wide,
        "smile": smile,
        "frown": frown,
        "lipRaise": lip_raise,
        "blinkL": lambda p, lip, lid, **_: _blink(p, eye_l, lid),
        "blinkR": lambda p, lip, lid, **_: _blink(p, eye_r, lid),
        "browUpL": brow_up(-0.17),
        "browUpR": brow_up(0.17),
        "browDown": brow_down,
    }
