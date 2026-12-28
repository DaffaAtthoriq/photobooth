/**
 * Picute Studio — Camera & Film Filter Engine
 * Includes "Studio Bright" default tuning and a pixel-accurate "Velvia Slide"
 * reversal film preset (Tone LUT + WB/Tint + Selective HSL + Vignette + Fine Grain).
 */

export const FILTER_PRESETS = [
  {
    key: "bright",
    label: "Studio Bright",
    css: "brightness(1.08) contrast(1.04) saturate(1.06)",
    pixelGrade: null,
  },
  {
    key: "velvia",
    label: "Velvia Slide",
    // Smooth 60fps live preview approximation; final canvas uses true pixel grading below
    css: "brightness(0.95) contrast(1.24) saturate(1.28) hue-rotate(-3deg)",
    liveVignette: true,
    pixelGrade: "velvia",
  },
  {
    key: "none",
    label: "Original",
    css: "none",
    pixelGrade: null,
  },
  {
    key: "warm",
    label: "Warm Cream",
    css: "brightness(1.07) sepia(0.16) saturate(1.12) contrast(1.03)",
    pixelGrade: null,
  },
  {
    key: "vintage",
    label: "Vintage Film",
    css: "brightness(1.02) sepia(0.28) contrast(1.08) saturate(0.9)",
    pixelGrade: null,
  },
  {
    key: "bw",
    label: "B&W Classic",
    css: "brightness(1.06) grayscale(1) contrast(1.16)",
    pixelGrade: null,
  },
  {
    key: "rosy",
    label: "Rosy Soft",
    css: "brightness(1.08) saturate(1.14) hue-rotate(-7deg) contrast(1.0)",
    pixelGrade: null,
  },
];

export function getFilterPreset(key) {
  return FILTER_PRESETS.find((f) => f.key === key) || FILTER_PRESETS[0];
}

// Precomputed 256-entry Tone LUT for Velvia Slide:
// Exposure -0.25 EV, Contrast +28, Highlights -38, Shadows +2, Whites +10, Blacks -25
const VELVIA_TONE_LUT = (() => {
  const lut = new Uint8Array(256);
  const expGain = Math.pow(2, -0.25); // ~0.841

  for (let i = 0; i < 256; i++) {
    let x = (i / 255) * expGain;

    // Blacks (-25): crush deep lows for rich reversal film blacks
    x = (x - 0.042) / (1 - 0.042);
    x = Math.max(0, x);

    // Highlights (-38): gentle shoulder roll-off above 0.62 to lock bright colors
    if (x > 0.62) {
      const hi = (x - 0.62) / 0.38;
      x = 0.62 + (hi - 0.24 * hi * hi) * 0.38;
    }

    // Whites (+10): subtle clean lift near top while staying protected
    x *= 1.055;

    // Contrast (+28): classic slide S-curve around midtone 0.48
    const clamped = Math.max(0, Math.min(1, x));
    const s = clamped * clamped * (3 - 2 * clamped);
    x = clamped * 0.68 + s * 0.32;

    // Slight shadow preservation (+2) so dark hair/eyes keep subtle detail
    if (x < 0.25) {
      x += 0.006 * (1 - x / 0.25);
    }

    lut[i] = Math.max(0, Math.min(255, Math.round(x * 255)));
  }
  return lut;
})();

function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

function hueToRgb(p, q, t) {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

function hslToRgb(hDeg, s, l) {
  if (s <= 0) return [l, l, l];
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    hueToRgb(p, q, h + 1 / 3),
    hueToRgb(p, q, h),
    hueToRgb(p, q, h - 1 / 3),
  ];
}

function bandWeight(hue, center, halfWidth) {
  let diff = Math.abs(hue - center);
  if (diff > 180) diff = 360 - diff;
  if (diff >= halfWidth) return 0;
  // Smooth raised-cosine falloff
  return 0.5 * (1 + Math.cos((Math.PI * diff) / halfWidth));
}

