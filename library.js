const DAY = 86400000,
  retention = 30 * DAY;
let folders = [],
  inTrash = false,
  selectedGame,
  selectedFolder,
  editingGame,
  movingGame;
const activeGames = () => recent.filter((g) => g.deletedAt == null);
const deletedGames = () =>
  recent
    .filter((g) => g.deletedAt != null)
    .sort((a, b) => b.deletedAt - a.deletedAt);
const folderById = (id) => folders.find((f) => f.id === id);
const scopedGames = () =>
  activeGames().filter(
    (g) =>
      preferences.folder === null || (g.folderId || "") === preferences.folder,
  );
const normal = (s) => s.trim().normalize("NFC").toLowerCase();

// Called only on copies during the version change. The IndexedDB upgrade
// transaction commits the new records and schema together or rolls both back.
function migrateRecord(g) {
  const m = { ...g.meta },
    next = {
      ...g,
      meta: m,
      folderId: g.folderId ?? null,
      deletedAt: g.deletedAt ?? null,
    };
  const black = /^(black|b)$/i.test(
    String(g.myColor ?? g.color ?? m.myColor ?? m.color ?? "").trim(),
  );
  const mine = black ? "Black" : "White",
    theirs = black ? "White" : "Black";
  const assign = (side, value) => {
    if (!clean(m[side]) && typeof value === "string") m[side] = clean(value);
    if (typeof m[side] === "string") m[side] = m[side].trim();
  };
  assign(mine, g.myName ?? m.myName);
  assign(theirs, g.opponent ?? m.opponent);
  for (const k of ["color", "myColor", "myName", "opponent"]) {
    delete next[k];
    delete m[k];
  }
  return next;
}

