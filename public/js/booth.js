import { buildPdfFromJpeg, buildMultiPagePdfFromJpegs } from "./pdf.js?v=20261228b";
import { getFilterPreset, applyVelviaGrade } from "./filters.js?v=20261228b";
import { POSTER_BACKGROUNDS, POSTER_COLORS, renderPosterCanvas } from "./poster.js?v=20261228b";

const TIMER_OPTIONS = [3, 5, 10, 0];
const MAX_STACK = 3;

const state = {
  categories: [],
  strips: [],
  selectedCategoryId: null,
  activeStrip: null,
  overlayImg: null,
  capturedPhotos: [], // Array of ImageBitmap | HTMLImageElement | HTMLCanvasElement | null
  activeSlotIndex: 0,
  filterKey: "bright",
  filterOpen: false,
  softFlash: false,
  gradeCache: new WeakMap(),
  timerIdx: 0,
  mirrored: true,
  facingMode: "user",
  videoDevices: [],
  activeDeviceId: null,
  stream: null,
  isCapturing: false,
  audioCtx: null,
  // Stack (up to 3 strips) & Poster / Background mode
  previewMode: "strip", // "strip" | "poster"
  stripStack: [], // Array<{ id, name, canvas, thumbUrl }>
  posterBgMode: "image", // "image" | "color"
  posterBgId: POSTER_BACKGROUNDS[0].id,
  posterColor: "#EDE3C8",
  posterShowLogo: true,
  posterBgCache: new Map(),
  logoImg: null,
};

const els = {
  video: document.getElementById("video"),
  liveVignette: document.getElementById("liveVignette"),
  viewfinderWrap: document.getElementById("viewfinderWrap"),
  cameraPlaceholder: document.getElementById("cameraPlaceholder"),
  cameraPlaceholderText: document.getElementById("cameraPlaceholderText"),
  cameraStatusText: document.getElementById("cameraStatusText"),
  recDot: document.getElementById("recDot"),
  countdownOverlay: document.getElementById("countdownOverlay"),
  countdownNum: document.getElementById("countdownNum"),
  countdownSub: document.getElementById("countdownSub"),
  flashOverlay: document.getElementById("flashOverlay"),
  softFlashOverlay: document.getElementById("softFlashOverlay"),
  btnStartCamera: document.getElementById("btnStartCamera"),
  btnUploadFallback: document.getElementById("btnUploadFallback"),
  btnUploadPhoto: document.getElementById("btnUploadPhoto"),
  btnTimer: document.getElementById("btnTimer"),
  timerLabel: document.getElementById("timerLabel"),
  btnMirror: document.getElementById("btnMirror"),
  btnFlash: document.getElementById("btnFlash"),
  btnSwitchCam: document.getElementById("btnSwitchCam"),
  btnFilterToggle: document.getElementById("btnFilterToggle"),
  filterPanel: document.getElementById("filterPanel"),
  btnShootAll: document.getElementById("btnShootAll"),
  btnShootOne: document.getElementById("btnShootOne"),
  btnReset: document.getElementById("btnReset"),
  filterRow: document.getElementById("filterRow"),
  photoFileInput: document.getElementById("photoFileInput"),
  categoryPills: document.getElementById("categoryPills"),
  stripGrid: document.getElementById("stripGrid"),
  stripCountBadge: document.getElementById("stripCountBadge"),
  activeStripTitle: document.getElementById("activeStripTitle"),
  activeStripLayout: document.getElementById("activeStripLayout"),
  tabStripMode: document.getElementById("tabStripMode"),
  tabPosterMode: document.getElementById("tabPosterMode"),
  stripCanvas: document.getElementById("stripCanvas"),
  posterCanvas: document.getElementById("posterCanvas"),
  slotControlsWrap: document.getElementById("slotControlsWrap"),
  slotControls: document.getElementById("slotControls"),
  posterControlsWrap: document.getElementById("posterControlsWrap"),
  posterBgList: document.getElementById("posterBgList"),
  posterColorList: document.getElementById("posterColorList"),
  posterShowLogo: document.getElementById("posterShowLogo"),
  stackCount: document.getElementById("stackCount"),
  btnAddToStack: document.getElementById("btnAddToStack"),
  stackList: document.getElementById("stackList"),
  stackExportActions: document.getElementById("stackExportActions"),
  btnDownloadStackJpeg: document.getElementById("btnDownloadStackJpeg"),
  btnDownloadStackPdf: document.getElementById("btnDownloadStackPdf"),
  btnDownloadJpeg: document.getElementById("btnDownloadJpeg"),
  btnDownloadPdf: document.getElementById("btnDownloadPdf"),
  exportHint: document.getElementById("exportHint"),
  toast: document.getElementById("toast"),
};

let toastTimer = null;
function showToast(msg, isError = false) {
  els.toast.textContent = msg;
  els.toast.classList.toggle("error", isError);
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2600);
}

