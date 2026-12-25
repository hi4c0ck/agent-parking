"""Materialize a built-in Hermes app avatar (agent-avatars-sheet tile) into a
profile's assets/avatar.png so the agent-parking lot can read it.

Usage:
    python tools/materialize-app-avatar.py <tile_index> [profile_id]

    <tile_index>  0..255. The sheet is a 16x16 grid of 160px tiles:
                  index = row * 16 + col (top-left = 0).
    [profile_id]  default: visionmachine.

What it does:
  1. Decodes the app's agent-avatars-sheet AVIF (or reuses media/sheet.png
     if already decoded).
  2. Crops the 160x160 tile at (col*160, row*160).
  3. Backs up the existing profiles/<id>/assets/avatar.png (if any) to
     avatar.png.bak-<timestamp>.
  4. Writes the tile as the new avatar.png.

After running: press RLD in the parking lot (or reload the plugin) and the
lot shows the app's avatar for that profile.
"""
import glob
import os
import shutil
import subprocess
import sys
import time

APP_SHEET_GLOB = (
    "C:/Users/user/AppData/Local/hermes/hermes-agent/apps/desktop/release/"
    "win-unpacked/resources/app.asar.unpacked/dist/assets/agent-avatars-sheet-*.avif"
)
PROFILES_ROOT = "C:/Users/user/AppData/Local/hermes/profiles"
TILE = 160


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    idx = int(sys.argv[1])
    profile = sys.argv[2] if len(sys.argv) > 2 else "visionmachine"
    if not 0 <= idx < 256:
        print("tile index must be 0..255")
        return 2
    col, row = idx % 16, idx // 16

    # 1. source sheet: prefer a fresh decode from the app bundle, fall back
    #    to the already-decoded repo copy.
    sheet_png = os.path.join(os.path.dirname(__file__), "..", "media", "sheet.png")
    sheet_png = os.path.normpath(sheet_png)
    avifs = sorted(glob.glob(APP_SHEET_GLOB))
    if avifs:
        out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "media", "sheet-live.png")
        out = os.path.normpath(out)
        try:
            subprocess.run(
                ["ffmpeg", "-y", "-loglevel", "error", "-i", avifs[0], out],
                check=True,
            )
            sheet_png = out
            print(f"decoded live sheet: {avifs[0]}")
        except Exception as e:  # noqa: BLE001
            print(f"live decode failed ({e}); using {sheet_png}")
    if not os.path.exists(sheet_png):
        print("no sheet source found (app bundle AVIF missing and no media/sheet.png)")
        return 1

    # 2. crop the tile
    tile_out = os.path.normpath(
        os.path.join(os.path.dirname(__file__), "..", "media", f"tile-{idx}.png")
    )
    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error", "-i", sheet_png,
            "-vf", f"crop={TILE}:{TILE}:{col * TILE}:{row * TILE}",
            tile_out,
        ],
        check=True,
    )

    # 3. install into the profile (with backup)
    assets_dir = os.path.join(PROFILES_ROOT, profile, "assets")
    os.makedirs(assets_dir, exist_ok=True)
    dest = os.path.join(assets_dir, "avatar.png")
    if os.path.exists(dest):
        bak = f"{dest}.bak-{time.strftime('%Y%m%dT%H%M%S')}"
        shutil.copy2(dest, bak)
        print(f"backed up existing avatar -> {bak}")
    shutil.copy2(tile_out, dest)
    print(f"installed tile {idx} (row {row} col {col}) -> {dest}")
    print(f"next: press RLD in the parking lot for profile '{profile}'")
    return 0


if __name__ == "__main__":
    sys.exit(main())
