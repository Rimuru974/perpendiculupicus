#!/usr/bin/env python3
"""Génère des icônes PNG anti-aliasées pour la PWA Android (100% stdlib Python).

Sorties dans site/icons/ :
- icon-192.png (192x192, any)
- icon-512.png (512x512, any)
- icon-maskable-512.png (512x512, maskable avec zone de sécurité >= 22%)
- apple-touch-icon.png (180x180)
"""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path
from typing import Tuple

BASE_DIR = Path(__file__).resolve().parent.parent
ICONS_DIR = BASE_DIR / "site" / "icons"

ColorRGBA = Tuple[float, float, float, float]


def _clamp(val: float, low: float = 0.0, high: float = 1.0) -> float:
    return low if val < low else (high if val > high else val)


def _mix(a: ColorRGBA, b: ColorRGBA, t: float) -> ColorRGBA:
    t = _clamp(t)
    return (
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
        a[3] + (b[3] - a[3]) * t,
    )


def _alpha_over(dst: ColorRGBA, src: ColorRGBA) -> ColorRGBA:
    sa = _clamp(src[3])
    da = _clamp(dst[3])
    out_a = sa + da * (1.0 - sa)
    if out_a <= 1e-6:
        return (0.0, 0.0, 0.0, 0.0)
    r = (src[0] * sa + dst[0] * da * (1.0 - sa)) / out_a
    g = (src[1] * sa + dst[1] * da * (1.0 - sa)) / out_a
    b = (src[2] * sa + dst[2] * da * (1.0 - sa)) / out_a
    return (r, g, b, out_a)


def _sd_rounded_box(px: float, py: float, hx: float, hy: float, r: float) -> float:
    qx = abs(px) - (hx - r)
    qy = abs(py) - (hy - r)
    outside = math.hypot(max(qx, 0.0), max(qy, 0.0))
    inside = min(max(qx, qy), 0.0)
    return outside + inside - r


def _sd_circle(px: float, py: float, cx: float, cy: float, r: float) -> float:
    return math.hypot(px - cx, py - cy) - r


def _sd_bitcoin_b(px: float, py: float) -> float:
    """Distance signée géométrique d'un symbole ₿ centré, échelle normalisée ~[-0.5, 0.5]."""
    # Barres verticales (haut et bas dépassant du B)
    left_prong = _sd_rounded_box(px + 0.088, py, 0.036, 0.44, 0.012)
    right_prong = _sd_rounded_box(px - 0.052, py, 0.036, 0.44, 0.012)

    # Tronc et empattements gauches
    stem = _sd_rounded_box(px + 0.145, py, 0.054, 0.315, 0.014)
    top_serif = _sd_rounded_box(px + 0.18, py + 0.285, 0.095, 0.036, 0.012)
    bot_serif = _sd_rounded_box(px + 0.18, py - 0.285, 0.095, 0.036, 0.012)

    # Barres horizontales de liaison
    top_bar = _sd_rounded_box(px + 0.015, py + 0.285, 0.165, 0.038, 0.012)
    mid_bar = _sd_rounded_box(px + 0.005, py + 0.005, 0.185, 0.036, 0.012)
    bot_bar = _sd_rounded_box(px + 0.015, py - 0.285, 0.16, 0.038, 0.012)

    # Boucle supérieure (en haut, y < 0)
    upper_outer = _sd_circle(px, py, 0.05, -0.145, 0.178)
    upper_inner = _sd_circle(px, py, 0.04, -0.145, 0.102)
    upper_bowl = max(upper_outer, -upper_inner, -(px + 0.02))

    # Boucle inférieure (en bas, y > 0, légèrement plus large)
    lower_outer = _sd_circle(px, py, 0.068, 0.148, 0.178)
    lower_inner = _sd_circle(px, py, 0.054, 0.148, 0.102)
    lower_bowl = max(lower_outer, -lower_inner, -(px + 0.02))

    d = min(
        left_prong,
        right_prong,
        stem,
        top_serif,
        bot_serif,
        top_bar,
        mid_bar,
        bot_bar,
        upper_bowl,
        lower_bowl,
    )

    # Creuser proprement l'intérieur des deux boucles (forme D arrondie)
    hole_u = max(_sd_circle(px, py, 0.04, -0.145, 0.100), -(px + 0.088))
    hole_l = max(_sd_circle(px, py, 0.054, 0.148, 0.100), -(px + 0.088))
    d = max(d, -min(hole_u, hole_l))
    return d


