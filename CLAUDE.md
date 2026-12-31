# CLAUDE.md

Guidance for Claude Code (and any other LLM/agent) working in this repository.

---

## 1. What this project is

`video-kiosk` is a **single-page video wall** that runs on a wall-mounted tablet in a
physical atelier. It has **one mode, the regia**: visitors drag videos and folders from
the library onto the stage, and a director composes them into an ever-changing mosaic
of random clips (4.1). Each clip of the composition can be cut to a portion, given a
presence (up to "always on screen"), watched in full with its controls and locked in
place.

It is a **toy for a physical space**, not a product. There is no auth, no database, no
build step, no test suite, and no telemetry. The only shared state is the saved compositions,
kept as plain JSON files on a volume. It is deployed as
a single Docker container with a host directory of videos bind-mounted into it.

### Design philosophy — read this before adding anything

- **Minimal by mandate.** The owner has explicitly stated this app will not gain more
  features and is not being sold. When in doubt, delete rather than add.
- **Performance over features.** The target hardware is a tablet, the library can hold
  many clips across deeply nested folders. Anything that costs memory or blocks the UI
  is a bug, not a tradeoff.
- **No build tooling.** Plain HTML/CSS/JS served statically, plain Flask. Do not
  introduce npm, bundlers, frameworks, or a Python dependency beyond Flask without an
  explicit request.
- **Vanilla first.** One third-party frontend library, asked for by the owner: the
  headless controls of **Video.js 10** for the cells' player, committed prebuilt in
  `static/vendor/` (4.3). No others. Google Fonts + Material Icons come from a CDN.

---

## 2. File map

| File | Role |
|---|---|
| `app.py` | Flask routes only: static files, tree, video bytes, thumbnails, random clip descriptors, saved compositions. |
| `library.py` | Library scan (`all_videos`, `build_tree`) and `ffprobe` metadata (`probe`: duration and displayed size, rotation included). Owns the two metadata caches. |
| `mosaics.py` | Saved compositions: one JSON file each under `DATA_DIR/mosaics` (historic name), atomic writes. |
| `proxy.py` | ffmpeg on the server: low-res proxies (one background worker thread) and thumbnails. All output on disk. |
| `static/index.html` | Full DOM skeleton. All UI elements exist up-front; JS fills the library, the clip list, the saved list and the stage. |
| `static/js/` | The client, one file per concern (below). |
| `static/vendor/` | `videojs.js`, the parts of Video.js 10 we use, minified (~35 KB gzipped, global `VJS`). Generated: never edit it. `videojs.entry.js` is its source, with the command to rebuild it outside the repo. |
| `static/logo.svg` | The logo (favicon). In the UI the same shape is an inline `<symbol id="logo">` in `index.html`, drawn in the theme's accent (`currentColor`). |
| `static/css/` | All styling, one file per area (below). Dark, hairline-bordered, "enterprise minimal". |
| `Dockerfile` | `python:3.12-alpine` + `ffmpeg` (needed for `ffprobe`). |
| `compose.yaml` | Local dev: builds the image, bind-mounts the repo for live editing. |
| `compose-ghcr.yaml` | Production: runs `${KIOSK_IMAGE:-ghcr.io/jasoc/video-kiosk:latest}`. |
| `.github/workflows/` | `ci.yml` (syntax checks) and `docker-publish.yml` (image channels on GHCR), see section 9. |

### The client files

No build step and no modules: the files in `static/js/` are **classic scripts sharing
one global scope**, listed in `index.html` in this order. A file only *declares* things
when it loads (constants, state, functions, classes); nothing runs until `main.js`'s
`load` handler, so a file may call functions from a file loaded after it. Two rules
follow: a top-level initialiser must not call into another file, and a top-level name
must be unique across all files (a duplicate `let`/`const` stops every script after it).
The regia keeps its state private in an IIFE (`Regia`, `Plan`).

