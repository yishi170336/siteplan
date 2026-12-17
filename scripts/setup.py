"""Build the Windows application and prepare its local map data."""

import os
from pathlib import Path
import shutil
import subprocess
import sys
import venv


def run(*args):
    print(">", *args, flush=True)
    subprocess.run(args, check=True)


def main():
    if sys.platform != "win32" or sys.version_info[:2] != (3, 11) or sys.maxsize < 2**32:
        sys.exit("请在 Windows 上使用 64 位 Python 3.11 运行此脚本。")
    npm = shutil.which("npm.cmd")
    if not npm:
        sys.exit("未找到 npm，请安装 Node.js 24 后重新打开终端。")
    os.chdir(Path(__file__).resolve().parents[1])
    python = Path(".venv/Scripts/python.exe")
    if not python.exists():
        print("创建 Python 虚拟环境…", flush=True)
        venv.create(".venv", with_pip=True)
    run(python, "-m", "pip", "install", "-r", "requirements-lock.txt")
    run(npm, "ci", "--include=dev")
    run(npm, "run", "build")

    # Reuse a complete offline pack or resume a previous download.
    def prepare(script):
        run(python, "-X", "utf8", f"scripts/{script}.py")

    prepare("terrain")
    prepare("overview")
    prepare("geodata")
    if not Path("data/osm.sqlite").exists():
        if not Path("raw/cn.osm.pbf").exists():
            prepare("osm_download")
        prepare("roads")
    print("部署完成。双击「启动测算系统.cmd」打开网站。")


if __name__ == "__main__":
    main()
