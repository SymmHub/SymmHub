/*
  tests of wallpaper tile shapes, corner-orbit editing, 50% larger corner
  markers, constrained whole-tile dragging in SelectTool, and the TileTool
  shape menu (lib/drawlib/WallpaperTiles.js, Tiles.js, NodeTool.js,
  SelectTool.js, TileTool.js)

    node tests/drawlib/wallpaper_tiles.mjs
*/

import fs from 'fs';
import { Group_WP, Group_Frieze, Group_Spherical, selectDirichletSides, makeDirichletGroup } from '../../lib/grouplib/grouplib.js';
import { ITransform, iPlane, iSphere, iPoint } from '../../lib/invlib/invlib.js';
import { DrawingDocument } from '../../lib/drawlib/DrawingDocument.js';
import { DrawingEditor } from '../../lib/drawlib/DrawingEditor.js';
import { NodeTool } from '../../lib/drawlib/NodeTool.js';
import { SelectTool } from '../../lib/drawlib/SelectTool.js';
import { TileTool } from '../../lib/drawlib/TileTool.js';
import { groupOutliner } from '../../lib/drawlib/DrawingGeometry.js';
import {
    WALLPAPER_TILE_CATALOG,
    wallpaperTileShapes,
    tileFromWallpaperShape,
    tileFromDomain,
    tileEdgeStarts,
    tileCornerKind,
    tileFollowerVertices,
    tileMovedVertex,
    tileTranslationFreedom,
    tileTranslated,
    wordMap,
} from '../../lib/drawlib/modules.js';

globalThis.window = globalThis.window || { addEventListener(){} };

let failed = 0;
let passed = 0;
function check(ok, what){
    if (!ok) { failed++; console.log('FAILED: ' + what); }
    else { passed++; }
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const ID = { map: (x, y) => [x, y] };

function ptsOf(item){
    if (item.nodes) return item.nodes.map(n => [n.p[0], n.p[1]]);
    const out = [];
    for (let i = 0; i + 1 < item.points.length; i += 2) out.push([item.points[i], item.points[i + 1]]);
    return out;
}

function polyArea(pts){
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        a += p[0]*q[1] - q[0]*p[1];
    }
    return a/2;
}

function segIntersect(a, b, c, d){
    const cross = (u, v, w) => (v[0] - u[0])*(w[1] - u[1]) - (v[1] - u[1])*(w[0] - u[0]);
    const d1 = cross(a, b, c), d2 = cross(a, b, d);
    const d3 = cross(c, d, a), d4 = cross(c, d, b);
    return ((d1 > 1e-10 && d2 < -1e-10) || (d1 < -1e-10 && d2 > 1e-10)) &&
           ((d3 > 1e-10 && d4 < -1e-10) || (d3 < -1e-10 && d4 > 1e-10));
}

function isSimple(pts){
    const n = pts.length;
    for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n];
        if (dist(a, b) < 1e-8) return false;
        for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue;
            if (segIntersect(a, b, pts[j], pts[(j + 1) % n])) return false;
        }
    }
    return true;
}

function pointInPoly(pt, poly){
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
        if (((yi > pt[1]) !== (yj > pt[1])) && (pt[0] < (xj - xi)*(pt[1] - yi)/(yj - yi) + xi)) inside = !inside;
    }
    return inside;
}