| File | Holds |
|---|---|
| `core.js` | Constants (`MAX_CELLS`, `PRESS_MS`…), shared state (`paused`, `libFiles`) and small helpers (`$`, `api`, `noOverlays`, `paintRange`, `stopDrag`, `tileBtn`, `rowAction`…). |
| `crop.js` | Detection of black bars baked into the frame (4.4). |
| `track.js` | `Track`, the timeline of the portion editor (4.3). |
| `player.js` | `CellPlayer`, the player of a cell on top of Video.js (4.3). |
| `saved.js` | Saved compositions: list, save/update, rename, delete, conversion of old files (4.6). |
| `controls.js` | The text prompt, pause, fullscreen, toast, the top bar's auto-hide. |
| `editor.js` | The portion editor (4.3). |
| `home.js` | The home / start screen. |
| `themes.js` | `THEMES`, `applyTheme()`, adaptive glass (5), `showTab()`. |
| `drawer.js` | Drawer gestures, `isPhone()`, `closeSidebar()`. |
| `library.js` | The library grid. |
| `drag.js` | Long-press drag of library cards onto the stage or the «Regia» tab. |
| `undo.js` | The undo stack of compositions (4.7). |
| `regia-plan.js` | `Plan`: the layout planner, pure arithmetic (4.2). |
| `regia.js` | `Regia`: the composition, the cells, the director (4.1). |
| `panel.js` | The «Regia» tab: clip list with previews, knobs (4.5). |
| `main.js` | Wiring on `load`, `openDrawer()`. |

