import {
    ITransform,
    iPoint,
    iPlane,
    SPLANE_PLANE,
    SPLANE_SPHERE,
    applyTransform,
    foldHome,
    generatorElements,
    domainPolygon,
    groupDomainBase,
    groupModelAbsolute,
    groupWalls,
    withNodes,
    nodeMoved,
    splitItemSegment,
    removeNode,
    flattenItem,
    nodeType,
} from './modules.js';

//
//  tiles: closed items whose edges are paired by the group's generators
//
//  A tile is the fundamental domain with its corners fixed and its edges
//  free: when an edge is reshaped, its paired edge follows as the image of
//  it under the generator pairing the two sides, so the copies of the tile
//  still fit together (Escher's tessellations). The item is an ordinary
//  closed polyline with
//
//    tile: { edges: [{ count, pair, word, reversed, locked, fitted }] }
//
//  edge k runs from corner k to corner k + 1 over count segments (the
//  corners are the first vertex of each edge, the points of the item being
//  the edges one after the other); the word's transform (in pattern
//  coordinates, see DrawingEditor.pairingMap) maps the edge onto edge pair,
//  its vertices in reverse order when reversed; a locked edge (a side on a
//  mirror, carrying its reflection generator in word when available) is
//  fixed. A side mapped onto itself by a half turn is split at the turn's
//  centre into two edges paired with each other (as a domain may list such
//  a side already: two sides on one line or circle).
//
//  An unbounded Euclidean domain (a frieze strip, a dihedral or cyclic
//  wedge, a half plane) is capped by synthetic open boundary edges (neither
//  locked nor paired: !locked && pair == null). Any corner meeting an open
//  edge is an arbitrary cutoff vertex rather than a domain corner, so it is
//  editable within its symmetry constraints (still kept as a corner, never
//  removed or made smooth):
//    - open + locked mirror: slides along the mirror line (projected via
//      the mirror reflection word, or the locked edge's line as fallback)
//    - open + paired wall:   moves freely in 2D, its paired cutoff corner
//      following under the wall's pairing generator
//    - open + open:          moves freely in 2D
//  Corners where two real domain walls meet stay fixed as usual.
//
//  A curved tile (docs/node_editing_plan.md 5.7) is a closed path with the
//  same tile field, its counts in nodes: edge k runs over the nodes from
//  corner k to corner k + 1, and the handles at a corner belong to the edges
//  they lead into (h2 of corner k to edge k, h1 of corner k to edge k - 1).
//  The paired edge's nodes are the images of the edge's nodes, handles
//  included (a reversed pairing reverses their order and swaps h1 and h2):
//  the image of the curve wherever the generators are isometries of the
//  geometry the path is drawn in, the plane for a Euclidean path, the
//  hyperbolic plane or the sphere for a geodesic one (Paths.js). The corners
//  stay, and stay corners (their two handles shape two edges); a locked edge
//  has no handles. The edits below take either kind.
//
//  A Kleinian group's generators are Möbius maps, which take a cubic onto a
//  curve that is no cubic (DrawingEditor.pairingMap marks such a map
//  fitImage). Its curved tiles are plain paths; the pair's nodes are the
//  images of the edge's nodes, and each of its segments the cubic fitted to
//  the image of the edge's segment (imageSegment: through the images of the
//  ends, leaving them along the images of the end tangents, so a smooth node
//  stays smooth; its handle lengths fitted): the nodes and handles the tools
//  edit, close to the image (about 1e-5 of the tile for the domain's sides,
//  up to some 1e-3 for a side bent far where the map stretches much). Such
//  a pair is marked fitted (the edge it follows is not), and what is drawn
//  is the exact image: the tile's outline (tileOutline, made by the
//  document's outliner as a geodesic path's is, DrawingDocument.js) has the
//  pair's segments as cubic pieces of the image of the edge's, within 1e-6
//  of the tile, so the copies meet without a gap. An edit of the pair makes
//  it the edge followed and the other the fit. The tile of the domain
//  (tileFromDomain with curves) is made of the domain's arcs, a cubic for at
//  most a quarter turn of each, the pair's nodes the images on its own
//  circle, marked fitted; a locked side (a mirror, a circle) keeps its
//  handles.
//

// the segments a side of the domain starts with: one on a line, several
// along a circle arc (and on a line paired with an arc, so that the image
// of the line follows the arc)
const ARC_SEGMENTS = 8;
// how far the image of an edge may miss the corners of its pair
const CORNER_TOL = 1.e-4;

/** per edge the index of its first vertex, and last the number of points */
function edgeStarts(tile){
    const starts = [0];
    for (const e of tile.edges) starts.push(starts[starts.length - 1] + e.count);
    return starts;
}

/** {edge, index} of a vertex: the edge it is on and its place there (0: the edge's first corner) */
function tileEdgeOfVertex(tile, v){
    const starts = edgeStarts(tile);
    for (let k = 0; k < tile.edges.length; k++) if (v >= starts[k] && v < starts[k + 1]) return { edge: k, index: v - starts[k] };
    return null;
}

/** an artificial cutoff border of an unbounded domain: neither locked (a mirror) nor paired */
const isOpenEdge = (e) => !e.locked && (e.pair === null || e.pair === undefined);

// five generic non-collinear, non-concyclic offsets (no line, circle, or non-identity
// Möbius map can fix all five)
const PROBE_OFFSETS = [[0.13, 0.07], [-0.09, 0.17], [0.21, -0.11], [-0.17, -0.19], [0.03, -0.05]];
const IDENTITY_MAP = (p) => (finitePt(p) ? [p[0], p[1]] : null);
const composeMaps = (f, g) => (p) => {
    const q = g(p);
    return finitePt(q) ? f(q) : null;
};

/** bounding extent of a tile's corners (in world coordinates); 1 when unavailable */
function tileExtent(item){
    if (!item || !item.tile) return 1;
    const starts = edgeStarts(item.tile);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 0; k < item.tile.edges.length; k++) {
        const p = tilePoint(item, starts[k]);
        if (!finitePt(p)) continue;
        if (p[0] < x0) x0 = p[0];
        if (p[0] > x1) x1 = p[0];
        if (p[1] < y0) y0 = p[1];
        if (p[1] > y1) y1 = p[1];
    }
    const ext = Math.max(x1 - x0, y1 - y0);
    return (Number.isFinite(ext) && ext > 1.e-6) ? ext : 1;
}

/** does map equal the identity around origin at scale s? */
function isIdentityMap(map, origin, s){
    let ok = 0;
    for (const [ox, oy] of PROBE_OFFSETS) {
        const q = [origin[0] + ox*s, origin[1] + oy*s];
        const r = map(q);
        if (!finitePt(r) || dist(r, origin) > 1.e6*s) continue;
        if (dist(r, q) > CORNER_TOL*Math.max(s, dist(q, origin))) return false;
        ok++;
    }
    return ok >= 4;
}

/** do two maps f and g agree around origin at scale s? */
function sameMap(f, g, origin, s){
    let ok = 0;
    for (const [ox, oy] of PROBE_OFFSETS) {
        const q = [origin[0] + ox*s, origin[1] + oy*s];
        const fq = f(q), gq = g(q);
        if (!finitePt(fq) || !finitePt(gq) || dist(fq, origin) > 1.e6*s || dist(gq, origin) > 1.e6*s) continue;
        if (dist(fq, gq) > CORNER_TOL*Math.max(s, dist(fq, origin), dist(gq, origin))) return false;
        ok++;
    }
    return ok >= 4;
}

/**
 * how corner k of a tile may move, derived from the full vertex-cycle orbit
 * and stabilizer constraints of the tile's side pairings and mirrors:
 *   {kind: 'fixed'}
 *       stabilizer fixes an isolated point (cone point of order >= 2, cusp, or
 *       transverse mirrors meeting at a *n corner)
 *   {kind: 'free', orbit, followers}
 *       two open borders meet: moves freely in 2D
 *   {kind: 'slide', edge, mirror, mirrorGeom, orbit, followers}
 *       a locked mirror wall meets an open border: slides along that mirror
 *   {kind: 'paired', edge, partner, orbit, followers}
 *       an open-border cutoff corner paired with another cutoff corner: moves in 2D
 *   {kind: 'pairedSlide', edge, mirror, partner, partnerMirror, mirrorGeom, orbit, followers}
 *       a corner orbit of size >= 2 whose stabilizer is a single reflection line
 *       or circle: corner k slides along mirrorGeom, every follower j moving to
 *       T[j](p) along its conjugate mirror
 *   {kind: 'orbit', orbit, followers}
 *       a closed-domain corner orbit of size >= 2 with trivial cycle holonomy and
 *       no mirror constraints (e.g. XX, O, 2222 parallelogram, hexagonal/pentagonal
 *       Escher tiles, Dirichlet domains): moves freely in 2D, every follower j
 *       moving to T[j](p)
 *
 * Accepts either a tile item ({tile, nodes/points}) or a bare tile descriptor ({edges})
 */
