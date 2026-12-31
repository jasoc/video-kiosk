// =====================================================================
//  Regia — the layout planner. Pure arithmetic: no video, no DOM.
//
//  A layout is   { fixed: [{cell, r}], regions: [{box, tree}] }
//  with every rectangle in stage fractions (0..1, so a resize changes
//  nothing here):
//   - fixed: cells locked in place by the user, never moved;
//   - regions: the free space around them, cut along the edges of the
//     locked cells (frame()). With nothing locked there is one region,
//     the whole stage.
//  Each region holds a tree of splits, {cell} | {dir, ratio, a, b}
//  ("v" = side by side, "h" = stacked), or null while empty.
//
//  The director never places cells by a local rule: it builds candidate
//  layouts (split this leaf or that one, either way, in any region;
//  remove this cell or that one), lets optimize() tune every split's
//  direction and ratio, and keeps the candidate with the lowest cost().
//  cost() is where the taste lives, in plain numbers.
//
//  A leaf's cell is read for cell.rect (where it is now, in px),
//  cell.clip.aspect / cell.pending (the shape of what it plays) and
//  cell.full (a video watched in full wants to be big).
// =====================================================================

"use strict";

const Plan = (() => {
  const RATIOS = [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7];
  const HIGHLIGHT_SHARE = 0.4;   // a cell this much of the stage stands out...
  const HIGHLIGHT_REL = 1.5;     // ...and so does one 1.5× the average cell
  const MIN_CELL_PX = 140;
  const MIN_REGION_PX = 80;      // free space thinner than this stays black

  let stage = null;
  const stageSize = () => ({ W: stage?.clientWidth || innerWidth, H: stage?.clientHeight || innerHeight });

  const fitCost = (a, b) => Math.abs(Math.log(a / b));
  const orient = a => a > 1.15 ? "h" : a < 0.87 ? "v" : "s";
  // A vertical clip in a horizontal frame, or the other way round.
  const clash = (a, b) => {
    const x = orient(a), y = orient(b);
    return x !== "s" && y !== "s" && x !== y;
  };

  // `r` in px.
  function standsOut(r, n) {
    const { W, H } = stageSize(), share = (r.w * r.h) / (W * H);
    return share >= HIGHLIGHT_SHARE || share * n >= HIGHLIGHT_REL;
  }

  const leavesOf = (n, out = []) => {
    if (!n) return out;
    if (n.cell) out.push(n); else { leavesOf(n.a, out); leavesOf(n.b, out); }
    return out;
  };
  const treeSplits = (n, out = []) => {
    if (n && !n.cell) { out.push(n); treeSplits(n.a, out); treeSplits(n.b, out); }
    return out;
  };
  const cloneTree = n => !n ? null : n.cell ? { cell: n.cell }
    : { dir: n.dir, ratio: n.ratio, a: cloneTree(n.a), b: cloneTree(n.b) };

  const empty = () => ({ fixed: [], regions: [{ box: { x: 0, y: 0, w: 1, h: 1 }, tree: null }] });
  const clone = L => ({ fixed: L.fixed.map(f => ({ ...f })),
                        regions: L.regions.map(g => ({ box: g.box, tree: cloneTree(g.tree) })) });
  const splitsOf = L => L.regions.flatMap(g => treeSplits(g.tree));
  const leaves = L => L.regions.flatMap(g => leavesOf(g.tree));
  const cellsOf = L => [...L.fixed.map(f => f.cell),
                        ...L.regions.flatMap(g => leavesOf(g.tree).map(l => l.cell))];

  // Every cell with its rect on the stage, in px; `region` is the box (px)
  // of the free region a floating cell lives in.
  function rects(L) {
    const { W, H } = stageSize(), out = [];
    const px = b => ({ x: b.x * W, y: b.y * H, w: b.w * W, h: b.h * H });
    for (const f of L.fixed) out.push({ cell: f.cell, r: px(f.r), fixed: true });
    for (const g of L.regions) {
      const box = px(g.box);
      const go = (n, x, y, w, h) => {
        if (n.cell) return out.push({ cell: n.cell, r: { x, y, w, h }, region: box });
        if (n.dir === "v") {
          const wa = w * n.ratio;
          go(n.a, x, y, wa, h); go(n.b, x + wa, y, w - wa, h);
        } else {
          const ha = h * n.ratio;
          go(n.a, x, y, w, ha); go(n.b, x, y + ha, w, h - ha);
        }
      };
      if (g.tree) go(g.tree, box.x, box.y, box.w, box.h);
    }
    return out;
  }

  // How bad a layout is. Each term is one thing that looks wrong. Locked
  // cells can't change, so they only count towards the average size.
  // `loose`: leave continuity out (judging a new arrangement on its own).
  function cost(L, loose = false) {
    const { W, H } = stageSize(), leaves = rects(L), n = leaves.length;
    let c = 0;
    // Free space nobody plays in is a black hole: fill it first.
    for (const g of L.regions) if (!g.tree) c += 3 + 30 * g.box.w * g.box.h;
    for (const { cell, r, region } of leaves) {
      if (!region) continue;
      const a = r.w / r.h, share = (r.w * r.h) / (W * H), rel = share * n;
      // Long strips and thin columns. A cell may be as wide (or as thin)
      // as its region itself, not more.
      const ra = region.w / region.h;
      const maxA = Math.max(1.9, ra + 0.05), minA = Math.min(0.45, ra - 0.05);
      if (a > maxA) c += 1 + 4 * Math.log(a / maxA);
      if (a < minA) c += 1 + 4 * Math.log(minA / a);
      // Crumbs: a cell much smaller than the average, or too small to read.
      if (rel < 0.45) c += 0.5 + 4 * (0.45 - rel);
      const minSide = Math.min(Math.max(MIN_CELL_PX, H * 0.2), region.w, region.h);
      const side = Math.min(r.w, r.h);
      if (side < minSide) c += 2 + 6 * (1 - side / minSide);
      // The clip against its frame: matters more the bigger the frame,
      // and a crossed orientation in a cell that stands out is a no.
      const ca = cell.clip?.aspect ?? cell.pending ?? 16 / 9;
      c += fitCost(a, ca) * (0.3 + rel);
      if (clash(a, ca) && standsOut(r, n)) c += 6;
      // A video watched in full, with its controls, wants room.
      if (cell.full && rel < 1.6) c += 3 * (1.6 - rel);
      // Continuity: a cell on screen shouldn't jump for a small gain.
      const o = !loose && cell.rect;
      if (o) c += 0.8 * (Math.abs(r.x - o.x) + Math.abs(r.y - o.y) +
                         Math.abs(r.w - o.w) + Math.abs(r.h - o.h)) / (W + H);
    }
    return c;
  }

  // Local search: try every direction and ratio of every split, keep what
  // lowers the cost, until a pass changes nothing. Six cells at most make
  // this a few hundred evaluations of cost(): nothing.
  function optimize(L, loose = false) {
    let best = cost(L, loose);
    for (let pass = 0; pass < 4; pass++) {
      let better = false;
      for (const s of splitsOf(L)) {
        let keep = [s.dir, s.ratio];
        for (const dir of ["v", "h"]) {
          for (const ratio of RATIOS) {
            s.dir = dir;
            s.ratio = ratio;
            const c = cost(L, loose);
            if (c < best - 1e-6) { best = c; keep = [dir, ratio]; better = true; }
          }
        }
        [s.dir, s.ratio] = keep;
      }
      if (!better) break;
    }
    return best;
  }

  // Every layout with `cell` added: into an empty region, or splitting
  // any leaf of any region, either way, either side.
  function withCell(L, cell) {
    const out = [];
    L.regions.forEach((g, gi) => {
      if (!g.tree) {
        const t = clone(L);
        t.regions[gi].tree = { cell };
        out.push(t);
        return;
      }
      const count = leavesOf(g.tree).length;
      for (let k = 0; k < count; k++) {
        for (const dir of ["v", "h"]) {
          for (const first of [true, false]) {
            const t = clone(L), leaf = leavesOf(t.regions[gi].tree)[k];
            const old = { cell: leaf.cell }, fresh = { cell };
            delete leaf.cell;
            Object.assign(leaf, { dir, ratio: 0.5, a: first ? fresh : old, b: first ? old : fresh });
            out.push(t);
          }
        }
      }
    });
    return out;
  }

  // `L` without `cell` (a copy): its sibling takes the parent's space.
  function without(L, cell) {
    const drop = n => {
      if (!n) return null;
      if (n.cell) return n.cell === cell ? null : n;
      const a = drop(n.a), b = drop(n.b);
      if (!a) return b;
      if (!b) return a;
      n.a = a;
      n.b = b;
      return n;
    };
    const t = clone(L);
    t.fixed = t.fixed.filter(f => f.cell !== cell);
    for (const g of t.regions) g.tree = drop(g.tree);
    return t;
  }

  // Optimise every candidate, return the cheapest {tree, cost} (tree: the
  // layout), or null when there is none.
  function cheapest(layouts) {
    let best = null;
    for (const t of layouts) {
      const c = optimize(t);
      if (!best || c < best.cost) best = { tree: t, cost: c };
    }
    return best;
  }

  // The frame of a layout: the locked cells where they are, and the free
  // space around them cut into rectangles (guillotine cuts along their
  // edges, always the cut that leaves the biggest free piece). `locks`:
  // [{cell, r}] in fractions. Returns {fixed, boxes}, or null when the
  // locked cells sit in a pinwheel no straight cut can separate.
  function frame(locks) {
    const { W, H } = stageSize(), fixed = [], boxes = [], E = 0.004;
    const inside = (r, b) => {
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      return cx > b.x && cx < b.x + b.w && cy > b.y && cy < b.y + b.h;
    };
    const cut = (b, dir, at) => dir === "v"
      ? [{ x: b.x, y: b.y, w: at - b.x, h: b.h }, { x: at, y: b.y, w: b.x + b.w - at, h: b.h }]
      : [{ x: b.x, y: b.y, w: b.w, h: at - b.y }, { x: b.x, y: at, w: b.w, h: b.y + b.h - at }];
    const go = (box, ls) => {
      if (!ls.length) {
        if (Math.min(box.w * W, box.h * H) >= MIN_REGION_PX) boxes.push(box);
        return true;
      }
      let best = null;
      for (const { r } of ls) {
        for (const [dir, at] of [["v", r.x], ["v", r.x + r.w], ["h", r.y], ["h", r.y + r.h]]) {
          const lo = dir === "v" ? box.x : box.y, len = dir === "v" ? box.w : box.h;
          if (at <= lo + E || at >= lo + len - E) continue;
          const crosses = ls.some(({ r: q }) => dir === "v"
            ? q.x < at - E && q.x + q.w > at + E
            : q.y < at - E && q.y + q.h > at + E);
          if (crosses) continue;
          const score = Math.max(...cut(box, dir, at).map(p =>
            ls.some(l => inside(l.r, p)) ? 0 : p.w * p.h));
          if (!best || score > best.score) best = { dir, at, score };
        }
      }
      if (!best) {
        // No cut left: the box is the locked cell itself.
        if (ls.length !== 1) return false;
        fixed.push({ cell: ls[0].cell, r: box });
        return true;
      }
      return cut(box, best.dir, best.at).every(p => go(p, ls.filter(l => inside(l.r, p))));
    };
    return go({ x: 0, y: 0, w: 1, h: 1 }, locks) ? { fixed, boxes } : null;
  }

  return {
    attach(el) { stage = el; },
    stageSize, fitCost, clash, standsOut, splitsOf, leaves, cellsOf, empty, clone, rects, cost,
    optimize, withCell, without, cheapest, frame,
  };
})();
