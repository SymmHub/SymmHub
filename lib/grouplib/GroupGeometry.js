import {
    SPLANE_SPHERE,
    SPLANE_PLANE,
    iPoint,
    iSphere,
    iPlane,
    limitSetSample,
} from './modules.js';

//
//  GroupGeometry - the geometry a group acts on by isometries, read off the sides of its
//  fundamental domain, and the local geometry of a Kleinian group at a point
//  (docs/shape_motions_plan.md, outside the repository)
//
//  The sides of every domain SymmHub makes are geodesics of the group's geometry (the
//  limit bisector of DirichletDomain.js is the bisector of each geometry), so the
//  absolute is the circle every circle side is orthogonal to and every line side passes
//  through, fitted to the sides by least squares as GeneratorElements.modelDisk does,
//  but keeping a negative squared radius as the imaginary circle:
//
//    all sides lines                       euclidean: the absolute is the point at infinity
//    r^2 > 0, the sides fit the circle     hyperbolic: the circle |z - c| = r (the model is
//                                          the disk inside it, or outside it)
//    r^2 < 0, the sides fit the circle     spherical: the sphere whose stereographic equator
//                                          is the circle of radius R = sqrt(-r^2) about c
//    no fit                                kleinian: the group preserves no round circle
//
//  A domain may list the boundary of its disk as a side of its own (the `hasR` domains):
//  when the sides do not fit together, each circle side is tried as the absolute of the
//  others. The pairing transforms must preserve the absolute too (groupGeometry): a group
//  whose sides are geodesics but whose pairings are twisted off them (Group_22222's
//  twists) is Kleinian. The result is in the coordinates the domain is given in (pattern
//  coordinates for a pattern's group); GeometryMotions.transformedGeometry carries it to
//  the world.
//
//  A Kleinian group has a local geometry at every point A of its domain of discontinuity:
//  the maximal round disk D_A there (Kulkarni, Pinkall 1994: the disk with A in the
//  hyperbolic convex hull of its touching points with the limit set), whose Poincaré
//  metric is the Kulkarni-Pinkall (Thurston) metric, invariant under the group,
//  continuous in A and in the deformation of the group, the Poincaré disk itself for a
//  Fuchsian group. In the frame w = 1/(z - A), where A is at infinity, D_A is the
//  complement of the minimum enclosing circle of the limit set (maximalDiskAt). The
//  limit set is a sample (LimitSet.js), fine enough near the fundamental domain, so the
//  point is folded into the domain first and the disk carried back by the fold, which
//  is exact since D_{gA} = g D_A (maximalDisk). The half plane model of the hyperbolic
//  plane (a group whose limit set is a line) comes out of the same computation.
//

const MYNAME = 'GroupGeometry';

// a side fits the absolute when its deviation is below this fraction of the scale
const FIT_TOL = 1.e-4;
// a squared radius this small (of the sides' size) is no circle
const SMALL_R2 = 1.e-12;
const FOLD_ITERATIONS = 200;
// a point closer than this (squared) to a sampled limit point lies on the limit set
const ON_LIMIT_SET = 1.e-24;
// the radius of the disk at a point of the limit set
const TINY_R = 1.e-9;
// a disk of a radius beyond this (times the size of the point) is a half plane
const HUGE_R = 1.e6;

// ---- the absolute of a domain ----------------------------------------------------------------

/** the deviation of a side from the circle |z - (X, Y)|^2 = r2 as its absolute, relative to the sizes */
function deviation(X, Y, r2, sp){
    if (sp.type === SPLANE_SPHERE) {
        // orthogonal to the circle: |c - (X, Y)|^2 - r^2 = r2
        const [cx, cy, , r] = sp.v;
        const d2 = (cx - X)*(cx - X) + (cy - Y)*(cy - Y);
        return Math.abs(d2 - r*r - r2)/(Math.abs(r2) + d2 + r*r);
    }
    if (sp.type === SPLANE_PLANE) {
        // through the centre
        const [nx, ny, , d] = sp.v;
        const len = Math.hypot(nx, ny) || 1;
        return Math.abs((nx*X + ny*Y - d)/len)/Math.sqrt(Math.abs(r2) || 1);
    }
    return 0;
}