`static/css/` is one cascade cut in pieces, linked in this order: `themes.css` (the
tokens), `base.css` (page, home, top bar, popover, drawer), `tiles.css` (cell bands, buttons, moving and resizing), `player.css` (the cell's player), `regia.css` (stage and «Regia» tab),
`controls.css` (ghost, modals, portion editor, sliders, toast), `effects.css` (THEME
EFFECTS), `motion.css`, `phone.css`. Later files win ties, so keep new rules in the file
of their area and the order as it is.

The app does **not** organise the library: there is no file manager. Videos are moved,
renamed and deleted outside the app (an earlier in-app file manager was removed).

**UI copy is in Italian. Code, comments, and documentation are in English.** Keep this
split — user-visible strings in `index.html` and in `static/js/` (button titles, toasts,
toasts) must stay Italian.

---

## 3. Backend (`app.py` + `library.py` + `mosaics.py` + `proxy.py`)

### Endpoints

| Route | Returns |
|---|---|
| `GET /` | `static/index.html` |
| `GET /tree` | Nested JSON of the library: `{type: "dir"\|"file", name, path, children?}`. Empty directories are listed; dot-directories are skipped. Paths are relative to `ROOT_DIR` and always use `/` separators. |
| `GET /video/<path>[?q=low]` | The video file, **streamed with HTTP Range support** (`conditional=True` → `206 Partial Content`). With `q=low`, a ready proxy if one exists, otherwise the original (and a proxy is queued). |
| `GET /thumb/<path>[?t=<sec>]` | A small JPEG frame of a video (at `t`, default 10% in): library cards and clip previews. Built on first request, cached on disk, `404` if ffmpeg fails. |
| `GET /random?target=<path>[&target=…][&skip=<file>…][&from=<s>&to=<s>]&duration=<sec>` | `{file, start, length, dur, w, h}` — a random video of the targets plus a random in-point; `w`/`h` are the displayed size (rotation applied). `from`/`to` limit the clip to a portion of the file; `duration <= 0` returns the whole portion (a clip played in full). Each `target` may be `""` (whole library), a folder or a file; with several the server picks a target first. `skip` leaves files out. `404` if none matches or the pick vanished from disk, which makes the client refresh its tree. |
| `GET /mosaics` | All saved compositions, oldest first (including files of older versions, as they are). |
| `PUT /mosaics/<id>` | Creates or overwrites one composition `{name, created, regia}` (last write wins). |
| `DELETE /mosaics/<id>` | Deletes one saved composition (never anything in the library). |

The `/mosaics` routes answer `{error}` with `400`/`500` on failure; the error string is
user-visible, hence Italian. **No route writes to or deletes from the video library, and
none must** — the kiosk only reads it.

### Configuration

`VIDEOS_DIR` env var, default `/app/videos`. In Docker the host video directory is
bind-mounted there (read-only would be fine). `PROXY_DIR`, default `/app/proxies`, holds
the transcoded proxies and thumbnails and is a throwaway volume. `DATA_DIR`, default
`/app/data`, holds the saved compositions and is a volume worth keeping. (An
`analysis/` folder left there by older versions is no longer read.)

### Memory discipline — the most important rule in this repo

An earlier version of this app **read every video file fully into a Python dict** as a
"preload cache", keyed by relative path, freed only when a client called
`/session/end`. That endpoint relied on the browser's `onbeforeunload`, which on a
kiosk tablet essentially never fires. The result was unbounded server memory growth —
the bug that motivated the rewrite.

**Never reintroduce a server-side cache of video bytes.** The OS page cache already
caches hot files for free, and `send_from_directory(..., conditional=True)` lets the
browser fetch only the byte ranges it actually plays. Measured result: container RSS
stays flat (~22 MiB) across hundreds of requests.

Only **metadata** is cached in memory, and it is bounded by the size of the library,
not by video bytes:

- `_list_cache` — the flat list of relative video paths, refreshed at most every
  `LIST_TTL` (30 s), and invalidated immediately by `library.invalidate()` when a pick
  turns out to have vanished from disk. This exists so `/random` does not `os.walk` the
  tree on every call.
- `_meta_cache` — `{(abspath, mtime): {dur, width, height}}` populated by `ffprobe`.
  `ffprobe` is slow (subprocess spawn), so this must stay.

The same rule governs `proxy.py`: proxies are **files on disk**, produced by one
background worker thread and served with `send_from_directory(..., conditional=True)`.
Never buffer a transcode in memory, and never transcode inside a request. The one
deliberate exception is a **thumbnail**: a single-frame grab (a fraction of a second),
built inside the `/thumb` request, at most `THUMB_JOBS` at a time (semaphore), cached
under `PROXY_DIR/thumbs` keyed on size+mtime like proxies.

Both are guarded by `threading.Lock` because Flask runs with `threaded=True`.

### Path safety

`/random` resolves `target` **against the cached video list** (exact match or `path/`
prefix), never by joining user input onto the filesystem. `/video` relies on
`send_from_directory`, which rejects traversal outside the served root. Anything that
hands a client path to ffmpeg (`proxy.low_res()`, `proxy.thumb()`) first checks
`library.is_video()` (a set built with the cached list). Keep these properties if you
touch these routes.

`mosaics.py` is the only module that writes to disk (besides the proxy worker). Composition
ids become file names, so they are matched against `^[A-Za-z0-9_-]{1,40}$` before any
path is built. Writes go through a temp file + `os.replace()`, so a reader never sees a
half-written composition. Request bodies are capped by `MAX_CONTENT_LENGTH`.

---

## 4. Frontend architecture (`static/js/`)

### 4.1 The regia — `regia.js`

The whole app is one composition (`cfg`, kept in `localStorage["kiosk.regia"]` with
the saved composition it came from, `origin`):

```
{ clips: [{ id, scope, range, prominence, full, lock }], rhythm, density, volume }
```

- `scope`: `""` (the whole library), a folder or a file.
- `range`: `[from, to]` seconds, the **portion** of a file (files only; `null` = all).
- `prominence`: 0.1…1, how much of the time the clip should be on screen. **1 = always**:
  the clip gets a cell of its own (`cell.pinned`), which never leaves.
- `full` (always clips only): the cell plays the whole file (or its portion) on a loop,
  contained not cropped, with a timeline in its player. A folder in full plays whole files one after another.
- `lock` (always clips only): `{x, y, w, h}` in stage fractions. The director never
  moves the cell and lays everything else out around it (4.2).

`clean()` / `cleanClip()` sanitise anything that comes in (localStorage, saved files,
undo); `normalize()` drops `full`/`lock` when a clip stops being "always". At most
`MAX_CELLS` clips can be always on screen. **Every edit goes through `update()`,
`setRange()`, `remove()`, `add()`, `toggleLock()`, `load()`, `restore()`**, which call
`remember()` (undo) first and `changed()` after: persist, re-render the panel, and
the stage follows **at once** (`syncNow()`, synchronous: never queued behind a cell that
is loading). Cells of a removed clip leave immediately, prefetched clips that no longer
fit are dropped, and only what needs loading goes through `serial(syncCells)`. The knobs
are immediate too: the rhythm shortens clips on screen and prefetched ones
(`Cell.retime()`), the density adds or removes a cell now (`fitDensity()`), a lowered
presence moves one of that clip's cells on. In short, `syncNow()` makes the stage follow (drop cells of removed clips, pin/unpin, reload
cells whose clip no longer `fits()`, re-cut around changed locks, add missing pinned
cells).

**Choosing clips.** There is no analysis: clips are random. `presence` is an
exponential average (over `PRESENCE_WINDOW` seconds, sampled each second by
`sample()`) of whether each clip was on screen. A floating cell that needs a clip takes
the clip furthest below its prominence (`pickSource()`), avoiding clips already on
screen, with a little randomness. `fetchClip()` asks `/random` (length from the rhythm,
`from`/`to` from the portion, files on screen skipped); for a folder it draws up to
three and keeps the one whose shape fits the cell (`fitCost`), and in a cell that
**stands out** a clip of the crossed orientation only if nothing else came. Shapes come
from `/random`'s `w`/`h`, then the element's real size, minus baked-in black bars once
`crop.js` has seen the file.

