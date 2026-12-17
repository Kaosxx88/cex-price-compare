"""Refresh stores-uk.js: every UK CeX store with its map position (for the postcode search)
and its ID (for links to the store's page on CeX).

The page can't read this list itself (CeX's store service doesn't allow cross-site browser
requests, i.e. no CORS), so it is saved into the page. Stores rarely open or close; run this now and then:

    python update-stores.py

Needs only Python 3 (no extra packages). Writes stores-uk.js next to this file.
"""
import json
import pathlib
import urllib.request

URL = "https://wss2.cex.uk.webuy.io/v3/stores"
# Says honestly who is asking (no browser disguise).
req = urllib.request.Request(URL, headers={
    "User-Agent": "cex-price-compare-bot (+https://github.com/kaosxx88/cex-price-compare)",
    "Accept": "application/json",
})
with urllib.request.urlopen(req, timeout=30) as r:
    data = json.load(r)["response"]["data"]
stores = data["stores"] if isinstance(data, dict) else data

out, ids = {}, {}
for s in stores:
    name, lat, lon = (s.get("storeName") or "").strip(), s.get("latitude"), s.get("longitude")
    if name and lat is not None and lon is not None:
        out[name] = [round(float(lat), 5), round(float(lon), 5)]
    if name and s.get("storeId") is not None:
        ids[name] = int(s["storeId"])  # uk.webuy.com/site/storeDetail?branchId=<id>

# Sanity check: an empty or changed answer from CeX must not wipe the saved list (~390 stores).
if len(out) < 300 or len(ids) < 300:
    raise SystemExit(f"Refusing to save: only {len(out)} locations / {len(ids)} IDs")

path = pathlib.Path(__file__).with_name("stores-uk.js")
path.write_text(
    "// UK CeX stores: map positions (postcode search) and IDs (store page links). Made by update-stores.py.\n"
    "const STORE_LOCATIONS = { uk: " + json.dumps(dict(sorted(out.items())), ensure_ascii=False, separators=(",", ":")) + " };\n"
    "const STORE_IDS = { uk: " + json.dumps(dict(sorted(ids.items())), ensure_ascii=False, separators=(",", ":")) + " };\n",
    encoding="utf-8",
    newline="\n",  # LF everywhere, so running it on Windows doesn't change every line
)
print(f"Saved {len(out)} store locations and {len(ids)} store IDs to {path.name}")
