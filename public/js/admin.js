import { processStripFile } from "./strip-processor.js";

const state = {
  categories: [],
  strips: [],
  filterCategoryId: "",
  selectedFile: null,
};

const els = {
  loginView: document.getElementById("loginView"),
  dashboardView: document.getElementById("dashboardView"),
  loginForm: document.getElementById("loginForm"),
  adminPassword: document.getElementById("adminPassword"),
  btnLoginSubmit: document.getElementById("btnLoginSubmit"),
  btnLogout: document.getElementById("btnLogout"),
  statStrips: document.getElementById("statStrips"),
  statCategories: document.getElementById("statCategories"),
  uploadForm: document.getElementById("uploadForm"),
  dropzone: document.getElementById("dropzone"),
  dropzonePrompt: document.getElementById("dropzonePrompt"),
  uploadPreview: document.getElementById("uploadPreview"),
  stripFile: document.getElementById("stripFile"),
  stripName: document.getElementById("stripName"),
  stripCategory: document.getElementById("stripCategory"),
  stripLayout: document.getElementById("stripLayout"),
  punchWhite: document.getElementById("punchWhite"),
  btnUploadSubmit: document.getElementById("btnUploadSubmit"),
  catForm: document.getElementById("catForm"),
  newCatName: document.getElementById("newCatName"),
  catList: document.getElementById("catList"),
  filterCategory: document.getElementById("filterCategory"),
  adminStripGrid: document.getElementById("adminStripGrid"),
  toast: document.getElementById("toast"),
};

let toastTimer = null;
function showToast(msg, isError = false) {
  els.toast.textContent = msg;
  els.toast.classList.toggle("error", isError);
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2800);
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function setLoggedIn(isAuth) {
  els.loginView.classList.toggle("hidden", isAuth);
  els.dashboardView.classList.toggle("hidden", !isAuth);
  els.btnLogout.classList.toggle("hidden", !isAuth);
  if (isAuth) loadDashboardData();
}

async function checkAuth() {
  const res = await fetch("/api/admin/me");
  const data = await res.json();
  setLoggedIn(Boolean(data.authenticated));
}

async function loadDashboardData() {
  const [catsRes, stripsRes] = await Promise.all([
    fetch("/api/categories"),
    fetch("/api/strips"),
  ]);
  state.categories = await catsRes.json();
  state.strips = await stripsRes.json();

  els.statStrips.textContent = String(state.strips.length);
  els.statCategories.textContent = String(state.categories.length);

  renderCategorySelects();
  renderCategoryList();
  renderStripList();
}

function renderCategorySelects() {
  const options = state.categories
    .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
    .join("");
  els.stripCategory.innerHTML = options;

  const prevFilter = state.filterCategoryId;
  els.filterCategory.innerHTML = `<option value="">Semua Kategori (${state.strips.length})</option>${state.categories
    .map((c) => `<option value="${c.id}">${escapeHtml(c.name)} (${c.strip_count})</option>`)
    .join("")}`;
  els.filterCategory.value = prevFilter;
}

function renderCategoryList() {
  if (state.categories.length === 0) {
    els.catList.innerHTML = '<span style="font-size:13px; color:var(--text-muted);">Belum ada kategori.</span>';
    return;
  }
  els.catList.innerHTML = state.categories
    .map((c) => {
      const canDelete = c.slug !== "umum";
      return `
        <span class="cat-chip">
          <span>${escapeHtml(c.name)}</span>
          <span class="count">${c.strip_count}</span>
          ${canDelete ? `<button type="button" data-del-cat="${c.id}" data-cat-name="${escapeHtml(c.name)}" title="Hapus kategori">&times;</button>` : ""}
        </span>
      `;
    })
    .join("");
}

