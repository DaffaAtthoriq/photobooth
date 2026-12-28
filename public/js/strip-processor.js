/*
 * Browser-side equivalent of app/strip_processor.py for Pages uploads.
 *
 * Canvas is used only in the admin browser. The Pages Function stores the
 * resulting PNG and the validated slot metadata; it does not need an image
 * codec or a third-party dependency in the Workers runtime.
 */

export async function processStripFile(file, layoutType = "auto", punchWhite = true) {
  const loaded = await loadSource(file);
  const source = loaded.source;
  const width = source.naturalWidth || source.width;
  const height = source.naturalHeight || source.height;
  if (!width || !height) throw new Error("Ukuran gambar tidak terbaca.");

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Browser tidak menyediakan Canvas 2D.");
  context.drawImage(source, 0, 0, width, height);
  const image = context.getImageData(0, 0, width, height);
  const data = image.data;
  const totalArea = width * height;
  const minSlotArea = Math.floor(totalArea * 0.04);
  const expected = layoutType === "3-vertical" ? 3 : layoutType === "4-grid" ? 4 : null;

  let valid = filterComponents(findComponents(buildAlphaMask(data, width, height), width, height, minSlotArea), width, height);
  let punched = false;

  if (valid.length < 2 && punchWhite) {
    const whiteMasks = buildWhiteMasks(data, width, height);
    let whiteComponents = filterComponents(
      findComponents(whiteMasks.strict, width, height, minSlotArea),
      width,
      height
    );
    if (expected && whiteComponents.length > expected) {
      whiteComponents = whiteComponents.sort(byAreaDescending).slice(0, expected);
    }

    if (whiteComponents.length) {
      const cutMask = new Uint8Array(width * height);
      for (const component of whiteComponents) {
        const [x0, y0, x1, y1] = component.bbox;
        const bx0 = Math.max(0, x0 - 2);
        const by0 = Math.max(0, y0 - 2);
        const bx1 = Math.min(width, x1 + 2);
        const by1 = Math.min(height, y1 + 2);
        const sy = component.seed[0];
        const sx = component.seed[1];
        const filled = floodFill(
          whiteMasks.soft,
          width,
          height,
          [[sy, sx]],
          [bx0, by0, bx1, by1]
        );
        orMask(cutMask, filled);

        const inset = 12;
        if (bx1 - bx0 > inset * 2 && by1 - by0 > inset * 2) {
          const inner = [bx0 + inset, by0 + inset, bx1 - inset, by1 - inset];
          const trappedSeeds = [];
          for (let y = inner[1]; y < inner[3]; y += 1) {
            for (let x = inner[0]; x < inner[2]; x += 1) {
              const index = y * width + x;
              if (whiteMasks.strict[index] && !filled[index]) trappedSeeds.push([y, x]);
            }
          }
          if (trappedSeeds.length) {
            const step = Math.max(1, Math.floor(trappedSeeds.length / 60));
            const sampled = trappedSeeds.filter((_, index) => index % step === 0);
            orMask(cutMask, floodFill(whiteMasks.soft, width, height, sampled, inner));
          }
        }
      }

      applyPunchout(data, width, height, cutMask);
      valid = whiteComponents;
      punched = true;
    }
  }

  if (expected && valid.length > expected) valid = valid.sort(byAreaDescending).slice(0, expected);
  const slots = valid.length ? slotsFromComponents(valid, width, height) : fallbackSlots(width, height, layoutType);
  const resolvedLayout = valid.length ? inferLayout(slots, width, layoutType) : slots.length === 4 ? "4-grid" : "3-vertical";
  context.putImageData(image, 0, 0);
  const blob = await canvasToPng(canvas);
  loaded.cleanup();
  return { blob, width, height, slots, resolvedLayout, wasPunched: punched };
}

async function loadSource(file) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, cleanup: () => bitmap.close?.() };
    } catch {
      // Fall through for browsers whose bitmap decoder rejects this image.
    }
  }
  const url = URL.createObjectURL(file);
  const image = await new Promise((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("File gambar tidak valid."));
    element.src = url;
  });
  return { source: image, cleanup: () => URL.revokeObjectURL(url) };
}

