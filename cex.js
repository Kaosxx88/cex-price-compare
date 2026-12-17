// Talks to CeX's search (Algolia, via CeX's own gateway) straight from the browser.
// No server: CeX's search answers any website (CORS "*"), so this works from GitHub Pages.

const ALGOLIA_URL = "https://search.webuy.io/1/indexes/*/queries";
const BASE_FILTER = "boxVisibilityOnWeb=1 AND boxSaleAllowed=1 AND sellPrice > 0";
const IN_STOCK_FILTER = "(inStockStore=1 OR inStockOnline=1) AND (collectionQuantity>0 OR ecomQuantity>0)";
const FACETS = { superCatFriendlyName: "super_category", categoryFriendlyName: "category" };
// Grade/spec filters. CeX only fills the ones that apply (phones: Grade, Capacity, Network; consoles: Condition, Storage, Edition).
const SPEC_FACETS = [
  ["Grade", "Grade"], ["Condition", "Condition"], ["Capacity", "Capacity"], ["Storage", "Storage"],
  ["Network", "Network"], ["Main Colour", "Colour"], ["Edition", "Edition"],
];
const SORTS = { price: "sell_price", cash: "trade_in_cash", voucher: "trade_in_voucher", name: "name" };
// CeX keeps sorted copies of its index for these; voucher has none, so it sorts the page only.
const SORT_INDEXES = {
  price: "_price_asc", "-price": "_price_desc",
  cash: "_cash_price_asc", "-cash": "_cash_price_desc",
  name: "_box_name_asc", "-name": "_box_name_desc",
};
const STATIC_HOST = "https://uk.static.webuy.com";

// CeX countries with a search catalogue (checked 16 Dec 2026; the Netherlands and the US have none).
// Spain, Portugal, Poland, Italy and Mexico name their grade/spec fields in their own language,
// so the Grade/Capacity/... filters only appear for the English-language ones.
const COUNTRIES = {
  uk: { name: "United Kingdom", currency: "GBP" },
  ie: { name: "Ireland", currency: "EUR" },
  es: { name: "Spain", currency: "EUR" },
  pt: { name: "Portugal", currency: "EUR" },
  it: { name: "Italy", currency: "EUR" },
  pl: { name: "Poland", currency: "PLN" },
  au: { name: "Australia", currency: "AUD" },
  in: { name: "India", currency: "INR" },
  mx: { name: "Mexico", currency: "MXN" },
};
let COUNTRY = "uk"; // the page changes this with setCountry()
const setCountry = (cc) => { COUNTRY = COUNTRIES[cc] ? cc : "uk"; };
const indexFor = (cc) => `prod_cex_${cc || COUNTRY}`;
const itemUrl = (cc, boxId) => `https://${cc}.webuy.com/product-detail/?id=${encodeURIComponent(boxId)}`;

// ---------- keys ----------
// CeX's search gateway answers without any key (checked 16 Dec 2026), so none is sent by default.
// If CeX ever starts requiring one, the page opens the Keys form; keys pasted there are kept
// in this browser only (localStorage).
function ownKeys() {
  try { return JSON.parse(localStorage.getItem("cex-keys") || "null"); } catch { return null; }
}
async function currentKeys() {
  const own = ownKeys();
  return own?.appId && own?.apiKey ? { ...own, source: "browser" } : { source: "none" };
}

// ---------- one Algolia query ----------
const encodeParams = (params) =>
  new URLSearchParams(Object.entries(params).map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : String(v)])).toString();

// Answers already received, in memory only (gone on reload), so going back and forth doesn't re-ask CeX.
// Each expires after 10 minutes, so a page left open all day still gets fresh prices.
const memo = new Map(); // cacheKey -> { at: time received, result }
const MEMO_MS = 10 * 60 * 1000;

// One search. (A wrapper over algoliaMany, which sends several searches in one request.)
async function algolia(params, { index, keys, fresh } = {}) {
  return (await algoliaMany([{ index, params }], { keys, fresh }))[0];
}