const largest = (X, Y, r2, sides) => sides.reduce((m, sp) => Math.max(m, deviation(X, Y, r2, sp)), 0);

function result(X, Y, r2, residual){
    if (!(Math.abs(r2) > SMALL_R2)) return { kind: 'kleinian', residual };
    return r2 > 0 ? { kind: 'hyperbolic', c: [X, Y], r: Math.sqrt(r2), residual }
                  : { kind: 'spherical',  c: [X, Y], R: Math.sqrt(-r2), residual };
}

/**
 * the absolute of a domain given as an array of splanes (iSplane: circles and lines in the
 * plane z = 0; other splanes are ignored)
 *
 * return { kind: 'euclidean' } | { kind: 'hyperbolic', c: [x, y], r } |
 *        { kind: 'spherical', c: [x, y], R } | { kind: 'kleinian' }, with `residual`, the
 *        largest deviation of a side from the fit (relative), for the fitted kinds
 */
export function domainAbsolute(fd){
    const sides = (fd || []).filter(sp => sp && (sp.type === SPLANE_SPHERE || sp.type === SPLANE_PLANE));
    if (sides.length === 0) return { kind: 'kleinian', residual: Infinity };
    if (sides.every(sp => sp.type === SPLANE_PLANE)) return { kind: 'euclidean', residual: 0 };

    // the normal equations for X, Y, W = X^2 + Y^2 - r2: a circle side (cx, cy, r) gives
    // 2cx X + 2cy Y - W = cx^2 + cy^2 - r^2, a line side (nx, ny, d) gives nx X + ny Y = d
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
    for (const sp of sides) {
        let row;
        if (sp.type === SPLANE_SPHERE) {
            const [cx, cy, , r] = sp.v;
            row = [2*cx, 2*cy, -1, cx*cx + cy*cy - r*r];
        } else {
            const [nx, ny, , d] = sp.v;
            const len = Math.hypot(nx, ny) || 1;
            row = [nx/len, ny/len, 0, d/len];
        }
        for (let i = 0; i < 3; i++) {
            b[i] += row[i]*row[3];
            for (let j = 0; j < 3; j++) A[i][j] += row[i]*row[j];
        }
    }
    const det3 = m => m[0][0]*(m[1][1]*m[2][2] - m[1][2]*m[2][1]) - m[0][1]*(m[1][0]*m[2][2] - m[1][2]*m[2][0]) + m[0][2]*(m[1][0]*m[2][1] - m[1][1]*m[2][0]);
    const det = det3(A);
    const norm = A.reduce((s, row) => s + row.reduce((t, x) => t + x*x, 0), 0);
    if (Math.abs(det) > 1.e-12*Math.pow(norm, 1.5)) {
        const col = (m, k, v) => m.map((row, i) => row.map((x, j) => (j === k) ? v[i] : x));
        const X = det3(col(A, 0, b))/det, Y = det3(col(A, 1, b))/det, W = det3(col(A, 2, b))/det;
        const r2 = X*X + Y*Y - W;
        const residual = largest(X, Y, r2, sides);
        if (residual <= FIT_TOL) return result(X, Y, r2, residual);
    }

    // the boundary of the disk listed as a side: the others fit it
    let best = null;
    for (const sp of sides) {
        if (sp.type !== SPLANE_SPHERE) continue;
        const [cx, cy, , r] = sp.v;
        const residual = largest(cx, cy, r*r, sides.filter(s => s !== sp));
        if (residual <= FIT_TOL && (!best || residual < best.residual)) best = { X: cx, Y: cy, r2: r*r, residual };
    }
    if (best) return result(best.X, best.Y, best.r2, best.residual);
    return { kind: 'kleinian', residual: Infinity };
}

