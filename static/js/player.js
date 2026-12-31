"use strict";

// ---------------------------------------------------------------------
//  CellPlayer: the player of one cell. State and controls are Video.js 10
//  elements (vendor/videojs.js): headless, so everything they look like
//  is in css/player.css and follows the themes. They drive whichever of
//  the cell's two <video> elements is on screen (follow()).
//
//    top     what plays, a small label
//    bottom  one floating bar: play/pause, ±10 s (video in full) or next
//            (random clip), sound; the timeline with its times (video in
//            full); the cell's actions (js/regia.js fills them in) and
//            the button of the menu
//    menu    everything else, with labels: switches, the portion, the
//            volume (setMenu()). It opens on the stage, not in the cell,
//            so that it is whole even over a tiny one
//
//  In a wide cell the bar is one row, otherwise the timeline gets its own
//  row above the buttons.
//
//  It owns no video and changes nothing in the regia: it reports through
//  `on`: poke() (someone is using it), play(held), sound(video), next().
// ---------------------------------------------------------------------
class CellPlayer {
  constructor(on) {
    const icon = (name, cls = "") => `<span class="material-icons-round ${cls}">${name}</span>`;
    const el = this.el = document.createElement("video-player");
    el.innerHTML = `
      <div class="tile-overlay cell-top"></div>
      <media-buffering-indicator class="cp-wait"></media-buffering-indicator>
      <div class="tile-overlay cell-bottom">
        <div class="cp-group">
          <media-play-button class="cp-btn cp-play">${icon("play_arrow", "i-play")}${icon("pause", "i-pause")}</media-play-button>
          <media-seek-button class="cp-btn" seconds="-10">${icon("replay_10")}</media-seek-button>
          <media-seek-button class="cp-btn" seconds="10">${icon("forward_10")}</media-seek-button>
          <media-mute-button class="cp-btn">${icon("volume_up", "i-on")}${icon("volume_off", "i-off")}</media-mute-button>
          <media-volume-slider class="cp-slider cp-volume">
            <media-slider-track class="cp-track"><media-slider-fill class="cp-fill"></media-slider-fill></media-slider-track>
            <media-slider-thumb class="cp-thumb"></media-slider-thumb>
          </media-volume-slider>
        </div>
        <div class="cp-line">
          <media-time type="current" class="cp-clock"></media-time>
          <media-time-slider class="cp-slider cp-time">
            <media-slider-track class="cp-track">
              <media-slider-buffer class="cp-buffer"></media-slider-buffer>
              <span class="cp-range"></span>
              <media-slider-fill class="cp-fill"></media-slider-fill>
            </media-slider-track>
            <media-slider-thumb class="cp-thumb"></media-slider-thumb>
            <media-slider-value type="pointer" class="cp-tip"></media-slider-value>
          </media-time-slider>
          <media-time type="duration" class="cp-clock"></media-time>
        </div>
        <div class="cp-group"><div class="cp-group cp-actions"></div></div>
      </div>
      <div class="cp-flash"></div>`;
    this.top = el.querySelector(".cell-top");
    this.bottom = el.querySelector(".cell-bottom");
    this.actions = el.querySelector(".cp-actions");
    this.range = el.querySelector(".cp-range");
    const next = cellBtn("skip_next", "Prossima clip", () => { on.next(); on.poke(); });
    next.classList.add("cp-next");
    el.querySelector(".cp-play").after(next);
    this.more = cellBtn("more_vert", "Altro", () => { this.openMenu(!this.menuOpen); on.poke(); });
    this.actions.after(this.more);
    this.menu = document.createElement("div");
    this.menu.className = "tile-overlay cp-menu";
    this.items = [];
    stopDrag(this.menu);
    this.menu.addEventListener("click", e => { e.stopPropagation(); on.poke(); });
    // A press anywhere else closes it (and does nothing more on this cell).
    this.outside = e => {
      if (this.menu.contains(e.target) || this.more.contains(e.target)) return;
      this.openMenu(false);
      this.closedAt = Date.now();
    };
    this.flashEl = el.querySelector(".cp-flash");
    this.dragging = false;     // a finger is on one of the sliders
    this.release = null;

    // Presses on the controls stop here; the label is part of the
    // cell instead: it can be grabbed to move it.
    stopDrag(this.bottom);
    this.bottom.addEventListener("click", e => { e.stopPropagation(); on.poke(); });
    // The elements act on the video first, then the event bubbles here.
    el.querySelector("media-play-button").addEventListener("click", () => on.play(this.video.paused));
    el.querySelector("media-mute-button").addEventListener("click", () => on.sound(this.video));
    el.addEventListener("drag-start", () => { this.dragging = true; on.poke(); });
    el.addEventListener("drag-end", e => {
      this.dragging = false;
      if (e.target.closest(".cp-volume")) on.sound(this.video);
      on.poke();
    });
  }