function playTone(freq = 660, duration = 0.08, volume = 0.08) {
  try {
    if (!state.audioCtx) {
      state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    const ctx = state.audioCtx;
    if (ctx.state === "suspended") ctx.resume();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(volume, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  } catch {
    // Ignore audio errors if blocked
  }
}

function playShutterSound() {
  playTone(1040, 0.05, 0.12);
  setTimeout(() => playTone(520, 0.09, 0.1), 45);
}

function triggerFlash() {
  els.flashOverlay.classList.add("flash");
  requestAnimationFrame(() => {
    setTimeout(() => els.flashOverlay.classList.remove("flash"), 50);
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// --- Camera Control ---

const VIRTUAL_CAM_RE = /\b(obs|virtual|snap\s*camera|manycam|camtwist|epoccam|ndi|mmhmm)\b/i;

function isVirtualCamera(label = "") {
  return VIRTUAL_CAM_RE.test(label);
}

function isBackCamera(label = "") {
  return /\b(back|rear|environment|belakang)\b/i.test(label);
}

async function refreshCameraDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const all = await navigator.mediaDevices.enumerateDevices();
  state.videoDevices = all.filter((d) => d.kind === "videoinput");
  return state.videoDevices;
}

async function applyHardwareBrightBoost(track) {
  try {
    const caps = track?.getCapabilities?.();
    if (!caps || !caps.exposureCompensation) return;
    const { min, max } = caps.exposureCompensation;
    if (typeof min === "number" && typeof max === "number" && max > 0) {
      const target = Math.min(max, Math.max(min, 0.35));
      await track.applyConstraints({ advanced: [{ exposureCompensation: target }] });
    }
  } catch {
    // Hardware exposure tuning is optional and not supported on all browsers (e.g. Safari iOS)
  }
}

async function startCamera(preferredDeviceId = null, autoAvoidVirtual = false) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    els.cameraPlaceholder.classList.remove("hidden");
    els.cameraPlaceholderText.textContent =
      "Browser tidak mendukung akses kamera di halaman ini (pastikan HTTPS atau localhost). Kamu tetap bisa Upload Foto dari galeri.";
    return false;
  }

  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }

  const videoConstraints = {
    width: { ideal: 1280 },
    height: { ideal: 960 },
  };
  if (preferredDeviceId) {
    videoConstraints.deviceId = { exact: preferredDeviceId };
  } else {
    videoConstraints.facingMode = { ideal: state.facingMode };
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: videoConstraints,
      audio: false,
    });

    const track = stream.getVideoTracks()[0];
    const settings = track?.getSettings?.() || {};
    const currentDeviceId = settings.deviceId || preferredDeviceId || null;
    const currentLabel = track?.label || "";

    state.stream = stream;
    state.activeDeviceId = currentDeviceId;

    const devs = await refreshCameraDevices();

    // If first boot landed on OBS / virtual camera, auto-switch to a real camera if available
    if (autoAvoidVirtual && isVirtualCamera(currentLabel) && devs.length > 1) {
      const realCam = devs.find((d) => !isVirtualCamera(d.label));
      if (realCam && realCam.deviceId && realCam.deviceId !== currentDeviceId) {
        return startCamera(realCam.deviceId, false);
      }
    }

    // Auto-disable mirror if switching to rear camera on phone
    if (isBackCamera(currentLabel)) {
      state.mirrored = false;
    } else if (preferredDeviceId) {
      state.mirrored = true;
    }
    applyVideoStyle();
    applyHardwareBrightBoost(track);

    els.video.srcObject = stream;
    await els.video.play();
    els.cameraPlaceholder.classList.add("hidden");
    els.cameraStatusText.textContent = currentLabel
      ? `Kamera: ${currentLabel}`
      : "Kamera aktif — siap berpose!";
    return true;
  } catch (err) {
    // If exact deviceId failed, retry without exact constraint once
    if (preferredDeviceId) {
      return startCamera(null, false);
    }
    els.cameraPlaceholder.classList.remove("hidden");
    els.cameraPlaceholderText.textContent =
      "Kamera belum diizinkan atau tidak tersedia. Klik Mulai Foto untuk mencoba lagi atau pakai Upload Foto.";
    els.cameraStatusText.textContent = "Kamera belum aktif";
    return false;
  }
}

function applyVideoStyle() {
  const preset = getFilterPreset(state.filterKey);
  els.video.classList.toggle("mirrored", state.mirrored);
  els.video.style.filter = preset.css || "none";
  els.liveVignette?.classList.toggle("show", Boolean(preset.liveVignette));
  els.btnMirror.classList.toggle("active", state.mirrored);
  els.btnFlash.classList.toggle("active", state.softFlash);
  els.btnFilterToggle.classList.toggle("active", state.filterOpen || state.filterKey !== "none");
  els.btnFilterToggle.setAttribute("aria-expanded", String(state.filterOpen));
}

// --- API & Strip Loading ---

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function fetchData() {
  try {
    const [catsRes, stripsRes] = await Promise.all([
      fetch("/api/categories"),
      fetch("/api/strips"),
    ]);
    state.categories = await catsRes.json();
    state.strips = await stripsRes.json();
    renderCategories();
    renderStripGrid();

    if (state.strips.length > 0) {
      await selectStrip(state.strips[0]);
    } else {
      els.stripGrid.innerHTML =
        '<div class="empty-state">Belum ada strip tersedia. Tambahkan strip di halaman Admin.</div>';
    }
  } catch {
    showToast("Gagal memuat data strip dari server.", true);
  }
}

