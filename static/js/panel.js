"use strict";

// ---------------------------------------------------------------------
//  The «Regia» tab: the clips of the composition, each with a preview
//  frame (the start of its portion), its presence and, when it is always
//  on screen, "in full" and "locked"; then the knobs (rhythm, density,
//  volume), start/stop and save.
//
//  Rebuilt only while visible, and never under a finger that is moving
//  one of its sliders (that would drop the slider mid-drag).
// ---------------------------------------------------------------------
let panelHeld = false, panelDirty = false;

const panelVisible = () =>
  $("sidebar").classList.contains("open") && !$("tab-regia").classList.contains("hidden");

const firstFileOf = scope => libFiles.find(f => !scope || f === scope || f.startsWith(scope + "/"));

function promLabel(p) {
  return p >= 1 ? "Sempre" : `${Math.round(p * 100)}%`;
}

function clipRow(c) {
  const file = isFile(c.scope);
  const row = document.createElement("div");
  row.className = "rg-clip" + (Regia.onScreen(c.id) ? " live" : "") + (c.prominence >= 1 ? " always" : "");
  row.dataset.id = c.id;

  // Preview: the first frame of the portion (or of the folder's first video).
  const thumb = document.createElement("button");
  thumb.className = "rg-thumb";
  thumb.title = file ? "Scegli la porzione" : "Apri nella libreria";
  thumb.innerHTML = `<span class="material-icons-round">${!c.scope ? "home" : file ? "movie" : "folder"}</span>`;
  const f = firstFileOf(c.scope);
  if (f) {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.alt = "";
    img.src = thumbUrl(f) + (file && c.range ? `?t=${Math.floor(c.range[0])}` : "");
    img.onerror = () => img.remove();
    thumb.append(img);
  }
  thumb.insertAdjacentHTML("beforeend", '<span class="rg-onair">in onda</span>');
  if (!file) {
    const n = libFiles.filter(x => !c.scope || x.startsWith(c.scope + "/")).length;
    thumb.insertAdjacentHTML("beforeend",
      `<span class="lib-badge"><span class="material-icons-round">folder</span>${n}</span>`);
  }
  stopDrag(thumb);
  thumb.addEventListener("click", () => {
    if (file) openEditor(c.id);
    else { openFolder(c.scope); showTab("lib"); }
  });

  const main = document.createElement("div");
  main.className = "rg-main";
  const sub = file
    ? (c.range ? `${fmtTime(c.range[0])} – ${fmtTime(c.range[1])}` : "Tutto il video")
    : (c.scope ? c.scope.split("/").slice(0, -1).join(" / ") || "Cartella" : "Tutta la libreria");
  main.innerHTML = `<span class="row-name">${escapeHtml(scopeLabel(c.scope))}` +
                   `<small>${escapeHtml(sub)}</small></span>`;

  // Presence: 10%…90%, and at the top "always on screen".
  const prom = document.createElement("label");
  prom.className = "rg-prom";
  const value = document.createElement("span");
  value.className = "rg-prom-v";
  value.textContent = promLabel(c.prominence);
  const input = document.createElement("input");
  Object.assign(input, { type: "range", min: 1, max: 10, step: 1, value: Math.round(c.prominence * 10) });
  input.title = "Presenza: quanto spesso compare";
  paintRange(input);
  input.addEventListener("input", () => { value.textContent = promLabel(input.value / 10); });
  input.addEventListener("change", () => Regia.update(c.id, { prominence: input.value / 10 }, "Presenza"));
  prom.append(Object.assign(document.createElement("span"), { className: "ed-label", textContent: "Presenza" }),
              input, value);
  main.append(prom);

  if (c.prominence >= 1) {
    const opts = document.createElement("div");
    opts.className = "rg-opts";
    const opt = (icon, label, on, title, onTap) => {
      const b = document.createElement("button");
      b.className = "rg-opt" + (on ? " on" : "");
      b.title = title;
      b.innerHTML = `<span class="material-icons-round">${icon}</span>${label}`;
      stopDrag(b);
      b.addEventListener("click", onTap);
      return b;
    };
    opts.append(
      opt("smart_display", "Per intero", c.full, "Guardala per intero, con i controlli",
          () => Regia.update(c.id, { full: !c.full }, c.full ? "Clip a caso" : "Per intero")),
      opt(c.lock ? "lock" : "lock_open", c.lock ? "Bloccata" : "Blocca", !!c.lock,
          "Bloccala dov'è: la regia lavora attorno", () => Regia.toggleLock(c.id)),
    );
    main.append(opts);
  }

  const acts = document.createElement("div");
  acts.className = "rg-acts";
  if (file) acts.append(rowAction("content_cut", "Scegli la porzione", () => openEditor(c.id)));
  acts.append(rowAction("close", "Togli dalla regia", () => Regia.remove(c.id)));
  row.append(thumb, main, acts);
  return row;
}