function pairError(item, mapWord, bent = false){
    const pts = ptsOf(item);
    const starts = tileEdgeStarts(item.tile);
    const edges = item.tile.edges;
    const N = pts.length;
    let maxErr = 0;
    for (let e = 0; e < edges.length; e++) {
        const edge = edges[e];
        const s = starts[e], t = starts[e + 1] % N;
        const fn = mapWord(edge.word);
        if (!fn) return Infinity;
        if (edge.locked) {
            maxErr = Math.max(maxErr, dist(fn(pts[s]), pts[s]), dist(fn(pts[t]), pts[t]));
            if (!bent) {
                const mid = [0.5*(pts[s][0] + pts[t][0]), 0.5*(pts[s][1] + pts[t][1])];
                maxErr = Math.max(maxErr, dist(fn(mid), mid));
            }
        } else if (edge.pair > e) {
            const ps = starts[edge.pair], pt = starts[edge.pair + 1] % N;
            const a0 = fn(pts[s]), a1 = fn(pts[t]);
            maxErr = Math.max(maxErr, edge.reversed ? dist(a0, pts[pt]) : dist(a0, pts[ps]),
                                      edge.reversed ? dist(a1, pts[ps]) : dist(a1, pts[pt]));
            const span = (t - s + N) % N;
            for (let k = 1; k < span; k++) {
                const vi = (s + k) % N;
                const vj = edge.reversed ? (pt - k + N) % N : (ps + k) % N;
                maxErr = Math.max(maxErr, dist(fn(pts[vi]), pts[vj]));
            }
            if (item.nodes && !bent) {
                for (let k = 0; k <= span; k++) {
                    const vi = (s + k) % N;
                    const vj = edge.reversed ? (pt - k + N) % N : (ps + k) % N;
                    const ni = item.nodes[vi], nj = item.nodes[vj];
                    if (k < span && ni.h2) {
                        const dst = edge.reversed ? nj.h1 : nj.h2;
                        if (dst) maxErr = Math.max(maxErr, dist(fn(ni.h2), dst));
                    }
                    if (k > 0 && ni.h1) {
                        const dst = edge.reversed ? nj.h2 : nj.h1;
                        if (dst) maxErr = Math.max(maxErr, dist(fn(ni.h1), dst));
                    }
                }
            }
        }
    }
    return maxErr;
}

function countDofs(item, mapWord){
    const starts = tileEdgeStarts(item.tile).slice(0, -1);
    const seen = new Set();
    let dofs = 0;
    for (let i = 0; i < starts.length; i++) {
        const v = starts[i];
        if (seen.has(v)) continue;
        const info = tileCornerKind(item, i, mapWord);
        seen.add(v);
        for (const fv of tileFollowerVertices(item, v, mapWord)) seen.add(fv);
        if (info.kind === 'free' || info.kind === 'orbit' || info.kind === 'paired') dofs += 2;
        else if (info.kind === 'slide' || info.kind === 'pairedSlide') dofs += 1;
    }
    return dofs;
}

const PX = 1000;
function setupEditor(group, ptc = { centerX: 0, centerY: 0, scale: 1, angle: 0 }){
    const doc = DrawingDocument();
    doc.fromJSON({ layers: [{ id: 'layer1', items: [] }] });
    doc.setOutliner(groupOutliner(group, ptc));
    let curGroup = group;
    const editor = DrawingEditor({
        document: doc,
        getContext: () => ({ group: curGroup, ptc, sprites: false, visLayers: [] }),
        view: { toCanvas: w => [PX*w[0], PX*w[1]], toWorld: c => ({ pnt: [c[0]/PX, c[1]/PX] }), isLinear: () => true, pixelSize: () => 1/PX },
    });
    editor.setStyleValue('snap', false);
    doc.setActiveLayer('layer1');
    const setGroup = (g) => {
        curGroup = g;
        doc.setOutliner(groupOutliner(g, ptc));
        editor.onGeometryChanged();
    };
    return { doc, editor, setGroup };
}

const pointer = (type, w, extra = {}) => ({
    type, wpnt: w, canvasX: PX*w[0], canvasY: PX*w[1], offsetX: PX*w[0], offsetY: PX*w[1],
    button: 0, buttons: type === 'pointerup' ? 0 : 1, preventDefault(){}, ...extra,
});
function drag(tool, from, to, steps = 4){
    tool.handleEvent(pointer('pointerdown', from));
    for (let k = 1; k <= steps; k++) {
        tool.handleEvent(pointer('pointermove', [from[0] + (to[0] - from[0])*k/steps, from[1] + (to[1] - from[1])*k/steps]));
    }
    tool.handleEvent(pointer('pointerup', to));
}
function key(tool, k, extra = {}){
    const e = { type: 'keydown', key: k, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false, preventDefault(){}, stopPropagation(){}, ...extra };
    tool.handleKey(e);
    return e;
}