function commitLibrary({ games = [], remove = [], putFolder, removeFolder }) {
  if (!db) return Promise.reject(Error("Storage unavailable"));
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["games", "folders"], "readwrite");
    const records = tx.objectStore("games"),
      dirs = tx.objectStore("folders");
    tx.onabort = () => reject(tx.error || Error("Update cancelled"));
    tx.oncomplete = () => {
      for (const g of games) {
        const current = recent.find((item) => item.id === g.id);
        if (current) Object.assign(current, g);
        else recent.unshift(g);
      }
      if (remove.length) recent = recent.filter((g) => !remove.includes(g.id));
      if (removeFolder) folders = folders.filter((f) => f.id !== removeFolder);
      if (putFolder) {
        folders = folders.filter((f) => f.id !== putFolder.id);
        folders.push(putFolder);
        folders.sort((a, b) => alphabet(a.name, b.name));
      }
      resolve();
    };
    try {
      for (const g of games) records.put(g);
      for (const id of remove) records.delete(id);
      if (putFolder) dirs.put(putFolder);
      if (removeFolder) dirs.delete(removeFolder);
    } catch (e) {
      tx.abort();
      reject(e);
    }
  });
}
async function purgeExpired() {
  if (!db) return;
  // Read the current records inside the same transaction as deletion, so a
  // restore in a different tab cannot be overwritten by this tab's cache.
  const expired = await new Promise((resolve, reject) => {
    const ids = [],
      tx = db.transaction("games", "readwrite");
    const req = tx
      .objectStore("games")
      .index("deletedAt")
      .openCursor(IDBKeyRange.upperBound(Date.now() - retention));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      ids.push(cursor.primaryKey);
      cursor.delete();
      cursor.continue();
    };
    tx.oncomplete = () => resolve(ids);
    tx.onabort = () => reject(tx.error);
  });
  if (!expired.length) return;
  recent = recent.filter((g) => !expired.includes(g.id));
  if (expired.includes(game?.id)) trashScreen();
  else if (!game && app.className) {
    if (activeTab === "settings" && !inTrash) return settingsTab();
    if (inTrash) trashScreen();
    else library();
  }
}
function optionsButton(g) {
  return button(
    "options-" + recent.indexOf(g),
    "Game options",
    "more",
    "solo more",
  );
}
function listRow(g) {
  const count = Math.ceil(g.cells.length / 2),
    deleted = g.deletedAt != null;
  const days = deleted
    ? Math.max(1, Math.ceil((g.deletedAt + retention - Date.now()) / DAY))
    : 0;
  const when = deleted
    ? new Date(g.deletedAt)
        .toLocaleDateString("en-GB", {
          weekday: "short",
          day: "numeric",
          month: "short",
        })
        .replace(",", "")
    : "";
  const detail = deleted
    ? `Deleted ${when}, deletes in ${days} ${days === 1 ? "day" : "days"}`
    : `${formattedDate(g)}, ${count} ${count === 1 ? "move" : "moves"}`;
  return `<div class="game-row"><button class="entry" data-do="open-${recent.indexOf(g)}"><span><b>${esc(title(g))}</b><small class="${deleted && days <= 3 ? "soon" : ""}">${esc(detail)}</small>${!deleted && tournament(g) ? `<small>${esc(tournament(g))}</small>` : ""}</span><span class="result">${deleted ? "" : resultName(g.meta.Result)}</span></button>${optionsButton(g)}</div>`;
}
function filters() {
  return [...new Set(scopedGames().map(tournament))].sort(byName);
}
function renderList() {
  const games = visibleGames(),
    deleted = deletedGames().length;
  const empty = preferences.folder !== null && !scopedGames().length;
  $("#count").textContent = gameCount(games.length);
  $("#games").innerHTML =
    groups(games)
      .map(
        ({ name, items }) =>
          (name ? `<h3>${esc(name)}, ${gameCount(items.length)}</h3>` : "") +
          items.map(listRow).join(""),
      )
      .join("") +
    (empty
      ? `<div class="empty"><h2>This folder is empty</h2><p>Move games here from the menu.</p>${button("allgames", "Go to all games")}</div>`
      : !games.length && scopedGames().length
        ? "<p>No matching games.</p>"
        : "") +
    `<button class="entry practice" data-do="demo"><span><b>Practice game</b><small>Correct a move on the board</small></span>${icon("next")}</button>` +
    (deleted
      ? button("trash", "Recently deleted, " + deleted, null, "quiet wide")
      : "");
}
function folderStrip() {
  const chip = (id, name, i) => {
    const count = activeGames().filter((g) =>
      !id ? !g.folderId : g.folderId === id,
    ).length;
    return `<span class="folder-pill ${preferences.folder === id ? "picked-folder" : ""}"><button aria-pressed="${preferences.folder === id}" data-do="folder-${i}">${esc(name)} <span>${count}</span></button>${id ? button("foldermenu-" + i, "Folder options for " + name, "more", "solo") : ""}</span>`;
  };
  return `<nav class="folders" aria-label="Game folders"><span class="folder-pill ${preferences.folder === null ? "picked-folder" : ""}"><button data-do="allgames" aria-pressed="${preferences.folder === null}">All games <span>${activeGames().length}</span></button></span>${folders.map((f, i) => chip(f.id, f.name, i)).join("")}${folders.length ? chip("", "Unfiled", "none") : ""}<span class="folder-pill">${button("newfolder", "New folder", "plus")}</span></nav>`;
}
function selectFolder(id) {
  preferences.folder = id;
  preferences.filter = null;
  query = "";
  searching = false;
  remember();
  library();
}
function trashScreen() {
  pause();
  job++;
  inTrash = true;
  game = null;
  close();
  const deleted = deletedGames();
  app.className = "trash";
  app.innerHTML = `<header>${button(activeTab === "settings" ? "tabsettings" : "home", activeTab === "settings" ? "Settings" : "Your games", "back", "solo")}${deleted.length ? button("purgeall", "Delete all", null, "danger") : ""}</header>
 <h1>Recently deleted</h1><p>Games are removed for good after 30 days.</p>
 ${deleted.length ? deleted.map(listRow).join("") : '<div class="empty"><h2>Nothing deleted</h2><p>Games you delete show up here for 30 days.</p></div>'}`;
  window.scrollTo(0, 0);
}
function refreshView() {
  close();
  if (game) draw();
  else if (inTrash) trashScreen();
  else if (activeTab === "settings") settingsTab();
  else library();
}
function showMenu(anchor, name, choices) {
  const box = anchor.getBoundingClientRect();
  dialog(
    `<div class="menu-head">${heading(name)}</div><div class="option-list" aria-label="${esc(name)}">${choices.map(([id, text, symbol, cls = ""]) => button(id, text, symbol, "wide " + cls)).join("")}</div>`,
  );
  modal.className = "options";
  if (window.matchMedia("(min-width:650px)").matches) {
    modal.style.left =
      Math.max(
        8,
        Math.min(
          box.right - modal.offsetWidth,
          innerWidth - modal.offsetWidth - 8,
        ),
      ) + "px";
    modal.style.top =
      Math.max(
        8,
        Math.min(box.bottom + 4, innerHeight - modal.offsetHeight - 8),
      ) + "px";
  }
  modal.querySelector(".option-list button").focus({ preventScroll: true });
}
function gameOptions(i, anchor) {
  selectedGame = recent[i] || game;
  if (!selectedGame) return;
  if (selectedGame.deletedAt != null)
    return showMenu(anchor, "Game options", [
      ["restore", "Restore", "undo"],
      ["purgeone", "Delete now", "trash", "danger"],
    ]);
  showMenu(anchor, "Game options", [
    ["edit", "Edit details", "edit"],
    ["move", "Move to folder", "folder"],
    ["rowexport", "Export", "share"],
    ["delete", "Delete game", "trash", "danger"],
  ]);
}
function folderOptions(i, anchor) {
  selectedFolder = folders[i];
  showMenu(anchor, selectedFolder.name, [
    ["rename", "Rename", "edit"],
    ["deletefolder", "Delete folder", "trash", "danger"],
  ]);
}
function folderForm(folder = null, target = null) {
  selectedFolder = folder;
  movingGame = target;
  dialog(
    heading(folder ? "Rename folder" : "New folder") +
      `<label>Folder name<input id="folder-name" maxlength="40" placeholder="Spring Open 2026" value="${esc(folder?.name)}" aria-describedby="folder-error"></label><p id="folder-error" role="alert"></p>` +
      button("savefolder", folder ? "Save" : "Create", null, "primary wide") +
      button("close", "Cancel", null, "wide"),
  );
  $("#folder-name").focus();
}
async function saveFolder() {
  const input = $("#folder-name"),
    name = input.value.trim();
  const invalid = !name || name.length > 40;
  if (
    invalid ||
    folders.some(
      (f) => f.id !== selectedFolder?.id && normal(f.name) === normal(name),
    )
  ) {
    $("#folder-error").textContent = invalid
      ? "Enter a name between 1 and 40 characters."
      : "That name's already taken. Try another.";
    input.focus();
    return;
  }
  const dir = selectedFolder
    ? { ...selectedFolder, name }
    : { id: crypto.randomUUID(), name, createdAt: Date.now() };
  const target = movingGame;
  await commitLibrary({
    putFolder: dir,
    games: target ? [{ ...target, folderId: dir.id }] : [],
  });
  if (!target && !selectedFolder) {
    close();
    selectFolder(dir.id);
  } else {
    refreshView();
    if (target) toast("Moved to " + name);
  }
}
function movePicker() {
  const current = selectedGame.folderId || null;
  const row = (id, name, i) =>
    `<button class="folder-choice" role="radio" aria-checked="${current === id}" data-do="file-${i}">${esc(name)}${current === id ? icon("check") : ""}</button>`;
  dialog(
    heading("Move to folder") +
      `<div role="radiogroup" aria-label="Folder">${row(null, "Unfiled", "none")}${folders.map((f, i) => row(f.id, f.name, i)).join("")}</div>` +
      button("newmove", "New folder", "plus", "wide"),
  );
}
async function fileGame(i) {
  const target = folders[i];
  await commitLibrary({
    games: [{ ...selectedGame, folderId: target?.id || null }],
  });
  refreshView();
  toast("Moved to " + (target?.name || "Unfiled"));
}
function deleteFolderPrompt() {
  dialog(
    heading("Delete " + selectedFolder.name + "?") +
      "<p>Keep games moves them to Unfiled. Delete games too moves them to Recently deleted for 30 days.</p>" +
      button("keepgames", "Keep games", null, "primary wide") +
      button("dropgames", "Delete games too", "trash", "wide danger") +
      button("close", "Cancel", null, "wide"),
  );
  modal.querySelector('[data-do="keepgames"]').focus();
}
async function removeFolder(withGames) {
  const id = selectedFolder.id;
  const affected = activeGames().filter((g) => g.folderId === id);
  const now = Date.now();
  await commitLibrary({
    removeFolder: id,
    games: affected.map((g) =>
      withGames ? { ...g, deletedAt: now } : { ...g, folderId: null },
    ),
  });
  if (preferences.folder === id) {
    preferences.folder = null;
    remember();
  }
  refreshView();
  if (withGames && affected.length) offerUndo(affected);
}
let batch = [],
  undoTimeout;
