"use strict";

// ---------------------------------------------------------------------
//  Saved compositions — JSON files on the server, shared by every
//  client. The list is re-fetched whenever the drawer opens, so changes
//  made on another device show up without any sync machinery.
// ---------------------------------------------------------------------
let saved = [];

async function refreshSaved() {
  try { saved = await api("GET", "/mosaics"); }
  catch (e) { /* server unreachable: keep the last list we had */ }
  renderSaved();
}

// The composition a saved file describes. Files from older versions are
// converted: a tile mosaic becomes its videos always on screen, locked
// where the tiles were; the first regia becomes its folders.
function compositionOf(m) {
  if (m.kind === "regia") return m.regia;
  if (m.kind === "smart") {
    const s = m.smart || {};
    return { ...s, clips: (s.sources || []).map(scope => ({ scope })) };
  }
  const clips = [];
  for (const t of m.tiles || []) {
    const scopes = t.scopes || [t.scope || ""];
    if (scopes.length === 1) {
      const scope = scopes[0];
      clips.push({ scope, range: t.ranges?.[scope] || null, prominence: 1,
                   full: t.mode === "full",
                   lock: { x: t.x / 12, y: t.y / 12, w: t.w / 12, h: t.h / 12 } });
    } else {
      for (const scope of scopes) clips.push({ scope });
    }
  }
  return { clips, density: MAX_CELLS };
}

async function savedCall(method, m, okMsg) {
  try {
    await api(method, `/mosaics/${encodeURIComponent(m.id)}`, method === "PUT" ? m : null);
    if (okMsg) toast(okMsg);
  } catch (e) {
    toast(e.message);
  }
  refreshSaved();
}

// Save what is playing. Same name as the composition it was opened from:
// that one is updated; a new name makes a new one.
function saveComposition() {
  const comp = Regia.snapshot();
  if (!comp.clips.length) { toast("La regia è vuota: trascina qualche video"); return; }
  const from = Regia.origin;
  askText({ title: "Salva la composizione", ok: "Salva", value: from?.name || "",
            placeholder: `Composizione ${saved.length + 1}` }, name => {
    const same = from && name === from.name;
    const m = { id: same ? from.id : newId(), name, kind: "regia",
                created: same ? from.created : Date.now(), regia: comp };
    Regia.origin = { id: m.id, name, created: m.created };
    savedCall("PUT", m, same ? "Composizione aggiornata" : "Composizione salvata");
  });
}

function openSaved(m) {
  Regia.load(compositionOf(m), { id: m.id, name: m.name, created: m.created });
  closeSidebar();
}

const savedIcon = m => m.kind === "regia" || m.kind === "smart" ? "auto_awesome" : "dashboard";

function renderSaved() {
  if (homeShown()) renderHome();
  const box = $("saved");
  box.replaceChildren();
  if (!saved.length) {
    const p = document.createElement("p");
    p.className = "sb-hint";
    p.textContent = "Nessuna composizione salvata";
    box.append(p);
    return;
  }
  for (const m of saved) {
    const row = document.createElement("div");
    row.className = "mosaic-row" + (Regia.origin?.id === m.id ? " current" : "");
    const n = compositionOf(m).clips?.length || 0;
    row.innerHTML =
      `<span class="material-icons-round">${savedIcon(m)}</span>` +
      `<span class="row-name">${escapeHtml(m.name)}</span>` +
      `<span class="mosaic-count">${n}</span>`;
    const del = rowAction("delete_outline", "Elimina", () => {
      // Two taps: there is no undo for this one.
      if (!del.classList.contains("confirm")) {
        del.classList.add("confirm");
        del.title = "Tocca di nuovo per eliminare";
        toast("Tocca di nuovo per eliminare");
        setTimeout(() => del.classList.remove("confirm"), 3000);
        return;
      }
      if (Regia.origin?.id === m.id) Regia.origin = null;
      savedCall("DELETE", m, "Composizione eliminata");
    });
    row.append(
      rowAction("drive_file_rename_outline", "Rinomina", () =>
        askText({ title: "Rinomina", value: m.name }, name => {
          if (Regia.origin?.id === m.id) Regia.origin.name = name;
          savedCall("PUT", { ...m, kind: "regia", regia: compositionOf(m), name }, "Rinominata");
        })),
      del,
    );
    row.addEventListener("click", () => openSaved(m));
    box.append(row);
  }
}