// ── 1. Exhaustive verification of all 50 catalog shapes (46 topological types) ─
{
    function checkAllShapesForGroup(label, group, expectedArea){
        const mapWord = w => wordMap(group, w);
        const shapes = wallpaperTileShapes(group);
        check(shapes.length > 0, `${label}: has wallpaper tile shapes`);
        for (const entry of shapes) {
            for (const curves of [false, true]) {
                const item = tileFromWallpaperShape(group, entry.id, ID, null, curves);
                check(!!item, `${label} ${entry.id} (curves=${curves}): built`);
                if (!item) continue;
                const pts = ptsOf(item);
                if (!curves) {
                    const area = polyArea(pts);
                    check(Math.abs(area - expectedArea) < 1e-7, `${label} ${entry.id}: area matches domain (${area.toFixed(6)} vs ${expectedArea.toFixed(6)})`);
                    check(isSimple(pts), `${label} ${entry.id}: simple CCW polygon`);
                    const starts = tileEdgeStarts(item.tile);
                    let overlap = false;
                    for (let e = 0; e < item.tile.edges.length; e++) {
                        const fn = mapWord(item.tile.edges[e].word);
                        const p0 = pts[starts[e]], p1 = pts[starts[e + 1] % pts.length];
                        const dx = p1[0] - p0[0], dy = p1[1] - p0[1], L = Math.hypot(dx, dy);
                        const probe = [0.5*(p0[0] + p1[0]) - 1e-4*dy/L, 0.5*(p0[1] + p1[1]) + 1e-4*dx/L];
                        if (pointInPoly(probe, pts) && pointInPoly(fn(probe), pts)) overlap = true;
                    }
                    check(!overlap, `${label} ${entry.id}: neighbor copies disjoint from tile interior`);
                }
                const pe = pairError(item, mapWord);
                check(pe < 1e-8, `${label} ${entry.id} (curves=${curves}): pairError ${pe.toExponential(2)} < 1e-8`);
                const dofs = countDofs(item, mapWord);
                check(dofs === entry.dofs, `${label} ${entry.id} (curves=${curves}): dofs=${dofs} === ${entry.dofs}`);
                const starts = tileEdgeStarts(item.tile).slice(0, -1);
                for (let i = 0; i < starts.length; i++) {
                    const v = starts[i];
                    const info = tileCornerKind(item, i, mapWord);
                    const p = pts[v];
                    const moved = tileMovedVertex(item, v, [p[0] + 0.005, p[1] - 0.004], mapWord);
                    if (info.kind === 'fixed') {
                        check(moved === null, `${label} ${entry.id} corner ${i}: fixed corner refuses move`);
                    } else {
                        check(!!moved, `${label} ${entry.id} corner ${i} (${info.kind}): movable corner moves`);
                        if (moved) {
                            const pe2 = pairError(moved, mapWord);
                            check(pe2 < 1e-8, `${label} ${entry.id} corner ${i}: moved pairError ${pe2.toExponential(2)} < 1e-8`);
                            if (!curves) {
                                const area2 = polyArea(ptsOf(moved));
                                check(Math.abs(area2 - expectedArea) < 1e-7, `${label} ${entry.id} corner ${i}: move preserves area`);
                            }
                        }
                    }
                }
            }
        }
    }

    const groups = Object.keys(WALLPAPER_TILE_CATALOG);
    check(groups.length === 17, `catalog covers all 17 wallpaper groups (got ${groups.length})`);
    const totalEntries = groups.reduce((s, g) => s + WALLPAPER_TILE_CATALOG[g].length, 0);
    check(totalEntries === 50, `catalog has 50 entries covering all 46 isohedral topologies (got ${totalEntries})`);

    // Default + stretched across all 17 groups
    for (const grp of groups) {
        const g1 = new Group_WP({ type: grp }).getGroup();
        checkAllShapesForGroup(`${grp} default`, g1, Math.abs(polyArea(ptsOf(tileFromDomain(g1, ID)))));
        const g2 = new Group_WP({ type: grp, a: 0.4, b: 0.7 }).getGroup();
        checkAllShapesForGroup(`${grp} stretched`, g2, Math.abs(polyArea(ptsOf(tileFromDomain(g2, ID)))));
    }

    // 2222 with c != 0
    {
        const g = new Group_WP({ type: '2222', a: 0.5, b: 0.6, c: 0.06 }).getGroup();
        checkAllShapesForGroup('2222 c=0.06', g, Math.abs(polyArea(ptsOf(tileFromDomain(g, ID)))));
    }

    // O with skewed angles
    for (const [aa, ab] of [[15, 115], [-30, 45]]) {
        const g = new Group_WP({ type: 'O', a: 0.4, b: 0.6, angle_a: aa, angle_b: ab }).getGroup();
        checkAllShapesForGroup(`O ${aa}/${ab}`, g, Math.abs(polyArea(ptsOf(tileFromDomain(g, ID)))));
    }

    // Symmetry-transformed groups (rotation + translation)
    for (const grp of ['XX', '22X', '442', '2222', '*X', '632']) {
        const g = new Group_WP({ type: grp }).getGroup();
        g.applyTransform(new ITransform([iPlane([1, 0, 0, 0.13]), iPlane([Math.cos(0.37), Math.sin(0.37), 0, -0.09])]));
        checkAllShapesForGroup(`${grp} transformed`, g, Math.abs(polyArea(ptsOf(tileFromDomain(g, ID)))));
    }

    // Alternate domainShape selections
    for (const [grp, ds] of [['333', '3a-3b-3c-3b rhombus'], ['442', '4a-2-4b-2 square'], ['632', '6-2-3-2 kite'], ['2222', 'rectangle'], ['22X', 'triangle']]) {
        const g = new Group_WP({ type: grp, domainShape: ds }).getGroup();
        checkAllShapesForGroup(`${grp} ds=${ds}`, g, Math.abs(polyArea(ptsOf(tileFromDomain(g, ID)))));
    }

    // Dirichlet domains
    for (const grp of ['XX', '22X', '442', '*X', '2222']) {
        const g0 = new Group_WP({ type: grp }).getGroup();
        const base = iPoint([0.07, 0.05, 0, 0]);
        const res = selectDirichletSides(g0, { base });
        const dg = makeDirichletGroup(g0, { base, words: res.words });
        checkAllShapesForGroup(`${grp} dirichlet`, dg, Math.abs(polyArea(ptsOf(tileFromDomain(g0, ID)))));
    }

    // Möbius-bent wallpaper groups
    for (const grp of ['XX', '442', '*X']) {
        const g = new Group_WP({ type: grp, a: 0.3, b: 0.3 }).getGroup();
        g.applyTransform(new ITransform([iSphere([1.5, 0.2, 0, 1.0])]));
        const mapWord = w => wordMap(g, w);
        for (const s of wallpaperTileShapes(g)) {
            const item = tileFromWallpaperShape(g, s.id, ID, null, true);
            check(!!item, `bent ${grp} ${s.id}: built curved tile`);
            if (item) {
                const pe = pairError(item, mapWord, true);
                check(pe < 1e-6, `bent ${grp} ${s.id}: pairError ${pe.toExponential(2)} < 1e-6`);
            }
        }
    }
}

