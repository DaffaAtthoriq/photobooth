"""Prepare the tracked static files for a Cloudflare Pages upload.

Pages publishes only `public/`; the FastAPI app historically served the logo
from the repository-level `logo/` directory. Copying those two static assets
keeps both deployments visually identical without changing the local server.
"""

from pathlib import Path
import shutil


ROOT = Path(__file__).resolve().parents[1]
PUBLIC_LOGO = ROOT / "public" / "logo"
SOURCE_LOGO = ROOT / "logo"
REQUIRED = ("picute.png", "picute_panjang.png")


def main() -> None:
    PUBLIC_LOGO.mkdir(parents=True, exist_ok=True)
    for name in REQUIRED:
        source = SOURCE_LOGO / name
        target = PUBLIC_LOGO / name
        if not source.is_file():
            raise SystemExit(f"Missing source asset: {source}")
        shutil.copyfile(source, target)
    seed_target = ROOT / "public" / "seed-strips"
    seed_target.mkdir(parents=True, exist_ok=True)
    for i in range(1, 5):
        source = ROOT / "strp final" / f"{i}.png"
        if not source.is_file():
            raise SystemExit(f"Missing seed asset: {source}")
        shutil.copyfile(source, seed_target / f"{i}.png")

    bg_source = ROOT / "background"
    bg_target = ROOT / "public" / "backgrounds"
    bg_target.mkdir(parents=True, exist_ok=True)
    if bg_source.is_dir():
        for src_file in sorted(bg_source.glob("*.png")):
            shutil.copyfile(src_file, bg_target / src_file.name)

    print(f"Prepared {len(REQUIRED)} logo assets in {PUBLIC_LOGO.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
