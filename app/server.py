"""Picute Studio Photobooth — Lightweight FastAPI + SQLite Server."""

from __future__ import annotations

import hashlib
import hmac
import io
import json
import os
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from fastapi import Cookie, Depends, FastAPI, File, Form, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel

from app.strip_processor import process_strip_image

BASE_DIR = Path(__file__).resolve().parent.parent
PUBLIC_DIR = BASE_DIR / "public"
DATA_DIR = BASE_DIR / "data"
UPLOADS_DIR = DATA_DIR / "uploads" / "strips"
DB_PATH = DATA_DIR / "picute.db"
SEED_STRIPS_DIR = BASE_DIR / "strp final"
LOGO_PATH = BASE_DIR / "logo" / "picute.png"

ADMIN_PASSWORD = os.environ["ADMIN_PASSWORD"]
if not ADMIN_PASSWORD:
    raise RuntimeError("ADMIN_PASSWORD must not be empty")
SECRET_KEY_PATH = DATA_DIR / ".session_secret"
COOKIE_NAME = "picute_admin_session"
SESSION_TTL = 60 * 60 * 24 * 7  # 7 days

DATA_DIR.mkdir(parents=True, exist_ok=True)
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)


def _get_secret_key() -> str:
    env_key = os.environ.get("SESSION_SECRET")
    if env_key:
        return env_key
    if SECRET_KEY_PATH.exists():
        return SECRET_KEY_PATH.read_text(encoding="utf-8").strip()
    key = secrets.token_hex(32)
    SECRET_KEY_PATH.write_text(key, encoding="utf-8")
    return key


SECRET_KEY = _get_secret_key()


def _sign_token(issued_at: int) -> str:
    payload = str(issued_at)
    sig = hmac.new(SECRET_KEY.encode(), payload.encode(), hashlib.sha256).hexdigest()
    return f"{payload}.{sig}"


