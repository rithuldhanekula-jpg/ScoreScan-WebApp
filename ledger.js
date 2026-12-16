"use strict";
const sortLabels = {
  newest: "Date newest",
  oldest: "Date oldest",
  event: "Tournament A–Z",
  player: "Player A–Z",
  result: "Result",
};
const groupLabels = {
  none: "None",
  event: "Tournament",
  month: "Month",
  result: "Result",
  player: "Player",
};
let preferences = { sort: "newest", group: "none", filter: null, folder: null },
  query = "",
  searching = false;
try {
  const v = JSON.parse(localStorage.getItem("ledger") || "{}");
  if (v.sort === "opponent") v.sort = "player";
  if (v.group === "opponent") v.group = "player";
  if (typeof v.folder === "string") preferences.folder = v.folder;
  if (Object.hasOwn(sortLabels, v.sort)) preferences.sort = v.sort;
  if (Object.hasOwn(groupLabels, v.group)) preferences.group = v.group;
  if (typeof v.filter === "string") preferences.filter = v.filter;
} catch {}
function remember() {
  try {
    localStorage.setItem("ledger", JSON.stringify(preferences));
  } catch {
    toast("View preferences are available for this session only.");
  }
}
const clean = (v) => (v?.trim() === "?" ? "" : v?.trim() || "");
const resultName = (r) =>
  ({ "1-0": "1–0", "0-1": "0–1", "1/2-1/2": "½–½" })[r] || "";
