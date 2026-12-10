"""Start the existing Eldorado interface inside a Windows desktop window."""

from http.server import ThreadingHTTPServer
from pathlib import Path
import sys
from threading import Thread
from tkinter import messagebox

from eldorado_web import Dashboard, Handler, ROOT


def main():
    try:
        import webview
    except ImportError:
        messagebox.showerror("Eldorado Desk", "Cài pywebview từ PyPI hoặc mở bản .exe đã đóng gói.")
        return 1

    data_dir = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else ROOT
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        server.dashboard = Dashboard(data_dir=data_dir)
        server.host_header = f"127.0.0.1:{server.server_port}"
        task = Thread(target=server.serve_forever, daemon=True)
        task.start()
        try:
            webview.settings["ALLOW_DOWNLOADS"] = True
            webview.create_window("Eldorado Desk", f"http://{server.host_header}/?desktop=1",
                                  width=1280, height=850, min_size=(780, 580),
                                  background_color="#101217")
            webview.start(gui="edgechromium", private_mode=True)
        except Exception as error:
            messagebox.showerror("Eldorado Desk", f"Không mở được app. Kiểm tra Microsoft Edge WebView2.\n\n{error}")
            return 1
        finally:
            server.shutdown()
            task.join()
    return 0


if __name__ == "__main__":
    sys.exit(main())