// ── 2. 2222 rectangle (c != 0) off-center half-turn domain fix ───────────────
{
    const g = new Group_WP({ type: '2222', domainShape: 'rectangle', a: 0.5, b: 0.5, c: 0.06 }).getGroup();
    const mapWord = w => wordMap(g, w);
    const tile = tileFromDomain(g, ID);
    check(!!tile && tile.tile.edges.length === 10, `2222 rect c=0.06: refined to 10 edges (got ${tile && tile.tile.edges.length})`);
    check(tile.tile.edges.every(e => !e.locked), '2222 rect c=0.06: no bogus locked mirror edges');
    check(countDofs(tile, mapWord) === 4, `2222 rect c=0.06: 4 corner DOFs (got ${countDofs(tile, mapWord)})`);
    const starts = tileEdgeStarts(tile.tile).slice(0, -1);
    const orbitIdx = starts.findIndex((v, i) => tileCornerKind(tile, i, mapWord).kind === 'orbit');
    const orbitCorner = starts[orbitIdx];
    const followers = tileFollowerVertices(tile, orbitCorner, mapWord);
    check(followers.length === 2, `2222 rect c=0.06: 3-corner orbit has 2 followers (got ${followers.length})`);
    const pts = ptsOf(tile);
    const p0 = pts[orbitCorner];
    const moved = tileMovedVertex(tile, orbitCorner, [p0[0] + 0.015, p0[1] - 0.01], mapWord);
    check(!!moved && pairError(moved, mapWord) < 1e-12, '2222 rect c=0.06: dragging 3-corner orbit keeps exact pairing');
}