// Several searches in ONE request (Algolia's multi-query); returns their results in the same order.
async function algoliaMany(list, { keys, fresh } = {}) {
  const k = keys || (await currentKeys());
  const body = JSON.stringify({ requests: list.map((q) => ({ indexName: q.index || indexFor(), params: encodeParams(q.params) })) });
  const cacheKey = body + "|" + (k.appId || "");
  const hit = !keys && !fresh && memo.get(cacheKey);
  if (hit && Date.now() - hit.at < MEMO_MS) return hit.result;
  if (hit) memo.delete(cacheKey); // too old
  const url = k.appId && k.apiKey
    ? `${ALGOLIA_URL}?x-algolia-application-id=${encodeURIComponent(k.appId)}&x-algolia-api-key=${encodeURIComponent(k.apiKey)}`
    : ALGOLIA_URL;
  let r;
  try {
    // form-urlencoded content type keeps this a "simple" request (no CORS preflight), like Algolia's own client.
    r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  } catch {
    throw new Error("Could not reach CeX's search. Check your connection, or CeX may be blocking requests right now.");
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = data.message || `HTTP ${r.status}`;
    if (r.status === 429)
      throw Object.assign(new Error("CeX's search says too many searches in a short time. Wait a minute and try again."), { code: "busy" });
    if (r.status === 401 || r.status === 403 || (r.status === 404 && /application|api key/i.test(msg)))
      throw Object.assign(new Error(`CeX's search refused the keys (${msg}).`), { code: "algolia_keys" });
    throw Object.assign(new Error(`CeX's search returned an error (${r.status}): ${msg}`), { code: r.status === 404 ? "no_index" : "upstream" });
  }
  const result = list.map((_, n) => data.results?.[n] || {});
  if (!keys) { memo.set(cacheKey, { at: Date.now(), result }); if (memo.size > 200) memo.delete(memo.keys().next().value); }
  return result;
}

// ---------- raw CeX record -> clean item (same fields the table uses) ----------
const num = (v) => (v == null || v === "" || isNaN(Number(v)) ? null : Number(v));
const int = (v) => parseInt(v || 0, 10) || 0;
const text = (v) => {
  if (v == null || v === "") return null;
  if (Array.isArray(v)) return v.filter((x) => x != null && x !== "").join(", ") || null;
  return String(v);
};
function image(hit) {
  const u = hit.imageUrls;
  let src = null;
  if (u && typeof u === "object" && !Array.isArray(u)) src = u.large || u.medium || u.small;
  else if (Array.isArray(u)) src = u[0];
  else if (typeof u === "string") src = u;
  if (!src) return null;
  if (src.startsWith("//")) return "https:" + src;
  if (src.startsWith("http")) return src;
  return STATIC_HOST + (src.startsWith("/") ? "" : "/") + src;
}
function itemFromHit(hit, cc = COUNTRY) {
  const boxId = String(hit.boxId || hit.objectID || "");
  const stores = Array.isArray(hit.stores)
    ? [...new Set(hit.stores.filter(Boolean).map((s) => String(s).trim()))].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
    : [];
  return {
    box_id: boxId,
    name: text(hit.boxName) || boxId,
    sell_price: num(hit.sellPrice),
    previous_price: num(hit.previousPrice) || null,
    trade_in_cash: num(hit.cashPriceCalculated),
    trade_in_voucher: num(hit.exchangePriceCalculated),
    online_qty: int(hit.ecomQuantity), // same figure as collectionQuantity on live data
    store_count: stores.length,
    stores,
    in_stock_online: !!int(hit.inStockOnline),
    in_stock_store: !!int(hit.inStockStore) || stores.length > 0,
    grade: text(hit.Grade) || text(hit.Condition), // phones: Grade; consoles etc.: Condition
    capacity: text(hit.Capacity) || text(hit.Storage),
    colour: text(hit["Main Colour"]) || text(hit.Colour),
    network: text(hit.Network),
    edition: text(hit.Edition),
    super_category: text(hit.superCatFriendlyName),
    category: text(hit.categoryFriendlyName),
    price_last_changed: text(hit.priceLastChanged),
    image: image(hit),
    url: itemUrl(cc, boxId),
    country: cc,
  };
}

// ---------- what the page calls ----------
const quote = (v) => '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';

// "any of these values" for one attribute: ("stores":"Leeds" OR "stores":"York")
// The attribute name is always quoted too, so nothing in it can change the filter.
const anyOf = (attr, values) => "(" + values.map((v) => `${quote(attr)}:${quote(v)}`).join(" OR ") + ")";