function buildAlphaMask(data, width, height) {
  const mask = new Uint8Array(width * height);
  for (let pixel = 0; pixel < width * height; pixel += 1) mask[pixel] = data[pixel * 4 + 3] < 25 ? 1 : 0;
  return mask;
}

function buildWhiteMasks(data, width, height) {
  const strict = new Uint8Array(width * height);
  const soft = new Uint8Array(width * height);
  for (let index = 0, pixel = 0; pixel < width * height; pixel += 1, index += 4) {
    const r = data[index];
    const g = data[index + 1];
    const b = data[index + 2];
    const rb = Math.abs(r - b);
    const rg = Math.abs(r - g);
    strict[pixel] = r >= 248 && g >= 248 && b >= 248 && rb <= 7 && rg <= 7 ? 1 : 0;
    soft[pixel] = r >= 234 && g >= 234 && b >= 234 && rb <= 13 && rg <= 13 ? 1 : 0;
  }
  return { strict, soft };
}

function findComponents(mask, width, height, minArea) {
  const smallWidth = Math.ceil(width / 2);
  const smallHeight = Math.ceil(height / 2);
  const visited = new Uint8Array(smallWidth * smallHeight);
  const components = [];
  const sample = (y, x) => mask[Math.min(height - 1, y * 2) * width + Math.min(width - 1, x * 2)];

  for (let startY = 0; startY < smallHeight; startY += 4) {
    for (let startX = 0; startX < smallWidth; startX += 4) {
      const start = startY * smallWidth + startX;
      if (!sample(startY, startX) || visited[start]) continue;
      const queue = [start];
      const points = [];
      const xs = [];
      visited[start] = 1;
      let minX = startX;
      let maxX = startX;
      let minY = startY;
      let maxY = startY;

      for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const point = queue[cursor];
        const y = Math.floor(point / smallWidth);
        const x = point % smallWidth;
        points.push(point);
        xs.push(x * 2);
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        for (const [nextY, nextX] of [[y - 1, x], [y + 1, x], [y, x - 1], [y, x + 1]]) {
          if (nextY < 0 || nextY >= smallHeight || nextX < 0 || nextX >= smallWidth) continue;
          const next = nextY * smallWidth + nextX;
          if (sample(nextY, nextX) && !visited[next]) {
            visited[next] = 1;
            queue.push(next);
          }
        }
      }

      const area = points.length * 4;
      if (area < minArea) continue;
      xs.sort((a, b) => a - b);
      const percentile = (fraction) => xs[Math.min(xs.length - 1, Math.max(0, Math.floor((xs.length - 1) * fraction)))];
      const rawX0 = minX * 2;
      const rawY0 = minY * 2;
      const rawX1 = Math.min(width, (maxX + 1) * 2);
      const rawY1 = Math.min(height, (maxY + 1) * 2);
      const pX0 = percentile(0.01);
      const pX1 = percentile(0.99) + 2;
      const boxX0 = pX0 - rawX0 > 35 ? pX0 : rawX0;
      const boxX1 = rawX1 - pX1 > 35 ? pX1 : rawX1;
      components.push({
        area,
        bbox: [boxX0, rawY0, Math.min(width, boxX1), Math.min(height, rawY1)],
        seed: [Math.floor(points[Math.floor(points.length / 2)] / smallWidth) * 2, (points[Math.floor(points.length / 2)] % smallWidth) * 2],
      });
    }
  }
  return components;
}

function filterComponents(components, width, height) {
  return components.filter((component) => {
    const [x0, y0, x1, y1] = component.bbox;
    return x1 - x0 > width * 0.24 && y1 - y0 > height * 0.11 && !(x0 <= 2 && y0 <= 2 && x1 >= width - 2 && y1 >= height - 2);
  });
}

