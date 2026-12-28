/*
 * Cloudflare Pages adapter for Picute Studio.
 *
 * Pages Functions do not provide Pillow/NumPy or a native image encoder. The
 * admin page therefore processes an uploaded image in the browser and sends
 * the resulting PNG plus its detected slots here. D1 owns metadata; KV owns
 * the PNG bytes.
 */

const COOKIE_NAME = "picute_admin_session";
const SESSION_TTL = 60 * 60 * 8;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  if (url.pathname.startsWith("/api/")) {
    try {
      return await handleApi(request, env, url);
    } catch (error) {
      if (error instanceof HttpError) return json({ detail: error.message }, error.status);
      console.error("Picute Pages Function error", error);
      return json({ detail: "Kesalahan server." }, 500);
    }
  }

  if (url.pathname.startsWith("/uploads/strips/")) {
    return serveStrip(request, env, url);
  }

  return serveStatic(request, env, url);
}

async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const origin = request.headers.get("Origin");
  if (method !== "GET" && method !== "HEAD" && origin && origin !== url.origin) {
    return json({ detail: "Origin tidak diizinkan." }, 403);
  }

  if (path === "/api/categories" && method === "GET") {
    return listCategories(env);
  }
  if (path === "/api/strips" && method === "GET") {
    return listStrips(env, url.searchParams.get("category_id"));
  }
  if (path === "/api/admin/me" && method === "GET") {
    return json({ authenticated: await verifySession(request, env) });
  }
  if (path === "/api/admin/login" && method === "POST") {
    return login(request, env);
  }
  if (path === "/api/admin/logout" && method === "POST") {
    return logout(request, env);
  }

  if (path === "/api/admin/categories" && method === "POST") {
    await requireAdmin(request, env);
    return createCategory(request, env);
  }

  const categoryMatch = path.match(/^\/api\/admin\/categories\/(\d+)$/);
  if (categoryMatch && method === "DELETE") {
    await requireAdmin(request, env);
    return deleteCategory(env, Number(categoryMatch[1]));
  }

  if (path === "/api/admin/strips" && method === "POST") {
    await requireAdmin(request, env);
    return createStrip(request, env);
  }

  const stripMatch = path.match(/^\/api\/admin\/strips\/(\d+)$/);
  if (stripMatch && method === "PATCH") {
    await requireAdmin(request, env);
    return updateStrip(request, env, Number(stripMatch[1]));
  }
  if (stripMatch && method === "DELETE") {
    await requireAdmin(request, env);
    return deleteStrip(env, Number(stripMatch[1]));
  }

  return json({ detail: "Not found" }, 404);
}

async function listCategories(env) {
  const result = await db(env).prepare(
    `SELECT c.id, c.name, c.slug, COUNT(s.id) AS strip_count
     FROM categories c
     LEFT JOIN strips s ON s.category_id = c.id
     GROUP BY c.id
     ORDER BY c.sort_order ASC, c.name ASC`
  ).all();
  return json(result.results || []);
}

async function listStrips(env, categoryParam) {
  let result;
  if (categoryParam !== null && categoryParam !== "") {
    const categoryId = integerParam(categoryParam);
    if (categoryId === null) return json({ detail: "category_id tidak valid." }, 400);
    result = await db(env).prepare(
      `SELECT s.*, c.name AS category_name
       FROM strips s
       LEFT JOIN categories c ON c.id = s.category_id
       WHERE s.category_id = ?
       ORDER BY s.id DESC`
    ).bind(categoryId).all();
  } else {
    result = await db(env).prepare(
      `SELECT s.*, c.name AS category_name
       FROM strips s
       LEFT JOIN categories c ON c.id = s.category_id
       ORDER BY s.id DESC`
    ).all();
  }
  return json((result.results || []).map(serializeStrip));
}

function serializeStrip(row) {
  let slots = [];
  try {
    slots = JSON.parse(row.slots_json);
  } catch {
    slots = [];
  }
  return {
    id: row.id,
    name: row.name,
    category_id: row.category_id,
    category_name: row.category_name || "Umum",
    layout_type: row.layout_type,
    image_url: `/uploads/strips/${row.storage_key}`,
    width: row.width,
    height: row.height,
    slots,
    created_at: row.created_at,
  };
}