function tileCornerKind(itemOrTile, k, mapWord = null){
    const item = itemOrTile && itemOrTile.tile ? itemOrTile : null;
    const tile = item ? item.tile : itemOrTile;
    const edges = tile.edges, m = edges.length;
    if (k < 0 || k >= m) return { kind: 'fixed' };
    const starts = edgeStarts(tile);
    const prev = (k - 1 + m) % m;
    const openPrev = isOpenEdge(edges[prev]), openCurr = isOpenEdge(edges[k]);
    if (openPrev && openCurr) return { kind: 'free', orbit: [k], followers: [] };

    // Without mapWord only open-border topology can be resolved (bare tile descriptors)
    if (!mapWord) {
        if (openPrev || openCurr) {
            const wall = openPrev ? k : prev;
            const e = edges[wall];
            if (e.locked) return { kind: 'slide', edge: wall, mirror: wall, orbit: [k], followers: [] };
            const p = e.pair;
            if (p === null || p === undefined || p === wall) return { kind: 'fixed' };
            const isStart = (wall === k);
            const partner = (isStart !== !!e.reversed) ? p : (p + 1) % m;
            if (partner === k) return { kind: 'fixed' };
            const partnerPrev = (partner - 1 + m) % m;
            if (!isOpenEdge(edges[partnerPrev]) && !isOpenEdge(edges[partner])) return { kind: 'fixed' };
            return { kind: 'paired', edge: wall, partner, orbit: [k, partner], followers: [{ corner: partner, vertex: starts[partner], map: null, mirrors: [] }] };
        }
        return { kind: 'fixed' };
    }

    // Build corner-gluing graph from paired edges and mirror incidences from locked edges
    const adj = Array.from({ length: m }, () => []);
    const cornerMirrors = Array.from({ length: m }, () => []);
    const brokenCorner = new Array(m).fill(false);

    for (let eIdx = 0; eIdx < m; eIdx++) {
        const e = edges[eIdx];
        const a = eIdx, b = (eIdx + 1) % m;
        if (e.locked) {
            cornerMirrors[a].push(eIdx);
            cornerMirrors[b].push(eIdx);
            continue;
        }
        const p = e.pair;
        if (p === null || p === undefined) continue; // open edge
        if (p === eIdx || p < 0 || p >= m || edges[p].pair !== eIdx || edges[p].locked) {
            brokenCorner[a] = brokenCorner[b] = true;
            continue;
        }
        if (p < eIdx) continue; // add each unordered pair once
        const pe = edges[p];
        const G = e.word ? mapWord(e.word) : null;
        const Ginv = pe.word ? mapWord(pe.word) : null;
        const holds = !!G && !!Ginv && (!item || (pairHolds(item, eIdx, G) && pairHolds(item, p, Ginv)));
        if (!holds) {
            const pa = p, pb = (p + 1) % m;
            brokenCorner[a] = brokenCorner[b] = brokenCorner[pa] = brokenCorner[pb] = true;
            continue;
        }
        const pa = p, pb = (p + 1) % m;
        const [ta, tb] = e.reversed ? [pb, pa] : [pa, pb];
        adj[a].push({ to: ta, map: G, inv: Ginv, edge: eIdx });
        adj[ta].push({ to: a, map: Ginv, inv: G, edge: p });
        adj[b].push({ to: tb, map: G, inv: Ginv, edge: eIdx });
        adj[tb].push({ to: b, map: Ginv, inv: G, edge: p });
    }

    // Open cutoff corner whose single paired wall broke (e.g. group changed): keep legacy open-border behavior
    if ((openPrev || openCurr) && brokenCorner[k]) {
        const wall = openPrev ? k : prev;
        const e = edges[wall];
        const p = e.pair;
        if (p !== null && p !== undefined && p !== wall) {
            const isStart = (wall === k);
            const partner = (isStart !== !!e.reversed) ? p : (p + 1) % m;
            if (partner !== k) {
                const partnerPrev = (partner - 1 + m) % m;
                if (isOpenEdge(edges[partnerPrev]) || isOpenEdge(edges[partner])) {
                    return { kind: 'paired', edge: wall, partner, orbit: [k, partner], followers: [{ corner: partner, vertex: starts[partner], map: null, mirrors: [] }] };
                }
            }
        }
        return { kind: 'fixed' };
    }

    if (brokenCorner[k]) return { kind: 'fixed' };

    // BFS spanning tree of corner k's orbit
    const T = new Map([[k, IDENTITY_MAP]]);
    const Tinv = new Map([[k, IDENTITY_MAP]]);
    const treeEdge = new Map(); // corner -> edge used to enter it
    const orbit = [k];
    const nonTree = [];

    for (let qi = 0; qi < orbit.length; qi++) {
        const u = orbit[qi];
        if (brokenCorner[u]) return { kind: 'fixed' };
        const Tu = T.get(u), TinvU = Tinv.get(u);
        for (const step of adj[u]) {
            const v = step.to;
            if (!T.has(v)) {
                T.set(v, composeMaps(step.map, Tu));
                Tinv.set(v, composeMaps(TinvU, step.inv));
                treeEdge.set(v, step.edge);
                orbit.push(v);
            } else {
                // Verify holonomy of every non-tree edge (including self-loops & parallel edges)
                nonTree.push({ from: u, to: v, map: step.map });
            }
        }
    }

    // Choose scale & origin for numerical stabilizer verification
    const ext = item ? tileExtent(item) : 1;
    let origin = item ? tilePoint(item, starts[k]) : [0, 0];
    let s = ext;

    // Collect mirror descriptors on every corner of the orbit
    const anyOpen = orbit.some(c => isOpenEdge(edges[(c - 1 + m) % m]) || isOpenEdge(edges[c]));
    const mirrorCache = new Map();
    const getMirror = (mEdge, allowFallback) => {
        if (mirrorCache.has(mEdge)) return mirrorCache.get(mEdge);
        const M = mirrorOf(item, tile, mEdge, mapWord, allowFallback);
        mirrorCache.set(mEdge, M);
        return M;
    };

    const cornerMirrorGeoms = new Map();
    for (const c of orbit) {
        const list = [];
        for (const mEdge of cornerMirrors[c]) {
            const cOpen = isOpenEdge(edges[(c - 1 + m) % m]) || isOpenEdge(edges[c]);
            const M = getMirror(mEdge, cOpen);
            if (!M) return { kind: 'fixed' };
            list.push({ edge: mEdge, geom: M });
            if (!item && M.c) {
                origin = [M.c[0] + M.r, M.c[1]];
                s = Math.max(s, M.r || 1);
            }
        }
        cornerMirrorGeoms.set(c, list);
    }

    // Check every mirror incidence and every cycle holonomy pulled back to corner k
    let ref0 = null;
    let mirrorGeomK = null;
    let primaryMirrorEdge = cornerMirrors[k].length ? cornerMirrors[k][0] : null;

    for (const c of orbit) {
        const Tc = T.get(c), TinvC = Tinv.get(c);
        for (const { edge: mEdge, geom: M } of cornerMirrorGeoms.get(c)) {
            const R = (c === k) ? M.reflect : composeMaps(TinvC, composeMaps(M.reflect, Tc));
            if (!ref0) {
                ref0 = R;
                mirrorGeomK = (c === k) ? M : mirrorFromMap(R, item ? origin : null, null, s);
                if (!mirrorGeomK) return { kind: 'fixed' };
                if (primaryMirrorEdge === null) primaryMirrorEdge = mEdge;
            } else if (!sameMap(R, ref0, origin, s)) {
                return { kind: 'fixed' };
            }
        }
    }

    for (const nt of nonTree) {
        const H = composeMaps(Tinv.get(nt.to), composeMaps(nt.map, T.get(nt.from)));
        if (isIdentityMap(H, origin, s)) continue;
        // A non-identity cycle holonomy fixes an isolated point unless it is a reflection
        // matching the orbit's unique mirror (if any)
        const refH = mirrorFromMap(H, item ? origin : null, null, s);
        if (!refH) return { kind: 'fixed' };
        if (!ref0) {
            ref0 = H;
            mirrorGeomK = refH;
        } else if (!sameMap(H, ref0, origin, s)) {
            return { kind: 'fixed' };
        }
    }

    const followers = orbit.slice(1).map(c => ({
        corner: c,
        vertex: starts[c],
        map: T.get(c),
        mirrors: cornerMirrorGeoms.get(c) || [],
    }));

    // 1D mirror-sliding corner(s)
    if (mirrorGeomK) {
        if (orbit.length === 1) {
            const mEdge = primaryMirrorEdge !== null ? primaryMirrorEdge : (edges[k].locked ? k : prev);
            return { kind: 'slide', edge: mEdge, mirror: mEdge, mirrorGeom: mirrorGeomK, orbit, followers };
        }
        const firstF = followers[0];
        const pEdge = treeEdge.get(firstF.corner);
        const partnerMirror = firstF.mirrors.length ? firstF.mirrors[0].edge : null;
        return {
            kind: 'pairedSlide',
            edge: pEdge,
            mirror: primaryMirrorEdge,
            partner: firstF.corner,
            partnerMirror,
            mirrorGeom: mirrorGeomK,
            orbit,
            followers,
        };
    }

    // 2D free corner(s)
    if (orbit.length === 1) return { kind: 'free', orbit, followers };
    if (anyOpen && orbit.length === 2) {
        const firstF = followers[0];
        return { kind: 'paired', edge: treeEdge.get(firstF.corner), partner: firstF.corner, orbit, followers };
    }
    return { kind: 'orbit', orbit, followers };
}

/** is vertex v a corner of the tile (separating two edges: stays a corner and cannot be removed) */
function tileVertexCorner(tile, v){
    const t = tile && tile.tile ? tile.tile : tile;
    const at = tileEdgeOfVertex(t, v);
    return !at || at.index === 0;
}

/** a vertex the group fixes in place: a true domain corner, or an inner vertex on a locked edge */
function tileVertexFixed(itemOrTile, v, mapWord = null){
    const tile = itemOrTile && itemOrTile.tile ? itemOrTile.tile : itemOrTile;
    const at = tileEdgeOfVertex(tile, v);
    if (!at) return true;
    if (at.index === 0) return tileCornerKind(itemOrTile, at.edge, mapWord).kind === 'fixed';
    return !!tile.edges[at.edge].locked;
}

/** all vertex indices of the tile that follow vertex v (other corners in v's orbit, or the paired inner vertex) */
function tileFollowerVertices(itemOrTile, v, mapWord = null){
    const tile = itemOrTile && itemOrTile.tile ? itemOrTile.tile : itemOrTile;
    const at = tileEdgeOfVertex(tile, v);
    if (!at) return [];
    const starts = edgeStarts(tile);
    const n = starts[starts.length - 1];
    if (at.index === 0) {
        const info = tileCornerKind(itemOrTile, at.edge, mapWord);
        return info.followers ? info.followers.map(f => f.vertex) : [];
    }
    const e = tile.edges[at.edge];
    if (e.pair === null || e.pair === undefined || e.pair === at.edge) return [];
    return [(starts[e.pair] + (e.reversed ? e.count - at.index : at.index)) % n];
}

/** the vertex of the paired edge that follows vertex v (an inner vertex of an edge with a pair, or a paired corner); null for any other */
function tilePairedVertex(itemOrTile, v, mapWord = null){
    const list = tileFollowerVertices(itemOrTile, v, mapWord);
    return list.length ? list[0] : null;
}

/** the vertices of edge k, its two corners included: [x, y, ...] */
function edgePoints(points, starts, k){
    const n = points.length/2;
    const out = [];
    for (let v = starts[k]; v <= starts[k + 1]; v++) out.push(points[2*(v % n)], points[2*(v % n) + 1]);
    return out;
}

/** the point of vertex v of a tile: its node's on a curved tile */
function tilePoint(item, v){
    if (item.nodes) return item.nodes[v % item.nodes.length].p;
    const n = item.points.length/2;
    return [item.points[2*(v % n)], item.points[2*(v % n) + 1]];
}

/**
 * does the word of edge k still map its corners onto those of its pair (in
 * reverse order when the pairing reverses): not when the group changed
 * since the tile was made, whose generators then take the edge elsewhere
 */
function pairHolds(item, k, map){
    const tile = item.tile, e = tile.edges[k], starts = edgeStarts(tile);
    const a = tilePoint(item, starts[k]), b = tilePoint(item, starts[k + 1]);
    const pa = tilePoint(item, starts[e.pair]), pb = tilePoint(item, starts[e.pair + 1]);
    const [qa, qb] = e.reversed ? [pb, pa] : [pa, pb];
    const tol = CORNER_TOL*Math.max(1, dist(a, b));
    return dist(map(a), qa) <= tol && dist(map(b), qb) <= tol;
}

/**
 * the item with the pair of edge k following it: the pair's inner vertices
 * are the images of k's inner vertices (in reverse order when the pairing
 * reverses), as many as k has. mapWord(word) gives the map of a word. A pair
 * whose corners the word no longer maps onto (the group changed) stays as it
 * is
 */
function tileWithPairFollowing(item, k, mapWord){
    const tile = item.tile;
    const e = tile.edges[k];
    if (e.pair === null || e.pair === undefined || e.pair === k) return item;
    if (!pairHolds(item, k, mapWord(e.word))) return item;
    if (item.nodes) return curvedWithPairFollowing(item, k, mapWord);
    const starts = edgeStarts(tile);
    const map = mapWord(e.word);
    const src = edgePoints(item.points, starts, k);
    const inner = [];
    for (let i = 2; i + 3 < src.length; i += 2) inner.push(map([src[i], src[i + 1]]));
    if (e.reversed) inner.reverse();
    const n = item.points.length/2;
    const points = [];
    const edges = tile.edges.map(x => ({ ...x }));
    for (let j = 0; j < tile.edges.length; j++) {
        const a = starts[j];
        points.push(item.points[2*(a % n)], item.points[2*(a % n) + 1]);
        if (j === e.pair) {
            for (const q of inner) points.push(q[0], q[1]);
            edges[j].count = inner.length + 1;
        } else {
            for (let v = a + 1; v < starts[j + 1]; v++) points.push(item.points[2*(v % n)], item.points[2*(v % n) + 1]);
        }
    }
    return { ...item, points, tile: { ...tile, edges } };
}

/**
 * the item with the inner vertices of edge k replaced by inner ([[x, y], ...]
 * in world coordinates, from corner k towards corner k + 1), its pair
 * following; null for a locked edge. A curved tile takes nodes too
 * ({p, h1, h2, smooth} or [x, y]), and ends {h2, h1}: the handles of the
 * edge at its first corner and at its last (none without)
 */
function tileReplacedEdge(item, k, inner, mapWord, ends = null){
    const tile = item.tile;
    const e = tile.edges[k];
    if (!e || e.locked) return null;
    if (item.nodes) return curvedReplacedEdge(item, k, inner, mapWord, ends);
    const starts = edgeStarts(tile);
    const n = starts[starts.length - 1];
    const points = [];
    const edges = tile.edges.map(x => ({ ...x }));
    for (let j = 0; j < tile.edges.length; j++) {
        const a = starts[j];
        points.push(item.points[2*(a % n)], item.points[2*(a % n) + 1]);
        if (j === k) {
            for (const q of inner) points.push(q[0], q[1]);
            edges[j].count = inner.length + 1;
        } else {
            for (let v = a + 1; v < starts[j + 1]; v++) points.push(item.points[2*(v % n)], item.points[2*(v % n) + 1]);
        }
    }
    return tileWithPairFollowing({ ...item, points, tile: { ...tile, edges } }, k, mapWord);
}

/** is point p a finite 2D pair */
const finitePt = (p) => !!p && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** mirror line descriptor through two distinct points a, b */
function lineMirror(a, b){
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx*dx + dy*dy;
    if (!(L2 > 1.e-24)) return null;
    const project = (x) => {
        const t = ((x[0] - a[0])*dx + (x[1] - a[1])*dy)/L2;
        return [a[0] + t*dx, a[1] + t*dy];
    };
    const reflect = (q) => {
        const p = project(q);
        return [2*p[0] - q[0], 2*p[1] - q[1]];
    };
    return { kind: 'line', reflect, project };
}

/**
 * recover the mirror geometry (line reflection or circle inversion) from a
 * generator reflection map, verified against edge endpoints a, b when given;
 * null when map is neither a line reflection nor a circle inversion fixing a, b
 */