/** the splanes of all the pairing transforms of a group (the reflections they are chains of) */
function pairingSplanes(group){
    const trs = (typeof group.getReverseITransforms === 'function') ? group.getReverseITransforms() : null;
    const out = [];
    for (const tr of trs || []) {
        const ref = tr && (typeof tr.getRef === 'function' ? tr.getRef() : tr.ref);
        for (const sp of ref || []) if (sp && (sp.type === SPLANE_SPHERE || sp.type === SPLANE_PLANE)) out.push(sp);
    }
    return out;
}

/**
 * Find the two real intersection points of two distinct splanes (circle-circle
 * or line-circle), or null when they do not cross at two distinct real points.
 */
function splanePairIntersections(a, b) {
    if (a.type === SPLANE_SPHERE && b.type === SPLANE_SPHERE) {
        const [x0, y0, , r0Raw] = a.v, [x1, y1, , r1Raw] = b.v;
        const r0 = Math.abs(r0Raw), r1 = Math.abs(r1Raw);
        const dx = x1 - x0, dy = y1 - y0;
        const d = Math.hypot(dx, dy);
        if (!(d > 1e-12) || d >= r0 + r1 - 1e-12 || d <= Math.abs(r0 - r1) + 1e-12) return null;
        const l = (r0 * r0 - r1 * r1 + d * d) / (2 * d);
        const h2 = r0 * r0 - l * l;
        if (!(h2 > 1e-12)) return null;
        const h = Math.sqrt(h2);
        const ux = dx / d, uy = dy / d;
        const mx = x0 + l * ux, my = y0 + l * uy;
        return [[mx - h * uy, my + h * ux], [mx + h * uy, my - h * ux]];
    }
    const line = a.type === SPLANE_PLANE ? a : (b.type === SPLANE_PLANE ? b : null);
    const circ = a.type === SPLANE_SPHERE ? a : (b.type === SPLANE_SPHERE ? b : null);
    if (!line || !circ) return null;
    const [nx0, ny0, , d0] = line.v;
    const nLen = Math.hypot(nx0, ny0);
    if (!(nLen > 1e-12)) return null;
    const nx = nx0 / nLen, ny = ny0 / nLen, ld = d0 / nLen;
    const [cx, cy, , rRaw] = circ.v;
    const r = Math.abs(rRaw);
    const dist = nx * cx + ny * cy - ld;
    const h2 = r * r - dist * dist;
    if (!(h2 > 1e-12)) return null;
    const h = Math.sqrt(h2);
    const mx = cx - dist * nx, my = cy - dist * ny;
    return [[mx - h * ny, my + h * nx], [mx + h * ny, my - h * nx]];
}

/**
 * Detect a rank-2 elliptic coaxial pencil (e.g. non-centered spherical `nn` / `*nn`),
 * where every wall and pairing reflection passes through the same two distinct real
 * points p1, p2. Returns the sphere centered at their midpoint with equator radius
 * |p1 - p2| / 2, or null otherwise.
 */
function ellipticPencilSphere(sides) {
    const valid = (sides || []).filter(sp => sp && (sp.type === SPLANE_SPHERE || sp.type === SPLANE_PLANE));
    if (valid.length < 2) return null;
    let pts = null;
    for (let i = 0; i < valid.length && !pts; i++) {
        for (let j = i + 1; j < valid.length && !pts; j++) {
            pts = splanePairIntersections(valid[i], valid[j]);
        }
    }
    if (!pts) return null;
    const [p1, p2] = pts;
    const cx = 0.5 * (p1[0] + p2[0]);
    const cy = 0.5 * (p1[1] + p2[1]);
    const R = 0.5 * Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
    if (!(R * R > SMALL_R2)) return null;
    const residual = largest(cx, cy, -R * R, valid);
    if (residual <= FIT_TOL) {
        return { kind: 'spherical', c: [cx, cy], R, residual };
    }
    return null;
}

/**
 * the geometry of a group (invlib Group): the absolute of its fundamental domain
 * (domainAbsolute), which its pairing transforms must preserve as well, in the group's
 * coordinates
 */