function renderCategories() {
  const total = state.strips.length;
  const pills = [
    `<button type="button" class="cat-pill ${state.selectedCategoryId === null ? "active" : ""}" data-cat="">Semua (${total})</button>`,
  ];
  for (const cat of state.categories) {
    if (cat.strip_count === 0) continue;
    const isActive = state.selectedCategoryId === cat.id;
    pills.push(
      `<button type="button" class="cat-pill ${isActive ? "active" : ""}" data-cat="${cat.id}">${escapeHtml(cat.name)} (${cat.strip_count})</button>`
    );
  }
  els.categoryPills.innerHTML = pills.join("");
}

function renderStripGrid() {
  const filtered =
    state.selectedCategoryId === null
      ? state.strips
      : state.strips.filter((s) => s.category_id === state.selectedCategoryId);

  els.stripCountBadge.textContent = `${filtered.length} desain`;

  if (filtered.length === 0) {
    els.stripGrid.innerHTML =
      '<div class="empty-state">Tidak ada strip di kategori ini.</div>';
    return;
  }

  els.stripGrid.innerHTML = filtered
    .map((strip) => {
      const active = state.activeStrip && state.activeStrip.id === strip.id;
      const slotCount = strip.slots.length;
      const layoutLabel = strip.layout_type === "4-grid" ? "2×2 Grid" : `${slotCount} Foto`;
      return `
        <button type="button" class="strip-item ${active ? "active" : ""}" data-strip-id="${strip.id}">
          <div class="strip-thumb-box">
            <img src="${strip.image_url}" alt="${escapeHtml(strip.name)}" loading="lazy" />
          </div>
          <div class="strip-meta-name" title="${escapeHtml(strip.name)}">${escapeHtml(strip.name)}</div>
          <div class="strip-meta-sub">
            <span>${escapeHtml(strip.category_name)}</span>
            <span>${layoutLabel}</span>
          </div>
        </button>
      `;
    })
    .join("");
}

async function selectStrip(strip) {
  state.activeStrip = strip;
  els.activeStripTitle.textContent = strip.name;
  const count = strip.slots.length;
  els.activeStripLayout.textContent =
    strip.layout_type === "4-grid" ? `4 Foto (2×2)` : `${count} Foto`;

  // Preserve already captured photos across strip changes, adjusting array size cleanly
  const prev = state.capturedPhotos;
  state.capturedPhotos = Array.from({ length: count }, (_, i) => prev[i] || null);
  if (state.activeSlotIndex >= count) state.activeSlotIndex = 0;

  // Adapt viewfinder aspect ratio to match the first slot of this strip
  if (strip.slots[0]) {
    const ratio = strip.slots[0].w / Math.max(strip.slots[0].h, 1);
    const clamped = Math.max(0.75, Math.min(1.6, ratio));
    els.viewfinderWrap.style.aspectRatio = clamped.toFixed(3);
  }

  renderStripGrid();
  updateButtonsAndSlots();

  try {
    state.overlayImg = await loadImage(strip.image_url);
    renderStripCanvas();
  } catch {
    showToast("Gagal memuat gambar strip.", true);
  }
}

// --- Canvas Compositing ---

function getGradedSlotCanvas(source, dw, dh, mirror, preset) {
  let cacheForSource = state.gradeCache.get(source);
  const cacheKey = `${preset.key}:${dw}x${dh}:${mirror ? 1 : 0}`;
  if (cacheForSource && cacheForSource.has(cacheKey)) {
    return cacheForSource.get(cacheKey);
  }

  const off = document.createElement("canvas");
  off.width = dw;
  off.height = dh;
  const offCtx = off.getContext("2d", { willReadFrequently: true });
  drawCoverRaw(offCtx, source, 0, 0, dw, dh, mirror, "none");

  if (preset.pixelGrade === "velvia") {
    applyVelviaGrade(offCtx, dw, dh);
  }

  if (!cacheForSource) {
    cacheForSource = new Map();
    state.gradeCache.set(source, cacheForSource);
  }
  cacheForSource.set(cacheKey, off);
  return off;
}

function drawCoverRaw(ctx, source, dx, dy, dw, dh, mirror = false, filterCss = "none") {
  const sw = source.videoWidth || source.naturalWidth || source.width;
  const sh = source.videoHeight || source.naturalHeight || source.height;
  if (!sw || !sh) return;

  const srcRatio = sw / sh;
  const dstRatio = dw / dh;
  let sx = 0,
    sy = 0,
    cropW = sw,
    cropH = sh;

  if (srcRatio > dstRatio) {
    cropW = sh * dstRatio;
    sx = (sw - cropW) / 2;
  } else {
    cropH = sw / dstRatio;
    sy = (sh - cropH) / 2;
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, dw, dh);
  ctx.clip();
  ctx.filter = filterCss;
  if (mirror) {
    ctx.translate(dx + dw, dy);
    ctx.scale(-1, 1);
    ctx.drawImage(source, sx, sy, cropW, cropH, 0, 0, dw, dh);
  } else {
    ctx.drawImage(source, sx, sy, cropW, cropH, dx, dy, dw, dh);
  }
  ctx.restore();
}

