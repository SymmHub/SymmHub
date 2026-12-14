import {
    ofWindowSamples,
    ofFoldInto,
    sideMapApply,
    sideMapInverse,
    ofSeeded,
    orbifoldMultiplier,
    multiplierTable,
    OF_SQUEEZE,
    OF_IDENTITY,
} from './modules.js';

//
//  BumpField - maps of the orbifold of any group the fold knows with a circle absolute or
//  none: the wallpaper groups, the friezes and rosettes, the hyperbolic groups of the disk
//  and the spherical groups (docs/symchaos_orbifold_field_plan.md section 9.2,
//  docs/symchaos_smooth_families_assessment.md section 5; outside the repository)
//
//  The invariant functions are finite Poincaré series of bumps of compact support at a few
//  centres c_i in F:
//
//      a(x) = sum over i of  alpha_i  sum over q in G c_i of  k(t),    k(t) = (1 - t)^3, t < 1
//      b(x) = the same with beta_i and the sign of the element taking c_i to q
//
//  with t = delta(u, q) / delta_r and delta the group's smooth gap in the chart u (the plane:
//  u = x, |u - q|^2; the disk of the absolute: sinh^2(d / 2) = |u - q|^2 / ((1 - |u|^2)
//  (1 - |q|^2)); the sphere over its equator: sin^2(d / 2), with 1 + |.|^2): a function of
//  the distance d only, so the series is exactly invariant, and a rational function of u, so
//  its gradient is too. For x in F only the orbit points within the bumps' radius of F count:
//  they are listed once for a seed, by a walk over the pairings (and their inverses) from
//  each centre (b's sign 0 where two walks disagree: a centre on a mirror).
//
//  The field is grad a + J grad b in the metric (the chart's gradient over lambda^2,
//  lambda = 2 / (1 -+ |u|^2)), scaled as the waves are: each part's derivative to an RMS of 1
//  over F (its window for a frieze or a rosette), measured on the window's samples, so that
//
//      v = amp ((1 - curl) grad a + curl J grad b)
//
//  The map is the geodesic step u -> exp_u(v) in the disk or the sphere (x = chartC +
//  chartS u), and in the plane the waves' x -> c + L (x - c) + K v(x) with a multiplier of
//  the group (OrbifoldField.multiplierTable, the squeeze of a frieze or a rosette in L).
//  freq k: 2 + 2k centres, the radius 0.8 to 1.6 times F's over sqrt(k). At most
//  OB_MAX_POINTS orbit points (one vec4 each on the GPU): past it the radius shrinks.
//

const MYNAME = 'BumpField';

/** the most orbit points of a field (the GPU's uniform array) */
export const OB_MAX_POINTS = 128;

const TWO_PI = 2 * Math.PI;
// the samples of F the derivative's RMS is measured on
const NORM_SAMPLES = 160;

// ---- the geometry in the chart -------------------------------------------------------------

/** the gap delta(u, q) into the return value, its gradient in u into g (q2 = |q|^2) */
function gapGrad(geom, ux, uy, qx, qy, q2, g) {
    const dx = ux - qx, dy = uy - qy, e2 = dx*dx + dy*dy;
    if (geom === 0) { g[0] = 2*dx; g[1] = 2*dy; return e2; }
    const sg = geom === 1 ? -1 : 1, u2 = ux*ux + uy*uy;
    const A = 1 + sg*u2, B = 1 + sg*q2, den = A*A*B;
    g[0] = (2*dx*A - sg*2*ux*e2) / den;
    g[1] = (2*dy*A - sg*2*uy*e2) / den;
    return e2 / (A*B);
}

/** the gap of a distance d, and the distance of a gap */
const gapOf = (geom, d) => geom === 0 ? d*d : (geom === 1 ? Math.sinh(d / 2) ** 2 : Math.sin(Math.min(d, Math.PI) / 2) ** 2);
const distOf = (geom, g) => geom === 0 ? Math.sqrt(g) : (geom === 1 ? 2 * Math.asinh(Math.sqrt(g)) : 2 * Math.asin(Math.min(1, Math.sqrt(g))));