const tournament = (g) => clean(g.meta.Event);
const localDate = (d) =>
  [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join(".");
function prepare(g) {
  g.meta ||= {};
  g.created ||= g.updated || Date.now();
  const raw = clean(g.meta.Date);
  const match = raw.match(/^(\d{4})[./-](\d\d?)[./-](\d\d?)$/);
  const us = raw.match(/^(\d\d?)[./-](\d\d?)[./-](\d\d|\d{4})$/);
  const parts = match
    ? match.slice(1)
    : us
      ? [us[3].length === 2 ? "20" + us[3] : us[3], us[1], us[2]]
      : null;
  const date = parts?.map((v, i) => (i ? v.padStart(2, "0") : v)).join(".");
  const candidate = new Date(date?.replaceAll(".", "-") + "T12:00:00");
  g.meta.Date =
    date && localDate(candidate) === date
      ? date
      : localDate(new Date(g.created));
  if (!engine.results.includes(g.meta.Result)) g.meta.Result = "*";
  return g;
}
function title(g) {
  if (g.demo) return "Practice game";
  if (clean(g.customTitle) || clean(g.title))
    return clean(g.customTitle) || clean(g.title);
  const w = clean(g.meta.White),
    b = clean(g.meta.Black),
    round = clean(g.meta.Round);
  const prefix = round ? "Round " + round + ": " : "";
  if (w || b)
    return (
      prefix + (w && b ? w + " vs " + b : w ? w + " as White" : b + " as Black")
    );
  if (!g.cells?.length && !recent.includes(g)) return "New game";
  const time = new Date(g.created)
    .toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
    .toLowerCase();
  const matching = recent
    .filter(
      (x) =>
        !clean(x.meta.White) &&
        !clean(x.meta.Black) &&
        x.meta.Date === g.meta.Date &&
        clean(x.meta.Round) === round &&
        Math.floor(x.created / 60000) === Math.floor(g.created / 60000),
    )
    .sort(
      (a, b) =>
        a.created - b.created || String(a.id).localeCompare(String(b.id)),
    );
  const order = matching.indexOf(g);
  return (
    prefix +
    "Game, " +
    formattedDate(g) +
    ", " +
    time +
    (order > 0 ? " (" + (order + 1) + ")" : "")
  );
}
function formattedDate(g, month = false) {
  const d = new Date(g.meta.Date.replaceAll(".", "-") + "T12:00:00");
  return d
    .toLocaleDateString(
      "en-GB",
      month
        ? { month: "long", year: "numeric" }
        : { weekday: "short", day: "numeric", month: "short" },
    )
    .replace(",", "");
}
const alphabet = (a, b) =>
  a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
const byName = (a, b) => (!a || !b ? Number(!a) - Number(!b) : alphabet(a, b));
const resultsOrder = ["1-0", "1/2-1/2", "0-1", "*"];
const gameCount = (n) => n + " game" + (n === 1 ? "" : "s");
function visibleGames() {
  const { sort, filter } = preferences;
  const term = query.trim().toLowerCase();
  const byDate = (a, b) =>
    a.meta.Date.localeCompare(b.meta.Date) || a.created - b.created;
  return scopedGames()
    .filter(
      (g) =>
        (filter === null || filter === tournament(g)) &&
        [title(g), tournament(g), g.meta.Round, g.meta.White, g.meta.Black]
          .join(" ")
          .toLowerCase()
          .includes(term),
    )
    .sort((a, b) => {
      switch (sort) {
        case "oldest":
          return byDate(a, b);
        case "event":
          return byName(tournament(a), tournament(b)) || byDate(b, a);
        case "player":
          return (
            byName(clean(a.meta.White), clean(b.meta.White)) ||
            byName(clean(a.meta.Black), clean(b.meta.Black)) ||
            byDate(b, a)
          );
        case "result":
          return (
            resultsOrder.indexOf(a.meta.Result) -
              resultsOrder.indexOf(b.meta.Result) || byDate(b, a)
          );
        default:
          return byDate(b, a);
      }
    });
}
function groups(games) {
  const type = preferences.group;
  const buckets = new Map();
  for (const g of games) {
    const name =
      type === "event"
        ? tournament(g)
        : type === "month"
          ? g.meta.Date.slice(0, 7)
          : type === "result"
            ? g.meta.Result
            : type === "player"
              ? clean(g.meta.White) || clean(g.meta.Black)
              : "";
    if (!buckets.has(name)) buckets.set(name, []);
    buckets.get(name).push(g);
  }
  return [...buckets]
    .sort(([a], [b]) =>
      type === "month"
        ? (preferences.sort === "oldest" ? 1 : -1) * alphabet(a, b)
        : type === "result"
          ? resultsOrder.indexOf(a) - resultsOrder.indexOf(b)
          : byName(a, b),
    )
    .map(([name, items]) => ({
      name:
        type === "none"
          ? ""
          : type === "month"
            ? formattedDate(items[0], true)
            : type === "result"
              ? name === "*"
                ? "No result"
                : resultName(name)
              : name || (type === "event" ? "No tournament" : "No player"),
      items,
    }));
}
function library() {
  if (
    (preferences.folder && !folderById(preferences.folder)) ||
    (!folders.length && preferences.folder === "")
  ) {
    preferences.folder = null;
    remember();
  }
  const pageTitle =
    preferences.folder === null
      ? "Your games"
      : folderById(preferences.folder)?.name || "Unfiled";
  const chips = filters();
  if (preferences.filter !== null && !chips.includes(preferences.filter)) {
    preferences.filter = null;
    remember();
  }
  const selected = preferences.filter;
  app.innerHTML = `<div class="row titles"><h1>${esc(pageTitle)}</h1>${button("search", "Search games", searching ? "close" : "search", "solo")}${button("organize", "Sort and group", "sort", "solo")}</div>
 <div id="count" aria-live="polite"></div>
 ${searching ? `<input type="search" id="query" aria-label="Search games" placeholder="Search games" value="${esc(query)}">` : ""}
 ${folderStrip()}
 ${chips.some(Boolean) ? `<div class="chips">${[null, ...chips].map((t, i) => `<button aria-pressed="${t === selected}" data-do="filter-${i}">${t === null ? "All" : esc(t || "No tournament")}</button>`).join("")}</div>` : ""}
 <section id="games"></section>
 ${navigation("games")}`;
  renderList();
  $(".folders .picked-folder")?.scrollIntoView({
    block: "nearest",
    inline: "nearest",
  });
  if (selected !== null)
    $(".chips [aria-pressed=true]")?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
}
function organize() {
  const choices = (k, labels) =>
    `<fieldset><legend>${k === "sort" ? "Sort by" : "Group by"}</legend>${Object.entries(
      labels,
    )
      .map(
        ([v, name]) =>
          `<label class="choice"><input type="radio" name="${k}" value="${v}" ${preferences[k] === v ? "checked" : ""}>${name}${icon("check")}</label>`,
      )
      .join("")}</fieldset>`;
  dialog(
    heading("Sort and group") +
      choices("sort", sortLabels) +
      choices("group", groupLabels) +
      button("apply", "Apply", null, "primary wide sticky"),
  );
}
// Keep the credential out of the games database, page markup and preferences.
let hasSavedKey = false;
async function vault(method, record) {
  const store = await new Promise((resolve, reject) => {
    const req = indexedDB.open("scorescan-device", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("credentials");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = store.transaction(
        "credentials",
        method === "get" ? "readonly" : "readwrite",
      );
      const keys = tx.objectStore("credentials");
      const req =
        method === "put" ? keys.put(record, "gemini") : keys[method]("gemini");
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    store.close();
  }
}
async function encryptCredential(value) {
  const wrappingKey = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    wrappingKey,
    new TextEncoder().encode(value),
  );
  return { wrappingKey, iv, ciphertext };
}
async function unlockCredential(record) {
  const { wrappingKey, iv, ciphertext } = record;
  const bytes = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    wrappingKey,
    ciphertext,
  );
  return new TextDecoder().decode(bytes);
}
async function changeKey() {
  const input = $("#key"),
    rememberKey = $("#remember").checked;
  const value = input.value.trim();
  if (!value && !key && !hasSavedKey) {
    input.focus();
    toast("Paste a Gemini API key first.");
    return false;
  }
  if (!value && rememberKey && hasSavedKey) return true;
  try {
    const next = value || key || (await unlockCredential(await vault("get")));
    if (rememberKey) {
      await vault("put", await encryptCredential(next));
      if ((await unlockCredential(await vault("get"))) !== next) throw Error();
    } else if (hasSavedKey) await vault("delete");
    key = rememberKey ? "" : next;
    hasSavedKey = rememberKey;
    input.value = "";
    return true;
  } catch {
    toast(
      rememberKey
        ? "Couldn’t save the key securely. Turn off Remember to use it for this session."
        : "Couldn’t update the saved key. Try again.",
    );
    return false;
  }
}
async function forgetKey() {
  try {
    await vault("delete");
  } catch {
    if (hasSavedKey) {
      toast("Couldn’t remove the key. Try again.");
      return;
    }
  }
  hasSavedKey = false;
  key = "";
  close();
  if (activeTab === "settings") settingsTab();
  toast("Key removed");
}
function setup() {
  const saved = hasSavedKey
    ? "Saved on this device"
    : key
      ? "Set for this session"
      : "Paste your API key";
  dialog(
    heading(files.length ? "Scan scoresheet" : "Gemini API key") +
      `<label>Gemini API key<input autocomplete="off" autocapitalize="none" spellcheck="false" id="key" type="password" placeholder="${saved}"></label>
 <label class="remember"><input type="checkbox" id="remember" ${key ? "" : "checked"}>Remember on this device</label>
 <p>ScoreScan encrypts a remembered key in this browser. Anyone who can open the app here can use it to scan.</p>
 <p>Each page sends a full photo and overlapping strips directly to Google in two requests. Your Gemini rates and quota apply. <a href="https://aistudio.google.com/api-keys" target="_blank" rel="noreferrer">Get a key</a></p>
 ${button(files.length ? "scan" : "setkey", files.length ? "Scan with Gemini" : "Save key", files.length ? "camera" : "check", "primary wide")}
 ${hasSavedKey || key ? button("forget", "Forget key", null, "wide") : ""}
`,
  );
}
