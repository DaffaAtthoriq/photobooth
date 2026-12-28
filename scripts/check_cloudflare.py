"""Dependency-free offline contract checks for the Pages adapter."""

from pathlib import Path
import re
import sys


ROOT = Path(__file__).resolve().parents[1]


def require(path: Path) -> str:
    if not path.is_file():
        raise AssertionError(f"missing {path.relative_to(ROOT)}")
    return path.read_text(encoding="utf-8")


def main() -> None:
    function = require(ROOT / "functions" / "[[path]].js")
    processor = require(ROOT / "public" / "js" / "strip-processor.js")
    admin = require(ROOT / "public" / "js" / "admin.js")
    migration_1 = require(ROOT / "migrations" / "0001_initial.sql")
    migration_2 = require(ROOT / "migrations" / "0002_seed_strips.sql")
    wrangler = require(ROOT / "wrangler.toml")

    for token in ("onRequest", "env.DB", "env.STRIP_IMAGES", "formData()", "/api/categories", "/api/strips"):
        assert token in function, f"Pages function missing {token}"
    for token in ("processStripFile", "buildAlphaMask", "buildWhiteMasks", "floodFill", "fallbackSlots"):
        assert token in processor, f"browser processor missing {token}"
    for token in ("slots_json", "resolved_layout", "was_punched", "processStripFile"):
        assert token in admin, f"admin upload metadata missing {token}"
    for token in ("CREATE TABLE IF NOT EXISTS categories", "CREATE TABLE IF NOT EXISTS strips", "storage_key"):
        assert token in migration_1, f"schema migration missing {token}"
    for token in ("Christmas Velvet", "Cute Scrapbook", "Picute Tag Vol. 1", "Blue Ocean Stamp"):
        assert token in migration_2, f"seed migration missing {token}"
    assert 'binding = "DB"' in wrangler and 'binding = "STRIP_IMAGES"' in wrangler
    assert (ROOT / "public" / "logo" / "picute.png").is_file()
    assert (ROOT / "public" / "logo" / "picute_panjang.png").is_file()

    # Basic structural checks that catch accidental route/metadata regressions
    # without requiring npm, Wrangler, a browser, or network access.
    assert len(re.findall(r"api/admin/strips", function)) >= 1
    assert "stripMatch" in function
    assert "INSERT OR IGNORE INTO categories" in migration_1
    assert migration_2.count("INSERT OR IGNORE INTO strips") == 4
    print("Cloudflare Pages offline contract: PASS")


if __name__ == "__main__":
    try:
        main()
    except (AssertionError, OSError) as error:
        print(f"Cloudflare Pages offline contract: FAIL: {error}", file=sys.stderr)
        raise SystemExit(1)