function gap(geom, ux, uy, qx, qy) {
    const dx = ux - qx, dy = uy - qy, e2 = dx*dx + dy*dy;
    if (geom === 0) return e2;
    const sg = geom === 1 ? -1 : 1;
    return e2 / ((1 + sg*(ux*ux + uy*uy)) * (1 + sg*(qx*qx + qy*qy)));
}

/** the chart: u = (x - chartC) / chartS */
const toChart = (D, x, y) => [(x - D.chartC[0]) / D.chartS, (y - D.chartC[1]) / D.chartS];

/** exp_u(v) in the unit disk (geom 1) or the unit sphere's chart (geom 2), v a vector of the chart at u */
function expMap(geom, x, y, vx, vy, out) {
    const r2 = x*x + y*y, s = geom === 1 ? -1 : 1;
    // T(z) = (z - u) / (1 + s conj(u) z) takes u to 0 with T'(u) = 1 / (1 + s |u|^2)
    const wx = vx / (1 + s*r2), wy = vy / (1 + s*r2);
    const wl = Math.hypot(wx, wy);
    if (wl < 1e-300) { out[0] = x; out[1] = y; return out; }
    const L = 2 * wl;                               // the geodesic's length (the metric's factor 2 at 0)
    const rho = geom === 1 ? Math.tanh(L / 2) : Math.tan(Math.min(L / 2, 1.5));
    const zx = rho * wx / wl, zy = rho * wy / wl;
    // T^-1(z) = (z + u) / (1 - s conj(u) z)
    const nx = zx + x, ny = zy + y;
    const dx = 1 - s*(x*zx + y*zy), dy = -s*(x*zy - y*zx);
    const d2 = dx*dx + dy*dy;
    out[0] = (nx*dx + ny*dy) / d2; out[1] = (ny*dx - nx*dy) / d2;
    return out;
}

// ---- F's region and the centres' orbits ----------------------------------------------------

const REGIONS = new WeakMap();
/**
 * F's window in the chart: its samples (u and metric weights), a centre (the sample nearest
 * the samples' mean), its radius in the metric (the farthest sample, one grid step more) and
 * step: how far a point of F can be from the nearest sample (one grid step, or more where F is
 * thinner than the grid: a rosette's wedge near its centre)
 */
export function bumpRegion(D) {
    let R = REGIONS.get(D);
    if (R !== undefined) return R;
    R = null;
    const W = ofWindowSamples(D);
    if (W) {
        const geom = D.geometry;
        const pts = W.pts.map(p => { const u = toChart(D, p[0], p[1]); return [u[0], u[1], p[2], p[0], p[1]]; });
        let mx = 0, my = 0;
        for (const p of pts) { mx += p[0]; my += p[1]; }
        mx /= pts.length; my /= pts.length;
        let ci = 0, best = Infinity;
        pts.forEach((p, i) => { const d = (p[0] - mx) ** 2 + (p[1] - my) ** 2; if (d < best) { best = d; ci = i; } });
        const c = pts[ci];
        let rad = 0;
        for (const p of pts) rad = Math.max(rad, distOf(geom, gap(geom, p[0], p[1], c[0], c[1])));
        // one grid step of the samples, in the metric at the centre
        let step = W.h / D.chartS * Math.sqrt(D.curved ? (geom === 1 ? 4 / (1 - c[0]*c[0] - c[1]*c[1]) ** 2 : 4 / (1 + c[0]*c[0] + c[1]*c[1]) ** 2) : 1);
        // the farthest a point of F (the random ones, a rosette's centre) is from a sample
        let cover = 0;
        for (const q of W.raw || []) {
            const u = toChart(D, q[0], q[1]);
            let dmin = Infinity;
            for (const p of pts) {
                dmin = Math.min(dmin, distOf(geom, gap(geom, u[0], u[1], p[0], p[1])));
                if (dmin <= cover) break;
            }
            cover = Math.max(cover, dmin);
        }
        step = Math.max(step, 1.1 * cover);
        R = { pts, centre: [c[0], c[1]], centreX: [c[3], c[4]], radius: rad + step, step };
    }
    REGIONS.set(D, R);
    return R;
}

/**
 * the orbit points of the centre c (group coordinates) within reach (the metric, in the
 * chart) of F's window: [{x, y, ux, uy, s}] with s the orientation's sign of the element
 * taking c there, 0 where two walks disagree
 */
