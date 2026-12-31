"use strict";

// ---------------------------------------------------------------------
//  Undo: a short stack of compositions, each taken just before a change
//  (a few hundred bytes of JSON). Undoing puts the previous composition
//  back; the director adjusts the stage to it.
// ---------------------------------------------------------------------
const UNDO_MAX = 25;
const undoStack = [];

// Call BEFORE changing the composition.
function remember(label) {
  undoStack.push({ label, snap: Regia.snapshot() });
  if (undoStack.length > UNDO_MAX) undoStack.shift();
  updateUndoBtn();
}

function undo() {
  const u = undoStack.pop();
  updateUndoBtn();
  if (!u) return;
  Regia.restore(u.snap);
  toast(`Annullato: ${u.label}`);
}

function updateUndoBtn() {
  $("undoBtn").disabled = !undoStack.length;
}
