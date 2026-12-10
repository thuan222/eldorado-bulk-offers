"""Seller order data, workflow actions, analytics, and invoice downloads."""

from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
import json
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener
from uuid import UUID

from eldorado_batch import BASE, NoRedirect, send


ORDERS = "/api/v1/orders/me"
STATES = {"Paid", "Disputed", "Delivered", "Received", "Completed", "Canceled", "PendingReview"}
REASONS = {
    "Mutual_Agreement": "Hai bên đồng ý", "Failed_To_Meet_Timeline": "Không kịp thời hạn",
    "Out_Of_Stock": "Hết hàng", "Buyer_Does_Not_Need_It_Anymore": "Khách không còn nhu cầu",
    "Buyer_Did_Not_Respond": "Khách không phản hồi", "Other": "Lý do khác",
}
LOCAL_ZONE = timezone(timedelta(hours=7))


def order_view(raw, detail=False):
    offer = raw.get("orderOfferDetails") or {}
    state = raw.get("state") or {}
    payment = (raw.get("sellerPayments") or {}).get("sellerFees")
    buyer = (raw.get("buyerInfo") or {}).get("user") or {}
    result = {
        "id": str(UUID(raw["id"])), "title": offer.get("offerTitle") or "Đơn hàng",
        "category": offer.get("category"), "categoryTitle": offer.get("gameCategoryTitle"),
        "buyer": raw.get("buyerUsername") or buyer.get("username"),
        "created": raw.get("createdDate"), "changed": state.get("createdDate"),
        "state": state.get("state"), "quantity": raw.get("purchaseQuantity"),
        "total": raw.get("totalPrice"),
        "disputed": bool(raw.get("latestDispute") or raw.get("dispute")
                         or state.get("state") in {"Disputed", "DeliveredDisputed"}),
    }
    if detail:
        result.update(description=offer.get("description"), fee=payment,
                      deliveryDue=raw.get("guaranteedDeliveryDate"),
                      historical=bool(raw.get("isHistorical")),
                      timeline=[{"state": entry.get("state"), "date": entry.get("createdDate")}
                                for entry in raw.get("stateLogs") or []])
    return result


def order_page(token, group="Regular", state="", query="", cursor="", ascending=False):
    if group not in {"Regular", "Historical"} or (state and state not in STATES):
        raise ValueError("Bộ lọc đơn hàng không hợp lệ.")
    params = {
        "displayFilter": "DisplaySellingOrders", "orderGroup": group,
        "pageSize": 50, "isAscendingDateOrder": str(ascending).lower(),
    }
    if state:
        params["orderState"] = state
    if query:
        params["query"] = query[:250]
    if cursor:
        params.update(cursorValue=cursor, pageDirection="Next")
    _, payload = send(f"{ORDERS}/seller/orders?{urlencode(params)}", None, token, method="GET")
    return {"orders": [order_view(row) for row in payload.get("results") or []],
            "next": payload.get("nextPageCursor")}


def order_detail(token, order_id):
    order_id = str(UUID(order_id))
    _, payload = send(f"{ORDERS}/{order_id}", None, token, method="GET")
    return order_view(payload, detail=True)


def update_order(token, order_id, action, body):
    order_id = str(UUID(order_id))
    current = order_detail(token, order_id)
    if current["historical"] or current["state"] != "Paid":
        raise ValueError("Chỉ có thể xử lý đơn đang chờ giao. Hãy tải lại chi tiết.")
    if action == "deliver" and body.get("confirmed") is True:
        send(f"{ORDERS}/{order_id}/deliver", None, token, method="PUT")
    elif action == "cancel" and body.get("confirmed") is True:
        reason = body.get("reason")
        if not isinstance(reason, str) or reason not in REASONS:
            raise ValueError("Chọn lý do hủy đơn.")
        message = body.get("message") or ""
        if not isinstance(message, str) or len(message) > 500:
            raise ValueError("Ghi chú hủy tối đa 500 ký tự.")
        send(f"{ORDERS}/{order_id}/cancel", {"reason": reason, "message": message}, token)
    else:
        raise ValueError("Xác nhận thao tác trên đơn trước khi gửi.")
    return order_detail(token, order_id)


def summarize_orders(token, now=None):
    today = (now or datetime.now(LOCAL_ZONE)).astimezone(LOCAL_ZONE).date()
    first = today - timedelta(days=29)
    daily = {(first + timedelta(days=i)).isoformat(): 0 for i in range(30)}
    revenue = defaultdict(Decimal)
    counts = {"orders": 0, "completed": 0, "canceled": 0, "disputed": 0}
    cursor = ""
    seen = set()
    seen_orders = set()
    while True:
        page = order_page(token, cursor=cursor)
        outside_period = False
        for order in page["orders"]:
            if not order["created"] or order["id"] in seen_orders:
                continue
            seen_orders.add(order["id"])
            created = datetime.fromisoformat(order["created"].replace("Z", "+00:00"))
            day = created.astimezone(LOCAL_ZONE).date()
            if day < first:
                outside_period = True
                continue
            if day > today:
                continue
            counts["orders"] += 1
            counts["disputed"] += bool(order["disputed"])
            counts["canceled"] += order["state"] == "Canceled"
            if order["state"] == "Completed":
                counts["completed"] += 1
                daily[day.isoformat()] += 1
                amount = order["total"]
                if amount and amount.get("currency") and amount.get("amount") is not None:
                    revenue[amount["currency"]] += Decimal(str(amount["amount"]))
        cursor = page["next"]
        if outside_period or not cursor:
            break
        if cursor in seen:
            raise ValueError("Eldorado trả về phân trang lặp. Hãy thử tải lại.")
        seen.add(cursor)
    return {**counts, "daily": daily, "revenue": {key: str(value) for key, value in revenue.items()}}


def invoice_file(token, from_text, to_text):
    start, finish = date.fromisoformat(from_text), date.fromisoformat(to_text)
    if start > finish:
        raise ValueError("Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.")
    params = {
        "fromDate": datetime.combine(start, time.min, LOCAL_ZONE).astimezone(timezone.utc).isoformat(),
        "untilDate": datetime.combine(finish, time.max, LOCAL_ZONE).astimezone(timezone.utc).isoformat(),
    }
    request = Request(BASE + f"{ORDERS}/invoice/generate?{urlencode(params)}",
                      headers={"Authorization": f"Bearer {token}", "swagger": "Swager request"})
    with build_opener(NoRedirect()).open(request, timeout=40) as response:
        content = response.read(25_000_001)
    if len(content) > 25_000_000:
        raise ValueError("Tệp hóa đơn lớn hơn 25 MB.")
    if content.startswith(b"%PDF-"):
        return content
    try:
        payload = json.loads(content)
    except (ValueError, UnicodeError):
        payload = None
    if isinstance(payload, dict) and payload.get("message"):
        raise ValueError(str(payload["message"])[:300])
    if isinstance(payload, str) and urlsplit(payload).scheme == "https":
        raise ValueError("Eldorado trả hóa đơn bằng liên kết riêng. Dùng nút hóa đơn trên trang Sales.")
    raise ValueError("Eldorado chưa trả về hóa đơn PDF cho khoảng ngày đã chọn.")