**Cells.** Each `Cell` owns **two `<video>` elements, created once and reused**
(double buffer): `front` plays, the other preloads the next clip (`prefetch()` right
after `show()`), so a change is a crossfade. Every async path captures `this.gen` and
bails out after each `await` if it changed (`advance()` bumps it); `load()` settles a
previous load on the same element as stale (`el._done`) and has a 10 s watchdog.
Clips end on a timer (`arm()`); clips played in full end on `timeupdate`/`ended`
(they can be seeked), a whole file loops natively (`el.loop`, no timer, no prefetch).
Going from a random clip to "in full" or back never reloads: `adopt()` changes the rules
under what is playing, which goes on from where it is. A cell paused by hand (`held`) is
left alone by the director.
With more than one cell every cell plays proxies (`?q=low`, with audio). `destroy()`
empties both elements (`removeAttribute("src")` + `load()`). A tap shows or
hides the cell's controls (4.3); they stay up while it is paused. Plus a resize handle
in every corner (below).

**Moving by hand** (`Cell.movable()`): drag any cell by its picture, no long press (not
during a solo). It follows the finger; every 180 ms at most `arrange()` re-plans the
others around it and `#move-slot` shows where it would land. On release (`moveTo()`)
the clip becomes always on screen and locked there. `arrange()` never loses a cell: it
tries the asked place, against the walls and stretched to them, scoring holes, distance
and evicted locks, and shrinks the cell only if nothing else works. A locked cell it is
dropped on moves and is locked again where it lands; a slight overlap pushes the moved
cell off instead. `keepPlaying()` marks the clips on screen `keep`, so a new frame of
another shape doesn't cut them short. The director waits while a cell is `sizing`.

**Resizing by hand** (`Cell.resizable()`): any cell, from any corner, while its
controls show (not during a solo). The cell alone follows the finger (`.resizing`,
no transition), snapping within 24 px to the stage's edges and the locked cells and
never overlapping a locked cell; on release `settleEdges()` closes any gap under
`SNAP_GAP` to a wall, and `resizeTo()` makes its clip always on screen and locked at
that rect. Everything else is re-laid out around it (`relayoutLocks()`).

**Always, from a cell** (`claim()`): moving, resizing, «sempre» and «in primo piano» all
need a clip of the cell's own. If other cells live on the same clip (or it is the only
floating one) the cell gets a copy, otherwise pinning a folder would empty the stage;
`setAlways(cell, false)` merges the copy back.

**«In primo piano»** (`highlight()`): the file the cell is playing becomes a clip always
on screen and in full, from where it is (`sharpen()` swaps the proxy for the original),
and stays so afterwards; density to 1 and only that cell, over the whole
stage (locks wait; a cell that was loading is dropped by `grow()`; `step()` does nothing; a floating cell keeps drawing clips of its
own clip). The same button again restores the density it had; touching the density or
adding a clip also ends it. A solo is a moment, not a setting: `snapshot()` (saving,
undo) records the density from before.

**The director.** `tick()` every `RHYTHMS[rhythm].tick` seconds runs one `step()`
through `serial()` (structural changes never overlap): pinned cells first
(`ensurePinned()`), then the cell count **breathes** between the fewest that fill the
stage and the density (`targetCount()`), one change per move: `grow()`, `shrink()`
(floating cells only; a clip above its prominence goes first), `settle()` (re-plan),
`nudge()` a split, `swap()` two cells, `rearrange()` the unlocked cells into a
new good arrangement (judged with `cost(L, loose)`, without continuity, and only if they
really travel), or refresh one cell. With only "always" clips the count never changes,
so swaps and rearrangements are much more likely: unlocked cells keep moving, locked
ones never do. `add()` shows the new clip at once (new cell,
or `cell.prefer` on an existing one). `epoch` makes in-flight grows of a replaced
composition (`load()`, `playOnly()`) give up.

### 4.2 The layout planner — `regia-plan.js`

