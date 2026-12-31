# video-kiosk

A touch-friendly video wall for a physical space. Point it at a directory of videos,
drag the ones you want onto the stage, and a "regia" (a director) keeps composing them
into an ever-changing mosaic of up to six videos.

Built for a wall-mounted tablet in an atelier: no configuration screens, no accounts,
no build step. One Docker container, one folder of videos.

## Features

- **One mode: the regia** — drag videos or folders from the library onto the stage. The
  regia plays random clips of them, preloaded so every change is a crossfade, in a
  layout that breathes from one cell to many and gives vertical clips vertical cells.
- **Portions** — for each video in the composition, pick the part to use (a big preview
  with two handles): the regia draws its clips only from there.
- **Presence** — how often each clip shows up, from 10% of the time to **always**, which gives it
  a fixed place next to the others. A clip
  that is always on screen can be watched **in full**, with its own play/pause and
  timeline, and **locked** where it is: the regia stops moving it and composes the rest
  around it.
- **Compositions** — save what is playing under a name, open it again later, from any
  device (stored on the server). Mosaics and regie saved by older versions open as
  compositions: an old mosaic becomes its videos, always on screen, locked where its
  tiles were.
- **Smooth transitions** — every cell double-buffers two `<video>` elements and
  prefetches its next clip, so changes are instant crossfades with no loading flash.
- **Flat memory usage** — the server streams bytes with HTTP Range support and keeps no
  video cache in memory, so it stays lightweight no matter how long the kiosk runs.

## Requirements

- Docker
- A directory of videos (`.mp4`, `.mov`, `.webm`, `.avi`, `.mkv`), nested folders welcome

## Installation

Create a `.env` file next to your compose file (see `.env.example`):

```
VIDEO_DIR=/path/to/your/videos
PORT=8080
```

Then use the published image (`compose-ghcr.yaml`):

```bash
docker compose -f compose-ghcr.yaml up -d
```

It runs `ghcr.io/jasoc/video-kiosk:latest` (the last release) with three volumes: your
videos, `proxies` (low-res copies and thumbnails, safe to delete) and `data` (saved
compositions — keep it). Set `KIOSK_IMAGE` in `.env` to run another tag.

### Image tags

| Tag | What it is |
|---|---|
| `latest`, `X.Y.Z`, `X.Y`, `X` | a release, published when a `vX.Y.Z` git tag is pushed |
| `X.Y.Z-rc.N` | a pre-release (`latest` doesn't move) |
| `edge`, `sha-<short>` | every push to `main` that touches the image |
| `br-<branch>`, `sha-<short>` | a manual run of the workflow on a branch |

To release: `git tag v0.1.0 && git push origin v0.1.0`.

Open `http://<host>:${PORT}` on the kiosk device and put the browser in fullscreen.

To build from source instead, use `compose.yaml`, which builds the image locally and
bind-mounts the repository for live editing.

## Usage

| Gesture | Result |
|---|---|
| Tap a folder in the library | Opens it (the library is a grid of previews) |
| Tap a video, or `+` on a folder | Adds it to the regia |
| Long-press a video or folder and drag it onto the stage or the «Regia» tab | Adds it to the regia |
| ▶ on a video | Plays only that video, in full, with its controls |
| ▶ on a folder | Plays only that folder, as random clips |
| «Regia» tab | The clips with a preview, their presence and options, rhythm, density, volume |
| Thumbnail or scissors of a video in the «Regia» tab | Chooses the portion of the video to use |
| Tap a video on the stage | Shows its controls: a player (play/pause, sound, next clip; in full also the timeline and ±10 s), «In primo piano», and a menu: always on screen, in full, locked, portion, volume. Tap again to hide them |
| Double tap on the left or right side of a video in full | Jumps 10 seconds back or forward |
| Drag a video on the stage | Moves it; the others make room and keep playing. It stays there, locked |
| Drag a corner of a video (tap it first) | Resizes it; it stays there, locked, and the regia composes around it |
| «In primo piano» on a video | Only that video, full screen, in full and on a loop from where it is; tap again to bring the regia back |
| Bookmark button in the top bar | Saves the composition (same name: updates it) |
| Undo button in the top bar | Takes back the last change to the composition (up to 25) |

All videos play at the regia's volume.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `VIDEOS_DIR` | `/app/videos` | Where the container looks for videos |
| `DATA_DIR` | `/app/data` | Where saved compositions are written, one JSON file each |
| `PORT` | `8080` | Host port published by compose |

Saved compositions are shared by every device.

The app never modifies the video library: organise your files outside of it.

## Architecture

- **Backend** — Flask. Serves the folder tree, streams video files with Range support,
  returns random clip descriptors, stores saved compositions as JSON files, builds
  low-res proxies and thumbnails — all ffmpeg work runs in the background or is cached
  on disk. Caches only metadata in memory, never video
  bytes.
- **Frontend** — vanilla HTML/CSS/JS (`static/`), plus the
  headless player controls of [Video.js 10](https://videojs.org) (Apache-2.0), committed
  in `static/vendor/`. One file per concern under
  `static/js/` and `static/css/`, loaded in order by `index.html` (no bundler).
- **Image** — `python:3.12-alpine` plus `ffmpeg`.

Contributors and coding agents: see [CLAUDE.md](CLAUDE.md) for the detailed design
notes, playback internals, and the invariants that must not be broken.

## Contributing

Contributions are welcome! Please fork the repository and submit a pull request with
your changes. Keep in mind that this project deliberately stays small — simplifications
are more welcome than new features.

## License

This project is licensed under the [MIT License](LICENSE).