/**
 * Apply true pixel-level Velvia Slide reversal film grading onto a Canvas 2D context.
 * Tuned for portraits & photostrips (skin-safe orange, vivid emerald green, deep blue,
 * subtle magenta Velvia tint, soft vignette -20, and fine film grain ~11).
 */
export function applyVelviaGrade(ctx, width, height) {
  const imgData = ctx.getImageData(0, 0, width, height);
  const d = imgData.data;

  // Deterministic lightweight PRNG for crisp consistent fine grain
  let seed = (width * 73856093) ^ (height * 19349663);
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) | 0;
    return ((seed >>> 16) & 0xff) / 255 - 0.5;
  };

  const cx = width * 0.5;
  const cy = height * 0.5;
  const invRx = 1 / Math.max(cx, 1);
  const invRy = 1 / Math.max(cy, 1);

  for (let y = 0; y < height; y++) {
    const dy = (y - cy) * invRy;
    const dy2 = dy * dy;

    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;

      // 1) Tone Curve LUT (Exposure, Contrast, Highlights, Shadows, Whites, Blacks)
      let r = VELVIA_TONE_LUT[d[idx]] / 255;
      let g = VELVIA_TONE_LUT[d[idx + 1]] / 255;
      let b = VELVIA_TONE_LUT[d[idx + 2]] / 255;

      // 2) White Balance: subtle warmth (+150K) + Velvia magenta Tint (+8)
      r = Math.min(1, r * 1.028);
      g = Math.max(0, g * 0.986);
      b = Math.min(1, b * 1.012);

      // 3) Selective HSL + Vibrance (+24) + Saturation (+12)
      let [h, s, l] = rgbToHsl(r, g, b);

      if (s > 0.02) {
        const wRed = bandWeight(h, 0, 26);
        const wOrange = bandWeight(h, 28, 22);
        const wGreen = bandWeight(h, 120, 48);
        const wBlueAqua = bandWeight(h, 212, 54);

        // Hue shifts: Red -3 deg, Orange -2 deg, Green -15 deg (emerald/vivid)
        h += wRed * -3 + wOrange * -2 + wGreen * -15;

        // Vibrance (+24) lifts lower-sat colors while protecting high-sat skin/reds
        const vibranceBoost = 0.22 * (1 - s) * (1 - wOrange * 0.55);
        // Base Saturation (+12) + Selective Saturation (Red +20, Green +24, Blue/Aqua +24)
        const satFactor =
          1.11 + vibranceBoost + wRed * 0.2 + wGreen * 0.24 + wBlueAqua * 0.24 - wOrange * 0.04;
        s = Math.max(0, Math.min(1, s * satFactor));

        // Luminance: Orange +1.5% (skin-friendly), Green -14%, Blue/Aqua -22%
        const lumDelta = wOrange * 0.015 - wGreen * 0.065 - wBlueAqua * 0.1;
        l = Math.max(0, Math.min(1, l + lumDelta));

        [r, g, b] = hslToRgb(h, s, l);
      }

      // 4) Soft Vignette (-20, Feather ~62%)
      const dx = (x - cx) * invRx;
      const dist = Math.sqrt(dx * dx + dy2); // 0 at center, ~1.41 at corners
      if (dist > 0.58) {
        const t = Math.min(1, (dist - 0.58) / 0.85);
        const vig = 1 - 0.22 * t * t;
        r *= vig;
        g *= vig;
        b *= vig;
      }

      // 5) Fine Slide Film Grain (Amount ~11, subtle luminance noise)
      const grain = nextRand() * 0.042;
      d[idx] = Math.max(0, Math.min(255, Math.round((r + grain) * 255)));
      d[idx + 1] = Math.max(0, Math.min(255, Math.round((g + grain) * 255)));
      d[idx + 2] = Math.max(0, Math.min(255, Math.round((b + grain) * 255)));
    }
  }

  ctx.putImageData(imgData, 0, 0);
}