A layout is `{fixed: [{cell, r}], regions: [{box, tree}]}`, all in stage fractions.
`frame()` cuts the stage around the locked cells (guillotine cuts along their edges,
always the cut that leaves the biggest free piece; free space thinner than
`MIN_REGION_PX` stays black; a pinwheel of locks no straight cut separates returns
`null` and `relayoutLocks()` unlocks one). Each region holds a tree of splits
(`{cell}` / `{dir, ratio, a, b}`) or `null`. Cells are never placed by a local rule:
`withCell()` lists every insertion (into an empty region, or splitting any leaf either
way), `without()` removes one, `optimize()` tunes every split's direction and ratio by
local search, `cheapest()` keeps the best. All taste lives in `cost()`, one term per
thing that looks wrong: empty regions (black holes), cells wider/thinner than their
region allows, crumbs, clip/frame shape mismatch weighted by size, a crossed
orientation in a cell that stands out, a cell in full that is too small, movement of
cells on stage (continuity). Locked cells only count towards the average size. With ≤ 6
cells a decision is a few thousand `cost()` calls — milliseconds.

### 4.3 The player, portions and the portion editor

`CellPlayer` is the player of every cell, a `<video-player>` of Video.js 10 with its
headless `media-*` elements, in one floating bar: play, ±10 s (in full) or next (random
clips), sound, the timeline with its times (in full), «in primo piano» and «Altro». The
rest is in the menu behind «Altro» (`setMenu()`: rows with a label and a switch, a value
or a slider): always on screen, in full, locked, portion, volume. New actions go in the
menu, not in the bar. The menu lives in `#smart-stage`, so a tiny cell doesn't clip it.
A double tap on a side of a video in full jumps 10 s. They have no look of their own: state comes out as `data-*` attributes and
`--media-slider-*` properties, styled in `player.css`. The `<video>` elements are **not**
inside the player: `follow(video)` (called by `Cell.show()`) hands it the front one
through `VJS.attach()`. `attach()` uses the library's internal media context, so check
it when updating the version. Labels are Italian from `<html lang="it">`.

`Track` is the timeline of the portion editor: a playhead plus two
handles on raw Pointer Events with pointer capture. It owns no video: it reports `onPreview(t)` (previewed
with `fastSeek()`) / `onSeek(t)` / `onRange(range, which)`.

The portion editor (`openEditor(id)`, from a file clip's thumbnail or scissors in the
«Regia» tab, or the scissors of a cell in full) loops the portion in one big preview. Its single `<video>` lives in the
page and is emptied on close. A portion covering the whole file, or shorter than
`MIN_RANGE`, is stored as `null`. A cell in full re-cuts in place (`recut()`); other
cells playing that clip reload with the new portion.

### 4.4 Black bars baked into the frame

Plenty of "horizontal" files contain a vertical clip with black bars in the picture.
`detectCrop()` draws one frame into a 64 px canvas and takes the bounding box of what
is not black, cached per file in `cropCache`; `Cell.refreshCrop()` retries on a black
frame. `fit()` turns the box into `object-fit: contain` plus a `translate(...) scale(k)`
that covers the cell (or, in full, contains the content box). It depends on the cell's
pixel size, so it is redone after every layout.

### 4.5 Interaction model (the app's whole UX)

- **Home** (`#start-screen`, shown whenever nothing plays; its first tap also unlocks
  unmuted autoplay) → «Riprendi la regia» (when there is a composition), «Riproduci
  tutto», library, fullscreen; saved compositions and themes; library counts. Behind it
  a ghost mosaic re-splits every `HOME_BEAT`. The drawer lies under the home: opening
  it hides the home, closing it with nothing playing brings it back.
- **Drawer** → tabs **Libreria**, **Regia**, **Salvate**.
- **Library** → one folder at a time as a grid of cards with a preview frame. Tap a
  folder → open it; tap a video → add it to the regia; `+` on a folder → add it; ▶ →
  play only that (`playOnly()`: a video always on screen in full, or a folder as random
  clips). The bar does the same for the open folder.
- **Long-press (350 ms) + drag** a card onto the stage or the «Regia» tab → add it. With
  nothing playing the empty stage is revealed while dragging (`reveal()`). Raw Pointer
  Events, `touchmove` prevented only while dragging, `card._dragged` swallows the click
  that follows.
- **«Regia» tab** (`panel.js`) → each clip with a preview (`/thumb?t=` at the start of
  its portion), an «in onda» badge while on screen (`paintLive()`), the portion, the
  presence slider (1…10, 10 = «Sempre»; committed on `change`), and for always clips
  «Per intero» and «Blocca»; then rhythm, density, volume, start/stop, save. Never
  rebuilt while a finger is on one of its sliders (`panelHeld`).
- **Tap a cell** → its controls for a few seconds, and its four resize corners; again
  hides them. **Drag a cell** → moves it.
- **Topbar** → drawer, undo, save, pause, change now, fullscreen, home (stop). Auto-hides
  after 3.5 s of no pointer activity.

