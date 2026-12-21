"use strict";

Object.assign(paths, {
  scan: "M3 9V5q0-2 2-2h4m6 0h4q2 0 2 2v4m0 6v4q0 2-2 2h-4m-6 0H5q-2 0-2-2v-4M8 9q0-1 1-1h6q1 0 1 1v6q0 1-1 1H9q-1 0-1-1z",
  paste:
    "M9 5H6a2 2 0 0 0-2 2v13a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8 12h8m-8 4h5",
});
let activeTab = "games";
let draft;
function navigation(current) {
  return `<nav class="tabs" aria-label="ScoreScan">${[
    ["scan", "Scan", "scan"],
    ["games", "Games", "list"],
    ["settings", "Settings", "sort"],
  ]
    .map(
      ([id, label, symbol]) =>
        `<button data-do="tab${id}" ${current === id ? 'aria-current="page"' : ""}>${icon(symbol)}${label}</button>`,
    )
    .join("")}</nav>`;
}

function newBoard() {
  return {
    id: crypto.randomUUID(),
    folderId: folderById(preferences.folder)?.id || null,
    deletedAt: null,
    meta: { Result: "*" },
    pages: [],
    cells: [],
    includeClocks: defaults,
  };
}
function reviewedCells(g) {
  return g.cells.map((cell, i) => {
    const san = g.reviewed?.[i];
    return san ? { ...cell, raw: san, manual: true } : cell;
  });
}
// Keep a manual board while browsing other tabs. Opening it in the full
// editor hands ownership to Games so a stale undo cannot undo later edits.
function leaveBoard(next, opening) {
  if (analysis.on) analysis.stop();
  if (
    activeTab === "scan" &&
    game &&
    (!opening || game.cells.length) &&
    game.deletedAt == null
  )
    draft = { game, index, undo, flip };
  if (opening && draft?.game === opening) draft = null;
  gesture?.ghost?.remove();
  gesture = chosen = null;
  activeTab = next;
}
function scanTab(fresh = false) {
  if (activeTab === "scan" && !fresh) return;
  pause();
  job++;
  inTrash = false;
  close();
  files = [];
  activeTab = "scan";
  if (
    fresh ||
    draft?.game.deletedAt != null ||
    (draft?.game.cells.length && !recent.includes(draft.game))
  )
    draft = null;
  game = draft?.game || prepare(newBoard());
  if (!game.cells.length) {
    game.folderId = folderById(preferences.folder)?.id || null;
    game.includeClocks = defaults;
  }
  index = draft?.index || 0;
  undo = draft?.undo || [];
  flip = draft?.flip || false;
  draft = null;
  window.scrollTo(0, 0);
  validate(false);
}
function applyDraftDetails(meta) {
  if (activeTab !== "scan" || game.cells.length) return;
  // Only carry explicit edits from a blank board into the next import.
  if (game.detailsEntered) {
    for (const k of [
      "White",
      "Black",
      "WhiteElo",
      "BlackElo",
      "Round",
      "Event",
    ]) {
      if (!clean(meta[k]) && clean(game.meta[k])) meta[k] = game.meta[k];
    }
    if (game.meta.Result !== "*") meta.Result = game.meta.Result;
    if (game.meta.Date !== localDate(new Date(game.created)))
      meta.Date = game.meta.Date;
  }
  draft = null;
}
function drawScan() {
  const hasMoves = game.cells.length > 0;
  const turn = position.isCheckmate()
    ? "Checkmate"
    : position.isDraw()
      ? "Draw"
      : (index % 2 ? "Black" : "White") + " to move";
  const moves = line.moves
    .map(
      (move, i) =>
        `<button data-do="go-${i + 1}" aria-label="${label(i)} ${esc(move.san)}" ${index === i + 1 ? 'aria-current="step"' : ""}>${i % 2 ? "" : `<small>${i / 2 + 1}.</small>`}${esc(move.san)}</button>`,
    )
    .join("");
  app.className = "landing";
  app.innerHTML = `<header>${toggle(defaults)}${button("paste", "Paste PGN", "paste", "text-action")}</header>
 <div class="row between scan-title"><h1>New game</h1>${button("details", "Details", "edit", "text-action")}</div>
 <p class="intro">${preferences.reader === "local" ? "Play a move or scan on device without a key." : "Play a move or scan with Gemini."}</p>
 <div id="board" aria-label="Chessboard"></div>
 <div class="row board-tools">
 <span aria-live="polite" class="turn-label ${index % 2 ? "black" : ""}">${turn}</span>
 ${button("undo", "Undo", "undo", "solo", !undo.length)}
 ${button("flip", "Flip board", "flip", "solo")}
 ${button("clearboard", "Clear board", "trash", "solo", !hasMoves && !game.detailsEntered)}
 </div>
 <div class="row trail">${hasMoves ? `<div class="move-strip" aria-label="Moves">${button("go-0", "Starting position", "restart", "solo")}${moves}</div><button class="review-link" data-do="reviewgame">Review ${icon("next")}</button>` : `<p>${game.detailsEntered ? esc(title(game)) : folderById(game.folderId) ? `New games go to ${esc(folderById(game.folderId).name)}` : "Games save automatically after your first move."}</p>`}</div>
 <div class="scanbar row">${button("camera", "Scan scoresheet", "camera", "primary")}${button("photos", "Import photos", "photo", "solo")}</div>
 ${navigation("scan")}`;
  paintBoard();
  const current = $(".move-strip [aria-current]");
  if (current)
    current.parentElement.scrollLeft =
      current.offsetLeft +
      (current.offsetWidth - current.parentElement.clientWidth) / 2;
}
function clearBoard() {
  if (!game.cells.length) return scanTab(true);
  dialog(
    heading("Clear the board?") +
      "<p>Start fresh and keep this game in Games, or move it to Recently deleted for 30 days.</p>" +
      button("fresh", "Keep game and start new", null, "wide primary") +
      button("discard", "Delete game", "trash", "wide danger"),
  );
}
function pastePanel() {
  dialog(
    heading("Paste PGN") +
      `<p>Import a new game from a PGN or a list of moves. Use _ for a missing turn.${game.cells.length ? " Your current board stays in Games." : ""}</p>
 <textarea id="manual" aria-label="PGN or moves" spellcheck="false" autocapitalize="none" placeholder="1. e4 e5 2. Nf3 Nc6">${esc(pasted)}</textarea>${button("start", "Import game", null, "primary wide", !pasted.trim())}`,
  );
  $("#manual").focus();
}
function playerFields(meta, live = false) {
  return `<div class="players">${["White", "Black"]
    .map((side) => {
      const id = side.toLowerCase();
      const attr = (k) => (live ? `data-field="${side + k}"` : "");
      return `<div class="player-line">
   <div class="field"><label for="${id}-name">${side} player</label><input id="${id}-name" ${attr("")} ${live ? "" : 'data-suggest="player"'} value="${esc(clean(meta[side]))}" placeholder="Optional" autocomplete="off" maxlength="120"></div>
   <label>${side} rating<input id="${id}-elo" ${attr("Elo")} data-rating inputmode="numeric" autocomplete="off" maxlength="4" placeholder="Optional" value="${esc(clean(meta[side + "Elo"]))}"></label></div>`;
    })
    .join("")}</div>`;
}

