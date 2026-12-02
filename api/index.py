import os
import base64
import requests
import json
from http.server import BaseHTTPRequestHandler
from supabase import create_client

# Environment Variables — reuses the same names as the rest of the app
# (EBAY_APP_ID/EBAY_CERT_ID instead of EBAY_CLIENT_ID/SECRET, SUPABASE_SERVICE_KEY
# instead of SUPABASE_KEY) so no new secrets need to be added in Vercel.
EBAY_CLIENT_ID = os.environ.get("EBAY_APP_ID")
EBAY_CLIENT_SECRET = os.environ.get("EBAY_CERT_ID")
SUPABASE_URL = os.environ.get("SUPABASE_URL") or os.environ.get("NEXT_PUBLIC_SUPABASE_URL")
SUPABASE_KEY = os.environ.get("SUPABASE_SERVICE_KEY")
DISCORD_WEBHOOK_URL = os.environ.get("DISCORD_WEBHOOK_URL")
CRON_SECRET = os.environ.get("CRON_SECRET")


def get_ebay_token():
    auth_str = f"{EBAY_CLIENT_ID}:{EBAY_CLIENT_SECRET}"
    b64_auth = base64.b64encode(auth_str.encode()).decode()

    url = "https://api.ebay.com/identity/v1/oauth2/token"
    headers = {
        "Content-Type": "application/x-www-form-urlencoded",
        "Authorization": f"Basic {b64_auth}"
    }
    data = {
        "grant_type": "client_credentials",
        "scope": "https://api.ebay.com/oauth/api_scope"
    }
    res = requests.post(url, headers=headers, data=data)
    return res.json().get("access_token")


def get_active_queries(supabase):
    """Search queries + price caps now live in the search_queries table,
    editable from the Watchlist page, instead of being hardcoded here."""
    res = supabase.table("search_queries").select("query, max_price").eq("active", True).execute()
    return res.data or []


def search_ebay(token, query, max_price):
    url = "https://api.ebay.com/buy/browse/v1/item_summary/search"

    headers = {
        "Authorization": f"Bearer {token}",
        "X-EBAY-C-MARKETPLACE-ID": "EBAY-US"
    }

    # Params dict so requests properly URL-encodes spaces, commas, and brackets.
    params = {
        "q": query,
        "sort": "newlyListed",
        "limit": 5,
        "filter": f"buyingOptions:{{FIXED_PRICE}},price:[..{max_price}],priceCurrency:USD"
    }

    res = requests.get(url, headers=headers, params=params)
    if res.status_code == 200:
        return res.json().get("itemSummaries", [])
    return []


def send_discord_alert(title, price, url, image_url):
    embed = {
        "title": f"🚨 NEW CARD ALERT: {title}",
        "url": url,
        "color": 3066993,
        "fields": [
            {"name": "Price", "value": f"${price}", "inline": True}
        ],
        "thumbnail": {"url": image_url}
    }
    requests.post(DISCORD_WEBHOOK_URL, json={"embeds": [embed]})


SEEN_LOOKUP_CHUNK = 100  # max item_ids per `in (...)` lookup


def chunked(seq, size):
    """Yield successive lists of at most `size` items."""
    for i in range(0, len(seq), size):
        yield seq[i:i + size]


def dedupe_items(items):
    """Drop items with no itemId and repeated itemIds, keeping first-seen order."""
    unique = []
    seen_ids = set()
    for item in items:
        item_id = item.get("itemId")
        if not item_id or item_id in seen_ids:
            continue
        seen_ids.add(item_id)
        unique.append(item)
    return unique


def find_new_items(supabase, items, seen_this_run):
    """Return the items whose itemId is not in `seen_items` yet.

    One `in_` lookup per chunk of 100 ids instead of one query per item.
    `seen_this_run` is a set of ids already handled earlier in this run (e.g. the
    same listing matched by two search queries); it is updated with the new ids.
    """
    candidates = [i for i in dedupe_items(items) if i["itemId"] not in seen_this_run]
    if not candidates:
        return []

    existing = set()
    ids = [i["itemId"] for i in candidates]
    for id_chunk in chunked(ids, SEEN_LOOKUP_CHUNK):
        res = supabase.table("seen_items").select("item_id").in_("item_id", id_chunk).execute()
        existing.update(row["item_id"] for row in (res.data or []))

    new_items = [i for i in candidates if i["itemId"] not in existing]
    # Anything we looked at is now "seen" for the rest of this run, new or not.
    seen_this_run.update(ids)
    return new_items


def record_new_items(supabase, new_items):
    """Insert new items into `seen_items` in one call. Returns the items that were recorded.

    If the batch insert fails (e.g. a concurrent run inserted one of the ids first),
    fall back to row-by-row inserts and skip only the rows that fail, so no item is
    alerted without being recorded and a duplicate never gets a second alert.
    """
    if not new_items:
        return []
    rows = [
        {
            "item_id": i["itemId"],
            "title": i.get("title"),
            "price": str(i.get("price", {}).get("value", "N/A")),
        }
        for i in new_items
    ]
    try:
        supabase.table("seen_items").insert(rows).execute()
        return list(new_items)
    except Exception:
        recorded = []
        for item, row in zip(new_items, rows):
            try:
                supabase.table("seen_items").insert(row).execute()
                recorded.append(item)
            except Exception:
                continue
        return recorded


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        # Guard against public/unauthenticated triggering — this endpoint spends
        # eBay API calls and inserts rows on every hit. Vercel Cron automatically
        # sends "Authorization: Bearer $CRON_SECRET" when CRON_SECRET is set.
        if CRON_SECRET:
            auth_header = self.headers.get("Authorization")
            if auth_header != f"Bearer {CRON_SECRET}":
                self.send_response(401)
                self.send_header('Content-type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({"error": "Unauthorized"}).encode('utf-8'))
                return

        supabase = create_client(SUPABASE_URL, SUPABASE_KEY)
        token = get_ebay_token()
        alerts_sent = 0

        seen_this_run = set()
        for target in get_active_queries(supabase):
            items = search_ebay(token, target["query"], target["max_price"])

            # One lookup for the whole result set, one insert for the new ones.
            new_items = find_new_items(supabase, items, seen_this_run)
            for item in record_new_items(supabase, new_items):
                price = item.get("price", {}).get("value", "N/A")
                item_url = item.get("itemWebUrl")
                image_url = item.get("image", {}).get("imageUrl", "")
                send_discord_alert(item.get("title"), price, item_url, image_url)
                alerts_sent += 1

        self.send_response(200)
        self.send_header('Content-type', 'application/json')
        self.end_headers()
        response_body = json.dumps({"status": "success", "new_alerts": alerts_sent})
        self.wfile.write(response_body.encode('utf-8'))