Any control inside a cell or a card calls `stopDrag()` (via `tileBtn()` / `rowAction()`),
so the press doesn't reach what is under it.

### 4.6 Saved compositions — `saved.js`

Stored on the server as `{id, name, kind: "regia", created, regia: cfg}`. Saving with
the name of the composition it was opened from updates it; another name makes a new
one. Deleting takes two taps (no undo). `compositionOf()` converts files of older
versions on load: a tile mosaic becomes its videos always on screen, locked where the
tiles were (single-scope tiles; their mode «full» kept, the cut of a single file
kept); a mixed tile becomes floating clips; the first regia (`kind: "smart"`) becomes
its folders. They are rewritten in the new format only when saved again.

### 4.7 Undo

`undoStack` holds up to `UNDO_MAX` compositions (`Regia.snapshot()`), each taken by
`remember(label)` just before a change; `undo()` gives it to `Regia.restore()`, and the
stage follows like after any edit. Pause, skip, the knobs and library navigation are not
undoable.

## 5. Styling conventions (`static/css/`)

Design language: **on pure black** (`--bg: #000` — the kiosk is an AMOLED tablet
in a dark photo room, and black pixels are off). Solid surfaces (`--panel`,
`--panel-2`, `--panel-3`), 1 px lines, one accent per theme, tabular numerals. The owner
explicitly asked to drop the "made by an LLM" look: **no box-shadows, no
`backdrop-filter` blur, no gradients, no glow, no uppercase letter-spaced
micro-labels** — except where a theme asks for an effect on purpose, and then only
through the effect tokens (below).

**Motion** (`motion.css`, all themes): short and
physical — controls scale down when pressed, tiles and cells grow in, tile controls
rise, popovers/dialogs/toasts settle with a slight spring, library cards cascade in
(`--i`, set by `renderLibrary()`), the drawer moves on the iOS sheet curve. Everything
is switched off under `prefers-reduced-motion`. Keep new motion that short and that
purposeful; no decorative loops (the themed start titles and the home's ghost mosaic
with its beating logo are the exceptions — they run only while the home shows).