function mirrorFromMap(map, a, b, s){
    const tol = CORNER_TOL*s;
    if (a && b) {
        const ra = map(a), rb = map(b);
        if (!finitePt(ra) || !finitePt(rb) || dist(ra, a) > tol || dist(rb, b) > tol) return null;
    }
    const o = a || [0, 0];
    // 1. Euclidean line reflection test (3 probe points distinguish line vs point reflection at all angles)
    const e1 = [o[0] + s, o[1]], e2 = [o[0], o[1] + s], e3 = [o[0] + s, o[1] + s];
    const r1 = map(e1), r2 = map(e2), r3 = map(e3);
    if (finitePt(r1) && finitePt(r2) && finitePt(r3)) {
        const move = Math.max(dist(r1, e1), dist(r2, e2), dist(r3, e3));
        if (!(move > 1.e-6*s)) return null; // identity
        const m1 = [0.5*(e1[0] + r1[0]), 0.5*(e1[1] + r1[1])];
        const m2 = [0.5*(e2[0] + r2[0]), 0.5*(e2[1] + r2[1])];
        const m3 = [0.5*(e3[0] + r3[0]), 0.5*(e3[1] + r3[1])];
        const span = Math.max(dist(m1, m2), dist(m1, m3), dist(m2, m3));
        if (span > 1.e-6*s
            && dist(map(m1), m1) <= tol && dist(map(m2), m2) <= tol && dist(map(m3), m3) <= tol
            && dist(map(r1), e1) <= tol && dist(map(r2), e2) <= tol) {
            return {
                kind: 'line',
                reflect: map,
                project: (x) => {
                    const rx = map(x);
                    if (!finitePt(rx)) return null;
                    const m = [0.5*(x[0] + rx[0]), 0.5*(x[1] + rx[1])];
                    return dist(map(m), m) <= CORNER_TOL*Math.max(s, dist(x, rx)) ? m : null;
                },
            };
        }
    }
    // 2. Circle inversion test: every pair (q, map(q)) lies on a radial line through the circle's center
    const offsets = [[0.37, 0.19], [-0.29, 0.41], [0.13, -0.47], [-0.43, -0.23]];
    const rays = [];
    for (const [ox, oy] of offsets) {
        const q = [o[0] + ox*s, o[1] + oy*s];
        const rq = map(q);
        if (!finitePt(rq)) continue;
        const d = dist(rq, q);
        if (!(d > 1.e-5*s) || dist(rq, o) > 1.e6*s) continue;
        rays.push({ q, rq, u: [(rq[0] - q[0])/d, (rq[1] - q[1])/d] });
    }
    let best = null, bestSin = 1.e-4;
    for (let i = 0; i < rays.length; i++) for (let j = i + 1; j < rays.length; j++) {
        const cross = rays[i].u[0]*rays[j].u[1] - rays[i].u[1]*rays[j].u[0];
        if (Math.abs(cross) > bestSin) { bestSin = Math.abs(cross); best = [rays[i], rays[j], cross]; }
    }
    if (!best) return null;
    const [A, B, cross] = best;
    const dx = B.q[0] - A.q[0], dy = B.q[1] - A.q[1];
    const t = (dx*B.u[1] - dy*B.u[0])/cross;
    const c = [A.q[0] + t*A.u[0], A.q[1] + t*A.u[1]];
    if (!finitePt(c)) return null;
    const r = a ? dist(a, c) : Math.sqrt(dist(A.q, c)*dist(A.rq, c));
    if (!(r > 1.e-6*s && r < 1.e6*s)) return null;
    if (a && b && (Math.abs(dist(a, c) - r) > tol || Math.abs(dist(b, c) - r) > tol)) return null;
    const inv = (p) => {
        const px = p[0] - c[0], py = p[1] - c[1], d2 = px*px + py*py;
        if (!(d2 > 1.e-24*r*r)) return null;
        const k = r*r/d2;
        return [c[0] + px*k, c[1] + py*k];
    };
    const checkTol = CORNER_TOL*Math.max(s, r);
    const probes = [
        [c[0] + r*Math.cos(0.4), c[1] + r*Math.sin(0.4)],
        [c[0] + r*Math.cos(2.1), c[1] + r*Math.sin(2.1)],
        [c[0] + 1.37*r, c[1] + 0.21*r],
    ];
    for (const p of probes) {
        const got = map(p), want = inv(p);
        if (!finitePt(got) || !want || dist(got, want) > checkTol) return null;
    }
    return {
        kind: 'circle', c, r,
        reflect: map,
        project: (x) => {
            const px = x[0] - c[0], py = x[1] - c[1], d = Math.hypot(px, py);
            if (!(d > 1.e-12*r)) return null;
            return [c[0] + px*r/d, c[1] + py*r/d];
        },
    };
}

/** is locked edge k stored as a single straight segment (safe for legacy word-less line fallback) */
function isStraightEdge(item, tile, k){
    const e = tile.edges[k];
    if (!e || e.count !== 1) return false;
    if (!item.nodes) return true;
    const starts = edgeStarts(tile), n = item.nodes.length;
    return !item.nodes[starts[k] % n].h2 && !item.nodes[starts[k + 1] % n].h1;
}

/**
 * mirror descriptor of locked edge k: line or circle from mapWord(e.word) when
 * valid, or the edge's own straight line for legacy tiles without e.word (or
 * when allowFallback is set for open-border cutoff corners)
 */
function mirrorOf(item, tile, k, mapWord, allowFallback = false){
    const e = tile.edges[k];
    if (!e) return null;
    const starts = edgeStarts(tile);
    const a = item ? tilePoint(item, starts[k]) : null;
    const b = item ? tilePoint(item, starts[k + 1]) : null;
    const s = (a && b) ? Math.max(1, dist(a, b)) : 1;
    const map = e.word && mapWord ? mapWord(e.word) : null;
    if (map) {
        const m = mirrorFromMap(map, a, b, s);
        if (m) return m;
    }
    if (item && a && b && (allowFallback || (!e.word && isStraightEdge(item, tile, k)))) return lineMirror(a, b);
    return null;
}

/** does generator map G conjugate mirror M1 onto mirror M2 (G ∘ R1 = R2 ∘ G)? */
function mapsMirrorOnto(G, M1, M2, origin, s){
    const offsets = [[0.13, 0.07], [-0.09, 0.17], [0.21, -0.11], [-0.17, -0.19]];
    let ok = 0, onMirrorOk = 0;
    for (const [ox, oy] of offsets) {
        const q = [origin[0] + ox*s, origin[1] + oy*s];
        const rq = M1.reflect(q), gq = G(q);
        if (!finitePt(rq) || !finitePt(gq) || dist(rq, origin) > 1.e5*s || dist(gq, origin) > 1.e5*s) continue;
        const u = G(rq), v = M2.reflect(gq);
        if (!finitePt(u) || !finitePt(v) || dist(u, origin) > 1.e6*s || dist(v, origin) > 1.e6*s) continue;
        if (dist(u, v) > CORNER_TOL*Math.max(s, dist(u, origin), dist(v, origin))) return false;
        ok++;
        const p1 = M1.project(q);
        if (finitePt(p1)) {
            const p2 = G(p1), r2p2 = finitePt(p2) ? M2.reflect(p2) : null;
            if (finitePt(p2) && finitePt(r2p2) && dist(p2, origin) <= 1.e6*s) {
                if (dist(r2p2, p2) > CORNER_TOL*Math.max(s, dist(p2, origin))) return false;
                onMirrorOk++;
            }
        }
    }
    return ok >= 2 && onMirrorOk >= 1;
}

/**
 * x (world) projected onto the mirror of locked edge k: using the edge's
 * reflection generator (mapWord(e.word)) when it still acts as a reflection
 * fixing the edge's corners (works even if the edge collapsed to zero length),
 * else onto the line through the edge's two corners; null when neither works
 */
function projectOntoMirror(item, k, x, mapWord){
    const m = mirrorOf(item, item.tile, k, mapWord, true);
    return m ? m.project(x) : null;
}

/**
 * after sliding a corner along a circular locked mirror edge, rebuild that
 * edge's arc (inner nodes and handles, or polyline points) on the mirror circle
 * between its new endpoints, preserving its orientation around the circle;
 * geodesic single-segment edges need no rebuild (their outline is exact)
 */
function updateMirrorArc(item, edgeIdx, mirror, beforeItem){
    if (!item || !mirror || mirror.kind !== 'circle') return item;
    const tile = item.tile, e = tile.edges[edgeIdx], starts = edgeStarts(tile);
    const n = item.nodes ? item.nodes.length : item.points.length/2;
    const first = starts[edgeIdx] % n, last = starts[edgeIdx + 1] % n;
    if (item.geodesic && item.nodes && e.count === 1 && !item.nodes[first].h2 && !item.nodes[last].h1) return item;
    const { c, r } = mirror;
    const ang = p => Math.atan2(p[1] - c[1], p[0] - c[0]);
    const a0 = tilePoint(beforeItem, starts[edgeIdx]), b0 = tilePoint(beforeItem, starts[edgeIdx + 1]);
    let mid0;
    if (e.count > 1) {
        mid0 = tilePoint(beforeItem, starts[edgeIdx] + (e.count >> 1));
    } else if (beforeItem.nodes) {
        const na = beforeItem.nodes[first], nb = beforeItem.nodes[last];
        mid0 = cubicAt([na.p, na.h2 || na.p, nb.h1 || nb.p, nb.p], 0.5);
    } else {
        mid0 = [0.5*(a0[0] + b0[0]), 0.5*(a0[1] + b0[1])];
    }
    let d0 = wrapAngle(ang(b0) - ang(a0));
    if (wrapAngle(ang(mid0) - ang(a0)) > d0) d0 -= TWO_PI;
    const ccw = d0 >= 0;
    const a1 = tilePoint(item, starts[edgeIdx]), b1 = tilePoint(item, starts[edgeIdx + 1]);
    let d1 = wrapAngle(ang(b1) - ang(a1));
    if (!ccw) d1 -= TWO_PI;
    if (!(Math.abs(d1) > 1.e-6 && Math.abs(d1) < TWO_PI - 1.e-6)) return null;
    if (item.nodes) {
        const course = { arc: { c, R: r, d: d1 } };
        const q = sideDivision(course, a1, b1, e.count);
        const arcNodes = sideNodes(course, q);
        const nodes = item.nodes.map(m => ({ ...m }));
        nodes[first] = { ...nodes[first], p: copyPoint(a1), h2: copyPoint(arcNodes[0].h2) };
        for (let i = 1; i < e.count; i++) nodes[(starts[edgeIdx] + i) % n] = arcNodes[i];
        nodes[last] = { ...nodes[last], p: copyPoint(b1), h1: copyPoint(arcNodes[e.count].h1) };
        return withNodes(item, nodes);
    }
    const ta = ang(a1);
    const pts = item.points.slice();
    for (let i = 1; i < e.count; i++) {
        const t = ta + d1*i/e.count;
        const v = (starts[edgeIdx] + i) % n;
        pts[2*v] = c[0] + r*Math.cos(t);
        pts[2*v + 1] = c[1] + r*Math.sin(t);
    }
    return { ...item, points: pts };
}

/** one master edge per paired-edge pair touched by any corner in orbit */
function affectedPairMasters(tile, orbit, primaryCorner, prefer = -1){
    const edges = tile.edges, m = edges.length;
    const isIncident = (eIdx, c) => eIdx === c || ((eIdx + 1) % m) === c;
    const seen = new Set();
    const masters = [];
    for (const c of orbit) {
        for (const eIdx of [(c - 1 + m) % m, c]) {
            const e = edges[eIdx];
            if (!e || e.locked || e.pair === null || e.pair === undefined || e.pair === eIdx) continue;
            const p = e.pair;
            const lo = Math.min(eIdx, p), hi = Math.max(eIdx, p);
            if (seen.has(lo)) continue;
            seen.add(lo);
            if (prefer === lo || prefer === hi) { masters.push(prefer); continue; }
            const incLo = isIncident(lo, primaryCorner), incHi = isIncident(hi, primaryCorner);
            if (incLo !== incHi) { masters.push(incLo ? lo : hi); continue; }
            if (!!edges[lo].fitted !== !!edges[hi].fitted) { masters.push(edges[lo].fitted ? hi : lo); continue; }
            masters.push(lo);
        }
    }
    return masters;
}

/**
 * the item with a vertex moved to x (world), its edge's pair following; null
 * for a fixed vertex. A movable corner obeys its orbit's symmetry constraint
 * (free in 2D, 1D mirror-sliding, or a multi-corner 1D/2D orbit whose followers
 * move by exact group maps). A curved tile's node takes its handles along (in
 * the chart of the node, nodeMoved)
 */
