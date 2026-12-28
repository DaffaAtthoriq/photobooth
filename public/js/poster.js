/**
 * Picute Studio — Poster / IG Story (1080 x 1920) Composer
 * Arranges 1 to 3 photostrips artistically with subtle editorial tilt and soft
 * drop shadows over either a custom solid color or a prepared background image.
 */

export const POSTER_WIDTH = 1080;
export const POSTER_HEIGHT = 1920;

export const POSTER_BACKGROUNDS = [
  { id: "bg-1", label: "Denim Bow", url: "/backgrounds/1.png?v=2", darkHeader: true },
  { id: "bg-2", label: "Pink Coquette", url: "/backgrounds/2.png?v=2", darkHeader: false },
];

export const POSTER_COLORS = [
  { hex: "#EDE3C8", label: "Parchment Cream" },
  { hex: "#FFFBF2", label: "Warm Ivory" },
  { hex: "#F9DCE3", label: "Blush Pink" },
  { hex: "#D9E7F5", label: "Sky Mist" },
  { hex: "#DCE8D8", label: "Matcha Sage" },
  { hex: "#1B2A3D", label: "Ink Navy" },
  { hex: "#5C1F2E", label: "Burgundy" },
  { hex: "#19191D", label: "Charcoal" },
];

function drawCoverImage(ctx, img, w, h) {
  const sw = img.naturalWidth || img.width;
  const sh = img.naturalHeight || img.height;
  if (!sw || !sh) return;
  const srcRatio = sw / sh;
  const dstRatio = w / h;
  let sx = 0,
    sy = 0,
    cw = sw,
    ch = sh;
  if (srcRatio > dstRatio) {
    cw = sh * dstRatio;
    sx = (sw - cw) / 2;
  } else {
    ch = sw / dstRatio;
    sy = (sh - ch) / 2;
  }
  ctx.drawImage(img, sx, sy, cw, ch, 0, 0, w, h);
}

function getStripTransforms(count, hasHeaderLogo) {
  const centerY = hasHeaderLogo ? POSTER_HEIGHT * 0.545 : POSTER_HEIGHT * 0.505;
  if (count === 1) {
    return [
      { cx: POSTER_WIDTH * 0.5, cy: centerY, maxH: 1380, maxW: 620, angleDeg: -2.8 },
    ];
  }
  if (count === 2) {
    // Classic overlapping diagonal pair (inspired by reference poster)
    return [
      { cx: POSTER_WIDTH * 0.345, cy: centerY + 42, maxH: 1240, maxW: 480, angleDeg: -6.2 },
      { cx: POSTER_WIDTH * 0.655, cy: centerY - 38, maxH: 1240, maxW: 480, angleDeg: 5.8 },
    ];
  }
  // 3-strip studio fan (draw left & right first, center forward on top)
  return [
    { cx: POSTER_WIDTH * 0.245, cy: centerY + 56, maxH: 1120, maxW: 410, angleDeg: -9.5 },
    { cx: POSTER_WIDTH * 0.755, cy: centerY + 56, maxH: 1120, maxW: 410, angleDeg: 9.5 },
    { cx: POSTER_WIDTH * 0.5, cy: centerY - 32, maxH: 1180, maxW: 430, angleDeg: 0.6 },
  ];
}

function isDarkHex(hex) {
  const clean = (hex || "#EDE3C8").replace("#", "");
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 135;
}

/**
 * Render 1-3 strip canvases onto a 1080x1920 poster canvas.
 * @param {HTMLCanvasElement} targetCanvas
 * @param {Array<HTMLCanvasElement|HTMLImageElement>} stripCanvases (1..3 items)
 * @param {Object} opts
 * @param {"color"|"image"} opts.bgMode
 * @param {string} opts.bgColor
 * @param {HTMLImageElement|null} opts.bgImage
 * @param {boolean} opts.showLogo
 * @param {HTMLImageElement|null} opts.logoImage
 */
