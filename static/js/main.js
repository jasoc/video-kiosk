"use strict";

// The drawer on one of its tabs.
function openDrawer(tab) {
  $("sidebar").classList.add("open");
  showTab(tab);
  refreshSaved();
}

// ---------------------------------------------------------------------
//  Init
// ---------------------------------------------------------------------
window.addEventListener("load", () => {
  initEditor();
  initPanel();
  initDrawerGestures();
  // Themes that were merged or removed: move this device to their heir.
  const heir = { atelier: "lusso", jetset: "lusso", festa: "camera", boudoir: "camera" };
  const theme = document.documentElement.dataset.theme;
  if (heir[theme]) applyTheme(heir[theme]);
  else if (theme && currentTheme() === "camera") applyTheme("camera");
  document.addEventListener("input", e => { if (e.target.type === "range") paintRange(e.target); });
  syncGlass();
  updateUndoBtn();
  loadTree();
  refreshSaved();

  const sidebar = $("sidebar");
  $("homeResume").addEventListener("click", () => Regia.start());
  $("homePlay").addEventListener("click", () => Regia.playOnly(""));
  $("homeLib").addEventListener("click", () => openDrawer("lib"));
  $("homeFull").addEventListener("click", toggleFullscreen);
  // The drawer sits under the home: opening it puts the home away (the
  // stage is where things get dropped), closing it with nothing playing
  // brings the home back. Not mid-drag (a phone closes the drawer to
  // make room for the drop).
  new MutationObserver(() => {
    if (sidebar.classList.contains("open")) { hideStart(); if (panelDirty) renderPanel(); }
    else if (!Regia.active && !document.querySelector(".lib-card.dragging")) showStart();
  }).observe(sidebar, { attributes: true, attributeFilter: ["class"] });
  renderThemeBar();
  showStart();
  $("menuBtn").addEventListener("click", () => {
    if (sidebar.classList.toggle("open")) { refreshSaved(); renderPanel(); }
  });
  $("closeSidebar").addEventListener("click", closeSidebar);
  $("themeBtn").addEventListener("click", () => {
    renderThemeBar();
    $("themeBar").classList.toggle("hidden");
  });
  $("pauseBtn").addEventListener("click", togglePause);
  $("nextBtn").addEventListener("click", () => Regia.evolve());
  $("undoBtn").addEventListener("click", undo);
  $("saveBtn").addEventListener("click", saveComposition);
  $("homeBtn").addEventListener("click", () => Regia.stop());
  $("fullscreenBtn").addEventListener("click", toggleFullscreen);
  $("saveNewBtn").addEventListener("click", saveComposition);
  for (const tab of document.querySelectorAll(".sb-tab"))
    tab.addEventListener("click", () => showTab(tab.dataset.tab));
  $("libPlay").addEventListener("click", () => Regia.playOnly(navPath));
  $("libAdd").addEventListener("click", () => Regia.add(navPath));
  $("promptCancel").addEventListener("click", closePrompt);
  $("promptOk").addEventListener("click", submitPrompt);
  $("promptInput").addEventListener("keydown", e => {
    if (e.key === "Enter") submitPrompt();
    if (e.key === "Escape") closePrompt();
  });
  $("prompt-modal").addEventListener("click", e => {
    if (e.target.id === "prompt-modal") closePrompt();
  });

  document.addEventListener("pointermove", pokeTopbar);
  document.addEventListener("pointerdown", pokeTopbar);
  pokeTopbar();
});