function tileMovedVertex(item, vertex, x, mapWord, chart = null){
    const tile = item.tile;
    const at = tileEdgeOfVertex(tile, vertex);
    if (!at) return null;
    if (at.index > 0) {
        if (tile.edges[at.edge].locked) return null;
        if (item.nodes) return tileWithPairFollowing(withNodes(item, nodeMoved(item.nodes, vertex, x, chart)), at.edge, mapWord);
        const points = item.points.slice();
        points[2*vertex] = x[0];
        points[2*vertex + 1] = x[1];
        return tileWithPairFollowing({ ...item, points }, at.edge, mapWord);
    }
    const info = tileCornerKind(item, at.edge, mapWord);
    if (info.kind === 'fixed') return null;
    if (!finitePt(x)) return null;

    let pNew = x;
    if (info.kind === 'slide' || info.kind === 'pairedSlide') {
        const M = info.mirrorGeom || (info.edge !== undefined ? mirrorOf(item, tile, info.mirror ?? info.edge, mapWord, info.kind === 'slide') : null);
        if (!M) return null;
        pNew = M.project(x);
        if (!finitePt(pNew)) return null;
    }

    const oldP = tilePoint(item, vertex);
    const ext = tileExtent(item);
    const moves = [{ corner: at.edge, vertex, p: pNew }];
    const arcMirrors = new Map();
    if (info.kind === 'slide' || info.kind === 'pairedSlide') {
        const mEdge = info.mirror ?? info.edge;
        const M = info.mirrorGeom || (mEdge !== null && mEdge !== undefined ? mirrorOf(item, tile, mEdge, mapWord, info.kind === 'slide') : null);
        if (M && M.kind === 'circle' && mEdge !== null && mEdge !== undefined && tile.edges[mEdge].locked) arcMirrors.set(mEdge, M);
    }

    let follows = false;
    for (const f of (info.followers || [])) {
        if (!f.map) continue;
        const oldQ = tilePoint(item, f.vertex);
        const s = Math.max(1.e-3, ext, dist(oldP, oldQ));
        const q = f.map(pNew);
        if (!finitePt(q) || dist(q, oldQ) > 1.e4*s) return null;
        for (const fm of (f.mirrors || [])) {
            const rq = fm.geom.reflect(q);
            if (!finitePt(rq) || dist(rq, q) > CORNER_TOL*Math.max(s, dist(q, oldQ))) return null;
            if (fm.geom.kind === 'circle') arcMirrors.set(fm.edge, fm.geom);
        }
        moves.push({ corner: f.corner, vertex: f.vertex, p: q });
        follows = true;
    }

    let moved;
    if (item.nodes) {
        let nodes = item.nodes;
        for (const mv of moves) nodes = nodeMoved(nodes, mv.vertex, mv.p, chart);
        moved = withNodes(item, nodes);
    } else {
        const points = item.points.slice();
        for (const mv of moves) {
            points[2*mv.vertex] = mv.p[0];
            points[2*mv.vertex + 1] = mv.p[1];
        }
        moved = { ...item, points };
    }

    for (const [edgeIdx, mirror] of arcMirrors) {
        moved = updateMirrorArc(moved, edgeIdx, mirror, item);
        if (!moved) return null;
    }
    if (follows) {
        for (const master of affectedPairMasters(tile, info.orbit, at.edge)) {
            moved = tileWithPairFollowing(moved, master, mapWord);
        }
    }
    return moved;
}

/**
 * continuous Euclidean translation directions a whole tile may move along while
 * preserving every paired edge and every locked mirror:
 *   {kind: 'plane'}              free 2D translation (e.g. O / p1, frieze ∞∞)
 *   {kind: 'line', dir: [ux,uy]} 1D translation along unit vector dir (e.g. XX, **, *X, friezes ∞x/*∞∞/∞*)
 *   {kind: 'none'}               cannot translate rigidly (any rotation, non-Euclidean map, or transverse mirrors)
 */
function tileTranslationFreedom(item, mapWord){
    if (!item || !item.tile || !mapWord || item.geodesic) return { kind: 'none' };
    const tile = item.tile, edges = tile.edges, m = edges.length;
    const starts = edgeStarts(tile);
    const ext = tileExtent(item);
    const s = Math.max(1.e-3, ext);
    let kind = 'plane';
    let dir = null;

    const restrictLine = (u) => {
        const L = Math.hypot(u[0], u[1]);
        if (!(L > 1.e-12)) return false;
        const nu = [u[0]/L, u[1]/L];
        if (kind === 'plane') { kind = 'line'; dir = nu; return true; }
        if (Math.abs(dir[0]*nu[1] - dir[1]*nu[0]) <= 1.e-4) return true;
        kind = 'none'; dir = null;
        return false;
    };

    for (let k = 0; k < m; k++) {
        const e = edges[k];
        if (isOpenEdge(e)) continue;
        if (e.locked) {
            const M = mirrorOf(item, tile, k, mapWord, true);
            if (!M || M.kind !== 'line') return { kind: 'none' };
            const a = tilePoint(item, starts[k]);
            const p0 = M.project(a), p1 = M.project([a[0] + s, a[1]]), p2 = M.project([a[0], a[1] + s]);
            if (!finitePt(p0)) return { kind: 'none' };
            const d1 = finitePt(p1) ? [p1[0] - p0[0], p1[1] - p0[1]] : [0, 0];
            const d2 = finitePt(p2) ? [p2[0] - p0[0], p2[1] - p0[1]] : [0, 0];
            const u = Math.hypot(d1[0], d1[1]) >= Math.hypot(d2[0], d2[1]) ? d1 : d2;
            if (!restrictLine(u)) return { kind: 'none' };
            continue;
        }
        const p = e.pair;
        if (p === null || p === undefined || p === k || !e.word) return { kind: 'none' };
        if (p < k) continue;
        const G = mapWord(e.word);
        if (!G || !pairHolds(item, k, G)) return { kind: 'none' };
        const o = tilePoint(item, starts[k]);
        const g0 = G(o), gx = G([o[0] + s, o[1]]), gy = G([o[0], o[1] + s]), gxy = G([o[0] + s, o[1] + s]);
        if (!finitePt(g0) || !finitePt(gx) || !finitePt(gy) || !finitePt(gxy)) return { kind: 'none' };
        // Must be affine (rejects nonlinear Möbius maps)
        if (dist(gxy, [gx[0] + gy[0] - g0[0], gx[1] + gy[1] - g0[1]]) > CORNER_TOL*s) return { kind: 'none' };
        const L00 = (gx[0] - g0[0])/s, L01 = (gy[0] - g0[0])/s;
        const L10 = (gx[1] - g0[1])/s, L11 = (gy[1] - g0[1])/s;
        // Must be an isometry (orthogonal linear part)
        const c0 = L00*L00 + L10*L10, c1 = L01*L01 + L11*L11, c01 = L00*L01 + L10*L11;
        if (Math.abs(c0 - 1) > 1.e-3 || Math.abs(c1 - 1) > 1.e-3 || Math.abs(c01) > 1.e-3) return { kind: 'none' };
        // Nullspace of A = L - I: pure translation (rank 0), glide/reflection (rank 1), rotation (rank 2)
        const A00 = L00 - 1, A01 = L01, A10 = L10, A11 = L11 - 1;
        const norm = Math.hypot(A00, A01, A10, A11);
        if (norm <= 1.e-4) continue; // translation: all directions allowed
        const det = A00*A11 - A01*A10;
        if (Math.abs(det) > 1.e-4*norm*norm) return { kind: 'none' }; // rotation: 0D
        const r0 = Math.hypot(A00, A01), r1 = Math.hypot(A10, A11);
        const row = r0 >= r1 ? [A00, A01] : [A10, A11];
        if (!restrictLine([-row[1], row[0]])) return { kind: 'none' };
    }
    return kind === 'line' ? { kind: 'line', dir } : { kind };
}

/**
 * the whole tile translated rigidly by delta [dx, dy] projected onto its
 * allowed continuous symmetry directions (tileTranslationFreedom); null when
 * no rigid translation is allowed
 */
function tileTranslated(item, delta, mapWord){
    const free = tileTranslationFreedom(item, mapWord);
    if (free.kind === 'none') return null;
    let dx = delta[0], dy = delta[1];
    if (free.kind === 'line') {
        const proj = dx*free.dir[0] + dy*free.dir[1];
        dx = proj*free.dir[0];
        dy = proj*free.dir[1];
    }
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
    if (dx === 0 && dy === 0) return item;
    if (item.nodes) {
        const shift = (q) => (q ? [q[0] + dx, q[1] + dy] : null);
        const nodes = item.nodes.map(m => ({ ...m, p: shift(m.p), h1: shift(m.h1), h2: shift(m.h2) }));
        return withNodes(item, nodes);
    }
    const points = item.points.slice();
    for (let i = 0; i + 1 < points.length; i += 2) {
        points[i] += dx;
        points[i + 1] += dy;
    }
    return { ...item, points };
}

/**
 * the item with a vertex x inserted after vertex seg (on the segment seg),
 * its edge's pair following; null on a locked edge. On a curved tile the node
 * goes on the curve at the segment's parameter t (Paths.splitItemSegment,
 * split the geometry's splitter of a curved geodesic side), x unused
 */
function tileInsertedVertex(item, seg, x, mapWord, t = 0.5, split = null){
    const at = tileEdgeOfVertex(item.tile, seg);
    if (!at || item.tile.edges[at.edge].locked) return null;
    const edges = item.tile.edges.map(e => ({ ...e }));
    edges[at.edge].count++;
    if (item.nodes) return tileWithPairFollowing(withNodes({ ...item, tile: { ...item.tile, edges } }, splitItemSegment(item, seg, t, split)), at.edge, mapWord);
    const points = item.points.slice();
    points.splice(2*(seg + 1), 0, x[0], x[1]);
    return tileWithPairFollowing({ ...item, points, tile: { ...item.tile, edges } }, at.edge, mapWord);
}

/** the item with a vertex removed, its edge's pair following; null for a corner or a vertex on a locked edge */
function tileRemovedVertex(item, vertex, mapWord){
    if (tileVertexFixed(item.tile, vertex) || tileVertexCorner(item.tile, vertex)) return null;
    const at = tileEdgeOfVertex(item.tile, vertex);
    const edges = item.tile.edges.map(e => ({ ...e }));
    edges[at.edge].count--;
    if (item.nodes) return tileWithPairFollowing(withNodes({ ...item, tile: { ...item.tile, edges } }, removeNode(item.nodes, vertex)), at.edge, mapWord);
    const points = item.points.slice();
    points.splice(2*vertex, 2);
    return tileWithPairFollowing({ ...item, points, tile: { ...item.tile, edges } }, at.edge, mapWord);
}

// ---------------------------------------------------------------------------
// curved tiles: paths over the same edges
// ---------------------------------------------------------------------------

// how far off the straight line (geodesic) between its corners an inner
// point of an edge may lie for the edge to become its corners alone, as a
// fraction of the corners' distance (in the chart of the first corner)
const STRAIGHT_TOL = 1.e-6;

const copyPoint = q => (q ? [q[0], q[1]] : null);

/** is the item a curved tile: a tile over the nodes of a path */
const isCurvedTile = (item) => !!(item && item.tile && item.nodes);

/** the edge the handle which of node v shapes: h2 the edge going out of the node, h1 the one coming in (at a corner the edge before); -1 for none */
function tileEdgeOfHandle(tile, v, which){
    const at = tileEdgeOfVertex(tile, v);
    if (!at) return -1;
    if (at.index === 0 && which === 'h1') return (at.edge - 1 + tile.edges.length) % tile.edges.length;
    return at.edge;
}

/** may the handle which of node v be out: its edge is not locked */
function tileHandleFree(tile, v, which){
    const k = tileEdgeOfHandle(tile, v, which);
    return k >= 0 && !tile.edges[k].locked;
}

/** the edge segment s (from node s to the next) lies on; -1 for none */
function tileEdgeOfSegment(tile, s){
    const at = tileEdgeOfVertex(tile, s);
    return at ? at.edge : -1;
}

/** the index of corner k (the first node of edge k; corner 0 after the last edge) among n nodes */
function cornerIndex(edges, k, n){
    let v = 0;
    for (let j = 0; j < k; j++) v += edges[j].count;
    return v % n;
}

// the image of a segment under a map that takes a cubic onto no cubic: so
// many samples of it, so many passes of the fit
const FIT_SAMPLES = 32;
const FIT_PASSES = 12;

const pAdd = (a, b) => [a[0] + b[0], a[1] + b[1]];
const pSub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const pMul = (a, s) => [a[0]*s, a[1]*s];

/** the point of the cubic cp at t */
function cubicAt(cp, t){
    const u = 1 - t, a = u*u*u, b = 3*u*u*t, c = 3*u*t*t, d = t*t*t;
    return [a*cp[0][0] + b*cp[1][0] + c*cp[2][0] + d*cp[3][0], a*cp[0][1] + b*cp[1][1] + c*cp[2][1] + d*cp[3][1]];
}

/** the tangent vector v at p carried by the map (its derivative there, by central differences over step) */
function tangentImage(map, p, v, step){
    const L = Math.hypot(v[0], v[1]);
    if (!(L > 0)) return [0, 0];
    const u = [v[0]/L*step, v[1]/L*step];
    return pMul(pSub(map(pAdd(p, u)), map(pSub(p, u))), L/(2*step));
}

/**
 * the cubic [Q0, Q0 + a*T0, Q3 + b*T3, Q3] nearest the points Q (least
 * squares in a and b, the parameters of the points found again on the fit
 * by Newton's steps between the passes), from the parameters t;
 * {cp, err}: err the farthest a point lies from its place on the cubic; null
 * when the fit fails or turns a handle back
 */
