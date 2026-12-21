"use strict";
// No credentials are read for local scans. The sheet stays in this tab.
function scanWorker(worker, turns, signal, progress) {
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      worker.onmessage = worker.onerror = null;
      signal.removeEventListener("abort", abort);
    };
    const fail = () => {
      cleanup();
      reject(
        Error(
          "The on-device reader couldn’t load or stopped responding. Check your connection and try again.",
        ),
      );
    };
    const abort = () => {
      cleanup();
      reject(Error("Cancelled"));
    };
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(fail, 90000);
    };
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = fail;
    worker.onmessage = ({ data }) => {
      if (data.error) return fail();
      if (data.cells) {
        cleanup();
        resolve(data.cells);
        return;
      }
      reset();
      progress(data.progress, data.proof);
    };
    reset();
    worker.postMessage(turns);
  });
}
function sheetPixels(im, limit) {
  const canvas = document.createElement("canvas"),
    ratio = Math.min(1, limit / Math.max(im.naturalWidth, im.naturalHeight));
  const w = (canvas.width = Math.round(im.naturalWidth * ratio)),
    h = (canvas.height = Math.round(im.naturalHeight * ratio));
  const ctx = canvas.getContext("2d");
  ctx.drawImage(im, 0, 0, w, h);
  const pixels = SheetVision.gray(ctx.getImageData(0, 0, w, h).data, w, h);
  canvas.width = canvas.height = 1;
  return pixels;
}
function lastWritten(turns) {
  // A signature sometimes touches the bottom of an otherwise blank column.
  // Expose the proposed end on the preview so the user can override it.
  let last = turns.findLastIndex((t) => t.ink);
  while (last > 6) {
    const start = turns[last - 1].ink ? last - 1 : last;
    if (turns.slice(start - 3, start).some(t => t.ink)) break;
    const prior = turns.findLastIndex((t, i) => i < start && t.ink);
    if (prior < 0) break;
    last = prior;
  }
  return last + 1;
}
function alignSheet(jpg, image, found, signal, pageNo) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(Error("Cancelled"));
    const original =
      found ||
      SheetVision.manual(
        [
          [0.09, 0.18],
          [0.91, 0.18],
          [0.05, 0.85],
          [0.95, 0.85],
        ],
        2,
        30,
      );
    let grid = original,
      corners,
      active = 0,
      turns;
    const page = files.length > 1 ? " · " + pageNo + "/" + files.length : "";
    dialog(
      heading("Check grid" + page, "cancel") +
        `<p>Select a corner and tap its position on the photo. Use the arrows for small adjustments. Include row numbers, skip headings.</p>
    <div class="grid-preview"><img id="sheet-preview" src="${jpg}" alt="Scoresheet"><canvas id="grid-overlay" width="${image.w}" height="${image.h}" aria-label="Grid alignment"></canvas></div>
    <div class="nudge">
     <select id="corner" aria-label="Corner to adjust"><option>Top left</option><option>Top right</option><option>Bottom left</option><option>Bottom right</option></select>
     <button data-step="0" aria-label="Move left">←</button><button data-step="1" aria-label="Move up">↑</button><button data-step="2" aria-label="Move down">↓</button><button data-step="3" aria-label="Move right">→</button>
    </div>
    <div class="alignment-fields">
     <label>Columns<select id="panels"><option value="1">1 pair</option><option value="2">2 pairs</option></select></label>
     <label>Rows per pair<input type="number" id="rows" inputmode="numeric" min="1" max="100"></label>
     <label>Last move<input type="number" id="last-number" inputmode="numeric" min="1" max="200"></label>
     <label>Last side<select id="last-side"><option value="1">White</option><option value="2">Black</option></select></label>
    </div>
    <label class="remember"><input id="time-column" type="checkbox" checked>Times written beside moves</label>
    <label class="remember"><input id="verify-all" type="checkbox">Review every move</label>
    <p id="alignment-note" role="status"></p>
    <div class="row"><button data-align="reset">Reset</button><button class="primary wide" data-align="read">${icon("scan")} Read on device</button></div>`,
    );
    modal.className = "alignment";
    const overlay = $("#grid-overlay"),
      ctx = overlay.getContext("2d"),
      w = image.w,
      h = image.h;
    const rowInput = $("#rows"),
      pairInput = $("#panels"),
      endInput = $("#last-number"),
      sideInput = $("#last-side"),
      times = $("#time-column");
    const note = $("#alignment-note");
    const corner = $("#corner");
    $("#verify-all").checked = preferences.review === "all";
    corner.onchange = () => {
      active = corner.selectedIndex;
      render();
    };
    const abort = () => {
      reject(Error("Cancelled"));
    };
    signal.addEventListener("abort", abort, { once: true });
    function render() {
      ctx.clearRect(0, 0, w, h);
      const unit = w / 350;
      function path(points) {
        ctx.beginPath();
        points.forEach(([x, y], i) =>
          i ? ctx.lineTo(x * w, y * h) : ctx.moveTo(x * w, y * h),
        );
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(217,82,16,.82)";
      ctx.lineWidth = Math.max(1, unit * 0.9);
      for (const row of grid.lines) path(row);
      ctx.lineWidth = 1.6 * unit;
      for (let i = 0; i <= grid.panels * 3; i++)
        path(grid.lines.map((line) => line[i]));
      const end = +endInput.value - 1;
      if (end >= 0 && end < grid.rows * grid.panels) {
        const r = end % grid.rows,
          s = Math.floor(end / grid.rows) * 3 + Number(sideInput.value);
        const [a, b] = grid.lines[r].slice(s, s + 2),
          [c, d] = grid.lines[r + 1].slice(s, s + 2);
        ctx.fillStyle = "rgba(217,98,43,.46)";
        path([a, b, d, c, a]);
        ctx.fill();
      }
      for (const [i, [x, y]] of corners.entries()) {
        ctx.beginPath();
        ctx.arc(x * w, y * h, (i === active ? 10 : 6) * unit, 0, Math.PI * 2);
        ctx.fillStyle = i === active ? "#d9622b" : "#1a1a1a";
        ctx.fill();
        ctx.strokeStyle = "#fff";
        ctx.stroke();
      }
    }
    function update() {
      turns = SheetVision.extract(image, grid, times.checked);
      const end = lastWritten(turns);
      endInput.value = end ? Math.ceil(end / 2) : "";
      sideInput.value = end % 2 ? "1" : "2";
      endInput.max = grid.rows * grid.panels;
      note.textContent = end
        ? "Check the highlighted last turn."
        : "Enter the last written move and side.";
      render();
    }
    function reset() {
      grid = original;
      corners = [
        grid.lines[0][0],
        grid.lines[0].at(-1),
        grid.lines.at(-1)[0],
        grid.lines.at(-1).at(-1),
      ];
      pairInput.value = grid.panels;
      rowInput.value = grid.rows;
      update();
    }
    function adjust() {
      if (!rowInput.value || !rowInput.validity.valid) return;
      grid = SheetVision.manual(corners, +pairInput.value, +rowInput.value);
      update();
    }
    rowInput.onchange = pairInput.onchange = adjust;
    times.onchange = update;
    endInput.oninput = sideInput.onchange = render;
    function point(e) {
      const box = overlay.getBoundingClientRect();
      return [
        Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)),
        Math.max(0, Math.min(1, (e.clientY - box.top) / box.height)),
      ];
    }
    function place(p) {
      const old = corners[active];
      if (p.some(n => n < 0 || n > 1) ||
          (p[0] - corners[active ^ 1][0]) * (active % 2 ? 1 : -1) < 0.2 ||
          (p[1] - corners[active ^ 2][1]) * (active < 2 ? -1 : 1) < 0.12) {
        note.textContent = "Choose the matching corner first.";
        return;
      }
      // Preserve the detected curvature and column widths when nudging.
      grid = { ...grid, lines: grid.lines.map((row, i) =>
        row.map(([x, y]) => {
          const u = (x - row[0][0]) / (row.at(-1)[0] - row[0][0]);
          const v = i / grid.rows;
          const k = (active % 2 ? u : 1-u) * (active < 2 ? 1-v : v);
          return [x + k * (p[0] - old[0]), y + k * (p[1] - old[1])];
        })) };
      corners[active] = p;
      update();
    }
    overlay.onclick = e => place(point(e));
    for (const [i, [dx, dy]] of [[-1,0],[0,-1],[0,1],[1,0]].entries()) {
      $('[data-step="' + i + '"]').onclick = () => {
        const [x, y] = corners[active];
        place([x + dx / overlay.clientWidth, y + dy / overlay.clientHeight]);
      };
    }
    $('[data-align="reset"]').onclick = reset;
    $('[data-align="read"]').onclick = () => {
      if (!rowInput.value || !rowInput.validity.valid) {
        rowInput.focus();
        return;
      }
      if (!endInput.value || !endInput.validity.valid) {
        endInput.focus();
        return;
      }
      const count = 2 * (+endInput.value - 1) + Number(sideInput.value);
      const selected = turns.slice(0, count);
      if (!selected.some((t) => t.ink)) {
        note.textContent =
          "No handwriting detected. Check the grid or use a clearer photo.";
        return;
      }
      if (!defaults) for (const t of selected) t.time = null;
      signal.removeEventListener("abort", abort);
      resolve({ turns: selected, reviewAll: $("#verify-all").checked });
    };
    reset();
  });
}
function findTable(im) {
  const grid = SheetVision.detect(sheetPixels(im, 850));
  if (grid?.reliable || Math.max(im.naturalWidth, im.naturalHeight) <= 850)
    return grid;
  const retry = SheetVision.detect(sheetPixels(im, 1280));
  return retry?.reliable ? retry : grid || retry;
}
function automaticTurns(image, grid) {
  if (!grid?.reliable) return null;
  const all = SheetVision.extract(image, grid, true);
  const count = lastWritten(all);
  const turns = all.slice(0, count);
  if (count < 4 || !turns[0].ink || !turns[count-2].ink ||
      turns.filter(t => t.ink).length < count * 0.9) return null;
  return turns;
}
// Independent visual check for Gemini. A missed row, an unavailable
// worker or a timeout means review, never an inferred confirmation.
async function scanEvidence(file, signal, workerForScan, readings) {
  const url = URL.createObjectURL(file);
  let turns;
  try {
    const im = await imageFrom(url);
    if (signal.aborted) return null;
    const grid = findTable(im);
    if (!grid?.reliable) return null;
    turns = automaticTurns(sheetPixels(im, 2450), grid);
  } finally {
    URL.revokeObjectURL(url);
  }
  if (!turns || signal.aborted) return null;
  for (const turn of turns) {
    turn.time = turn.alternate = null;
    turn.verifyOnly = true;
  }
  readings.length = turns.length;
  return scanWorker(workerForScan(), turns, signal, (n, proof) => {
    readings[n - 1] = proof;
  });
}
async function readLocal(file, signal, status, pageNo, workerForScan) {
  const url = URL.createObjectURL(file);
  let image, jpg, grid;
  try {
    const im = await imageFrom(url);
    if (signal.aborted) throw Error("Cancelled");
    jpg = renderPhoto(im, [0, 0, 1, 1], 2100, 0.92);
    grid = findTable(im);
    image = sheetPixels(im, 2450);
  } finally {
    URL.revokeObjectURL(url);
  }
  const auto = preferences.alignment === "check" ? null : automaticTurns(image, grid);
  if (auto && !defaults) for (const t of auto) t.time = null;
  const { turns, reviewAll } = auto
    ? { turns: auto, reviewAll: preferences.review === "all" }
    : await alignSheet(jpg, image, grid, signal, pageNo);
  if (signal.aborted) throw Error("Cancelled");
  status(
    "Loading the on-device reader",
    "The first download is about 23 MB. Your photos stay on this device.",
  );
  const worker = workerForScan();
  const cells = await scanWorker(worker, turns, signal, (n) => {
    const message = $("#scan-status");
    if (message)
      message.textContent = "Reading turn " + n + " of " + turns.length;
  });
  // Keep an empty slot in sequence even if the model sees a grid mark.
  for (const [i, cell] of cells.entries())
    if (reviewAll || turns[i].ink === false) cell.reviewAll = true;
  return { page: { cells, meta: {}, first: 1 }, jpg };
}