function dismissUndo() {
  clearTimeout(undoTimeout);
  batch = [];
  $("#delete-toast").hidden = true;
}
function offerUndo(games) {
  const snack = $("#delete-toast");
  batch = [...new Set([...batch, ...games.map((g) => g.id)])];
  snack.innerHTML = `<span>${batch.length === 1 ? "Game deleted" : batch.length + " games deleted"}</span>${button("recover", "Undo")}`;
  snack.hidden = false;
  clearTimeout(undoTimeout);
  undoTimeout = setTimeout(dismissUndo, 6000);
}
async function softDelete(target) {
  if (!target || target.deletedAt != null) return;
  await commitLibrary({ games: [{ ...target, deletedAt: Date.now() }] });
  if (activeTab === "scan") scanTab(true);
  else if (game) home();
  else refreshView();
  offerUndo([target]);
}
async function restoreGames(list) {
  const games = list
    .filter((g) => g.deletedAt != null)
    .map((g) => ({
      ...g,
      deletedAt: null,
      folderId: folderById(g.folderId)?.id || null,
    }));
  if (!games.length) return;
  await commitLibrary({ games });
  dismissUndo();
  if (game && games.some((g) => g.id === game.id)) trashScreen();
  else refreshView();
  toast(
    games.length === 1 ? "Game restored" : games.length + " games restored",
  );
}
let pendingRemoval = [];
function purgePrompt(all) {
  pendingRemoval = (all ? deletedGames() : [selectedGame]).map((g) => g.id);
  dialog(
    heading(all ? "Delete all games for good?" : "Delete game for good?") +
      `<p>${all ? "" : esc(title(selectedGame)) + " · "}This can't be undone.</p>` +
      button("close", "Cancel", null, "wide soft") +
      button(
        "permanent",
        all ? "Delete all" : "Delete now",
        "trash",
        "wide danger",
      ),
  );
  modal.querySelector(".soft").focus();
}
async function permanent() {
  const remove = deletedGames()
    .filter((g) => pendingRemoval.includes(g.id))
    .map((g) => g.id);
  await commitLibrary({ remove });
  pendingRemoval = [];
  dismissUndo();
  trashScreen();
}

