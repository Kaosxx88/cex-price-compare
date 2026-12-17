const $ = (id) => document.getElementById(id);
const FIELDS = ["q", "super_category", "category", "min_price", "max_price", "sort", "per_page"];
const MAX_STORES = 3; // more store columns make the table too wide for the screen
// Chosen stores are remembered per country (the UK keeps the original key).
const storesKey = () => (COUNTRY === "uk" ? "cex-stores" : "cex-stores-" + COUNTRY);
const savedStores = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(storesKey()) || "null");
    if (saved) return saved.slice(0, MAX_STORES);
    return COUNTRY === "uk" && localStorage.getItem("cex-store") ? [localStorage.getItem("cex-store")] : [];
  } catch { return []; }
};
// The same CeX ID can exist in several countries, so pins are keyed by country too ("es:SPS5..."; UK keeps the bare ID).
function pinKey(i) { const cc = i.country || "uk"; return cc === "uk" ? i.box_id : cc + ":" + i.box_id; }
const savedNear = () => { try { return JSON.parse(localStorage.getItem("cex-near") || "null"); } catch { return null; } };
const savedPins = () => { try { const p = JSON.parse(localStorage.getItem("cex-pinned") || "[]"); return Array.isArray(p) ? p.filter((i) => i && typeof i === "object") : []; } catch { return []; } };
const state = {
  page: 1,
  pages: 1,
  items: [], // current page of results, in relevance (or server-sorted) order
  tsort: null, // table sort: { key, dir: 1 | -1 }
  pinned: new Map(savedPins().map((i) => [pinKey(i), i])),
  pinsChecked: null, // when pinned prices were last fetched from CeX
  storeNames: [], // every CeX store name, for the store picker
  stores: savedStores(), // stores chosen in the picker (results must be in at least one of them)
  specs: {}, // grade/spec filters: { "Grade": ["A", "B"], ... }
  specSeen: {}, // options last offered for each spec, so ticking one doesn't hide the others
  specKey: "", // which search those options belong to
  searched: false, // a search has run (so an empty result means "nothing found")
  terms: [], // the comma-separated searches of the current results, in order (lower case)
  near: savedNear(), // { postcode, lat, lon } from the postcode search (UK only), for distances
};
// Pins saved before price tracking existed: start tracking from their saved price.
for (const p of state.pinned.values()) if (p.pinned_price === undefined) p.pinned_price = p.sell_price;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// Prices in the item's own currency (pins from another country keep theirs). cell() sets moneyCC per row.
let moneyCC = "uk";
const fmtCache = {};
function money(v, cc = moneyCC) {
  if (v == null) return "–";
  const whole = Number.isInteger(Number(v));
  const key = (cc || "uk") + whole;
  fmtCache[key] ||= new Intl.NumberFormat("en-GB", {
    style: "currency", currency: (COUNTRIES[cc] || COUNTRIES.uk).currency, currencyDisplay: "narrowSymbol",
    minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2,
  });
  return fmtCache[key].format(Number(v));
}
const currencySymbol = (cc = COUNTRY) => money(0, cc).replace(/[\d\s.,]/g, "");

// ---------- distances (postcode search) ----------
function milesBetween(a, b) {
  const rad = Math.PI / 180, R = 3958.8;
  const dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const storeLoc = (s) => (typeof STORE_LOCATIONS !== "undefined" ? STORE_LOCATIONS[COUNTRY]?.[s] : null);
// The store's own page on CeX (address, map, opening hours). IDs are known for UK stores only.
const storePage = (s) => {
  const id = typeof STORE_IDS !== "undefined" ? STORE_IDS[COUNTRY]?.[s] : null;
  return id != null ? `https://${COUNTRY}.webuy.com/site/storeDetail?branchId=${id}` : null;
};
function distanceTo(s) {
  if (!state.near || COUNTRY !== "uk") return null;
  const loc = storeLoc(s);
  return loc ? milesBetween([state.near.lat, state.near.lon], loc) : null;
}
const miles = (d) => (d == null ? "" : d < 10 ? d.toFixed(1) + " mi" : Math.round(d) + " mi");

function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").className = "status" + (isError ? " error" : "");
}

function currentParams() {
  const p = new URLSearchParams();
  for (const f of FIELDS) {
    const v = $(f).value.trim();
    if (v) p.set(f, v);
  }
  if (COUNTRY !== "uk") p.set("country", COUNTRY);
  if (state.stores.length) p.set("stores", state.stores.join("|"));
  for (const [attr, vals] of Object.entries(state.specs)) if (vals.length) p.set("spec." + attr, vals.join("|"));
  p.set("in_stock", $("in_stock").checked);
  if (state.page > 1) p.set("page", state.page);
  return p;
}

function fillSelect(id, counts, keep) {
  const sel = $(id);
  const names = Object.keys(counts || {}).sort((a, b) => a.localeCompare(b));
  if (keep && !names.includes(keep)) names.unshift(keep);
  sel.innerHTML = '<option value="">All</option>' + names
    .map((n) => `<option value="${esc(n)}">${esc(n)}${counts?.[n] != null ? ` (${counts[n]})` : ""}</option>`)
    .join("");
  sel.value = keep || "";
}

// ---------- derived values ----------
const priceChange = (i) => (i.previous_price != null && i.sell_price != null && i.previous_price !== i.sell_price ? i.sell_price - i.previous_price : null);
const cashPct = (i) => (i.sell_price && i.trade_in_cash != null ? Math.round((i.trade_in_cash / i.sell_price) * 100) : null);
const specs = (i) => [i.capacity, i.edition, i.colour, i.network].filter(Boolean).join(" · ");