export function groupGeometry(group){
    if (!group || typeof group.getFundDomain !== 'function') return { kind: 'kleinian', residual: Infinity };
    const fd = group.getFundDomain();
    const g = domainAbsolute(fd);
    const refs = pairingSplanes(group);
    if (g.kind === 'euclidean' && refs.every(sp => sp.type === SPLANE_PLANE)) return g;
    if (g.kind === 'hyperbolic' || g.kind === 'spherical') {
        const r2 = g.kind === 'hyperbolic' ? g.r*g.r : -g.R*g.R;
        const dev = refs.reduce((m, sp) => Math.max(m, deviation(g.c[0], g.c[1], r2, sp)), 0);
        if (dev <= FIT_TOL) return g;
    }
    // When fd alone is underdetermined (e.g. centered spherical nx, 2*, 222),
    // fitting fd + refs finds the unique absolute preserved by every side and pairing.
    const gAll = domainAbsolute(fd.concat(refs));
    if (gAll.kind === 'hyperbolic' || gAll.kind === 'spherical') {
        const r2 = gAll.kind === 'hyperbolic' ? gAll.r*gAll.r : -gAll.R*gAll.R;
        const dev = refs.reduce((m, sp) => Math.max(m, deviation(gAll.c[0], gAll.c[1], r2, sp)), 0);
        if (dev <= FIT_TOL) return gAll;
    }
    // Rank-2 elliptic coaxial pencil (non-centered spherical nn / *nn): all sides
    // and pairing reflections meet at the same two real poles (skipped if the group
    // declares an explicit hyperbolic model absolute).
    if (!group.absolute) {
        const gPencil = ellipticPencilSphere(fd.concat(refs));
        if (gPencil) return gPencil;
    }
    return { kind: 'kleinian', residual: Infinity };
}

// ---- the maximal disk at a point --------------------------------------------------------------

/**
 * the smallest circle enclosing the n points (px[i], py[i]): {cx, cy, r}. Welzl's
 * algorithm, iterative, on the points in a random order (a fixed seed), expected O(n)
 */
export function minEnclosingCircle(px, py, n, seed = 12345){
    const idx = new Uint32Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    let s = seed;
    for (let i = n - 1; i > 0; i--) {
        s = (s*1103515245 + 12345) & 0x7fffffff;
        const j = Math.floor((s/0x7fffffff)*(i + 1));
        const t = idx[i]; idx[i] = idx[j]; idx[j] = t;
    }
    let cx = px[idx[0]], cy = py[idx[0]], r = 0;
    const inside = (k) => Math.hypot(px[k] - cx, py[k] - cy) <= r*(1 + 1.e-12) + 1.e-300;
    const two = (a, b) => { cx = 0.5*(px[a] + px[b]); cy = 0.5*(py[a] + py[b]); r = 0.5*Math.hypot(px[a] - px[b], py[a] - py[b]); };
    const three = (a, b, c) => {
        const bx = px[b] - px[a], by = py[b] - py[a], ex = px[c] - px[a], ey = py[c] - py[a];
        const d = 2*(bx*ey - by*ex);
        if (Math.abs(d) < 1.e-14*(bx*bx + by*by + ex*ex + ey*ey)) {
            // collinear: the farthest pair
            const dab = Math.hypot(bx, by), dac = Math.hypot(ex, ey), dbc = Math.hypot(px[c] - px[b], py[c] - py[b]);
            if (dab >= dac && dab >= dbc) two(a, b); else if (dac >= dbc) two(a, c); else two(b, c);
            return;
        }
        const b2 = bx*bx + by*by, e2 = ex*ex + ey*ey;
        const ux = (ey*b2 - by*e2)/d, uy = (bx*e2 - ex*b2)/d;
        cx = px[a] + ux; cy = py[a] + uy; r = Math.hypot(ux, uy);
    };
    for (let i = 1; i < n; i++) {
        const a = idx[i];
        if (inside(a)) continue;
        cx = px[a]; cy = py[a]; r = 0;
        for (let j = 0; j < i; j++) {
            const b = idx[j];
            if (inside(b)) continue;
            two(a, b);
            for (let k = 0; k < j; k++) {
                const c = idx[k];
                if (!inside(c)) three(a, b, c);
            }
        }
    }
    return { cx, cy, r };
}