function suggestions(input) {
  const box = $("#suggestions");
  if (!input?.dataset?.suggest) {
    box?.remove();
    return;
  }
  const names =
    input.dataset.suggest === "event"
      ? activeGames().map(tournament)
      : activeGames().flatMap((g) => [
          clean(g.meta.White),
          clean(g.meta.Black),
        ]);
  const term = normal(input.value);
  const unique = new Map();
  for (const name of names) {
    const k = normal(name);
    if (k && k !== term && k.includes(term) && !unique.has(k))
      unique.set(k, name);
  }
  box?.remove();
  if (!unique.size) return;
  input.insertAdjacentHTML(
    "afterend",
    `<div id="suggestions" class="suggestions">${[...unique.values()].map((s, i) => button("suggest-" + i, s)).join("")}</div>`,
  );
}
function chooseSuggestion(i) {
  const box = $("#suggestions"),
    field = box.previousElementSibling;
  field.value = box.children[i].textContent;
  field.focus();
  $("#suggestions")?.remove();
}
function details(target = game) {
  editingGame = target;
  const m = target.meta;
  const field = (id, name, value, kind = "") =>
    `<div class="field"><label for="${id}">${name}</label><input id="${id}" autocomplete="off" ${kind ? `data-suggest="${kind}"` : ""} maxlength="120" value="${esc(value)}"></div>`;
  dialog(
    heading("Game details") +
      `<div class="details">
 ${field("tournament", "Tournament", clean(m.Event), "event")}
 <div class="date-row">${field("round", "Round", clean(m.Round))}<label>Date<input id="date" type="date" value="${m.Date.replaceAll(".", "-")}"></label></div>
 ${playerFields(m)}
 <label>Result<select id="outcome">${["1-0", "0-1", "1/2-1/2", "*"].map((v) => `<option value="${v}" ${m.Result === v ? "selected" : ""}>${v === "*" ? "Unfinished" : resultName(v)}</option>`).join("")}</select></label>
 </div>${toggle(target.includeClocks)}${button("savedetails", "Save details", null, "wide primary")}
 ${recent.includes(target) ? button("deletedetails", "Delete game", "trash", "wide danger") : ""}`,
  );
}
async function saveDetails() {
  const value = (id) => $("#" + id).value.trim();
  const target = editingGame;
  const meta = {
    ...target.meta,
    Event: value("tournament"),
    Round: value("round"),
    Date:
      value("date").replaceAll("-", ".") || localDate(new Date(target.created)),
    White: value("white-name"),
    Black: value("black-name"),
    WhiteElo: value("white-elo"),
    BlackElo: value("black-elo"),
    Result: value("outcome"),
  };
  const update = {
    ...target,
    meta,
    includeClocks: modal.querySelector("[data-clocks]").checked,
    updated: Date.now(),
  };
  if (target.demo) Object.assign(target, update);
  else if (target === game && !recent.includes(target)) {
    Object.assign(target, update);
    if (activeTab === "scan") {
      target.detailsEntered = true;
      setClockDefault(target.includeClocks);
    }
    if (activeTab !== "scan" || target.cells.length) save();
  } else await commitLibrary({ games: [update] });
  refreshView();
}

