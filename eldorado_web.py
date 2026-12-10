"""Local inventory dashboard for the Eldorado Seller API."""

from argparse import ArgumentParser
import csv
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
from pathlib import Path
import sys
from threading import Lock, Thread
import time
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import UUID
import webbrowser

from eldorado_batch import OFFERS, TOKEN, encode, has_offer_photo, parse_batch, publish, seller_error_message, send
from eldorado_orders import REASONS, invoice_file, order_detail, order_page, summarize_orders, update_order
from eldorado_photos import IMAGE_FIELDS, MAX_IMAGE_SIZE, upload_offer_photo
from sab_details import (AUTOMATED, catalog_view, merge_attributes, serialize_attributes,
                         settings_for, validate_settings)


ROOT = Path(__file__).resolve().parent
ASSETS = {
    "/": ("index.html", "text/html"),
    "/dashboard.css": ("dashboard.css", "text/css"),
    "/dashboard.js": ("dashboard.js", "text/javascript"),
    "/sales.js": ("sales.js", "text/javascript"),
}
EDIT_FIELDS = ("title", "description", "price", "quantity", "settings")
EDIT_URL = "https://www.eldorado.gg/dashboard/offers/CustomItem/edit/"
CATALOG = "/api/library/259/CustomItem"


def offer_summary(offer):
    return {
        "id": offer["id"], "title": offer.get("offerTitle") or "",
        "description": offer.get("description") or "",
        "quantity": offer["quantity"], "state": offer["offerState"],
        "price": (offer.get("pricePerUnitInUSD") or offer["pricePerUnit"])["amount"],
        "item": next((value["value"] for value in offer.get("tradeEnvironmentValues") or []
                      if value["name"] == "Brainrot"), ""),
        "editUrl": EDIT_URL + str(UUID(offer["id"])),
        "settings": settings_for(offer),
    }


def validate_edit(changes, before):
    if not isinstance(changes, dict) or not changes or not isinstance(before, dict):
        raise ValueError("Chưa có thay đổi để lưu.")
    if not changes.keys() <= set(EDIT_FIELDS) or changes.keys() != before.keys():
        raise ValueError("Dữ liệu chỉnh sửa không hợp lệ.")
    if "title" in changes:
        title = changes["title"]
        if not isinstance(title, str) or not 1 <= len(title.strip()) <= 160:
            raise ValueError("Tiêu đề cần từ 1 đến 160 ký tự.")
        changes["title"] = title.strip()
    if "description" in changes:
        description = changes["description"]
        if not isinstance(description, str) or len(description) > 2000:
            raise ValueError("Mô tả tối đa 2.000 ký tự.")
    if "quantity" in changes:
        quantity = changes["quantity"]
        if type(quantity) is not int or not 0 <= quantity <= 2147483647:
            raise ValueError("Số lượng phải là số nguyên từ 0 đến 2.147.483.647.")
    if "price" in changes:
        try:
            price = Decimal(str(changes["price"]))
            if not price.is_finite() or not 0 < price <= Decimal("999999999999"):
                raise ValueError
            if price != price.quantize(Decimal("0.01")):
                raise ValueError
            changes["price"] = float(price)
        except (InvalidOperation, ValueError):
            raise ValueError("Giá USD phải lớn hơn 0 và có tối đa hai chữ số thập phân.") from None


def content_payload(offer, changes, settings=None):
    settings = settings or {}
    try:
        details = {
            "offerTitle": changes.get("title", offer.get("offerTitle") or ""),
            "description": changes.get("description", offer.get("description") or ""),
            "mainOfferImage": offer["mainOfferImage"], "offerImages": offer["offerImages"],
            "guaranteedDeliveryTime": settings.get("deliveryTime", offer["guaranteedDeliveryTime"]),
            "pricing": {
                "quantity": changes.get("quantity", offer["quantity"]),
                "minQuantity": offer["minQuantity"] or 1,
                "volumeDiscounts": settings.get("discounts", offer["volumeDiscounts"]),
                "pricePerUnit": ({"amount": changes["price"], "currency": "USD"}
                                 if "price" in changes else offer["pricePerUnit"]),
            },
        }
        environments = offer["tradeEnvironmentValues"]
        if offer.get("offerAttributeIdValues") or offer.get("tradeEnvironmentAttributes"):
            raise ValueError("Có thuộc tính cũ hoặc thuộc tính riêng của danh mục.")
        attributes = merge_attributes(serialize_attributes(offer), settings)
        result = {"details": details, "augmentedGame": {
            "gameId": offer["gameId"], "category": offer["category"],
            "tradeEnvironmentId": settings.get("itemId", environments[-1]["id"] if environments else None),
            "offerAttributes": attributes,
        }}
        if details["guaranteedDeliveryTime"] in AUTOMATED:
            links = offer.get("robloxAccountLinkIds")
            if not links and offer.get("robloxAccountLinkId"):
                links = [offer["robloxAccountLinkId"]]
            if not isinstance(links, list) or not links:
                raise ValueError("Thiếu thông tin tài khoản giao tự động.")
            result["robloxAccountLinkIds"] = [str(UUID(link)) for link in links]
        return result
    except (AttributeError, KeyError, TypeError, ValueError) as error:
        raise ValueError("Không thể giữ đủ dữ liệu của offer. Hãy dùng nút Mở trên Eldorado.") from error


