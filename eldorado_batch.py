"""Publish prepared Steal a Brainrot offer payloads from a UTF-8 CSV."""

import argparse
import csv
import getpass
import hashlib
import json
import os
from pathlib import Path
import sys
import time
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener


BASE = "https://www.eldorado.gg"
TOKEN = "/api/authentication/seller/token"
OFFERS = "/api/v1/item-management/me/offers"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        return None


def send(path, body, token=None, *, method="POST"):
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if token:
        headers.update({"Authorization": f"Bearer {token}", "swagger": "Swager request"})
    data = None if body is None else encode(body)
    request = Request(BASE + path, data=data, headers=headers, method=method)
    with build_opener(NoRedirect()).open(request, timeout=30) as response:
        content = response.read()
        return response.status, json.loads(content) if content.strip() else None


def encode(value):
    return json.dumps(
        value, sort_keys=True, ensure_ascii=False, allow_nan=False
    ).encode("utf-8")


def has_offer_photo(payload):
    image = payload["details"].get("mainOfferImage")
    return isinstance(image, dict) and any(
        isinstance(image.get(key), str) and image[key].strip()
        for key in ("smallImage", "largeImage", "originalSizeImage")
    )


def seller_error_message(error):
    try:
        body = json.loads(error.read(16384))
    except (OSError, UnicodeError, ValueError):
        return ""
    if not isinstance(body, dict):
        return ""
    messages = []
    for key in ("messages", "errors", "message", "detail", "title"):
        value = body.get(key)
        if isinstance(value, dict):
            messages.extend(f"{field}: {message}" for field, group in value.items()
                            for message in (group if isinstance(group, list) else [group])
                            if isinstance(message, str))
        else:
            messages.extend(message for message in (value if isinstance(value, list) else [value])
                            if isinstance(message, str))
    return " ".join(" ".join(dict.fromkeys(messages)).split())[:480]


def read_batch(path):
    with path.open(encoding="utf-8-sig", newline="") as source:
        return parse_batch(source)


def parse_batch(source):
    csv.field_size_limit(2_000_000)
    offers = {}
    fingerprints = set()
    if source:
        rows = csv.DictReader(source, strict=True)
        if not rows.fieldnames or sorted(rows.fieldnames) != ["payload_json", "sku"]:
            raise ValueError("CSV must have exactly these headers: sku,payload_json")
        for row in rows:
            sku = (row["sku"] or "").strip()
            try:
                if None in row or not sku or sku in offers:
                    raise ValueError("missing or duplicate SKU, or unexpected columns")
                payload = json.loads(row["payload_json"] or "")
                game = payload["augmentedGame"]
                details = payload["details"]
                pricing = details["pricing"]
                price = pricing["pricePerUnit"]
                title = details["offerTitle"]
                if game["gameId"] != "259" or game["category"] != "CustomItem":
                    raise ValueError("expected Steal a Brainrot (259 / CustomItem)")
                if not game.get("tradeEnvironmentId"):
                    raise ValueError("missing tradeEnvironmentId")
                if not isinstance(title, str) or not 1 <= len(title.strip()) <= 160:
                    raise ValueError("title must contain 1 to 160 characters")
                if (
                    type(pricing["quantity"]) is not int
                    or type(pricing["minQuantity"]) is not int
                    or not 1 <= pricing["minQuantity"] <= pricing["quantity"] <= 2147483647
                ):
                    raise ValueError("invalid quantity or minimum quantity")
                if (
                    price["currency"] != "USD"
                    or type(price["amount"]) not in (float, int)
                    or not price["amount"] > 0
                ):
                    raise ValueError("price must be positive and in USD")
                digest = hashlib.sha256(encode(payload)).hexdigest()
                if digest in fingerprints:
                    raise ValueError("identical offer payload appears more than once")
            except (KeyError, TypeError, ValueError) as error:
                raise ValueError(f"Line {rows.line_num}: {error}") from error
            fingerprints.add(digest)
            offers[sku] = (payload, digest)
    if not offers:
        raise ValueError("CSV has no offers")
    return offers


def record(file, sku, digest, status, report, **extra):
    line = {"sku": sku, "sha256": digest, "status": status, **extra}
    file.write(json.dumps(line, ensure_ascii=False) + "\n")
    file.flush()
    os.fsync(file.fileno())
    print(f"{sku}: {status}", flush=True)
    if report:
        report(line)