Object.assign(paths, {
  more: "M12 5h.01M12 12h.01M12 19h.01",
  folder:
    "M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
  edit: "m4 16 12-12 4 4-12 12-5 1zM14 6l4 4",
});
const libraryActions = {
  trash: trashScreen,
  allgames: () => selectFolder(null),
  folder: (i) => selectFolder(folders[i]?.id || ""),
  foldermenu: folderOptions,
  newfolder: () => folderForm(),
  rename: () => folderForm(selectedFolder),
  newmove: () => folderForm(null, selectedGame),
  savefolder: saveFolder,
  deletefolder: deleteFolderPrompt,
  keepgames: () => removeFolder(false),
  dropgames: () => removeFolder(true),
  options: gameOptions,
  edit: () => details(selectedGame),
  move: movePicker,
  file: fileGame,
  rowexport: () => {
    if (!selectedGame.cells.length) {
      toast("Add a move before exporting.");
      return;
    }
    if (game === selectedGame) {
      exportPanel();
      return;
    }
    openGame(selectedGame, false, false, exportPanel);
  },
  delete: () => softDelete(selectedGame),
  deletedetails: () => softDelete(editingGame),
  recover: () =>
    restoreGames(deletedGames().filter((g) => batch.includes(g.id))),
  restore: () => restoreGames([game || selectedGame]),
  purgeall: () => purgePrompt(true),
  purgeone: () => purgePrompt(false),
  permanent: permanent,
  suggest: chooseSuggestion,
};

function installLibraryEvents() {
  // Keep a playback redraw from removing a header button under the finger.
  app.addEventListener("pointerdown", (e) => {
    if (playing && e.target.closest("header button")) pause();
  });
  modal.addEventListener("input", (e) => {
    if (e.target.dataset.suggest) suggestions(e.target);
  });
  modal.addEventListener("focusin", (e) => {
    if (!e.target.closest("#suggestions")) suggestions(e.target);
  });
  modal.addEventListener("click", (e) => {
    if (e.target === modal) {
      const rect = modal.getBoundingClientRect();
      if (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      )
        actions.cancel();
    }
  });
  modal.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.id === "folder-name") {
      e.preventDefault();
      modal.querySelector('[data-do="savefolder"]').click();
      return;
    }
    if (e.key === "Escape" && $("#suggestions")) {
      e.preventDefault();
      $("#suggestions").remove();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key))
      return;
    if (e.target.dataset.suggest || e.target.closest("#suggestions")) {
      const box = $("#suggestions");
      if (!box || e.key === "ArrowLeft" || e.key === "ArrowRight") return;
      const sequence = [box.previousElementSibling, ...box.children];
      e.preventDefault();
      sequence[
        (sequence.indexOf(e.target) +
          (e.key === "ArrowDown" ? 1 : -1) +
          sequence.length) %
          sequence.length
      ].focus();
      return;
    }
    if (e.target.matches("textarea,select,input")) return;
    const buttons = [
      ...modal.querySelectorAll("button:not([disabled])"),
    ].filter((b) => b.offsetWidth);
    if (!buttons.length) return;
    const offset = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1;
    e.preventDefault();
    buttons[
      (buttons.indexOf(e.target) + offset + buttons.length) % buttons.length
    ].focus();
  });
  let hold,
    start,
    skipClick = false;
  function cancelHold() {
    clearTimeout(hold);
    start = null;
  }
  app.addEventListener("pointerdown", (e) => {
    skipClick = false;
    const chip = e.target.closest('[data-do^="folder-"]');
    if (e.pointerType !== "touch" || !chip) return;
    const i = chip.dataset.do.split("-")[1];
    if (!folders[i]) return;
    start = [e.clientX, e.clientY];
    hold = setTimeout(() => {
      skipClick = true;
      cancelHold();
      folderOptions(i, chip);
    }, 550);
  });
  app.addEventListener("pointermove", (e) => {
    if (start && Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 9)
      cancelHold();
  });
  for (const name of ["pointerup", "pointercancel"])
    app.addEventListener(name, cancelHold);
  app.addEventListener(
    "click",
    (e) => {
      if (skipClick && e.target.closest(".folders")) {
        e.stopPropagation();
        e.preventDefault();
        skipClick = false;
      }
    },
    true,
  );
}