class Dashboard:
    def __init__(self, data_dir=ROOT):
        self.data_dir = data_dir
        self.credentials = None
        self.access = None
        self.deadline = 0
        self.lock = Lock()
        self.edit_lock = Lock()
        self.catalog_lock = Lock()
        self.catalog_cache = None
        self.catalog_deadline = 0
        self.job = {"running": False, "events": [], "error": ""}

    def connect(self, client_id, secret):
        with self.edit_lock, self.lock:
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

    def inventory_rows(self, token):
        page = 1
        while page <= 1000:
            query = urlencode({"gameId": 259, "category": "CustomItem", "pageSize": 50, "pageIndex": page})
            _, data = send(f"{OFFERS}?{query}", None, token, method="GET")
            yield from data["results"]
            if page >= data["totalPages"]:
                break
            page += 1

    def inventory(self):
        offers = {row["id"]: offer_summary(row) for row in self.inventory_rows(self.token())}
        return list(offers.values())

    def catalog(self):
        with self.catalog_lock:
            if time.monotonic() >= self.catalog_deadline:
                _, library = send(CATALOG, None, method="GET")
                _, attributes = send(CATALOG + "/attributes/offers?locale=EN", None, method="GET")
                self.catalog_cache = catalog_view(library, attributes)
                self.catalog_deadline = time.monotonic() + 300
            return self.catalog_cache

    def find_offer(self, offer_id, token):
        try:
            _, result = send(f"{OFFERS}/{offer_id}", None, token, method="GET")
        except HTTPError as error:
            if error.code not in {401, 403, 404, 405}:
                raise
            offer = next((row for row in self.inventory_rows(token) if row["id"] == offer_id), None)
        else:
            offer = result.get("offer", result)
        if (not offer or offer.get("id") != offer_id
                or str(offer.get("gameId")) != "259" or offer.get("category") != "CustomItem"):
            raise ValueError("Không tìm thấy offer Steal a Brainrot của tài khoản này.")
        return offer

    def edit_offer(self, offer_id, changes, before):
        offer_id = str(UUID(offer_id))
        validate_edit(changes, before)
        with self.edit_lock:
            token = self.token()
            offer = self.find_offer(offer_id, token)
            summary = offer_summary(offer)
            if any(summary[field] != value for field, value in before.items()):
                raise ValueError("Offer đã thay đổi trên Eldorado. Làm mới danh sách rồi sửa lại.")
            minimum = offer.get("minQuantity") or 1
            if "quantity" in changes and 0 < changes["quantity"] < minimum:
                raise ValueError(f"Số lượng phải là 0 hoặc ít nhất {minimum}.")
            path = f"{OFFERS}/{offer_id}"
            if {"title", "description", "settings"} & changes.keys():
                settings = validate_settings(changes["settings"], summary["settings"], self.catalog()) if "settings" in changes else {}
                _, updated = send(path, content_payload(offer, changes, settings), token, method="PUT")
                return offer_summary(updated.get("offer", updated))
            if "price" in changes:
                amount = {"amount": changes["price"], "currency": "USD"}
                _, updated = send(path + "/price", amount, token, method="PUT")
                summary["price"] = updated["amount"]
            if "quantity" in changes:
                try:
                    _, summary["quantity"] = send(path + "/quantity", changes["quantity"], token, method="PUT")
                except (OSError, HTTPError, ValueError) as error:
                    if "price" not in changes:
                        raise
                    raise ValueError("Đã lưu giá. Chưa xác nhận được số lượng mới, hãy làm mới để kiểm tra.") from error
            return summary

    def set_quantity(self, offer_id, quantity):
        if type(quantity) is not int or not 0 <= quantity <= 2147483647:
            raise ValueError("Số lượng phải là số nguyên từ 0 đến 2.147.483.647.")
        path = f"{OFFERS}/{UUID(offer_id)}/quantity"
        _, result = send(path, quantity, self.token(), method="PUT")
        return result

    def set_offer_state(self, offer_id, state):
        offer_id = str(UUID(offer_id))
        transitions = {"Paused": ("Active", "pause"), "Active": ("Paused", "resume")}
        if not isinstance(state, str) or state not in transitions:
            raise ValueError("Chỉ hỗ trợ Tạm dừng hoặc Bật bán.")
        expected, action = transitions[state]
        with self.edit_lock:
            token = self.token()
            current = offer_summary(self.find_offer(offer_id, token))
            if current["state"] == state:
                return current
            if current["state"] != expected:
                raise ValueError("Trạng thái offer đã thay đổi. Hãy làm mới danh sách.")
            send(f"{OFFERS}/{offer_id}/{action}", None, token)
            return offer_summary(self.find_offer(offer_id, token))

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
            publish(offers, self.data_dir / f"web-{account}.journal.jsonl", None,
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
    def log_message(self, format, *args):
        if sys.stderr is not None:
            super().log_message(format, *args)

    def respond(self, status, body, content_type, *, filename=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type if filename else f"{content_type}; charset=utf-8")
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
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
        request_url = urlsplit(self.path)
        path = request_url.path
        params = {key: values[-1] for key, values in parse_qs(request_url.query).items()}
        try:
            if self.command == "POST":
                if self.headers.get("Origin") != f"http://{self.server.host_header}":
                    self.json_response(403, {"error": "Nguồn yêu cầu không hợp lệ."})
                    return
                size = int(self.headers["Content-Length"])
                if path == "/api/offer-photo":
                    if self.headers.get_content_type() != "application/octet-stream":
                        raise ValueError("Dữ liệu ảnh không hợp lệ.")
                    if not 0 < size <= MAX_IMAGE_SIZE:
                        raise ValueError("Ảnh phải có dung lượng tối đa 10 MB.")
                    token = self.server.dashboard.token()
                    self.json_response(200, upload_offer_photo(self.rfile.read(size), token))
                    return
                if self.headers.get_content_type() != "application/json":
                    raise ValueError("Yêu cầu phải dùng JSON.")
                if not 0 < size <= 12_000_000:
                    raise ValueError("File quá lớn hoặc không có dữ liệu.")
                body = json.loads(self.rfile.read(size))
                self.json_response(200, self.action(path, body))
            elif path in ASSETS:
                filename, content_type = ASSETS[path]
                self.respond(200, (ROOT / "web" / filename).read_bytes(), content_type)
            elif path == "/api/inventory":
                self.json_response(200, self.server.dashboard.inventory())
            elif path == "/api/offer-catalog":
                self.json_response(200, self.server.dashboard.catalog())
            elif path == "/api/sales":
                token = self.server.dashboard.token()
                self.json_response(200, order_page(token, params.get("group", "Regular"),
                                                    params.get("state", ""), params.get("query", ""),
                                                    params.get("cursor", ""), params.get("ascending") == "1"))
            elif path == "/api/sales/overview":
                self.json_response(200, summarize_orders(self.server.dashboard.token()))
            elif path == "/api/sales/order":
                order = order_detail(self.server.dashboard.token(), params["id"])
                self.json_response(200, {"order": order, "reasons": REASONS})
            elif path == "/api/sales/invoice":
                invoice = invoice_file(self.server.dashboard.token(), params["from"], params["to"])
                self.respond(200, invoice, "application/pdf", filename="eldorado-invoice.pdf")
            elif path == "/api/status":
                dashboard = self.server.dashboard
                with dashboard.lock:
                    self.json_response(200, {"connected": bool(dashboard.credentials),
                                             **dashboard.job})
            else:
                self.json_response(404, {"error": "Không tìm thấy trang."})
        except HTTPError as error:
            detail = seller_error_message(error)
            self.json_response(502, {"error": f"Eldorado trả về HTTP {error.code}."
                                             + (f" {detail}" if detail else "")})
        except (ValueError, TypeError, csv.Error) as error:
            self.json_response(400, {"error": str(error)})
        except KeyError:
            self.json_response(502, {"error": "Thiếu trường dữ liệu trong yêu cầu hoặc phản hồi."})
        except PermissionError as error:
            self.json_response(403, {"error": str(error)})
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
        if path == "/api/edit-offer":
            return dashboard.edit_offer(body["id"], body["changes"], body["before"])
        if path == "/api/offer-state":
            return dashboard.set_offer_state(body["id"], body["state"])
        if path in {"/api/sales/deliver", "/api/sales/cancel"}:
            with dashboard.edit_lock:
                return update_order(dashboard.token(), body["id"], path.rsplit("/", 1)[1], body)
        if path in {"/api/preview", "/api/publish"}:
            offers = parse_batch(io.StringIO(body["csv"].lstrip("\ufeff"), newline=""))
            if path == "/api/publish":
                photos = body.get("photos", {})
                if not isinstance(photos, dict) or not photos.keys() <= offers.keys():
                    raise ValueError("Ảnh phải khớp SKU trong file CSV.")
                for sku, photo in photos.items():
                    if not isinstance(photo, dict) or set(photo) != set(IMAGE_FIELDS) or not all(
                        isinstance(value, str) and 0 < len(value) <= 512 and "/" not in value and "\\" not in value
                        for value in photo.values()
                    ):
                        raise ValueError(f"{sku}: Tham chiếu ảnh Eldorado không hợp lệ.")
                    payload, digest = offers[sku]
                    payload["details"]["mainOfferImage"] = photo
                    offers[sku] = (payload, sha256(encode(payload)).hexdigest())
                dashboard.start_batch(offers)
                return {"started": True}
            return [{"sku": sku, "title": payload["details"]["offerTitle"],
                     "quantity": payload["details"]["pricing"]["quantity"],
                     "price": payload["details"]["pricing"]["pricePerUnit"]["amount"],
                     "photoReady": has_offer_photo(payload)}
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