/**
 * the maximal disk of the complement of the sampled limit set at the point A, in the
 * coordinates of the sample: {kind: 'hyperbolic', c, r} (the disk on the side of A), or
 * {kind: 'halfplane', p, e} when infinity is a touching point; a disk of radius TINY_R
 * when A lies on a limit point; null when the sample has fewer than two points
 */
export function maximalDiskAt(A, sample){
    const n = sample.count;
    const px = new Float64Array(n + 1), py = new Float64Array(n + 1);
    let m = 0;
    const pts = sample.points;
    for (let i = 0; i < n; i++) {
        // the frame w = 1/(z - A) = conj(z - A)/|z - A|^2, A at infinity
        const dx = pts[2*i] - A[0], dy = pts[2*i + 1] - A[1];
        const d2 = dx*dx + dy*dy;
        if (d2 < ON_LIMIT_SET) return { kind: 'hyperbolic', c: [A[0], A[1]], r: TINY_R };
        px[m] = dx/d2; py[m] = -dy/d2; m++;
    }
    if (sample.infinity) { px[m] = 0; py[m] = 0; m++; }
    if (m < 2) return null;
    const { cx, cy, r } = minEnclosingCircle(px, py, m);
    const mm = cx*cx + cy*cy, q = mm - r*r;
    if (!(Math.abs(q) > 1.e-9*(mm + r*r))) {
        // the circle passes through w = 0: infinity touches, the disk is the half plane
        // through the points z = A + 1/w of w = 2m and w = m (1 + i)
        const s2 = 2*mm;
        const p1 = [A[0] + cx/s2, A[1] - cy/s2];
        const p2 = [A[0] + (cx - cy)/s2, A[1] - (cx + cy)/s2];
        const ex = p2[0] - p1[0], ey = p2[1] - p1[1], len = Math.hypot(ex, ey) || 1;
        return { kind: 'halfplane', p: p1, e: [ex/len, ey/len] };
    }
    // the circle |w - m| = r under z = A + 1/w
    const c = [A[0] + cx/q, A[1] - cy/q], R = r/Math.abs(q);
    if (R > HUGE_R*(1 + Math.hypot(A[0], A[1]))) {
        // a limit set along a line sampled only so far: the circle stands in for the
        // line it tends to; take the half plane bounded by its tangent nearest A
        const dx = A[0] - c[0], dy = A[1] - c[1], len = Math.hypot(dx, dy) || 1;
        return { kind: 'halfplane', p: [c[0] + dx/len*R, c[1] + dy/len*R], e: [-dy/len, dx/len] };
    }
    return { kind: 'hyperbolic', c, r: R };
}

/** the disk or half plane as a splane, and back */
function diskSplane(disk){
    if (disk.kind === 'halfplane') {
        const nx = -disk.e[1], ny = disk.e[0];
        return iPlane([nx, ny, 0, nx*disk.p[0] + ny*disk.p[1]]);
    }
    return iSphere([disk.c[0], disk.c[1], 0, disk.r]);
}

function splaneDisk(sp){
    if (!sp || !sp.v || !sp.v.every(Number.isFinite)) return null;
    if (sp.type === SPLANE_SPHERE) return { kind: 'hyperbolic', c: [sp.v[0], sp.v[1]], r: Math.abs(sp.v[3]) };
    if (sp.type === SPLANE_PLANE) {
        const [nx, ny, , d] = sp.v;
        const n2 = nx*nx + ny*ny;
        if (!(n2 > 0)) return null;
        const len = Math.sqrt(n2);
        return { kind: 'halfplane', p: [nx*d/n2, ny*d/n2], e: [-ny/len, nx/len] };
    }
    return null;
}

/**
 * the maximal disk of the group's domain of discontinuity at the point p (in the group's
 * coordinates): p is folded into the fundamental domain (Group.toFundDomain), where the
 * sample of the limit set is fine, the disk is taken there (maximalDiskAt) and carried
 * back by the inverse of the fold, which is exact as the disks are equivariant. The point
 * itself is used when the fold does not end in the domain. options: those of
 * limitSetSample, and maxIterations of the fold. Null without a sample of the limit set
 */