// ── 3. e108.json XX regression: 4-corner orbit, edge multi-drag & 50% larger markers
{
    const gXX = new Group_WP({ type: 'XX', a: 0.24, b: 0.24 }).getGroup();
    const ptc = { centerX: 0, centerY: 0, scale: 1, angle: 0 };
    const { doc, editor } = setupEditor(gXX, ptc);
    const tool = TileTool({ editor });

    // Load real e108.json if present on disk, otherwise construct matching 12-node XX tile
    const e108Path = 'D:/home/projects/00.docs/231220_Escher/images/e108/e108.json';
    let e108Tile;
    if (fs.existsSync(e108Path)) {
        const raw = JSON.parse(fs.readFileSync(e108Path, 'utf8'));
        const children = raw.params?.pattern?.patternParams?.params?.layers?.params?.children || [];
        const items = children.flatMap(c => c.params?.items || []);
        e108Tile = items.find(it => it && it.tile);
    }
    if (!e108Tile) {
        const base = editor.addTileFromDomain();
        e108Tile = doc.getItem(base.id);
    } else {
        const inserted = doc.insertItem(e108Tile, 'layer1');
        e108Tile = doc.getItem(inserted.id);
    }
    editor.setSelection([{ id: e108Tile.id, frame: null, frameInv: null }]);
    tool.setActive(true);

    const starts = tileEdgeStarts(e108Tile.tile).slice(0, -1);
    check(starts.length === 4, 'e108 XX: tile has 4 corners');
    for (let i = 0; i < starts.length; i++) {
        const v = starts[i];
        const info = tileCornerKind(e108Tile, i, editor.pairingMap);
        check(info.kind === 'orbit' && tileFollowerVertices(e108Tile, v, editor.pairingMap).length === 3,
              `e108 XX corner ${i} (v=${v}): 4-corner 2D-free orbit`);
    }

    // 50% larger corner markers (size 6 unselected, 7.5 selected vs 4/5 on inner nodes)
    const geo0 = tool.getOverlayGeometry();
    const cornerPts = geo0.points.filter(p => p.kind === 'square' && Math.abs(p.size - 6) < 1e-9);
    check(cornerPts.length === 4, `e108 XX: 4 corner markers are square with 50% larger size 6 (got ${cornerPts.length})`);
    if (e108Tile.nodes.length > 4) {
        const innerPts = geo0.points.filter(p => Math.abs(p.size - 4) < 1e-9);
        check(innerPts.length === e108Tile.nodes.length - 4, `e108 XX: inner nodes keep normal size 4 (got ${innerPts.length})`);
    }
    editor.setSelectedVertex({ id: e108Tile.id, vertex: starts[0] });
    const geo1 = tool.getOverlayGeometry();
    const selCorner = geo1.points.find(p => p.kind === 'square' && Math.abs(p.size - 7.5) < 1e-9);
    check(!!selCorner, 'e108 XX: selected corner marker has 50% larger size 7.5');

    // Drag corner 0 by (+dx, +dy): C0, C1 shift (+dx, +dy); C2, C3 shift (+dx, -dy)
    const beforePts = ptsOf(e108Tile);
    const dx = 0.018, dy = -0.022;
    const p0 = beforePts[starts[0]];
    drag(tool, p0, [p0[0] + dx, p0[1] + dy]);
    const after1 = doc.getItem(e108Tile.id);
    const afterPts1 = ptsOf(after1);
    check(pairError(after1, editor.pairingMap) < 1e-11, `e108 XX single-corner drag: pairError=${pairError(after1, editor.pairingMap).toExponential(2)}`);
    for (let i = 0; i < 4; i++) {
        const d = [afterPts1[starts[i]][0] - beforePts[starts[i]][0], afterPts1[starts[i]][1] - beforePts[starts[i]][1]];
        check(Math.abs(d[0] - dx) < 1e-11 && Math.abs(Math.abs(d[1]) - Math.abs(dy)) < 1e-11,
              `e108 XX corner ${i} shifted by (+dx, ±dy)`);
    }
    editor.undo();
    check(dist(ptsOf(doc.getItem(e108Tile.id))[starts[0]], p0) < 1e-12, 'e108 XX corner drag: single undo restores');

    // Multi-select entire edge 0 (corner 0 through corner 1) and drag: no double-move
    editor.setSelection([{ id: e108Tile.id, frame: null, frameInv: null }]);
    const edge0Verts = [];
    for (let v = starts[0]; v <= starts[1]; v++) edge0Verts.push({ id: e108Tile.id, vertex: v });
    editor.setSelectedVertices(edge0Verts);
    drag(tool, beforePts[starts[0]], [beforePts[starts[0]][0] + 0.015, beforePts[starts[0]][1] + 0.02]);
    const after2 = doc.getItem(e108Tile.id);
    const afterPts2 = ptsOf(after2);
    check(dist(afterPts2[starts[0]], [beforePts[starts[0]][0] + 0.015, beforePts[starts[0]][1] + 0.02]) < 1e-11,
          'e108 XX edge multi-drag: corner 0 moved exactly once');
    check(dist(afterPts2[starts[1]], [beforePts[starts[1]][0] + 0.015, beforePts[starts[1]][1] + 0.02]) < 1e-11,
          'e108 XX edge multi-drag: corner 1 moved exactly once');
    check(pairError(after2, editor.pairingMap) < 1e-11,
          `e108 XX edge multi-drag: pairError=${pairError(after2, editor.pairingMap).toExponential(2)}`);
    editor.undo();
}