export function renderPosterCanvas(targetCanvas, stripCanvases, opts) {
  const {
    bgMode = "color",
    bgColor = "#EDE3C8",
    bgImage = null,
    darkBg = false,
    showLogo = true,
    logoImage = null,
  } = opts;

  targetCanvas.width = POSTER_WIDTH;
  targetCanvas.height = POSTER_HEIGHT;
  const ctx = targetCanvas.getContext("2d");

  // 1) Background layer
  ctx.fillStyle = bgColor || "#EDE3C8";
  ctx.fillRect(0, 0, POSTER_WIDTH, POSTER_HEIGHT);

  if (bgMode === "image" && bgImage) {
    drawCoverImage(ctx, bgImage, POSTER_WIDTH, POSTER_HEIGHT);
  } else {
    // Subtle studio paper radial glow so solid backgrounds feel rich and editorial
    const dark = isDarkHex(bgColor);
    const grad = ctx.createRadialGradient(
      POSTER_WIDTH * 0.5,
      POSTER_HEIGHT * 0.52,
      80,
      POSTER_WIDTH * 0.5,
      POSTER_HEIGHT * 0.52,
      POSTER_HEIGHT * 0.62
    );
    if (dark) {
      grad.addColorStop(0, "rgba(255, 255, 255, 0.08)");
      grad.addColorStop(1, "rgba(0, 0, 0, 0.22)");
    } else {
      grad.addColorStop(0, "rgba(255, 255, 255, 0.24)");
      grad.addColorStop(1, "rgba(27, 42, 61, 0.09)");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, POSTER_WIDTH, POSTER_HEIGHT);
  }

  // 2) Optional subtle Picute Studio header badge on top
  const drawHeader = Boolean(showLogo && logoImage);
  if (drawHeader) {
    const logoH = 88;
    const aspect = (logoImage.naturalWidth || 2828) / Math.max(logoImage.naturalHeight || 974, 1);
    const logoW = logoH * aspect;
    const lx = (POSTER_WIDTH - logoW) / 2;
    const ly = 112;

    const needsPill = bgMode === "color" ? isDarkHex(bgColor) : Boolean(darkBg);
    if (needsPill) {
      // Soft cream pill behind burgundy logo so it stays crisp on dark backgrounds/denim
      const padX = 34;
      const padY = 18;
      ctx.save();
      ctx.fillStyle = "rgba(247, 242, 227, 0.94)";
      ctx.beginPath();
      ctx.roundRect(lx - padX, ly - padY, logoW + padX * 2, logoH + padY * 2, 999);
      ctx.fill();
      ctx.restore();
    }
    ctx.drawImage(logoImage, lx, ly, logoW, logoH);
  }

  // 3) Draw 1, 2, or 3 tilted strips with realistic soft drop shadows
  const items = stripCanvases.slice(0, 3);
  if (items.length === 0) return targetCanvas;

  // For 3 strips, reorder visual draw order so strip[1] (middle) renders last (on top)
  const drawOrder = items.length === 3 ? [items[0], items[2], items[1]] : items;
  const transforms = getStripTransforms(items.length, drawOrder && drawHeader);

  drawOrder.forEach((stripSrc, i) => {
    const tf = transforms[i];
    const sw = stripSrc.naturalWidth || stripSrc.width || 900;
    const sh = stripSrc.naturalHeight || stripSrc.height || 2380;
    const scale = Math.min(tf.maxW / sw, tf.maxH / sh);
    const dw = sw * scale;
    const dh = sh * scale;

    ctx.save();
    ctx.translate(tf.cx, tf.cy);
    ctx.rotate((tf.angleDeg * Math.PI) / 180);

    // Soft ambient shadow (matching editorial printed photo strip look)
    ctx.shadowColor = "rgba(27, 42, 61, 0.30)";
    ctx.shadowBlur = 46;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 22;

    // White backing rect draws the shadow crisply even if strip has rounded transparent edges
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(-dw / 2, -dh / 2, dw, dh);

    // Draw actual strip crisp without double shadow
    ctx.shadowColor = "transparent";
    ctx.drawImage(stripSrc, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  });

  return targetCanvas;
}
