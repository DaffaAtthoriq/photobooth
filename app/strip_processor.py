"""Automatic photo-slot detection and Photoshop white-hole transparency punchout."""

from __future__ import annotations

from collections import deque
from typing import Any
import numpy as np
from PIL import Image


def _find_components_downscaled(mask: np.ndarray, min_area: int) -> list[dict[str, Any]]:
    """Find large 4-connected components quickly on a 2x downscaled mask."""
    h, w = mask.shape
    small = mask[::2, ::2]
    sh, sw = small.shape
    visited = np.zeros((sh, sw), dtype=bool)
    comps: list[dict[str, Any]] = []

    for y in range(0, sh, 4):
        for x in range(0, sw, 4):
            if small[y, x] and not visited[y, x]:
                q = deque([(y, x)])
                visited[y, x] = True
                pts: list[tuple[int, int]] = []
                min_x = max_x = x
                min_y = max_y = y
                while q:
                    cy, cx = q.popleft()
                    pts.append((cy, cx))
                    if cx < min_x:
                        min_x = cx
                    if cx > max_x:
                        max_x = cx
                    if cy < min_y:
                        min_y = cy
                    if cy > max_y:
                        max_y = cy
                    for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                        if 0 <= ny < sh and 0 <= nx < sw and not visited[ny, nx] and small[ny, nx]:
                            visited[ny, nx] = True
                            q.append((ny, nx))
                area_full = len(pts) * 4
                if area_full >= min_area:
                    # Compute horizontal inner bounds to ignore rare thin sticker leaks on left/right edges,
                    # while always keeping full vertical bounds so rounded/arch tops & bottoms fill 100%.
                    xs_arr = np.array([p[1] for p in pts]) * 2
                    p_x0 = int(np.percentile(xs_arr, 1))
                    p_x1 = int(np.percentile(xs_arr, 99)) + 2
                    raw_x0, raw_y0 = min_x * 2, min_y * 2
                    raw_x1, raw_y1 = min(w, (max_x + 1) * 2), min(h, (max_y + 1) * 2)
                    bx0 = p_x0 if (p_x0 - raw_x0) > 35 else raw_x0
                    bx1 = p_x1 if (raw_x1 - p_x1) > 35 else raw_x1
                    by0 = raw_y0
                    by1 = raw_y1
                    mid_pt = pts[len(pts) // 2]
                    comps.append({
                        "area": area_full,
                        "bbox": (bx0, by0, min(w, bx1), min(h, by1)),
                        "seed": (mid_pt[0] * 2, mid_pt[1] * 2),
                    })
    return comps


def _scanline_flood_fill(mask: np.ndarray, seeds: list[tuple[int, int]]) -> np.ndarray:
    """Fast scanline flood fill on a full-resolution boolean mask."""
    h, w = mask.shape
    out = np.zeros((h, w), dtype=bool)
    for sy, sx in seeds:
        if not (0 <= sy < h and 0 <= sx < w) or not mask[sy, sx] or out[sy, sx]:
            continue
        stack = [(sy, sx)]
        while stack:
            y, x = stack.pop()
            lx = x
            while lx > 0 and mask[y, lx - 1] and not out[y, lx - 1]:
                lx -= 1
            rx = x
            while rx < w - 1 and mask[y, rx + 1] and not out[y, rx + 1]:
                rx += 1
            out[y, lx : rx + 1] = True
            for ny in (y - 1, y + 1):
                if 0 <= ny < h:
                    in_span = False
                    row_m = mask[ny]
                    row_o = out[ny]
                    for nx in range(lx, rx + 1):
                        if row_m[nx] and not row_o[nx]:
                            if not in_span:
                                stack.append((ny, nx))
                                in_span = True
                        else:
                            in_span = False
    return out


def _default_slots(width: int, height: int, layout_type: str) -> list[dict[str, int]]:
    """Fallback geometric slots if auto-detection cannot find cutouts."""
    if layout_type == "4-grid" or (layout_type == "auto" and width / max(height, 1) > 0.55):
        pad_x = int(width * 0.065)
        gap_x = int(width * 0.035)
        slot_w = (width - pad_x * 2 - gap_x) // 2
        slot_h = int(height * 0.34)
        top_y = int(height * 0.14)
        gap_y = int(height * 0.03)
        return [
            {"x": pad_x, "y": top_y, "w": slot_w, "h": slot_h},
            {"x": pad_x + slot_w + gap_x, "y": top_y, "w": slot_w, "h": slot_h},
            {"x": pad_x, "y": top_y + slot_h + gap_y, "w": slot_w, "h": slot_h},
            {"x": pad_x + slot_w + gap_x, "y": top_y + slot_h + gap_y, "w": slot_w, "h": slot_h},
        ]
    # Standard 3-vertical strip (matches 900x2380 proportions)
    pad_x = int(width * 0.078)
    slot_w = width - pad_x * 2
    slot_h = int(height * 0.24)
    start_y = int(height * 0.15)
    gap_y = int(height * 0.011)
    return [
        {"x": pad_x, "y": start_y + i * (slot_h + gap_y), "w": slot_w, "h": slot_h}
        for i in range(3)
    ]


def process_strip_image(
    img: Image.Image,
    layout_type: str = "auto",
    punch_white: bool = True,
) -> tuple[Image.Image, list[dict[str, int]], str, bool]:
    """
    Detect photo cutout slots (transparent or pure-white from Photoshop),
    optionally punch out pure-white photo windows to clean RGBA transparency,
    and return (processed_rgba_image, slots, resolved_layout_type, was_punched).
    """
    rgba = img.convert("RGBA")
    arr = np.array(rgba)
    h, w, _ = arr.shape
    total_area = h * w
    min_slot_area = int(total_area * 0.04)

    expected = 3 if layout_type == "3-vertical" else (4 if layout_type == "4-grid" else None)

    # 1) First check existing transparent cutouts
    alpha = arr[:, :, 3]
    transparent_mask = alpha < 25
    t_comps = _find_components_downscaled(transparent_mask, min_slot_area)
    valid = [
        c for c in t_comps
        if (c["bbox"][2] - c["bbox"][0]) > w * 0.24
        and (c["bbox"][3] - c["bbox"][1]) > h * 0.11
        and not (c["bbox"][0] <= 2 and c["bbox"][1] <= 2 and c["bbox"][2] >= w - 2 and c["bbox"][3] >= h - 2)
    ]

    punched = False

    # 2) If not already transparent (e.g. exported from Photoshop with white photo boxes), detect & punch white slots
    if len(valid) < 2 and punch_white:
        r = arr[:, :, 0].astype(np.int16)
        g = arr[:, :, 1].astype(np.int16)
        b = arr[:, :, 2].astype(np.int16)

        # Strict pure white excludes warm cream (#FFFBF0 / #FBF6EC)
        strict_white = (r >= 248) & (g >= 248) & (b >= 248) & (np.abs(r - b) <= 7) & (np.abs(r - g) <= 7)
        w_comps = _find_components_downscaled(strict_white, min_slot_area)
        w_comps = [
            c for c in w_comps
            if (c["bbox"][2] - c["bbox"][0]) > w * 0.24
            and (c["bbox"][3] - c["bbox"][1]) > h * 0.11
            and not (c["bbox"][0] <= 2 and c["bbox"][1] <= 2 and c["bbox"][2] >= w - 2 and c["bbox"][3] >= h - 2)
        ]

        if expected and len(w_comps) > expected:
            w_comps = sorted(w_comps, key=lambda c: c["area"], reverse=True)[:expected]

        if w_comps:
            soft_white = (r >= 234) & (g >= 234) & (b >= 234) & (np.abs(r - b) <= 13) & (np.abs(r - g) <= 13)
            # Restrict flood-fill strictly within each component's clean bounding box (+2px) so stickers outside don't leak
            cut_mask = np.zeros((h, w), dtype=bool)
            for c in w_comps:
                x0, y0, x1, y1 = c["bbox"]
                bx0, by0 = max(0, x0 - 2), max(0, y0 - 2)
                bx1, by1 = min(w, x1 + 2), min(h, y1 + 2)
                sub_soft = soft_white[by0:by1, bx0:bx1]
                sy, sx = c["seed"][0] - by0, c["seed"][1] - bx0
                sub_cut = _scanline_flood_fill(sub_soft, [(sy, sx)])

                # Also clear tiny pure-white pockets trapped behind overlapping twigs/ribbons INSIDE the slot bbox
                # (must be strict pure white >=253 and inset by 12px from edges so outer card/flowers stay untouched)
                inset = 12
                if (bx1 - bx0) > inset * 2 and (by1 - by0) > inset * 2:
                    sub_strict = (
                        (r[by0:by1, bx0:bx1] >= 253)
                        & (g[by0:by1, bx0:bx1] >= 253)
                        & (b[by0:by1, bx0:bx1] >= 253)
                    )
                    inner_only = np.zeros_like(sub_strict)
                    inner_only[inset:-inset, inset:-inset] = True
                    trapped_seeds = np.argwhere(sub_strict & inner_only & (~sub_cut))
                    if len(trapped_seeds) > 0:
                        # Sample sparse seeds so we catch any trapped pure-white pocket behind overlays
                        step = max(1, len(trapped_seeds) // 60)
                        extra_seeds = [(int(pt[0]), int(pt[1])) for pt in trapped_seeds[::step]]
                        sub_cut |= _scanline_flood_fill(sub_soft & inner_only, extra_seeds)

                cut_mask[by0:by1, bx0:bx1] |= sub_cut

            arr[cut_mask, 3] = 0

            # Anti-aliased 1px fringe softening along cutout boundary
            p = np.pad(cut_mask, 1, mode="constant", constant_values=False)
            dil = (
                p[:-2, :-2] | p[:-2, 1:-1] | p[:-2, 2:]
                | p[1:-1, :-2] | p[1:-1, 1:-1] | p[1:-1, 2:]
                | p[2:, :-2] | p[2:, 1:-1] | p[2:, 2:]
            )
            fringe = dil & (~cut_mask)
            lum = (r + g + b) / 3.0
            fringe_alpha = np.clip((250.0 - lum) / 55.0, 0.0, 1.0) * 255.0
            arr[:, :, 3] = np.where(
                fringe & (lum > 195),
                np.minimum(arr[:, :, 3], fringe_alpha).astype(np.uint8),
                arr[:, :, 3],
            )
            valid = w_comps
            punched = True

    if expected and len(valid) > expected:
        valid = sorted(valid, key=lambda c: c["area"], reverse=True)[:expected]

    if not valid:
        slots = _default_slots(w, h, layout_type)
        resolved = "4-grid" if len(slots) == 4 else "3-vertical"
        return Image.fromarray(arr, mode="RGBA"), slots, resolved, punched

    # Sort slots in reading order (top-to-bottom row bands, then left-to-right)
    row_band = max(80, h // 15)
    valid.sort(key=lambda c: (c["bbox"][1] // row_band, c["bbox"][0]))
    slots = [
        {
            "x": int(c["bbox"][0]),
            "y": int(c["bbox"][1]),
            "w": int(c["bbox"][2] - c["bbox"][0]),
            "h": int(c["bbox"][3] - c["bbox"][1]),
        }
        for c in valid
    ]

    if layout_type in ("3-vertical", "4-grid"):
        resolved = layout_type
    else:
        # Infer layout type from slot arrangement
        if len(slots) == 4:
            xs = sorted(s["x"] for s in slots)
            resolved = "4-grid" if (xs[-1] - xs[0]) > w * 0.2 else "4-vertical"
        elif len(slots) == 3:
            resolved = "3-vertical"
        else:
            resolved = f"{len(slots)}-slots"

    return Image.fromarray(arr, mode="RGBA"), slots, resolved, punched