const options = {
  reader: {
    title: "Scoresheet reader",
    values: { local: "On device · Beta", gemini: "Gemini" },
    help: "On device reads English chess notation on ruled sheets without an API key. The first download is about 23 MB. Gemini sends photos to Google using your own key and can read more layouts.",
  },
  review: {
    title: "Move review",
    values: { strong: "Pause on uncertainty", all: "Review every move" },
    help: "On device, ScoreScan checks close readings against later moves. It pauses when more than one reading still fits or the writing is unclear. Tap a highlighted suggestion to play it or correct it on the board. With Gemini, both readings must agree with an independent check on your device (about 23 MB on first use). If that check is unavailable, review each move.",
  },
  alignment: {
    title: "Scoresheet grid",
    values: { auto: "Automatic", check: "Check before scan" },
    help: "Automatic skips alignment on clear two-column sheets. Choose Check before scan to adjust the last move or scan a sheet without a clock column.",
  },
  quality: {
    title: "Scan quality",
    values: { standard: "Standard", detail: "High detail" },
    help: "Standard uses smaller photos for faster uploads. High detail keeps more pixels for small handwriting and may use more data. Both use two readings per page.",
  },
  pieces: {
    title: "Piece set",
    values: { mpchess: "mpchess", classic: "Classic" },
    help: "Classic uses your device’s chess symbols.",
  },
  colors: {
    title: "Board colors",
    values: { paper: "Paper and clay", sage: "Sage", blue: "Slate blue" },
  },
};
function restoreDisplay() {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem("ledger"));
  } catch {}
  for (const [id, option] of Object.entries(options)) {
    preferences[id] = Object.hasOwn(option.values, saved?.[id])
      ? saved[id]
      : Object.keys(option.values)[0];
  }
}
restoreDisplay();
function boardPiece(p) {
  if (!p || preferences.pieces !== "classic") return piece(p);
  const glyph = "♚♛♜♝♞♟"["kqrbnp".indexOf(p.type)];
  return `<svg class="piece" aria-hidden="true" viewBox="0 0 48 48"><text x="24" y="38" font-size="40" font-family="serif" text-anchor="middle" fill="${p.color === "w" ? "white" : "black"}" stroke="black" stroke-width="1.2">${glyph}︎</text></svg>`;
}
function setClockDefault(on) {
  defaults = on;
  try {
    localStorage.setItem("includeClocks", String(on));
  } catch {
    toast("Clock preference changed for this session.");
  }
  if (activeTab === "settings") settingsTab();
  else {
    game.includeClocks = on;
    if (game.cells.length) save();
    draw();
  }
}
function settingsTab() {
  leaveBoard("settings");
  pause();
  job++;
  files = [];
  inTrash = false;
  game = null;
  close();
  const row = (id, name, value = "") =>
    `<button class="setting" data-do="${id}">${name}<span>${esc(value)}</span>${icon("next")}</button>`;
  const pref = (id) =>
    row(
      "preference-" + id,
      options[id].title,
      options[id].values[preferences[id]],
    );
  app.className = "settings";
  app.innerHTML = `<h1>Settings</h1>
 <section><h2>Scanning</h2>
 <label class="setting">Include clock times<input type="checkbox" data-clocks role="switch" ${defaults ? "checked" : ""}></label>
 ${pref("reader")}
 ${pref("review")}
 ${preferences.reader === "local" ? pref("alignment") : ""}
 ${preferences.reader === "gemini" ? pref("quality") : ""}
 ${preferences.reader === "gemini" || hasSavedKey || key ? row("settings", "Gemini API key", hasSavedKey ? "Saved" : key ? "This session" : "Set up") : ""}
 </section>
 <section><h2>Board</h2>${pref("pieces")}${pref("colors")}</section>
 <section><h2>Data</h2>
 ${row("exportall", "Export all games", "PGN")}
 ${row("trash", "Recently deleted", deletedGames().length)}
 <p>Games are saved in this browser. Export a copy before clearing site data.</p></section>
 <section><h2>About</h2>
 ${row("how", "How scanning works")}
 ${row("shareapp", "Share ScoreScan")}
 ${row("credits", "Credits and licenses")}
 <div class="setting">Version<span>1.6.0</span></div>
 </section>${navigation("settings")}`;
}
function preference(id) {
  const option = options[id];
  dialog(
    heading(option.title) +
      (option.help ? `<p>${option.help}</p>` : "") +
      Object.entries(option.values)
        .map(
          ([
            v,
            name,
          ]) => `<button data-do="choose-${v}" data-pref="${id}" aria-pressed="${preferences[id] === v}" class="setting pick">
 ${id === "colors" ? `<i class="swatch ${v}"></i>` : ""}${name}${preferences[id] === v ? icon("check") : ""}</button>`,
        )
        .join(""),
  );
}
function choose(v, b) {
  const id = b.dataset.pref;
  if (!Object.hasOwn(options[id].values, v)) return;
  preferences[id] = v;
  remember();
  settingsTab();
}
function how() {
  dialog(
    heading("How scanning works") +
      `<p>Photograph the whole sheet in even light. Include the move numbers and keep the page flat. For multiple pages, select photos in game order.</p>
 <p>On device (beta) works without a key. Use a ruled sheet with a move number and White and Black columns, in one or two pairs. Clear grids are detected automatically. To adjust corners or the final turn, choose Check before scan in Settings. The reader works best with clear English notation. The reader compares the handwriting with legal moves and later rows. A small chess model helps rank close matches. Clock estimates use neighboring times and need your approval before export. This can take longer. It can still mistake one legal move for another. Choose Review every move for a full check.</p>
 <p>For handwritten whole minutes, keep Times written beside moves on. Local clock estimates stay out of PGN until you check and save them in Export. Enter game details yourself.</p>
 <p>Gemini is optional. When you select Gemini, ScoreScan sends the photo and strips to Google with your key in two requests per page. Your Gemini quota and rates apply.</p>
 <p>The scanner skips player names and ratings. You can cover those on the sheet before taking a photo. Add them later in Details.</p>
 <p>The board plays through legal moves and pauses for corrections. Tap the highlighted move to use it, or play a correction on the board to continue. Check the game before exporting.</p>
 <p>Clock times are optional. Review uncertain times in Export to include them in the PGN.</p>`,
  );
}
function credits() {
  dialog(
    heading("Credits and licenses") +
      `<p>Stockfish 19 Lite · Stockfish developers and Stockfish.js by Chess.com · <a href="./stockfish/GPL-3.0.txt" target="_blank">GPL v3</a> · <a href="https://github.com/nmrugg/stockfish.js/tree/v19.0.2" target="_blank" rel="noopener noreferrer">Corresponding source and build instructions</a></p><p>Neural Chess v3.1-nano by Peter Baer · <a href="./reader/NEURAL-CHESS.txt" target="_blank">Credits and license</a></p><p>Chess OCR BiLSTM by Gerhard Trippen · <a href="./reader/MODEL.txt" target="_blank">Model and license</a></p><p>ONNX Runtime Web · <a href="./reader/LICENSE-ORT.txt" target="_blank">License</a> · <a href="./reader/NOTICES-ORT.txt" target="_blank">Notices</a></p><p>mpchess pieces by Maxime Chupin via Lichess. <a href="./mpchess/NOTICE.txt" target="_blank">Credits</a> · <a href="./mpchess/GPL-3.0.txt" target="_blank">GPL v3+</a></p>
 <p><a href="./newsreader-license.txt" target="_blank">Newsreader font license</a></p>
 <p><a href="./CHESS-LICENSE.txt" target="_blank">chess.js license</a></p>`,
  );
}
async function exportAll() {
  const games = activeGames();
  if (!games.length) return toast("Save a game first.");
  dialog(heading("Export all games") + '<p id="progress">Preparing games…</p>');
  const progress = $("#progress");
  const records = [];
  let incomplete = 0;
  for (const [i, g] of games.entries()) {
    progress.textContent = `Checking game ${i + 1} of ${games.length}…`;
    if (i % 4 === 0) await new Promise((r) => setTimeout(r, 0));
    if (!progress.isConnected) return;
    try {
      const out = report({ ...g, checked: true }, solve(reviewedCells(g)));
      if (!out.n) continue;
      if (!out.complete) incomplete++;
      records.push(out.text);
    } catch {
      continue;
    }
  }
  const skipped = games.length - records.length;
  dialog(
    heading("Export all games") +
      `<p>${gameCount(records.length)} ready. Each game uses its own clock setting.</p>` +
      (incomplete
        ? `<p>${incomplete} partial. Only verified moves are included until the next correction.</p>`
        : "") +
      (skipped
        ? `<p>${skipped} skipped because no moves could be exported.</p>`
        : "") +
      (records.length
        ? `<textarea id="pgn" data-collection="true" aria-label="Games PGN" readonly>${esc(records.join("\n\n"))}</textarea>
 ${button("share", "Share PGN", "share", "wide primary")}
 <div class="row between">${button("copy", "Copy PGN", "copy", "compact")}${button("download", "Download", "download", "compact")}</div>`
        : ""),
  );
}
const tabActions = {
  tabscan: () => scanTab(),
  tabgames: () => home(),
  tabsettings: () => {
    settingsTab();
    window.scrollTo(0, 0);
  },
  clearboard: clearBoard,
  fresh: () => scanTab(true),
  discard: () => softDelete(game),
  reviewgame: () => openGame(game, false, true),
  paste: pastePanel,
  preference,
  choose,
  how,
  credits,
  exportall: exportAll,
};