export function maximalDisk(group, p, options = {}){
    const sample = limitSetSample(group, options);
    if (!sample || sample.count + (sample.infinity ? 1 : 0) < 2) return null;
    let at = p, fold = null;
    if (typeof group.toFundDomain === 'function') {
        const res = group.toFundDomain({ pnt: iPoint([p[0], p[1], 0, 0]), maxIterations: options.maxIterations || FOLD_ITERATIONS });
        if (res && res.inDomain && res.pnt && res.transform && res.transform.getLength() > 0 && Array.isArray(res.pnt.v) && res.pnt.v.every(Number.isFinite)) {
            at = [res.pnt.v[0], res.pnt.v[1]];
            fold = res.transform;
        }
    }
    const disk = maximalDiskAt(at, sample);
    if (!disk || !fold) return disk;
    return splaneDisk(fold.inverseTransform(diskSplane(disk))) || disk;
}

// ---- many disks of one group --------------------------------------------------------------------

// a finder keeps the disks of so many points
const FINDER_KEPT = 4096;
// passes of the warm start before the enclosing circle is taken from scratch
const FINDER_PASSES = 200;

/**
 * the smallest circle round two to four points ws: {cx, cy, r, on: the indices (of ws) it
 * rests on}; null when ws has fewer than two
 */
function smallestCircle(ws){
    let best = null;
    const holds = (c) => ws.every(w => Math.hypot(w[0] - c.cx, w[1] - c.cy) <= c.r*(1 + 1.e-12) + 1.e-300);
    const take = (c) => { if (holds(c) && (!best || c.r < best.r)) best = c; };
    for (let i = 0; i < ws.length; i++) {
        for (let j = i + 1; j < ws.length; j++) {
            take({ cx: 0.5*(ws[i][0] + ws[j][0]), cy: 0.5*(ws[i][1] + ws[j][1]), r: 0.5*Math.hypot(ws[i][0] - ws[j][0], ws[i][1] - ws[j][1]), on: [i, j] });
            for (let l = j + 1; l < ws.length; l++) {
                const ax = ws[j][0] - ws[i][0], ay = ws[j][1] - ws[i][1], bx = ws[l][0] - ws[i][0], by = ws[l][1] - ws[i][1];
                const d = 2*(ax*by - ay*bx);
                const a2 = ax*ax + ay*ay, b2 = bx*bx + by*by;
                if (Math.abs(d) < 1.e-14*(a2 + b2)) continue;
                const ux = (by*a2 - ay*b2)/d, uy = (ax*b2 - bx*a2)/d;
                take({ cx: ws[i][0] + ux, cy: ws[i][1] + uy, r: Math.hypot(ux, uy), on: [i, j, l] });
            }
        }
    }
    return best;
}

/** the circle |w - (cx, cy)| = r of the frame w = 1/(z - A) as the disk of z on the side of A (maximalDiskAt) */
function diskBehind(A, cx, cy, r){
    const mm = cx*cx + cy*cy, q = mm - r*r;
    if (!(Math.abs(q) > 1.e-9*(mm + r*r))) {
        const s2 = 2*mm;
        const p1 = [A[0] + cx/s2, A[1] - cy/s2];
        const p2 = [A[0] + (cx - cy)/s2, A[1] - (cx + cy)/s2];
        const ex = p2[0] - p1[0], ey = p2[1] - p1[1], len = Math.hypot(ex, ey) || 1;
        return { kind: 'halfplane', p: p1, e: [ex/len, ey/len] };
    }
    const c = [A[0] + cx/q, A[1] - cy/q], R = r/Math.abs(q);
    if (R > HUGE_R*(1 + Math.hypot(A[0], A[1]))) {
        const dx = A[0] - c[0], dy = A[1] - c[1], len = Math.hypot(dx, dy) || 1;
        return { kind: 'halfplane', p: [c[0] + dx/len*R, c[1] + dy/len*R], e: [-dy/len, dx/len] };
    }
    return { kind: 'hyperbolic', c, r: R };
}