  // Drive `video` from now on. The player must be in the page.
  follow(video) {
    if (this.video === video) return;
    const old = this.release;
    this.video = video;
    this.release = VJS.attach(this.el, video);
    old?.();
  }

  // The portion of the file in use, drawn on the timeline.
  setRange(range, dur) {
    this.range.style.display = range && dur ? "" : "none";
    if (!range || !dur) return;
    this.range.style.left = range[0] / dur * 100 + "%";
    this.range.style.right = 100 - Math.min(1, range[1] / dur) * 100 + "%";
  }

  // The rows of the menu: { icon, label, on (a switch), value (text),
  // volume (a slider, 0..1), tap }. Rows that stay are updated in place,
  // so their switches slide.
  setMenu(items) {
    const same = items.length === this.items.length && items.every((x, i) => x.label === this.items[i].label);
    this.items = items;
    if (!same) {
      this.menu.replaceChildren(...items.map((x, i) => {
        const row = document.createElement(x.volume === undefined ? "button" : "label");
        row.className = "cp-row";
        row.style.setProperty("--i", items.length - i);
        row.innerHTML = `<span class="material-icons-round">${x.icon}</span><span class="cp-label">${x.label}</span>` +
          (x.volume !== undefined ? '<input type="range" min="0" max="100">'
           : x.on !== undefined ? '<span class="cp-switch"></span>' : '<span class="cp-value"></span>');
        const input = row.querySelector("input");
        if (input) input.addEventListener("input", () => this.items[i].tap(input.value / 100));
        else row.addEventListener("click", () => this.items[i].tap());
        return row;
      }));
    }
    items.forEach((x, i) => {
      const row = this.menu.children[i], input = row.querySelector("input");
      row.classList.toggle("on", !!x.on);
      if (x.value !== undefined) row.querySelector(".cp-value").textContent = x.value;
      if (input && document.activeElement !== input) { input.value = Math.round(x.volume * 100); paintRange(input); }
    });
    if (this.menuOpen) this.placeMenu();
  }

  get menuOpen() { return this.menu.classList.contains("visible"); }

  // Above its button, whole inside the stage.
  placeMenu() {
    const st = this.menu.parentElement.getBoundingClientRect(), b = this.more.getBoundingClientRect();
    const w = this.menu.offsetWidth, h = this.menu.offsetHeight;
    const x = clamp(b.right - w - st.left, 8, Math.max(8, st.width - w - 8));
    const y = clamp(b.top - 14 - h - st.top, 8, Math.max(8, st.height - h - 8));
    this.menu.style.left = x + "px";
    this.menu.style.top = y + "px";
    this.menu.style.transformOrigin = `${b.left + b.width / 2 - st.left - x}px 100%`;
  }

  openMenu(on) {
    if (on === this.menuOpen) return;
    this.more.classList.toggle("on", on);
    if (on) {
      this.el.closest("#smart-stage").append(this.menu);
      this.placeMenu();
      this.menu.offsetWidth;                 // so that the opening animates
      document.addEventListener("pointerdown", this.outside, true);
    } else {
      document.removeEventListener("pointerdown", this.outside, true);
    }
    this.menu.classList.toggle("visible", on);
  }

  // Double tap on a side: `dt` seconds back or forward, with a sign of it.
  seek(dt) {
    const v = this.video;
    v.currentTime = clamp(v.currentTime + dt, 0, Math.max(0, (v.duration || 0) - 0.5));
    this.flashEl.innerHTML = `<span class="material-icons-round">${dt < 0 ? "fast_rewind" : "fast_forward"}</span>${Math.abs(dt)} s`;
    this.flashEl.className = "cp-flash " + (dt < 0 ? "left" : "right");
    this.flashEl.offsetWidth;
    this.flashEl.classList.add("go");
  }

  show(on) {
    if (!on) this.openMenu(false);
    for (const b of [this.top, this.bottom]) b.classList.toggle("visible", on);
  }

  destroy() {
    this.openMenu(false);
    this.menu.remove();
    this.release?.();
  }
}