function drawCover(ctx, source, dx, dy, dw, dh, mirror = false, preset = null) {
  const activePreset = preset || getFilterPreset(state.filterKey);
  if (activePreset.pixelGrade) {
    const graded = getGradedSlotCanvas(source, dw, dh, mirror, activePreset);
    ctx.drawImage(graded, dx, dy, dw, dh);
    return;
  }
  drawCoverRaw(ctx, source, dx, dy, dw, dh, mirror, activePreset.css || "none");
}

function renderStripCanvas(forExport = false) {
  const strip = state.activeStrip;
  if (!strip) return null;

  const canvas = forExport ? document.createElement("canvas") : els.stripCanvas;
  canvas.width = strip.width;
  canvas.height = strip.height;
  const ctx = canvas.getContext("2d");

  // Solid white paper backing
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const preset = getFilterPreset(state.filterKey);

  strip.slots.forEach((slot, idx) => {
    const photo = state.capturedPhotos[idx];
    if (photo) {
      drawCover(ctx, photo, slot.x, slot.y, slot.w, slot.h, false, preset);
    } else if (!forExport) {
      ctx.save();
      ctx.fillStyle = idx === state.activeSlotIndex ? "#EBE1C8" : "#F3EFE4";
      ctx.fillRect(slot.x, slot.y, slot.w, slot.h);
      ctx.fillStyle = idx === state.activeSlotIndex ? "#5C1F2E" : "#8A94A3";
      ctx.font = `700 ${Math.round(slot.w * 0.11)}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`POSE 0${idx + 1}`, slot.x + slot.w / 2, slot.y + slot.h / 2);
      ctx.restore();
    }
  });

  // Draw transparent PNG strip overlay ON TOP so overlapping stickers float cleanly over photos
  if (state.overlayImg) {
    ctx.drawImage(state.overlayImg, 0, 0, canvas.width, canvas.height);
  }

  if (!forExport && state.previewMode === "poster") {
    renderPosterView();
  }

  return canvas;
}

// --- Stack & Poster / Background Studio ---

async function ensureLogoLoaded() {
  if (state.logoImg) return state.logoImg;
  try {
    state.logoImg = await loadImage("/logo/picute_panjang.png");
  } catch {
    state.logoImg = null;
  }
  return state.logoImg;
}

async function ensurePosterBgLoaded(bgId) {
  const bg = POSTER_BACKGROUNDS.find((b) => b.id === bgId);
  if (!bg) return null;
  if (state.posterBgCache.has(bg.id)) return state.posterBgCache.get(bg.id);
  try {
    const img = await loadImage(bg.url);
    state.posterBgCache.set(bg.id, img);
    return img;
  } catch {
    return null;
  }
}

function getStripsForPoster(forExport = false) {
  if (state.stripStack.length > 0) {
    return state.stripStack.map((item) => item.canvas);
  }
  const single = forExport ? renderStripCanvas(true) : els.stripCanvas;
  return single ? [single] : [];
}

async function renderPosterView(forExport = false) {
  const target = forExport ? document.createElement("canvas") : els.posterCanvas;
  const strips = getStripsForPoster(forExport);
  const [logoImg, bgImg] = await Promise.all([
    state.posterShowLogo ? ensureLogoLoaded() : Promise.resolve(null),
    state.posterBgMode === "image" ? ensurePosterBgLoaded(state.posterBgId) : Promise.resolve(null),
  ]);
  const activeBg = POSTER_BACKGROUNDS.find((b) => b.id === state.posterBgId);
  renderPosterCanvas(target, strips, {
    bgMode: state.posterBgMode,
    bgColor: state.posterColor,
    bgImage: bgImg,
    darkBg: Boolean(activeBg?.darkHeader),
    showLogo: state.posterShowLogo,
    logoImage: logoImg,
  });
  return target;
}

function renderPosterControls() {
  els.posterBgList.innerHTML = POSTER_BACKGROUNDS.map((bg) => {
    const active = state.posterBgMode === "image" && state.posterBgId === bg.id;
    return `
      <button type="button" class="poster-bg-btn ${active ? "active" : ""}" data-poster-bg="${bg.id}">
        <img src="${bg.url}" alt="${escapeHtml(bg.label)}" loading="lazy" />
        <span>${escapeHtml(bg.label)}</span>
      </button>
    `;
  }).join("");

  const swatches = POSTER_COLORS.map((c) => {
    const active =
      state.posterBgMode === "color" &&
      state.posterColor.toLowerCase() === c.hex.toLowerCase();
    return `<button type="button" class="color-swatch ${active ? "active" : ""}" data-poster-color="${c.hex}" style="background:${c.hex};" title="${escapeHtml(c.label)}" aria-label="${escapeHtml(c.label)}"></button>`;
  }).join("");

  const isCustomColor =
    state.posterBgMode === "color" &&
    !POSTER_COLORS.some((c) => c.hex.toLowerCase() === state.posterColor.toLowerCase());

  els.posterColorList.innerHTML = `
    ${swatches}
    <label class="color-picker-wrap ${isCustomColor ? "active" : ""}" title="Pilih warna bebas">
      <input type="color" id="posterColorInput" value="${escapeHtml(state.posterColor)}" aria-label="Pilih warna bebas" />
    </label>
  `;
}

function renderStackUI() {
  const count = state.stripStack.length;
  els.stackCount.textContent = String(count);

  const filledCount = state.capturedPhotos.filter(Boolean).length;
  els.btnAddToStack.disabled = filledCount === 0 || count >= MAX_STACK || state.isCapturing;
  els.btnAddToStack.textContent = count >= MAX_STACK ? "Stack Penuh (3/3)" : "+ Tambah ke Stack";

  if (count === 0) {
    els.stackList.innerHTML =
      '<p class="stack-empty">Simpan hingga 3 strip untuk diunduh sekaligus atau disusun miring di mode Background.</p>';
  } else {
    els.stackList.innerHTML = state.stripStack
      .map(
        (item, idx) => `
          <div class="stack-card">
            <button type="button" class="stack-remove" data-remove-stack="${item.id}" aria-label="Hapus strip ${idx + 1}">&times;</button>
            <img src="${item.thumbUrl}" alt="${escapeHtml(item.name)}" />
            <span class="stack-card-label">#${idx + 1} ${escapeHtml(item.name)}</span>
          </div>
        `
      )
      .join("");
  }

  const showBulkStack = state.previewMode === "strip" && count >= 2;
  els.stackExportActions.classList.toggle("hidden", !showBulkStack);
  if (showBulkStack) {
    els.btnDownloadStackJpeg.textContent = `Download ${count} Stack JPEG`;
    els.btnDownloadStackPdf.textContent = `Download ${count} Stack PDF`;
  }
}

function setPreviewMode(mode) {
  state.previewMode = mode;
  const isPoster = mode === "poster";

  els.tabStripMode.classList.toggle("active", !isPoster);
  els.tabStripMode.setAttribute("aria-selected", String(!isPoster));
  els.tabPosterMode.classList.toggle("active", isPoster);
  els.tabPosterMode.setAttribute("aria-selected", String(isPoster));

  els.stripCanvas.classList.toggle("hidden", isPoster);
  els.posterCanvas.classList.toggle("hidden", !isPoster);
  els.slotControlsWrap.classList.toggle("hidden", isPoster);
  els.posterControlsWrap.classList.toggle("hidden", !isPoster);

  if (isPoster) {
    renderPosterControls();
    renderPosterView();
  } else {
    renderStripCanvas();
  }
  updateButtonsAndSlots();
}

function handleAddToStack() {
  if (state.stripStack.length >= MAX_STACK) {
    showToast("Stack maksimal 3 strip.", true);
    return;
  }
  const filledCount = state.capturedPhotos.filter(Boolean).length;
  if (filledCount === 0) {
    showToast("Ambil foto dulu sebelum menambah ke stack.", true);
    return;
  }
  const frozen = renderStripCanvas(true);
  if (!frozen) return;
  const thumbUrl = frozen.toDataURL("image/jpeg", 0.7);
  state.stripStack.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: state.activeStrip?.name || "Strip",
    canvas: frozen,
    thumbUrl,
  });
  renderStackUI();
  updateButtonsAndSlots();
  if (state.previewMode === "poster") {
    renderPosterView();
  }
  showToast(`Strip disimpan ke Stack (${state.stripStack.length}/${MAX_STACK})`);
}

// --- Capture Flow ---

function captureFrameFromVideo() {
  const video = els.video;
  if (!video.videoWidth || !video.videoHeight) return null;
  const snap = document.createElement("canvas");
  snap.width = video.videoWidth;
  snap.height = video.videoHeight;
  const ctx = snap.getContext("2d");
  if (state.mirrored) {
    ctx.translate(snap.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, 0, 0, snap.width, snap.height);
  return snap;
}

async function runCountdown(seconds, label) {
  if (seconds <= 0) return;
  els.countdownSub.textContent = label;
  els.countdownOverlay.classList.add("show");
  for (let s = seconds; s >= 1; s--) {
    els.countdownNum.textContent = String(s);
    playTone(620, 0.08, 0.07);
    await sleep(1000);
  }
  els.countdownOverlay.classList.remove("show");
}

async function shootSlot(slotIdx, totalLabel) {
  const seconds = TIMER_OPTIONS[state.timerIdx];
  await runCountdown(seconds, totalLabel);

  if (state.softFlash && els.softFlashOverlay) {
    els.softFlashOverlay.classList.add("active");
    await sleep(320);
  }

  const frame = captureFrameFromVideo();

  if (state.softFlash && els.softFlashOverlay) {
    setTimeout(() => els.softFlashOverlay.classList.remove("active"), 120);
  }

  if (!frame) {
    showToast("Kamera belum siap. Aktifkan kamera atau upload foto.", true);
    return false;
  }
  if (!state.softFlash) triggerFlash();
  playShutterSound();
  state.capturedPhotos[slotIdx] = frame;
  renderStripCanvas();
  updateButtonsAndSlots();
  return true;
}

async function handleShootAll() {
  if (state.isCapturing || !state.activeStrip) return;
  if (!state.stream) {
    const ok = await startCamera(state.activeDeviceId, true);
    if (ok) {
      showToast("Kamera aktif! Atur pose lalu klik Mulai Foto lagi.");
    }
    return;
  }

  const total = state.activeStrip.slots.length;
  state.isCapturing = true;
  els.recDot.classList.add("capturing");
  updateButtonsAndSlots();

  try {
    for (let i = 0; i < total; i++) {
      state.activeSlotIndex = i;
      els.cameraStatusText.textContent = `Mengambil Pose ${i + 1} dari ${total}...`;
      updateButtonsAndSlots();
      const ok = await shootSlot(i, `Pose ${i + 1} dari ${total}`);
      if (!ok) break;
      if (i < total - 1) {
        els.cameraStatusText.textContent = `Bagus! Siap untuk Pose ${i + 2}...`;
        await sleep(800);
      }
    }
    els.cameraStatusText.textContent = "Selesai! Pilih filter atau langsung download JPEG / PDF.";
    showToast("Photostrip selesai! Siap di-download.");
  } finally {
    state.isCapturing = false;
    els.recDot.classList.remove("capturing");
    updateButtonsAndSlots();
  }
}

async function handleShootOne() {
  if (state.isCapturing || !state.activeStrip) return;
  if (!state.stream) {
    const ok = await startCamera(state.activeDeviceId, true);
    if (ok) {
      showToast("Kamera aktif! Atur pose lalu klik Jepret Slot lagi.");
    }
    return;
  }

  const idx = state.activeSlotIndex;
  const total = state.activeStrip.slots.length;
  state.isCapturing = true;
  els.recDot.classList.add("capturing");
  updateButtonsAndSlots();

  try {
    els.cameraStatusText.textContent = `Mengambil Slot ${idx + 1}...`;
    const ok = await shootSlot(idx, `Slot ${idx + 1} dari ${total}`);
    if (ok) {
      // Advance activeSlotIndex to next empty slot if any
      const nextEmpty = state.capturedPhotos.findIndex((p) => p === null);
      if (nextEmpty !== -1) state.activeSlotIndex = nextEmpty;
      els.cameraStatusText.textContent = `Slot ${idx + 1} tersimpan!`;
    }
  } finally {
    state.isCapturing = false;
    els.recDot.classList.remove("capturing");
    updateButtonsAndSlots();
  }
}

// --- Upload Photo into Active Slot ---

function handleUploadFile(file) {
  if (!file || !state.activeStrip) return;
  const url = URL.createObjectURL(file);
  loadImage(url)
    .then((img) => {
      const idx = state.activeSlotIndex;
      state.capturedPhotos[idx] = img;
      URL.revokeObjectURL(url);
      renderStripCanvas();
      const nextEmpty = state.capturedPhotos.findIndex((p) => p === null);
      if (nextEmpty !== -1) state.activeSlotIndex = nextEmpty;
      updateButtonsAndSlots();
      showToast(`Foto masuk ke Slot ${idx + 1}`);
    })
    .catch(() => {
      URL.revokeObjectURL(url);
      showToast("Gagal membaca file foto.", true);
    });
}

// --- UI State Updates ---

function updateButtonsAndSlots() {
  const strip = state.activeStrip;
  const total = strip ? strip.slots.length : 3;
  const filledCount = state.capturedPhotos.filter(Boolean).length;

  els.btnShootAll.disabled = state.isCapturing || !strip;
  els.btnShootOne.disabled = state.isCapturing || !strip;
  els.btnShootAll.textContent =
    filledCount === total ? `Foto Ulang (${total} Pose)` : `Mulai Foto (${total} Pose)`;
  els.btnShootOne.textContent = `Jepret Slot ${state.activeSlotIndex + 1}`;

  const hasReadyOutput = filledCount > 0 || state.stripStack.length > 0;
  els.btnDownloadJpeg.disabled = !hasReadyOutput || state.isCapturing;
  els.btnDownloadPdf.disabled = !hasReadyOutput || state.isCapturing;

  if (state.previewMode === "poster") {
    const stackN = state.stripStack.length || (filledCount > 0 ? 1 : 0);
    els.btnDownloadJpeg.textContent = "Download Poster JPEG";
    els.btnDownloadPdf.textContent = "Download Poster PDF";
    els.exportHint.textContent =
      stackN === 0
        ? "Ambil foto terlebih dahulu untuk membuat poster 1080×1920."
        : `Poster Story 1080×1920 siap diunduh (${stackN} strip disusun).`;
  } else {
    els.btnDownloadJpeg.textContent = "Download JPEG";
    els.btnDownloadPdf.textContent = "Download PDF";
    if (filledCount === 0) {
      els.exportHint.textContent = "Ambil foto terlebih dahulu untuk mengunduh hasil photostrip.";
    } else if (filledCount < total) {
      els.exportHint.textContent = `${filledCount}/${total} slot terisi — kamu bisa lengkapi atau langsung download.`;
    } else {
      els.exportHint.textContent = `Semua ${total} foto siap! Kualitas cetak 300 DPI (${strip.width}×${strip.height} px).`;
    }
  }

  renderStackUI();

  // Render slot picker buttons
  els.slotControls.innerHTML = Array.from({ length: total }, (_, i) => {
    const filled = Boolean(state.capturedPhotos[i]);
    const active = i === state.activeSlotIndex;
    return `
      <button type="button" class="slot-btn ${active ? "active" : ""} ${filled ? "filled" : ""}" data-slot="${i}">
        <span>Slot 0${i + 1}</span>
        <small>${filled ? "Terisi" : "Kosong"}</small>
      </button>
    `;
  }).join("");
}

// --- Export JPEG & PDF ---

function getExportFilename(ext) {
  const slug = (state.activeStrip?.name || "photostrip")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
  const stamp = new Date().toISOString().slice(0, 10);
  return `picute-${slug}-${stamp}.${ext}`;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function canvasToJpegBlob(canvas, quality = 0.94) {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

async function handleDownloadJpeg() {
  if (state.previewMode === "poster") {
    const canvas = await renderPosterView(true);
    const blob = await canvasToJpegBlob(canvas, 0.94);
    triggerDownload(blob, getExportFilename("poster-jpg").replace(".poster-jpg", "-story.jpg"));
    showToast("Poster Story JPEG (1080×1920) berhasil diunduh!");
    return;
  }
  const canvas = renderStripCanvas(true);
  if (!canvas) return;
  const blob = await canvasToJpegBlob(canvas, 0.94);
  triggerDownload(blob, getExportFilename("jpg"));
  showToast("Photostrip JPEG berhasil diunduh!");
}

async function handleDownloadPdf() {
  if (state.previewMode === "poster") {
    const canvas = await renderPosterView(true);
    const jpegBlob = await canvasToJpegBlob(canvas, 0.94);
    const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
    const pdfBlob = buildPdfFromJpeg(jpegBytes, canvas.width, canvas.height, 300);
    triggerDownload(pdfBlob, getExportFilename("poster-pdf").replace(".poster-pdf", "-story.pdf"));
    showToast("Poster Story PDF (300 DPI) berhasil diunduh!");
    return;
  }
  const canvas = renderStripCanvas(true);
  if (!canvas) return;
  const jpegBlob = await canvasToJpegBlob(canvas, 0.94);
  const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
  const pdfBlob = buildPdfFromJpeg(jpegBytes, canvas.width, canvas.height, 300);
  triggerDownload(pdfBlob, getExportFilename("pdf"));
  showToast("Photostrip PDF (300 DPI) berhasil diunduh!");
}

async function handleDownloadStackJpeg() {
  if (state.stripStack.length === 0) return;
  const stamp = new Date().toISOString().slice(0, 10);
  for (let i = 0; i < state.stripStack.length; i++) {
    const item = state.stripStack[i];
    const blob = await canvasToJpegBlob(item.canvas, 0.94);
    const slug = item.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    triggerDownload(blob, `picute-stack-${i + 1}-${slug}-${stamp}.jpg`);
    await sleep(220);
  }
  showToast(`${state.stripStack.length} strip JPEG dari Stack berhasil diunduh!`);
}

async function handleDownloadStackPdf() {
  if (state.stripStack.length === 0) return;
  const pages = [];
  for (const item of state.stripStack) {
    const jpegBlob = await canvasToJpegBlob(item.canvas, 0.94);
    const bytes = new Uint8Array(await jpegBlob.arrayBuffer());
    pages.push({ bytes, width: item.canvas.width, height: item.canvas.height });
  }
  const pdfBlob = buildMultiPagePdfFromJpegs(pages, 300);
  const stamp = new Date().toISOString().slice(0, 10);
  triggerDownload(pdfBlob, `picute-stack-${pages.length}strip-${stamp}.pdf`);
  showToast(`PDF Stack (${pages.length} halaman) berhasil diunduh!`);
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// --- Event Listeners ---

els.btnStartCamera.addEventListener("click", () => startCamera(state.activeDeviceId, true));
els.btnUploadPhoto.addEventListener("click", () => els.photoFileInput.click());
els.btnUploadFallback.addEventListener("click", () => els.photoFileInput.click());

els.photoFileInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (file) handleUploadFile(file);
  e.target.value = "";
});

els.btnTimer.addEventListener("click", () => {
  state.timerIdx = (state.timerIdx + 1) % TIMER_OPTIONS.length;
  const sec = TIMER_OPTIONS[state.timerIdx];
  els.timerLabel.textContent = sec === 0 ? "0s" : `${sec}s`;
  showToast(sec === 0 ? "Timer dimatikan (langsung jepret)" : `Timer diatur ke ${sec} detik`);
});

els.btnMirror.addEventListener("click", () => {
  state.mirrored = !state.mirrored;
  applyVideoStyle();
});

els.btnFlash.addEventListener("click", () => {
  state.softFlash = !state.softFlash;
  applyVideoStyle();
  showToast(state.softFlash ? "Soft flash layar aktif" : "Soft flash layar mati");
});

els.btnFilterToggle.addEventListener("click", () => {
  state.filterOpen = !state.filterOpen;
  els.filterPanel.classList.toggle("hidden", !state.filterOpen);
  applyVideoStyle();
});

els.btnSwitchCam.addEventListener("click", async () => {
  const devs = await refreshCameraDevices();
  if (devs.length > 1) {
    const curIdx = devs.findIndex((d) => d.deviceId === state.activeDeviceId);
    const nextDev = devs[(curIdx + 1) % devs.length];
    await startCamera(nextDev.deviceId, false);
    showToast(`Beralih ke ${nextDev.label || "kamera berikutnya"}`);
    return;
  }
  state.facingMode = state.facingMode === "user" ? "environment" : "user";
  state.mirrored = state.facingMode === "user";
  applyVideoStyle();
  await startCamera(null, false);
});

if (navigator.mediaDevices?.addEventListener) {
  navigator.mediaDevices.addEventListener("devicechange", refreshCameraDevices);
}

els.btnShootAll.addEventListener("click", handleShootAll);
els.btnShootOne.addEventListener("click", handleShootOne);

els.btnReset.addEventListener("click", () => {
  if (!state.activeStrip || state.isCapturing) return;
  state.capturedPhotos = state.capturedPhotos.map(() => null);
  state.activeSlotIndex = 0;
  renderStripCanvas();
  updateButtonsAndSlots();
  showToast("Semua foto di-reset.");
});

els.filterRow.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-filter]");
  if (!btn) return;
  state.filterKey = btn.dataset.filter;
  els.filterRow.querySelectorAll("[data-filter]").forEach((b) => {
    b.classList.toggle("active", b === btn);
  });
  const preset = getFilterPreset(state.filterKey);
  applyVideoStyle();
  renderStripCanvas();
  showToast(`Filter: ${preset.label}`);
});

els.categoryPills.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-cat]");
  if (!btn) return;
  state.selectedCategoryId = btn.dataset.cat ? Number(btn.dataset.cat) : null;
  renderCategories();
  renderStripGrid();
});

els.stripGrid.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-strip-id]");
  if (!btn) return;
  const id = Number(btn.dataset.stripId);
  const strip = state.strips.find((s) => s.id === id);
  if (strip) selectStrip(strip);
});

els.slotControls.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-slot]");
  if (!btn || state.isCapturing) return;
  state.activeSlotIndex = Number(btn.dataset.slot);
  renderStripCanvas();
  updateButtonsAndSlots();
  showToast(`Slot 0${state.activeSlotIndex + 1} dipilih — klik Jepret Slot atau Galeri`);
});

els.tabStripMode.addEventListener("click", () => setPreviewMode("strip"));
els.tabPosterMode.addEventListener("click", () => setPreviewMode("poster"));
els.btnAddToStack.addEventListener("click", handleAddToStack);

els.stackList.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-remove-stack]");
  if (!btn) return;
  const id = btn.dataset.removeStack;
  state.stripStack = state.stripStack.filter((item) => item.id !== id);
  renderStackUI();
  updateButtonsAndSlots();
  if (state.previewMode === "poster") {
    renderPosterView();
  }
  showToast("Strip dihapus dari Stack.");
});

els.posterBgList.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-poster-bg]");
  if (!btn) return;
  state.posterBgMode = "image";
  state.posterBgId = btn.dataset.posterBg;
  renderPosterControls();
  renderPosterView();
});

els.posterColorList.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-poster-color]");
  if (!btn) return;
  state.posterBgMode = "color";
  state.posterColor = btn.dataset.posterColor;
  renderPosterControls();
  renderPosterView();
});

els.posterColorList.addEventListener("input", (e) => {
  if (e.target?.id !== "posterColorInput") return;
  state.posterBgMode = "color";
  state.posterColor = e.target.value;
  els.posterBgList.querySelectorAll(".poster-bg-btn").forEach((b) => b.classList.remove("active"));
  els.posterColorList.querySelectorAll(".color-swatch").forEach((b) => b.classList.remove("active"));
  renderPosterView();
});

els.posterShowLogo.addEventListener("change", () => {
  state.posterShowLogo = els.posterShowLogo.checked;
  renderPosterView();
});

els.btnDownloadJpeg.addEventListener("click", handleDownloadJpeg);
els.btnDownloadPdf.addEventListener("click", handleDownloadPdf);
els.btnDownloadStackJpeg.addEventListener("click", handleDownloadStackJpeg);
els.btnDownloadStackPdf.addEventListener("click", handleDownloadStackPdf);

// --- Intro Splash Gimmick ---
function dismissIntroSplash() {
  const splash = document.getElementById("introSplash");
  if (!splash) return;
  splash.classList.add("fade-out");
  setTimeout(() => splash.classList.add("hidden"), 320);
}

// --- Boot ---
applyVideoStyle();
renderPosterControls();
fetchData();
sleep(1600).then(dismissIntroSplash);