function renderPanel() {
  if (!panelVisible() || panelHeld) { panelDirty = true; return; }
  panelDirty = false;
  const cfg = Regia.settings();
  const box = $("rgClips");
  box.replaceChildren();
  $("rgCount").textContent = cfg.clips.length || "";
  if (!cfg.clips.length) {
    const p = document.createElement("p");
    p.className = "sm-empty";
    p.textContent = "Nessuna clip: trascinale qui dalla Libreria";
    box.append(p);
  }
  for (const c of cfg.clips) box.append(clipRow(c));

  const R = Regia.rhythms[cfg.rhythm];
  $("smRhythm").value = cfg.rhythm;
  $("smRhythmLabel").textContent = R.label;
  $("smDensity").value = cfg.density;
  $("smDensityLabel").textContent = `fino a ${cfg.density}`;
  $("smVolume").value = Math.round(cfg.volume * 100);
  $("smVolumeLabel").textContent = Math.round(cfg.volume * 100) + "%";
  for (const id of ["smRhythm", "smDensity", "smVolume"]) paintRange($(id));
  const on = Regia.playing;
  $("smStart").textContent = on ? "Ferma la regia" : "Avvia la regia";
  $("smStart").classList.toggle("primary", !on);
  $("smStart").classList.toggle("ghost", on);
  const from = Regia.origin;
  $("rgOrigin").textContent = from ? `Aperta da «${from.name}»` : "";
}

// Once a second, from the regia: which clips are on screen now.
function paintLive(on) {
  if (!panelVisible()) return;
  for (const row of $("rgClips").children)
    if (row.dataset.id) row.classList.toggle("live", on.has(row.dataset.id));
}

function initPanel() {
  const tab = $("tab-regia");
  tab.addEventListener("pointerdown", e => { if (e.target.type === "range") panelHeld = true; });
  const release = () => {
    if (!panelHeld) return;
    panelHeld = false;
    // let the slider's own change event land first
    setTimeout(() => { if (panelDirty) renderPanel(); }, 0);
  };
  window.addEventListener("pointerup", release);
  window.addEventListener("pointercancel", release);

  const knob = (id, label, set) => {
    $(id).addEventListener("input", e => { set(+e.target.value); label(+e.target.value); });
  };
  knob("smRhythm", v => { $("smRhythmLabel").textContent = Regia.rhythms[v].label; },
       v => Regia.setKnob("rhythm", v));
  knob("smDensity", v => { $("smDensityLabel").textContent = `fino a ${v}`; },
       v => Regia.setKnob("density", v));
  knob("smVolume", v => { $("smVolumeLabel").textContent = v + "%"; },
       v => Regia.setKnob("volume", v / 100));
  $("smStart").addEventListener("click", () => {
    if (Regia.playing) Regia.stop();
    else { Regia.start(); if (Regia.playing) closeSidebar(); }
  });
  $("smSave").addEventListener("click", saveComposition);
  $("smAddOpen").addEventListener("click", () => Regia.add(navPath));
}
