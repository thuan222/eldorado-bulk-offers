"""Local inventory dashboard for the Eldorado Seller API."""

from argparse import ArgumentParser
import csv
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
from pathlib import Path
from threading import Lock, Thread
import time
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from uuid import UUID
import webbrowser

from eldorado_batch import OFFERS, TOKEN, parse_batch, publish, send


ROOT = Path(__file__).resolve().parent
ASSETS = {
    "/": ("index.html", "text/html"),
    "/dashboard.css": ("dashboard.css", "text/css"),
    "/dashboard.js": ("dashboard.js", "text/javascript"),
}


class Dashboard:
    def __init__(self):
        self.credentials = None
        self.access = None
        self.deadline = 0
        self.lock = Lock()
        self.job = {"running": False, "events": [], "error": ""}

    def connect(self, client_id, secret):
        with self.lock:
            if self.job["running"]:
                raise ValueError("Đợi lô đang đăng hoàn tất trước khi đổi tài khoản.")
            _, response = send(TOKEN, {"clientId": client_id, "clientSecret": secret})
            self.set_token(response)
            self.credentials = client_id, secret

    def set_token(self, response):
        deadline = time.monotonic() + max(0, int(response["expiresIn"]) - 30)
        self.access, self.deadline = response["accessToken"], deadline

    def token(self):
        with self.lock:
            if not self.credentials:
                raise ValueError("Hãy kết nối Seller API trước.")
            if time.monotonic() >= self.deadline:
                client_id, secret = self.credentials
                _, result = send(TOKEN, {"clientId": client_id, "clientSecret": secret})
                self.set_token(result)
            return self.access

    def inventory(self):
        offers = {}
        page = 1
        token = self.token()
        while page <= 1000:
            query = urlencode({"gameId": 259, "category": "CustomItem", "pageSize": 50, "pageIndex": page})
            _, data = send(f"{OFFERS}?{query}", None, token, method="GET")
            for offer in data["results"]:
                offers[offer["id"]] = {
                    "id": offer["id"], "title": offer["offerTitle"] or "Offer",
                    "quantity": offer["quantity"], "state": offer["offerState"],
                    "price": (offer.get("pricePerUnitInUSD") or offer["pricePerUnit"])["amount"],
                    "item": next((v["value"] for v in (offer.get("tradeEnvironmentValues") or [])
                                  if v["name"] == "Brainrot"), ""),
                }
            if page >= data["totalPages"]:
                break
            page += 1
        return list(offers.values())

    def set_quantity(self, offer_id, quantity):
        if type(quantity) is not int or not 0 <= quantity <= 2147483647:
            raise ValueError("Số lượng phải là số nguyên từ 0 đến 2.147.483.647.")
        path = f"{OFFERS}/{UUID(offer_id)}/quantity"
        _, result = send(path, quantity, self.token(), method="PUT")
        return result

    def start_batch(self, offers):
        with self.lock:
            if not self.credentials:
                raise ValueError("Hãy kết nối Seller API trước.")
            if self.job["running"]:
                raise ValueError("Đang có một lô được đăng.")
            credentials = self.credentials
            self.job = {"running": True, "events": [], "error": ""}
        Thread(target=self.run_batch, args=(offers, credentials), daemon=False).start()

    def run_batch(self, offers, credentials):
        account = sha256(credentials[0].encode()).hexdigest()[:20]

        def report(event):
            with self.lock:
                self.job["events"].append(event)

        try:
            publish(offers, ROOT / f"web-{account}.journal.jsonl", None,
                    credentials=credentials, report=report)
        except HTTPError as error:
            with self.lock:
                self.job["error"] = f"Eldorado trả về HTTP {error.code}."
        except (OSError, ValueError, TypeError, KeyError) as error:
            with self.lock:
                self.job["error"] = str(error)
        finally:
            with self.lock:
                self.job["running"] = False


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, body, content_type):
        self.send_response(status)
        self.send_header("Content-Type", f"{content_type}; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; frame-ancestors 'none'; form-action 'self'")
        self.end_headers()
        self.wfile.write(body)

    def json_response(self, status, value):
        self.respond(status, json.dumps(value, ensure_ascii=False).encode(), "application/json")

    def do_GET(self):
        self.handle_route()

    def do_POST(self):
        self.handle_route()

    def handle_route(self):
        if self.headers.get("Host") != self.server.host_header:
            self.json_response(403, {"error": "Địa chỉ không hợp lệ."})
            return
        path = urlsplit(self.path).path
        try:
            if self.command == "POST":
                if (self.headers.get("Origin") != f"http://{self.server.host_header}"
                    or self.headers.get_content_type() != "application/json"):
                    self.json_response(403, {"error": "Nguồn yêu cầu không hợp lệ."})
                    return
                size = int(self.headers["Content-Length"])
                if not 0 < size <= 12_000_000:
                    raise ValueError("File quá lớn hoặc không có dữ liệu.")
                body = json.loads(self.rfile.read(size))
                self.json_response(200, self.action(path, body))
            elif path in ASSETS:
                filename, content_type = ASSETS[path]
                self.respond(200, (ROOT / "web" / filename).read_bytes(), content_type)
            elif path == "/api/inventory":
                self.json_response(200, self.server.dashboard.inventory())
            elif path == "/api/status":
                dashboard = self.server.dashboard
                with dashboard.lock:
                    self.json_response(200, {"connected": bool(dashboard.credentials),
                                             **dashboard.job})
            else:
                self.json_response(404, {"error": "Không tìm thấy trang."})
        except HTTPError as error:
            self.json_response(502, {"error": f"Eldorado trả về HTTP {error.code}."})
        except (ValueError, TypeError, csv.Error) as error:
            self.json_response(400, {"error": str(error)})
        except KeyError:
            self.json_response(502, {"error": "Thiếu trường dữ liệu trong yêu cầu hoặc phản hồi."})
        except OSError:
            self.json_response(502, {"error": "Không đọc được dữ liệu từ Eldorado hoặc máy cục bộ."})

    def action(self, path, body):
        dashboard = self.server.dashboard
        if path == "/api/connect":
            client_id, secret = body["clientId"].strip(), body["clientSecret"].strip()
            if not client_id or not secret:
                raise ValueError("Nhập Client ID và Client Secret.")
            dashboard.connect(client_id, secret)
            return {"connected": True}
        if path == "/api/quantity":
            return {"quantity": dashboard.set_quantity(body["id"], body["quantity"])}
        if path in {"/api/preview", "/api/publish"}:
            offers = parse_batch(io.StringIO(body["csv"].lstrip("\ufeff"), newline=""))
            if path == "/api/publish":
                dashboard.start_batch(offers)
                return {"started": True}
            return [{"sku": sku, "title": payload["details"]["offerTitle"],
                     "quantity": payload["details"]["pricing"]["quantity"],
                     "price": payload["details"]["pricing"]["pricePerUnit"]["amount"]}
                    for sku, (payload, _) in offers.items()]
        raise ValueError("Thao tác không hợp lệ.")


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--open", action="store_true", help="Open the dashboard in a browser")
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.dashboard = Dashboard()
        server.host_header = f"127.0.0.1:{server.server_port}"
        url = f"http://{server.host_header}"
        print(f"Dashboard: {url}", flush=True)
        if args.open:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
