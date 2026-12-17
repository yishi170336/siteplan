"""Local launcher. Only open the user's browser after the HTTP server is ready."""

import os, sys, json, threading, time, urllib.request, webbrowser
from pathlib import Path

BASE = Path(__file__).resolve().parent
os.chdir(BASE)
URL = "http://127.0.0.1:8731"


def existing():
    try:
        req = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with req.open(URL + "/api/info", timeout=2) as f:
            return "tiles" in json.load(f)
    except (ValueError, OSError):
        return False


def open_browser():
    if "--no-browser" not in sys.argv:
        webbrowser.open(URL)


if __name__ == "__main__":
    if existing():
        open_browser()
        sys.exit(0)
    print("正在加载本地频谱测算服务，请稍候…", flush=True)
    from server.app import app
    import uvicorn

    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=8731, access_log=False)
    )

    def when_ready():
        while not server.started:
            time.sleep(0.15)
        print("服务已启动。请保留此窗口，按 Ctrl+C 可停止服务。\n" + URL, flush=True)
        open_browser()

    threading.Thread(target=when_ready, daemon=True).start()
    server.run()
