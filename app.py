"""Video Kiosk backend — routes only.

The library scan lives in library.py, saved compositions in mosaics.py and
the low-res transcoder in proxy.py. The server never holds video bytes in
memory: /video streams straight from disk with Range support.
"""

import logging
import os
import random

from flask import Flask, jsonify, request, send_from_directory

import library
import mosaics
import proxy

app = Flask(__name__, static_folder="static", static_url_path="")
app.config["MAX_CONTENT_LENGTH"] = 256 * 1024   # a composition is a few hundred bytes
app.logger.setLevel(logging.INFO)


@app.route("/")
def root():
    return send_from_directory("static", "index.html")


@app.route("/tree")
def tree():
    return jsonify(library.build_tree(library.ROOT_DIR))


@app.route("/video/<path:p>")
def video(p):
    # conditional=True enables HTTP Range responses: the client only pulls
    # the byte ranges it actually plays, and seeking is cheap.
    if request.args.get("q") == "low":
        name = proxy.low_res(p)
        if name:
            return send_from_directory(proxy.PROXY_DIR, name, conditional=True)
    return send_from_directory(library.ROOT_DIR, p, conditional=True)


@app.route("/thumb/<path:p>")
def thumb(p):
    t = request.args.get("t", type=float)
    name = proxy.thumb(p, None if t is None or t < 0 else t)
    if not name:
        return jsonify({"error": "no thumbnail"}), 404
    return send_from_directory(proxy.THUMB_DIR, name, max_age=7 * 86400)


@app.route("/random")
def random_clip():
    # The regia asks for one clip of a source: `target` is "" (the whole
    # library), a folder or a file; `skip` leaves out files already on
    # screen. Several targets: pick a target first, then a file in it, so
    # a small folder isn't drowned by a big one. `from`/`to` limit the
    # clip to a portion of the file; `duration` <= 0 means the whole
    # portion (a clip played in full).
    targets = [t.strip("/") for t in request.args.getlist("target")] or [""]
    skip = set(request.args.getlist("skip"))
    clip_len = request.args.get("duration", 20, type=float)

    videos = library.all_videos()
    if skip:
        videos = [v for v in videos if v not in skip]
    pools = [p for p in (library.in_scope(videos, t) for t in targets) if p]
    if not pools:
        return jsonify({"error": "no videos"}), 404

    rel = random.choice(random.choice(pools))
    abs_path = library.abspath(rel)
    if not os.path.isfile(abs_path):
        # The library changed under our feet (files moved outside the app).
        library.invalidate()
        return jsonify({"error": "stale"}), 404
    meta = library.probe(abs_path)
    dur = meta["dur"]
    lo = min(max(0.0, request.args.get("from", 0.0, type=float)), dur)
    hi = min(max(lo, request.args.get("to", dur, type=float)), dur)
    if hi - lo < 1:
        lo, hi = 0.0, dur
    if clip_len <= 0 or hi - lo <= clip_len:
        start, length = lo, hi - lo
    else:
        start = random.uniform(lo, hi - clip_len)
        length = clip_len

    return jsonify({"file": rel, "start": round(start, 2),
                    "length": round(length, 2), "dur": round(dur, 2),
                    "w": meta["width"], "h": meta["height"]})


# --- saved compositions ----------------------------------------------
@app.get("/mosaics")
def mosaic_list():
    return jsonify(mosaics.list_all())


@app.put("/mosaics/<mid>")
def mosaic_put(mid):
    try:
        return jsonify(mosaics.save(mid, request.get_json(silent=True)))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except OSError as e:
        app.logger.error("mosaic save failed: %s", e)
        return jsonify({"error": "Salvataggio non riuscito"}), 500


@app.delete("/mosaics/<mid>")
def mosaic_delete(mid):
    try:
        mosaics.delete(mid)
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except OSError as e:
        app.logger.error("mosaic delete failed: %s", e)
        return jsonify({"error": "Eliminazione non riuscita"}), 500
    return jsonify({"ok": True})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=8080, threaded=True)