**Nine themes**, one per kind of shoot the studio shows off (the kiosk is a showcase
of the studio's work before production), picked per device from the drawer header
(palette button → `#themeBar`, `applyTheme()`, `localStorage["kiosk.theme"]`, applied by
an inline script in `<head>` before the first paint). They all share the black:

| Theme | For | Look | Type | Corners |
|---|---|---|---|---|
| `camera` (default, `:root`) | the darkroom itself | safelight red, **text red too** | IBM Plex Mono | 2–4 px |
| `pellicola` | film, warm work | amber, paper text | Space Grotesk | 10–18 px |
| `ghiaccio` | anything, quietly | cyan | Inter | 6–10 px |
| `vetro` | professionals ("no theme") | Apple-style liquid glass: refraction (`#liquid` SVG displacement on small surfaces), gloss, specular gradient rim (`::before`), deep drop; floating drawer and tile-control islands; **adaptive**: each surface turns light/dark and takes the complementary accent of the footage under it | Geist, Geist Mono for figures and labels | 10–20 px |
| `luci` | nude / erotic, as a luxury lingerie house: restraint | almost all black, one solid bordeaux only on what is "on", hairlines, no glow or gradient; ivory italic title with a short red stroke | Jost (thin spaced caps for tabs/labels), Playfair Display italic | square |
| `lusso` | luxury: cigars, tailored suits, yachts | gold foil on tobacco/leather blacks, cognac glow, title as a cigar band (double rules, slow glint) | Cinzel (titles, tabs, labels), EB Garamond | near-square |
| `galleria` | products, still life | black and white only, no colour | Archivo | square |
| `retro` ("404") | the ignorant one | the 2004 desktop gone black and tacky: XP Royale Noir — glossy black title bars and taskbar, black candy buttons, Start-button-green selection, orange active-tab line, chrome WordArt title | Tahoma/Verdana (Noto Sans elsewhere), Libre Franklin italic | 3–6 px |
| `rave` | hard techno (Bolgia-style) | industrial black/white, laser red, chrome fills, a laser across the panels, blackletter title that glitches and strobes | Archivo Narrow, UnifrakturCook | square |

**The tokens.** Colours: `--panel*`, `--line*`, `--text*`, `--accent`, `--accent-2`,
`--accent-ink`, `--accent-dim`, `--accent-soft`, `--accent-fill` (solid accent
backgrounds — may be a gradient), `--surface` (floating surfaces — may be a gradient),
`--scrim`. Type: `--font`, `--font-size`, `--font-display`, `--font-label`, `--font-mono`, `--tab-size`, `--label-*`
(size, transform, spacing, style), `--font-title`, `--title-*` (size, weight, style,
spacing, transform, color, fill, fill-size, anim). Shape: `--r-sm/md/lg`, `--r-btn` (buttons, tabs,
chips — `999px` makes capsules). Effects: `--blur` (backdrop-filter of floating
surfaces), `--sheen` (their box-shadow), `--sheen-sm` (controls), `--neon` (accented,
active things), `--glow` (accented text). Every token has a neutral default in `:root`
(shadows default to `0 0 #0000`, a shadow that draws nothing, so they can be combined in
one `box-shadow` list); a theme sets only what it changes.

**Where they apply.** Rules in every stylesheet read the colour/type/shape tokens. The
effects, surfaces, capsules and title/label styles are applied in **one** file,
`effects.css` ("THEME EFFECTS"); never put a blur, a shadow, a glow or a theme
selector anywhere else (the only `:root[data-theme=…]` rules outside the token blocks
live there too). Blur is not applied to controls *inside* a blurred surface (nested
backdrop filters see nothing). `vetro` costs GPU time on a tablet that is also decoding
video — if the mosaic stutters with it, that's why.

**Vetro's refraction** is `backdrop-filter: url(#liquid) …`, declared after a plain
blur so browsers that can't render an SVG backdrop keep the blur. It is applied only to
small surfaces (topbar, tile controls, popovers, toasts, regia bar): over the drawer or
a dialog it would re-render a displacement over half a screen of playing video.

**Adaptive glass** (`syncGlass()` / `glassTick()` in `themes.js`, only while `vetro` is
active): every 500 ms each visible floating surface (`GLASS_SURFACES`) draws the
`video.front` elements under it into a 32×18 canvas (mapping object-fit, counting
uncovered area as black) and averages the colour. Over bright footage it switches to
the light appearance (`GLASS_LIGHT` tokens set inline on that element: dark text, milky
surface), over dark footage it removes them; the switch has hysteresis (0.45 / 0.58
luminance) so mid-grey footage doesn't flicker. `--accent` becomes the complement of
the colour behind (calm blue when it is neutral). `--text*` and `--accent` are
registered with `@property` so they fade. Leaving the theme removes every inline token.

Never hardcode a colour, a font, a radius or an effect at a call site; a new token
needs a neutral default in `:root`. Only theme-neutral black veils (`rgba(0,0,0,…)`)
are written inline. `THEMES` in `themes.js` repeats three colours per theme for the
picker's swatches only (keep it in sync when adding a theme).

**Text colour on surfaces.** Children inherit the *computed* `color`, so every floating
surface states `color: var(--text)` itself (THEME EFFECTS block); otherwise a `--text`
adapted on the surface (vetro) never reaches text without a colour rule of its own.

**Sliders** have one style for every theme: thin track filled with the accent up to the
value (`--fill`, kept by `paintRange()` — a document-level `input` listener, plus a call
wherever a slider's value is set from code), round thumb (`--thumb`, `--thumb-shadow`;
vetro makes it a white glossy knob).

**Videos never show browser overlays**: `noOverlays()` disables picture-in-picture and
remote playback (cast) on every `<video>` we create, because the tablet's browser draws
those buttons on top of the cells and they stole taps from our controls.

**Phones** (`phone.css`, `max-width: 700px`, mirrored
by `PHONE` / `isPhone()` in `drawer.js`): the top bar becomes a fixed, always-visible
bar at the bottom (`--bar-h`, clear of the home indicator via `safe-area-inset-bottom`,
`viewport-fit=cover`); `#smart-stage` stops above it; popovers and toasts rise above it; the drawer and the portion editor
are full screen; starting a drag from the drawer closes it so there is a mosaic to drop
on; tile controls shrink to 48 px. Tablet and desktop are untouched.

Conventions to preserve:

- Touch targets are `--hit` (44 px), icons in them 21–32 px: comfortable for a finger,
  never oversized (the owner rejected big buttons and big circles over the video). The
  cell controls stay up 4.5 s, longer while the menu is open.
- Cell controls sit on floating plates (`.tile-overlay`, `--scrim`); the bar puts the
  timeline on a row of its own unless the cell is `.wide`.
- Dark only. There is no light theme and none is wanted.

---

## 6. Local development & debugging

The container bind-mounts the repository, so **frontend edits need only a browser
refresh** — no rebuild, no restart. Only Python changes (`app.py`, `library.py`,
`mosaics.py`, `proxy.py`) require a container restart (the reloader is off by design).

Build and run with a video directory of your choice:

```bash
docker build -t video-kiosk:dev . && docker run -d --name vk-dev -p 8080:8080 -v "$PWD:/app" -v "/path/to/videos:/app/videos" video-kiosk:dev
```

Generate throwaway test clips using the ffmpeg already inside the image (writes six
files into nested folders under `./testvideos`):

```bash
docker run --rm -v "$PWD/testvideos:/out" --entrypoint sh video-kiosk:dev -c 'mkdir -p /out/nature /out/city/day /out/city/night; for f in nature/forest nature/ocean city/day/street city/day/market city/night/neon city/night/skyline; do ffmpeg -v error -f lavfi -i "testsrc2=size=640x360:rate=24:duration=40" -f lavfi -i "sine=frequency=440:duration=40" -pix_fmt yuv420p -c:v libx264 -preset ultrafast -c:a aac -shortest -movflags +faststart "/out/$f.mp4" -y; done'
```

Useful checks:

```bash
curl -s -o /dev/null -D - -H "Range: bytes=0-1023" http://localhost:8080/video/nature/forest.mp4
```

Expect `206 PARTIAL CONTENT` with a `Content-Range` header. A `200` means Range support
regressed and every seek will download whole files.

```bash
docker stats vk-dev --no-stream --format "{{.MemUsage}}"
```

Run it before and after hammering `/random` and `/video`. The number must not grow.

In the browser, the invariant to verify after any playback change is the live element
count — it must equal twice the cell count plus one (the editor preview) and never drift
upward:

```js
document.querySelectorAll('video').length
```

---

## 7. Invariants checklist

Before considering a change to this repo done, confirm all of these still hold:

1. The server never holds video **bytes** in memory; `/video` still answers `206` to
   Range requests. Proxies are files on disk, transcoded outside the request.
2. `<video>` element count stays at `2 × cells + 1` (editor preview); `Cell.destroy()`
   still does `removeAttribute("src")` + `load()` to release the decoder.
3. Every `await` inside `Cell` is followed by a generation check; structural changes of
   the stage go through `serial()`.
4. Every change of the composition goes through `remember()` first and `changed()` after.
5. Controls inside cells and cards still call `stopDrag()` (or a tap would move the cell).
6. A locked cell is never moved by the director; only `relayoutLocks()` re-cuts the
   stage, when the set of locks changes, or the user dropping another cell on it. A move
   or a resize by hand ends as a lock and never takes another cell off the stage while
   there is room.
7. The app never writes to or deletes from the video library; the only things it writes
   are proxies, thumbnails and composition JSON files, and ids are validated before
   becoming file names.
8. UI strings are Italian; code and comments are English.
9. No new runtime dependencies, no build step.

## 8. Working agreements

- The owner verifies changes personally on the real kiosk. When asked to only write
  code, do not run builds, tests, or containers.
- Do not commit or push unless explicitly asked.
- Prefer deleting code over adding options. This app's value is that it is small.

## 9. Publishing (GHCR)

Same mechanism as the owner's `lodge` repo. One image, `ghcr.io/jasoc/video-kiosk`, in
channels — iterating never needs a version:

| Trigger | Tags | Meaning |
|---|---|---|
| push to `main` touching the image (`*.py`, `requirements.txt`, `static/**`, `Dockerfile`, `.dockerignore`) | `sha-<short>`, `edge` | automatic, what a test kiosk follows |
| manual run on a branch (`gh workflow run docker-publish.yml --ref <branch>`) | `sha-<short>`, `br-<branch>` | try a branch |
| tag `vX.Y.Z` | `X.Y.Z`, `X.Y`, `X` (not for `v0.*`), `latest` | **a release — only this moves `latest`**, and only when the owner says so |
| tag `vX.Y.Z-rc.N` | `X.Y.Z-rc.N` | pre-release, `latest` stays |

Nothing is pushed unless `ci.yml` passes on the same commit: Python compiles, JS parses.
(Unlike `lodge`, no Trivy scan — dropped on purpose by the owner.) Consecutive pushes cancel each other
(`concurrency`). The image carries `org.opencontainers.image.version` from
`git describe` (`1.3.0`, `1.2.0-5-gabc1234`, or a bare sha before the first tag).

Never create or push a release tag unless the owner asks for that release.