function fitLengths(Q0, T0, Q3, T3, Q, t){
    t = t.slice();
    let cp = null;
    for (let pass = 0; pass < FIT_PASSES; pass++) {
        let A11 = 0, A12 = 0, A22 = 0, r1 = 0, r2 = 0;
        for (let i = 0; i < Q.length; i++) {
            const s = t[i], u = 1 - s;
            const f1 = pMul(T0, 3*u*u*s), f2 = pMul(T3, 3*u*s*s);
            const r = pSub(Q[i], pAdd(pMul(Q0, u*u*u + 3*u*u*s), pMul(Q3, s*s*s + 3*u*s*s)));
            A11 += f1[0]*f1[0] + f1[1]*f1[1]; A12 += f1[0]*f2[0] + f1[1]*f2[1]; A22 += f2[0]*f2[0] + f2[1]*f2[1];
            r1 += f1[0]*r[0] + f1[1]*r[1]; r2 += f2[0]*r[0] + f2[1]*r[1];
        }
        const det = A11*A22 - A12*A12;
        if (!(Math.abs(det) > 1.e-14*A11*A22)) return null;
        const a = (r1*A22 - r2*A12)/det, b = (A11*r2 - A12*r1)/det;
        if (!(a > 0 && b > 0)) return null;
        cp = [Q0, pAdd(Q0, pMul(T0, a)), pAdd(Q3, pMul(T3, b)), Q3];
        newtonParameters(cp, Q, t);
    }
    return { cp, err: fitError(cp, Q, t) };
}

/** the parameters t of the points Q moved to their nearest places on the cubic cp (a few Newton steps each) */
function newtonParameters(cp, Q, t){
    const d1 = [pMul(pSub(cp[1], cp[0]), 3), pMul(pSub(cp[2], cp[1]), 3), pMul(pSub(cp[3], cp[2]), 3)];
    const d2 = [pMul(pSub(d1[1], d1[0]), 2), pMul(pSub(d1[2], d1[1]), 2)];
    for (let i = 0; i < Q.length; i++) {
        let s = t[i];
        for (let it = 0; it < 3; it++) {
            const u = 1 - s;
            const r = pSub(cubicAt(cp, s), Q[i]);
            const D1 = pAdd(pAdd(pMul(d1[0], u*u), pMul(d1[1], 2*u*s)), pMul(d1[2], s*s));
            const D2 = pAdd(pMul(d2[0], u), pMul(d2[1], s));
            const den = D1[0]*D1[0] + D1[1]*D1[1] + r[0]*D2[0] + r[1]*D2[1];
            if (!(Math.abs(den) > 0)) break;
            s = Math.min(1, Math.max(0, s - (r[0]*D1[0] + r[1]*D1[1])/den));
        }
        t[i] = s;
    }
}

/** the farthest the points Q lie from the cubic at their parameters t */
function fitError(cp, Q, t){
    let err = 0;
    for (let i = 0; i < Q.length; i++) err = Math.max(err, dist(cubicAt(cp, t[i]), Q[i]));
    return err;
}

/**
 * the image of the cubic cp = [P0, C1, C2, P3] (a retracted handle at its
 * node: a third of the way to the other end) under a map that takes it onto
 * no cubic (a Möbius map): the cubic through the images of its ends that
 * leaves them along the images of its end tangents (a conformal map keeps a
 * smooth node smooth), its handle lengths fitted to the image (least
 * squares, the samples' parameters started from the chord lengths along the
 * image and from the cubic's own; the better fit, or the lengths the map's
 * derivative gives where both fail)
 */
function imageSegment(map, cp){
    const [P0, C1, C2, P3] = cp;
    const Q0 = map(P0), Q3 = map(P3);
    const chord = pSub(P3, P0), L = Math.hypot(chord[0], chord[1]);
    if (!(L > 0)) return [Q0, C1 ? map(C1) : Q0, C2 ? map(C2) : Q3, Q3];
    const h0 = (C1 && dist(C1, P0) > 0) ? pSub(C1, P0) : pMul(chord, 1/3);
    const h3 = (C2 && dist(C2, P3) > 0) ? pSub(C2, P3) : pMul(chord, -1/3);
    const step = 1.e-5*L;
    const T0 = tangentImage(map, P0, h0, step), T3 = tangentImage(map, P3, h3, step);
    const src = [P0, C1 || P0, C2 || P3, P3];
    const Q = [], own = [];
    for (let i = 1; i < FIT_SAMPLES; i++) { own.push(i/FIT_SAMPLES); Q.push(map(cubicAt(src, i/FIT_SAMPLES))); }
    // the parameters by the chord lengths along the image
    const along = [0];
    let prev = Q0;
    for (const q of [...Q, Q3]) { along.push(along[along.length - 1] + dist(prev, q)); prev = q; }
    const total = along[along.length - 1];
    const byChord = total > 0 ? along.slice(1, -1).map(s => s/total) : own;
    // the derivative's lengths, to compare
    const plain = [Q0, pAdd(Q0, T0), pAdd(Q3, T3), Q3];
    const tp = own.slice();
    newtonParameters(plain, Q, tp);
    let best = { cp: plain, err: fitError(plain, Q, tp) };
    for (const t of [byChord, own]) {
        const f = fitLengths(Q0, T0, Q3, T3, Q, t);
        if (f && f.err < best.err) best = f;
    }
    return best.cp;
}

/**
 * the curved tile with the pair of edge k following it: the pair's inner
 * nodes the images of k's (in reverse order, h1 and h2 swapped, when the
 * pairing reverses), handles included, and the handles of the pair at its
 * corners the images of k's handles at its corners; the corners stay. Under
 * a map marked fitImage (a Kleinian group's) each segment of the pair is
 * the cubic fitted to the image of k's (imageSegment), and an auto node of
 * the pair smooth (its handles are the fit's, not its neighbours')
 */
function curvedWithPairFollowing(item, k, mapWord){
    const tile = item.tile, e = tile.edges[k];
    const starts = edgeStarts(tile), n = item.nodes.length;
    const at = v => item.nodes[v % n];
    const map = mapWord(e.word);
    const image = q => (q ? map(q) : null);
    // Non-Euclidean Möbius maps preserve geodesic cubics via direct point mapping
    // of their handles, but do NOT preserve plain Euclidean cubics (!item.geodesic):
    // fit the paired segment via tangent Jacobian + least squares and mark it fitted.
    const fit = !!map.fitImage && !item.geodesic;
    let inner = [], out, into;
    if (fit) {
        // the nodes of edge k, corner to corner, and their images, the handles the fits'
        const src = [];
        for (let v = starts[k]; v <= starts[k + 1]; v++) src.push(at(v));
        const imgs = src.map(a => {
            const { auto, ...rest } = a;
            return { ...rest, ...(auto ? { smooth: true } : {}), p: map(a.p), h1: null, h2: null };
        });
        for (let i = 0; i + 1 < src.length; i++) {
            const cp = imageSegment(map, [src[i].p, src[i].h2, src[i + 1].h1, src[i + 1].p]);
            imgs[i].h2 = cp[1];
            imgs[i + 1].h1 = cp[2];
        }
        inner = imgs.slice(1, -1);
        out = imgs[0].h2;
        into = imgs[imgs.length - 1].h1;
    } else {
        for (let v = starts[k] + 1; v < starts[k + 1]; v++) {
            const a = at(v);
            inner.push({ ...a, p: map(a.p), h1: image(a.h1), h2: image(a.h2) });
        }
        // the handles leaving the pair's first corner and entering its last
        out = image(at(starts[k]).h2);
        into = image(at(starts[k + 1]).h1);
    }
    if (e.reversed) {
        inner = inner.reverse().map(a => ({ ...a, h1: a.h2, h2: a.h1 }));
        [out, into] = [into, out];
    }
    const nodes = [];
    const edges = tile.edges.map(x => ({ ...x }));
    // a fitted pair is drawn as the exact image of edge k (tileOutline)
    delete edges[k].fitted;
    if (fit) edges[e.pair].fitted = true;
    else delete edges[e.pair].fitted;
    for (let j = 0; j < tile.edges.length; j++) {
        nodes.push({ ...at(starts[j]) });
        if (j === e.pair) {
            nodes.push(...inner);
            edges[j].count = inner.length + 1;
        } else {
            for (let v = starts[j] + 1; v < starts[j + 1]; v++) nodes.push(at(v));
        }
    }
    const first = cornerIndex(edges, e.pair, nodes.length), last = cornerIndex(edges, e.pair + 1, nodes.length);
    nodes[first] = { ...nodes[first], h2: out };
    nodes[last] = { ...nodes[last], h1: into };
    return withNodes({ ...item, tile: { ...tile, edges } }, nodes);
}

/** a curved tile with edge k's inner nodes replaced (nodes, or [x, y] points as nodes without handles) and its handles at its corners ends {h2, h1}, its pair following */
function curvedReplacedEdge(item, k, inner, mapWord, ends){
    const tile = item.tile;
    const starts = edgeStarts(tile), n = item.nodes.length;
    const fresh = inner.map(q => Array.isArray(q) ? { p: [q[0], q[1]], h1: null, h2: null }
                                                 : { ...q, p: copyPoint(q.p), h1: copyPoint(q.h1), h2: copyPoint(q.h2) });
    const nodes = [];
    const edges = tile.edges.map(x => ({ ...x }));
    for (let j = 0; j < tile.edges.length; j++) {
        nodes.push({ ...item.nodes[starts[j] % n] });
        if (j === k) {
            nodes.push(...fresh);
            edges[j].count = fresh.length + 1;
        } else {
            for (let v = starts[j] + 1; v < starts[j + 1]; v++) nodes.push(item.nodes[v % n]);
        }
    }
    const first = cornerIndex(edges, k, nodes.length), last = cornerIndex(edges, k + 1, nodes.length);
    nodes[first] = { ...nodes[first], h2: copyPoint(ends && ends.h2) };
    nodes[last] = { ...nodes[last], h1: copyPoint(ends && ends.h1) };
    return tileWithPairFollowing(withNodes({ ...item, tile: { ...tile, edges } }, nodes), k, mapWord);
}

/**
 * a curved tile with its nodes replaced by nodes edited in place (as many,
 * the node tool's edits of handles, segments and the kind of a node): the
 * pairs of the edges that changed follow them, the edge `prefer` last (when
 * an edge and its pair both changed, the one followed last is kept); null
 * when the edit would move a corner or make it smooth, or give a locked edge
 * a handle
 */
function tileWithNodes(item, nodes, mapWord, prefer = -1){
    const tile = item.tile;
    if (!item.nodes || nodes.length !== item.nodes.length) return null;
    const same = (a, b) => (!a && !b) || (!!a && !!b && a[0] === b[0] && a[1] === b[1]);
    const nextNodes = nodes.map(q => ({ ...q }));
    const changed = new Set();
    const arcMirrors = new Map();
    const handledCorners = new Set();
    const ext = tileExtent(item);
    for (let v = 0; v < nodes.length; v++) {
        const m = nodes[v], o = item.nodes[v];
        const at = tileEdgeOfVertex(tile, v);
        if (!at) return null;
        if (at.index === 0 && (m.smooth || nodeType(m) !== 'corner')) return null;
        if (!same(m.p, o.p)) {
            if (at.index === 0 && handledCorners.has(at.edge)) {
                const want = nextNodes[v].p;
                if (!finitePt(m.p) || dist(m.p, want) > CORNER_TOL*Math.max(1.e-3, ext, dist(m.p, o.p))) return null;
            } else if (tileVertexFixed(item, v, mapWord)) {
                return null;
            } else if (at.index === 0) {
                const info = tileCornerKind(item, at.edge, mapWord);
                if (info.kind === 'fixed' || !finitePt(m.p)) return null;
                if (info.kind === 'slide' || info.kind === 'pairedSlide') {
                    const mEdge = info.mirror ?? info.edge;
                    const M = info.mirrorGeom || (mEdge !== null && mEdge !== undefined ? mirrorOf(item, tile, mEdge, mapWord, info.kind === 'slide') : null);
                    if (!M) return null;
                    const proj = M.project(m.p);
                    if (!finitePt(proj) || dist(m.p, proj) > CORNER_TOL*Math.max(1.e-3, ext, dist(m.p, o.p))) return null;
                    if (M.kind === 'circle' && mEdge !== null && mEdge !== undefined && tile.edges[mEdge].locked) arcMirrors.set(mEdge, M);
                }
                let follows = false;
                for (const f of (info.followers || [])) {
                    if (!f.map) continue;
                    const oldQ = item.nodes[f.vertex].p;
                    const s = Math.max(1.e-3, ext, dist(o.p, oldQ));
                    const q = f.map(m.p);
                    if (!finitePt(q) || dist(q, oldQ) > 1.e4*s) return null;
                    for (const fm of (f.mirrors || [])) {
                        const rq = fm.geom.reflect(q);
                        if (!finitePt(rq) || dist(rq, q) > CORNER_TOL*Math.max(s, dist(q, oldQ))) return null;
                        if (fm.geom.kind === 'circle') arcMirrors.set(fm.edge, fm.geom);
                    }
                    const pm = nextNodes[f.vertex];
                    if (dist(pm.p, q) > CORNER_TOL*Math.max(1.e-3, ext, dist(m.p, o.p))) {
                        const dx = q[0] - pm.p[0], dy = q[1] - pm.p[1];
                        nextNodes[f.vertex] = { ...pm, p: q, h1: pm.h1 ? [pm.h1[0] + dx, pm.h1[1] + dy] : null, h2: pm.h2 ? [pm.h2[0] + dx, pm.h2[1] + dy] : null };
                    }
                    handledCorners.add(f.corner);
                    follows = true;
                }
                handledCorners.add(at.edge);
                if (follows) {
                    for (const master of affectedPairMasters(tile, info.orbit, at.edge, prefer)) changed.add(master);
                }
            } else {
                changed.add(at.edge);
            }
        } else if (nodeType(m) !== nodeType(o)) {
            changed.add(at.edge);
        }
        for (const which of ['h1', 'h2']) {
            if (same(m[which], o[which])) continue;
            const k = tileEdgeOfHandle(tile, v, which);
            if (m[which] && tile.edges[k].locked) return null;
            changed.add(k);
        }
    }
    let out = withNodes(item, nextNodes);
    for (const [edgeIdx, mirror] of arcMirrors) {
        out = updateMirrorArc(out, edgeIdx, mirror, item);
        if (!out) return null;
    }
    for (const k of changed) if (k !== prefer) out = tileWithPairFollowing(out, k, mapWord);
    if (changed.has(prefer)) out = tileWithPairFollowing(out, prefer, mapWord);
    return out;
}