function orbitNear(D, Rg, c, reach) {
    const geom = D.geometry;
    const maps = D.sideMaps;
    const inv = maps.map(sideMapInverse);
    const signs = maps.map(m => m.anti ? -1 : 1);
    const keyOf = (x, y) => Math.round(x * 1e7 / D.cell) + ',' + Math.round(y * 1e7 / D.cell);
    const near = (ux, uy, r) => distOf(geom, gap(geom, ux, uy, Rg.centre[0], Rg.centre[1])) <= r;
    const u0 = toChart(D, c[0], c[1]);
    const pts = new Map([[keyOf(c[0], c[1]), { x: c[0], y: c[1], ux: u0[0], uy: u0[1], s: 1 }]]);
    let front = [...pts.values()];
    const p = [0, 0];
    for (let it = 0; it < 80 && front.length && pts.size < 20000; it++) {
        const next = [];
        for (const q of front) for (let i = 0; i < maps.length; i++) for (const m of [maps[i], inv[i]]) {
            sideMapApply(m, q.x, q.y, p);
            if (!Number.isFinite(p[0] + p[1])) continue;
            const u = toChart(D, p[0], p[1]);
            if (geom === 1 && u[0]*u[0] + u[1]*u[1] >= 1) continue;
            if (!near(u[0], u[1], reach + 2 * Rg.radius)) continue;
            const k = keyOf(p[0], p[1]), s = q.s * signs[i];
            const o = pts.get(k);
            if (o) { if (o.s !== s) o.s = 0; continue; }
            const e = { x: p[0], y: p[1], ux: u[0], uy: u[1], s };
            pts.set(k, e); next.push(e);
        }
        front = next;
    }
    // those within reach of the window's samples (a thin wedge's centre ball holds far more)
    const out = [];
    for (const q of pts.values()) {
        if (!near(q.ux, q.uy, reach)) continue;
        let dmin = Infinity;
        for (const s of Rg.pts) {
            dmin = Math.min(dmin, distOf(geom, gap(geom, q.ux, q.uy, s[0], s[1])));
            if (dmin <= reach - Rg.radius) break;
        }
        if (dmin <= reach - Rg.radius + Rg.step) out.push(q);
    }
    return out;
}

// ---- the field -----------------------------------------------------------------------------

const ORBITS = new WeakMap();
/**
 * the centres, the radius and the orbit points of a seed and freq (the coefficients aside):
 * cached for D, as the search probes one seed at many amplitudes
 */
function bumpLayout(D, seed, freq) {
    let byKey = ORBITS.get(D);
    if (!byKey) { byKey = new Map(); ORBITS.set(D, byKey); }
    const key = seed + ':' + freq;
    let lay = byKey.get(key);
    if (lay) return lay;
    const Rg = bumpRegion(D);
    if (!Rg) return null;
    const geom = D.geometry;
    const rnd = ofSeeded((Math.imul(seed, 2246822519) ^ 0x3c6ef372) >>> 0);
    const nc = 2 + 2 * freq;
    const centres = [];
    for (let i = 0; i < nc; i++) {
        const s = Rg.pts[Math.floor(rnd() * Rg.pts.length)];
        const W = ofWindowSamples(D);
        const f = ofFoldInto(D, s[3] + W.h * (rnd() - 0.5), s[4] + W.h * (rnd() - 0.5));
        centres.push(f.ok ? [f.x, f.y] : [s[3], s[4]]);
    }
    let r = (0.8 + 0.8 * rnd()) * Rg.radius / Math.sqrt(freq);
    if (geom === 2) r = Math.min(r, 0.9 * Math.PI);
    // the orbit points; past OB_MAX_POINTS the radius shrinks
    let pts = null;
    for (let tries = 0; tries < 12; tries++) {
        pts = [];
        centres.forEach((c, i) => { for (const q of orbitNear(D, Rg, c, r + Rg.radius)) pts.push({ ...q, i }); });
        if (pts.length <= OB_MAX_POINTS) break;
        r *= 0.85;
    }
    if (pts.length > OB_MAX_POINTS) pts = pts.filter(q => q.i < 2).slice(0, OB_MAX_POINTS);
    lay = { centres, r, deltaR: gapOf(geom, r), pts };
    byKey.set(key, lay);
    if (byKey.size > 64) byKey.delete(byKey.keys().next().value);
    return lay;
}