def _render_icon(size: int, maskable: bool = False) -> bytes:
    bg_dark: ColorRGBA = (11.0, 15.0, 23.0, 1.0)      # #0b0f17
    bg_navy: ColorRGBA = (20.0, 28.0, 44.0, 1.0)      # #141c2c
    orange_hi: ColorRGBA = (255.0, 168.0, 45.0, 1.0)  # bright btc orange
    orange_lo: ColorRGBA = (217.0, 119.0, 6.0, 1.0)   # #d97706
    green_ring: ColorRGBA = (34.0, 197.0, 94.0, 0.72) # subtle zone-verte accent
    glyph_dark: ColorRGBA = (11.0, 15.0, 23.0, 1.0)   # crisp dark B on orange badge

    aa = 1.35 / size
    badge_radius = 0.44 if maskable else 0.56
    ring_radius = badge_radius + (0.068 if maskable else 0.082)
    ring_half_w = 0.020 if maskable else 0.024
    glyph_scale = badge_radius * 1.42

    raw_rows = bytearray()
    for y in range(size):
        raw_rows.append(0)  # PNG filter type 0 (None)
        ny = ((y + 0.5) / size) * 2.0 - 1.0  # -1..1
        for x in range(size):
            nx = ((x + 0.5) / size) * 2.0 - 1.0  # -1..1

            # Fond dégradé radial sombre
            dist_center = math.hypot(nx, ny)
            col = _mix(bg_navy, bg_dark, _clamp(dist_center * 0.95))

            # Légère lueur orange ambiante derrière le badge
            glow = math.exp(-((dist_center / (badge_radius * 1.55)) ** 2) * 2.2) * 0.26
            col = _alpha_over(col, (247.0, 147.0, 26.0, glow))

            # Pour l'icône standard, léger cadre aux coins arrondis
            if not maskable:
                border_d = abs(_sd_rounded_box(nx, ny, 0.96, 0.96, 0.36)) - 0.012
                border_a = _clamp(0.5 - border_d / aa) * 0.14
                if border_a > 0.0:
                    col = _alpha_over(col, (255.0, 255.0, 255.0, border_a))

            # Anneau d'accent vert/orange (rappel visuel des zones MVRV)
            d_ring = abs(_sd_circle(nx, ny, 0.0, 0.0, ring_radius)) - ring_half_w
            ring_a = _clamp(0.5 - d_ring / aa)
            if ring_a > 0.0:
                angle = math.atan2(ny, nx)  # -pi..pi
                # Bas-gauche vert, haut-droit orange/rouge
                mix_t = _clamp(0.5 + 0.5 * math.sin(angle - 0.6))
                ring_col = _mix(green_ring, (239.0, 68.0, 68.0, 0.72), mix_t)
                col = _alpha_over(col, (ring_col[0], ring_col[1], ring_col[2], ring_col[3] * ring_a))

            # Badge circulaire Bitcoin orange avec dégradé diagonal
            d_badge = _sd_circle(nx, ny, 0.0, 0.0, badge_radius)
            badge_a = _clamp(0.5 - d_badge / aa)
            if badge_a > 0.0:
                grad_t = _clamp(0.5 + (nx + ny) / (badge_radius * 2.4))
                badge_col = _mix(orange_hi, orange_lo, grad_t)
                # Reflet subtil en haut du badge
                hi = _clamp(1.0 - math.hypot(nx + 0.08, ny + 0.16) / (badge_radius * 1.15)) * 0.22
                badge_col = _mix(badge_col, (255.0, 240.0, 200.0, 1.0), hi)
                col = _alpha_over(col, (badge_col[0], badge_col[1], badge_col[2], badge_a))

                # Symbole ₿ légèrement incliné (-10°)
                ang = math.radians(10.0)
                ca, sa = math.cos(ang), math.sin(ang)
                gx = (nx * ca - ny * sa) / glyph_scale
                gy = (nx * sa + ny * ca) / glyph_scale
                d_glyph = _sd_bitcoin_b(gx, gy) * glyph_scale
                glyph_a = _clamp(0.5 - d_glyph / aa) * badge_a
                if glyph_a > 0.0:
                    col = _alpha_over(col, (glyph_dark[0], glyph_dark[1], glyph_dark[2], glyph_a))

            raw_rows.append(int(_clamp(col[0], 0.0, 255.0) + 0.5))
            raw_rows.append(int(_clamp(col[1], 0.0, 255.0) + 0.5))
            raw_rows.append(int(_clamp(col[2], 0.0, 255.0) + 0.5))

    return _encode_png_rgb(size, size, bytes(raw_rows))


def _chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def _encode_png_rgb(width: int, height: int, raw_scanlines: bytes) -> bytes:
    header = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    idat = zlib.compress(raw_scanlines, level=6)
    return header + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", idat) + _chunk(b"IEND", b"")


def main() -> int:
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    specs = [
        ("icon-192.png", 192, False),
        ("icon-512.png", 512, False),
        ("icon-maskable-512.png", 512, True),
        ("apple-touch-icon.png", 180, False),
    ]
    for filename, size, maskable in specs:
        out_path = ICONS_DIR / filename
        out_path.write_bytes(_render_icon(size=size, maskable=maskable))
        print(f"Icône générée : {out_path} ({size}x{size}, maskable={maskable})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