// opts: q, page (1-based), per_page, in_stock, super_category, category, stores (list), specs ({attr: [values]}),
//       min_price, max_price, sort
async function cexSearch(opts) {
  const filters = [BASE_FILTER];
  if (opts.in_stock) filters.push(IN_STOCK_FILTER);
  if (opts.super_category) filters.push(`superCatFriendlyName:${quote(opts.super_category)}`);
  // category may be several, joined by "|": any of them
  if (opts.category) filters.push(anyOf("categoryFriendlyName", opts.category.split("|").filter(Boolean)));
  if (opts.stores?.length) filters.push(anyOf("stores", opts.stores));
  for (const [attr, values] of Object.entries(opts.specs || {})) if (values.length) filters.push(anyOf(attr, values));
  const priceOk = (v) => v != null && v !== "" && Number.isFinite(Number(v));
  if (priceOk(opts.min_price)) filters.push(`sellPrice >= ${Number(opts.min_price)}`);
  if (priceOk(opts.max_price)) filters.push(`sellPrice <= ${Number(opts.max_price)}`);
  const page = Math.max(1, opts.page || 1);
  const perPage = Math.min(170, Math.max(1, opts.per_page || 48));
  const sort = opts.sort || null;
  if (sort && !SORTS[sort.replace(/^-/, "")]) throw new Error(`Unknown sort "${sort}".`);

  // "iphone 13, iphone 14" = several searches, sent together in one request and merged.
  // Each gets an equal share of the page, so a page stays about "per page" rows long.
  const terms = splitTerms(opts.q);
  const each = terms.length > 1 ? Math.ceil(perPage / terms.length) : perPage;
  const common = {
    page: page - 1, hitsPerPage: each,
    filters: filters.join(" AND "), facets: [...Object.keys(FACETS), ...SPEC_FACETS.map(([a]) => a)], maxValuesPerFacet: 200,
  };
  const searches = (suffix) => terms.map((t) => ({ index: indexFor() + suffix, params: { ...common, query: t } }));

  let results = null, scope = null;
  if (sort && SORT_INDEXES[sort]) {
    try {
      results = await algoliaMany(searches(SORT_INDEXES[sort]));
      scope = "all";
    } catch (e) {
      if (e.code !== "no_index") throw e; // no sorted copy for this country: sort this page instead
    }
  }
  if (!results) {
    results = await algoliaMany(searches(""));
    scope = sort ? "page" : null;
  }

  // Merge: each item once (the first search that found it), tagged with that search when there are several.
  const seen = new Set();
  let items = [];
  results.forEach((r, n) => {
    for (const h of r.hits || []) {
      const it = itemFromHit(h);
      if (seen.has(it.box_id)) continue;
      seen.add(it.box_id);
      if (terms.length > 1) it.term = terms[n];
      items.push(it);
    }
  });
  if (sort && (scope === "page" || terms.length > 1)) {
    const field = SORTS[sort.replace(/^-/, "")], dir = sort.startsWith("-") ? -1 : 1;
    const has = items.filter((i) => i[field] != null), missing = items.filter((i) => i[field] == null);
    has.sort((a, b) => (field === "name" ? a.name.toLowerCase().localeCompare(b.name.toLowerCase()) : a[field] - b[field]) * dir);
    items = [...has, ...missing];
  }

  // Department/category/grade counts: added up across the searches.
  const sumFacet = (attr) => {
    const out = {};
    for (const r of results) for (const [v, n] of Object.entries(r.facets?.[attr] || {})) out[v] = (out[v] || 0) + n;
    return out;
  };
  const facets = {};
  for (const [src, name] of Object.entries(FACETS)) facets[name] = sumFacet(src);
  const specFacets = {};
  for (const [attr] of SPEC_FACETS) {
    const vals = Object.fromEntries(Object.entries(sumFacet(attr)).filter(([v]) => /[A-Za-z0-9]/.test(v)));
    if (Object.keys(vals).length) specFacets[attr] = vals;
  }
  return {
    query: opts.q || "", stores: opts.stores || [], page, per_page: perPage, specFacets,
    total: results.reduce((s, r) => s + (r.nbHits ?? 0), 0),
    pages: Math.max(1, ...results.map((r) => r.nbPages ?? 1)),
    terms: terms.length > 1 ? terms.map((t, n) => ({ term: t, total: results[n].nbHits ?? 0 })) : null,
    sort, sort_scope: scope, facets, items,
  };
}

// "iphone 13, iphone 14,iphone 13" -> ["iphone 13", "iphone 14"] (duplicates and empty parts dropped, at most 5).
const MAX_TERMS = 5;
function splitTerms(q) {
  const seen = new Set(), out = [];
  for (const t of String(q || "").split(",").map((s) => s.trim().replace(/\s+/g, " "))) {
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out.length ? out.slice(0, MAX_TERMS) : [""];
}

// Current data for specific items (your pins), by their CeX ID, in as few requests as possible.
// Returns a Map boxId -> item; IDs CeX no longer lists are simply missing. Never cached: always fresh.
async function cexItems(ids, cc = COUNTRY) {
  const found = new Map();
  for (let n = 0; n < ids.length; n += 100) {
    const chunk = ids.slice(n, n + 100);
    const r = await algolia({ query: "", hitsPerPage: chunk.length, filters: anyOf("objectID", chunk) }, { fresh: true, index: indexFor(cc) });
    for (const h of r.hits || []) { const it = itemFromHit(h, cc); found.set(it.box_id, it); }
  }
  return found;
}

// Every store name that currently holds stock (the search index's `stores` facet).
async function cexStoreNames() {
  const r = await algolia({ query: "", hitsPerPage: 0, filters: BASE_FILTER, facets: ["stores"], maxValuesPerFacet: 1000 });
  return Object.keys(r.facets?.stores || {}).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

// Try keys on a tiny query before keeping them.
async function cexTestKeys(appId, apiKey) {
  const r = await algolia({ query: "", hitsPerPage: 0, filters: BASE_FILTER }, { keys: { appId, apiKey } });
  return r.nbHits;
}