/**
 * a finder of the maximal disks of one group (maximalDisk, many times): disk(p) -> the
 * disk at p, in the group's coordinates, null without a sample of the limit set. The
 * enclosing circle in the frame of A is started from the touching points of the last
 * disk found (two to four points), the sample only tested against it and the farthest
 * point outside added until none is: the same disk, in a fraction of the passes over
 * the sample a circle from scratch takes, since the disks of near points touch the same
 * limit points. The disks of the last FINDER_KEPT points asked for are kept. options:
 * those of maximalDisk
 */
export function maximalDiskFinder(group, options = {}){
    const sample = limitSetSample(group, options);
    const n = sample ? sample.count : 0, pts = sample ? sample.points : null;
    const usable = !!sample && n + (sample.infinity ? 1 : 0) >= 2;
    const kept = new Map();
    let last = null;        // the indices of the touching points of the last disk (n stands for infinity)

    function diskAt(A){
        const wOf = (i) => {
            if (i === n) return [0, 0];
            const dx = pts[2*i] - A[0], dy = pts[2*i + 1] - A[1], d2 = dx*dx + dy*dy;
            return d2 < ON_LIMIT_SET ? null : [dx/d2, -dy/d2];
        };
        let act = last ? last.slice() : [0, sample.infinity ? n : (n >> 1)];
        for (let pass = 0; pass < FINDER_PASSES; pass++) {
            const ws = act.map(wOf);
            if (ws.some(w => !w)) return { kind: 'hyperbolic', c: [A[0], A[1]], r: TINY_R };
            const C = smallestCircle(ws);
            if (!C) break;
            let worst = -1, worstD2 = C.r*C.r*(1 + 1.e-10);
            for (let i = 0; i < n; i++) {
                const dx = pts[2*i] - A[0], dy = pts[2*i + 1] - A[1], d2 = dx*dx + dy*dy;
                if (d2 < ON_LIMIT_SET) return { kind: 'hyperbolic', c: [A[0], A[1]], r: TINY_R };
                const ex = dx/d2 - C.cx, ey = -dy/d2 - C.cy, e2 = ex*ex + ey*ey;
                if (e2 > worstD2) { worstD2 = e2; worst = i; }
            }
            if (sample.infinity) { const e2 = C.cx*C.cx + C.cy*C.cy; if (e2 > worstD2) { worstD2 = e2; worst = n; } }
            if (worst < 0) {
                last = C.on.map(j => act[j]);
                return diskBehind(A, C.cx, C.cy, C.r);
            }
            act = [...C.on.map(j => act[j]), worst];
        }
        last = null;
        return maximalDiskAt(A, sample);
    }

    function disk(p){
        if (!usable) return null;
        const key = p[0] + ' ' + p[1];
        const had = kept.get(key);
        if (had !== undefined) return had;
        let at = p, fold = null;
        if (typeof group.toFundDomain === 'function') {
            const res = group.toFundDomain({ pnt: iPoint([p[0], p[1], 0, 0]), maxIterations: options.maxIterations || FOLD_ITERATIONS });
            if (res && res.inDomain && res.pnt && res.transform && res.transform.getLength() > 0 && Array.isArray(res.pnt.v) && res.pnt.v.every(Number.isFinite)) {
                at = [res.pnt.v[0], res.pnt.v[1]];
                fold = res.transform;
            }
        }
        let out = diskAt(at);
        if (out && fold) out = splaneDisk(fold.inverseTransform(diskSplane(out))) || out;
        if (kept.size >= FINDER_KEPT) kept.delete(kept.keys().next().value);
        kept.set(key, out || null);
        return out || null;
    }
    disk.sample = sample;
    return disk;
}

/**
 * the geometry of the group at the point p (the group's coordinates): its absolute
 * (groupGeometry) when it has one, else the maximal disk of its domain of discontinuity
 * at p; {kind: 'kleinian'} when there is neither (no limit set sample)
 */
export function localGeometry(group, p, options){
    const g = groupGeometry(group);
    if (g.kind !== 'kleinian') return g;
    return maximalDisk(group, p, options) || g;
}
