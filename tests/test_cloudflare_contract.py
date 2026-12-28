import subprocess
import sqlite3
import json
import sys
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class CloudflareContractTests(unittest.TestCase):
    def test_dependency_free_contract_checker(self):
        result = subprocess.run(
            [sys.executable, str(ROOT / "scripts" / "check_cloudflare.py")],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS", result.stdout)

    def test_migrations_create_default_categories_and_seeds(self):
        connection = sqlite3.connect(":memory:")
        for migration in ("0001_initial.sql", "0002_seed_strips.sql"):
            connection.executescript((ROOT / "migrations" / migration).read_text(encoding="utf-8"))
        self.assertEqual(connection.execute("SELECT COUNT(*) FROM categories").fetchone()[0], 5)
        self.assertEqual(connection.execute("SELECT COUNT(*) FROM strips").fetchone()[0], 4)
        keys = [row[0] for row in connection.execute("SELECT storage_key FROM strips ORDER BY id")]
        self.assertEqual(keys, [
            "seed-seasonal-1.png",
            "seed-cute-love-2.png",
            "seed-playful-3.png",
            "seed-aesthetic-4.png",
        ])
        slot_counts = [
            len(json.loads(row[0]))
            for row in connection.execute("SELECT slots_json FROM strips ORDER BY id")
        ]
        self.assertEqual(slot_counts, [3, 3, 3, 3])

    def test_pages_logo_assets_match_local_fastapi_assets(self):
        for name in ("picute.png", "picute_panjang.png"):
            self.assertEqual(
                (ROOT / "logo" / name).read_bytes(),
                (ROOT / "public" / "logo" / name).read_bytes(),
            )


if __name__ == "__main__":
    unittest.main()
