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
