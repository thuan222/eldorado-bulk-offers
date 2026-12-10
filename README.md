# Eldorado Bulk Offers

Windows tool for publishing prepared Steal a Brainrot item offers through the Eldorado Seller API. Requires Python 3.10 or newer.

## Input

The publisher expects UTF-8 CSV with the headers `sku,payload_json`. Each row has a stable SKU and a complete JSON request for the Seller API item-offer endpoint.

The included `eldorado-sab-offers-sample.csv` documents the inventory fields from the Eldorado offer form. Automatic conversion from those fields is pending an official request example for writing mutation and income values. The publisher does not accept that sample directly.

## Usage

Preview a prepared CSV without connecting to Eldorado:

```powershell
python eldorado_batch.py offers.csv
```

Publish one offer to verify a prepared payload, then run again without the limit to publish the remaining offers:

```powershell
python eldorado_batch.py offers.csv --publish --limit 1
python eldorado_batch.py offers.csv --publish
```

The tool prompts for the Client ID and Client Secret. It can also read `ELDORADO_CLIENT_ID` and `ELDORADO_CLIENT_SECRET` from the process environment. Keep credentials outside Git.

Keep the journal with the CSV so successful rows can be skipped on later runs. If the outcome of a request is uncertain, check the offer in Eldorado before resubmitting it. Publishing writes to the live marketplace.

References: [Seller API overview](https://support.eldorado.gg/en/articles/16127288-how-the-seller-api-works) and [Seller API Swagger](https://www.eldorado.gg/swagger/seller/index.html).

## Web dashboard

From the repo folder, use Python 3.10 or newer on Windows:

```powershell
python eldorado_web.py --open
```

The dashboard listens on http://127.0.0.1:8765. It shows sample data until you connect through **Kết nối Seller API**. Credentials are held in memory for the lifetime of the local process.

- **Tồn kho** loads your Steal a Brainrot offers from Eldorado, with search and status filters.
- **Chỉnh offer** edits the USD price, total quantity, title and description of an existing offer. The dashboard checks for changes before saving. If an offer has delivery or attribute data the API cannot fully represent, use **Mở trên Eldorado** to edit it on the marketplace.
- **Tạm dừng** and **Bật bán** change the status of an individual offer. On GitHub Pages, the buttons update sample data only.
- **Đăng hàng loạt** previews a prepared `sku,payload_json` CSV and submits it only after confirmation. The dashboard displays per-row results and records them in a local journal.

The CSV described under Input still needs the appropriate Seller API JSON for mutation and income values before creating new offers.

In **Chỉnh offer**, expand **Chi tiết vật phẩm và giao hàng** to edit the Steal a Brainrot item, rarity, traits, mutation, income range and exact income, in-game delivery time, and quantity discounts. The dashboard loads the current options from Eldorado's game catalog. Use **Mở trên Eldorado** to replace photos or switch delivery method.

## GitHub Pages preview

[Open the dashboard preview](https://thuan222.github.io/eldorado-bulk-offers/) without running a local server. You can edit sample offers and preview a prepared CSV entirely in the browser. The live Seller API connection and publishing require the Python dashboard described above. Never enter a Client Secret into the public preview.

To pause or resume several offers, select their checkboxes and use **Tạm dừng đã chọn** or **Bật bán đã chọn**. The header checkbox covers the current filtered list. Existing selections stay selected when you change the filter, and the toolbar shows how many are outside the current view.

Steal a Brainrot offers require an image in Eldorado's listing form. A preview now flags rows without a main image. Include Eldorado-hosted image references in `details.mainOfferImage` before publishing. The Seller API guide excludes photo uploads. Rejected rows display the details returned by Eldorado when available.

In the local dashboard, preview the CSV and use each row's **Ảnh chính** picker to assign a JPEG, PNG or HEIC up to 10 MB. Click **Tải ảnh đã chọn** to send the files using the marketplace form's upload route. If Eldorado accepts the connected Seller API token for that route, the resulting image references are attached to the matching SKU at publish time. Eldorado does not document image uploads as a Seller API capability, so a permission rejection must be handled on the Eldorado website.

## Eldorado Desk for Windows

Open the standalone Eldorado Desk executable, or run the source version with Python 3.10+ and Microsoft Edge WebView2:

```powershell
python -m pip install pywebview
python eldorado_desktop.py
```

The Windows window starts its own server on a local loopback address. It uses the same offer and CSV controls as the browser dashboard, plus seller orders, 30-day statistics, and invoice requests. Credentials are held in memory for the running app. The wallet link opens Eldorado for balance and withdrawals. Real orders are changed only when a seller submits a confirmed action from an authenticated session.
