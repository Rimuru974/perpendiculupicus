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
    # Palette Côte Ouest de La Réunion
    bg_deep: ColorRGBA = (7.0, 23.0, 44.0, 1.0)         # #07172C Fosse / Ombre
    bg_primary: ColorRGBA = (13.0, 43.0, 82.0, 1.0)      # #0D2B52 Bleu Côte Ouest
    bg_cobalt: ColorRGBA = (30.0, 79.0, 138.0, 1.0)      # #1E4F8A Cobalt 16h
    turquoise: ColorRGBA = (28.0, 163.0, 168.0, 1.0)     # #1CA3A8 Sillage Turquoise
    foam: ColorRGBA = (247.0, 250.0, 252.0, 1.0)         # #F7FAFC Écume Pure
    mist: ColorRGBA = (220.0, 230.0, 240.0, 1.0)         # #DCE6F0 Brume Salée

    aa = 1.35 / size
    badge_radius = 0.42 if maskable else 0.52
    ring_radius = badge_radius + (0.072 if maskable else 0.088)
    ring_half_w = 0.020 if maskable else 0.023
    glyph_scale = badge_radius * 1.42

    raw_rows = bytearray()
    for y in range(size):
        raw_rows.append(0)  # PNG filter type 0 (None)
        ny = ((y + 0.5) / size) * 2.0 - 1.0  # -1..1
        for x in range(size):
            nx = ((x + 0.5) / size) * 2.0 - 1.0  # -1..1

            # Fond dégradé océan profond : Cobalt 16h -> Bleu Côte Ouest -> Fosse / Ombre
            grad_bg = _clamp(0.5 * (ny + 1.0) * 0.8 + 0.5 * (nx + 1.0) * 0.2)
            if grad_bg < 0.48:
                col = _mix(bg_cobalt, bg_primary, grad_bg / 0.48)
            else:
                col = _mix(bg_primary, bg_deep, (grad_bg - 0.48) / 0.52)

            # Lumière rasante 16h en haut à gauche + halo turquoise subtil
            dist_center = math.hypot(nx, ny)
            sheen = math.exp(-(((nx + 0.35) ** 2 + (ny + 0.55) ** 2) / 0.75)) * 0.18
            col = _alpha_over(col, (mist[0], mist[1], mist[2], sheen))
            glow = math.exp(-((dist_center / (badge_radius * 1.65)) ** 2) * 2.0) * 0.22
            col = _alpha_over(col, (turquoise[0], turquoise[1], turquoise[2], glow))

            # Vague d'étrave asymétrique en partie basse + filet Sillage Turquoise & écume
            wave_y = 0.52 - 0.11 * math.sin((nx + 0.28) * 2.15) - 0.05 * math.cos(nx * 4.2 - 0.4)
            d_wave = ny - wave_y
            wave_fill_a = _clamp(0.5 + d_wave / (aa * 1.4))
            if wave_fill_a > 0.0:
                wave_col = _mix(bg_primary, bg_deep, _clamp((ny - 0.35) * 1.3))
                col = _alpha_over(col, (wave_col[0], wave_col[1], wave_col[2], 0.78 * wave_fill_a))

            # Filet Sillage Turquoise longeant la crête de la vague
            d_crest = abs(d_wave) - (0.011 if maskable else 0.013)
            crest_a = _clamp(0.5 - d_crest / aa) * 0.72
            if crest_a > 0.0:
                col = _alpha_over(col, (turquoise[0], turquoise[1], turquoise[2], crest_a))

            # Éclat d'écume fine juste au-dessus de la crête centrale
            d_foam = abs(d_wave + 0.017) - 0.006
            foam_fade = _clamp(1.0 - abs(nx - 0.08) * 1.15)
            foam_a = _clamp(0.5 - d_foam / aa) * 0.42 * foam_fade
            if foam_a > 0.0:
                col = _alpha_over(col, (foam[0], foam[1], foam[2], foam_a))

            # Seconde vague lointaine encore plus douce en tout bas
            wave2_y = 0.72 + 0.065 * math.sin((nx - 0.4) * 2.7)
            d_wave2 = ny - wave2_y
            w2_a = _clamp(0.5 + d_wave2 / (aa * 1.5)) * 0.55
            if w2_a > 0.0:
                col = _alpha_over(col, (bg_deep[0], bg_deep[1], bg_deep[2], w2_a))

            # Pour l'icône standard, léger cadre aux coins arrondis en Brume Salée
            if not maskable:
                border_d = abs(_sd_rounded_box(nx, ny, 0.96, 0.96, 0.36)) - 0.012
                border_a = _clamp(0.5 - border_d / aa) * 0.22
                if border_a > 0.0:
                    col = _alpha_over(col, (mist[0], mist[1], mist[2], border_a))

            # Anneau concentrique Sillage Turquoise mêlé à Brume Salée sur l'arc supérieur
            d_ring = abs(_sd_circle(nx, ny, 0.0, 0.0, ring_radius)) - ring_half_w
            ring_a = _clamp(0.5 - d_ring / aa)
            if ring_a > 0.0:
                angle = math.atan2(ny, nx)  # -pi..pi
                mix_t = _clamp(0.5 - 0.5 * math.sin(angle))  # haut = Brume Salée, bas = Turquoise
                ring_col = _mix(turquoise, mist, mix_t * 0.65)
                col = _alpha_over(col, (ring_col[0], ring_col[1], ring_col[2], 0.88 * ring_a))

            # Médaillon central Bleu Côte Ouest -> Cobalt 16h cerclé de Brume Salée
            d_badge = _sd_circle(nx, ny, 0.0, 0.0, badge_radius)
            badge_a = _clamp(0.5 - d_badge / aa)
            if badge_a > 0.0:
                grad_t = _clamp(0.5 + (nx + ny) / (badge_radius * 2.2))
                badge_col = _mix(bg_cobalt, bg_primary, grad_t)
                # Reflet subtil de lumière rasante 16h en haut à gauche du médaillon
                hi = _clamp(1.0 - math.hypot(nx + 0.10, ny + 0.16) / (badge_radius * 1.15)) * 0.18
                badge_col = _mix(badge_col, foam, hi)
                col = _alpha_over(col, (badge_col[0], badge_col[1], badge_col[2], badge_a))

                # Liseré intérieur fin du médaillon
                d_rim = abs(d_badge + (0.011 if maskable else 0.012)) - (0.010 if maskable else 0.011)
                rim_a = _clamp(0.5 - d_rim / aa) * 0.62 * badge_a
                if rim_a > 0.0:
                    col = _alpha_over(col, (mist[0], mist[1], mist[2], rim_a))

                # Symbole ₿ légèrement incliné (-10°) en Écume Pure (#F7FAFC)
                ang = math.radians(10.0)
                ca, sa = math.cos(ang), math.sin(ang)
                gx = (nx * ca - ny * sa) / glyph_scale
                gy = (nx * sa + ny * ca) / glyph_scale
                d_glyph = _sd_bitcoin_b(gx, gy) * glyph_scale
                glyph_a = _clamp(0.5 - d_glyph / aa) * badge_a
                if glyph_a > 0.0:
                    col = _alpha_over(col, (foam[0], foam[1], foam[2], glyph_a))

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
