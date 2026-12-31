"use strict";

// ---------------------------------------------------------------------
//  CellPlayer: the player of one cell. State and controls are Video.js 10
//  elements (vendor/videojs.js): headless, so everything they look like
//  is in css/player.css and follows the themes. They drive whichever of
//  the cell's two <video> elements is on screen (follow()).
//
//    top     what plays
//    centre  play/pause; ±10 s for a video in full, "next" for a clip
//    bottom  for a video in full its timeline; then sound, time and the
//            cell's actions (js/regia.js fills them in)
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
      <div class="cp-center">
        <media-seek-button class="cp-btn" seconds="-10">${icon("replay_10")}</media-seek-button>
        <media-play-button class="cp-btn big">${icon("play_arrow", "i-play")}${icon("pause", "i-pause")}</media-play-button>
        <media-seek-button class="cp-btn" seconds="10">${icon("forward_10")}</media-seek-button>
      </div>
      <media-buffering-indicator class="cp-wait"></media-buffering-indicator>
      <div class="tile-overlay cell-bottom">
        <media-time-slider class="cp-slider cp-time">
          <media-slider-track class="cp-track">
            <media-slider-buffer class="cp-buffer"></media-slider-buffer>
            <span class="cp-range"></span>
            <media-slider-fill class="cp-fill"></media-slider-fill>
          </media-slider-track>
          <media-slider-thumb class="cp-thumb"></media-slider-thumb>
          <media-slider-value type="pointer" class="cp-tip"></media-slider-value>
        </media-time-slider>
        <div class="tile-bar">
          <div class="cell-group">
            <media-mute-button class="tile-btn cell-btn">${icon("volume_up", "i-on")}${icon("volume_off", "i-off")}</media-mute-button>
            <media-volume-slider class="cp-slider cp-volume">
              <media-slider-track class="cp-track"><media-slider-fill class="cp-fill"></media-slider-fill></media-slider-track>
              <media-slider-thumb class="cp-thumb"></media-slider-thumb>
            </media-volume-slider>
            <span class="cp-clock"><media-time type="current"></media-time> / <media-time type="duration"></media-time></span>
          </div>
          <div class="cell-group actions"></div>
        </div>
      </div>`;
    this.top = el.querySelector(".cell-top");
    this.bottom = el.querySelector(".cell-bottom");
    this.actions = el.querySelector(".actions");
    this.range = el.querySelector(".cp-range");
    this.center = el.querySelector(".cp-center");
    this.nextBtn = tileBtn("skip_next", "Prossima clip", () => { on.next(); on.poke(); });
    this.nextBtn.className = "cp-btn cp-next";
    this.center.append(this.nextBtn);
    this.dragging = false;     // a finger is on one of the sliders
    this.release = null;

    // Presses on the controls stop here; the title band is part of the
    // cell instead: it can be grabbed to move it.
    for (const b of [this.center, this.bottom]) {
      stopDrag(b);
      b.addEventListener("click", e => { e.stopPropagation(); on.poke(); });
    }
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

  show(on) {
    for (const b of [this.top, this.bottom]) b.classList.toggle("visible", on);
  }

  destroy() { this.release?.(); }
}
