"use strict";

// ---------------------------------------------------------------------
//  Long-press a library card and drag it onto the regia: anywhere on the
//  stage, or on the «Regia» tab of the drawer. Raw Pointer Events, not
//  HTML5 drag & drop (unreliable on touch). A press that moves more than
//  DRAG_SLOP before PRESS_MS is a scroll, never a drag.
// ---------------------------------------------------------------------
function overRegiaTab(x, y) {
  const r = document.querySelector('.sb-tab[data-tab="regia"]').getBoundingClientRect();
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

function overSidebar(x) {
  const sb = $("sidebar");
  return sb.classList.contains("open") && x < sb.getBoundingClientRect().right;
}

// Where a drop at (x, y) would go: the tab, the stage, or nowhere.
const dropTarget = (x, y) => overRegiaTab(x, y) || !overSidebar(x);

function makeDraggable(card, scope) {
  let pressT = null, dragging = false, startX = 0, startY = 0;
  const ghost = $("drag-ghost"), tab = () => document.querySelector('.sb-tab[data-tab="regia"]');

  const move = (x, y) => {
    ghost.style.transform = `translate(${x + 14}px, ${y - 20}px)`;
    tab().classList.toggle("drop-target", overRegiaTab(x, y));
    Regia.hover(!overSidebar(x));
  };

  // While an actual drag is running, block native touch scrolling.
  card.addEventListener("touchmove", e => { if (dragging) e.preventDefault(); },
    { passive: false });

  card.addEventListener("pointerdown", e => {
    if (e.button !== undefined && e.button !== 0) return;
    startX = e.clientX; startY = e.clientY;
    pressT = setTimeout(() => {
      dragging = true;
      card._dragged = true;
      card.classList.add("dragging");
      try { card.setPointerCapture(e.pointerId); } catch (err) {}
      // On a phone the drawer covers the whole screen: get it out of the
      // way so there is a stage to drop on.
      if (isPhone()) closeSidebar();
      Regia.reveal();
      ghost.textContent = scopeLabel(scope);
      ghost.classList.remove("hidden");
      navigator.vibrate?.(30);
      move(e.clientX, e.clientY);
    }, PRESS_MS);
  });

  card.addEventListener("pointermove", e => {
    if (dragging) move(e.clientX, e.clientY);
    else if (pressT && Math.hypot(e.clientX - startX, e.clientY - startY) > DRAG_SLOP) {
      clearTimeout(pressT); pressT = null;   // it's a scroll / swipe
    }
  });

  const finish = e => {
    clearTimeout(pressT); pressT = null;
    if (!dragging) return;
    dragging = false;
    card.classList.remove("dragging");
    ghost.classList.add("hidden");
    tab().classList.remove("drop-target");
    Regia.hover(false);
    if (e.type === "pointerup" && dropTarget(e.clientX, e.clientY)) Regia.add(scope);
    else Regia.unreveal();
    // keep _dragged=true so the trailing click doesn't also add it again
    setTimeout(() => { card._dragged = false; }, 300);
  };
  card.addEventListener("pointerup", finish);
  card.addEventListener("pointercancel", finish);
}