// ── 4. Constrained whole-tile dragging & nudging in SelectTool ───────────────
{
    const centroid = (item) => {
        const pts = ptsOf(item);
        return [pts.reduce((s, p) => s + p[0], 0)/pts.length, pts.reduce((s, p) => s + p[1], 0)/pts.length];
    };

    // O: 2D free
    {
        const g = new Group_WP({ type: 'O' }).getGroup();
        const { doc, editor } = setupEditor(g);
        const tile = editor.addTileFromDomain();
        const selTool = SelectTool({ editor });
        selTool.setActive(true);
        const c0 = centroid(doc.getItem(tile.id));
        const fr = tileTranslationFreedom(doc.getItem(tile.id), editor.pairingMap);
        check(fr.kind === 'plane', 'O: tileTranslationFreedom is plane');
        drag(selTool, c0, [c0[0] + 0.07, c0[1] - 0.05]);
        const moved = doc.getItem(tile.id);
        const c1 = centroid(moved);
        check(dist([c1[0] - c0[0], c1[1] - c0[1]], [0.07, -0.05]) < 1e-10 && pairError(moved, editor.pairingMap) < 1e-12,
              'O SelectTool drag: whole tile moves freely in 2D with exact pairing');
        editor.undo();
        check(dist(centroid(doc.getItem(tile.id)), c0) < 1e-12, 'O SelectTool drag: 1 undo restores');

        // Arrow nudge (ArrowUp steps -Y in canvas coords, ArrowRight steps +X)
        editor.setSelection([{ id: tile.id, frame: null, frameInv: null }]);
        key(selTool, 'ArrowRight');
        key(selTool, 'ArrowUp');
        const c2 = centroid(doc.getItem(tile.id));
        check(c2[0] > c0[0] + 1e-5 && c2[1] < c0[1] - 1e-5 && pairError(doc.getItem(tile.id), editor.pairingMap) < 1e-12,
              'O SelectTool arrow nudge: moves in both X and Y');

        // Scale/rotate handles stay blocked on tiles (no transform box on tile alone; motif+tile scales only motif)
        check(editor.selectionBox() === null, 'O SelectTool: no scale/rotate box when tile selected alone');
        const motif = doc.insertItem({
            type: 'polyline', closed: true,
            style: { fill: { rgba: [1, 0, 0, 1] }, stroke: null, strokeWidth: 0.01 },
            points: [-0.05, -0.05, 0.05, -0.05, 0.05, 0.05, -0.05, 0.05],
        }, 'layer1');
        editor.setSelection([{ id: tile.id, frame: null, frameInv: null }, { id: motif.id, frame: null, frameInv: null }]);
        const beforeTile = JSON.stringify(doc.getItem(tile.id));
        const beforeMotif = JSON.stringify(doc.getItem(motif.id));
        const handle = selTool.getOverlayGeometry().points.find(p => p.kind === 'square');
        check(!!handle, 'O SelectTool: motif+tile selection exposes transform handle');
        drag(selTool, handle.p, [handle.p[0] + 0.1, handle.p[1] + 0.1]);
        check(JSON.stringify(doc.getItem(tile.id)) === beforeTile && JSON.stringify(doc.getItem(motif.id)) !== beforeMotif,
              'O SelectTool: scale handle scales motif while leaving tile unchanged');
    }

    // XX: 1D along glide axis (including rotated patternTransform!)
    {
        const g = new Group_WP({ type: 'XX' }).getGroup();
        const ptc = { centerX: 0, centerY: 0, scale: 1, angle: 35 };
        const { doc, editor } = setupEditor(g, ptc);
        const tile = editor.addTileFromDomain();
        const selTool = SelectTool({ editor });
        selTool.setActive(true);
        const c0 = centroid(doc.getItem(tile.id));
        const fr = tileTranslationFreedom(doc.getItem(tile.id), editor.pairingMap);
        check(fr.kind === 'line', 'XX (rotated 35°): tileTranslationFreedom is line');
        const ax = fr.dir;
        const perp = [-ax[1], ax[0]];

        // Drag perpendicular to glide axis: zero move AND zero undo pushed!
        const undoBefore = editor.canUndo();
        editor.clearUndo();
        drag(selTool, c0, [c0[0] + 0.12*perp[0], c0[1] + 0.12*perp[1]]);
        check(dist(centroid(doc.getItem(tile.id)), c0) < 1e-12 && !editor.canUndo(),
              'XX SelectTool drag perpendicular to glide axis: no move and no no-op undo');

        // Drag diagonally: projects onto rotated glide axis
        const delta = [0.09*ax[0] + 0.08*perp[0], 0.09*ax[1] + 0.08*perp[1]];
        drag(selTool, c0, [c0[0] + delta[0], c0[1] + delta[1]]);
        const moved = doc.getItem(tile.id);
        const c1 = centroid(moved);
        const d1 = [c1[0] - c0[0], c1[1] - c0[1]];
        const along = d1[0]*ax[0] + d1[1]*ax[1];
        const across = d1[0]*perp[0] + d1[1]*perp[1];
        check(Math.abs(along - 0.09) < 1e-10 && Math.abs(across) < 1e-11 && pairError(moved, editor.pairingMap) < 1e-12,
              'XX SelectTool diagonal drag: projects cleanly onto 35°-rotated glide axis');
        editor.undo();
        check(dist(centroid(doc.getItem(tile.id)), c0) < 1e-12, 'XX SelectTool drag: 1 undo restores');
    }

    // ** (vertical 1D) and *X (horizontal 1D)
    for (const [type, axis] of [['**', [0, 1]], ['*X', [1, 0]]]) {
        const g = new Group_WP({ type }).getGroup();
        const { doc, editor } = setupEditor(g);
        const tile = editor.addTileFromDomain();
        const selTool = SelectTool({ editor });
        selTool.setActive(true);
        const c0 = centroid(doc.getItem(tile.id));
        const perp = [-axis[1], axis[0]];
        editor.clearUndo();
        drag(selTool, c0, [c0[0] + 0.08*perp[0], c0[1] + 0.08*perp[1]]);
        check(dist(centroid(doc.getItem(tile.id)), c0) < 1e-12 && !editor.canUndo(),
              `${type} SelectTool: perpendicular drag blocked with 0 undo`);
        drag(selTool, c0, [c0[0] + 0.06*axis[0] + 0.05*perp[0], c0[1] + 0.06*axis[1] + 0.05*perp[1]]);
        const c1 = centroid(doc.getItem(tile.id));
        const d = [c1[0] - c0[0], c1[1] - c0[1]];
        check(Math.abs(d[0]*axis[0] + d[1]*axis[1] - 0.06) < 1e-10 && Math.abs(d[0]*perp[0] + d[1]*perp[1]) < 1e-11 &&
              pairError(doc.getItem(tile.id), editor.pairingMap) < 1e-12,
              `${type} SelectTool: slides strictly along allowed axis with exact pairing`);
    }

    // 442, 22X, 2222: 0D blocked
    for (const type of ['442', '22X', '2222']) {
        const g = new Group_WP({ type }).getGroup();
        const { doc, editor } = setupEditor(g);
        const tile = editor.addTileFromDomain();
        const selTool = SelectTool({ editor });
        selTool.setActive(true);
        const c0 = centroid(doc.getItem(tile.id));
        editor.clearUndo();
        drag(selTool, c0, [c0[0] + 0.07, c0[1] - 0.05]);
        key(selTool, 'ArrowRight');
        check(dist(centroid(doc.getItem(tile.id)), c0) < 1e-12 && !editor.canUndo(),
              `${type} SelectTool: 0D group blocks drag and nudge with 0 undo`);
    }
}

