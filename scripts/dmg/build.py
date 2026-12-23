"""Build and verify the macOS installer for ad-hoc signed releases."""

from pathlib import Path
from subprocess import run
import sys
from tempfile import TemporaryDirectory

from dmgbuild import build_dmg
from ds_store import DSStore

here = Path(__file__).resolve().parent
guide = here / "安装说明.txt"
positions = {
    "Flowx.app": (175, 134),
    "Applications": (505, 134),
    guide.name: (572, 307),
    # Keep resources clear of the instructions when Finder shows hidden files.
    ".background.tiff": (175, 550),
    ".VolumeIcon.icns": (505, 550),
}


def verify(image, mount):
    run(["hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, image], check=True)
    try:
        run(["codesign", "--verify", "--deep", "--strict", mount / "Flowx.app"], check=True)
        if (mount / "Applications").readlink() != Path("/Applications"):
            raise ValueError("Missing Applications shortcut")
        if (mount / guide.name).read_bytes() != guide.read_bytes():
            raise ValueError("Installation guide mismatch")
        with DSStore.open(str(mount / ".DS_Store"), "r") as store:
            if not (mount / ".background.tiff").is_file() or store["."]["icvp"]["backgroundType"] != 2:
                raise ValueError("Missing installation background")
            for name, position in positions.items():
                if store[name]["Iloc"] != position:
                    raise ValueError(f"Incorrect position for {name}")
    finally:
        run(["hdiutil", "detach", mount], check=True)


def build(app, image):
    if app.name != "Flowx.app" or not app.is_dir():
        raise ValueError("Expected a Flowx.app directory")
    image.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory() as work:
        run(["swift", here / "background.swift", work], check=True)
        build_dmg(str(image), "Flowx", settings={
            "format": "UDZO",
            "files": [str(app), str(guide)],
            "symlinks": {"Applications": "/Applications"},
            "icon": str(here.parent.parent / "assets/flowx.icns"),
            "background": str(Path(work) / "install.png"),
            # Finder includes the title bar in the window height.
            "window_rect": ((200, 150), (680, 430 + 32)),
            "icon_size": 88,
            "text_size": 14,
            "icon_locations": positions,
        })
        verify(image, Path(work) / "mounted")


if __name__ == "__main__":
    build(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