/** grad a and grad b (unit coefficients' sums) at u into ga, gb, and lambda^2 */
function gradients(B, ux, uy, ga, gb) {
    const geom = B.geometry, P = B.P, n = B.n, dr = B.deltaR, g = [0, 0];
    let ax = 0, ay = 0, bx = 0, by = 0;
    for (let q = 0; q < n; q++) {
        const qx = P[4*q], qy = P[4*q + 1];
        const d = gapGrad(geom, ux, uy, qx, qy, qx*qx + qy*qy, g);
        const t = d / dr;
        if (t >= 1) continue;
        const w = -3 * (1 - t) * (1 - t) / dr;
        ax += P[4*q + 2] * w * g[0]; ay += P[4*q + 2] * w * g[1];
        bx += P[4*q + 3] * w * g[0]; by += P[4*q + 3] * w * g[1];
    }
    ga[0] = ax; ga[1] = ay; gb[0] = bx; gb[1] = by;
    if (geom === 0) return 1;
    const u2 = ux*ux + uy*uy, l = 2 / (geom === 1 ? Math.max(1 - u2, 1e-12) : 1 + u2);
    return l * l;
}

/**
 * the bump field and its map of the orbifold, ready to evaluate (bumpFieldMap) and to send to
 * the GPU (bumpFieldUniforms):
 *   P          the orbit points, 4 numbers each: u, alpha, beta (with the element's sign)
 *   n, deltaR  their count, the gap at the bumps' radius
 *   ka, kb     the scales of grad a and J grad b (amp, curl and the derivative's RMS)
 *   L, K, c    the plane's multiplier (the identity on a curved group)
 * null where the group has no window of F (the torus)
 */
export function makeBumpField(D, { seed = 1, freq = 1, morph = 0, amp = 3, curl = 0.5, multiplier = OF_IDENTITY, table = null, squeeze = OF_SQUEEZE } = {}) {
    if (!D.sides || !D.sideMaps) return null;
    const lay = bumpLayout(D, Math.round(seed), Math.max(1, Math.round(freq)));
    if (!lay) return null;
    // the coefficients: seed's, turned toward seed + 1's by morph
    const coef = (s) => { const r = ofSeeded((Math.imul(s, 3266489917) ^ 0x27d4eb2f) >>> 0); return lay.centres.map(() => [2*r() - 1, 2*r() - 1]); };
    const C0 = coef(Math.round(seed)), C1 = coef(Math.round(seed) + 1);
    const ca = Math.cos(0.5 * Math.PI * morph), sa = Math.sin(0.5 * Math.PI * morph);
    const n = lay.pts.length;
    const P = new Float64Array(4 * n);
    lay.pts.forEach((q, k) => {
        const al = ca * C0[q.i][0] + sa * C1[q.i][0], be = ca * C0[q.i][1] + sa * C1[q.i][1];
        P.set([q.ux, q.uy, al, be * q.s], 4 * k);
    });
    const B = { D, geometry: D.geometry, n, P, deltaR: lay.deltaR, r: lay.r, ka: 0, kb: 0 };
    // the derivative's RMS of grad a / lambda^2 and of J grad b / lambda^2 over F's window
    const Rg = bumpRegion(D);
    const stride = Math.max(1, Math.floor(Rg.pts.length / NORM_SAMPLES));
    const eta = 1e-4 * Rg.radius;
    const ga = [0, 0], gb = [0, 0], va = [[0, 0], [0, 0], [0, 0], [0, 0]], vb = [[0, 0], [0, 0], [0, 0], [0, 0]];
    let sa2 = 0, sb2 = 0, sw = 0;
    for (let i = 0; i < Rg.pts.length; i += stride) {
        const [ux, uy, w] = Rg.pts[i];
        const offs = [[eta, 0], [-eta, 0], [0, eta], [0, -eta]];
        offs.forEach((o, j) => {
            const l2 = gradients(B, ux + o[0], uy + o[1], ga, gb);
            va[j][0] = ga[0] / l2; va[j][1] = ga[1] / l2;
            vb[j][0] = -gb[1] / l2; vb[j][1] = gb[0] / l2;
        });
        const fro = (v) => {
            const a = (v[0][0] - v[1][0]) / (2*eta), b = (v[2][0] - v[3][0]) / (2*eta), c = (v[0][1] - v[1][1]) / (2*eta), d = (v[2][1] - v[3][1]) / (2*eta);
            return a*a + b*b + c*c + d*d;
        };
        sa2 += w * fro(va); sb2 += w * fro(vb); sw += w;
    }
    const na = Math.sqrt(sa2 / Math.max(sw, 1e-300)), nb = Math.sqrt(sb2 / Math.max(sw, 1e-300));
    B.ka = na > 1e-30 ? amp * (1 - curl) / na : 0;
    B.kb = nb > 1e-30 ? amp * curl / nb : 0;
    // the plane's multipliers but c + v (a field of compact support sends most of F to c)
    const tab = table || multiplierTable(D);
    const ok = !D.curved && tab.has(multiplier) && tab.get(multiplier).across > 0;
    const M = D.curved
        ? { L: [1, 0, 0, 1], K: [1, 0, 0, 1], c: [0, 0], multiplier: OF_IDENTITY, substituted: multiplier !== OF_IDENTITY }
        : orbifoldMultiplier(D, tab, ok ? multiplier : OF_IDENTITY, squeeze);
    if (!D.curved && !ok) M.substituted = multiplier !== OF_IDENTITY;
    Object.assign(B, { L: M.L, K: M.K, c: M.c, multiplier: M.multiplier, substituted: M.substituted });
    return B;
}

