"""Upload offer photos through Eldorado's marketplace image route."""

import json
from urllib.error import HTTPError
from urllib.request import Request, build_opener
from uuid import uuid4

from eldorado_batch import BASE, NoRedirect, seller_error_message


MAX_IMAGE_SIZE = 10 * 1024 * 1024
IMAGE_FIELDS = ("smallImage", "largeImage", "originalSizeImage")


def image_format(content):
    if content.startswith(b"\xff\xd8\xff"):
        return "jpg", "image/jpeg"
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png", "image/png"
    if content[4:8] == b"ftyp" and any(
        brand in (b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1")
        for brand in (content[index:index+4] for index in range(8, min(len(content), 48), 4))
    ):
        return "heic", "image/heic"
    raise ValueError("Chọn ảnh JPEG, PNG hoặc HEIC.")


def upload_offer_photo(content, token):
    if not 0 < len(content) <= MAX_IMAGE_SIZE:
        raise ValueError("Ảnh phải có dung lượng tối đa 10 MB.")
    extension, mime = image_format(content)
    boundary = uuid4().hex
    header = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; "
              f"filename=\"offer.{extension}\"\r\nContent-Type: {mime}\r\n\r\n").encode("ascii")
    body = header + content + f"\r\n--{boundary}--\r\n".encode("ascii")
    request = Request(BASE + "/api/files/me/Offer", data=body, method="POST", headers={
        "Authorization": f"Bearer {token}", "Accept": "application/json",
        "Content-Type": f"multipart/form-data; boundary={boundary}",
    })
    try:
        with build_opener(NoRedirect()).open(request, timeout=30) as response:
            payload = json.load(response)
    except HTTPError as error:
        if error.code in {401, 403}:
            raise PermissionError("Eldorado từ chối quyền tải ảnh của Seller API. (HTTP "
                                  f"{error.code})") from error
        detail = seller_error_message(error)
        raise ValueError(f"Eldorado trả về HTTP {error.code}" + (f" — {detail}" if detail else ".")) from error
    paths = payload.get("localPaths") if isinstance(payload, dict) else None
    if not isinstance(paths, list) or len(paths) < 3 or not all(
        isinstance(path, str) and path.startswith("/offerimages/") and len(path) > len("/offerimages/")
        for path in paths[:3]
    ):
        raise ValueError("Eldorado chưa trả về đủ tham chiếu ảnh. Offer chưa được đăng.")
    return dict(zip(IMAGE_FIELDS, (path.removeprefix("/offerimages/") for path in paths[:3])))
