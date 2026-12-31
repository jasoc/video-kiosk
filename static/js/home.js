"use strict";

// ---------------------------------------------------------------------
//  Home (the start screen): resume the regia, play everything, the saved
//  compositions, the theme and a line about the library. Its first tap
//  also unlocks unmuted autoplay. Behind it a ghost mosaic keeps
//  re-arranging itself, only while the home is showing.
// ---------------------------------------------------------------------
const HOME_BEAT = 3200;        // ms between two arrangements of the ghost mosaic
let homeT = null;

const homeShown = () => !$("start-screen").classList.contains("hidden");

function showStart() {
  $("start-screen").classList.remove("hidden");
  renderHome();
  homeMosaic();
}

function hideStart() {
  $("start-screen").classList.add("hidden");
  clearTimeout(homeT);
}

function homeChip(icon, label, onTap, count) {
  const b = document.createElement("button");
  b.className = "btn ghost home-chip";
  b.innerHTML = `<span class="material-icons-round">${icon}</span>` +
                `<span class="row-name">${escapeHtml(label)}</span>` +
                (count !== undefined ? `<span class="mosaic-count">${count}</span>` : "");
  b.addEventListener("click", onTap);
  return b;
}

function renderHome() {
  $("homeSaved").replaceChildren(...saved.map(m =>
    homeChip(savedIcon(m), m.name, () => openSaved(m), compositionOf(m).clips?.length || 0)));
  $("homeSavedSec").classList.toggle("hidden", !saved.length);

  // With a composition already there, resuming it is the first thing.
  const n = Regia.snapshot().clips.length;
  $("homeResume").classList.toggle("hidden", !n);
  $("homeResumeCount").textContent = n;
  $("homePlay").classList.toggle("primary", !n);
  $("homePlay").classList.toggle("ghost", !!n);

  const stats = $("homeStats");
  if (libFiles.length) {
    const nd = (function count(ns) {
      return ns.reduce((a, x) => x.type === "dir" ? a + 1 + count(x.children) : a, 0);
    })(libTree);
    stats.textContent = `${libFiles.length} video in ${nd} cartelle · ` +
      "tieni premuto un video della libreria e trascinalo sulla regia";
  }
}

// Cut [0,1]² in n rectangles, recursively, along the longer side on
// screen and at an uneven ratio: big and small cells, never a plain grid.
function randomSplit(n) {
  const A = innerWidth / innerHeight;
  const rects = [[0, 0, 1, 1]];
  while (rects.length < n) {
    const i = Math.random() < 0.7 ? 0 : Math.floor(Math.random() * Math.min(3, rects.length));
    const [x, y, w, h] = rects.splice(i, 1)[0];
    const r = [0.5, 0.42, 0.58, 0.34, 0.66][Math.floor(Math.random() * 5)];
    const vert = (w * A) / h > 1.35 ? Math.random() < 0.85 : Math.random() < 0.25;
    rects.push(...(vert ? [[x, y, w * r, h], [x + w * r, y, w * (1 - r), h]]
                        : [[x, y, w, h * r], [x, y + h * r, w, h * (1 - r)]]));
    rects.sort((p, q) => q[2] * q[3] - p[2] * p[3]);
  }
  return rects;
}

// One arrangement of the ghost mosaic: 3 to 6 cells, one of them lit.
// Cells left over fade out where they are; CSS moves the others.
function homeMosaic() {
  clearTimeout(homeT);
  if (!homeShown()) return;
  const bg = $("start-bg");
  while (bg.children.length < MAX_CELLS) bg.append(document.createElement("i"));
  const rects = randomSplit(3 + Math.floor(Math.random() * (MAX_CELLS - 2)));
  const lit = Math.floor(Math.random() * rects.length);
  [...bg.children].forEach((c, i) => {
    c.classList.toggle("off", i >= rects.length);
    c.classList.toggle("lit", i === lit);
    if (i >= rects.length) return;
    const [x, y, w, h] = rects[i];
    Object.assign(c.style, { left: x * 100 + "%", top: y * 100 + "%",
                             width: w * 100 + "%", height: h * 100 + "%" });
  });
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
    homeT = setTimeout(homeMosaic, HOME_BEAT);
}