/** the field at u (the chart; inside the disk) into out: amp ((1 - curl) grad a + curl J grad b) in the metric */
export function bumpFieldAtChart(B, ux, uy, out) {
    const ga = [0, 0], gb = [0, 0];
    const l2 = gradients(B, ux, uy, ga, gb);
    out[0] = (B.ka * ga[0] - B.kb * gb[1]) / l2;
    out[1] = (B.ka * ga[1] + B.kb * gb[0]) / l2;
    return out;
}

/**
 * the map of the orbifold into out, in the group's coordinates: the plane's x -> c + L (x - c)
 * + K v(x), the disk's and the sphere's geodesic step (a point outside the disk taken as its
 * mirror image in the absolute)
 */
export function bumpFieldMap(B, x, y, out) {
    const D = B.D;
    let [ux, uy] = toChart(D, x, y);
    if (B.geometry === 1) { const r2 = ux*ux + uy*uy; if (r2 >= 1) { ux /= r2 * (1 + 1e-12); uy /= r2 * (1 + 1e-12); } }
    bumpFieldAtChart(B, ux, uy, out);
    if (B.geometry === 0) {
        const vx = out[0] * D.chartS, vy = out[1] * D.chartS, { L, K, c } = B, dx = x - c[0], dy = y - c[1];
        out[0] = c[0] + L[0]*dx + L[1]*dy + K[0]*vx + K[1]*vy;
        out[1] = c[1] + L[2]*dx + L[3]*dy + K[2]*vx + K[3]*vy;
        return out;
    }
    expMap(B.geometry, ux, uy, out[0], out[1], out);
    out[0] = D.chartC[0] + D.chartS * out[0];
    out[1] = D.chartC[1] + D.chartS * out[1];
    return out;
}

/**
 * the uniforms of the GPU's chunk (lib/shaders/orbifoldBumps.glsl.mjs): the orbit points as
 * vec4 (u, alpha, beta), the geometry, the gap at the radius, the scales, the chart
 * (centre, scale) and the plane's multiplier (column major)
 */
export function bumpFieldUniforms(B) {
    const pts = new Float32Array(4 * OB_MAX_POINTS);
    pts.set(B.P.subarray(0, 4 * Math.min(B.n, OB_MAX_POINTS)));
    const col = (M) => new Float32Array([M[0], M[2], M[1], M[3]]);
    return {
        uObPoint:    pts,
        uObCount:    Math.min(B.n, OB_MAX_POINTS),
        uObGeometry: B.geometry,
        uObDeltaR:   B.deltaR,
        uObKa:       B.ka,
        uObKb:       B.kb,
        uObChart:    [B.D.chartC[0], B.D.chartC[1], B.D.chartS],
        uObL:        col(B.L),
        uObK:        col(B.K),
        uObC:        [B.c[0], B.c[1]],
    };
}