def publish(offers, journal, limit, *, credentials=None, report=None):
    from msvcrt import LK_NBLCK, locking

    with journal.open("a+", encoding="utf-8", newline="\n") as log:
        # Hold a Windows file lock for the full run, including API requests.
        log.seek(0)
        locking(log.fileno(), LK_NBLCK, 1)
        previous = {event["sku"]: event for event in map(json.loads, log)}
        used_payloads = {
            event["sha256"]: sku for sku, event in previous.items()
            if event["status"] in {"sending", "uncertain", "created"}
        }
        pending = []
        for sku, (payload, digest) in offers.items():
            event = previous.get(sku)
            if digest in used_payloads and used_payloads[digest] != sku:
                raise ValueError(f"{sku}: this payload is already recorded as {used_payloads[digest]}")
            if event and event["status"] in {"sending", "uncertain"}:
                raise ValueError(f"{sku}: check this offer in Eldorado before resuming")
            if event and event["status"] == "created":
                if event["sha256"] != digest:
                    raise ValueError(f"{sku}: previously published SKU has different data")
                print(f"{sku}: skipped (already created)")
                if report:
                    report({**event, "status": "skipped"})
                continue
            pending.append((sku, payload, digest))
        if not pending:
            return
        missing = [sku for sku, payload, _ in pending if not has_offer_photo(payload)]
        if missing:
            suffix = f" và {len(missing) - 3} offer khác" if len(missing) > 3 else ""
            raise ValueError(f"Thiếu ảnh chính Eldorado cho {', '.join(missing[:3])}{suffix}.")
        if credentials is None:
            client_id = os.environ.get("ELDORADO_CLIENT_ID") or input("Client ID: ").strip()
            secret = os.environ.get("ELDORADO_CLIENT_SECRET") or getpass.getpass("Client secret: ")
        else:
            client_id, secret = credentials
        token = None
        deadline = 0
        for sku, payload, digest in pending[:limit]:
            if time.monotonic() >= deadline:
                _, credentials = send(TOKEN, {"clientId": client_id, "clientSecret": secret})
                token = credentials["accessToken"]
                deadline = time.monotonic() + max(0, int(credentials["expiresIn"]) - 30)
            record(log, sku, digest, "sending", report)
            try:
                status, result = send(OFFERS, payload, token)
                if status != 201 or not result.get("id"):
                    raise ValueError("response did not confirm the new offer ID")
            except HTTPError as error:
                detail = seller_error_message(error)
                if error.code in {400, 401, 403, 404, 405, 409, 413, 415, 422, 429}:
                    record(log, sku, digest, "rejected", report, http=error.code, detail=detail)
                    suffix = f" — {detail}" if detail else ""
                    raise ValueError(f"{sku}: Eldorado trả về HTTP {error.code}{suffix}") from error
                record(log, sku, digest, "uncertain", report, http=error.code, detail=detail)
                raise ValueError(f"{sku}: HTTP {error.code}; verify in Eldorado") from error
            except (OSError, ValueError, AttributeError) as error:
                record(log, sku, digest, "uncertain", report)
                raise ValueError(f"{sku}: creation unconfirmed; verify in Eldorado") from error
            record(log, sku, digest, "created", report, offer_id=result["id"])
            time.sleep(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--publish", action="store_true", help="Create live offers")
    parser.add_argument("--limit", type=int, help="Limit new offers in this run")
    parser.add_argument("--journal", type=Path, help="Keep the same journal when resuming")
    args = parser.parse_args()
    if args.limit is not None and args.limit < 1:
        parser.error("--limit must be positive")
    journal = args.journal or args.csv.with_suffix(".journal.jsonl")
    if journal.resolve() == args.csv.resolve():
        parser.error("journal and input CSV must be different files")
    try:
        offers = read_batch(args.csv)
        for sku, (payload, _) in offers.items():
            details = payload["details"]
            pricing = details["pricing"]
            print(f"{sku}: {details['offerTitle']} | {pricing['quantity']} units | "
                  f"USD {pricing['pricePerUnit']['amount']}")
        if args.publish:
            publish(offers, journal, args.limit)
        else:
            print(f"Preview: {len(offers)} offers, no API calls made.")
    except (OSError, ValueError, KeyError, TypeError, csv.Error) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
