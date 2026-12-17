"""Assemble a redistributable offline runner from a verified CPython embeddable build."""

from pathlib import Path
from shutil import copytree, copy2, ignore_patterns

root = Path(__file__).resolve().parents[1]
src = root / ".venv/Lib/site-packages"
dest = root / "runtime/packages"
dest.mkdir(exist_ok=True, parents=True)
skip = (
    "pip",
    "setuptools",
    "pkg_resources",
    "_distutils",
    "pytest",
    "_pytest",
    "iniconfig",
    "pluggy",
    "pyproj",
    "osmium",
    "shapefile",
    "pyshp",
    "jplephem",
    "skyfield",
    "sgp4",
    "pygments",
    "httpx",
    "httpcore",
    "__pycache__",
    "distutils-precedence",
)
for p in src.iterdir():
    if p.name.lower().startswith(skip):
        continue
    if p.is_dir():
        excluded = [] if p.name in ("numpy", "numba", "llvmlite") else ["tests", "test"]
        copytree(
            p,
            dest / p.name,
            dirs_exist_ok=True,
            ignore=ignore_patterns("__pycache__", "*.pyc", *excluded),
        )
    elif p.suffix not in (".pth", ".pyc", ".whl"):
        copy2(p, dest)
(root / "runtime/python311._pth").write_text(
    "python311.zip\n.\n..\npackages\nimport site\n", "ascii"
)
