"use strict";
const {
  Chess,
  report,
  solve,
  solveSteps,
  playback,
  lastSquares,
  timeAt,
  clockIssue,
  seconds,
  request,
  layout,
  combine,
  appendPage,
} = engine;
const $ = (s) => document.querySelector(s),
  app = $("#app"),
  modal = $("#modal");
let game,
  line,
  position,
  index = 0,
  playing = false,
  speed = 4,
  flip = false,
  timer,
  chosen,
  gesture,
  undo = [],
  recent = [],
  key = "",
  files = [],
  controller,
  job = 0,
  toastTimer;
let defaults = true,
  db;
try {
  defaults = localStorage.getItem("includeClocks") !== "false";
} catch {}
const practice = () => ({
  id: "practice",
  demo: true,
  meta: { White: "White", Black: "Black", Event: "Practice game", Result: "*" },
  includeClocks: defaults,
  pages: [],
  cells: engine
    .parse("1. e4 e5 2. Hf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7")
    .cells.map((c, i) => ({ ...c, clock: String(90 - Math.floor(i / 3)) })),
});

const label = (i) => Math.floor(i / 2) + 1 + (i % 2 ? "…" : ".");
function toast(s) {
  const t = $("#toast");
  (modal.open ? modal : document.body).append(t);
  t.textContent = s;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4300);
}
function resetToast() {
  const t = $("#toast");
  if (modal.contains(t)) {
    t.hidden = true;
    document.body.append(t);
  }
}
function dialog(html) {
  resetToast();
  modal.className = "";
  modal.removeAttribute("style");
  modal.innerHTML = html;
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
}
function close() {
  resetToast();
  modal.close();
  modal.innerHTML = "";
}
function heading(name, action = "close") {
  return `<div class="row between"><h2>${esc(name)}</h2>${button(action, "Close", "close", "solo")}</div>`;
}
function dbOpen() {
  return new Promise((ok, no) => {
    const req = indexedDB.open("scorescan-web", 2);
    req.onblocked = () => {
      app.innerHTML =
        '<p class="loading" role="status">Close other ScoreScan tabs to finish updating the library.</p>';
    };
    req.onupgradeneeded = (e) => {
      const database = req.result;
      const records = e.oldVersion
        ? req.transaction.objectStore("games")
        : database.createObjectStore("games", { keyPath: "id" });
      records.createIndex("deletedAt", "deletedAt");
      const dirs = database.createObjectStore("folders", { keyPath: "id" });
      if (e.oldVersion) {
        const read = records.openCursor();
        read.onsuccess = () => {
          const cursor = read.result;
          if (!cursor) return;
          cursor.update(migrateRecord(cursor.value));
          cursor.continue();
        };
      }
    };
    req.onerror = () => no(req.error);
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      ok(req.result);
    };
  });
}
function storage(method, arg, collection = "games") {
  return new Promise((ok, no) => {
    const tx = db.transaction(
      collection,
      method === "getAll" ? "readonly" : "readwrite",
    );
    const op = tx.objectStore(collection)[method](arg);
    tx.oncomplete = () => ok(op.result);
    tx.onabort = () => no(tx.error);
  });
}
function save() {
  if (game.demo || game.deletedAt != null) return;
  game.updated = Date.now();
  const saved = game;
  recent = [saved, ...recent.filter((g) => g.id !== saved.id)];
  if (db)
    storage("put", saved).catch(() =>
      toast("Storage full. Export your PGN before closing."),
    );
  else toast("Storage unavailable. Export your PGN before closing.");
}
function home() {
  leaveBoard("games");
  inTrash = false;
  clearTimeout(timer);
  job++;
  game = null;
  playing = false;
  files = [];
  close();
  app.className = "home";
  library();
  window.scrollTo(0, 0);
}
function imageFrom(src) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () =>
      reject(Error("Could not open that photo. Try JPEG or PNG."));
    im.src = src;
  });
}
function renderPhoto(im, box = [0, 0, 1, 1], limit = 2200, quality = 0.94) {
  const [x, y, w, h] = box,
    W = im.naturalWidth,
    H = im.naturalHeight;
  const canvas = document.createElement("canvas");
  const scale = Math.min(
    limit / (W * w),
    2800 / (H * h),
    limit >= 1800 ? 1 : 3,
  );
  canvas.width = Math.max(1, Math.round(W * w * scale));
  canvas.height = Math.max(1, Math.round(H * h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Insufficient memory. Try one photo at a time.");
  ctx.drawImage(
    im,
    x * W,
    y * H,
    w * W,
    h * H,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  const jpg = canvas.toDataURL("image/jpeg", quality);
  canvas.width = canvas.height = 1;
  if (!jpg.startsWith("data:image/jpeg")) throw Error("Try a smaller photo.");
  return jpg;
}
// Retain completed pages only while retrying this selection in memory.
const completedPages = new WeakMap();
async function readSheet(apiKey, file, signal, onStatus) {
  if (completedPages.has(file)) return completedPages.get(file);
  const url = URL.createObjectURL(file);
  let jpg, im;
  try {
    im = await imageFrom(url);
    if (signal.aborted) throw Error("Cancelled");
    jpg =
      preferences.quality === "detail"
        ? renderPhoto(im)
        : renderPhoto(im, [0, 0, 1, 1], 1850, 0.88);
  } finally {
    URL.revokeObjectURL(url);
  }
  // Independent bands can start without waiting for the full-page layout.
  const bands = [
    [0, 0, 1, 0.28],
    [0, 0.22, 1, 0.31],
    [0, 0.47, 1, 0.31],
    [0, 0.72, 1, 0.28],
  ];
  const parts = bands.map(
    (box) =>
      (preferences.quality === "detail"
        ? renderPhoto(im, box, 2100, 0.92)
        : renderPhoto(im, box, 1800, 0.86)
      ).split(",")[1],
  );
  im = null;
  const pairController = new AbortController();
  const stop = () => pairController.abort();
  signal.addEventListener("abort", stop);
  let wait;
  try {
    const run = async (pictures, first) => {
      const data = await request(
        apiKey,
        pictures,
        first,
        pairController.signal,
      );
      if (!signal.aborted && !pairController.signal.aborted)
        onStatus("Checking the second reading");
      return data;
    };
    // Use the two existing reads concurrently. A slow verification must not
    // discard the first valid page or block review for another full timeout.
    const whole = run([jpg.split(",")[1]], true);
    const sections = run(parts, false);
    const settled = Promise.allSettled([whole, sections]);
    whole.then(
      () => {
        wait = setTimeout(stop, 18000);
      },
      () => {},
    );
    const [primary, secondary] = await settled;
    if (signal.aborted) throw Error("Cancelled");
    if (!primary.value && !secondary.value) throw primary.reason;
    const first = primary.value || secondary.value;
    if (primary.value && secondary.value && !layout(first).tables.length)
      first.panels = secondary.value.panels;
    const page = combine(first, primary.value ? secondary.value : null);
    if (!page.cells.length) throw Error("No moves found. Try a clearer photo.");
    const result = { page, jpg };
    completedPages.set(file, result);
    return result;
  } finally {
    clearTimeout(wait);
    signal.removeEventListener("abort", stop);
  }
}
async function scan(local = false) {
  if (controller) return;
  const active = new AbortController();
  controller = active;
  let cells = [],
    pages = [],
    meta = { Result: "*" };
  let worker, check;
  const workerForScan = () =>
    (worker ||= new Worker("./scan-worker.js?v=14", { type: "module" }));
  const status = (s, info = "Keep ScoreScan open while it reads your sheet.") =>
    dialog(
      `<div class="spinner"></div><h2 id="scan-status">${esc(s)}</h2><p>${esc(info)}</p>${button("cancel", "Cancel scan", null, "wide")}`,
    );
  try {
    let apiKey = key;
    if (!local && !apiKey) {
      try {
        apiKey = await unlockCredential(await vault("get"));
      } catch {
        setup();
        toast("Paste your key again to resume scanning.");
        return;
      }
    }
    if (active.signal.aborted) return;
    for (const [i, file] of files.entries()) {
      status("Reading page " + (i + 1) + " of " + files.length);
      const proof = [];
      check = new AbortController();
      const cancelCheck = () => check.abort();
      active.signal.addEventListener("abort", cancelCheck, { once: true });
      const evidence = !local && preferences.review !== "all" && typeof scanEvidence === "function"
        ? scanEvidence(file, check.signal, workerForScan, proof).catch(() => null)
        : null;
      const { page, jpg } = local
        ? await readLocal(file, active.signal, status, i + 1, workerForScan)
        : await readSheet(apiKey, file, active.signal, status);
      if (active.signal.aborted) return;
      if (!i) Object.assign(meta, page.meta);
      if (evidence) {
        // Don't hold up a Gemini result for a slow device. Only completed,
        // position-matched readings can authorize autoplay.
        status("Checking handwriting on device");
        let deadline;
        await Promise.race([evidence, new Promise(resolve => {
          deadline = setTimeout(resolve, 4000);
        })]);
        clearTimeout(deadline);
        if (active.signal.aborted) return;
        check.abort();
        worker?.terminate();
        worker = null;
      }
      active.signal.removeEventListener("abort", cancelCheck);
      page.cells.forEach((c, j) => {
        c.page = i;
        c.strictReview = true;
        if (local) {
          c.balanced = true;
          c.trace = true;
        }
        if (!local) {
          delete c.proof;
          c.reviewAll = preferences.review === "all";
          if (page.cells.length === proof.length &&
              c.n === page.first + Math.floor(j / 2) && c.side === (j % 2 ? "b" : "w"))
            c.proof = proof[j];
        }
      });
      cells = appendPage(cells, page);
      pages.push(jpg);
    }
    close();
    files = [];
    applyDraftDetails(meta);
    openGame(
      {
        id: crypto.randomUUID(),
        folderId: preferences.folder || null,
        deletedAt: null,
        cells,
        pages,
        meta,
        includeClocks: defaults,
      },
      true,
    );
  } catch (e) {
    if (!active.signal.aborted && local) {
      dialog(
        heading("On-device scan stopped") +
          "<p>" +
          esc(e.message) +
          "</p>" +
          button("retrylocal", "Try again", null, "primary wide") +
          button("close", "Close", null, "wide"),
      );
    } else if (
      !active.signal.aborted &&
      /Google returned 503\b/.test(e.message)
    ) {
      dialog(
        heading("Gemini is temporarily unavailable") +
          `<p>Google returned 503. Wait a moment, then retry with the same photos. Your key is still set.</p>` +
          button("retryscan", "Retry scan", null, "primary wide"),
      );
    } else if (
      !active.signal.aborted &&
      /Google returned 400\b|longer than 75 seconds/.test(e.message)
    ) {
      dialog(
        heading("Scan stopped") +
          "<p>" +
          esc(e.message) +
          "</p>" +
          button("retryscan", "Retry scan", null, "primary wide") +
          button("setup", "Scanner settings", null, "wide"),
      );
    } else if (!active.signal.aborted)
      dialog(
        heading("Scan stopped") +
          `<p>${esc(e.message)}</p>` +
          button("setup", "Check key and retry", null, "primary wide"),
      );
  } finally {
    check?.abort();
    worker?.terminate();
    if (controller === active) controller = null;
  }
}
function openGame(g, isNew = false, atEnd = false, afterOpen = null) {
  leaveBoard("review", g);
  game = prepare(g);
  undo = [];
  flip = false;
  index = atEnd ? g.cells.length : 0;
  app.className = "review";
  close();
  window.scrollTo(0, 0);
  if (isNew) save();
  validate(!atEnd && !afterOpen, afterOpen);
}
function validate(resume, afterOpen = null) {
  clearTimeout(timer);
  const id = ++job;
  playing = false;
  // Rebuild the position the user actually played from. Keep the OCR cells
  // intact so backing up and editing an earlier turn can reopen the rest.
  const cells = reviewedCells(game);
  const done = (result) => {
    line = result;
    index = playback(line, game.cells.length, index).at;
    playing = resume;
    draw();
    afterOpen?.();
  };
  if (!cells.some((c) => c.ai)) {
    done(solve(cells));
    return;
  }
  const it = solveSteps(cells);
  if (!$("#hint"))
    app.innerHTML =
      '<div class="loading"><div class="spinner"></div>Checking legal moves…</div>';
  else $("#hint").textContent = "Checking the continuation…";
  app.inert = true;
  function step() {
    if (job !== id) return;
    try {
      let r,
        start = performance.now();
      do {
        r = it.next();
      } while (!r.done && performance.now() - start < 18);
      if (r.done) {
        app.inert = false;
        done(r.value);
      } else setTimeout(step, 1);
    } catch {
      app.inert = false;
      home();
      toast("Unable to verify this game. Try scanning again.");
    }
  }
  step();
}
function isManualGame() {
  // Also recognize manual entries saved before the board editor was added.
  return !game.demo && !game.pages.length && !game.cells.some((c) => c.ai);
}
let pasted = "";
function listedTurns(flow) {
  if (game.replayLimit == null) return game.cells.length;
  return Math.min(
    game.cells.length,
    Math.max(game.replayLimit, index + Number(flow.needsMove)),
  );
}
// Never offer raw OCR text as a playable move. Only the verified legal
// suggestion at the current review boundary can be accepted with one tap.
function reviewSuggestion(flow) {
  if (!flow.needsMove || game.deletedAt || game.demo || !game.pages.length ||
      playing || app.inert || !game.cells[index]?.ai) return null;
  return line.moves[index]?.san || null;
}
function scoreTable(flow) {
  const count = listedTurns(flow);
  if (!game.deletedAt && !game.cells.length && isManualGame())
    return `<section class="paste-panel">
 <label for="manual">Paste a PGN or play on the board</label>
 <textarea id="manual" rows="2" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="1. e4 e5 2. Nf3 Nc6">${esc(pasted)}</textarea>
 ${button("start", "Load PGN", null, "primary wide", !pasted.trim())}
 </section>`;
  function turn(i) {
    const cell = i < count ? game.cells[i] : null,
      move = cell ? line.moves[i] : null;
    const active =
      index === i &&
      (flow.needsMove ||
        (!playing && game.pages.length && !game.deletedAt && cell));
    const san = move?.san || cell?.raw || "…";
    if (active && reviewSuggestion(flow))
      return `<button class="turn current suggestion" aria-current="step" aria-label="Play ${label(i)} ${esc(san)}" data-do="suggestion-${i}">${esc(san)}${icon("play")}</button>`;
    const target = isManualGame() && i < flow.stop ? i + 1 : i;
    const cls = active
      ? "current"
      : i === index - 1 &&
          !flow.needsMove &&
          !(game.pages.length && !playing && !flow.finished && !game.deletedAt)
        ? "latest"
        : "";
    return `<button class="turn ${cls}" aria-label="${label(i)} ${esc(san)}" data-do="go-${target}" ${!cell || i > flow.stop ? "disabled" : ""} ${cls ? 'aria-current="step"' : ""}>${esc(san)}</button>`;
  }
  let rows = "";
  for (let n = 0; n < count; n += 2)
    rows += `<div class="scoreline"><span>${n / 2 + 1}</span>${turn(n)}${turn(n + 1)}</div>`;
  return `<section class="scores"><button aria-label="Moves" class="scoreline columns" ${game.deletedAt ? "disabled" : 'data-do="moves"'}><span>#</span><span>White</span><span>Black</span></button><div id="history" role="region" aria-label="Move history" tabindex="0">${rows}</div></section>`;
}
function followTurn(flow, previousScroll) {
  const history = $("#history");
  if (!history?.children?.length) return;
  const row =
    history.children[
      Math.floor(
        (flow.needsMove || (!playing && game.pages.length && !flow.finished)
          ? index
          : Math.max(0, index - 1)) / 2,
      )
    ];
  if (!row) return;
  const top = row.offsetTop;
  const bottom = top + row.offsetHeight;
  history.scrollTop = Math.max(
    0,
    Math.min(top, Math.max(previousScroll, bottom - history.clientHeight)),
  );
}
// A single optional Stockfish worker per open game. It only sees the
// position. Wait for bestmove before sending a new search to the worker.
function createAnalysis() {
  let worker, ready, running, wanted, last, pending, debounce, timeout;
  let lineCount = 3;
  function stop() {
    clearTimeout(debounce);
    clearTimeout(timeout);
    worker?.terminate();
    worker = running = wanted = last = pending = null;
    ready = false;
  }
  function message(text, variation = "", share = 50, lines = []) {
    const status = $("#evaluation");
    if (!status) return;
    status.textContent = text;
    const depth = $("#eval-depth");
    if (depth) depth.textContent = "";
    $("#variation").textContent = variation;
    for (let n = 2; n <= 3; n++) {
      const score = $("#score" + n), pv = $("#variation" + n);
      if (score) score.textContent = lines[n - 1]?.label || "";
      if (pv) pv.textContent = lines[n - 1]?.line || "";
    }
    const fill = $("#eval-fill");
    if (fill) fill.style.height = share + "%";
  }
  function display() {
    const first = last.lines[0];
    message(first.label, first.line, first.share, last.lines);
    const depth = $("#eval-depth");
    if (depth) depth.textContent = last.depth ? "Depth " + last.depth : "";
  }
  function fail() {
    stop();
    message("Stockfish unavailable", "Tap Analysis to retry");
    const b = $("#analysis");
    if (b) b.setAttribute("aria-pressed", "false");
  }
  function send(command) {
    worker.postMessage(command);
  }
  function start() {
    if (!ready || running || !wanted || wanted === last?.fen) return;
    running = wanted;
    pending = null;
    lineCount = Math.min(3, new Chess(running).moves().length);
    send("position fen " + running);
    send("go movetime 1400");
    clearTimeout(timeout);
    timeout = setTimeout(fail, 12000);
  }
  function update(row) {
    if (row === "uciok") {
      send("setoption name Hash value 16");
      send("setoption name MultiPV value 3");
      send("isready");
    } else if (row === "readyok") {
      ready = true;
      clearTimeout(timeout);
      start();
    } else if (row.startsWith("bestmove")) {
      clearTimeout(timeout);
      if (running === wanted && last?.fen !== running) {
        if (!running) return;
        const move = notation(running, row.split(" ")[1]);
        if (!move) return fail();
        last = { fen: running, lines: [{ label: "Best", line: move, share: 50 }] };
        display();
      }
      running = null;
      start();
    } else if (running && running === wanted && row.startsWith("info depth ")) {
      const score = row.match(/ score (cp|mate) (-?\d+)/);
      const pv = row.split(" pv ")[1];
      if (!score || !pv || /upperbound|lowerbound/.test(row)) return;
      const value = Number(score[2]) * (running.split(" ")[1] === "w" ? 1 : -1);
      const label =
        score[1] === "mate"
          ? (value < 0 ? "−" : "") + "M" + Math.abs(value)
          : (value > 0 ? "+" : "") + (value / 100).toFixed(2);
      const depth = Number(row.split(" ")[2]);
      const n = Number(row.match(/ multipv (\d+)/)?.[1] || 1);
      if (n < 1 || n > 3) return;
      if (n !== 1 && (pending?.fen !== running || pending.depth !== depth)) return;
      const line = notation(running, pv);
      if (!line) return;
      // Positive scores always favor White. Orientation is handled by CSS.
      const share = score[1] === "mate" ? (value > 0 ? 100 : 0)
        : 50 + 47 * Math.tanh(value / 550);
      if (n === 1) pending = { fen: running, depth, lines: [] };
      pending.lines[n - 1] = { label, line, share };
      // A timed search can end partway through a depth. Keep the last
      // complete set rather than dropping the remaining alternatives.
      if (pending.lines.filter(Boolean).length === lineCount) {
        last = pending;
        display();
      }
    }
  }
  function notation(fen, pv) {
    const board = new Chess(fen),
      moves = [];
    for (const uci of (pv || "").split(" ").slice(0, 8)) {
      if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) break;
      try {
        moves.push(
          board.move({
            from: uci.slice(0, 2),
            to: uci.slice(2, 4),
            promotion: uci[4],
          }).san,
        );
      } catch {
        break;
      }
    }
    return moves.join(" ");
  }
  function enable() {
    try {
      const instance = new Worker("./stockfish/stockfish-19-lite-single.js");
      worker = instance;
      instance.onmessage = ({ data }) => {
        if (worker === instance && typeof data === "string")
          update(data.trim());
      };
      instance.onerror = () => {
        if (worker === instance) fail();
      };
      timeout = setTimeout(fail, 30000);
      send("uci");
    } catch {
      fail();
      toast("Stockfish could not start. Try again.");
    }
  }
  function show(board, playing) {
    if (!worker) return;
    clearTimeout(debounce);
    const fen = board.fen();
    const terminal = board.isGameOver();
    wanted = playing || terminal ? null : fen;
    if (running && wanted !== running) send("stop");
    if (terminal) return board.isCheckmate()
      ? message("Checkmate", "", board.turn() === "w" ? 0 : 100)
      : message("Draw");
    if (playing) return message("Analysis paused", "Pause playback to analyze");
    if (wanted === last?.fen) return display();
    message(ready ? "Analyzing…" : "Loading Stockfish…");
    debounce = setTimeout(start, 140);
  }
  return {
    enable,
    stop,
    show,
    get on() {
      return !!worker;
    },
  };
}
const analysis = createAnalysis();

function draw() {
  clearTimeout(timer);
  chosen = null;
  gesture = null;
  const flow = playback(line, game.cells.length, index);
  if (!flow.advance) playing = false;
  position = new Chess(index ? line.moves[index - 1].fen : line.start);
  if (activeTab === "scan") return drawScan();
  const canAnalyze = !game.deletedAt && game.cells.length > 0 && flow.stop === game.cells.length;
  if (!canAnalyze && analysis.on) analysis.stop();
  const cell = game.cells[index];
  const side = index % 2 ? "Black" : "White";
  const showRow = !!(!analysis.on && !playing && cell && !game.deletedAt && game.pages.length);
  app.className =
    "review" +
    (game.pages.length || analysis.on ? " scanned" : "") +
    (analysis.on ? " analyzing" : "") +
    (showRow ? " correcting" : "");
  if (game.replayLimit != null) {
    game.replayLimit = Math.max(index, game.replayLimit);
    if (flow.finished) {
      delete game.replayLimit;
      save();
    }
  }
  const prompt =
    showRow && !flow.needsMove
      ? `Edit ${side}’s move ${Math.floor(index / 2) + 1} or resume.`
      : game.deletedAt && flow.needsMove
        ? "Read-only preview"
        : flow.needsMove
          ? game.demo && index === 2
            ? "Move the knight from g1 to f3."
            : reviewSuggestion(flow)
              ? `Tap ${esc(reviewSuggestion(flow))} above or play a different move.`
              : `Play ${side}’s move ${Math.floor(index / 2) + 1} on the board.`
          : flow.finished
            ? index
              ? isManualGame() &&
                !position.isGameOver() &&
                game.meta.Result === "*"
                ? side + " to move"
                : "End of game"
              : "Play your first move."
            : playing
              ? "Playing"
              : "Paused";
  const clock = (s) => {
    const color = s ? "Black" : "White";
    const name = clean(game.meta[color]) || color;
    const time = timeAt(game.cells, index, s);
    return `<span class="player-clock ${index % 2 === s ? "active" : ""}" aria-label="${color} ${esc(name)} ${esc(time)}"><span>${esc(name)}</span><time>${esc(time)}</time></span>`;
  };
  const canPlay = game.cells.length && !flow.needsMove;
  const photo = game.pages.length > 0;
  const scroll = $("#history")?.scrollTop || 0;
  const entering = !game.deletedAt && isManualGame() && !game.cells.length;
  const boardHeader = game.deletedAt
    ? `<header>${button("trash", "Recently deleted", "back", "solo")}<span class="game-title">${esc(title(game))}</span>${button("restore", "Restore")}</header>`
    : `<header>${button("home", "Your games", "back", "solo")}<button class="game-title" data-do="details" aria-label="Edit game details">${esc(title(game))}</button><div class="tools">${button("export", "Export", "share", "solo", !game.cells.length)}${recent.includes(game) ? optionsButton(game) : ""}</div></header>`;
  app.innerHTML = `${boardHeader}
 ${game.includeClocks && !entering ? `<div class="clocks">${clock(0)}${clock(1)}</div>` : ""}
 ${analysis.on ? `<section class="engine-lines" aria-label="Stockfish analysis from White’s perspective">
   <div class="pv"><strong id="evaluation"></strong><span id="variation"></span><small id="eval-depth"></small></div>
   <div class="pv"><strong id="score2"></strong><span id="variation2"></span></div>
   <div class="pv"><strong id="score3"></strong><span id="variation3"></span></div>
 </section><div class="analysis-board">
   <div class="eval-bar${flip ? " reversed" : ""}" aria-hidden="true"><div id="eval-fill"></div></div>` : ""}
 <div id="board" aria-label="Chessboard" ${game.deletedAt ? "inert" : ""}></div>
 ${analysis.on ? "</div>" : ""}
 ${showRow ? '<button id="crop" data-do="photo" aria-label="Enlarge handwritten row"></button>' : ""}
 ${scoreTable(flow)}
 <div class="under" ${entering ? "hidden" : ""}><span id="hint" ${analysis.on ? "hidden" : ""}>${game.cells.some((c) => c.singleRead) && !game.deletedAt ? "<small>One reading · Check the moves</small>" : ""}${prompt}</span>
 ${canAnalyze ? `<button id="analysis" data-do="analysis" aria-label="Stockfish analysis" aria-pressed="${analysis.on}">Analysis</button>` : ""}
 ${canPlay ? button("play", playing ? "Pause" : flow.finished ? "Restart" : "Play", playing ? "pause" : flow.finished ? "restart" : "play", "solo") : ""}
 ${photo ? button("photo", "View scoresheet", "photo", "solo") : ""}
 </div>
 <footer class="bar">${button("back", "Previous move", "back", "solo", !index)}
 ${button("flip", "Flip board", "flip", "solo")}
 ${button("next", "Next move", "next", "solo", !flow.advance)}
 ${game.deletedAt ? "" : button("undo", "Undo", "undo", "solo", !undo.length)}
 ${button("speed", speed + "×", null, "speed")}</footer>`;

  paintBoard();
  analysis.show(position, playing);
  followTurn(flow, scroll);
  const crop = $("#crop");
  if (crop) {
    crop.textContent = "View scoresheet";
    if (cell.box)
      imageFrom(game.pages[cell.page ?? 0])
        .then((im) => {
          if (crop.isConnected)
            crop.innerHTML = `<img src="${renderPhoto(im, cell.box, 960)}" alt="Handwriting for move ${cell.n}">`;
        })
        .catch(() => {});
  }
  if (playing)
    timer = setTimeout(() => {
      index++;
      draw();
    }, 1000 / speed);
}
function paintBoard() {
  const board = $("#board"),
    last = lastSquares(line, index),
    squares = position.board().flat();
  const legal = chosen ? position.moves({ square: chosen, verbose: true }) : [];
  board.setAttribute?.("data-colors", preferences.colors);
  board.innerHTML = squares
    .map((_, i) => {
      const j = flip ? 63 - i : i,
        p = squares[j],
        s = "abcdefgh"[j % 8] + (8 - Math.floor(j / 8));
      const rank = i % 8 === 0 ? `<span class="coord rank" aria-hidden="true">${s[1]}</span>` : "";
      const file = i >= 56 ? `<span class="coord file" aria-hidden="true">${s[0]}</span>` : "";
      return `<button data-square="${s}" aria-label="${s} ${p ? (p.color === "w" ? "white " : "black ") + { p: "pawn", n: "knight", q: "queen", b: "bishop", k: "king", r: "rook" }[p.type] : "empty"}" class="sq ${(i + Math.floor(i / 8)) % 2 ? "dark" : ""} ${last.includes(s) ? "last" : ""} ${s === chosen ? "picked" : ""} ${legal.some((m) => m.to === s) ? "target" : ""}">${boardPiece(p)}${rank}${file}
</button>`;
    })
    .join("");
}
function beginMoveEdit() {
  undo.push({
    cells: game.cells,
    reviewed: game.reviewed,
    replayLimit: game.replayLimit,
    result: game.meta.Result,
    index,
  });
  if (undo.length > 30) undo.shift();
  game.reviewed = line.moves.slice(0, index).map((move) => move.san);
}
function playMove(san) {
  if (game.deletedAt != null) return;
  const m = position.move(san);
  const manualEntry = isManualGame();
  const existing = line.moves[index];
  const resolved = index < playback(line, game.cells.length, index).stop;
  if (resolved && existing.san === m.san) {
    seek(index + 1);
    if (!manualEntry) {
      playing = true;
      draw();
    }
    return;
  }
  beginMoveEdit();
  game.reviewed.push(m.san);
  // A deliberate branch in a manual game invalidates the downstream moves.
  // Unresolved scans and missing turns must retain their original cells.
  const branch = manualEntry && resolved && existing.san !== m.san;
  const cells = branch ? game.cells.slice(0, index) : game.cells.slice();
  if (branch) game.meta.Result = "*";
  if (!manualEntry && resolved && existing.san !== m.san) {
    // Remove the old continuation from the counter. Preserve the printed slots
    // and times so the solver can rebuild from fresh readings on this position.
    game.replayLimit = index + 1;
    for (let i = index + 1; i < cells.length; i++) {
      const next = cells[i];
      if (next.manual)
        cells[i] = {
          ...next,
          manual: false,
          raw: next.choices?.[0]?.[0] || next.a?.move || next.b?.move || "",
        };
    }
  }
  cells[index] = { ...cells[index], raw: m.san, manual: true };
  game.cells = cells;
  index++;
  close();
  save();
  chosen = null;
  if (!manualEntry) {
    paintBoard();
    if (game.replayLimit != null) {
      const history = $("#history");
      if (history) history.replaceChildren?.();
    }
  }
  validate(!manualEntry);
}
function square(s) {
  if (game.deletedAt != null) return;
  if (!s) return;
  if (chosen) {
    const options = position
      .moves({ square: chosen, verbose: true })
      .filter((m) => m.to === s);
    if (options.length > 1) {
      dialog(
        heading("Promote pawn") +
          options
            .map((m) => button("promote-" + m.san, m.san, null, "soft"))
            .join(""),
      );
      return;
    }
    if (options.length) {
      playMove(options[0].san);
      return;
    }
  }
  chosen =
    chosen !== s && position.get(s)?.color === position.turn() ? s : null;
  paintBoard();
}
function pause() {
  playing = false;
  clearTimeout(timer);
}
app.addEventListener("pointerdown", (e) => {
  if (game?.deletedAt != null) return;
  const b = e.target.closest("[data-square]");
  if (!b || gesture || !e.isPrimary) return;
  e.preventDefault();
  if (playing) {
    pause();
    draw();
    return;
  }
  const board = $("#board");
  board.setPointerCapture(e.pointerId);
  gesture = {
    id: e.pointerId,
    start: b.dataset.square,
    x: e.clientX,
    y: e.clientY,
  };
});
app.addEventListener("pointermove", (e) => {
  const d = gesture;
  if (!d || d.id !== e.pointerId) return;
  if (
    !d.ghost &&
    Math.hypot(e.clientX - d.x, e.clientY - d.y) > 7 &&
    position.get(d.start)?.color === position.turn()
  ) {
    chosen = d.start;
    paintBoard();
    const origin = $('[data-square="' + chosen + '"] .piece');
    d.ghost = origin.cloneNode(true);
    d.ghost.classList.add("ghost");
    d.ghost.style.width = origin.getBoundingClientRect().width + "px";
    origin.style.opacity = ".22";
    document.body.append(d.ghost);
  }
  if (d.ghost)
    d.ghost.style.transform = `translate(${e.clientX}px,${e.clientY}px) translate(-50%,-50%)`;
});
function release(e) {
  const d = gesture;
  if (!d || d.id !== e.pointerId) return;
  gesture = null;
  d.ghost?.remove();
  if (e.type === "pointercancel") {
    chosen = null;
    paintBoard();
    return;
  }
  const dest = document
    .elementFromPoint(e.clientX, e.clientY)
    ?.closest("[data-square]")?.dataset.square;
  if (d.ghost && dest && dest !== d.start) square(dest);
  else if (d.ghost || !dest) {
    chosen = null;
    paintBoard();
  } else square(d.start);
}
app.addEventListener("pointerup", release);
app.addEventListener("pointercancel", release);

function showPhoto(page = game.cells[index]?.page ?? 0) {
  dialog(
    heading("Scoresheet") +
      `<div class="row">${game.pages.length > 1 ? game.pages.map((_, i) => button("page-" + i, "Page " + (i + 1), null, i === page ? "soft" : "")).join("") : ""}</div><div class="sheet"><img src="${game.pages[page]}" alt="Original scoresheet"></div><p>Pinch to zoom in on the handwriting.</p>`,
  );
}
function moves() {
  const flow = playback(line, game.cells.length, index);
  const count = listedTurns(flow);
  const stop = Math.min(count, flow.stop);
  dialog(
    heading("Moves") +
      `<div class="row"><input id="san" aria-label="Move" placeholder="e.g. Nf3" autocomplete="off">${button("notation", "Play", null, "primary")}</div>
 <div class="row">${button("insert", "Insert blank", null, "compact") + button("remove", "Remove turn", null, "compact", index === game.cells.length)}</div>
 <div class="movegrid">${game.cells
   .slice(0, count)
   .map((cell, i) =>
     button(
       "go-" + i,
       label(i) +
         " " +
         (line.moves[i]?.san || cell.raw || "—") +
         (line.moves[i]?.confident ? "" : " ?"),
       null,
       i === index ? "soft" : "",
       i > stop,
     ),
   )
   .join("")}</div>
 ${button("go-" + stop, stop < flow.stop ? "Resume here" : stop < game.cells.length ? "First unresolved move" : "Add a turn", "plus", "wide")}`,
  );
}
function manual() {
  pasted = "";
  openGame(newBoard(), false, true);
}
function loadManualPGN() {
  const input = $("#manual"),
    text = input.value.trim();
  if (!text) return;
  let parsed;
  try {
    const board = new Chess();
    board.loadPgn(text);
    const moves = board.history({ verbose: true });
    if (!moves.length || moves[0].before !== new Chess().fen()) throw Error();
    const times = new Map(
      board
        .getComments()
        .map(({ fen, comment }) => [
          fen,
          comment.match(/\[%clk\s+([\d:.]+)\]/)?.[1],
        ]),
    );
    const meta = Object.fromEntries(
      Object.entries(board.getHeaders()).filter(
        ([k, v]) => v && v !== "?" && v !== "????.??.??",
      ),
    );
    parsed = {
      meta,
      cells: moves.map((m) => ({
        raw: m.san,
        manual: true,
        clock: times.get(m.after) || "",
      })),
    };
  } catch {
    parsed = engine.parse(text);
    if (
      !parsed.cells.length ||
      /\[FEN\s/i.test(text) ||
      parsed.cells.some(
        (c) =>
          c.raw &&
          !/^(?:[O0]-[O0](?:-[O0])?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=?[QRBN])?)[+#?!]*$/.test(
            c.raw,
          ),
      )
    ) {
      input.focus();
      toast(
        "Check the PGN. Use standard starting positions and _ for a missing turn.",
      );
      return;
    }
  }
  pasted = "";
  const imported = activeTab === "scan" ? newBoard() : game;
  imported.cells = parsed.cells;
  Object.assign(imported.meta, parsed.meta);
  applyDraftDetails(imported.meta);
  openGame(imported, true, true);
}
async function shareApp() {
  const url = new URL("./", location.href).href;
  if (navigator.share) {
    try {
      await navigator.share({ title: "ScoreScan", url });
      return;
    } catch (e) {
      if (e.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast("ScoreScan link copied");
  } catch {
    dialog(
      heading("Share ScoreScan") +
        `<input aria-label="ScoreScan link" id="app-link" readonly value="${esc(url)}">`,
    );
    $("#app-link").select();
  }
}
function exportPanel() {
  const count = game.cells.filter((_, i) => clockIssue(game.cells, i)).length;
  const stop = playback(line, game.cells.length, index).stop;
  dialog(
    heading("Export PGN") +
      toggle(game.includeClocks) +
      (game.includeClocks
        ? button(
            "times",
            count ? "Check " + count + " clock readings" : "Edit clocks",
            "clock",
            "soft wide",
          )
        : "") +
      (stop < game.cells.length
        ? button("go-" + stop, "Resolve move " + label(stop), "play", "wide")
        : "") +
      `${playerFields(game.meta, true)}<div class="fields">${["Event", "Site", "Date", "Round"].map((k) => `<label>${k}<input data-field="${k}" value="${esc(game.meta[k])}" placeholder="${k === "Date" ? "YYYY.MM.DD" : "Optional"}"></label>`).join("")}</div>
 <label>Result<select id="result">${engine.results.map((r) => `<option ${game.meta.Result === r ? "selected" : ""}>${r}</option>`).join("")}</select></label>
 <div id="output"></div>`,
  );
  refreshPGN();
}
function refreshPGN() {
  const out = report({ ...game, checked: true }, line);
  const skipped = game.includeClocks
    ? game.cells.slice(0, out.n).filter((_, i) => clockIssue(game.cells, i))
        .length
    : 0;
  const status = out.complete
    ? "Full game · " +
      out.n +
      " turns · Ends with " +
      label(out.n - 1) +
      " " +
      line.moves[out.n - 1].san
    : "Partial PGN · " +
      out.n +
      " of " +
      game.cells.length +
      " turns. Resolve the next move for the full game.";
  const clockNote = skipped
    ? "<p>" +
      skipped +
      (skipped === 1
        ? " uncertain time omitted."
        : " uncertain times omitted.") +
      " Review clocks to include them.</p>"
    : "";
  $("#output").innerHTML = `<p>${esc(status)}</p>${clockNote}
 <textarea id="pgn" aria-label="PGN" readonly>${esc(out.text)}</textarea>
 ${button("share", out.complete ? "Share PGN" : "Share partial PGN", "share", "wide primary", !out.n)}
 <div class="row between">${button("copy", out.complete ? "Copy PGN" : "Copy partial", "copy", "compact", !out.n) + button("download", out.complete ? "Download" : "Save partial", "download", "compact", !out.n)}</div>`;
}
function clocks() {
  const order = game.cells
    .map((_, i) => i)
    .sort(
      (a, b) =>
        Number(clockIssue(game.cells, b)) - Number(clockIssue(game.cells, a)),
    );
  dialog(
    heading("Clock times", "export") +
      (game.cells.some((c) => c.local)
        ? "<p>Enter minutes, m:ss or h:mm:ss. Check each time against its row. Only checked times are included in the PGN.</p>"
        : "<p>Enter minutes, m:ss or h:mm:ss. Check highlighted times before saving. Clear any you can’t verify to omit them.</p>") +
      order
        .map((i) => {
          const c = game.cells[i];
          return `<div class="clockrow ${clockIssue(game.cells, i) ? "flag" : ""}"><label>${label(i)} ${i % 2 ? "Black" : "White"} · ${esc(line.moves[i]?.san || c.raw || "—")}<input aria-label="Time at ${label(i)}" value="${esc(c.clock)}" data-time="${i}" placeholder="—"></label>
 ${c.local ? `<label class="clock-verified"><input aria-label="Verified time at ${label(i)}" data-verified="${i}" type="checkbox" ${c.clockChecked ? "checked" : ""}></label>` : ""}
 ${game.pages[c.page] ? button("clockphoto-" + i, "View sheet", "photo", "solo") : ""}</div>`;
        })
        .join("") +
      button("savetimes", "Save times", "check", "wide primary sticky"),
  );
}
async function share(method) {
  const pgn = $("#pgn"),
    text = pgn.value;
  const file = new File([text], "ScoreScan.pgn", {
    type: "application/x-chess-pgn",
  });
  if (method === "copy") {
    try {
      await navigator.clipboard.writeText(text);
      toast(
        pgn.dataset?.collection
          ? "Games copied"
          : playback(line, game.cells.length, index).stop === game.cells.length
            ? "Full PGN copied"
            : "Partial PGN copied",
      );
    } catch {
      pgn.focus();
      pgn.select();
      toast("Select Copy to copy the PGN.");
    }
    return;
  }
  if (method === "share" && navigator.share) {
    try {
      if (navigator.canShare?.({ files: [file] }))
        await navigator.share({ files: [file] });
      else await navigator.share({ text });
      return;
    } catch (e) {
      if (e.name === "AbortError") return;
    }
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  modal.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

const actions = {
  details: () => details(game),
  savedetails: saveDetails,
  organize,
  search: () => {
    searching = !searching;
    query = "";
    library();
    if (searching) $("#query").focus();
  },
  filter: (i) => {
    preferences.filter = [null, ...filters()][+i];
    remember();
    library();
  },
  apply: () => {
    preferences.sort = modal.querySelector("[name=sort]:checked").value;
    preferences.group = modal.querySelector("[name=group]:checked").value;
    remember();
    close();
    library();
  },
  home,
  settings: () => {
    files = [];
    setup();
  },
  setup,
  close: () => {
    files = [];
    close();
  },
  manual,
  start: loadManualPGN,
  shareapp: shareApp,
  demo: () => openGame(practice()),
  camera: () => $("#camera").click(),
  photos: () => $("#photos").click(),
  scan: async () => {
    if (await changeKey()) await scan();
  },
  setkey: async () => {
    if (await changeKey()) {
      close();
      if (activeTab === "settings") settingsTab();
      toast(
        hasSavedKey ? "Key saved on this device" : "Key set for this session",
      );
    }
  },
  forget: forgetKey,
  cancel: () => {
    controller?.abort();
    controller = null;
    files = [];
    close();
  },
  play: () => {
    if (index === game.cells.length) index = 0;
    playing = !playing;
    draw();
  },
  back: () => seek(index - 1),
  next: () => seek(index + 1),
  suggestion: (i) => {
    if (activeTab !== "review" || Number(i) !== index) return;
    const san = reviewSuggestion(playback(line, game.cells.length, index));
    if (san && position.moves().includes(san)) playMove(san);
  },
  go: (i) => seek(+i),
  speed: () => {
    speed = speed === 8 ? 1 : speed * 2;
    draw();
  },
  analysis: () => {
    pause();
    if (analysis.on) analysis.stop();
    else analysis.enable();
    draw();
  },
  flip: () => {
    flip = !flip;
    draw();
  },
  promote: (s) => playMove(s),
  undo: () => {
    const previous = undo.pop();
    if (previous) {
      game.cells = previous.cells;
      game.reviewed = previous.reviewed;
      game.replayLimit = previous.replayLimit;
      game.meta.Result = previous.result;
      index = previous.index;
      if (activeTab === "scan" && !game.cells.length) {
        recent = recent.filter((g) => g.id !== game.id);
        if (db)
          storage("delete", game.id).catch(() =>
            toast("Couldn’t clear the saved draft."),
          );
      } else save();
      validate(false);
    }
  },
  photo: () => showPhoto(),
  page: (i) => showPhoto(+i),
  moves,
  notation: () => {
    try {
      const san = $("#san").value.trim();
      const match = position
        .moves()
        .find((m) => engine.normalize(m) === engine.normalize(san));
      if (!match) throw Error();
      playMove(match);
    } catch {
      toast("Enter a legal move for this position.");
    }
  },
  insert: () => {
    beginMoveEdit();
    game.cells = game.cells.slice();
    game.cells.splice(index, 0, engine.blank());
    save();
    close();
    validate(false);
  },
  remove: () => {
    beginMoveEdit();
    game.cells = game.cells.filter((_, i) => i !== index);
    save();
    close();
    validate(false);
  },
  export: exportPanel,
  times: clocks,
  clockphoto: async (i) => {
    const row = $('[data-time="' + i + '"]').closest(".clockrow");
    if (row.querySelector("img")) {
      row.querySelector("img").remove();
      return;
    }
    const cell = game.cells[i];
    const image = document.createElement("img");
    const source = game.pages[cell.page];
    image.src =
      cell.local && cell.box
        ? renderPhoto(await imageFrom(source), cell.box, 900)
        : source;
    image.alt = "Scoresheet";
    row.append(image);
  },
  savetimes: () => {
    const readings = [...modal.querySelectorAll("[data-time]")];
    const invalid = readings.find(
      (el) => el.value.trim() && seconds(el.value.trim()) === null,
    );
    if (invalid) {
      invalid.focus();
      toast("Use minutes, m:ss or h:mm:ss");
      return;
    }
    const next = game.cells.slice();
    for (const el of readings) {
      const i = +el.dataset.time;
      const clock = el.value.trim();
      const confirmed =
        !next[i].local ||
        !clock ||
        modal.querySelector('[data-verified="' + i + '"]').checked;
      next[i] = {
        ...next[i],
        clock,
        clockChecked: confirmed,
        checkClock: !confirmed,
      };
    }
    game.cells = next;
    undo = [];
    save();
    draw();
    exportPanel();
  },
  copy: () => share("copy"),
  share: () => share("share"),
  download: () => share("download"),
  open: (i) => openGame(recent[i]),
  retryscan: () => scan(),
  retrylocal: () => scan(true),
  ...libraryActions,
  ...tabActions,
};
function seek(i) {
  pause();
  index = playback(line, game.cells.length, i).at;
  close();
  draw();
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-do]");
  if (!b) {
    if (e.detail === 0 && e.target.dataset.square && !playing)
      square(e.target.dataset.square);
    return;
  }
  const [action, arg] = b.dataset.do.split("-");
  if (
    ["moves", "photo", "export", "details", "options"].includes(action) &&
    playing
  ) {
    pause();
    if (action !== "options") draw();
  }
  Promise.resolve(actions[action](arg, b)).catch(() =>
    toast("Could not complete that action. Try again."),
  );
});
document.addEventListener("input", (e) => {
  if (e.target.id === "manual") {
    pasted = e.target.value;
    $('[data-do="start"]').disabled = !pasted.trim();
  }
  if (e.target.id === "query") {
    query = e.target.value;
    renderList();
  }
});
document.addEventListener("change", (e) => {
  const el = e.target;
  if (el.type === "file") {
    files = Array.from(el.files);
    el.value = "";
    if (files.length) {
      if (preferences.reader === "local") scan(true);
      else if (key || hasSavedKey) scan();
      else setup();
    }
    return;
  }
  if (el.matches("[data-clocks]")) {
    if (!modal.open && (activeTab === "scan" || activeTab === "settings"))
      return setClockDefault(el.checked);
    if ($("#outcome")) {
      el.previousElementSibling.textContent =
        "Clock times " + (el.checked ? "on" : "off");
      return;
    }
    if (game) {
      game.includeClocks = el.checked;
      save();
      draw();
      if (modal.open) exportPanel();
    } else {
      defaults = el.checked;
      library();
      try {
        localStorage.setItem("includeClocks", String(defaults));
      } catch {}
    }
  }
  if (el.id === "result") {
    game.meta.Result = el.value;
    save();
    refreshPGN();
  }
});
modal.addEventListener("input", (e) => {
  const k = e.target.dataset.field;
  if (e.target.dataset.time != null) {
    const verified = modal.querySelector(
      '[data-verified="' + e.target.dataset.time + '"]',
    );
    if (verified) verified.checked = !!e.target.value.trim();
  }
  if (e.target.matches("[data-rating]"))
    e.target.value = e.target.value.replace(/\D/g, "").slice(0, 4);
  if (k) {
    game.meta[k] = e.target.value;
    save();
    refreshPGN();
  }
});
modal.addEventListener("cancel", (e) => {
  e.preventDefault();
  actions.cancel();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && (playing || analysis.on)) {
    analysis.stop();
    pause();
    draw();
  }
});
async function init() {
  installLibraryEvents();
  try {
    db = await dbOpen();
    await purgeExpired();
    folders = (await storage("getAll", undefined, "folders")).sort((a, b) =>
      alphabet(a.name, b.name),
    );
    setInterval(
      () =>
        purgeExpired().catch(() => toast("Could not clean up expired games.")),
      DAY,
    );
    recent = (await storage("getAll"))
      .map(prepare)
      .sort((a, b) => b.updated - a.updated);
  } catch {
    toast("Device storage unavailable. Save PGNs before closing.");
  }
  try {
    hasSavedKey = !!(await vault("get"));
  } catch {}
  scanTab();
}
init();
