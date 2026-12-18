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
      progress(data.progress);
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
  if (last > 6 && !turns.slice(last - 5, last).some((t) => t.ink))
    last = turns.findLastIndex((t, i) => i < last && t.ink);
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
      active = -1,
      turns;
    const page = files.length > 1 ? " · " + pageNo + "/" + files.length : "";
    dialog(
      heading("Check grid" + page, "cancel") +
        `<p>${found ? "Check the lines." : "Grid unclear. Align the corners before reading."} Drag the dots around the numbered rows. Include the numbers and leave out the headings.</p>
    <div class="grid-preview"><img id="sheet-preview" src="${jpg}" alt="Scoresheet"><canvas id="grid-overlay" width="${image.w}" height="${image.h}" aria-label="Grid alignment"></canvas></div>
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
      for (const [x, y] of corners) {
        ctx.beginPath();
        ctx.arc(x * w, y * h, 7 * unit, 0, Math.PI * 2);
        ctx.fillStyle = "#d9622b";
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
    overlay.onpointerdown = (e) => {
      if (!e.isPrimary) return;
      const [x, y] = point(e);
      active = corners.findIndex(
        ([a, b]) =>
          Math.hypot(
            (x - a) * overlay.clientWidth,
            (y - b) * overlay.clientHeight,
          ) < 36,
      );
      if (active !== -1) overlay.setPointerCapture(e.pointerId);
    };
    overlay.onpointermove = (e) => {
      if (active === -1 || !e.isPrimary) return;
      const p = point(e);
      if (
        (p[0] - corners[active ^ 1][0]) * (active % 2 ? 1 : -1) < 0.2 ||
        (p[1] - corners[active ^ 2][1]) * (active < 2 ? -1 : 1) < 0.12
      )
        return;
      corners[active] = p;
      grid = SheetVision.manual(corners, grid.panels, grid.rows);
      render();
    };
    overlay.onpointerup = overlay.onpointercancel = () => {
      if (active !== -1) update();
      active = -1;
    };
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
async function readLocal(file, signal, status, pageNo, workerForScan) {
  const url = URL.createObjectURL(file);
  let image, jpg, grid;
  try {
    const im = await imageFrom(url);
    if (signal.aborted) throw Error("Cancelled");
    jpg = renderPhoto(im, [0, 0, 1, 1], 2100, 0.92);
    grid = SheetVision.detect(sheetPixels(im, 850));
    image = sheetPixels(im, 2450);
  } finally {
    URL.revokeObjectURL(url);
  }
  const { turns, reviewAll } = await alignSheet(
    jpg,
    image,
    grid,
    signal,
    pageNo,
  );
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
  if (reviewAll) for (const cell of cells) cell.reviewAll = true;
  return { page: { cells, meta: {}, first: 1 }, jpg };
}