function renderStripList() {
  const filtered = state.filterCategoryId
    ? state.strips.filter((s) => String(s.category_id) === String(state.filterCategoryId))
    : state.strips;

  if (filtered.length === 0) {
    els.adminStripGrid.innerHTML =
      '<div class="empty-state" style="grid-column:1/-1;">Belum ada strip di kategori ini. Tambahkan strip baru di panel kiri.</div>';
    return;
  }

  els.adminStripGrid.innerHTML = filtered
    .map((s) => {
      const layoutText = s.layout_type === "4-grid" ? "4 Grid 2×2" : `${s.slots.length} Foto`;
      const catOpts = state.categories
        .map(
          (c) =>
            `<option value="${c.id}" ${c.id === s.category_id ? "selected" : ""}>${escapeHtml(c.name)}</option>`
        )
        .join("");

      return `
        <article class="admin-strip-card" data-strip-id="${s.id}">
          <div class="admin-strip-preview">
            <img src="${s.image_url}" alt="${escapeHtml(s.name)}" loading="lazy" />
            <span class="badge-layout">${layoutText}</span>
          </div>
          <div class="admin-strip-info">
            <strong title="${escapeHtml(s.name)}">${escapeHtml(s.name)}</strong>
            <span>${s.width}×${s.height} px &bull; ${s.slots.length} lubang</span>
          </div>
          <div class="admin-strip-actions">
            <select data-move-strip="${s.id}" title="Pindah kategori">${catOpts}</select>
            <button type="button" class="btn btn-danger btn-sm" data-del-strip="${s.id}" data-strip-name="${escapeHtml(s.name)}">Hapus</button>
          </div>
        </article>
      `;
    })
    .join("");
}

function setSelectedFile(file) {
  if (!file) return;
  state.selectedFile = file;
  const reader = new FileReader();
  reader.onload = () => {
    els.uploadPreview.src = reader.result;
    els.uploadPreview.classList.remove("hidden");
    els.dropzonePrompt.innerHTML = `<strong style="color:var(--burgundy);">${escapeHtml(file.name)}</strong> <span style="font-size:12px; color:var(--text-muted);">(${(file.size / 1024).toFixed(0)} KB) — klik untuk ganti</span>`;
  };
  reader.readAsDataURL(file);

  // Auto-fill name from filename if input is empty
  if (!els.stripName.value.trim()) {
    const base = file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
    els.stripName.value = base.replace(/\b\w/g, (ch) => ch.toUpperCase());
  }
}

// --- Auth Events ---

els.loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  els.btnLoginSubmit.disabled = true;
  try {
    const res = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: els.adminPassword.value }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || "Password salah.", true);
      return;
    }
    els.adminPassword.value = "";
    setLoggedIn(true);
    showToast("Berhasil masuk Admin Panel.");
  } finally {
    els.btnLoginSubmit.disabled = false;
  }
});

els.btnLogout.addEventListener("click", async () => {
  await fetch("/api/admin/logout", { method: "POST" });
  setLoggedIn(false);
  showToast("Berhasil keluar.");
});

// --- Dropzone & Upload Events ---

els.dropzone.addEventListener("click", () => els.stripFile.click());
els.stripFile.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (file) setSelectedFile(file);
});

els.dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  els.dropzone.classList.add("dragover");
});
els.dropzone.addEventListener("dragleave", () => {
  els.dropzone.classList.remove("dragover");
});
els.dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  els.dropzone.classList.remove("dragover");
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    setSelectedFile(file);
    // Sync file input so native required check passes
    const dt = new DataTransfer();
    dt.items.add(file);
    els.stripFile.files = dt.files;
  }
});