async function login(request, env) {
  if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET || !env.DB) {
    return json({ detail: "Admin belum dikonfigurasi." }, 503);
  }
  const now = Math.floor(Date.now() / 1000);
  const windowId = Math.floor(now / 900);
  const counter = await env.DB.prepare("INSERT INTO admin_login_windows (window_id, attempts) VALUES (?, 1) ON CONFLICT(window_id) DO UPDATE SET attempts = attempts + 1 RETURNING attempts").bind(windowId).first();
  await env.DB.prepare("DELETE FROM admin_login_windows WHERE window_id < ?").bind(windowId - 1).run();
  if (!counter || counter.attempts > 20) {
    return json({ detail: "Terlalu banyak percobaan. Coba lagi nanti." }, 429, { "Retry-After": String(900 - now % 900) });
  }
  const body = await readJson(request);
  if (!body || typeof body.password !== "string") return json({ detail: "Password wajib diisi." }, 400);
  if (!safeEqual(body.password, env.ADMIN_PASSWORD)) return json({ detail: "Password admin salah." }, 401);
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
  const tokenHash = await hmacHex(env.SESSION_SECRET, token);
  await env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at <= ?").bind(now).run();
  await env.DB.prepare("INSERT INTO admin_sessions (token_hash, expires_at) VALUES (?, ?)").bind(tokenHash, now + SESSION_TTL).run();
  return json({ ok: true }, 200, cookieHeader(`${COOKIE_NAME}=${token}; Max-Age=${SESSION_TTL}; Path=/; HttpOnly; SameSite=Strict; Secure`));
}

async function logout(request, env) {
  const token = parseCookies(request.headers.get("Cookie") || "")[COOKIE_NAME];
  if (token && /^[0-9a-f]{64}$/.test(token)) {
    if (!env.DB || !env.SESSION_SECRET) throw new HttpError(503, "Admin belum dikonfigurasi.");
    const tokenHash = await hmacHex(env.SESSION_SECRET, token);
    await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").bind(tokenHash).run();
  }
  return json({ ok: true }, 200, cookieHeader(`${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict; Secure`));
}

async function requireAdmin(request, env) {
  if (!env.DB || !env.STRIP_IMAGES) throw new HttpError(503, "D1 atau KV belum terhubung.");
  if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) throw new HttpError(503, "Admin belum dikonfigurasi.");
  if (!(await verifySession(request, env))) throw new HttpError(401, "Unauthorized. Silakan login admin terlebih dahulu.");
}

async function verifySession(request, env) {
  if (!env.DB || !env.ADMIN_PASSWORD || !env.SESSION_SECRET) return false;
  const token = parseCookies(request.headers.get("Cookie") || "")[COOKIE_NAME];
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return false;
  const tokenHash = await hmacHex(env.SESSION_SECRET, token);
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare("SELECT token_hash FROM admin_sessions WHERE token_hash = ? AND expires_at > ?").bind(tokenHash, now).first();
  return !!row;
}


async function createCategory(request, env) {
  const body = await readJson(request);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) return json({ detail: "Nama kategori tidak boleh kosong." }, 400);
  const slug = slugify(name);
  try {
    const result = await db(env).prepare(
      "INSERT INTO categories (name, slug, sort_order) VALUES (?, ?, 10)"
    ).bind(name, slug).run();
    const row = await db(env).prepare(
      "SELECT id, name, slug, 0 AS strip_count FROM categories WHERE id = ?"
    ).bind(result.meta.last_row_id).first();
    return json(row);
  } catch {
    return json({ detail: "Kategori dengan nama tersebut sudah ada." }, 409);
  }
}

async function deleteCategory(env, categoryId) {
  const category = await db(env).prepare(
    "SELECT id, slug FROM categories WHERE id = ?"
  ).bind(categoryId).first();
  if (!category) return json({ detail: "Kategori tidak ditemukan." }, 404);
  if (category.slug === "umum") {
    return json({ detail: "Kategori default 'Umum' tidak bisa dihapus." }, 400);
  }
  const fallback = await db(env).prepare(
    "SELECT id FROM categories WHERE slug = 'umum'"
  ).first();
  await db(env).prepare(
    "UPDATE strips SET category_id = ? WHERE category_id = ?"
  ).bind(fallback?.id ?? null, categoryId).run();
  await db(env).prepare("DELETE FROM categories WHERE id = ?").bind(categoryId).run();
  return json({ ok: true });
}

