// =====================================================================
//  Regia — the only mode. The composition (cfg) is a list of clips:
//
//    { id, scope, range, prominence, full, lock }
//
//   - scope: "" (the whole library), a folder or a file;
//   - range: [from, to] seconds, the portion of a file to use (files only);
//   - prominence: 0.1..1, how much of the time the clip should be on
//     screen. 1 = always: the clip gets a cell of its own that never goes
//     away. It says nothing about the others: the stage still fills up to
//     the density, with more random clips of the same one if need be;
//   - full (always clips only): the cell plays the whole file (or its
//     portion) on a loop, with its own controls, instead of random clips;
//   - lock (always clips only): {x, y, w, h} in stage fractions, where the
//     cell stays. The director never moves it and lays the rest out
//     around it (regia-plan.js). Moving or resizing a cell by hand locks it.
//
//  Everything else is random clips: a cell that needs a new one picks the
//  clip furthest below its prominence (presence: how much of the last
//  minute and a half it was on screen) and asks the server for a random
//  excerpt of it (/random), a few times for a folder, keeping the one
//  whose shape fits the cell best. Each cell owns two <video> elements
//  (double buffer): while one plays, the next clip is already loading on
//  the other, so a change is a crossfade, never a wait.
//
//  The number of cells breathes slowly (1 → density → 1), one change per
//  move; the layout is planned, not placed (regia-plan.js).
// =====================================================================

"use strict";