/**
 * a tile as a curved tile: its points the nodes, without handles; an edge
 * whose inner points lie on the straight line between its corners (with a
 * chart, the geodesic: straight in the chart of its first corner) its two
 * corners alone, so that a domain's arc becomes the exact geodesic side;
 * geodesic: a geodesic path (in the hyperbolic plane and on the sphere,
 * where the generators map its sides onto their pairs exactly). The pairs
 * then the images of the lower-indexed edges again. A curved tile stays as
 * it is. keepNodes: every point a node, no edge made its corners alone (the
 * nodes keep the indices of the points)
 */
function curvedTile(item, mapWord, geodesic = false, chart = null, keepNodes = false){
    if (!item.tile || item.nodes) return item;
    const tile = item.tile, starts = edgeStarts(tile), n = item.points.length/2;
    const pt = v => [item.points[2*(v % n)], item.points[2*(v % n) + 1]];
    const isStraightSpan = (v0, v1) => {
        const a = pt(v0);
        const c = chart ? chart(a) : { to: q => [q[0] - a[0], q[1] - a[1]] };
        const b = c.to(pt(v1)), L = Math.hypot(b[0], b[1]);
        if (!Number.isFinite(L) || !(L > 0) || (geodesic && L > 1.e6)) return false;
        for (let v = v0 + 1; v < v1; v++) {
            const q = c.to(pt(v));
            const across = Math.abs(b[0]*q[1] - b[1]*q[0])/L, along = (b[0]*q[0] + b[1]*q[1])/L;
            if (!(across <= STRAIGHT_TOL*L) || along < -STRAIGHT_TOL*L || along > (1 + STRAIGHT_TOL)*L) return false;
        }
        return true;
    };
    const nodes = [];
    const edges = tile.edges.map(e => ({ ...e }));
    for (let k = 0; k < tile.edges.length; k++) {
        const v0 = starts[k], v1 = starts[k + 1];
        nodes.push({ p: pt(v0), h1: null, h2: null });
        if (!keepNodes && isStraightSpan(v0, v1)) { edges[k].count = 1; continue; }
        if (!keepNodes && geodesic && v1 - v0 >= 2) {
            const vm = (v0 + v1) >> 1;
            if (isStraightSpan(v0, vm) && isStraightSpan(vm, v1)) {
                nodes.push({ p: pt(vm), h1: null, h2: null });
                edges[k].count = 2;
                continue;
            }
        }
        for (let v = v0 + 1; v < v1; v++) nodes.push({ p: pt(v), h1: null, h2: null });
    }
    const base = { ...item, tile: { ...tile, edges } };
    if (geodesic) base.geodesic = true;
    let out = withNodes(base, nodes);
    edges.forEach((e, k) => { if (e.pair !== null && e.pair !== undefined && e.pair > k) out = tileWithPairFollowing(out, k, mapWord); });
    return out;
}

/**
 * a curved tile as a tile of points: its outline flattened as it is drawn
 * (a geodesic tile's along the geometry's curves), each edge over the
 * points of its segments; the pairs the images of the lower-indexed edges
 * again, point by point. A tile of points stays as it is
 */
function polylineTile(item, mapWord){
    if (!isCurvedTile(item)) return item;
    const tile = item.tile;
    const flat = flattenItem(item);
    // (no pair of points is a fit)
    const edges = tile.edges.map(({ fitted, ...e }) => ({ ...e, count: 0 }));
    for (const piece of flat.pieces) {
        const k = piece.seg >= 0 ? tileEdgeOfSegment(tile, piece.seg) : -1;
        if (k < 0) return item;
        edges[k].count++;
    }
    let out = { ...item, type: 'polyline', points: flat.points.slice(), tile: { ...tile, edges } };
    delete out.nodes;
    delete out.outline;
    delete out.geodesic;
    edges.forEach((e, k) => { if (e.pair !== null && e.pair !== undefined && e.pair > k) out = tileWithPairFollowing(out, k, mapWord); });
    return out;
}

/** the item without its pairing: a plain outline */
function releasedTile(item){
    if (!item.tile) return item;
    const { tile, ...plain } = item;
    return plain;
}

// ---------------------------------------------------------------------------
// the domain's sides as point sequences (pattern coordinates)
// ---------------------------------------------------------------------------

const TWO_PI = 2*Math.PI;
const wrapAngle = t => ((t % TWO_PI) + TWO_PI) % TWO_PI;
const angleOn = (side, p) => Math.atan2(p[1] - side.v[1], p[0] - side.v[0]);

/** the arc of a circle side from a to b passing mid: {ta, d} start angle and signed sweep */
function arcSweep(side, a, b, mid){
    const ta = angleOn(side, a);
    let d = wrapAngle(angleOn(side, b) - ta);
    if (wrapAngle(angleOn(side, mid) - ta) > d) d -= TWO_PI;
    return { ta, d };
}

/** points along an arc of a circle side, the ends exactly a and b */
function arcPoints(side, ta, d, segments, a, b){
    const [cx, cy, , r] = side.v;
    const R = Math.abs(r);
    const out = [a[0], a[1]];
    for (let i = 1; i < segments; i++) { const t = ta + d*i/segments; out.push(cx + R*Math.cos(t), cy + R*Math.sin(t)); }
    out.push(b[0], b[1]);
    return out;
}

/** points along a line side from a to b */
function linePoints(a, b, segments){
    const out = [];
    for (let i = 0; i <= segments; i++) { const t = i/segments; out.push(a[0] + (b[0] - a[0])*t, a[1] + (b[1] - a[1])*t); }
    return out;
}

/** the points of a side from corner a to corner b, along the arc through mid for a circle side */
function sidePoints(side, a, b, mid, segments){
    if (side.type !== SPLANE_SPHERE) return linePoints(a, b, segments);
    const { ta, d } = arcSweep(side, a, b, mid);
    return arcPoints(side, ta, d, segments, a, b);
}

// the most of a turn one cubic of a side's arc stands for (its error then
// 2.7e-4 of the radius at most), and the most cubics a side gets
const ARC_PIECE = Math.PI/2;
const ARC_PIECES_MOST = 8;

/** a side from corner a to corner b: {arc: {c, R, d}} along the arc through mid for a circle side (d its signed sweep), else {} */
function sideCourse(side, a, b, mid){
    if (side.type !== SPLANE_SPHERE) return {};
    const { d } = arcSweep(side, a, b, mid);
    return { arc: { c: [side.v[0], side.v[1]], R: Math.abs(side.v[3]), d } };
}

/** the turns of the pieces between the points q along the side's arc (each the way the arc goes); [] for a line */
function pieceTurns(course, q){
    if (!course.arc) return [];
    const { c, d } = course.arc;
    const ang = p => Math.atan2(p[1] - c[1], p[0] - c[0]);
    const out = [];
    for (let i = 0; i + 1 < q.length; i++) {
        const t = wrapAngle(ang(q[i + 1]) - ang(q[i]));
        out.push(d >= 0 ? t : t - TWO_PI);
    }
    return out;
}

/** points from corner a to corner b dividing the side in n equal pieces (of its arc's turn, or of its length) */
function sideDivision(course, a, b, n){
    if (!course.arc) return Array.from({ length: n + 1 }, (_, i) => (i === 0 ? a : i === n ? b : [a[0] + (b[0] - a[0])*i/n, a[1] + (b[1] - a[1])*i/n]));
    const { c, R, d } = course.arc;
    const ta = Math.atan2(a[1] - c[1], a[0] - c[0]);
    return Array.from({ length: n + 1 }, (_, i) => (i === 0 ? a : i === n ? b : [c[0] + R*Math.cos(ta + d*i/n), c[1] + R*Math.sin(ta + d*i/n)]));
}

/**
 * the nodes of a side through the points q (corner to corner, in its
 * order): on an arc each piece the cubic of its turn (its handles along the
 * circle's tangents, 4/3 tan(turn/4) of the radius long), the inner nodes
 * smooth; on a line no handles
 */
function sideNodes(course, q){
    const nodes = q.map(p => ({ p: [p[0], p[1]], h1: null, h2: null }));
    if (!course.arc) return nodes;
    const { c, R } = course.arc;
    const turns = pieceTurns(course, q);
    const tangent = p => { const a = Math.atan2(p[1] - c[1], p[0] - c[0]); return [-Math.sin(a), Math.cos(a)]; };
    for (let i = 0; i < turns.length; i++) {
        const k = 4/3*Math.tan(turns[i]/4)*R;
        nodes[i].h2 = pAdd(q[i], pMul(tangent(q[i]), k));
        nodes[i + 1].h1 = pSub(q[i + 1], pMul(tangent(q[i + 1]), k));
    }
    for (let i = 1; i + 1 < nodes.length; i++) nodes[i].smooth = true;
    return nodes;
}

/** how many cubics the side gets: one for each quarter turn of its arc (at least one) */
const piecesOf = (course) => (course.arc ? Math.max(1, Math.ceil(Math.abs(course.arc.d)/ARC_PIECE - 1.e-9)) : 1);

// ---------------------------------------------------------------------------
// the group's words
// ---------------------------------------------------------------------------

/**
 * the map of a word of the group's generators (a single generator name or a
 * left-to-right product of single-letter generator names and uppercase inverses),
 * in the group's coordinates; null for an unknown word
 */
function wordMap(group, word){
    if (!group || !word) return null;
    const names = group.getGenNames ? group.getGenNames() : group.genNames;
    const i = names ? names.indexOf(word) : -1;
    let ref = (i >= 0 && group.transforms) ? group.transforms[i] : (group.genMap ? group.genMap[word] : null);
    if (!ref && word.length > 1) {
        const rev = group.revTransforms || (group.getReverseTransforms ? group.getReverseTransforms() : null);
        const combined = [];
        for (let k = 0; k < word.length; k++) {
            const ch = word[k];
            let step = null;
            const idx = names ? names.indexOf(ch) : -1;
            if (idx >= 0 && group.transforms && group.transforms[idx]) {
                step = group.transforms[idx];
            } else if (group.genMap && group.genMap[ch]) {
                step = group.genMap[ch];
            } else if (rev && names) {
                const lower = ch.toLowerCase();
                const rIdx = (ch !== lower) ? names.indexOf(lower) : -1;
                if (rIdx >= 0 && rev[rIdx]) step = rev[rIdx];
            }
            if (!step) return null;
            for (let j = 0; j < step.length; j++) combined.push(step[j]);
        }
        ref = combined;
    }
    if (!ref) return null;
    const t = new ITransform(ref.slice(), word);
    return p => applyTransform(t, p);
}

const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

/**
 * the point folded by the group into the region inside all the sides of
 * its domain; null when the fold does not get there (a point of the limit
 * set, or one too far out)
 */
function foldedPoint(group, p){
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
    const f = foldHome(group, p);
    return (f.inDomain && Number.isFinite(f.pnt[0]) && Number.isFinite(f.pnt[1])) ? f.pnt : null;
}

/**
 * the tile of the group's fundamental domain: the domain's polygon with its
 * sides paired by the generators (a side on a mirror locked, a side a half
 * turn maps onto itself split at the turn's centre), each paired side
 * derived from its partner so that they fit exactly.
 *
 * The sides bound a polygon in every component of the plane the group
 * tiles: a bent (Kleinian) group has two, of different shapes, and a group
 * of the hyperbolic plane has its domain and the mirror image of it beyond
 * the absolute. The tile is that of the maker's domain: of a Dirichlet
 * domain the polygon that holds its base (the points nearer the base than
 * its images: the other polygons are only what the same sides bound
 * elsewhere), wherever the base is, beyond the absolute too; of any other
 * domain the polygon inside the absolute the maker gives (Group.absolute),
 * or of the model the sides fit. A point (at, pattern coordinates: where
 * the pointer is) asks for the tile whose copies cover it: the polygon the
 * group folds the point into. Where a point's polygon is none (the limit
 * set; a region that reaches infinity, as the mirror image of a domain
 * about the centre of its disk does), the next rule tells: without the
 * pointer's the base's, without the base's the one inside the absolute.
 *
 * group: in pattern coordinates; fromPattern: {map(x, y)} to world
 * coordinates (a similarity); style: the item's style. Returns the item, or
 * null when the domain has no polygon. curves: the tile a curved tile of
 * cubics (a Kleinian group's, whose sides are circle arcs): an arc a cubic
 * for each quarter turn of it at most, a line one straight segment, the
 * pair's nodes the images of the edge's, its handles those of its own
 * circle there (where an edge is a line and its pair an arc, the line is
 * divided as the arc needs)
 */