els.uploadForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedFile) {
    showToast("Pilih file PNG strip terlebih dahulu.", true);
    return;
  }

  els.btnUploadSubmit.disabled = true;
  els.btnUploadSubmit.textContent = "Memproses & mendeteksi lubang foto...";

  try {
    const processed = await processStripFile(
      state.selectedFile,
      els.stripLayout.value,
      els.punchWhite.checked
    );
    const fd = new FormData();
    fd.append("name", els.stripName.value.trim());
    fd.append("category_id", els.stripCategory.value);
    fd.append("layout_type", els.stripLayout.value);
    fd.append("punch_white", els.punchWhite.checked ? "true" : "false");
    fd.append("width", String(processed.width));
    fd.append("height", String(processed.height));
    fd.append("slots_json", JSON.stringify(processed.slots));
    fd.append("resolved_layout", processed.resolvedLayout);
    fd.append("was_punched", processed.wasPunched ? "true" : "false");
    fd.append("file", processed.blob, `${state.selectedFile.name.replace(/\.[^.]+$/, "") || "strip"}.png`);

    els.btnUploadSubmit.textContent = "Menyimpan strip...";
    const res = await fetch("/api/admin/strips", { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.detail || "Gagal menambahkan strip.", true);
      return;
    }

    // Reset form
    els.uploadForm.reset();
    els.punchWhite.checked = true;
    state.selectedFile = null;
    els.uploadPreview.classList.add("hidden");
    els.dropzonePrompt.innerHTML =
      '<strong style="display:block; color:var(--navy); margin-bottom:4px;">Klik atau tarik file PNG strip ke sini</strong><span style="font-size:12px; color:var(--text-muted);">Mendukung PNG transparan atau export Photoshop (lubang putih)</span>';

    await loadDashboardData();
    showToast(`Strip "${data.name}" ditambahkan (${data.slots.length} lubang terdeteksi)!`);
  } catch {
    showToast("Terjadi kesalahan saat upload.", true);
  } finally {
    els.btnUploadSubmit.disabled = false;
    els.btnUploadSubmit.textContent = "+ Simpan & Tambahkan Strip";
  }
});

// --- Category CRUD Events ---

els.catForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = els.newCatName.value.trim();
  if (!name) return;
  const res = await fetch("/api/admin/categories", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const data = await res.json();
  if (!res.ok) {
    showToast(data.detail || "Gagal menambah kategori.", true);
    return;
  }
  els.newCatName.value = "";
  await loadDashboardData();
  showToast(`Kategori "${data.name}" ditambahkan!`);
});

els.catList.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-del-cat]");
  if (!btn) return;
  const id = btn.dataset.delCat;
  const name = btn.dataset.catName;
  if (!confirm(`Hapus kategori "${name}"? Strip di dalamnya akan dipindah ke kategori Umum.`)) return;

  const res = await fetch(`/api/admin/categories/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    showToast(err.detail || "Gagal menghapus kategori.", true);
    return;
  }
  if (String(state.filterCategoryId) === String(id)) state.filterCategoryId = "";
  await loadDashboardData();
  showToast(`Kategori "${name}" dihapus.`);
});

// --- Strip Filter, Move Category & Delete Events ---

els.filterCategory.addEventListener("change", () => {
  state.filterCategoryId = els.filterCategory.value;
  renderStripList();
});

els.adminStripGrid.addEventListener("change", async (e) => {
  const sel = e.target.closest("[data-move-strip]");
  if (!sel) return;
  const id = sel.dataset.moveStrip;
  const categoryId = Number(sel.value);
  const res = await fetch(`/api/admin/strips/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ category_id: categoryId }),
  });
  if (res.ok) {
    await loadDashboardData();
    showToast("Kategori strip diperbarui.");
  } else {
    showToast("Gagal memindahkan kategori.", true);
  }
});

els.adminStripGrid.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-del-strip]");
  if (!btn) return;
  const id = btn.dataset.delStrip;
  const name = btn.dataset.stripName;
  if (!confirm(`Hapus strip "${name}" secara permanen?`)) return;

  const res = await fetch(`/api/admin/strips/${id}`, { method: "DELETE" });
  if (res.ok) {
    await loadDashboardData();
    showToast(`Strip "${name}" berhasil dihapus.`);
  } else {
    showToast("Gagal menghapus strip.", true);
  }
});

// --- Boot ---
checkAuth();