def _verify_token(token: str | None) -> bool:
    if not token or "." not in token:
        return False
    payload, sig = token.split(".", 1)
    if not payload.isdigit():
        return False
    expected = hmac.new(SECRET_KEY.encode(), payload.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return False
    return (time.time() - int(payload)) < SESSION_TTL


@contextmanager
def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db_and_seed():
    with get_db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS categories (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                slug TEXT NOT NULL UNIQUE,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS strips (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
                layout_type TEXT NOT NULL DEFAULT '3-vertical',
                filename TEXT NOT NULL,
                width INTEGER NOT NULL,
                height INTEGER NOT NULL,
                slots_json TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            """
        )

        # Seed default categories & the 4 final strips only when DB is empty
        cat_count = conn.execute("SELECT COUNT(*) FROM categories").fetchone()[0]
        if cat_count == 0:
            default_cats = [
                ("Umum", "umum", 0),
                ("Seasonal", "seasonal", 1),
                ("Cute & Love", "cute-love", 2),
                ("Playful", "playful", 3),
                ("Aesthetic", "aesthetic", 4),
            ]
            conn.executemany(
                "INSERT INTO categories (name, slug, sort_order) VALUES (?, ?, ?)",
                default_cats,
            )

        strip_count = conn.execute("SELECT COUNT(*) FROM strips").fetchone()[0]
        if strip_count == 0 and SEED_STRIPS_DIR.exists():
            cat_map = {
                row["slug"]: row["id"]
                for row in conn.execute("SELECT id, slug FROM categories").fetchall()
            }
            seed_items = [
                ("1.png", "Christmas Velvet", "seasonal"),
                ("2.png", "Cute Scrapbook", "cute-love"),
                ("3.png", "Picute Tag Vol. 1", "playful"),
                ("4.png", "Blue Ocean Stamp", "aesthetic"),
            ]
            for src_name, display_name, cat_slug in seed_items:
                src_path = SEED_STRIPS_DIR / src_name
                if not src_path.exists():
                    continue
                img = Image.open(src_path)
                out_img, slots, resolved_layout, _ = process_strip_image(
                    img, layout_type="3-vertical", punch_white=True
                )
                out_filename = f"seed-{cat_slug}-{secrets.token_hex(4)}.png"
                out_img.save(UPLOADS_DIR / out_filename, format="PNG", optimize=True)
                conn.execute(
                    """
                    INSERT INTO strips (name, category_id, layout_type, filename, width, height, slots_json)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        display_name,
                        cat_map.get(cat_slug, cat_map.get("umum")),
                        resolved_layout,
                        out_filename,
                        out_img.width,
                        out_img.height,
                        json.dumps(slots),
                    ),
                )


def _slugify(name: str) -> str:
    clean = "".join(ch.lower() if ch.isalnum() else "-" for ch in name.strip())
    while "--" in clean:
        clean = clean.replace("--", "-")
    return clean.strip("-") or f"cat-{secrets.token_hex(3)}"


def _serialize_strip(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "category_id": row["category_id"],
        "category_name": row["category_name"] or "Umum",
        "layout_type": row["layout_type"],
        "image_url": f"/uploads/strips/{row['filename']}",
        "width": row["width"],
        "height": row["height"],
        "slots": json.loads(row["slots_json"]),
        "created_at": row["created_at"],
    }


def require_admin(picute_admin_session: str | None = Cookie(default=None)):
    if not _verify_token(picute_admin_session):
        raise HTTPException(status_code=401, detail="Unauthorized. Silakan login admin terlebih dahulu.")
    return True


app = FastAPI(title="Picute Studio Photobooth", docs_url=None, redoc_url=None)
init_db_and_seed()


# --- Static & Page Routes ---

@app.get("/", include_in_schema=False)
def serve_index():
    return FileResponse(PUBLIC_DIR / "index.html")


@app.get("/admin", include_in_schema=False)
@app.get("/admin/", include_in_schema=False)
def serve_admin():
    return FileResponse(PUBLIC_DIR / "admin.html")


@app.get("/cetak", include_in_schema=False)
@app.get("/cetak/", include_in_schema=False)
def serve_cetak():
    return FileResponse(PUBLIC_DIR / "cetak.html")


@app.get("/favicon.ico", include_in_schema=False)
def serve_favicon_ico():
    return FileResponse(PUBLIC_DIR / "favicon.ico", headers={"Cache-Control": "public, max-age=86400"})


@app.get("/favicon-32x32.png", include_in_schema=False)
def serve_favicon_32():
    return FileResponse(PUBLIC_DIR / "favicon-32x32.png", headers={"Cache-Control": "public, max-age=86400"})


@app.get("/apple-touch-icon.png", include_in_schema=False)
def serve_apple_touch_icon():
    return FileResponse(PUBLIC_DIR / "apple-touch-icon.png", headers={"Cache-Control": "public, max-age=86400"})


@app.get("/logo/{filename}", include_in_schema=False)
def serve_logo(filename: str):
    safe_name = Path(filename).name
    target = BASE_DIR / "logo" / safe_name
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Logo not found")
    return FileResponse(target, headers={"Cache-Control": "public, max-age=86400"})


@app.get("/backgrounds/{filename}", include_in_schema=False)
def serve_background(filename: str):
    safe_name = Path(filename).name
    target = BASE_DIR / "background" / safe_name
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Background not found")
    return FileResponse(target, headers={"Cache-Control": "public, max-age=86400"})


@app.get("/uploads/strips/{filename}", include_in_schema=False)
def serve_strip_file(filename: str):
    safe_name = Path(filename).name
    target = UPLOADS_DIR / safe_name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Strip image not found")
    return FileResponse(target, headers={"Cache-Control": "public, max-age=31536000, immutable"})


app.mount("/static", StaticFiles(directory=PUBLIC_DIR), name="static")


# --- Public API ---

@app.get("/api/categories")
def list_categories():
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT c.id, c.name, c.slug, COUNT(s.id) AS strip_count
            FROM categories c
            LEFT JOIN strips s ON s.category_id = c.id
            GROUP BY c.id
            ORDER BY c.sort_order ASC, c.name ASC
            """
        ).fetchall()
        return [dict(r) for r in rows]


@app.get("/api/strips")
def list_strips(category_id: int | None = None):
    with get_db() as conn:
        if category_id is not None:
            rows = conn.execute(
                """
                SELECT s.*, c.name AS category_name
                FROM strips s
                LEFT JOIN categories c ON c.id = s.category_id
                WHERE s.category_id = ?
                ORDER BY s.id DESC
                """,
                (category_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT s.*, c.name AS category_name
                FROM strips s
                LEFT JOIN categories c ON c.id = s.category_id
                ORDER BY s.id DESC
                """
            ).fetchall()
        return [_serialize_strip(r) for r in rows]


# --- Admin Auth ---

class LoginBody(BaseModel):
    password: str


@app.get("/api/admin/me")
def admin_me(picute_admin_session: str | None = Cookie(default=None)):
    return {"authenticated": _verify_token(picute_admin_session)}


@app.post("/api/admin/login")
def admin_login(body: LoginBody, response: Response):
    if not hmac.compare_digest(body.password, ADMIN_PASSWORD):
        raise HTTPException(status_code=401, detail="Password admin salah.")
    token = _sign_token(int(time.time()))
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL,
        httponly=True,
        samesite="lax",
    )
    return {"ok": True}


@app.post("/api/admin/logout")
def admin_logout(response: Response):
    response.delete_cookie(COOKIE_NAME)
    return {"ok": True}


# --- Admin Category CRUD ---

class CategoryBody(BaseModel):
    name: str