function floodFill(mask, width, height, seeds, bounds = [0, 0, width, height]) {
  const output = new Uint8Array(width * height);
  const [minX, minY, maxX, maxY] = bounds;
  for (const [seedY, seedX] of seeds) {
    if (seedX < minX || seedX >= maxX || seedY < minY || seedY >= maxY) continue;
    const seed = seedY * width + seedX;
    if (!mask[seed] || output[seed]) continue;
    const stack = [seed];
    for (let cursor = 0; cursor < stack.length; cursor += 1) {
      const point = stack[cursor];
      const y = Math.floor(point / width);
      const x = point % width;
      let left = x;
      while (left > minX && mask[y * width + left - 1] && !output[y * width + left - 1]) left -= 1;
      let right = x;
      while (right < maxX - 1 && mask[y * width + right + 1] && !output[y * width + right + 1]) right += 1;
      for (let fillX = left; fillX <= right; fillX += 1) output[y * width + fillX] = 1;
      for (const nextY of [y - 1, y + 1]) {
        if (nextY < minY || nextY >= maxY) continue;
        let inSpan = false;
        for (let nextX = left; nextX <= right; nextX += 1) {
          const next = nextY * width + nextX;
          if (mask[next] && !output[next]) {
            if (!inSpan) stack.push(next);
            inSpan = true;
          } else {
            inSpan = false;
          }
        }
      }
    }
  }
  return output;
}

function orMask(target, source) {
  for (let index = 0; index < target.length; index += 1) if (source[index]) target[index] = 1;
}

function applyPunchout(data, width, height, cutMask) {
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      const dataIndex = pixel * 4;
      if (cutMask[pixel]) {
        data[dataIndex + 3] = 0;
        continue;
      }
      let fringe = false;
      for (let nextY = Math.max(0, y - 1); nextY <= Math.min(height - 1, y + 1) && !fringe; nextY += 1) {
        for (let nextX = Math.max(0, x - 1); nextX <= Math.min(width - 1, x + 1); nextX += 1) {
          if (cutMask[nextY * width + nextX]) {
            fringe = true;
            break;
          }
        }
      }
      if (!fringe) continue;
      const lum = (data[dataIndex] + data[dataIndex + 1] + data[dataIndex + 2]) / 3;
      if (lum > 195) {
        const fringeAlpha = Math.max(0, Math.min(1, (250 - lum) / 55)) * 255;
        data[dataIndex + 3] = Math.min(data[dataIndex + 3], Math.floor(fringeAlpha));
      }
    }
  }
}

function slotsFromComponents(components, width, height) {
  const rowBand = Math.max(80, Math.floor(height / 15));
  return components
    .slice()
    .sort((left, right) => Math.floor(left.bbox[1] / rowBand) - Math.floor(right.bbox[1] / rowBand) || left.bbox[0] - right.bbox[0])
    .map((component) => ({
      x: Math.floor(component.bbox[0]),
      y: Math.floor(component.bbox[1]),
      w: Math.floor(component.bbox[2] - component.bbox[0]),
      h: Math.floor(component.bbox[3] - component.bbox[1]),
    }));
}

function fallbackSlots(width, height, layoutType) {
  if (layoutType === "4-grid" || (layoutType === "auto" && width / Math.max(height, 1) > 0.55)) {
    const padX = Math.floor(width * 0.065);
    const gapX = Math.floor(width * 0.035);
    const slotW = Math.floor((width - padX * 2 - gapX) / 2);
    const slotH = Math.floor(height * 0.34);
    const topY = Math.floor(height * 0.14);
    const gapY = Math.floor(height * 0.03);
    return [
      { x: padX, y: topY, w: slotW, h: slotH },
      { x: padX + slotW + gapX, y: topY, w: slotW, h: slotH },
      { x: padX, y: topY + slotH + gapY, w: slotW, h: slotH },
      { x: padX + slotW + gapX, y: topY + slotH + gapY, w: slotW, h: slotH },
    ];
  }
  const padX = Math.floor(width * 0.078);
  const slotW = width - padX * 2;
  const slotH = Math.floor(height * 0.24);
  const startY = Math.floor(height * 0.15);
  const gapY = Math.floor(height * 0.011);
  return Array.from({ length: 3 }, (_, index) => ({ x: padX, y: startY + index * (slotH + gapY), w: slotW, h: slotH }));
}

function inferLayout(slots, width, requested) {
  if (requested === "3-vertical" || requested === "4-grid") return requested;
  if (slots.length === 4) {
    const xs = slots.map((slot) => slot.x).sort((a, b) => a - b);
    return xs[xs.length - 1] - xs[0] > width * 0.2 ? "4-grid" : "4-vertical";
  }
  if (slots.length === 3) return "3-vertical";
  return `${slots.length}-slots`;
}

function byAreaDescending(left, right) {
  return right.area - left.area;
}

function canvasToPng(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG tidak dapat dibuat."))), "image/png");
  });
}
