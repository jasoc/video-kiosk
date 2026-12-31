// =====================================================================
//  Video Kiosk — one mode: the regia.
//
//  A composition is a list of clips dragged in from the library. Each
//  clip is a folder or a file (with an optional portion of it) and a
//  prominence: how much of the time it should be on screen, up to
//  "always". A clip that is always on screen can play in full, with its
//  own controls, and be locked in place: the director then lays the rest
//  out around it. Everything else is random clips, chosen and arranged
//  by the director (js/regia.js), each cell double-buffered so the next
//  clip is already loaded when the current one ends.
//
//  No build step: the files under js/ are classic scripts that share one
//  global scope, loaded in order by index.html. Each one only declares
//  things at load time; everything runs from main.js once the page has
//  loaded, so files may call into files loaded after them. This one
//  holds the constants, the shared state and the small helpers.
// =====================================================================

"use strict";

const MAX_CELLS = 6;           // most videos on stage at once
const PRESS_MS = 350;          // long-press before a library drag starts
const DRAG_SLOP = 12;          // px of movement that cancels a press

let paused = false;
let libFiles = [];             // every video path, in tree order

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const $ = id => document.getElementById(id);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const scopeLabel = p => p ? p.split("/").pop() : "Tutti i video";
const isFile = scope => !!scope && libFiles.includes(scope);
const encodePath = file => file.split("/").map(encodeURIComponent).join("/");

function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Operazione non riuscita");
  return data;
}

// The tablet's browser draws picture-in-picture and cast buttons on top of
// videos, where they steal the taps meant for our controls. Turn them off.
function noOverlays(v) {
  v.disablePictureInPicture = true;
  v.disableRemotePlayback = true;
  v.setAttribute("disablepictureinpicture", "");
  v.setAttribute("disableremoteplayback", "");
  v.setAttribute("controlslist", "nodownload nofullscreen noremoteplayback noplaybackrate");
}

// Range sliders paint their filled part from --fill (0–100%).
function paintRange(el) {
  const min = +el.min || 0, max = +el.max || 100;
  el.style.setProperty("--fill", ((el.value - min) / (max - min)) * 100 + "%");
}

// Presses on a control must not reach what is under it (a cell's tap, a
// card's long press, the drawer's swipe).
function stopDrag(el) {
  for (const ev of ["pointerdown", "mousedown", "touchstart"])
    el.addEventListener(ev, e => e.stopPropagation());
}

function tileBtn(icon, title, onTap) {
  const b = document.createElement("button");
  b.className = "tile-btn";
  b.title = title;
  b.innerHTML = `<span class="material-icons-round">${icon}</span>`;
  stopDrag(b);
  b.addEventListener("click", e => { e.stopPropagation(); onTap(); });
  return b;
}

// A control of a cell: icon button, `on` when it is active.
function cellBtn(icon, title, onTap, extra = "") {
  const b = tileBtn(icon, title, onTap);
  b.className = "tile-btn cell-btn " + extra;
  return b;
}

function rowAction(icon, title, onTap) {
  const b = document.createElement("button");
  b.className = "tree-action";
  b.title = title;
  b.innerHTML = `<span class="material-icons-round">${icon}</span>`;
  stopDrag(b);
  b.addEventListener("click", e => { e.stopPropagation(); onTap(); });
  return b;
}