/**
 * Cap an unbounded Euclidean parallel-strip fundamental domain (such as a frieze
 * group's strip between two opposite parallel walls) with two symmetric planes
 * perpendicular to the strip, returning the extended side list whose trailing
 * entries (>= fd.length) are free strip borders. Returns null if fd is not a
 * Euclidean parallel strip.
 */
function cappedStripDomain(fd, elements, centres, stripHeight = null){
    if (!fd || fd.length < 2 || !fd.every(sp => sp.type === SPLANE_PLANE)) return null;
    let wallA = -1, wallB = -1, width = 0;
    for (let i = 0; i < fd.length && wallA < 0; i++) {
        const [ax, ay, , ad] = fd[i].v;
        for (let j = i + 1; j < fd.length; j++) {
            const [bx, by, , bd] = fd[j].v;
            if (ax*bx + ay*by < -1 + 1.e-6 && ad + bd > 1.e-6) {
                wallA = i; wallB = j; width = ad + bd; break;
            }
        }
    }
    if (wallA < 0) return null;
    const [nx, ny] = fd[wallA].v;
    const ux = -ny, uy = nx;              // unit vector along the strip's open direction
    // strip centre along u: perpendicular mirror wall if present, else average of
    // half-turn centres, else glide axis (so a translated/rotated frieze stays centered)
    let c0 = 0, hasPerp = false;
    for (let i = 0; i < fd.length; i++) {
        if (i === wallA || i === wallB) continue;
        const [px, py, , pd] = fd[i].v;
        const dot = px*ux + py*uy;
        if (Math.abs(dot) > 1 - 1.e-6) { c0 = dot * pd; hasPerp = true; break; }
    }
    if (!hasPerp && centres.length) {
        c0 = centres.reduce((s, p) => s + p[0]*ux + p[1]*uy, 0) / centres.length;
    } else if (!hasPerp) {
        for (const e of elements) {
            if (e.kind !== 'glide' || !e.axis || e.axis.type !== SPLANE_PLANE) continue;
            const [gx, gy, , gd] = e.axis.v;
            const dot = gx*ux + gy*uy;
            if (Math.abs(dot) > 1 - 1.e-6) { c0 = dot * gd; break; }
        }
    }
    // translation period: width when the two parallel walls pair with each other, else 2*width
    const pairedParallel = elements.some(e =>
        (e.sides[0] === wallA && e.sides[1] === wallB) ||
        (e.sides[0] === wallB && e.sides[1] === wallA));
    const h = (stripHeight && stripHeight > 0) ? stripHeight : 0.5 * (pairedParallel ? width : 2*width);
    return fd.concat([
        iPlane([ ux,  uy, 0,  c0 + h]),
        iPlane([-ux, -uy, 0, -c0 + h]),
    ]);
}

/**
 * Cap an unbounded Euclidean wedge (dihedral *nn or cyclic nn rosette) or
 * half-plane (cyclic 22 or single-mirror reflection) fundamental domain with
 * synthetic open boundary plane(s) at distance capRadius (default 1), returning
 * the extended side list whose trailing entries (>= fd.length) are free borders.
 * Returns null if the group is not Euclidean or fd is not a wedge/half-plane.
 */
function cappedWedgeDomain(group, fd, centres, capRadius = null){
    if (!fd || fd.length < 1 || !fd.every(sp => sp.type === SPLANE_PLANE)) return null;
    if (!group.transforms.every(ref => ref.every(sp => sp && sp.type === SPLANE_PLANE))) return null;
    const unique = [];
    for (const sp of fd) {
        const [nx, ny, , d] = sp.v;
        if (!unique.some(q => q.v[0]*nx + q.v[1]*ny > 1 - 1.e-6 && Math.abs(q.v[3] - d) < 1.e-6)) unique.push(sp);
    }
    const R = (capRadius && capRadius > 0) ? capRadius : 1;
    if (unique.length === 1) {
        if (fd.length > 1 && !centres.length) return null;
        const [nx, ny, , d] = unique[0].v;
        let ox = nx*d, oy = ny*d;
        if (centres.length) {
            const cx = centres.reduce((s, p) => s + p[0], 0)/centres.length;
            const cy = centres.reduce((s, p) => s + p[1], 0)/centres.length;
            const off = nx*cx + ny*cy - d;
            ox = cx - off*nx; oy = cy - off*ny;
        }
        const ux = -ny, uy = nx;
        return fd.concat([
            iPlane([-nx, -ny, 0, -(nx*ox + ny*oy) + R]),
            iPlane([ ux,  uy, 0,  (ux*ox + uy*oy) + R]),
            iPlane([-ux, -uy, 0, -(ux*ox + uy*oy) + R]),
        ]);
    }
    if (unique.length === 2 && fd.length === 2) {
        const [n0x, n0y, , d0] = unique[0].v;
        const [n1x, n1y, , d1] = unique[1].v;
        const det = n0x*n1y - n0y*n1x;
        if (Math.abs(det) <= 1.e-6) return null;
        const ox = (d0*n1y - d1*n0y)/det, oy = (n0x*d1 - n1x*d0)/det;
        let r0x = -n0y, r0y = n0x;
        if (n1x*r0x + n1y*r0y > 0) { r0x = -r0x; r0y = -r0y; }
        let r1x = -n1y, r1y = n1x;
        if (n0x*r1x + n0y*r1y > 0) { r1x = -r1x; r1y = -r1y; }
        const bx = r0x + r1x, by = r0y + r1y, bLen = Math.hypot(bx, by);
        if (bLen <= 1.e-6) return null;
        const ux = bx/bLen, uy = by/bLen;
        const cosHalf = ux*r0x + uy*r0y;
        return fd.concat([iPlane([ux, uy, 0, ux*ox + uy*oy + R*cosHalf])]);
    }
    return null;
}

function tileFromDomain(group, fromPattern, style, at = null, curves = false, opt = null){
    if (!group || !group.getFundDomain || !group.getGenNames || !group.transforms) return null;
    const fd = group.getFundDomain();
    const names = group.getGenNames();
    const elements = generatorElements({ group });
    // the centre of a half turn on a side splits the side in two edges: the centre
    // in the domain, and for the polygon beyond the absolute the one there
    const centres = [];
    for (const e of elements) {
        if (e.kind !== 'cone') continue;
        if (e.center) centres.push(e.center);
        for (const p of (e.isometry && e.isometry.mirrorFixedPoints) || []) centres.push(p);
    }
    const held = at ? foldedPoint(group, at) : null;
    // a Dirichlet domain's base, and the absolute of the model the group was built in
    // (the group's own, or that of the group a Dirichlet domain was made from)
    const base = groupDomainBase(group);
    const absolute = groupModelAbsolute(group);
    // an orbifold's sides sharing one splane, each along its stretch
    const walls = groupWalls(group);
    let sidePool = fd;
    let poly = (held && domainPolygon(fd, { corners: centres, absolute, at: held, walls }))
            || (base && domainPolygon(fd, { corners: centres, absolute, at: base, walls }))
            || domainPolygon(fd, { corners: centres, absolute, walls });
    if (!poly) {
        const capped = cappedStripDomain(fd, elements, centres, opt && opt.stripHeight)
                    || cappedWedgeDomain(group, fd, centres, opt && opt.capRadius);
        if (capped) {
            sidePool = capped;
            const cappedWalls = walls ? walls.concat(capped.slice(fd.length).map(sp => [sp])) : null;
            poly = domainPolygon(capped, { corners: centres, absolute, walls: cappedWalls });
        }
    }
    if (!poly) return null;
    const n = poly.sides.length;
    const edgesOfSide = new Map();
    poly.sides.forEach((s, k) => { if (!edgesOfSide.has(s.side)) edgesOfSide.set(s.side, []); edgesOfSide.get(s.side).push(k); });

    // what pairs each edge of the polygon: the edge its word (the generator
    // of the side it maps onto, its inverse the generator of this one) maps
    // it onto; the two halves of a side split by a half turn each other;
    // mirror sides record their reflection generator word so cutoff corners
    // along a mirror keep its exact line even if the edge collapses
    const pairing = new Array(n).fill(null);
    const mirrorOfSide = new Map();
    for (const e of elements) {
        const [from, to] = e.sides;
        if (e.kind === 'mirror' && from === to && names[from]) mirrorOfSide.set(from, names[from]);
        const kf = edgesOfSide.get(from) || [], kt = edgesOfSide.get(to) || [];
        if (from === to && kf.length === 2 && e.kind === 'cone') {
            pairing[kf[0]] = { pair: kf[1], word: names[to] };
            pairing[kf[1]] = { pair: kf[0], word: names[to] };
        } else if (from !== to && kf.length === 1 && kt.length === 1) {
            pairing[kf[0]] = { pair: kt[0], word: names[to] };
            pairing[kt[0]] = { pair: kf[0], word: names[from] };
        }
    }

    // the edges, with their points in pattern coordinates: a mirror side is fixed
    // (locked), a synthetic cap border (>= fd.length) is free and unpaired
    const edges = [];        // {points (corners included), pair, word, reversed, locked}
    for (let k = 0; k < n; k++) {
        const s = poly.sides[k], p = pairing[k];
        const side = sidePool[s.side];
        const partnerSide = p ? sidePool[poly.sides[p.pair].side] : null;
        const curved = side.type === SPLANE_SPHERE || (partnerSide && partnerSide.type === SPLANE_SPHERE);
        const points = sidePoints(side, poly.corners[s.from], poly.corners[s.to], poly.mids[k], curved ? ARC_SEGMENTS : 1);
        const course = sideCourse(side, poly.corners[s.from], poly.corners[s.to], poly.mids[k]);
        if (p) edges.push({ points, course, pair: p.pair, word: p.word, reversed: true, locked: false });
        else edges.push({ points, course, pair: null, word: s.side < fd.length ? (mirrorOfSide.get(s.side) || null) : null, reversed: false, locked: s.side < fd.length });
    }

    // Refine Euclidean half-turn sides whose 2-fold centre sits off the side midpoint
    // (such as 2222 rectangle with c != 0): the longer half touches a second cell across
    // another half-turn centre, so split it into two additional paired half-edges
    const refineOffCentreHalfTurns = () => {
        if (!group.toFundDomain) return;
        for (let guard = 0; guard < edges.length; guard++) {
            let split = false;
            for (let k = 0; k < edges.length; k++) {
                const e = edges[k];
                if (e.pair === null || e.pair !== (k + 1) % edges.length || e.course.arc) continue;
                const partner = edges[e.pair];
                if (partner.course.arc || e.word !== partner.word || !e.word) continue;
                const a = e.points.slice(0, 2), c = e.points.slice(-2), b = partner.points.slice(-2);
                const la = dist(a, c), lb = dist(c, b);
                if (Math.abs(la - lb) <= CORNER_TOL*Math.max(1.e-3, la + lb)) continue;
                const map1 = wordMap(group, e.word);
                if (!map1 || dist(map1(c), c) > CORNER_TOL*Math.max(1.e-3, la + lb)) continue;
                const sideIdx = e.sideIdx;
                const side = (sideIdx !== undefined && sideIdx < sidePool.length) ? sidePool[sideIdx] : null;
                if (!side || side.type !== SPLANE_PLANE) continue;
                const [nx, ny] = side.v;
                const eps = 1.e-4*Math.max(la, lb);
                const probeWord = (pA, pB) => {
                    const mid = [0.5*(pA[0] + pB[0]), 0.5*(pA[1] + pB[1])];
                    const f = group.toFundDomain({ pnt: iPoint([mid[0] + eps*nx, mid[1] + eps*ny, 0, 0]), maxIterations: 200 });
                    if (!f || !f.inDomain || !f.word) return null;
                    const m2 = wordMap(group, f.word);
                    if (!m2) return null;
                    const tol = CORNER_TOL*Math.max(1.e-3, dist(pA, pB));
                    if (dist(m2(mid), mid) > tol || dist(m2(pA), pB) > tol || dist(m2(pB), pA) > tol) return null;
                    return { mid, word: f.word };
                };
                let replacement = null;
                if (la > lb) {
                    const bImg = map1(b);
                    const second = probeWord(a, bImg);
                    if (!second) continue;
                    replacement = [
                        { points: linePoints(a, second.mid, 1), course: {}, pair: k + 1, word: second.word, reversed: true, locked: false, sideIdx },
                        { points: linePoints(second.mid, bImg, 1), course: {}, pair: k, word: second.word, reversed: true, locked: false, sideIdx },
                        { points: linePoints(bImg, c, 1), course: {}, pair: k + 3, word: e.word, reversed: true, locked: false, sideIdx },
                        { points: linePoints(c, b, 1), course: {}, pair: k + 2, word: e.word, reversed: true, locked: false, sideIdx },
                    ];
                } else {
                    const aImg = map1(a);
                    const second = probeWord(aImg, b);
                    if (!second) continue;
                    replacement = [
                        { points: linePoints(a, c, 1), course: {}, pair: k + 1, word: e.word, reversed: true, locked: false, sideIdx },
                        { points: linePoints(c, aImg, 1), course: {}, pair: k, word: e.word, reversed: true, locked: false, sideIdx },
                        { points: linePoints(aImg, second.mid, 1), course: {}, pair: k + 3, word: second.word, reversed: true, locked: false, sideIdx },
                        { points: linePoints(second.mid, b, 1), course: {}, pair: k + 2, word: second.word, reversed: true, locked: false, sideIdx },
                    ];
                }
                const nextIdx = e.pair;
                if (nextIdx === k + 1) {
                    for (const ed of edges) if (ed.pair !== null && ed.pair > nextIdx) ed.pair += 2;
                    edges.splice(k, 2, ...replacement);
                    split = true;
                    break;
                }
            }
            if (!split) break;
        }
    };
    edges.forEach((ed, idx) => { ed.sideIdx = poly.sides[idx].side; });
    refineOffCentreHalfTurns();

    // the pairs: the lower-indexed edge is the master, its partner's inner
    // vertices the images of its own; the word is checked to carry the
    // master's corners onto the partner's (the generators' inverse pairing
    // when not), and tells which way round the partner runs
    for (let k = 0; k < edges.length; k++) {
        const e = edges[k];
        if (e.pair === null || e.pair < k) continue;
        const partner = edges[e.pair];
        const pa = partner.points.slice(0, 2), pb = partner.points.slice(-2);
        const a = e.points.slice(0, 2), b = e.points.slice(-2);
        let found = null;
        for (const word of [e.word, partner.word]) {
            const map = wordMap(group, word);
            if (!map) continue;
            const ia = map(a), ib = map(b);
            const dRev = dist(ia, pb) + dist(ib, pa), dFwd = dist(ia, pa) + dist(ib, pb);
            if (Math.min(dRev, dFwd) > CORNER_TOL) continue;
            found = { map, word, reversed: dRev <= dFwd };
            break;
        }
        if (!found) { e.pair = partner.pair = null; e.word = partner.word = null; e.locked = partner.locked = true; continue; }
        if (found.word !== e.word) { partner.word = e.word; e.word = found.word; }
        e.reversed = partner.reversed = found.reversed;
        const inner = [];
        for (let i = 2; i + 3 < e.points.length; i += 2) inner.push(found.map([e.points[i], e.points[i + 1]]));
        if (e.reversed) inner.reverse();
        partner.points = [...pa, ...inner.flat(), ...pb];
        if (curves) {
            // the cubics: the edge divided for both arcs (no piece of the pair's past a
            // quarter turn by much), the pair through the images of its points
            const imageOf = (q) => { const im = q.slice(1, -1).map(found.map); if (e.reversed) im.reverse(); return [pa, ...im, pb]; };
            let n = Math.max(piecesOf(e.course), piecesOf(partner.course)), q, qp;
            for (;; n++) {
                q = sideDivision(e.course, a, b, n);
                qp = imageOf(q);
                if (n >= ARC_PIECES_MOST || !pieceTurns(partner.course, qp).some(t => Math.abs(t) > 1.15*ARC_PIECE)) break;
            }
            e.nodes = sideNodes(e.course, q);
            partner.nodes = sideNodes(partner.course, qp);
            // (drawn as the exact image of the edge's cubics: tileOutline)
            partner.fitted = true;
        }
    }

    if (curves) return curvedDomainTile(edges, fromPattern, style);

    // the item: the corners and inner vertices of the edges in order, in world coordinates
    const points = [];
    const tileEdges = [];
    for (const e of edges) {
        const pts = e.points;
        for (let i = 0; i + 3 < pts.length; i += 2) points.push(...fromPattern.map(pts[i], pts[i + 1]));
        tileEdges.push({ count: pts.length/2 - 1, pair: e.pair, word: e.word, reversed: e.reversed, locked: e.locked });
    }
    return { type: 'polyline', closed: true, points, style, tile: { edges: tileEdges } };
}