@app.post("/api/admin/categories", dependencies=[Depends(require_admin)])
def create_category(body: CategoryBody):
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Nama kategori tidak boleh kosong.")
    slug = _slugify(name)
    with get_db() as conn:
        try:
            cur = conn.execute(
                "INSERT INTO categories (name, slug, sort_order) VALUES (?, ?, 10)",
                (name, slug),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(status_code=409, detail="Kategori dengan nama tersebut sudah ada.")
        row = conn.execute(
            "SELECT id, name, slug, 0 AS strip_count FROM categories WHERE id = ?",
            (cur.lastrowid,),
        ).fetchone()
        return dict(row)


@app.delete("/api/admin/categories/{category_id}", dependencies=[Depends(require_admin)])
def delete_category(category_id: int):
    with get_db() as conn:
        cat = conn.execute("SELECT id, slug FROM categories WHERE id = ?", (category_id,)).fetchone()
        if not cat:
            raise HTTPException(status_code=404, detail="Kategori tidak ditemukan.")
        if cat["slug"] == "umum":
            raise HTTPException(status_code=400, detail="Kategori default 'Umum' tidak bisa dihapus.")
        umum = conn.execute("SELECT id FROM categories WHERE slug = 'umum'").fetchone()
        fallback_id = umum["id"] if umum else None
        conn.execute("UPDATE strips SET category_id = ? WHERE category_id = ?", (fallback_id, category_id))
        conn.execute("DELETE FROM categories WHERE id = ?", (category_id,))
        return {"ok": True}


# --- Admin Strip CRUD ---

@app.post("/api/admin/strips", dependencies=[Depends(require_admin)])
async def create_strip(
    name: str = Form(...),
    category_id: int | None = Form(default=None),
    layout_type: str = Form(default="auto"),
    punch_white: bool = Form(default=True),
    file: UploadFile = File(...),
):
    clean_name = name.strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Nama strip tidak boleh kosong.")
    if layout_type not in ("auto", "3-vertical", "4-grid"):
        raise HTTPException(status_code=400, detail="Tipe layout tidak valid.")

    raw_bytes = await file.read()
    if len(raw_bytes) > 15 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Ukuran file maksimal 15 MB.")

    try:
        img = Image.open(io.BytesIO(raw_bytes))
        img.load()
    except Exception:
        raise HTTPException(status_code=400, detail="File gambar tidak valid. Gunakan format PNG/WebP.")

    out_img, slots, resolved_layout, was_punched = process_strip_image(
        img, layout_type=layout_type, punch_white=punch_white
    )

    filename = f"strip-{int(time.time())}-{secrets.token_hex(4)}.png"
    out_img.save(UPLOADS_DIR / filename, format="PNG", optimize=True)

    with get_db() as conn:
        if category_id is None:
            umum = conn.execute("SELECT id FROM categories WHERE slug = 'umum'").fetchone()
            category_id = umum["id"] if umum else None

        cur = conn.execute(
            """
            INSERT INTO strips (name, category_id, layout_type, filename, width, height, slots_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                clean_name,
                category_id,
                resolved_layout,
                filename,
                out_img.width,
                out_img.height,
                json.dumps(slots),
            ),
        )
        row = conn.execute(
            """
            SELECT s.*, c.name AS category_name
            FROM strips s
            LEFT JOIN categories c ON c.id = s.category_id
            WHERE s.id = ?
            """,
            (cur.lastrowid,),
        ).fetchone()
        result = _serialize_strip(row)
        result["was_punched"] = was_punched
        return result


class UpdateStripBody(BaseModel):
    name: str | None = None
    category_id: int | None = None


@app.patch("/api/admin/strips/{strip_id}", dependencies=[Depends(require_admin)])
def update_strip(strip_id: int, body: UpdateStripBody):
    with get_db() as conn:
        existing = conn.execute("SELECT * FROM strips WHERE id = ?", (strip_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Strip tidak ditemukan.")
        new_name = body.name.strip() if body.name and body.name.strip() else existing["name"]
        new_cat = body.category_id if body.category_id is not None else existing["category_id"]
        conn.execute(
            "UPDATE strips SET name = ?, category_id = ? WHERE id = ?",
            (new_name, new_cat, strip_id),
        )
        row = conn.execute(
            """
            SELECT s.*, c.name AS category_name
            FROM strips s
            LEFT JOIN categories c ON c.id = s.category_id
            WHERE s.id = ?
            """,
            (strip_id,),
        ).fetchone()
        return _serialize_strip(row)


@app.delete("/api/admin/strips/{strip_id}", dependencies=[Depends(require_admin)])
def delete_strip(strip_id: int):
    with get_db() as conn:
        existing = conn.execute("SELECT filename FROM strips WHERE id = ?", (strip_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Strip tidak ditemukan.")
        conn.execute("DELETE FROM strips WHERE id = ?", (strip_id,))
        file_path = UPLOADS_DIR / Path(existing["filename"]).name
        if file_path.exists():
            file_path.unlink(missing_ok=True)
        return {"ok": True}