async function createStrip(request, env) {
  const form = await request.formData();
  const name = String(form.get("name") || "").trim();
  const layoutType = String(form.get("layout_type") || "auto");
  const file = form.get("file");
  if (!name) return json({ detail: "Nama strip tidak boleh kosong." }, 400);
  if (!["auto", "3-vertical", "4-grid"].includes(layoutType)) {
    return json({ detail: "Tipe layout tidak valid." }, 400);
  }
  if (!file || typeof file.arrayBuffer !== "function") {
    return json({ detail: "File gambar wajib diisi." }, 400);
  }

  const raw = await file.arrayBuffer();
  if (raw.byteLength > MAX_UPLOAD_BYTES) {
    return json({ detail: "Ukuran file maksimal 15 MB." }, 413);
  }
  if (!isPng(raw)) {
    return json({ detail: "Pages membutuhkan PNG hasil pemrosesan browser." }, 400);
  }

  const width = integerParam(form.get("width"));
  const height = integerParam(form.get("height"));
  const slots = parseSlots(form.get("slots_json"), width, height);
  if (!width || !height || !slots) {
    return json({ detail: "Metadata slot tidak valid. Muat ulang halaman Admin lalu coba lagi." }, 400);
  }
  const resolvedLayout = String(form.get("resolved_layout") || layoutType);
  if (!["3-vertical", "4-grid", "4-vertical"].includes(resolvedLayout) && !/^\d+-slots$/.test(resolvedLayout)) {
    return json({ detail: "Tipe layout hasil deteksi tidak valid." }, 400);
  }

  let categoryId = integerParam(form.get("category_id"));
  if (categoryId === null) {
    const umum = await db(env).prepare("SELECT id FROM categories WHERE slug = 'umum'").first();
    categoryId = umum?.id ?? null;
  } else {
    const category = await db(env).prepare("SELECT id FROM categories WHERE id = ?").bind(categoryId).first();
    if (!category) return json({ detail: "Kategori tidak ditemukan." }, 400);
  }

  const storageKey = `strip-${Date.now()}-${crypto.randomUUID()}.png`;
  await env.STRIP_IMAGES.put(storageKey, raw, {
    metadata: { contentType: "image/png", width, height },
  });
  try {
    const result = await db(env).prepare(
      `INSERT INTO strips
       (name, category_id, layout_type, storage_key, width, height, slots_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      name,
      categoryId,
      resolvedLayout,
      storageKey,
      width,
      height,
      JSON.stringify(slots)
    ).run();
    const row = await db(env).prepare(
      `SELECT s.*, c.name AS category_name
       FROM strips s LEFT JOIN categories c ON c.id = s.category_id
       WHERE s.id = ?`
    ).bind(result.meta.last_row_id).first();
    const output = serializeStrip(row);
    output.was_punched = String(form.get("was_punched") || "false") === "true";
    return json(output);
  } catch (error) {
    await env.STRIP_IMAGES.delete(storageKey);
    throw error;
  }
}

async function updateStrip(request, env, stripId) {
  const existing = await db(env).prepare("SELECT * FROM strips WHERE id = ?").bind(stripId).first();
  if (!existing) return json({ detail: "Strip tidak ditemukan." }, 404);
  const body = await readJson(request);
  const name = typeof body?.name === "string" && body.name.trim() ? body.name.trim() : existing.name;
  let categoryId = existing.category_id;
  if (body && body.category_id !== undefined && body.category_id !== null) {
    categoryId = integerParam(body.category_id);
    if (categoryId === null) return json({ detail: "Kategori tidak valid." }, 400);
    const category = await db(env).prepare("SELECT id FROM categories WHERE id = ?").bind(categoryId).first();
    if (!category) return json({ detail: "Kategori tidak ditemukan." }, 400);
  }
  await db(env).prepare(
    "UPDATE strips SET name = ?, category_id = ? WHERE id = ?"
  ).bind(name, categoryId, stripId).run();
  const row = await db(env).prepare(
    `SELECT s.*, c.name AS category_name
     FROM strips s LEFT JOIN categories c ON c.id = s.category_id
     WHERE s.id = ?`
  ).bind(stripId).first();
  return json(serializeStrip(row));
}

async function deleteStrip(env, stripId) {
  const existing = await db(env).prepare("SELECT storage_key FROM strips WHERE id = ?").bind(stripId).first();
  if (!existing) return json({ detail: "Strip tidak ditemukan." }, 404);
  await db(env).prepare("DELETE FROM strips WHERE id = ?").bind(stripId).run();
  await env.STRIP_IMAGES.delete(existing.storage_key);
  return json({ ok: true });
}

async function serveStrip(request, env, url) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ detail: "Method not allowed" }, 405);
  }
  const key = decodeURIComponent(url.pathname.slice("/uploads/strips/".length));
  if (!key || key.includes("..") || key.startsWith("/")) return json({ detail: "Strip tidak ditemukan." }, 404);
  const seeds = {
    "seed-seasonal-1.png": "/seed-strips/1.png",
    "seed-cute-love-2.png": "/seed-strips/2.png",
    "seed-playful-3.png": "/seed-strips/3.png",
    "seed-aesthetic-4.png": "/seed-strips/4.png",
  };
  if (Object.prototype.hasOwnProperty.call(seeds, key)) {
    if (!env.DB || !env.ASSETS) return json({ detail: "Setup belum lengkap." }, 503);
    const row = await env.DB.prepare("SELECT id FROM strips WHERE storage_key = ?").bind(key).first();
    if (!row) return json({ detail: "Strip tidak ditemukan." }, 404);
    return env.ASSETS.fetch(new Request(new URL(seeds[key], url.origin), request));
  }
  if (!env.STRIP_IMAGES) return json({ detail: "KV belum terhubung." }, 503);
  const record = await env.STRIP_IMAGES.getWithMetadata(key, "arrayBuffer");
  if (!record?.value) return json({ detail: "Strip image not found" }, 404);
  const contentType = record.metadata?.contentType || "image/png";
  return new Response(request.method === "HEAD" ? null : record.value, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}

async function serveStatic(request, env, url) {
  if (!env.ASSETS) return new Response("Pages Assets binding is missing.", { status: 503 });
  let pathname = url.pathname;
  if (pathname === "/admin" || pathname === "/admin/") pathname = "/admin";
  if (pathname === "/cetak" || pathname === "/cetak/") pathname = "/cetak";
  if (pathname.startsWith("/static/")) pathname = pathname.slice("/static".length);
  const assetUrl = new URL(pathname + url.search, url.origin);
  return env.ASSETS.fetch(new Request(assetUrl, request));
}

function db(env) {
  if (!env.DB) throw new HttpError(503, "D1 belum terhubung.");
  return env.DB;
}

function parseSlots(raw, width, height) {
  if (!raw || !width || !height) return null;
  let slots;
  try {
    slots = JSON.parse(String(raw));
  } catch {
    return null;
  }
  if (!Array.isArray(slots) || slots.length < 1 || slots.length > 8) return null;
  for (const slot of slots) {
    if (!slot || !["x", "y", "w", "h"].every((key) => Number.isInteger(slot[key]))) return null;
    if (slot.x < 0 || slot.y < 0 || slot.w <= 0 || slot.h <= 0 || slot.x + slot.w > width || slot.y + slot.h > height) return null;
  }
  return slots;
}

function integerParam(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function slugify(value) {
  const slug = value.toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
  return slug || `cat-${crypto.randomUUID().slice(0, 6)}`;
}

function parseCookies(value) {
  const cookies = {};
  for (const part of value.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    cookies[part.slice(0, separator).trim()] = part.slice(separator + 1).trim();
  }
  return cookies;
}

function safeEqual(left, right) {
  const a = new TextEncoder().encode(String(left));
  const b = new TextEncoder().encode(String(right));
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) difference |= (a[index] || 0) ^ (b[index] || 0);
  return difference === 0;
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function isPng(buffer) {
  const bytes = new Uint8Array(buffer.slice(0, 8));
  return bytes.length === 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71 && bytes[4] === 13 && bytes[5] === 10 && bytes[6] === 26 && bytes[7] === 10;
}

function cookieHeader(value) {
  return { "Set-Cookie": value };
}

function json(value, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...extraHeaders },
  });
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
