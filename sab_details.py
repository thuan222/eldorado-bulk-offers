"""Steal a Brainrot attributes and validation against Eldorado's catalog."""

import math
import re


TRAITS = "sab-traits-multi"
RANGE = "steal-a-brainrot-ms"
INCOME = "steal-a-brainrot-ms-numeric"
MUTATION = "steal-a-brainrot-mutations"
DELIVERY = {
    "Minute20": "20 phút", "Hour1": "1 giờ", "Hour2": "2 giờ",
    "Hour3": "3 giờ", "Hour5": "5 giờ", "Hour8": "8 giờ",
    "Hour12": "12 giờ", "Day1": "1 ngày", "Day2": "2 ngày",
    "Day3": "3 ngày", "Day5": "5 ngày", "Day7": "7 ngày",
}
AUTOMATED = {"Automated", "Instant"}
FACTORS = {"K/s": 1000, "M/s": 1000000, "B/s": 1000000000}
FIELDS = {"itemId", "traits", "mutation", "incomeRange", "incomeValue", "deliveryTime", "discounts"}


def leaf_options(nodes, path=()):
    for node in nodes:
        if node.get("isHidden"):
            continue
        labels = (*path, node["value"])
        children = node.get("childTradeEnvironments") or []
        if children:
            yield from leaf_options(children, labels)
        else:
            yield {"id": node["id"], "path": list(labels)}


def catalog_view(library, attributes):
    metadata = {attribute["id"]: attribute for attribute in attributes}
    options = {
        name: [{"id": entry["id"], "name": entry["name"]}
               for entry in metadata[key]["selectValues"]]
        for name, key in (("traits", TRAITS), ("incomeRange", RANGE), ("mutation", MUTATION))
    }
    numeric = metadata[INCOME]
    return {**options, "items": list(leaf_options(library["tradeEnvironments"])),
            "incomeMax": numeric["maxValue"], "delivery": DELIVERY}


def serialize_attributes(offer):
    attrs = {}
    for value in offer.get("attributes") or []:
        key = value["id"]
        if key in attrs:
            raise ValueError("Thuộc tính trùng ID.")
        if value["type"] == "Select":
            selected = [option["id"] if isinstance(option, dict) else option
                        for option in value["values"]]
            if not all(isinstance(option, str) for option in selected):
                raise ValueError("Giá trị thuộc tính không hợp lệ.")
            attrs[key] = {"id": key, "type": "Select", "values": selected}
        elif (value["type"] == "Numeric" and type(value.get("value")) in (int, float)
              and math.isfinite(value["value"])):
            attrs[key] = {"id": key, "type": "Numeric", "value": value["value"]}
        else:
            raise ValueError("Có loại thuộc tính chưa hỗ trợ.")
    return attrs


def settings_for(offer):
    environments = offer.get("tradeEnvironmentValues") or []
    # Offers with other attribute types still need to open for price and stock edits.
    attributes = {value["id"]: value for value in offer.get("attributes") or []}

    def choices(key):
        return sorted(option["id"] if isinstance(option, dict) else option
                      for option in attributes.get(key, {}).get("values") or [])

    return {
        "itemId": environments[-1]["id"] if environments else "",
        "traits": choices(TRAITS),
        "mutation": next(iter(choices(MUTATION)), ""),
        "incomeRange": next(iter(choices(RANGE)), ""),
        "incomeValue": attributes.get(INCOME, {}).get("value"),
        "deliveryTime": offer.get("guaranteedDeliveryTime") or "",
        "discounts": [{"quantity": discount["quantity"], "percentage": discount["percentage"]}
                      for discount in offer.get("volumeDiscounts") or []],
    }


def validate_settings(changes, current, catalog):
    if not isinstance(changes, dict) or set(changes) != FIELDS:
        raise ValueError("Thông tin vật phẩm không hợp lệ.")
    edits = {key: value for key, value in changes.items() if value != current[key]}
    for field, options in (("itemId", "items"), ("mutation", "mutation"), ("incomeRange", "incomeRange")):
        if field in edits and edits[field] not in {value["id"] for value in catalog[options]}:
            raise ValueError("Chọn vật phẩm, Mutation và khoảng M/s từ danh mục Eldorado.")
    if "traits" in edits:
        values = edits["traits"]
        allowed = {value["id"] for value in catalog["traits"]}
        if (not isinstance(values, list) or not all(isinstance(value, str) and value in allowed for value in values)
                or len(values) != len(set(values))):
            raise ValueError("Traits phải là các giá trị khác nhau trong danh mục.")
    if {"incomeValue", "incomeRange"} & edits.keys():
        value = changes["incomeValue"]
        if type(value) is not int or not 0 <= value <= catalog["incomeMax"]:
            raise ValueError("Nhập giá trị M/s hợp lệ.")
        ranges = {entry["id"]: entry["name"] for entry in catalog["incomeRange"]}
        if not income_matches(value, ranges.get(changes["incomeRange"], "")):
            raise ValueError("Giá trị M/s phải nằm trong khoảng đã chọn.")
    if "deliveryTime" in edits and (current["deliveryTime"] in AUTOMATED or edits["deliveryTime"] not in DELIVERY):
        raise ValueError("Hãy đổi chế độ giao tự động trực tiếp trên Eldorado.")
    if "discounts" in edits:
        discounts = edits["discounts"]
        if not isinstance(discounts, list) or any(
            not isinstance(row, dict) or set(row) != {"quantity", "percentage"}
            or type(row["quantity"]) is not int or not 1 <= row["quantity"] <= 2147483647
            or type(row["percentage"]) is not int or not 1 <= row["percentage"] <= 99
            for row in discounts
        ):
            raise ValueError("Chiết khấu cần số lượng nguyên dương và mức giảm 1–99%.")
        if len({row["quantity"] for row in discounts}) != len(discounts):
            raise ValueError("Mỗi mốc số lượng chỉ được có một mức chiết khấu.")
        edits["discounts"] = sorted(discounts, key=lambda row: row["quantity"])
    return edits


def income_matches(value, label):
    if label == "0":
        return value == 0
    match = re.fullmatch(r"([\d.]+)(?:-([\d.]+)|\+) ([KMB]/s)", label)
    if not match:
        return False
    lower, upper, unit = match.groups()
    factor = FACTORS[unit]
    # The dropdown displays rounded upper bounds such as 4.99 B/s.
    return value >= round(float(lower) * factor) and (not upper or value < round((float(upper) + .01) * factor))


def merge_attributes(attrs, settings):
    for name, key in (("traits", TRAITS), ("mutation", MUTATION), ("incomeRange", RANGE)):
        if name in settings:
            values = settings[name] if name == "traits" else [settings[name]]
            attrs[key] = {"id": key, "type": "Select", "values": values}
    if "incomeValue" in settings:
        attrs[INCOME] = {"id": INCOME, "type": "Numeric", "value": settings["incomeValue"]}
    return list(attrs.values())