// "2026-11-23 03:00:04" -> { short: "23 Nov", long: "23 Nov 2026, 03:00" }; recent dates read "today" / "yesterday".
function changedOn(stamp) {
  if (!stamp) return null;
  const d = new Date(String(stamp).replace(" ", "T"));
  if (isNaN(d)) return null;
  const now = new Date();
  const dayDiff = Math.round((new Date(now.toDateString()) - new Date(d.toDateString())) / 86400000);
  const sameYear = d.getFullYear() === now.getFullYear();
  const short = dayDiff === 0 ? "today" : dayDiff === 1 ? "yesterday"
    : d.toLocaleDateString("en-GB", sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
  const long = d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return { short, long };
}

// key: sort value getter; best: which end of the column is "best" (highlighted);
// group: colour strip on the header (buy side / sell-to-CeX side / stock); title: "Heading|description" pop-up
const COLS = [
  { key: "pin", label: "", title: "Pin|Click ☆, or double-click anywhere on a row, to pin it to the top. Pins stay across searches, remember the price you pinned at, and show how it has moved since." },
  { key: "name", label: "Product", get: (i) => i.name.toLowerCase(), title: "Product|Item name, with its department below. Click the name to open the item on CeX. Clicking this header sorts all results A–Z." },
  { key: "grade", label: "Grade", get: (i) => (i.grade || "").toLowerCase(), title: "Grade|Condition. Phones and tablets: A = like new, B = light wear, C = visible wear. Consoles and others: Boxed, Unboxed, Discounted." },
  { key: "specs", label: "Details", get: (i) => specs(i).toLowerCase(), title: "Details|Storage size, edition, colour and network (Unlocked, or tied to a carrier such as EE or O2)." },
  { key: "sell_price", group: "buy", label: "Buy", num: true, best: "min", get: (i) => i.sell_price, title: "Buy|What CeX sells it for. Green = cheapest in the list; the small +amount is how much more it costs than the cheapest. Clicking this header sorts all results by price." },
  { key: "change", group: "buy", label: "Change", num: true, best: "min", get: priceChange, title: "Change|How the buy price moved at CeX's last repricing (▼ green = cheaper, ▲ red = dearer) and the date. Point at a value to see the old price." },
  { key: "trade_in_cash", group: "sell", label: "Cash", num: true, best: "max", get: (i) => i.trade_in_cash, title: "Cash|What CeX pays you in cash if you sell it this item. Green = highest. Clicking this header sorts all results." },
  { key: "trade_in_voucher", group: "sell", label: "Voucher", num: true, best: "max", get: (i) => i.trade_in_voucher, title: "Voucher|What CeX pays you in store credit instead of cash — always more than cash. Sorts this page only." },
  { key: "cash_pct", group: "sell", label: "Cash %", num: true, best: "max", get: cashPct, title: "Cash %|Cash offer as a share of the buy price: roughly how much of your money you'd get back if you sold it to CeX later. Higher = holds its value better." },
  { key: "online_qty", group: "stock", label: "Online", num: true, get: (i) => (i.in_stock_online ? i.online_qty : 0), title: "Online|Units CeX can deliver from its online stock. – means none online." },
  { key: "store_count", group: "stock", label: "Stores", num: true, best: "max", get: (i) => i.store_count, title: "Stores|How many CeX stores have it. Click the number to see which ones." },
];

// One extra column per chosen store: ✓ (linking to the item on CeX) when that store has it. Unit counts
// per store need CeX's other service, which only answers pages on CeX's own site, so this shows yes/no.
// Extra "Search" column when several comma-separated searches ran: which one found the row.
const TERM_COL = { key: "term", label: "Search", get: (i) => (i.term || "").toLowerCase(), title: "Search|Which of your comma-separated searches found this item. Clicking this header groups the rows by search." };

// Tag for one of several searches, coloured by its position: 1st red, 2nd amber, 3rd teal, 4th violet,
// 5th blue. A pin from an older search (not in the current list) gets a neutral grey tag.
const termTag = (term, n) => `<span class="term ${n >= 0 && n < 5 ? "t" + n : "tx"}">${esc(term)}</span>`;

function cols() {
  const base = state.items.some((i) => i.term) ? [COLS[0], TERM_COL, ...COLS.slice(1)] : COLS;
  if (!state.stores.length) return base;
  const extra = state.stores.map((s) => ({
    key: "st:" + s, store: s, label: s, sub: miles(distanceTo(s)), num: true, get: (i) => (i.stores.includes(s) ? 1 : 0),
    group: "stock",
    title: `${s}|✓ = this store has it${distanceTo(s) != null ? ` (${miles(distanceTo(s))} from ${state.near.postcode})` : ""}; – = it doesn't. Click ✓ to open ${storePage(s) ? "the store's page on CeX (address, map, opening hours)" : "the item on CeX"}. Clicking this header puts the items this store has first.`,
  }));
  const at = base.findIndex((c) => c.key === "store_count");
  return [...base.slice(0, at), ...extra, ...base.slice(at)];
}

// Columns CeX can sort across all results (it keeps sorted copies of its index for these).
const SERVER_SORT = { sell_price: "price", trade_in_cash: "cash", name: "name" };
const SORT_TO_COL = { price: "sell_price", cash: "trade_in_cash", name: "name", voucher: "trade_in_voucher" };
const SORT_LABEL = {
  price: "buy price, low to high", "-price": "buy price, high to low", cash: "cash, low to high", "-cash": "cash, high to low",
  name: "name A–Z", "-name": "name Z–A", voucher: "voucher, low to high", "-voucher": "voucher, high to low",
};

function sortRows(rows, isResults) {
  if (!state.tsort) return rows;
  if (isResults && state.tsort.server) return rows; // already in CeX's sorted order
  const col = cols().find((c) => c.key === state.tsort.key);
  if (!col) return rows;
  const { dir } = state.tsort;
  return [...rows].sort((a, b) => {
    const va = col.get(a), vb = col.get(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1; // missing values always last
    if (vb == null) return -1;
    return (col.num ? va - vb : String(va).localeCompare(String(vb))) * dir;
  });
}

function bestValues(rows) {
  const best = {};
  if (rows.length < 2) return best;
  for (const c of cols().filter((c) => c.best)) {
    const vals = rows.map(c.get).filter((v) => v != null);
    if (vals.length < 2 || Math.min(...vals) === Math.max(...vals)) continue;
    best[c.key] = c.best === "min" ? Math.min(...vals) : Math.max(...vals);
  }
  return best;
}

const dayOf = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

function cell(c, i, best, minBuy, isPinned) {
  moneyCC = i.country || "uk";
  const v = c.get?.(i);
  const hit = best[c.key] != null && v === best[c.key] ? " best" : "";
  if (c.store) {
    return i.stores.includes(c.store)
      ? `<td class="num has"><a href="${esc(storePage(c.store) || i.url)}" target="_blank" rel="noopener" title="${esc(c.store)} has it. ${storePage(c.store) ? "Open the store's page on CeX (address, map, opening hours)" : "Open this item on CeX"}">✓ ↗</a></td>`
      : `<td class="num muted" title="Not in ${esc(c.store)}">–</td>`;
  }
  switch (c.key) {
    case "pin": {
      const on = state.pinned.has(pinKey(i));
      return `<td class="pin"><button type="button" class="star${on ? " on" : ""}" data-pin="${esc(pinKey(i))}" aria-pressed="${on}" title="${on ? "Unpin" : "Pin to compare"}">${on ? "★" : "☆"}</button></td>`;
    }
    case "name": {
      // Short name (phones only): drop the grade, the network and the colour from the end of the name;
      // on a phone the grade has its badge, and colour and network follow in small grey text (pnet).
      // "Apple iPhone 15 128GB Black, Unlocked B" -> "Apple iPhone 15 128GB" + "Black · Unlocked"
      const re = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      let short = i.name;
      if (i.grade) short = short.replace(new RegExp(`[\\s,/–-]*${re(i.grade)}\\s*$`, "i"), "");
      if (i.network) short = short.replace(new RegExp(`[\\s,]*\\b${re(i.network)}\\b`, "i"), "");
      short = short.replace(/[\s,/–-]+$/, ""); // "/" too: MacBook names are "…/13\"/Midnight/B"
      // Colour: CeX's colour field is plain ("Grey") while the name has the maker's wording
      // ("Natural Titanium"), so take whatever follows the storage size in the name as the colour:
      // "Apple iPhone 15 Pro 128GB Natural Titanium" -> "Apple iPhone 15 Pro 128GB" + "Natural Titanium".
      // With no storage size in the name, only an exact match of the colour field at the end is moved.
      let colour = "";
      const sizes = [...short.matchAll(/\b\d+(?:\.\d+)?\s?(?:MB|GB|TB)\b/gi)];
      const last = sizes[sizes.length - 1];
      const tail = last ? short.slice(last.index + last[0].length).replace(/^[\s,–-]+/, "").trim() : "";
      if (tail && tail.length <= 30 && !/\d/.test(tail)) {
        colour = tail;
        short = short.slice(0, last.index + last[0].length);
      } else if (i.colour) {
        const cut = short.replace(new RegExp(`[\\s,–-]*\\b${re(i.colour)}\\s*$`, "i"), "");
        if (cut && cut !== short) { short = cut; colour = i.colour; }
      }
      short = short.replace(/[\s,/–-]+$/, "") || i.name;
      const small = [colour, i.network].filter(Boolean).join(" · ");
      // pmeta: search tag, grade and details under the name; only shown on a phone turned sideways,
      // where those columns are folded into this one (style.css). Uses the name's colour wording too.
      const details = [i.capacity, i.edition, colour || i.colour, i.network].filter(Boolean).join(" · ");
      const meta = [
        i.term && state.terms.length > 1 ? termTag(i.term, state.terms.indexOf(i.term.toLowerCase())) : "",
        i.grade ? `<span class="grade${/^[ABC]$/.test(i.grade) ? " g" + i.grade : ""}">${esc(i.grade)}</span>` : "",
        details ? `<span class="pspecs">${esc(details)}</span>` : "",
      ].join("");
      return `<td class="prod"><a href="${esc(i.url)}" target="_blank" rel="noopener" title="${esc(i.name)}"><span class="fullname">${esc(i.name)}</span><span class="shortname">${esc(short)}</span>${small ? `<span class="pnet">${esc(small)}</span>` : ""}</a><small>${esc([(i.country || "uk") !== COUNTRY ? COUNTRIES[i.country || "uk"].name : "", i.super_category, i.category].filter(Boolean).join(" › "))}</small><span class="pmeta">${meta}</span></td>`;
    }
    case "term":
      return `<td class="termcell">${i.term ? termTag(i.term, state.terms.indexOf(i.term.toLowerCase())) : '<span class="muted">–</span>'}</td>`;
    case "grade":
      return `<td>${i.grade ? `<span class="grade${/^[ABC]$/.test(i.grade) ? " g" + i.grade : ""}">${esc(i.grade)}</span>` : ""}</td>`;
    case "specs":
      return `<td class="specs">${esc(specs(i))}</td>`;
    case "sell_price": {
      if (isPinned && i.gone) return `<td class="num muted" title="CeX no longer lists this item">gone</td>`;
      const diff = minBuy != null && v != null && v > minBuy ? `<small class="diff">+${money(v - minBuy)}</small>` : "";
      let since = "";
      if (isPinned && i.pinned_price != null && v != null) {
        const d = v - i.pinned_price;
        const tip = `Pinned at ${money(i.pinned_price)}${i.pinned_at ? " on " + dayOf(i.pinned_at) : ""}`;
        since = d
          ? `<small class="since ${d < 0 ? "down" : "up"}" title="${esc(tip)}">since pin ${d < 0 ? "▼" : "▲"} ${money(Math.abs(d))}</small>`
          : `<small class="since" title="${esc(tip)}">same as pinned</small>`;
      }
      return `<td class="num buy${hit}">${money(v)}${diff}${since}</td>`;
    }
    case "change": {
      const when = changedOn(i.price_last_changed);
      const date = when ? `<small class="when">${esc(when.short)}</small>` : "";
      if (v == null) return `<td class="num muted"${when ? ` title="Price last changed ${esc(when.long)}"` : ""}>–${date}</td>`;
      const tip = `Was ${money(i.previous_price)}${when ? ` · changed ${when.long}` : ""}`;
      return `<td class="num ${v < 0 ? "down" : "up"}${hit}" title="${esc(tip)}">${v < 0 ? "▼" : "▲"} ${money(Math.abs(v))}${date}</td>`;
    }
    case "cash_pct":
      return `<td class="num${hit}">${v == null ? "–" : v + "%"}</td>`;
    case "online_qty":
      return `<td class="num ${v ? "" : "muted"}">${v || "–"}</td>`;
    case "store_count":
      return `<td class="num${hit}">${v ? `<button type="button" class="link" data-stores="${esc(pinKey(i))}">${v}</button>` : '<span class="muted">0</span>'}</td>`;
    default:
      return `<td class="num${hit}">${money(v)}</td>`;
  }
}

function rowsHtml(rows, isResults, isPinned) {
  // Only compare like with like: pins from several countries are in different currencies.
  const mixed = new Set(rows.map((r) => COUNTRIES[r.country || "uk"].currency)).size > 1;
  const live = mixed ? [] : rows.filter((r) => !r.gone);
  const best = bestValues(live);
  const buys = live.map((r) => r.sell_price).filter((v) => v != null);
  const minBuy = buys.length > 1 ? Math.min(...buys) : null;
  const cs = cols();
  // data-k / data-l: which column a cell is and its label, so phones can show each row as a card.
  const tagged = (c, html) => html.replace("<td", `<td data-k="${c.store ? "store" : c.key}" data-l="${esc(c.key === "pin" ? "" : c.label)}"`);
  return sortRows(rows, isResults).map((i) => `<tr${isPinned && i.gone ? ' class="gone"' : ""}>${cs.map((c) => tagged(c, cell(c, i, best, minBuy, isPinned))).join("")}</tr>`).join("");
}

function renderTable() {
  const COLS = cols();
  const head = COLS.map((c) => {
    if (c.key === "pin") return `<th class="pin" data-k="pin" title="${esc(c.title)}">★</th>`;
    const active = state.tsort?.key === c.key;
    const arrow = active ? (state.tsort.dir === 1 ? " ▲" : " ▼") : "";
    return `<th data-k="${c.store ? "store" : esc(c.key)}" class="${c.num ? "num" : ""}${c.group ? " g-" + c.group : ""}${c.store ? " storecol" : ""}${active ? " sorted" : ""}" ${c.title ? `title="${esc(c.title)}"` : ""}><button type="button" data-sort="${esc(c.key)}">${esc(c.label)}${arrow}${c.sub ? `<small>${esc(c.sub)}</small>` : ""}</button></th>`;
  }).join("");
  const pinned = [...state.pinned.values()];
  const checked = state.pinsChecked
    ? `prices checked ${state.pinsChecked.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`
    : "prices from when last seen";
  const pinnedBody = pinned.length
    ? `<tbody class="pinned"><tr class="group"><td colspan="${COLS.length}">Pinned for comparison (${pinned.length}) · ${checked}
         <button type="button" class="link" data-refresh-pins>Refresh prices</button>
         <button type="button" class="link" data-clear-pins>Clear all</button></td></tr>${rowsHtml(pinned, false, true)}</tbody>`
    : "";
  const resultsHead = pinned.length ? `<tr class="group"><td colspan="${COLS.length}">Search results</td></tr>` : "";
  $("results").className = "tablewrap";
  $("results").innerHTML = `<table class="cmp"><thead><tr>${head}</tr></thead>${pinnedBody}<tbody>${resultsHead}${rowsHtml(state.items, true)}</tbody></table>`;
  fitTable();
}
// The table normally fits the window, and its column names stay pinned while the page scrolls.
// If it can't fit (narrow window, many store columns), it scrolls sideways in its own box instead.
function fitTable() {
  const wrap = $("results"), t = wrap.querySelector("table.cmp");
  const tooWide = () => t && t.offsetWidth > wrap.clientWidth + 1;
  wrap.classList.remove("squeeze", "wide");
  if (tooWide()) wrap.classList.add("squeeze"); // first try: store names on two lines
  if (tooWide()) wrap.classList.add("wide");
}
addEventListener("resize", fitTable);

// Before the first search (and with no pins) show a short welcome instead of an empty table;
// after a search that found nothing, say so with a few tips.
function render() {
  updateFilterCount();
  if (!state.items.length && !state.pinned.size) {
    $("results").className = "";
    $("results").innerHTML = state.searched ? emptyHtml() : welcomeHtml();
    return;
  }
  renderTable();
}

// Phones: the Filters button shows how many filters are on, since the panel is usually closed.
function updateFilterCount() {
  const n = [
    state.stores.length, $("super_category").value, $("category").value, $("min_price").value || $("max_price").value,
    !$("in_stock").checked, $("sort").value, ...Object.values(state.specs).map((v) => v.length),
  ].filter(Boolean).length;
  $("filters-toggle").textContent = n ? `Filters (${n})` : "Filters";
  $("filters-toggle").classList.toggle("set", n > 0);
  $("clear-filters").hidden = n === 0;
}

// "Clear filters": every filter back to how the page starts (stores, department, category, price,
// sort, In stock only, Grade/specs). The search words, country and page size stay.
$("clear-filters").addEventListener("click", () => {
  state.stores = [];
  saveStores();
  for (const id of ["super_category", "category", "min_price", "max_price", "sort"]) $(id).value = "";
  $("in_stock").checked = true;
  state.specs = {};
  $("store-menu").hidden = true;
  newSearch();
});

const EXAMPLES = ["ps5", "iphone 13, iphone 14, iphone 15", "nintendo switch oled", "macbook air m2"];

function welcomeHtml() {
  return `<section class="welcome">
    <h2>Compare <span>CeX</span> prices in one table</h2>
    <p class="lead">Search CeX's second-hand stock and see every price, trade-in offer and store at once, instead of opening one product page at a time.</p>
    <div class="wsteps">
      <div><span class="wn">1</span><b>Search</b>One thing, or several separated by commas.</div>
      <div><span class="wn">2</span><b>Compare</b>Buy price, cash and voucher offers, price changes; best values in green.</div>
      <div><span class="wn">3</span><b>Find it nearby</b>Pick up to 3 stores, or the nearest to your postcode.</div>
      <div><span class="wn">4</span><b>Keep track</b>Pin items with ☆ and see how their price moves.</div>
    </div>
    <p class="try">Try: ${EXAMPLES.map((q) => `<button type="button" class="example" data-example="${esc(q)}">${esc(q)}</button>`).join("")}</p>
    <p class="note">Prices come live from CeX each time you search. In the results, point at any column header for an explanation.</p>
  </section>`;
}

function emptyHtml() {
  const q = $("q").value.trim();
  // Grade / Capacity… filters are folded away on phones, so name them and offer a one-tap clear.
  const on = Object.entries(state.specs).filter(([, v]) => v.length).map(([a, v]) => `<b>${esc(SPEC_LABEL[a] || a)} ${esc(v.join(", "))}</b>`);
  const tips = [
    on.length ? `${on.join(" and ")} ${on.length > 1 ? "are" : "is"} on, and may not suit this search — <button type="button" class="link" data-clear-specs>Clear ${on.length > 1 ? "them" : "it"}</button>` : "",
    "check the spelling, or use fewer words",
    $("in_stock").checked ? "untick <b>In stock only</b> to include items CeX doesn't have right now" : "",
    state.stores.length ? "remove a store, or clear them to search everywhere" : "",
    $("min_price").value || $("max_price").value ? "widen the price range" : "",
    $("super_category").value || $("category").value ? "set Department and Category back to All" : "",
  ].filter(Boolean);
  return `<section class="welcome empty">
    <h2>No results${q ? ` for “${esc(q)}”` : ""}</h2>
    <p class="lead">CeX has nothing matching this search${state.stores.length ? " in the stores you chose" : ""}. You could:</p>
    <ul>${tips.map((t) => `<li>${t}</li>`).join("")}</ul>
  </section>`;
}

function savePins() {
  localStorage.setItem("cex-pinned", JSON.stringify([...state.pinned.values()]));
}

// Put fresh data on a pinned item, keeping the price and date it was pinned at.
function mergePin(fresh) {
  const old = state.pinned.get(pinKey(fresh)) || {};
  state.pinned.set(pinKey(fresh), { ...fresh, pinned_price: old.pinned_price ?? fresh.sell_price, pinned_at: old.pinned_at || new Date().toISOString() });
}

// Fetch current prices for every pin from CeX (one request for up to 100 pins).
async function refreshPins() {
  if (!state.pinned.size) return;
  const byCountry = {};
  for (const p of state.pinned.values()) (byCountry[p.country || "uk"] ||= []).push(p);
  try {
    for (const [cc, pins] of Object.entries(byCountry)) {
      const found = await cexItems(pins.map((p) => p.box_id), cc);
      for (const p of pins) {
        if (found.has(p.box_id)) mergePin(found.get(p.box_id));
        else state.pinned.set(pinKey(p), { ...p, gone: true });
      }
    }
    state.pinsChecked = new Date();
    savePins();
    renderTable();
  } catch (e) {
    setStatus("Couldn't refresh pinned prices: " + e.message, true);
  }
}

// ---------- store picker ----------
function saveStores() {
  localStorage.setItem(storesKey(), JSON.stringify(state.stores));
  renderStoreChips();
}

function renderStoreChips() {
  $("store-chips").innerHTML = state.stores
    .map((s) => {
      const d = miles(distanceTo(s));
      return `<span class="chip">${esc(s)}${d ? ` <small>${d}</small>` : ""}<button type="button" data-unstore="${esc(s)}" aria-label="Remove ${esc(s)}" title="Remove">✕</button></span>`;
    })
    .join("");
  $("store").placeholder = state.stores.length ? (state.stores.length < MAX_STORES ? "Add a store…" : "") : "All stores — click to choose";
  $("store-box").classList.toggle("set", state.stores.length > 0);
}

function renderStoreMenu() {
  const t = $("store").value.trim().toLowerCase();
  let list = state.storeNames.filter((s) => !t || s.toLowerCase().includes(t));
  const dist = new Map(list.map((s) => [s, distanceTo(s)]));
  if (state.near && COUNTRY === "uk") list = [...list].sort((a, b) => (dist.get(a) ?? 1e9) - (dist.get(b) ?? 1e9));
  // Postcode search (UK only: postcodes.io covers UK postcodes, and the store map positions are UK ones).
  const near = COUNTRY !== "uk" ? "" : `<div class="near">
      <input id="pc" type="text" placeholder="Postcode, e.g. LS1 4AP" value="${esc(state.near?.postcode || "")}" autocomplete="postal-code" aria-label="Postcode">
      <select id="pc-mode" aria-label="How many stores">
        ${[["n1", "nearest 1"], ["n2", "nearest 2"], ["n3", "nearest 3"]]
          .map(([v, l]) => `<option value="${v}"${(localStorage.getItem("cex-near-n") || "n1") === v ? " selected" : ""}>${l}</option>`).join("")}
      </select>
      <button type="button" data-near>Find</button>
    </div>
    <div id="pc-msg" class="pcmsg">${state.near ? `Sorted by distance from ${esc(state.near.postcode)} · <button type="button" class="link" data-forget-near>forget postcode</button>` : "Or pick stores from the list:"}</div>`;
  const head = `<div class="menuhead">${near}<div>${state.stores.length}/${MAX_STORES} chosen · click to add or remove${state.stores.length ? ' · <button type="button" class="link" data-clear-stores>Clear</button>' : ""}</div></div>`;
  const body = !state.storeNames.length
    ? '<p class="muted">Loading stores…</p>'
    : list.length
      ? list.map((s) => {
          const on = state.stores.includes(s);
          const d = miles(dist.get(s));
          return `<button type="button" class="opt${on ? " on" : ""}" data-store="${esc(s)}">${on ? "✓ " : ""}${esc(s)}${d ? `<small>${d}</small>` : ""}</button>`;
        }).join("")
      : `<p class="muted">No store matches “${esc(t)}”.</p>`;
  $("store-menu").innerHTML = head + `<div class="opts">${body}</div>`;
}

// Postcode -> map position (postcodes.io, free, UK only), then pick the nearest stores.
async function lookUpPostcode(pc) {
  const base = "https://api.postcodes.io/";
  const tidy = pc.trim().toUpperCase().replace(/\s+/g, " ");
  const get = (path) => fetch(base + path).then((r) => (r.ok ? r.json() : null)).catch(() => { throw new Error("Couldn't reach the postcode service (postcodes.io)."); });
  let r = await get("postcodes/" + encodeURIComponent(tidy));
  if (!r && !tidy.includes(" ")) r = await get("outcodes/" + encodeURIComponent(tidy)); // "LS1" alone
  if (!r?.result?.latitude) throw new Error(`“${pc.trim()}” isn't a UK postcode the postcode service knows.`);
  return { postcode: r.result.postcode || r.result.outcode || tidy, lat: r.result.latitude, lon: r.result.longitude };
}

async function findNear() {
  const pc = $("pc").value;
  const mode = $("pc-mode").value;
  localStorage.setItem("cex-near-n", mode); // remembered for next time (default: nearest 1)
  if (!pc.trim()) { $("pc-msg").textContent = "Type a postcode first (a part like LS1 also works)."; return; }
  $("pc-msg").textContent = "Looking up the postcode…";
  try {
    const near = await lookUpPostcode(pc);
    const here = [near.lat, near.lon];
    const names = state.storeNames.length ? state.storeNames : Object.keys(STORE_LOCATIONS.uk);
    const ranked = names.filter((s) => storeLoc(s)).map((s) => [s, milesBetween(here, storeLoc(s))]).sort((a, b) => a[1] - b[1]);
    const picked = ranked.slice(0, Math.min(3, Number(mode.slice(1)) || 3));
    state.near = near;
    localStorage.setItem("cex-near", JSON.stringify(near));
    state.stores = picked.map(([s]) => s);
    if (state.tsort?.key?.startsWith("st:")) state.tsort = null;
    saveStores();
    renderStoreMenu();
    newSearch();
  } catch (e) {
    $("pc-msg").textContent = e.message;
  }
}

function openStoreMenu() { renderStoreMenu(); $("store-menu").hidden = false; }
function closeStoreMenu() { $("store-menu").hidden = true; $("store").value = ""; }

function toggleStore(s) {
  if (state.stores.includes(s)) state.stores = state.stores.filter((x) => x !== s);
  else if (state.stores.length >= MAX_STORES) { setStatus(`You can choose up to ${MAX_STORES} stores. Remove one first.`, true); return; }
  else state.stores = [...state.stores, s];
  if (state.tsort?.key?.startsWith("st:") && !state.stores.includes(state.tsort.key.slice(3))) state.tsort = null;
  saveStores();
  $("store").value = "";
  renderStoreMenu();
  newSearch();
}

$("store").addEventListener("focus", openStoreMenu);
$("store").addEventListener("click", openStoreMenu);
$("store").addEventListener("input", openStoreMenu);
$("store").addEventListener("keydown", (e) => {
  if (e.key === "Escape") { closeStoreMenu(); $("store").blur(); }
  if (e.key === "Enter") {
    e.preventDefault();
    const first = $("store-menu").querySelector("[data-store]");
    if (first) toggleStore(first.dataset.store);
  }
  if (e.key === "Backspace" && !$("store").value && state.stores.length) toggleStore(state.stores[state.stores.length - 1]);
});
// Keep focus in the store box while clicking the list (but let the postcode box and its menu take focus).
$("store-menu").addEventListener("mousedown", (e) => { if (!e.target.closest("input, select")) e.preventDefault(); });
$("store-menu").addEventListener("click", (e) => {
  const opt = e.target.closest("[data-store]");
  if (opt) toggleStore(opt.dataset.store);
  if (e.target.closest("[data-clear-stores]")) { state.stores = []; saveStores(); renderStoreMenu(); newSearch(); }
  if (e.target.closest("[data-near]")) findNear();
  if (e.target.closest("[data-forget-near]")) {
    state.near = null;
    localStorage.removeItem("cex-near");
    renderStoreChips();
    renderStoreMenu();
    renderTable();
  }
});
$("store-menu").addEventListener("keydown", (e) => {
  if (e.target.id === "pc" && e.key === "Enter") { e.preventDefault(); findNear(); }
  if (e.key === "Escape") closeStoreMenu();
});
$("store-chips").addEventListener("click", (e) => {
  const x = e.target.closest("[data-unstore]");
  if (x) { e.stopPropagation(); toggleStore(x.dataset.unstore); }
});
$("store-box").addEventListener("click", (e) => { if (!e.target.closest("[data-unstore]")) $("store").focus(); });
// Close the menus when clicking elsewhere. Use the click's path, not e.target.closest(): picking a store
// redraws the list, so the clicked button is already gone from the page when this runs.
document.addEventListener("click", (e) => {
  const path = e.composedPath();
  const inside = (sel) => path.some((el) => el.matches?.(sel));
  if (!inside(".storepick")) closeStoreMenu();
  if (!inside("details.spec")) for (const d of document.querySelectorAll("details.spec[open]")) d.open = false;
});

// ---------- category: tick one or more ----------
// The picks live in the hidden #category, joined by "|" (as in the URL); CeX is asked for any of them.
// While some are ticked, CeX only counts those, so the list keeps the others it saw before.
const pickedCats = () => $("category").value.split("|").filter(Boolean);
function renderCats(counts) {
  const key = [COUNTRY, $("q").value.trim().toLowerCase(), $("super_category").value].join("|");
  if (key !== state.catKey) { state.catKey = key; state.catSeen = {}; }
  const sel = pickedCats();
  if (counts) {
    if (!sel.length) state.catSeen = counts;
    else for (const [k, v] of Object.entries(counts)) if (!(k in state.catSeen)) state.catSeen[k] = v;
  }
  const seen = state.catSeen || {};
  const open = $("catmenu")?.open;
  const names = [...new Set([...Object.keys(seen), ...sel])].sort((a, b) => a.localeCompare(b));
  $("catpick").innerHTML = `<span class="lbl">Category</span>
    <details class="spec catmenu${sel.length ? " set" : ""}" id="catmenu"${open ? " open" : ""}>
      <summary title="${esc(sel.join(", ") || "All")}">${sel.length ? esc(sel.length > 1 ? `${sel.length} categories` : sel[0]) : "All"}</summary>
      <div class="drop"><label><input type="checkbox" data-cat=""${sel.length ? "" : " checked"}> All</label>${names
        .map((n) => `<label><input type="checkbox" data-cat="${esc(n)}"${sel.includes(n) ? " checked" : ""}> ${esc(n)} <small>${seen[n] ?? ""}</small></label>`).join("")}</div>
    </details>`;
}
$("catpick").addEventListener("change", (e) => {
  const box = e.target.closest("[data-cat]");
  if (!box) return;
  const sel = new Set(pickedCats());
  if (!box.dataset.cat) sel.clear(); // "All"
  else box.checked ? sel.add(box.dataset.cat) : sel.delete(box.dataset.cat);
  $("category").value = [...sel].join("|");
  renderCats();
  newSearch();
});
$("catpick").addEventListener("toggle", (e) => {
  if (e.target.open && phoneLayout.matches) requestAnimationFrame(() => e.target.scrollIntoView({ block: "nearest", behavior: "smooth" }));
}, true);
renderCats();

// ---------- grade / spec filters ----------
const SPEC_LABEL = Object.fromEntries(SPEC_FACETS);
const natural = (a, b) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
const sizeOrder = (v) => { const m = /^([\d.]+)\s*(MB|GB|TB)$/i.exec(v); return m ? Number(m[1]) * { MB: 1e-3, GB: 1, TB: 1e3 }[m[2].toUpperCase()] : null; };
const specSort = (a, b) => { const x = sizeOrder(a), y = sizeOrder(b); return x != null && y != null ? x - y : natural(a, b); };

function renderSpecs(specFacets) {
  const key = [COUNTRY, $("q").value.trim().toLowerCase(), $("super_category").value, $("category").value].join("|");
  if (key !== state.specKey) { state.specKey = key; state.specSeen = {}; }
  for (const [attr, vals] of Object.entries(specFacets || {})) if (!state.specs[attr]?.length) state.specSeen[attr] = vals;
  const attrs = SPEC_FACETS.map(([a]) => a).filter((a) => state.specSeen[a] || state.specs[a]?.length);
  const openAttr = document.querySelector("details.spec[open]")?.dataset.attr;
  const any = Object.values(state.specs).some((v) => v.length);
  $("specs").innerHTML = attrs.map((a) => {
    const sel = state.specs[a] || [];
    const seen = state.specSeen[a] || {};
    const opts = [...new Set([...Object.keys(seen), ...sel])].sort(specSort);
    return `<details class="spec${sel.length ? " set" : ""}" data-attr="${esc(a)}"${a === openAttr ? " open" : ""}>
      <summary>${esc(SPEC_LABEL[a])}${sel.length ? ` <b>${esc(sel.join(", "))}</b>` : ""} ▾</summary>
      <div class="drop">${opts.map((v) => `<label><input type="checkbox" data-spec="${esc(a)}" value="${esc(v)}"${sel.includes(v) ? " checked" : ""}> ${esc(v)} <small>${seen[v] ?? ""}</small></label>`).join("")}</div>
    </details>`;
  }).join("") + (any ? '<button type="button" class="link" data-clear-specs>Clear these</button>' : "");
  $("specs").hidden = !attrs.length;
}

$("specs").addEventListener("change", (e) => {
  const box = e.target.closest("[data-spec]");
  if (!box) return;
  const attr = box.dataset.spec;
  const sel = new Set(state.specs[attr] || []);
  box.checked ? sel.add(box.value) : sel.delete(box.value);
  state.specs[attr] = [...sel];
  if (phoneLayout.matches) box.closest("details").open = false; // phones: fold the list away once something is picked
  newSearch();
});
$("specs").addEventListener("click", (e) => {
  if (e.target.closest("[data-clear-specs]")) { state.specs = {}; newSearch(); }
});
$("specs").addEventListener("toggle", (e) => {
  if (!e.target.open) return;
  for (const d of document.querySelectorAll("details.spec[open]")) if (d !== e.target) d.open = false;
  // phones: the list opens inside the Filters panel (style.css); bring it fully into view
  if (phoneLayout.matches) requestAnimationFrame(() => e.target.scrollIntoView({ block: "nearest", behavior: "smooth" }));
}, true);

// ---------- Algolia keys form ----------
async function openKeys(reason) {
  $("keys-url").value = "";
  $("keys-key").value = "";
  setKeysMsg(reason || "", reason ? "bad" : "");
  const k = await currentKeys();
  $("keys-app").value = k.appId || "";
  $("keys-current").textContent = k.source === "browser"
    ? `In use now: keys saved in this browser (app ID ${k.appId}, key ending ${String(k.apiKey).slice(-4)}).`
    : "In use now: no key (CeX's search didn't need one when this was built).";
  $("keys-reset").hidden = !ownKeys();
  if (!$("keys").open) $("keys").showModal();
  $("keys-url").focus();
}

$("keys-reset").addEventListener("click", () => {
  localStorage.removeItem("cex-keys");
  memo.clear();
  setKeysMsg("Removed. Searching without a key again.", "ok");
  openKeys();
  if (state.items.length || $("q").value) runSearch();
});

function setKeysMsg(text, kind) {
  $("keys-msg").textContent = text;
  $("keys-msg").className = kind || "";
}

// Pull both values out of a pasted DevTools request URL.
$("keys-url").addEventListener("input", () => {
  const raw = $("keys-url").value.trim();
  if (!raw) return;
  try {
    const u = new URL(raw);
    const app = u.searchParams.get("x-algolia-application-id");
    const key = u.searchParams.get("x-algolia-api-key");
    if (app && key) {
      $("keys-app").value = app;
      $("keys-key").value = key;
      setKeysMsg("Found both values in the URL. Press “Test and save”.", "ok");
    } else setKeysMsg("That URL has no x-algolia-application-id / x-algolia-api-key. Copy the “queries” request URL.", "bad");
  } catch {
    setKeysMsg("That doesn't look like a URL. Copy it with Right-click → Copy → Copy URL.", "bad");
  }
});

$("keys-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("keys-save").disabled = true;
  setKeysMsg("Testing the keys with CeX…");
  try {
    const appId = $("keys-app").value.trim(), apiKey = $("keys-key").value.trim();
    if (!/^[A-Za-z0-9]{6,32}$/.test(appId)) throw new Error("The app ID should be letters and digits only (usually 10 capital letters/digits).");
    if (!/^[A-Za-z0-9+/=_\-]{16,512}$/.test(apiKey)) throw new Error("The API key looks wrong: expected 16+ letters/digits (usually 32 hex characters).");
    await cexTestKeys(appId, apiKey);
    localStorage.setItem("cex-keys", JSON.stringify({ appId, apiKey }));
    memo.clear();
    $("keys-key").value = "";
    setKeysMsg(`Saved in this browser, and CeX's search answered. Now using app ID ${appId}, key ending ${apiKey.slice(-4)}.`, "ok");
    if (!state.storeNames.length) loadStoreNames();
    setTimeout(() => {
      $("keys").close();
      if (new URLSearchParams(location.search).has("q") || state.items.length || $("q").value) runSearch();
    }, 900);
  } catch (err) {
    setKeysMsg(err.message, "bad");
  } finally {
    $("keys-save").disabled = false;
  }
});

$("keys-cancel").addEventListener("click", () => $("keys").close());

async function loadStoreNames() {
  try {
    const cc = COUNTRY;
    const names = await cexStoreNames();
    if (cc !== COUNTRY) return; // the country was changed meanwhile
    state.storeNames = names;
    if (!$("store-menu").hidden) renderStoreMenu();
  } catch {} // the picker stays empty; searching everywhere still works
}

function showKeysProblem(message) {
  $("status").className = "status error";
  $("status").innerHTML = `${esc(message)} <button type="button" class="ghost" id="keys-fix">Update keys</button>`;
  $("keys-fix").addEventListener("click", () => openKeys(message));
  openKeys(message);
}

// True when nothing narrows the search: no words, store, department, category, grade/spec or price.
// CeX would then return its whole catalogue, which isn't useful, so we don't search.
function nothingToSearch() {
  return !$("q").value.trim() && !state.stores.length && !$("super_category").value && !$("category").value
    && !Object.values(state.specs).some((v) => v.length) && !$("min_price").value && !$("max_price").value;
}

async function runSearch() {
  // New search words: drop the Grade / Capacity / Network / Colour filters. They belong to one kind
  // of product (a console has no grade C), so carried over they would quietly hide everything.
  // Stores, price range and "In stock only" stay as they are.
  const words = $("q").value.trim().toLowerCase().replace(/\s+/g, " ");
  if (state.lastWords !== undefined && words !== state.lastWords) state.specs = {};
  state.lastWords = words;
  if (nothingToSearch()) {
    state.items = [];
    state.searched = false;
    $("pager").hidden = true;
    history.replaceState(null, "", "?" + currentParams());
    render();
    setStatus("Type something to search, or pick a store or department to browse everything there.", true);
    $("q").focus();
    return;
  }
  const params = currentParams();
  history.replaceState(null, "", "?" + params);
  setStatus("Searching…");
  $("results").setAttribute("aria-busy", "true");
  try {
    const data = await cexSearch({
      q: params.get("q") || "", page: state.page, per_page: Number(params.get("per_page") || 48),
      in_stock: $("in_stock").checked, super_category: params.get("super_category"), category: params.get("category"),
      stores: state.stores, specs: state.specs,
      min_price: params.get("min_price"), max_price: params.get("max_price"), sort: params.get("sort"),
    });
    fillSelect("super_category", data.facets.super_category, $("super_category").value);
    renderCats(data.facets.category);
    renderSpecs(data.specFacets);
    state.pages = Math.max(1, data.pages);
    state.items = data.items;
    state.searched = true;
    state.terms = (data.terms || []).map((t) => t.term.toLowerCase()); // order = colour of each search's tag
    // Keep the table's sort arrow in step with how CeX sorted the results.
    if (data.sort) {
      const key = SORT_TO_COL[data.sort.replace(/^-/, "")];
      state.tsort = { key, dir: data.sort.startsWith("-") ? -1 : 1, server: data.sort_scope === "all" };
    } else if (state.tsort?.server) state.tsort = null;
    // Refresh pinned items with the latest prices when they show up again.
    let refreshed = false;
    for (const i of data.items) if (state.pinned.has(pinKey(i))) { mergePin(i); refreshed = true; }
    if (refreshed) savePins();
    render();
    const where = data.stores.length ? ` in ${data.stores.length === 1 ? data.stores[0] : data.stores.slice(0, -1).join(", ") + " or " + data.stores.at(-1)}` : "";
    // Status line (HTML: several searches show as coloured tags matching the Search column).
    const label = ((data.terms
      ? "for " + data.terms.map((t, n) => `${termTag(t.term, n)} (${t.total.toLocaleString()})`).join(" + ")
      : data.query ? `for “${esc(data.query)}”` : "") + esc(where)).trim(); // no words + a store: "9,457 results in Leeds"
    const sortNote = !data.sort ? "" : data.sort_scope === "all"
      ? ` · sorted by ${SORT_LABEL[data.sort]} across all results (exact word matches only)`
      : ` · ${SORT_LABEL[data.sort]} sorts this page only`;
    $("status").className = "status";
    $("status").innerHTML = data.total
      ? `${data.total.toLocaleString()} ${data.total === 1 ? "result" : "results"} ${label}${data.pages > 1 ? ` · showing ${data.items.length} on this page` : ""}${esc(sortNote)}`
      : `No results ${label}`;
    $("pager").hidden = state.pages <= 1;
    $("pageinfo").textContent = `Page ${state.page} of ${state.pages}`;
    $("prev").disabled = state.page <= 1;
    $("next").disabled = state.page >= state.pages;
  } catch (e) {
    state.items = [];
    $("results").innerHTML = "";
    $("pager").hidden = true;
    if (e.code === "algolia_keys") showKeysProblem(e.message);
    else setStatus(e.message, true);
  } finally {
    $("results").removeAttribute("aria-busy");
  }
}

function newSearch() { state.page = 1; runSearch(); }

// ---------- pop-up descriptions ----------
// Any title="…" in the header or table shows as a styled pop-up instead of the browser's grey tooltip.
// "Heading|text" shows a heading line. The title is moved to data-tip so the browser's own one stays away.
const tipEl = Object.assign(document.createElement("div"), { id: "tip", role: "tooltip", hidden: true });
document.body.append(tipEl);
let tipTimer = null, tipFor = null;
function hideTip() { clearTimeout(tipTimer); tipEl.hidden = true; tipFor = null; }
function placeTip(target) {
  const r = target.getBoundingClientRect();
  tipEl.hidden = false;
  const w = tipEl.offsetWidth, h = tipEl.offsetHeight, pad = 8;
  let left = Math.min(Math.max(pad, r.left + r.width / 2 - w / 2), innerWidth - w - pad);
  let top = r.bottom + 8;
  if (top + h > innerHeight - pad) top = r.top - h - 8; // no room below: show above
  tipEl.style.left = left + "px";
  tipEl.style.top = Math.max(pad, top) + "px";
}
document.addEventListener("mouseover", (e) => {
  const t = e.target.closest("header [title], #results [title], header [data-tip], #results [data-tip]");
  if (t === tipFor) return;
  hideTip();
  if (!t) return;
  if (t.hasAttribute("title")) { t.dataset.tip = t.getAttribute("title"); t.removeAttribute("title"); }
  if (!t.dataset.tip) return;
  tipFor = t;
  tipTimer = setTimeout(() => {
    const [head, ...rest] = t.dataset.tip.split("|");
    tipEl.innerHTML = rest.length ? `<b>${esc(head)}</b>${esc(rest.join("|"))}` : esc(head);
    placeTip(t);
  }, 250);
});
document.addEventListener("scroll", hideTip, true);
document.addEventListener("mousedown", hideTip);

// ---------- country ----------
$("country").innerHTML = Object.entries(COUNTRIES).map(([cc, c]) => `<option value="${cc}">${esc(c.name)}</option>`).join("");

// Switch catalogue: stores, departments and grade filters belong to one country, so they reset.
function applyCountry(cc) {
  setCountry(cc);
  $("country").value = COUNTRY;
  localStorage.setItem("cex-country", COUNTRY);
  $("price-lbl").textContent = `Price ${currencySymbol()}`;
  state.stores = savedStores();
  state.specs = {};
  state.storeNames = [];
  renderStoreChips();
}

$("country").addEventListener("change", async () => {
  applyCountry($("country").value);
  $("super_category").value = "";
  fillSelect("super_category", {}, "");
  $("category").value = ""; state.catSeen = {}; renderCats();
  if (state.tsort?.key?.startsWith("st:")) state.tsort = null;
  renderSpecs({});
  loadStoreNames();
  if ($("q").value.trim()) newSearch();
  else {
    state.items = [];
    state.searched = false;
    history.replaceState(null, "", "?" + currentParams());
    render();
    setStatus(`Searching CeX ${COUNTRIES[COUNTRY].name}. Type something and press Search.`);
  }
});

$("search").addEventListener("submit", (e) => { e.preventDefault(); setFiltersOpen(false); newSearch(); });
// Phones: open/close the filters panel (a computer always shows it, and ignores this).
function setFiltersOpen(open) {
  document.querySelector("header").classList.toggle("open", open);
  $("filters-toggle").setAttribute("aria-expanded", String(open));
}
$("filters-toggle").addEventListener("click", () => setFiltersOpen(!document.querySelector("header").classList.contains("open")));

// Phones: slide the top bar away while scrolling down, bring it back on any scroll up
// (or near the top). Same screen sizes as the phone layout in style.css.
const phoneLayout = matchMedia("(max-width: 700px), (max-height: 500px)");
let lastY = scrollY;
let settleUntil = 0; // folding the filters away shifts the page; ignore the scroll that causes
addEventListener("scroll", () => {
  const header = document.querySelector("header");
  const y = scrollY;
  if (performance.now() < settleUntil) { lastY = y; return; }
  if (!phoneLayout.matches) header.classList.remove("hide");
  else if (y < header.offsetHeight || y < lastY - 4) header.classList.remove("hide");
  else if (y > lastY + 4) {
    header.classList.add("hide");
    if (header.classList.contains("open")) { setFiltersOpen(false); settleUntil = performance.now() + 400; } // an open filters panel folds away too
    $("store-menu").hidden = true;
  }
  if (Math.abs(y - lastY) > 4) lastY = y;
  topBarHeight();
}, { passive: true });
phoneLayout.addEventListener("change", () => { document.querySelector("header").classList.remove("hide"); topBarHeight(); });
// --top-bar: how much of the screen the top bar covers right now (0 while it's slid away),
// so the table's column names can stay pinned just under it (computer and phones turned sideways, style.css).
function topBarHeight() {
  const header = document.querySelector("header");
  const h = header.classList.contains("hide") ? 0 : header.offsetHeight;
  document.documentElement.style.setProperty("--top-bar", h + "px");
}
addEventListener("resize", topBarHeight);
new ResizeObserver(topBarHeight).observe(document.querySelector("header")); // it grows when Grade/Capacity… menus appear
topBarHeight();
$("super_category").addEventListener("change", () => { $("category").value = ""; newSearch(); });
for (const id of ["sort", "per_page", "in_stock", "min_price", "max_price"]) $(id).addEventListener("change", newSearch);
$("prev").addEventListener("click", () => { state.page--; runSearch(); scrollTo(0, 0); });
$("next").addEventListener("click", () => { state.page++; runSearch(); scrollTo(0, 0); });

// Phones held upright: results are short rows; tap one to open its full details (style.css).
const portraitCards = matchMedia("(max-width: 700px) and (min-height: 501px)");
$("results").addEventListener("click", (e) => {
  if (!portraitCards.matches || e.target.closest("a, button, input, select")) return;
  const row = e.target.closest(".cmp tbody tr:not(.group)");
  if (row) row.classList.toggle("open");
});

// Double-click anywhere on a table row pins or unpins it (same as its star).
$("results").addEventListener("dblclick", (e) => {
  if (e.target.closest("a, button, input, select")) return; // those have their own clicks
  const star = e.target.closest(".cmp tr")?.querySelector("[data-pin]");
  if (!star) return;
  window.getSelection()?.removeAllRanges(); // a double-click also selects a word; drop that
  star.click();
});

$("results").addEventListener("click", (e) => {
  const ex = e.target.closest("[data-example]"); // example searches on the welcome panel
  if (ex) { $("q").value = ex.dataset.example; newSearch(); return; }
  if (e.target.closest("[data-clear-specs]")) { state.specs = {}; newSearch(); return; } // "No results" panel
  const sortBtn = e.target.closest("[data-sort]");
  if (sortBtn) {
    const key = sortBtn.dataset.sort;
    const col = cols().find((c) => c.key === key);
    const first = col.best === "max" || key === "online_qty" || col.store ? -1 : 1; // first click shows the best first
    let next;
    if (state.tsort?.key !== key) next = { key, dir: first };
    else if (state.tsort.dir === first) next = { key, dir: -first };
    else next = null; // third click: back to relevance order
    const wasServer = !!$("sort").value;
    if (next && SERVER_SORT[key]) {
      // CeX can sort every result by this column: ask it to, from page 1.
      $("sort").value = (next.dir === -1 ? "-" : "") + SERVER_SORT[key];
      state.tsort = { ...next, server: true };
      newSearch();
    } else {
      $("sort").value = "";
      state.tsort = next;
      if (wasServer) newSearch(); // leave CeX's sorted order, back to relevance (+ this page sorted)
      else renderTable();
    }
    return;
  }
  const pinBtn = e.target.closest("[data-pin]");
  if (pinBtn) {
    const id = pinBtn.dataset.pin;
    if (state.pinned.has(id)) state.pinned.delete(id);
    else {
      const it = state.items.find((i) => pinKey(i) === id);
      if (it) state.pinned.set(id, { ...it, pinned_price: it.sell_price, pinned_at: new Date().toISOString() });
    }
    savePins();
    renderTable();
    return;
  }
  const refreshBtn = e.target.closest("[data-refresh-pins]");
  if (refreshBtn) {
    refreshBtn.textContent = "Refreshing…";
    refreshPins();
    return;
  }
  if (e.target.closest("[data-clear-pins]")) {
    state.pinned.clear();
    savePins();
    renderTable();
    return;
  }
  const storesBtn = e.target.closest("[data-stores]");
  if (!storesBtn) return;
  const id = storesBtn.dataset.stores;
  const it = state.items.find((i) => pinKey(i) === id) || state.pinned.get(id);
  if (it) openStores(it);
});

function openStores(it) {
  $("stores-title").textContent = `${it.name} — in stock at ${it.store_count} store${it.store_count === 1 ? "" : "s"}`;
  $("stores-filter").value = "";
  renderStores(it.stores, "");
  $("stores-filter").oninput = (ev) => renderStores(it.stores, ev.target.value);
  $("stores-filter").onkeydown = (ev) => { if (ev.key === "Enter") ev.preventDefault(); };
  $("stores-near").innerHTML = `<p class="muted"><a href="${esc(it.url)}" target="_blank" rel="noopener">Open on CeX ↗</a> to see how many units each store has.</p>`;
  $("stores").showModal();
}

function renderStores(stores, filter) {
  const f = filter.trim().toLowerCase();
  const shown = f ? stores.filter((s) => s.toLowerCase().includes(f)) : stores;
  $("stores-body").innerHTML = shown.length
    ? `<ul class="storelist">${shown.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`
    : `<p>No store matching “${esc(filter)}”.</p>`;
}

// Restore a search from the URL, so results pages can be bookmarked.
(async function init() {
  const p = new URLSearchParams(location.search);
  for (const f of FIELDS) if (p.has(f)) {
    if ($(f).tagName === "SELECT" && ![...$(f).options].some((o) => o.value === p.get(f))) $(f).add(new Option(p.get(f), p.get(f)));
    $(f).value = p.get(f);
  }
  if (p.has("in_stock")) $("in_stock").checked = p.get("in_stock") !== "false";
  // Country: from the URL, else the last one used. Then stores: from the URL ("store" is the old
  // one-store form), else the last ones used in that country.
  applyCountry(p.get("country") || (p.has("q") ? "uk" : localStorage.getItem("cex-country") || "uk"));
  if (p.has("stores")) state.stores = p.get("stores").split("|").filter(Boolean).slice(0, MAX_STORES);
  else if (p.has("store")) state.stores = [p.get("store")];
  // Only the known grade/spec fields (a crafted link can't add others).
  const specNames = new Set(SPEC_FACETS.map(([a]) => a));
  for (const [k, v] of p) if (k.startsWith("spec.") && specNames.has(k.slice(5))) state.specs[k.slice(5)] = v.split("|").filter(Boolean);
  saveStores();
  state.page = Math.max(1, parseInt(p.get("page") || "1", 10));
  render();
  refreshPins(); // current prices for pinned items, one request
  await loadStoreNames();
  if (p.has("q") || p.has("super_category")) runSearch();
  else setStatus(state.pinned.size ? "Your pinned items are below. Search to add more." : "");
})();