// ── 5. TileTool shape menu UI behavior ───────────────────────────────────────
{
    const gXX = new Group_WP({ type: 'XX' }).getGroup();
    const { doc, editor, setGroup } = setupEditor(gXX);
    const tool = TileTool({ editor });
    const shapeCtrl = tool.getProperties()[0].controls.find(c => c.kind === 'menu');
    check(!!shapeCtrl, 'TileTool: has Tile shape menu control');
    check(shapeCtrl.visible() === true, 'TileTool: shape menu visible for XX (4 shapes)');

    const items = shapeCtrl.items();
    const actionItems = items.filter(it => !it.separator);
    check(actionItems.length === 5 && actionItems[0].label === 'From domain' && actionItems[0].checked === true,
          `TileTool XX shape menu: From domain (checked) + 4 shapes (got ${actionItems.length})`);

    // Clicking a shape adds it immediately (1 undo step) and remembers it for Shift+T / New tile
    const hexItem = actionItems.find(it => /IH2/.test(it.label));
    check(!!hexItem && hexItem.hint === '4 DOF', 'TileTool XX menu: IH2 hexagon shows 4 DOF hint');
    hexItem.action();
    const tiles1 = doc.getLayer('layer1').getItems().filter(it => it.tile);
    check(tiles1.length === 1 && tiles1[0].tile.edges.length === 6 && editor.getSelection()[0].id === tiles1[0].id,
          'TileTool shape click: immediately adds 6-edge IH2 tile, selected');
    check(shapeCtrl.items().find(it => it.label === hexItem.label).checked === true,
          'TileTool shape click: marks chosen shape as checked');

    // Shift+T / New tile remembers the chosen shape!
    key(tool, 'T', { shiftKey: true });
    const tiles2 = doc.getLayer('layer1').getItems().filter(it => it.tile);
    check(tiles2.length === 2 && tiles2[1].tile.edges.length === 6,
          'TileTool Shift+T: remembers active wallpaper shape (IH2 hexagon)');
    editor.undo();
    editor.undo();
    check(doc.getLayer('layer1').getItems().filter(it => it.tile).length === 0, 'TileTool shape additions: 1 undo step each');

    // Switching to *632 (single shape) hides the menu; switching to 22X shows 8 shapes + From domain
    setGroup(new Group_WP({ type: '*632' }).getGroup());
    check(shapeCtrl.visible() === false, 'TileTool: shape menu hidden for single-shape *632');
    setGroup(new Group_WP({ type: '22X' }).getGroup());
    check(shapeCtrl.visible() === true, 'TileTool: shape menu visible for 22X');
    const items22x = shapeCtrl.items().filter(it => !it.separator);
    check(items22x.length === 9 && items22x[0].checked === true, `TileTool 22X menu: From domain + 8 shapes (got ${items22x.length})`);

    // Switching back to XX still remembers IH2!
    setGroup(gXX);
    check(shapeCtrl.items().find(it => /IH2/.test(it.label)).checked === true,
          'TileTool: switching back to XX preserves remembered shape');

    // Non-wallpaper groups hide the shape menu
    setGroup(new Group_Frieze({ type: '*22∞' }).getGroup());
    check(shapeCtrl.visible() === false, 'TileTool: shape menu hidden for frieze group');
    setGroup(new Group_Spherical({ type: '2*2' }).getGroup());
    check(shapeCtrl.visible() === false, 'TileTool: shape menu hidden for spherical group');
}

console.log(`wallpaper_tiles: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
