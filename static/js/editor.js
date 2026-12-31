"use strict";

// ---------------------------------------------------------------------
//  Portion editor (tap a video clip in the Regia tab): choose the part of
//  the file the clip uses. One big preview loops the portion, so you see
//  exactly what the regia will draw clips from (or play, in full). Its
//  single <video> lives in the page and is emptied on close, so it holds
//  no decoder while hidden.
// ---------------------------------------------------------------------
const ed = { id: null, track: null };
const edVideo = () => $("edVideo");

function openEditor(id) {
  const c = Regia.clip(id);
  if (!c || !isFile(c.scope)) return;
  ed.id = id;
  $("edTitle").textContent = scopeLabel(c.scope);
  $("edFile").textContent = c.scope;
  $("edit-modal").classList.remove("hidden");
  ed.track.set(0, null, 0);
  const v = edVideo();
  v.src = `/video/${encodePath(c.scope)}`;
  v.load();
}

function closeEditor() {
  const v = edVideo();
  v.pause();
  v.removeAttribute("src");
  v.load();
  $("edit-modal").classList.add("hidden");
  ed.id = null;
}

// The clip's portion, clamped to the preview's duration.
function edRange() {
  const r = Regia.clip(ed.id)?.range, dur = edVideo().duration;
  if (!r || !dur) return r || null;
  const a = clamp(r[0], 0, dur), b = clamp(r[1], 0, dur);
  return b - a >= MIN_RANGE ? [a, b] : null;
}

function paintEd() {
  const v = edVideo(), r = edRange();
  ed.track.set(v.duration || 0, r, v.currentTime);
  $("edTime").textContent = ed.track.label();
  $("edReset").style.visibility = r ? "" : "hidden";
}

// Commit a portion and play the preview from where it was changed.
function commitCut(range, which = 0) {
  const v = edVideo();
  Regia.setRange(ed.id, range, v.duration);
  const [a, b] = edRange() || [0, v.duration];
  v.currentTime = which === 1 ? Math.max(a, b - 3) : a;
  v.play().catch(() => {});
  paintEd();
}

function initEditor() {
  const v = edVideo();
  ed.track = new Track({
    onPreview: t => {
      previewSeek(v, t);
      $("edTime").textContent = ed.track.label();
    },
    onSeek: t => { v.currentTime = t; },
    onRange: (r, which) => commitCut(r, which),
  });
  $("edTrack").replaceWith(ed.track.el);
  v.addEventListener("loadedmetadata", () => {
    v.currentTime = edRange()?.[0] || 0;
    v.play().catch(() => {});
    paintEd();
  });
  v.addEventListener("timeupdate", () => {
    const r = edRange();
    if (r && !ed.track.drag && (v.currentTime >= r[1] || v.currentTime < r[0] - 0.5))
      v.currentTime = r[0];
    if (!ed.track.drag) paintEd();
  });
  v.addEventListener("click", () => v.paused ? v.play().catch(() => {}) : v.pause());
  $("edReset").addEventListener("click", () => commitCut(null));
  $("edClose").addEventListener("click", closeEditor);
  $("edit-modal").addEventListener("click", e => {
    if (e.target.id === "edit-modal") closeEditor();
  });
}