const Regia = (() => {
  const RHYTHMS = [   // seconds between moves, clip length range
    { label: "Calmo",     tick: 14,  min: 8,   max: 18 },
    { label: "Disteso",   tick: 10,  min: 6,   max: 14 },
    { label: "Medio",     tick: 7,   min: 4,   max: 10 },
    { label: "Vivace",    tick: 5,   min: 3,   max: 6 },
    { label: "Frenetico", tick: 3.5, min: 1.5, max: 4 },
  ];
  const GAP = 3;
  const RESIZE_MIN = 120;          // px, smallest side of a cell resized by hand
  const SNAP = 24;                 // px: a dragged edge sticks to a wall this close
  const SNAP_GAP = 160;            // px: a gap narrower than this to a wall is closed on release
  const FADE_MS = 700;
  const OVERLAY_MS = 4500;
  const PRESENCE_WINDOW = 90;      // seconds of memory of what was on screen
  const DEFAULT_P = 0.5;
  const STORE = "kiosk.regia";

  const { clash, standsOut, fitCost, rects, cost, optimize, withCell, without, cheapest,
          clone, splitsOf, leaves, stageSize } = Plan;

  let cfg = clean({});
  let origin = null;               // the saved composition this one was opened from
  const cells = new Set();
  let L = Plan.empty();            // the layout, see regia-plan.js
  const presence = new Map();      // clip id -> 0..1
  let active = false, revealed = false, stage = null;
  let solo = null, soloDensity = null;   // «In primo piano»: the one cell left, and the density before
  let slot = null;                 // where the cell being moved would land
  let beat = 0, epoch = 0, tickT = null, presT = null, lockKey = "";
  let chain = Promise.resolve();
  // Changes to the set of cells run one after the other.
  const serial = fn => (chain = chain.then(fn).catch(e => console.warn("regia:", e)));

  const rhythm = () => RHYTHMS[cfg.rhythm];
  const clipById = id => cfg.clips.find(c => c.id === id) || null;
  const always = c => c.prominence >= 1;
  const floating = () => cfg.clips.filter(c => !always(c));
  // Clips the floating cells can draw from: all but those in full, which
  // live only in their own cell.
  const feeds = c => !(always(c) && c.full);
  const feeders = () => cfg.clips.filter(feeds);
  const pinnedCell = id => [...cells].find(x => x.pinned === id) || null;
  const rangeKey = c => JSON.stringify(c.range);

  // -------------------------------------------------------------------
  //  The composition
  // -------------------------------------------------------------------
  function cleanClip(c) {
    if (!c || typeof c.scope !== "string") return null;
    const num = (v, d) => typeof v === "number" && isFinite(v) ? v : d;
    const p = clamp(num(c.prominence, DEFAULT_P), 0.1, 1);
    const range = Array.isArray(c.range) && c.range[1] - c.range[0] >= MIN_RANGE
      ? [+c.range[0], +c.range[1]] : null;
    const k = c.lock;
    const lock = k && ["x", "y", "w", "h"].every(n => typeof k[n] === "number") && k.w > 0.02 && k.h > 0.02
      ? { x: clamp(k.x, 0, 1), y: clamp(k.y, 0, 1), w: clamp(k.w, 0, 1 - k.x), h: clamp(k.h, 0, 1 - k.y) }
      : null;
    return { id: typeof c.id === "string" && c.id ? c.id : newId(),
             scope: c.scope.replace(/^\/+|\/+$/g, ""), range, prominence: p,
             full: p >= 1 && !!c.full, lock: p >= 1 ? lock : null };
  }

  function clean(c = {}) {
    const num = (v, d) => typeof v === "number" && isFinite(v) ? v : d;
    const clips = (Array.isArray(c.clips) ? c.clips : []).map(cleanClip).filter(Boolean);
    const seen = new Set();
    let pinned = 0;
    for (const x of clips) {
      if (seen.has(x.id)) x.id = newId();
      seen.add(x.id);
      if (always(x) && ++pinned > MAX_CELLS) Object.assign(x, { prominence: 0.9, full: false, lock: null });
    }
    return {
      clips,
      rhythm: clamp(Math.round(num(c.rhythm, 2)), 0, RHYTHMS.length - 1),
      density: clamp(Math.round(num(c.density, 4)), 1, MAX_CELLS),
      volume: clamp(num(c.volume, 0.25), 0, 1),
    };
  }

  // The composition as it would be saved (a solo is a moment, not a setting).
  const snapshot = () => {
    const s = JSON.parse(JSON.stringify(cfg));
    if (solo && soloDensity) s.density = soloDensity;
    return s;
  };

  function persist() {
    try { localStorage.setItem(STORE, JSON.stringify({ cfg, origin })); } catch (e) {}
  }

  // Every change of the composition ends here: the stage follows it.
  function changed() {
    persist();
    renderPanel();
    if (active) {
      showWait();
      syncNow();
    }
  }

  // -------------------------------------------------------------------
  //  Choosing clips
  // -------------------------------------------------------------------
  // The clip furthest below its prominence, not already on screen if
  // possible, with a little randomness.
  function pickSource(cell) {
    let best = null, bestScore = -Infinity;
    for (const c of feeders()) {
      const shown = [...cells].filter(x => x !== cell && x.clip?.source === c.id).length;
      const score = c.prominence - (presence.get(c.id) || 0) - 0.6 * shown + Math.random() * 0.25
                    // a second copy of a file that is always there: last resort
                    - (always(c) && isFile(c.scope) ? 0.6 : 0);
      if (score > bestScore) { bestScore = score; best = c; }
    }
    return best;
  }

  // Shape of what the viewer will see: the black bars baked into the frame
  // (crop.js, cached per file once seen) don't count.
  function aspectOf(file, w, h) {
    const box = cropCache.get(file), a = w && h ? w / h : 16 / 9;
    return box ? a * box.w / box.h : a;
  }

  // A random excerpt of clip `c` (the whole portion when `full`). For a
  // folder: up to three draws, keeping the one that fits `frame` best,
  // and never a file already on screen when another one exists.
  async function fetchClip(c, { full = false, frame = null, highlight = false, cell = null } = {}) {
    const folder = !isFile(c.scope), R = rhythm();
    const playing = [...cells].filter(x => x !== cell && x.clip).map(x => x.clip.file);
    let best = null;
    for (let i = 0; i < (folder && frame ? 3 : 1); i++) {
      const q = new URLSearchParams({ target: c.scope,
        duration: full ? 0 : (R.min + Math.random() * (R.max - R.min)).toFixed(1) });
      if (c.range && !folder) { q.set("from", c.range[0]); q.set("to", c.range[1]); }
      if (folder) for (const f of playing) q.append("skip", f);
      let r = null;
      try { r = await api("GET", `/random?${q}`); }
      catch (e) {
        if (q.has("skip")) {
          q.delete("skip");
          try { r = await api("GET", `/random?${q}`); } catch (e2) {}
        }
        if (!r) { if (libFiles.length) libraryTrouble(); break; }
      }
      const clip = { file: r.file, start: r.start, length: r.length, dur: r.dur, source: c.id,
                     full, loopable: full && !folder, rangeKey: rangeKey(c),
                     aspect: aspectOf(r.file, r.w, r.h), w: r.w, h: r.h };
      if (!frame) return clip;
      const score = fitCost(frame, clip.aspect) + (highlight && clash(frame, clip.aspect) ? 10 : 0);
      if (!best || score < best.score) best = { clip, score };
      if (score < 0.3) break;
    }
    return best?.clip || null;
  }

  // -------------------------------------------------------------------
  //  Cell: one video slot of the stage
  // -------------------------------------------------------------------
  class Cell {
    constructor(pinned = null) {
      this.pinned = pinned;      // id of the "always" clip this cell belongs to
      this.prefer = null;        // clip id to play next, once (a clip just added)
      this.el = document.createElement("div");
      this.el.className = "sm-cell";
      this.videos = [this.makeVideo(), this.makeVideo()];
      this.active = 0;
      this.gen = 0;              // bumped to cancel stale loads
      this.clip = null;
      this.next = null;          // { clip, el } prefetched
      this.timer = null;
      this.rect = null;
      this.pending = null;       // aspect of the clip being loaded, for planning
      this.held = false;         // paused from its own controls
      this.silenced = false;     // sound turned off from its own controls
      this.volume = null;        // volume set from its own controls
      this.sizing = false;       // being moved or resized by hand
      this.buildOverlay();
      this.el.append(...this.videos, this.player.el, ...this.corners);
      this.movable();
      stage.append(this.el);
    }

    get source() { return clipById(this.pinned || this.clip?.source); }
    get full() { return !!(this.pinned && clipById(this.pinned)?.full); }
    get front() { return this.videos[this.active]; }

    makeVideo() {
      const v = document.createElement("video");
      v.playsInline = true;
      v.preload = "auto";
      v.muted = true;
      noOverlays(v);
      v.addEventListener("timeupdate", () => this.onTime(v));
      v.addEventListener("ended", () => this.onTime(v, true));
      return v;
    }

    // Load `clip` into the hidden element; resolves with it when playable.
    // `sharp`: the original file, from where the front one is now.
    load(clip, sharp = false) {
      const el = this.videos[1 - this.active], gen = this.gen;
      return new Promise((resolve, reject) => {
        el._done?.(false);       // a previous load on el settles as stale
        let settled = false;
        const done = el._done = ok => {
          if (settled) return;
          settled = true;
          clearTimeout(watchdog);
          el.oncanplay = el.onloadedmetadata = el.onerror = null;
          ok && gen === this.gen ? resolve(el) : reject(new Error("stale"));
        };
        const watchdog = setTimeout(() => done(false), 10000);
        el.onerror = () => done(false);
        el.onloadedmetadata = () => {
          try { el.currentTime = sharp ? this.front.currentTime : clip.start; } catch (e) {}
          el.oncanplay = () => done(true);
        };
        // Proxies (with audio) as soon as there is more than one cell.
        const many = !sharp && cells.size - (cells.has(this) ? 1 : 0) > 0;
        el.loop = false;
        el._low = many;
        el.src = `/video/${encodePath(clip.file)}${many ? "?q=low" : ""}`;
        el.load();
      });
    }

    show(clip, el) {
      const old = this.front;
      this.active = this.videos.indexOf(el);
      this.clip = clip;
      clip.aspect = el.videoWidth ? aspectOf(clip.file, el.videoWidth, el.videoHeight) : clip.aspect;
      el.classList.add("front");
      if (old !== el) { old.classList.remove("front"); old.pause(); }
      // A whole file played in full: the browser loops it, no timer at all.
      el.loop = clip.loopable && clip.start <= 0.05 && clip.length >= clip.dur - 0.3;
      el.volume = this.volume ?? cfg.volume;
      el.muted = this.silenced;
      this.player.follow(el);
      if (!paused && !this.held) el.play().catch(() => { el.muted = true; el.play().catch(() => {}); });
      this.fit();
      this.arm();
      this.renderOverlay();
      clearTimeout(this.cropT);
      this.cropT = setTimeout(() => this.refreshCrop(3), 700);
      if (!clip.loopable) this.prefetch();
    }

    // Clips end on a timer; clips played in full end when the video gets
    // there (they can be seeked from their controls).
    arm() {
      clearTimeout(this.timer);
      if (paused || this.held || !this.clip || this.clip.full) return;
      const left = this.clip.start + this.clip.length - this.front.currentTime;
      this.timer = setTimeout(() => this.advance(), Math.max(0.3, left) * 1000);
    }

    onTime(v, ended = false) {
      if (v !== this.front || this.player.dragging) return;
      const c = this.clip;
      if (c?.full && !v.loop && (ended || v.currentTime >= c.start + c.length - 0.15 ||
                                 v.currentTime < c.start - 0.5)) {
        if (c.loopable) {
          v.currentTime = c.start;
          if (!paused && !this.held) v.play().catch(() => {});
        } else if (ended || v.currentTime >= c.start) {
          this.advance();
        }
      }
    }

    async prefetch() {
      const gen = this.gen;
      const clip = await this.pick().catch(() => null);
      if (!clip || gen !== this.gen) return;
      try {
        const el = await this.load(clip);
        if (gen === this.gen) this.next = { clip, el };
      } catch (e) { /* advance() loads on demand */ }
    }

    // The next clip for this cell, chosen for its current shape.
    pick() {
      const pref = this.prefer && clipById(this.prefer);
      this.prefer = null;
      const own = solo === this && this.clip && clipById(this.clip.source);
      const c = this.pinned ? clipById(this.pinned) : own && feeds(own) ? own
              : pref && feeds(pref) ? pref : pickSource(this);
      if (!c) return Promise.resolve(null);
      const r = this.rect;
      return fetchClip(c, { full: !!this.pinned && c.full, cell: this,
                            frame: r && r.w / r.h, highlight: !!r && standsOut(r, cells.size) });
    }

    // Is `clip` still right for this cell, as the composition is now?
    fits(clip) {
      const c = clipById(clip.source);
      if (!c || clip.rangeKey !== rangeKey(c)) return false;
      if (this.pinned ? clip.source !== this.pinned || clip.full !== c.full : !feeds(c)) return false;
      const r = this.rect;
      return clip.full || clip.keep || !r || !standsOut(r, cells.size) || !clash(r.w / r.h, clip.aspect);
    }

    async advance() {
      clearTimeout(this.timer);
      let n = this.next;
      this.next = null;
      if (n && (this.prefer || !this.fits(n.clip))) n = null;
      const gen = ++this.gen;
      if (!n) {
        const clip = await this.pick().catch(() => null);
        if (gen !== this.gen) return;
        if (!clip) {
          if (!this.pinned && !feeders().length) serial(() => dropCell(this));
          else this.timer = setTimeout(() => this.advance(), 3000);
          return;
        }
        this.loading = true;
        try { n = { clip, el: await this.load(clip) }; }
        catch (e) {
          if (gen === this.gen) { this.loading = false; this.timer = setTimeout(() => this.advance(), 2000); }
          return;
        }
        if (gen !== this.gen) return;
        this.loading = false;
      }
      this.show(n.clip, n.el);
    }

    // The clip on screen now belongs to `c`, or `c` changed between "in
    // full" and random clips: what plays goes on from where it is, under
    // the new rules.
    adopt(c) {
      const v = this.front, full = this.full, R = rhythm();
      clearTimeout(this.timer);
      this.gen++;                // whatever was loading is not wanted any more
      this.next = null;
      this.loading = false;
      const clip = this.clip = { ...this.clip, source: c.id, rangeKey: rangeKey(c), full,
                                 loopable: full && isFile(c.scope) };
      if (full) {
        clip.start = 0;
        clip.length = clip.dur;
        this.recut(c);
      } else {
        v.loop = false;
        clip.start = v.currentTime;
        clip.length = Math.min(R.min + Math.random() * (R.max - R.min), Math.max(0.5, clip.dur - clip.start));
      }
      this.fit();
      this.arm();
      this.renderOverlay();
      if (!clip.loopable) this.prefetch();
    }

    // Alone on the stage with a low-res proxy: go on with the original.
    async sharpen() {
      if (!this.clip?.loopable || !this.front._low) return;
      const gen = this.gen, old = this.front;
      try {
        const el = await this.load(this.clip, true);
        if (gen !== this.gen) return;
        if (Math.abs(el.currentTime - old.currentTime) > 1.5) el.currentTime = old.currentTime;
        this.show(this.clip, el);
      } catch (e) { /* the proxy goes on */ }
    }

    // The portion of a clip played in full changed: re-cut in place.
    recut(c) {
      const clip = this.clip, v = this.front;
      if (!clip?.full) return;
      [clip.start, clip.length] = c.range ? [c.range[0], c.range[1] - c.range[0]] : [0, clip.dur];
      clip.rangeKey = rangeKey(c);
      v.loop = clip.loopable && !c.range;
      if (v.currentTime < clip.start || v.currentTime > clip.start + clip.length) v.currentTime = clip.start;
      this.player.setRange(c.range, clip.dur);
    }

    place(rect) {
      this.rect = rect;
      Object.assign(this.el.style, {
        left: rect.x + "px", top: rect.y + "px",
        width: rect.w + "px", height: rect.h + "px",
      });
      this.el.classList.toggle("small", rect.w < 420 || rect.h < 280);
      this.el.classList.toggle("tiny", rect.w < 300 || rect.h < 200);
      this.el.classList.toggle("wide", rect.w >= 900);
      this.fit();
    }

    // The black bars baked into the frame: found on the first frames that
    // are not black (crop.js), then cut away.
    refreshCrop(tries) {
      const v = this.front;
      if (!this.clip || !v.videoWidth) return;
      if (!detectCrop(v, this.clip.file) && tries > 1) {
        this.cropT = setTimeout(() => this.refreshCrop(tries - 1), 1500);
        return;
      }
      this.clip.aspect = aspectOf(this.clip.file, v.videoWidth, v.videoHeight);
      this.fit();
    }

    // Clips cover their cell, minus the baked-in bars (contain + a scale
    // that blows the content box up to cover the cell). A video watched in
    // full is contained instead: nothing of it is cut.
    fit() {
      const v = this.front, r = this.rect, full = this.full;
      for (const x of this.videos) { x.style.objectFit = full ? "contain" : "cover"; x.style.transform = ""; }
      const box = this.clip && cropCache.get(this.clip.file);
      if (!box || !r || !v.videoWidth || (box.w > 0.98 && box.h > 0.98)) return;
      const vw = v.videoWidth, vh = v.videoHeight, s = Math.min(r.w / vw, r.h / vh);
      const k = clamp((full ? Math.min : Math.max)(r.w / (box.w * vw * s), r.h / (box.h * vh * s)), 1, 8);
      const dx = (box.x + box.w / 2 - 0.5) * vw * s;
      const dy = (box.y + box.h / 2 - 0.5) * vh * s;
      v.style.objectFit = "contain";
      v.style.transform = `translate(${-k * dx}px, ${-k * dy}px) scale(${k})`;
    }

    // The rhythm changed: a clip longer than the new rhythm allows ends
    // sooner (clips are only ever shortened: a window can't grow past what
    // the server cut); so does the prefetched one.
    retime() {
      const R = rhythm(), want = () => R.min + Math.random() * (R.max - R.min);
      const c = this.clip;
      if (c && !c.full) {
        const elapsed = this.front.currentTime - c.start;
        c.length = Math.min(c.length, Math.max(elapsed + 0.4, want()));
        this.arm();
      }
      if (this.next && !this.next.clip.full) this.next.clip.length = Math.min(this.next.clip.length, want());
    }

    setPaused(p) {
      const v = this.front;
      if (p || this.held) { clearTimeout(this.timer); v.pause(); }
      else { v.play().catch(() => {}); this.arm(); }
    }

    // --- the cell's own controls: its player (js/player.js) with the
    // cell's actions, and a resize handle in every corner. A tap shows or
    // hides them; they go away by themselves, except while it is paused. ---
    buildOverlay() {
      this.player = new CellPlayer({
        poke: () => this.poke(),
        next: () => { this.held = false; this.advance(); },
        play: held => { this.held = held; this.arm(); },
        sound: v => { this.silenced = v.muted; this.volume = v.volume; },
      });
      this.corners = ["nw", "ne", "sw", "se"].map(k => {
        const h = document.createElement("div");
        h.className = "tile-resize " + k;
        this.resizable(h, k);
        return h;
      });
    }

    renderOverlay() {
      const c = this.source;
      if (!c) return;
      const file = this.clip?.file, full = this.full, p = this.player;
      p.top.innerHTML =
        `<span class="material-icons-round">${!c.scope ? "home" : isFile(c.scope) ? "movie" : "folder"}</span>` +
        `<span class="tile-file">${escapeHtml(scopeLabel(c.scope))}` +
        (file && file !== c.scope ? ` <small>${escapeHtml(file.split("/").pop())}</small>` : "") + "</span>";
      this.el.classList.toggle("is-full", full);
      p.setRange(isFile(c.scope) ? c.range : null, this.clip?.dur);
      const star = cellBtn("", solo === this ? "Torna alla regia"
                                                                : "In primo piano: solo questo, per intero",
                           () => highlight(this));
      star.innerHTML = '<svg aria-hidden="true"><use href="#solo"/></svg>';
      star.classList.toggle("on", solo === this);
      const file1 = isFile(c.scope), items = [
        { icon: "all_inclusive", label: "Sempre sullo schermo", on: !!this.pinned,
          tap: () => setAlways(this, !this.pinned) },
        { icon: "smart_display", label: "Per intero", on: full, tap: () => setFull(this, !this.full) },
      ];
      if (solo !== this)
        items.push({ icon: "lock", label: "Bloccato qui", on: !!c.lock, tap: () => lockCell(this) });
      if (file1)
        items.push({ icon: "content_cut", label: "Porzione",
                     value: c.range ? `${fmtTime(c.range[0])} – ${fmtTime(c.range[1])}` : "Tutto il video",
                     tap: () => { p.openMenu(false); openEditor(c.id); } });
      items.push({ icon: "volume_up", label: "Volume", volume: this.volume ?? cfg.volume, tap: v => {
        this.volume = this.front.volume = v;
        this.silenced = this.front.muted = v === 0;
      } });
      p.setMenu(items);
      p.actions.replaceChildren(star);
    }

    get uiShown() { return this.el.classList.contains("ui"); }

    showUi(on) {
      clearTimeout(this.overlayT);
      this.el.classList.toggle("ui", on);
      this.player.show(on);
    }

    // Show the controls for a while.
    poke() {
      this.showUi(true);
      const hide = () => {
        if (this.player.dragging || this.player.menuOpen || this.sizing || this.held) this.overlayT = setTimeout(hide, 1000);
        else this.showUi(false);
      };
      this.overlayT = setTimeout(hide, OVERLAY_MS);
    }

    // Drag the cell anywhere. It follows the finger; the others make room
    // as it goes (arrange()), all of them still playing, and `slot` shows
    // where it would land. On release it stays there, locked.
    movable() {
      let g = null, dragged = false, timer = null, lastTap = 0;
      const el = this.el;
      const preview = () => {
        timer = null;
        if (!g?.on || (g.seen && Math.abs(g.r.x - g.seen.x) + Math.abs(g.r.y - g.seen.y) < 10)) return;
        g.seen = g.r;
        const a = arrange(this, g.r);
        if (!a) return;
        L = a.L;
        layout();
        Object.assign(slot.style, { left: a.r.x + GAP + "px", top: a.r.y + GAP + "px",
                                    width: a.r.w - 2 * GAP + "px", height: a.r.h - 2 * GAP + "px" });
        slot.classList.remove("hidden");
      };
      el.addEventListener("pointerdown", e => {
        dragged = false;
        if (g || solo || this.sizing || (e.button !== undefined && e.button !== 0)) return;
        g = { id: e.pointerId, x0: e.clientX, y0: e.clientY };
      });
      el.addEventListener("pointermove", e => {
        if (!g || e.pointerId !== g.id) return;
        const dx = e.clientX - g.x0, dy = e.clientY - g.y0, { W, H } = stageSize();
        if (!g.on) {
          if (Math.hypot(dx, dy) < DRAG_SLOP) return;
          const now = rects(L).find(x => x.cell === this);
          if (!now || solo || cells.size < 2) { g = null; return; }
          Object.assign(g, { on: true, r0: { ...now.r }, r: { ...now.r }, before: clone(L), cells: [...cells] });
          try { el.setPointerCapture(e.pointerId); } catch (err) {}
          dragged = this.sizing = true;
          keepPlaying();
          this.showUi(false);
          el.classList.add("moving");
        }
        g.r = { ...g.r0, x: clamp(g.r0.x + dx, 0, W - g.r0.w), y: clamp(g.r0.y + dy, 0, H - g.r0.h) };
        this.place({ x: g.r.x + GAP, y: g.r.y + GAP, w: g.r.w - 2 * GAP, h: g.r.h - 2 * GAP });
        timer ||= setTimeout(preview, 180);
      });
      const end = e => {
        if (!g || e.pointerId !== g.id) return;
        const d = g;
        g = null;
        if (!d.on) return;
        clearTimeout(timer);
        timer = null;
        this.sizing = false;
        el.classList.remove("moving");
        slot.classList.add("hidden");
        if (!active || !cells.has(this)) return;
        const far = Math.abs(d.r.x - d.r0.x) + Math.abs(d.r.y - d.r0.y) > 8;
        if (e.type === "pointerup" && far && moveTo(this, d.r)) return;
        // Not moved after all: everything back where it was.
        if (d.cells.length === cells.size && d.cells.every(c => cells.has(c))) { L = d.before; layout(); }
        else relayoutLocks();
      };
      el.addEventListener("pointerup", end);
      el.addEventListener("pointercancel", end);
      el.addEventListener("click", e => {
        if (dragged) { dragged = false; return; }
        if (Date.now() - (this.player.closedAt || 0) < 500) return;   // that tap closed the menu
        // Twice on a side of a video in full: 10 s back or forward.
        const b = el.getBoundingClientRect(), at = (e.clientX - b.left) / b.width;
        const twice = Date.now() - lastTap < 320;
        lastTap = Date.now();
        if (twice && this.full && Math.abs(at - 0.5) > 0.17) {
          this.player.seek(at < 0.5 ? -10 : 10);
          this.poke();
          return;
        }
        if (this.uiShown) this.showUi(false); else this.poke();
      });
    }

    // Resize from corner `k` ("nw", "ne", "sw", "se"). The cell follows
    // the finger on its own (snapping to the stage's edges and to the
    // locked cells), never over a locked cell; on release it stays there,
    // locked, and the regia lays the rest out around it.
    resizable(h, k) {
      let g = null;
      stopDrag(h);
      h.addEventListener("click", e => e.stopPropagation());
      h.addEventListener("pointerdown", e => {
        if (e.button !== undefined && e.button !== 0) return;
        const e0 = rects(L).find(x => x.cell === this);
        if (!e0 || solo) return;
        try { h.setPointerCapture(e.pointerId); } catch (err) {}
        const { W, H } = stageSize();
        const others = lockedOf().filter(l => l.cell !== this)
          .map(l => ({ x: l.r.x * W, y: l.r.y * H, w: l.r.w * W, h: l.r.h * H }));
        g = { x0: e.clientX, y0: e.clientY, r0: { ...e0.r }, r: { ...e0.r }, W, H, others };
        this.sizing = true;
        this.el.classList.add("resizing");
        this.poke();
      });
      h.addEventListener("pointermove", e => {
        if (!g) return;
        const { r0, W, H, others } = g, dx = e.clientX - g.x0, dy = e.clientY - g.y0;
        let x0 = r0.x, x1 = r0.x + r0.w, y0 = r0.y, y1 = r0.y + r0.h;
        if (k.includes("w")) x0 += dx; else x1 += dx;
        if (k.includes("n")) y0 += dy; else y1 += dy;
        const snapX = [0, W, ...others.flatMap(o => [o.x, o.x + o.w])];
        const snapY = [0, H, ...others.flatMap(o => [o.y, o.y + o.h])];
        const snap = (v, list) => list.reduce((b, s) => Math.abs(s - v) < Math.abs(b - v) ? s : b, v);
        const near = (v, list) => { const s = snap(v, list); return Math.abs(s - v) < SNAP ? s : v; };
        x0 = clamp(near(x0, snapX), 0, W); x1 = clamp(near(x1, snapX), 0, W);
        y0 = clamp(near(y0, snapY), 0, H); y1 = clamp(near(y1, snapY), 0, H);
        if (x1 - x0 < RESIZE_MIN || y1 - y0 < RESIZE_MIN) return;
        const r = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
        const E = 1;
        if (others.some(o => r.x < o.x + o.w - E && o.x < r.x + r.w - E &&
                             r.y < o.y + o.h - E && o.y < r.y + r.h - E)) return;
        g.r = r;
        this.place({ x: r.x + GAP, y: r.y + GAP, w: r.w - 2 * GAP, h: r.h - 2 * GAP });
      });
      const end = e => {
        if (!g) return;
        const { r, r0, W, H, others: g0others } = g;
        g = null;
        this.sizing = false;
        this.el.classList.remove("resizing");
        const moved = Math.abs(r.x - r0.x) + Math.abs(r.y - r0.y) + Math.abs(r.w - r0.w) + Math.abs(r.h - r0.h) > 4;
        if (e.type === "pointerup" && moved) {
          const f = settleEdges(r, W, H, g0others);
          resizeTo(this, { x: f.x / W, y: f.y / H, w: f.w / W, h: f.h / H });
        }
        else layout();
      };
      h.addEventListener("pointerup", end);
      h.addEventListener("pointercancel", end);
    }

    destroy() {
      this.gen++;
      clearTimeout(this.timer);
      clearTimeout(this.cropT);
      clearTimeout(this.overlayT);
      for (const v of this.videos) {
        v._done?.(false);
        v.pause();
        v.removeAttribute("src");
        v.load();                // release decoder + buffers
      }
      this.player.destroy();
      this.el.remove();
    }
  }

  // -------------------------------------------------------------------
  //  Layout: put the cells where the plan says (see regia-plan.js)
  // -------------------------------------------------------------------
  function layout() {
    stage.classList.toggle("solo", !!solo);
    for (const { cell, r } of rects(L))
      if (!cell.sizing) cell.place({ x: r.x + GAP, y: r.y + GAP, w: r.w - 2 * GAP, h: r.h - 2 * GAP });
    // Smart crop depends on the final size: redo it once the move ends.
    setTimeout(() => { for (const c of cells) c.fit(); }, FADE_MS + 100);
    // A cell that grew into the spotlight with a clip of the wrong
    // orientation gets a better one now, not when its clip ends.
    for (const c of cells)
      if (c.clip && !c.fits(c.clip) && clipById(c.clip.source)) c.advance();
  }

  const lockedOf = () => cfg.clips.filter(c => c.lock && pinnedCell(c.id))
    .map(c => ({ cell: pinnedCell(c.id), r: c.lock }));
  const currentLockKey = () => JSON.stringify(lockedOf().map(({ cell, r }) => [cell.pinned, r]));

  // The stage cut around `locks` ([{cell, r}], fractions), with the other
  // cells put back in the free space, biggest first: {L, left} (left: the
  // cells there was no space for), or null for a pinwheel of locks no
  // straight cut can separate.
  function planAround(locks) {
    const fr = Plan.frame(locks);
    if (!fr) return null;
    let next = { fixed: fr.fixed, regions: fr.boxes.map(box => ({ box, tree: null })) };
    const fixed = new Set(fr.fixed.map(f => f.cell)), left = [];
    const area = c => c.rect ? c.rect.w * c.rect.h : 0;
    for (const cell of [...cells].filter(c => !fixed.has(c)).sort((a, b) => area(b) - area(a))) {
      const plan = cheapest(withCell(next, cell));
      if (plan) next = plan.tree; else left.push(cell);
    }
    return { L: next, left };
  }

  // Locked cells changed: cut the stage again around them.
  function relayoutLocks() {
    let locks = lockedOf(), plan = planAround(locks);
    while (!plan) {
      const { cell } = locks.pop();
      const c = clipById(cell.pinned);
      if (c) c.lock = null;
      toast("Non riesco a bloccarlo lì: lo lascio libero");
      persist();
      plan = planAround(locks);
    }
    plan.left.forEach(retire);
    L = plan.L;
    lockKey = currentLockKey();
    layout();
    renderPanel();
  }

  // -------------------------------------------------------------------
  //  Moving a cell by hand
  // -------------------------------------------------------------------
  const overlap = (a, b) => Math.min(a.x + a.w - b.x, b.x + b.w - a.x) > 1 &&
                            Math.min(a.y + a.h - b.y, b.y + b.h - a.y) > 1;

  // The best stage with `cell` at `want` (px): every cell that is on
  // screen stays on screen. The place asked for is a wish: the cell may
  // slide or stretch to a wall when that saves a black hole or a crumb,
  // paid for by how far it goes. Locked cells hold their place unless the
  // cell is dropped on them; a slight overlap pushes the cell off instead.
  // Returns {L, r (px), evicted}, or null.
  function arrange(cell, want) {
    const { W, H } = stageSize(), others = cells.size - 1;
    const frac = r => ({ x: r.x / W, y: r.y / H, w: r.w / W, h: r.h / H });
    const locks = lockedOf().filter(l => l.cell !== cell)
      .map(l => ({ ...l, px: { x: l.r.x * W, y: l.r.y * H, w: l.r.w * W, h: l.r.h * H } }));

    let base = { ...want };
    for (const { px: o } of locks) {
      if (!overlap(base, o)) continue;
      const moves = [
        [base.x + base.w - o.x, base.w, o.w, { x: o.x - base.w }], [o.x + o.w - base.x, base.w, o.w, { x: o.x + o.w }],
        [base.y + base.h - o.y, base.h, o.h, { y: o.y - base.h }], [o.y + o.h - base.y, base.h, o.h, { y: o.y + o.h }],
      ].filter(([d, a, b]) => d < 0.3 * Math.min(a, b)).sort((a, b) => a[0] - b[0]);
      for (const [, , , to] of moves) {
        const r = { ...base, ...to };
        if (r.x < -1 || r.y < -1 || r.x + r.w > W + 1 || r.y + r.h > H + 1) continue;
        if (locks.some(l => overlap(r, l.px))) continue;
        base = r;
        break;
      }
    }

    for (const k of [1, 0.75, 0.55]) {      // smaller only when nothing else works
      const w = base.w * k, h = base.h * k;
      const mid = { x: base.x + (base.w - w) / 2, y: base.y + (base.h - h) / 2, w, h };
      // Along one axis: as it is, against either wall, stretched to them.
      const spans = (p, s, S) => [[p, s], [0, s], [S - s, s], [0, p + s], [p, S - p], [0, S]]
        .filter(([a, b], i, all) => all.findIndex(([c, d]) => Math.abs(a - c) + Math.abs(b - d) < 4) === i);
      const tries = [];
      for (const [x, rw] of spans(mid.x, w, W)) {
        for (const [y, rh] of spans(mid.y, h, H)) {
          const r = { x, y, w: rw, h: rh };
          const evicted = locks.filter(l => overlap(r, l.px));
          const keep = locks.filter(l => !evicted.includes(l)).map(l => ({ cell: l.cell, r: l.r }));
          const all = [...keep, { cell, r: frac(r) }], fr = Plan.frame(all);
          if (!fr || !fr.boxes.length) continue;
          const size = b => b.w * b.h;
          // What would stay black: space too thin to use, regions nobody is left for.
          const dead = 1 - fr.fixed.reduce((n, f) => n + size(f.r), 0) - fr.boxes.reduce((n, b) => n + size(b), 0);
          const holes = fr.boxes.map(size).sort((a, b) => b - a).slice(others - keep.length);
          const far = (Math.abs(r.x - want.x) + Math.abs(r.x + r.w - want.x - want.w)) / W +
                      (Math.abs(r.y - want.y) + Math.abs(r.y + r.h - want.y - want.h)) / H;
          const paid = 8 * far + 30 * dead + 4 * evicted.length;
          tries.push({ r, all, evicted, paid, rough: paid + holes.reduce((n, a) => n + 3 + 30 * a, 0) });
        }
      }
      let best = null;
      for (const t of tries.sort((a, b) => a.rough - b.rough).slice(0, 5)) {
        const plan = planAround(t.all);
        if (!plan || plan.left.length) continue;
        const score = cost(plan.L) + t.paid;
        if (!best || score < best.score) best = { score, L: plan.L, r: t.r, evicted: t.evicted.map(l => l.cell) };
      }
      if (best) return best;
    }
    return null;
  }

  // The clips on screen play to their end, even in a frame of another
  // shape: a change made by hand never cuts one short.
  function keepPlaying() {
    for (const c of cells) if (c.clip) c.clip.keep = true;
  }

  // Leave `cell` at `r` (px): always on screen and locked there. Locked
  // cells it was dropped on are locked again where they ended up.
  function moveTo(cell, r) {
    const a = arrange(cell, r), { W, H } = stageSize();
    if (!a) { toast("Lì non c'è spazio per tutti"); return false; }
    const c = claim(cell, "Sposta");
    if (!c) return false;
    const lockAt = (clip, q) => { clip.lock = { x: q.x / W, y: q.y / H, w: q.w / W, h: q.h / H }; };
    lockAt(c, a.r);
    L = a.L;
    if (a.evicted.length) {
      for (const x of rects(L))
        if (a.evicted.includes(x.cell)) lockAt(clipById(x.cell.pinned), x.r);
    } else {
      lockKey = currentLockKey();      // L is already cut around it
      layout();
    }
    changed();
    return true;
  }

  // -------------------------------------------------------------------
  //  The director
  // -------------------------------------------------------------------
  // Number of cells wanted now: a slow wave from the fewest that fill the
  // stage up to the density and back, each level held for two moves.
  function targetCount() {
    const pinned = cfg.clips.filter(always).length;
    if (!feeders().length || (L.fixed.length && !L.regions.length)) return pinned;
    const lo = Math.min(MAX_CELLS, Math.max(pinned + (floating().length ? 1 : 0), L.fixed.length + L.regions.length));
    const hi = Math.max(cfg.density, lo);
    const up = [];
    for (let k = lo; k <= hi; k++) up.push(k);
    const wave = up.concat(up.slice(1, -1).reverse());
    return wave[Math.floor(beat / 2) % wave.length];
  }

  // Add a cell: for the "always" clip `pin`, or a floating one (playing
  // `prefer` first, if given).
  async function grow(pin = null, prefer = null) {
    if (!active || solo) return;
    const ep = epoch;
    const cell = new Cell(pin ? pin.id : null);
    try {
      const src = pin || prefer || pickSource(cell);
      if (!src) throw new Error("no clips");
      const clip = await fetchClip(src, { full: !!pin && pin.full, cell });
      if (!clip) throw new Error("no clip");
      cell.pending = clip.aspect;
      const locked = !!pin?.lock;
      if (!locked) {
        const plan = cheapest(withCell(L, cell));
        // Adding would make the stage clearly worse: skip this move
        // (never for a clip that is always on screen).
        if (!plan || (!pin && cells.size && plan.cost - cost(L) > 8)) throw new Error("no room");
      }
      const el = await cell.load(clip);
      // The stage may have changed while it was loading: «in primo piano»
      // wants no other cell.
      if (!active || solo || ep !== epoch || !clipById(src.id)) throw new Error("stopped");
      if (el.videoWidth) clip.aspect = cell.pending = aspectOf(clip.file, el.videoWidth, el.videoHeight);
      cells.add(cell);
      if (locked) {
        relayoutLocks();
      } else {
        // Re-plan with the real shape: the stage may have moved meanwhile.
        const plan = cheapest(withCell(L, cell));
        if (!plan) { cells.delete(cell); throw new Error("no room"); }
        L = plan.tree;
        layout();
      }
      cell.show(clip, el);
      requestAnimationFrame(() => cell.el.classList.add("in"));
      renderPanel();
      return true;
    } catch (e) {
      cell.destroy();
      return false;
    }
  }

  // Take a cell off the stage, fading.
  function retire(cell) {
    cells.delete(cell);
    cell.el.classList.remove("in");
    cell.el.classList.add("out");
    setTimeout(() => cell.destroy(), FADE_MS);
  }

  function dropCell(cell) {
    if (!cells.has(cell)) return;
    if (cell === solo) { solo = null; cfg.density = soloDensity || cfg.density; soloDensity = null; }
    const wasFixed = L.fixed.some(f => f.cell === cell);
    L = without(L, cell);
    retire(cell);
    if (wasFixed) relayoutLocks();
    else { optimize(L); layout(); }
    renderPanel();
  }

  // Remove the floating cell whose departure leaves the best stage: a
  // clip that was on screen more than its prominence asks goes first,
  // older cells go first when it's a close call.
  function shrink() {
    const list = [...cells].filter(c => !c.pinned && !c.held);
    let best = null;
    list.forEach((cell, i) => {
      const t = without(L, cell), src = clipById(cell.clip?.source);
      const surplus = src ? (presence.get(src.id) || 0) - src.prominence : 1;
      const s = optimize(t) - 0.4 * (list.length - i) / list.length - 2 * surplus;
      if (!best || s < best.s) best = { s, cell, t };
    });
    if (!best) return;
    L = best.t;
    retire(best.cell);
    layout();
    renderPanel();
  }

  // Re-plan the cells on stage: their clips change shape over time.
  function settle() {
    const t = clone(L);
    if (optimize(t) >= cost(L) - 0.05) return false;
    L = t;
    layout();
    return true;
  }

  // A small random breath of one split, kept only if the stage stays good.
  function nudge() {
    const t = clone(L), sp = splitsOf(t);
    if (!sp.length) return false;
    const s = sp[Math.floor(Math.random() * sp.length)];
    s.ratio = clamp(s.ratio + (Math.random() < 0.5 ? -1 : 1) * (0.05 + Math.random() * 0.05), 0.3, 0.7);
    if (cost(t) > cost(L) + 0.4) return false;
    L = t;
    layout();
    return true;
  }

  // Clips that are always on screen get their cell first, making room
  // when the stage is full.
  async function ensurePinned() {
    for (const c of cfg.clips) {
      if (!active || !always(c) || pinnedCell(c.id)) continue;
      if (cells.size >= MAX_CELLS) shrink();
      await grow(c);
    }
  }

  // The stage after a change of the composition, at once: cells of a clip
  // taken out leave now (the others close the gap), cells whose clip no
  // longer fits change it, prefetched clips that no longer fit are
  // dropped. Only what needs loading (new cells) waits its turn.
  function syncNow() {
    if (!active) return;
    for (const cell of [...cells]) {
      if (cell.pinned) {
        const c = clipById(cell.pinned);
        if (!c) { dropCell(cell); continue; }
        if (!always(c)) cell.pinned = null;
      } else if (cell.clip) {
        const c = clipById(cell.clip.source);
        if (!c) { dropCell(cell); continue; }
        // A floating cell whose clip became "always" simply keeps it.
        if (always(c) && !pinnedCell(c.id)) cell.pinned = c.id;
      }
      // In full, or back to random clips: from where it is.
      const own = cell.source;
      if (cell.clip && own?.id === cell.clip.source && cell.clip.full !== cell.full &&
          cell.clip.rangeKey === rangeKey(own)) cell.adopt(own);
      if (cell.next && !cell.fits(cell.next.clip)) {
        cell.next = null;
        if (!cell.loading && !cell.clip?.loopable) cell.prefetch();
      }
      if (cell.clip && !cell.fits(cell.clip)) {
        if (!cell.pinned && !feeders().length) { dropCell(cell); continue; }
        cell.advance();
      }
      cell.fit();
      cell.renderOverlay();
    }
    if (solo && !cells.has(solo)) endSolo(false);
    if (!solo && currentLockKey() !== lockKey) relayoutLocks();
    renderPanel();
    serial(syncCells);
  }

  async function syncCells() {
    if (!active || solo) return;
    await ensurePinned();
    if (!cells.size && floating().length) await grow();
    await fitDensity();
    renderPanel();
  }

  // The density moved: one cell more now, or the extra ones leave now.
  async function fitDensity() {
    if (!active || solo || !feeders().length) return;
    const pinned = cfg.clips.filter(always).length;
    const hi = Math.max(cfg.density, pinned);
    for (let n = cells.size; cells.size > hi && n > 0; n--) shrink();
    if (cells.size < Math.min(cfg.density, MAX_CELLS)) await grow();
  }

  // How far the cells would travel from where they are now, as a share of
  // the stage: below a few percent a "new" arrangement isn't one.
  function travel(t) {
    const { W, H } = stageSize(), now = new Map(rects(L).map(x => [x.cell, x.r]));
    let d = 0;
    for (const { cell, r } of rects(t)) {
      const o = now.get(cell);
      if (o) d = Math.max(d, (Math.abs(r.x - o.x) + Math.abs(r.y - o.y) +
                              Math.abs(r.w - o.w) + Math.abs(r.h - o.h)) / (W + H));
    }
    return d;
  }

  // Two cells that aren't locked trade places (and shapes), if the stage
  // stays about as good. The move glides (CSS transitions).
  function swap() {
    const t = clone(L), ls = leaves(t);
    if (ls.length < 2) return false;
    const i = Math.floor(Math.random() * ls.length);
    let j = Math.floor(Math.random() * (ls.length - 1));
    if (j >= i) j++;
    [ls[i].cell, ls[j].cell] = [ls[j].cell, ls[i].cell];
    const c = optimize(t, true);
    if (c > cost(L, true) + 1 || travel(t) < 0.05) return false;
    L = t;
    layout();
    return true;
  }

  // A whole new arrangement of the cells that aren't locked: put back in
  // a random order, each time in one of the three best places, and keep
  // the best of a few tries if it is about as good as what is on stage.
  function rearrange() {
    const fixed = new Set(L.fixed.map(f => f.cell));
    const free = [...cells].filter(c => !fixed.has(c));
    if (free.length < 2) return false;
    const base = { fixed: L.fixed.map(f => ({ ...f })), regions: L.regions.map(g => ({ box: g.box, tree: null })) };
    let best = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      let t = base;
      for (const cell of [...free].sort(() => Math.random() - 0.5)) {
        const cands = withCell(t, cell).map(x => ({ x, c: cost(x, true) })).sort((a, b) => a.c - b.c);
        if (!cands.length) return false;
        t = cands[Math.floor(Math.random() * Math.min(3, cands.length))].x;
      }
      const c = optimize(t, true);
      if (travel(t) >= 0.08 && (!best || c < best.c)) best = { t, c };
    }
    if (!best || best.c > cost(L, true) + 1.5) return false;
    L = best.t;
    layout();
    return true;
  }

  async function step() {
    if (!active || paused || !cfg.clips.length || solo || [...cells].some(c => c.sizing)) return;
    beat++;
    await ensurePinned();
    if (!active || solo) return;
    const want = targetCount();
    if (cells.size < want) await grow();
    else if (cells.size > want) shrink();
    else if (!settle()) {
      // With clips coming and going the stage already changes; with only
      // clips that are always on screen, the cells themselves must move.
      const still = !feeders().length, r = Math.random();
      if (r < (still ? 0.35 : 0.1) && rearrange()) return;
      if (r < (still ? 0.7 : 0.2) && swap()) return;
      if (Math.random() < 0.5 && nudge()) return;
      const list = [...cells].filter(c => !c.full && !c.held);
      list[Math.floor(Math.random() * list.length)]?.advance();
    }
  }

  function tick() {
    clearTimeout(tickT);
    if (!active) return;
    tickT = setTimeout(tick, rhythm().tick * 1000);
    serial(step);
  }

  // Once a second: what is on screen, for the prominences.
  function sample() {
    const on = new Set([...cells].map(c => c.clip?.source));
    if (!paused) {
      const a = 1 / PRESENCE_WINDOW;
      for (const c of cfg.clips)
        presence.set(c.id, (presence.get(c.id) || 0) * (1 - a) + (on.has(c.id) ? a : 0));
    }
    paintLive(on);
  }

  // -------------------------------------------------------------------
  //  Edits (from the panel, the cells' controls and the library)
  // -------------------------------------------------------------------
  function normalize(c) {
    if (c.prominence < 1) { c.full = false; c.lock = null; }
  }

  // Change clip `id`. `label`: remember it for undo first (null when the
  // caller already did, e.g. while a slider moves).
  function update(id, patch, label) {
    const c = clipById(id);
    if (!c) return;
    if (patch.prominence >= 1 && !always(c) && cfg.clips.filter(always).length >= MAX_CELLS) {
      toast(`Al massimo ${MAX_CELLS} video sempre sullo schermo`);
      patch = { ...patch, prominence: 0.9 };
    }
    if (label) remember(label);
    const lower = patch.prominence !== undefined && patch.prominence < c.prominence;
    Object.assign(c, patch);
    normalize(c);
    // Less present: if it is on screen more than it now should, one of its
    // cells moves on to something else right away.
    if (lower && active && !always(c) && (presence.get(c.id) || 0) > c.prominence &&
        floating().some(x => x.id !== c.id)) {
      const mine = [...cells].filter(x => !x.pinned && x.clip?.source === c.id && x !== solo);
      if (mine.length) {
        presence.set(c.id, Math.max(presence.get(c.id) || 0, c.prominence + 0.3));
        mine[0].advance();
      }
    }
    changed();
  }

  // A clip of its own, always on screen, for `cell` (undoable as `label`):
  // the one it plays, or a copy of it when that one already has its cell.
  // `full`: it is about to play in full, so it stops feeding the other
  // cells; if they need it, the copy goes in full and the clip stays.
  // `file`: just the file it is playing. Returns null when too many are
  // always on screen.
  function claim(cell, label, { full = false, file = false } = {}) {
    const c = cell.source;
    if (!c) return null;
    const single = file && !isFile(c.scope) && cell.clip;
    const owner = always(c) && pinnedCell(c.id);
    const needed = full && !c.full && (feeders().every(x => x === c) ||
                   [...cells].some(x => x !== cell && x.clip?.source === c.id));
    const copy = single || needed || (owner && owner !== cell);
    if (cell.pinned && !copy) { remember(label); return c; }
    if ((copy || !always(c)) && cfg.clips.filter(always).length >= MAX_CELLS) {
      toast(`Al massimo ${MAX_CELLS} video sempre sullo schermo`);
      return null;
    }
    remember(label);
    let own = c;
    if (copy) {
      own = cleanClip({ scope: single ? cell.clip.file : c.scope, range: single ? null : c.range,
                        prominence: 1, lock: cell.pinned ? c.lock : null });
      if (cell.pinned) c.lock = null;    // the place is this cell's
      cfg.clips.push(own);
    }
    own.prominence = 1;
    cell.pinned = own.id;
    if (cell.clip) {
      cell.clip.source = own.id;
      cell.clip.rangeKey = rangeKey(own);
    }
    return own;
  }

  // From a cell's controls: keep what it plays on screen for good, or let
  // it go back to coming and going.
  function setAlways(cell, on) {
    const c = cell.source;
    if (!c) return;
    if (on) { if (!claim(cell, "Sempre sullo schermo")) return; }
    else {
      remember("Non più sempre");
      // A copy made by claim() goes back into the clip it came from.
      const twin = cfg.clips.find(x => x !== c && feeds(x) && x.scope === c.scope && rangeKey(x) === rangeKey(c));
      if (twin) {
        cfg.clips = cfg.clips.filter(x => x !== c);
        cell.pinned = null;
        if (cell.clip) cell.clip.source = twin.id;
      } else {
        c.prominence = DEFAULT_P;
        normalize(c);
      }
    }
    changed();
  }

  // Whole files or random clips, going on from where it is. In full means
  // always on screen too.
  function setFull(cell, on) {
    const c = claim(cell, on ? "Per intero" : "Clip a caso", { full: on });
    if (!c) return;
    c.full = on;
    changed();
  }

  // Locked where it is now (and so always on screen), or free again.
  function lockCell(cell) {
    const now = rects(L).find(x => x.cell === cell), { W, H } = stageSize();
    if (cell.source?.lock) { toggleLock(cell.source.id); return; }
    const c = now && claim(cell, "Blocca");
    if (!c) return;
    c.lock = { x: now.r.x / W, y: now.r.y / H, w: now.r.w / W, h: now.r.h / H };
    changed();
  }

  function toggleLock(id) {
    const c = clipById(id), cell = pinnedCell(id);
    if (!c || !always(c)) return;
    if (!c.lock && solo) { toast("Torna alla regia per bloccarlo"); return; }
    if (!c.lock) {
      const e = cell && rects(L).find(x => x.cell === cell);
      if (!e) { toast("Aspetta che sia sullo schermo per bloccarlo"); return; }
      const { W, H } = stageSize();
      remember("Blocca");
      c.lock = { x: e.r.x / W, y: e.r.y / H, w: e.r.w / W, h: e.r.h / H };
      toast("Bloccato: la regia lavora attorno");
    } else {
      remember("Sblocca");
      c.lock = null;
    }
    changed();
  }

  function setRange(id, range, dur) {
    const c = clipById(id);
    if (!c) return;
    if (range && (range[1] - range[0] < MIN_RANGE || (dur && range[0] <= 0.25 && range[1] >= dur - 0.25)))
      range = null;
    remember("Porzione");
    c.range = range ? [Math.round(range[0] * 100) / 100, Math.round(range[1] * 100) / 100] : null;
    for (const cell of cells) if (cell.clip?.source === id) cell.recut(c);
    changed();
  }

  function remove(id) {
    remember("Togli dalla regia");
    cfg.clips = cfg.clips.filter(c => c.id !== id);
    presence.delete(id);
    changed();
  }

  function add(scope) {
    remember("Aggiungi alla regia");
    if (solo) endSolo(true);
    const c = cleanClip({ scope });
    cfg.clips.push(c);
    toast(`«${scopeLabel(scope)}» nella regia`);
    persist();
    renderPanel();
    if (!active) { start(); return; }
    showWait();
    // Show it right away: in a new cell if there is room, else in place of
    // one of the clips on screen.
    serial(async () => {
      if (!active) return;
      if (cells.size < Math.max(cfg.density, 1) && await grow(null, c)) return;
      const list = [...cells].filter(x => !x.pinned);
      const cell = list[Math.floor(Math.random() * list.length)];
      if (cell) { cell.prefer = c.id; cell.advance(); }
      else await grow(null, c);
    });
  }

  // «In primo piano»: density 1, only `cell` left, over the whole stage
  // (locks wait), and the file it is playing becomes a clip always on
  // screen and in full, going on from where it is. Again, or touching the
  // density, or adding a clip: the regia comes back at the density it had,
  // with that video still in full in it.
  function highlight(cell) {
    if (solo === cell) { endSolo(true); return; }
    if (!cell.clip) return;
    const c = claim(cell, "In primo piano", { full: true, file: true });
    if (!c) return;
    c.full = true;
    solo = cell;
    soloDensity = cfg.density;
    cfg.density = 1;
    for (const x of [...cells]) if (x !== cell) retire(x);
    L = { fixed: [], regions: [{ box: { x: 0, y: 0, w: 1, h: 1 }, tree: { cell } }] };
    lockKey = "";
    if (cell.clip.full) cell.renderOverlay(); else cell.adopt(c);
    layout();
    cell.sharpen();
    persist();
    renderPanel();
    toast("In primo piano · tocca di nuovo il pulsante per tornare alla regia");
  }

  function endSolo(restore) {
    const cell = solo;
    solo = null;
    if (restore && soloDensity) cfg.density = soloDensity;
    soloDensity = null;
    persist();
    renderPanel();
    if (!active) return;
    cell?.renderOverlay();
    serial(async () => {
      if (solo || !active) return;       // already in another solo
      relayoutLocks();
      await ensurePinned();
    });
    tick();
  }

  // On release, an edge left close to the stage's edge or to a locked
  // cell goes all the way: the gap would only be a black strip or a
  // crumb of a cell. `others`: the locked cells, px.
  function settleEdges(r, W, H, others) {
    let x0 = r.x, x1 = r.x + r.w, y0 = r.y, y1 = r.y + r.h;
    const overlaps = (a0, a1, b0, b1) => a0 < b1 - 1 && b0 < a1 - 1;
    const free = (nx0, ny0, nx1, ny1) => !others.some(o =>
      overlaps(nx0, nx1, o.x, o.x + o.w) && overlaps(ny0, ny1, o.y, o.y + o.h));
    // the nearest wall in each direction: the stage, or a locked cell facing it
    const wall = (side) => {
      const facing = others.filter(o => side === "l" || side === "r"
        ? overlaps(y0, y1, o.y, o.y + o.h) : overlaps(x0, x1, o.x, o.x + o.w));
      if (side === "l") return Math.max(0, ...facing.map(o => o.x + o.w).filter(v => v <= x0 + 1));
      if (side === "r") return Math.min(W, ...facing.map(o => o.x).filter(v => v >= x1 - 1));
      if (side === "t") return Math.max(0, ...facing.map(o => o.y + o.h).filter(v => v <= y0 + 1));
      return Math.min(H, ...facing.map(o => o.y).filter(v => v >= y1 - 1));
    };
    const l = wall("l"), rr = wall("r"), t = wall("t"), b = wall("b");
    if (x0 - l < SNAP_GAP && free(l, y0, x1, y1)) x0 = l;
    if (rr - x1 < SNAP_GAP && free(x0, y0, rr, y1)) x1 = rr;
    if (y0 - t < SNAP_GAP && free(x0, t, x1, y1)) y0 = t;
    if (b - y1 < SNAP_GAP && free(x0, y0, x1, b)) y1 = b;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  // A cell resized by hand stays where it was put: its clip becomes
  // "always on screen" and locked there (rect in stage fractions).
  function resizeTo(cell, r) {
    const c = claim(cell, "Ridimensiona");
    if (!c) { layout(); return; }
    keepPlaying();
    c.lock = r;
    changed();
  }

  function setKnob(name, v) {
    if (name === "density" && solo) endSolo(false);
    cfg[name] = v;
    if (name === "volume") for (const c of cells) {
      c.volume = null;
      for (const x of c.videos) x.volume = v;
    }
    if (name === "rhythm" && active) {
      for (const c of cells) c.retime();
      tick();
    }
    if (name === "density" && active) serial(fitDensity);
    persist();
    renderPanel();
  }

  // -------------------------------------------------------------------
  //  Start / stop
  // -------------------------------------------------------------------
  function showWait() {
    const empty = !cfg.clips.length;
    $("smWait").classList.toggle("hidden", !empty || !(active || revealed));
  }

  // Throw away the stage (new composition): cells, layout, presence.
  function reset() {
    epoch++;
    if (solo && soloDensity) cfg.density = soloDensity;
    solo = soloDensity = null;
    for (const c of cells) c.destroy();
    cells.clear();
    L = Plan.empty();
    lockKey = "";
    presence.clear();
  }

  function start() {
    if (!cfg.clips.length) {
      openDrawer("lib");
      toast("Trascina qualche video sulla regia");
      return;
    }
    if (!active) {
      active = true;
      revealed = false;
      hideStart();
      document.body.classList.add("regia-on");
      stage.classList.remove("hidden");
      beat = 0;
      clearInterval(presT);
      presT = setInterval(sample, 1000);
    }
    paused = false;
    updatePauseBtn();
    for (const c of cells) c.setPaused(false);
    showWait();
    renderPanel();
    serial(syncCells);
    tick();
  }

  function stop() {
    if (!active && !revealed) return;
    clearTimeout(tickT);
    clearInterval(presT);
    reset();
    active = revealed = false;
    paused = false;
    updatePauseBtn();
    document.body.classList.remove("regia-on");
    stage.classList.add("hidden");
    showWait();
    showStart();
    renderPanel();
  }

  // Open a composition (a saved one, or just one entry of the library).
  function load(comp, from = null) {
    if (cfg.clips.length) remember("Apri composizione");
    cfg = clean(comp);
    origin = from;
    reset();
    persist();
    renderPanel();
    start();
  }

  function playOnly(scope) {
    const file = isFile(scope);
    load({ ...cfg, clips: [{ scope, prominence: file ? 1 : DEFAULT_P, full: file }] });
    closeSidebar();
  }

  function restore(snap) {
    if (solo) endSolo(false);
    cfg = clean(snap);
    changed();
  }

  // While a library card is dragged with nothing playing: show the empty
  // stage, that is where it goes.
  function reveal() {
    if (active) return;
    revealed = true;
    hideStart();
    stage.classList.remove("hidden");
    showWait();
  }

  function unreveal() {
    if (active || !revealed) return;
    revealed = false;
    stage.classList.add("hidden");
    showWait();
    if (!$("sidebar").classList.contains("open")) showStart();
  }

  function init() {
    stage = $("smart-stage");
    Plan.attach(stage);
    slot = document.createElement("div");
    slot.id = "move-slot";
    slot.className = "hidden";
    stage.append(slot);
    try {
      const s = JSON.parse(localStorage.getItem(STORE)) || {};
      cfg = clean(s.cfg || {});
      origin = s.origin || null;
    } catch (e) {}
    $("smWaitLib").addEventListener("click", () => openDrawer("lib"));
    window.addEventListener("resize", () => { if (active) layout(); });
  }

  window.addEventListener("load", init);

  return {
    get active() { return active || revealed; },
    get playing() { return active; },
    get origin() { return origin; },
    set origin(o) { origin = o; persist(); },
    rhythms: RHYTHMS,
    settings: () => cfg,
    clip: clipById,
    onScreen: id => [...cells].some(c => c.clip?.source === id),
    presence: id => presence.get(id) || 0,
    snapshot, restore, load, playOnly, add, remove, update, setRange, toggleLock, setKnob,
    start, stop, reveal, unreveal,
    setPaused: p => { for (const c of cells) c.setPaused(p); },
    hover: on => stage.classList.toggle("drop-hover", on && (active || revealed)),
    evolve: () => { if (solo) solo.advance(); else if (active) tick(); },
  };
})();