/**
 * the curved tile of the domain's edges (tileFromDomain with curves): each
 * edge's nodes (pattern coordinates, corner to corner; an edge without its
 * own, a locked one, divided as its arc needs), a corner's h1 the end of
 * the edge before it, its h2 the start of its own, carried to the world
 * (fromPattern a similarity, so a cubic's image is the cubic of the images)
 */
function curvedDomainTile(edges, fromPattern, style){
    const P = (q) => (q ? fromPattern.map(q[0], q[1]) : null);
    const lists = edges.map(e => e.nodes || sideNodes(e.course, sideDivision(e.course, e.points.slice(0, 2), e.points.slice(-2), piecesOf(e.course))));
    const nodes = [];
    const tileEdges = [];
    lists.forEach((list, k) => {
        const prev = lists[(k - 1 + lists.length) % lists.length];
        nodes.push({ p: P(list[0].p), h1: P(prev[prev.length - 1].h1), h2: P(list[0].h2) });
        for (let i = 1; i + 1 < list.length; i++) nodes.push({ ...list[i], p: P(list[i].p), h1: P(list[i].h1), h2: P(list[i].h2) });
        const e = edges[k];
        tileEdges.push({ count: list.length - 1, pair: e.pair, word: e.word, reversed: e.reversed, locked: e.locked, ...(e.fitted && !e.locked ? { fitted: true } : {}) });
    });
    return withNodes({ type: 'path', closed: true, style, tile: { edges: tileEdges } }, nodes);
}

// ---------------------------------------------------------------------------
// the outline of a curved tile whose pairs are fits (a Kleinian group's)
// ---------------------------------------------------------------------------

// the exact image of an edge stands within this fraction of the tile's extent
// (the pieces halved until so), in at most 2^OUTLINE_DEPTH pieces a segment;
// a pair's nodes are taken for the images of the edge's within NODE_TOL of it
const OUTLINE_TOL = 1.e-6;
const OUTLINE_DEPTH = 6;
const NODE_TOL = 1.e-7;

/** the cubic from node a to node b as it is drawn (Paths.js): a straight one (no handles) with its control points at the thirds */
function drawnCubic(a, b){
    if (!a.h2 && !b.h1) { const d = pSub(b.p, a.p); return [a.p, pAdd(a.p, pMul(d, 1/3)), pSub(b.p, pMul(d, 1/3)), b.p]; }
    return [a.p, a.h2 || a.p, b.h1 || b.p, b.p];
}

/** the derivative of the cubic cp at t */
function cubicDerivative(cp, t){
    const u = 1 - t;
    const d = [pSub(cp[1], cp[0]), pSub(cp[2], cp[1]), pSub(cp[3], cp[2])];
    return pMul(pAdd(pAdd(pMul(d[0], u*u), pMul(d[1], 2*u*t)), pMul(d[2], t*t)), 3);
}

/**
 * the image of the cubic cp under the map as cubic pieces [{c1, c2, p, t0,
 * t1}] from the image of cp[0], t0 and t1 the part of cp's parameter each
 * stands for: on a part, the cubic with the image's points and derivatives
 * at its ends (Hermite's; a conformal map keeps the pieces' joints smooth),
 * halved until it lies within reach of the image at the part's quarters
 */
function imagePieces(map, cp, reach){
    const size = Math.max(dist(cp[0], cp[1]), dist(cp[1], cp[2]), dist(cp[2], cp[3]), dist(cp[0], cp[3]));
    const step = 1.e-5*(size || 1);
    const at = (t) => { const B = cubicAt(cp, t); return { q: map(B), d: tangentImage(map, B, cubicDerivative(cp, t), step) }; };
    const out = [];
    const piece = (t0, A, t1, B, depth) => {
        const h = t1 - t0;
        const c1 = pAdd(A.q, pMul(A.d, h/3)), c2 = pSub(B.q, pMul(B.d, h/3));
        if (depth < OUTLINE_DEPTH) {
            const hermite = [A.q, c1, c2, B.q];
            const off = Math.max(...[0.25, 0.5, 0.75].map(u => dist(cubicAt(hermite, u), map(cubicAt(cp, t0 + u*h)))));
            if (!(off <= reach)) {
                const tm = 0.5*(t0 + t1), M = at(tm);
                piece(t0, A, tm, M, depth + 1);
                piece(tm, M, t1, B, depth + 1);
                return;
            }
        }
        out.push({ c1, c2, p: B.q, t0, t1 });
    };
    piece(0, at(0), 1, at(1), 0);
    return out;
}

/** pieces from start (imagePieces) the other way round: from their end back to start, the parameter turned (1 - t) */
function reversedPieces(pieces, start){
    const out = [];
    for (let i = pieces.length - 1; i >= 0; i--) {
        const pc = pieces[i];
        out.push({ c1: pc.c2, c2: pc.c1, p: i > 0 ? pieces[i - 1].p : start, t0: 1 - pc.t1, t1: 1 - pc.t0 });
    }
    return out;
}

/**
 * the outline a curved tile is drawn by where its pairs are fits (a Kleinian
 * group's; the document's outliner makes it, DrawingGeometry.kleinianOutliner):
 * the tile's nodes, each edge marked fitted drawn as the exact image of its
 * pair's cubics under the pair's word (mapWord(word): world to world, null
 * for an unknown word), as cubic pieces within tol of the tile's extent;
 * {nodes, source} as Paths.geodesicOutline gives (source per node of the
 * outline: {seg, t0, t1}, the part of the tile's segment its segment is;
 * null for none). A fitted edge whose nodes are not the images of its
 * pair's (the group changed since) is drawn by its own nodes; null when no
 * edge is drawn as an image
 */
function tileOutline(item, mapWord, tol = OUTLINE_TOL){
    const tile = item.tile, nodes = item.nodes;
    if (!tile || !nodes || !nodes.length || !item.closed || nodes.some(m => m.ringEnd)) return null;
    const starts = edgeStarts(tile), n = nodes.length;
    if (starts[starts.length - 1] !== n) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const m of nodes) for (const q of [m.p, m.h1, m.h2]) {
        if (!q) continue;
        x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]);
        y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]);
    }
    const extent = Math.max(x1 - x0, y1 - y0);
    if (!(extent > 0)) return null;
    // per segment of the tile (from node s) the pieces of the image it is drawn by
    const parts = new Array(n).fill(null);
    let any = false;
    tile.edges.forEach((e, j) => {
        const k = e.pair;
        if (!e.fitted || e.locked || k === null || k === undefined || k === j) return;
        const src = tile.edges[k];
        if (!src || src.fitted || src.locked || src.pair !== j || src.count !== e.count) return;
        const map = mapWord(src.word);
        if (!map) return;
        const m = src.count;
        const from = [], to = [];
        for (let i = 0; i <= m; i++) { from.push(nodes[(starts[k] + i) % n]); to.push(nodes[(starts[j] + i) % n]); }
        if (from.some((a, i) => !(dist(map(a.p), to[src.reversed ? m - i : i].p) <= NODE_TOL*extent))) return;
        for (let i = 0; i < m; i++) {
            const cp = drawnCubic(from[i], from[i + 1]);
            const pieces = imagePieces(map, cp, tol*extent);
            parts[(starts[j] + (src.reversed ? m - 1 - i : i)) % n] = src.reversed ? reversedPieces(pieces, map(cp[0])) : pieces;
        }
        any = true;
    });
    if (!any) return null;
    const out = [], source = [];
    // the handle the segment before leaves at the node it ends at
    let h1 = null;
    for (let i = 0; i < n; i++) {
        const a = nodes[i], b = nodes[(i + 1) % n];
        out.push({ p: copyPoint(a.p), h1, h2: null, ...(a.smooth ? { smooth: true } : {}) });
        source.push(null);
        const pieces = parts[i] || [{ c1: a.h2, c2: b.h1, p: b.p, t0: 0, t1: 1 }];
        pieces.forEach((pc, q) => {
            const last = out.length - 1;
            out[last].h2 = copyPoint(pc.c1);
            source[last] = { seg: i, t0: pc.t0, t1: pc.t1 };
            if (q < pieces.length - 1) {
                // a node inside the image: its handles in line
                out.push({ p: copyPoint(pc.p), h1: copyPoint(pc.c2), h2: null, smooth: true });
                source.push(null);
            } else {
                h1 = copyPoint(pc.c2);
            }
        });
    }
    // the closing segment ends at the first node
    out[0].h1 = h1;
    return { nodes: out, source };
}

export { tileFromDomain, edgeStarts as tileEdgeStarts, tileEdgeOfVertex, tileCornerKind, tileVertexCorner, tileVertexFixed, tileFollowerVertices, tilePairedVertex, tileMovedVertex, tileTranslationFreedom, tileTranslated, tileInsertedVertex, tileRemovedVertex, tileReplacedEdge, wordMap,
         isCurvedTile, tileEdgeOfHandle, tileHandleFree, tileEdgeOfSegment, tileWithNodes, curvedTile, polylineTile, releasedTile, tileOutline,
         curvedDomainTile, sidePoints, sideCourse, sideDivision, sideNodes, piecesOf };
