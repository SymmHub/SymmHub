/*
  tests/attractors/smooth_gpu.mjs — SymChaos smooth attractor on the GPU
  (docs/symchaos_smooth_attractor_plan.md, phase B).

    node tests/attractors/smooth_gpu.mjs

    1. the chunk's limits are the library's: SMOOTH_K (the default and every program size),
       the sides, the crossings, the plane's type
    2. the programs: every attractor's iterator has a plain program and a smooth one for each
       size of SMOOTH_GPU_COPIES; one main (iterator_main.glsl.mjs), the attractor's frags
       none; the smooth ones define SMOOTH_COPIES and their SMOOTH_K, and put the library's
       chunk before the attractor's frag; getIteratorProgram(gl, k) takes the size k; the
       colour passes include the word's chunk; the 'H' variants (k + 'H', the rule 'subgroup
       domain') define SMOOTH_CELLS and have the subgroup's chunk and the main's cell hooks
    3. the uniforms (smoothUniforms): the mode, the mirrors, the sides and pairings, the
       geometry; mode 0 without a plan, with every side a mirror, without GPU data
    4. the shader's step, ported line for line to JS and run on the uniforms (float32, as the
       GPU gets them): the copies, their codes and weights are the CPU's (smoothCopies), the
       mean, the equivariant mean and shortest (the fold kept as a Moebius map, the walk to
       the nearest copy as a code) its smoothPoint; no point of F has more copies than the
       program's size (plan.gpu.copies, sampled)
    5. the word in w: the code round trips, a float holds it (base^maxDepth <= 2^24), the
       class passes' decode (smoothWordCode, smoothWordTop) gives the sides first crossed
       first
    6. the engine: the GPU smooths when the plan has GPU data (the CPU otherwise), with the
       program of the plan's size, by the rule 'subgroup domain' its 'H' variant with the
       subgroup's data and no word
    7. the subgroup's domain (phase D): the shader's step with the cells, ported, on points of F
       of every class, is the CPU's smoothCellPoint (mean, equivariant; shortest is the mean)

  Wallpaper, frieze, KLM and spherical groups, widths 0.03, 0.1 and 0.25 of F's radius.
*/

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const G = await import('../../lib/grouplib/grouplib.js');
const { iPoint, SPLANE_PLANE } = await import('../../lib/invlib/invlib.js');
const { ShaderFragments } = await import('../../lib/shaders/shaders.js');
const quiet = (fn) => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; try { return fn(); } finally { console.log = l; console.warn = w; console.error = e; } };

const tot = { programs: 0, groups: 0, points: 0, near: 0, copies: 0, mostCopies: 0, words: 0, shortest: 0, subgroups: 0, cellSteps: 0, cellSelf: 0 };

// ═════════════════════════════════════════════════════════════════════════════
//  1. the limits
// ═════════════════════════════════════════════════════════════════════════════
const chunk = ShaderFragments.smoothCopies;
const define = (name) => {
    const m = chunk.match(new RegExp(`#define ${name} (\\S+)`));
    assert.ok(m, `the chunk defines ${name}`);
    return Number(m[1]);
};
assert.equal(define('SMOOTH_K'), G.SMOOTH_MAX_COPIES, 'the default size: the CPU\'s copies');
assert.match(chunk, /#ifndef SMOOTH_K\s*#define SMOOTH_K/, 'a program may set SMOOTH_K');
assert.equal(define('SMOOTH_MAX_SIDES'), G.SMOOTH_MAX_SIDES);
assert.equal(define('SMOOTH_MAX_DEPTH'), G.SMOOTH_MAX_DEPTH);
assert.equal(define('SC_PLANE'), SPLANE_PLANE, 'a side of type SC_PLANE is a line');
assert.deepEqual([...G.SMOOTH_GPU_COPIES].sort((a, b) => a - b), [...G.SMOOTH_GPU_COPIES], 'the sizes ascend');
assert.equal(G.SMOOTH_GPU_COPIES[G.SMOOTH_GPU_COPIES.length - 1], G.SMOOTH_MAX_COPIES, 'the largest the CPU\'s');
assert.ok(G.SMOOTH_MAX_SIDES < 31, 'the mirror and reversing flags are bits of an int');
assert.match(chunk, /uniform vec4  uSmoothSides\[SMOOTH_MAX_SIDES\]/);
assert.match(chunk, /uniform vec4  uSmoothMobius\[2 \* SMOOTH_MAX_SIDES\]/);
// the copies' array is declared in the step, after the early exit, not in the program's scope
const stepSrc = chunk.slice(chunk.indexOf('int smoothStep('));
assert.ok(stepSrc.indexOf('vec3 cp[SMOOTH_K];') > stepSrc.indexOf('if(!near || !(rho0 > 0.)) return 1;'), 'the array after the exit');
assert.ok(!/^\S.*\[SMOOTH_K\]/m.test(chunk.slice(0, chunk.indexOf('int smoothStep('))), 'no array of copies in the program\'s scope');

// ═════════════════════════════════════════════════════════════════════════════
//  2. the programs
// ═════════════════════════════════════════════════════════════════════════════
{
    // a context that records the sources and links nothing
    const sources = new Map();
    let nextId = 0;
    const gl = {
        VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: 3, COMPILE_STATUS: 4,
        getExtension: () => null,
        createShader: (type) => ({ type, id: nextId++ }),
        shaderSource: (sh, src) => { sh.src = src; },
        compileShader() {},
        createProgram: () => ({ shaders: [] }),
        attachShader: (pr, sh) => pr.shaders.push(sh),
        linkProgram: (pr) => { pr.linked = true; lastLinked = pr; },
        getProgramParameter: () => false,
        getShaderParameter: () => true,
        getProgramInfoLog: () => '',
        getShaderInfoLog: () => '',
        deleteProgram() {},
    };
    let lastLinked = null;
    const { AttPrograms } = await import('../../apps/attractors/js/modules.js');
    const fsOf = (name) => {
        if (!sources.has(name)) {
            lastLinked = null;
            quiet(() => AttPrograms.getProgram(gl, name));
            assert.ok(lastLinked, `${name} linked`);
            sources.set(name, lastLinked.shaders.find(s => s.type === gl.FRAGMENT_SHADER).src);
        }
        return sources.get(name);
    };
    const names = AttPrograms.getProgramNames();
    const mains = (src) => (src.match(/\bvoid\s+main\s*\(/g) || []).length;
    const iterators = names.filter(n => /^iterator[A-Z]\w*$/.test(n) && !/Smooth/.test(n));
    assert.deepEqual(iterators.sort(), ['iteratorClifford', 'iteratorConradi', 'iteratorDeJong', 'iteratorFieldIcons', 'iteratorMandelbrot', 'iteratorOrbifoldBumps', 'iteratorOrbifoldField', 'iteratorTinkerbell']);
    const S = (await import('../../apps/attractors/js/shaders/modules.js')).Shaders;
    assert.equal(mains(S.iterator_main_frag), 1, 'the shared main');
    for (const [k, v] of Object.entries(S)) {
        if (/^iterator_\w+_frag$/.test(k) && k !== 'iterator_main_frag') assert.equal(mains(v), 0, `${k} has no main`);
    }
    for (const name of iterators) {
        const plain = fsOf(name);
        assert.equal(mains(plain), 1, `${name}: one main`);
        assert.ok(!plain.includes('#define SMOOTH_COPIES') && !plain.includes('int smoothStep('), `${name}: no smoothing`);
        for (const k of G.SMOOTH_GPU_COPIES) {
            const sm = fsOf(`${name}Smooth${k}`);
            tot.programs++;
            assert.equal(mains(sm), 1, `${name}Smooth${k}: one main`);
            assert.ok(sm.includes(`#define SMOOTH_COPIES 1\n#define SMOOTH_K ${k}\n`), `${name}Smooth${k} defines its size`);
            assert.ok(sm.indexOf(`#define SMOOTH_K ${k}`) < sm.indexOf('#ifndef SMOOTH_K'), 'the size before the chunk\'s default');
            const step = sm.indexOf('int smoothStep('), iter = sm.search(/vec2\s+iterate\s*\(/), main = sm.search(/\bvoid\s+main\s*\(/);
            assert.ok(step > 0 && iter > step && main > iter, `${name}Smooth${k}: the chunk, the attractor, the main`);
            assert.ok(sm.indexOf('vec2 cMul(') < step, 'the complex chunk before');
            assert.match(sm, /vec2 smoothMap\(vec2 z\)\{/, 'the main defines the map');
            assert.ok(!sm.includes('#define SMOOTH_CELLS'), `${name}Smooth${k}: no cells`);
            // the subgroup's domain: its chunk before the step, the hooks in the main
            const sh = fsOf(`${name}Smooth${k}H`);
            tot.programs++;
            assert.equal(mains(sh), 1, `${name}Smooth${k}H: one main`);
            assert.ok(sh.includes(`#define SMOOTH_K ${k}\n#define SMOOTH_CELLS 1\n#define NO_FOLD_CODE 1\n`), `${name}Smooth${k}H: its defines`);
            const hStep = sh.indexOf('int smoothStep('), cellT = sh.indexOf('void subCellTransform(');
            assert.ok(cellT > 0 && cellT < hStep, `${name}Smooth${k}H: the subgroup's chunk before the step`);
            assert.match(sh, /vec2 smoothCellMove\(int cls, vec2 p, bool inverse\)\{/, 'the main moves to the cells');
            assert.match(sh, /scCell0 = uSmoothCellW \? int\(p0\.w \+ 0\.5\) : 0;/, 'the class from w');
        }
        // the attractor picks the program of the size
        const att = name.replace('iterator', '');
        const file = { Clifford: 'clifford', Conradi: 'conradi', DeJong: 'dejong', FieldIcons: 'field_icons', Mandelbrot: 'mandelbrot', OrbifoldField: 'orbifold_field', OrbifoldBumps: 'orbifold_field', Tinkerbell: 'tinkerbell' }[att];
        const src = readFileSync(new URL(`../../apps/attractors/js/attractor_${file}.js`, import.meta.url), 'utf8');
        // the Orbifold Field's two programs: the name of the field that runs
        const picks = file === 'orbifold_field'
            ? src.includes(`'${name}'`) && src.includes(`smooth ? name + 'Smooth' + smooth : name`)
            : src.includes(`smooth ? '${name}Smooth' + smooth : '${name}'`);
        assert.ok(picks, `attractor_${file}.js: getIteratorProgram(gl, k)`);
    }
    for (const prog of ['symmetrizationClass', 'foldCounters', 'symmetrizationClassK']) {
        assert.match(fsOf(prog), /int smoothWordClass\(int cls, int code\)|int smoothWordCode\(float w\)/, `${prog} has the word's chunk`);
    }
    assert.match(fsOf('symmetrizationClass'), /int cls = smoothWordClass\(uClassStart, smoothWordCode\(p0\.w\)\);/);
}

// ═════════════════════════════════════════════════════════════════════════════
//  3 and 4: the uniforms and the shader's step in JS
// ═════════════════════════════════════════════════════════════════════════════
// the step of smoothCopies.glsl.mjs, line for line, on the uniforms
function shaderStep(u, K, x, fx0, map, rnd, cell = null) {
    const m = u.uSmoothSideCount, delta = u.uSmoothDelta;
    const mirror = (i) => ((u.uSmoothMirrors >> i) & 1) !== 0;
    const dist = (j, p) => {
        const s = u.uSmoothSides.subarray(4 * j, 4 * j + 4);
        if (Math.trunc(s[3] + 0.5) === SPLANE_PLANE) return p[0] * s[0] + p[1] * s[1] - s[2];
        const d = Math.hypot(p[0] - s[0], p[1] - s[1]) - Math.abs(s[2]);
        return s[2] > 0 ? d : -d;
    };
    const mul = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
    const div = (a, b) => { const d = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
    const transform = (i, p, inverse) => {
        const M = u.uSmoothMobius.subarray(8 * i, 8 * i + 8);
        const a = [M[0], M[1]], b = [M[2], M[3]], c = [M[4], M[5]], d = [M[6], M[7]];
        const rev = ((u.uSmoothReversing >> i) & 1) !== 0;
        if (!inverse) {
            const w = rev ? [p[0], -p[1]] : p;
            const num = mul(a, w), den = mul(c, w);
            return div([num[0] + b[0], num[1] + b[1]], [den[0] + d[0], den[1] + d[1]]);
        }
        const dp = mul(d, p), cp = mul(c, p);
        const w = div([dp[0] - b[0], dp[1] - b[1]], [a[0] - cp[0], a[1] - cp[1]]);
        return rev ? [w[0], -w[1]] : w;
    };
    const step = (t) => { if (t <= -1) return 0; if (t >= 1) return 1; const v = 0.5 * (t + 1); return v * v * v * (v * (6 * v - 15) + 10); };
    const rho = (p) => {
        let r = 1;
        for (let j = 0; j < m; j++) {
            const d = dist(j, p);
            if (mirror(j)) { if (d > 1e-5) return 0; continue; }
            if (d >= delta) return 0;
            r *= step(-d / delta);
        }
        return r;
    };
    const base = m + 1;
    const depthOf = (code) => { let n = 0; for (; code > 0; code = Math.floor(code / base)) n++; return n; };
    const carryBack = (code, p) => { for (; code > 0; code = Math.floor(code / base)) p = transform(code % base - 1, p, true); return p; };
    // the mean
    const g = u.uSmoothGeometry, A = u.uSmoothAbsolute;
    let acc = [0, 0, 0], outside = 0;
    const meanAdd = (p, w) => {
        if (g === 0) { acc[0] += w * p[0]; acc[1] += w * p[1]; return; }
        let q = [(p[0] - A[0]) / A[2], (p[1] - A[1]) / A[2]], r2 = q[0] * q[0] + q[1] * q[1];
        if (g === 1) {
            if (r2 > 1) { q = [q[0] / r2, q[1] / r2]; r2 = 1 / r2; outside += w; } else outside -= w;
            const d = Math.max(1 - r2, 1e-7);
            acc[0] += w * 2 * q[0] / d; acc[1] += w * 2 * q[1] / d; acc[2] += w * (1 + r2) / d;
        } else {
            acc[0] += w * 2 * q[0] / (1 + r2); acc[1] += w * 2 * q[1] / (1 + r2); acc[2] += w * (r2 - 1) / (1 + r2);
        }
    };
    const meanEnd = (total) => {
        if (g === 0) return [acc[0] / total, acc[1] / total];
        let P = acc.slice(), q;
        if (g === 1) {
            const s = Math.sqrt(Math.max(1e-30, P[2] * P[2] - P[0] * P[0] - P[1] * P[1]));
            P = P.map(v => v / s);
            q = [P[0] / (1 + P[2]), P[1] / (1 + P[2])];
            if (outside > 0) { const r2 = q[0] * q[0] + q[1] * q[1]; if (r2 > 0) q = [q[0] / r2, q[1] / r2]; }
        } else {
            const len = Math.hypot(...P);
            if (len > 0) P = P.map(v => v / len);
            q = [P[0] / (1 - P[2]), P[1] / (1 - P[2])];
        }
        return [A[0] + A[2] * q[0], A[1] + A[2] * q[1]];
    };

    // shortest: the gap, the fold kept as a Moebius map, the walk to the nearest copy
    const gap = (p, q) => {
        if (g === 0) return (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
        let a = [(p[0] - A[0]) / A[2], (p[1] - A[1]) / A[2]], b = [(q[0] - A[0]) / A[2], (q[1] - A[1]) / A[2]];
        let a2 = a[0] * a[0] + a[1] * a[1], b2 = b[0] * b[0] + b[1] * b[1];
        const d2 = () => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
        if (g === 1) {
            if (a2 > 1) { a = [a[0] / a2, a[1] / a2]; a2 = 1 / a2; }
            if (b2 > 1) { b = [b[0] / b2, b[1] / b2]; b2 = 1 / b2; }
            return d2() / (Math.max(1 - a2, 1e-12) * Math.max(1 - b2, 1e-12));
        }
        return d2() / ((1 + a2) * (1 + b2));
    };
    const add = (x, y) => [x[0] + y[0], x[1] + y[1]];
    const conj = (x) => [x[0], -x[1]];
    const applyInverse = (G, p) => {
        const w = div([mul(G.d, p)[0] - G.b[0], mul(G.d, p)[1] - G.b[1]], [G.a[0] - mul(G.c, p)[0], G.a[1] - mul(G.c, p)[1]]);
        return G.r ? conj(w) : w;
    };
    const after = (j, G) => {
        const M = u.uSmoothMobius.subarray(8 * j, 8 * j + 8);
        const na = [M[0], M[1]], nb = [M[2], M[3]], nc = [M[4], M[5]], nd = [M[6], M[7]];
        const rj = ((u.uSmoothReversing >> j) & 1) !== 0;
        let { a, b, c, d } = G;
        if (rj) { a = conj(a); b = conj(b); c = conj(c); d = conj(d); }
        const H = { a: add(mul(na, a), mul(nb, c)), b: add(mul(na, b), mul(nb, d)),
                    c: add(mul(nc, a), mul(nd, c)), d: add(mul(nc, b), mul(nd, d)), r: G.r !== rj };
        const sc = Math.max(Math.hypot(...H.a), Math.hypot(...H.b), Math.hypot(...H.c), Math.hypot(...H.d));
        if (sc > 0) for (const k of ['a', 'b', 'c', 'd']) H[k] = [H[k][0] / sc, H[k][1] / sc];
        return H;
    };
    const fold = (p, G) => {
        for (let it = 0; it < 32; it++) {
            let moved = false;
            for (let j = 0; j < m; j++) {
                if (dist(j, p) > 1e-5) { p = transform(j, p, false); if (G) G.map = after(j, G.map); moved = true; }
            }
            if (!moved) break;
        }
        return p;
    };
    const nearest = (b, a) => {
        let best = gap(b, a), code = 0;
        for (let s = 0; s < u.uSmoothMaxDepth; s++) {
            let bi = -1, gp = best * (1 - 1e-6);
            for (let i = 0; i < m; i++) {
                const c = transform(i, b, false);
                if (!Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
                const d = gap(c, a);
                if (d < gp) { gp = d; bi = i; }
            }
            if (bi < 0) break;
            code = code * base + bi + 1;
            best = gp;
            a = transform(bi, a, true);
        }
        for (; code > 0; code = Math.floor(code / base)) b = transform(code % base - 1, b, false);
        return b;
    };

    // the subgroup's domain (SMOOTH_CELLS): the includer's hooks, the class of a code
    const cellMove = (c, p, inverse) => {
        if (c <= 0) return p;
        const q = iPoint([p[0], p[1], 0, 0]);
        return (inverse ? cell.cells[c].inverseTransform(q) : cell.cells[c].transform(q)).v.slice(0, 2);
    };
    const cellOf = (code) => {
        const depth = depthOf(code);
        let pw = 1;
        for (let s = 1; s < depth; s++) pw *= base;
        let c = cell.cls;
        for (let s = 0; s < depth; s++) {
            const d = Math.floor(code / pw);
            code -= d * pw;
            pw = Math.floor(pw / base);
            c = cell.next[c][d - 1];
        }
        return c;
    };
    const z0 = x;
    if (cell && cell.cls > 0) x = cellMove(cell.cls, z0, true);

    const res = { n: 1, fx: fx0, code: 0, copies: [], truncated: false };
    let rho0 = 1, near = false;
    for (let j = 0; j < m; j++) {
        const d = dist(j, x);
        if (d > 1e-5) { res.n = 0; return res; }
        if (mirror(j) || d <= -delta) continue;
        near = true;
        rho0 *= step(-d / delta);
    }
    if (!near || !(rho0 > 0)) return res;
    const random = u.uSmoothMode === 1, carry = u.uSmoothMode === 3, shortest = u.uSmoothMode === 4;
    const cp = [[x[0], x[1], 0]];
    res.copies.push({ x: x[0], y: x[1], code: 0, rho: rho0 });
    let total = rho0, drawn = x;
    if (!random && !shortest) meanAdd(fx0, rho0);
    for (let k = 0; k < K && k < cp.length; k++) {
        const c = cp[k];
        if (depthOf(c[2]) >= u.uSmoothMaxDepth) continue;
        for (let i = 0; i < m; i++) {
            if (mirror(i)) continue;
            const d = dist(i, c);
            if (d <= -delta || d >= delta) continue;
            const z = transform(i, c, false);
            if (!Number.isFinite(z[0]) || !Number.isFinite(z[1])) continue;
            if (cp.some(q => Math.abs(q[0] - z[0]) + Math.abs(q[1] - z[1]) < u.uSmoothSame)) continue;
            const r = rho(z);
            if (!(r > 0)) continue;
            if (cp.length >= K) { res.truncated = true; continue; }
            const zc = c[2] * base + i + 1;
            cp.push([z[0], z[1], zc]);
            res.copies.push({ x: z[0], y: z[1], code: zc, rho: r });
            total += r;
            if (cell) {
                const ck = cellOf(zc);
                const zh = cellMove(ck, z, false);
                const self = Math.abs(zh[0] - z0[0]) + Math.abs(zh[1] - z0[1]) < u.uSmoothSame;
                if (random) {
                    if (rnd(cp.length) * total < r) { drawn = zh; res.code = self ? 0 : zc; }
                } else if (self) {
                    meanAdd(fx0, r);
                } else {
                    let f = map(zh);
                    if (carry) f = cellMove(cell.cls, carryBack(zc, cellMove(ck, f, true)), false);
                    meanAdd(f, r);
                }
            } else if (random) {
                if (rnd(cp.length) * total < r) { drawn = z; res.code = zc; }
            } else if (!shortest) {
                let f = map(z);
                if (carry) f = carryBack(zc, f);
                meanAdd(f, r);
            }
        }
    }
    res.n = cp.length;
    if (res.n <= 1) return res;
    if (shortest) {
        let kb = 0, wb = rho0;
        for (let k = 1; k < res.n; k++) { const r = rho(cp[k]); if (r > wb) { wb = r; kb = k; } }
        const ga = { map: { a: [1, 0], b: [0, 0], c: [0, 0], d: [1, 0], r: false } };
        const img = cp.map((c, k) => fold(k === 0 ? fx0 : map(c), k === kb ? ga : null));
        let anchor = img[kb];
        for (let pass = 0; pass < 2; pass++) {
            acc = [0, 0, 0]; outside = 0;
            for (let k = 0; k < res.n; k++) {
                const c = (pass === 0 && k === kb) ? anchor : nearest(img[k], anchor);
                meanAdd(c, k === 0 ? rho0 : rho(cp[k]));
            }
            anchor = meanEnd(total);
        }
        res.fx = applyInverse(ga.map, anchor);
        return res;
    }
    if (random) { if (res.code !== 0) res.fx = map(drawn); }
    else res.fx = meanEnd(total);
    return res;
}

const GROUPS = [
    ['Group_WP', { type: '442', a: 0.9, b: 0.5, c: 0, angle_a: 0, angle_b: 90 }],
    ['Group_WP', { type: '333', a: 0.52, b: 0.5, c: 0, angle_a: 0, angle_b: 90 }],
    ['Group_WP', { type: 'XX', a: 0.4, b: 0.5, c: 0, angle_a: 0, angle_b: 90 }],
    ['Group_WP', { type: '22X', a: 0.4, b: 0.5, c: 0, angle_a: 0, angle_b: 90 }],
    ['Group_WP', { type: '3*3', a: 0.9, b: 0.5, c: 0, angle_a: 0, angle_b: 90 }],
    ['Group_WP', { type: '632', domainShape: '6-2-3-2 kite', a: 0.4, b: 0.5, c: 0, angle_a: 0, angle_b: 90 }],
    ['Group_WP', { type: '632', a: 0.4, b: 0.5, c: 0, angle_a: 0, angle_b: 90 }],
    ['Group_Frieze', { type: '22∞', a: 0.4 }],
    ['Group_Frieze', { type: '∞x', a: 0.4 }],
    ['Group_KLM', { s: false, K: 2, L: 7, M: 3, hasR: false }],
    ['Group_KLM', { s: false, K: 3, L: 4, M: 3, hasR: false }],
    ['Group_Spherical', { type: 'nx', n: 3, subtype: 0, centered: false }],
    ['Group_Spherical', { type: 'nn', n: 6, subtype: 0, centered: true }],
];
const WIDTHS = [0.03, 0.1, 0.25];
const N = 400;

// a small random generator, for points the same on every run
function lcg(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

{
    // off: no plan, every side a mirror, no GPU data
    assert.deepEqual(G.smoothUniforms(null), { uSmoothMode: 0 });
    const mirrors = quiet(() => new G.Group_WP({ type: '*442', a: 0.9, b: 0.5, c: 0, angle_a: 0, angle_b: 90 }).getGroup());
    const mp = G.makeSmoothPlan(mirrors, { mode: 'mean', width: 0.1 });
    assert.equal(mp.paired, 0);
    assert.equal(G.smoothUniforms(mp).uSmoothMode, 0, 'every side a mirror: off');
    const g442 = quiet(() => new G.Group_WP(GROUPS[0][1]).getGroup());
    const p442 = G.makeSmoothPlan(g442, { mode: 'mean', width: 0.1 });
    assert.equal(G.smoothUniforms({ ...p442, gpu: null }).uSmoothMode, 0, 'no GPU data: off');
}

for (const [cls, params] of GROUPS) {
    const group = quiet(() => new G[cls](params).getGroup());
    const label = `${cls}:${params.type || `${params.K}${params.L}${params.M}`}`;
    tot.groups++;
    // a map of the plane with no symmetry, in the group's coordinates
    const map = (p) => [0.7 * Math.sin(1.3 * p[1]) + 0.3 * p[0] - 0.05, 0.6 * Math.cos(1.1 * p[0]) - 0.2 * p[1] + 0.04];
    const mapRes = (x, y, out) => { const r = map([x, y]); out[0] = r[0]; out[1] = r[1]; return out; };
    for (const width of WIDTHS) {
        for (const mode of ['random', 'mean', 'equivariant', 'shortest']) {
            const plan = G.makeSmoothPlan(group, { mode, width });
            assert.ok(!plan.problem, `${label}: a plan`);
            assert.ok(plan.gpu, `${label}: GPU data`);
            const u = G.smoothUniforms(plan);
            // 3. the uniforms
            assert.equal(u.uSmoothMode, mode === 'random' ? 1 : (plan.shortest ? 4 : (plan.equivariant ? 3 : 2)));
            assert.equal(u.uSmoothDelta, plan.delta);
            assert.equal(u.uSmoothSideCount, plan.m);
            assert.equal(u.uSmoothMaxDepth, plan.maxDepth);
            assert.ok(Math.pow(plan.base, plan.maxDepth) <= (1 << 24), 'a code fits a float');
            for (let i = 0; i < plan.m; i++) assert.equal(((u.uSmoothMirrors >> i) & 1) === 1, !!plan.mirror[i], `${label}: mirror ${i}`);
            assert.equal(u.uSmoothSides.length, 4 * G.SMOOTH_MAX_SIDES);
            assert.equal(u.uSmoothMobius.length, 8 * G.SMOOTH_MAX_SIDES);
            const geom = plan.geometry.kind;
            assert.equal(u.uSmoothGeometry, !(plan.equivariant || plan.shortest) ? 0 : (geom === 'hyperbolic' ? 1 : (geom === 'spherical' ? 2 : 0)));
            const K = plan.gpu.copies;
            assert.ok(G.SMOOTH_GPU_COPIES.includes(K) && K >= plan.copies, `${label}: the program's size holds the sampled copies`);

            // 4. the step on points of F near its sides
            const rnd = lcg(17 + tot.points);
            const buf = G.makeSmoothBuffer(), out = [0, 0];
            const tol = (geom === 'hyperbolic' ? 2e-4 : 2e-5) * plan.R;
            let done = 0, tries = 0;
            while (done < N && tries++ < 50 * N) {
                const a = 2 * Math.PI * rnd(), r = 1.5 * plan.R * Math.sqrt(rnd());
                const f = group.toFundDomain({ pnt: iPoint([plan.centre[0] + r * Math.cos(a), plan.centre[1] + r * Math.sin(a), 0, 0]), maxIterations: 100 });
                if (!f.inDomain) continue;
                const x = [f.pnt.v[0], f.pnt.v[1]];
                const n = G.smoothCopies(plan, x[0], x[1], buf);
                if (n <= 1) { if (done % 4) continue; }   // most of the points near the sides
                done++; tot.points++;
                const gs = shaderStep(u, K, x, map(x), map, () => 0.5);
                assert.ok(!gs.truncated, `${label} w=${width}: no point has more copies than the program holds (${K})`);
                tot.mostCopies = Math.max(tot.mostCopies, n);
                if (n <= 1) { assert.ok(gs.n <= 1, `${label}: no copies`); continue; }
                tot.near++; tot.copies += n;
                assert.equal(gs.n, n, `${label} w=${width} ${mode}: the copies of (${x})`);
                for (let k = 0; k < n; k++) {
                    const c = gs.copies[k];
                    assert.ok(Math.hypot(c.x - buf.x[k], c.y - buf.y[k]) < tol, `${label}: copy ${k} in place`);
                    assert.equal(c.code, G.smoothWordCode(plan, G.copyWord(buf, k)), `${label}: copy ${k}'s code`);
                    assert.ok(Math.abs(c.rho - buf.rho[k]) < 1e-4, `${label}: copy ${k}'s weight`);
                }
                if (mode !== 'random') {
                    G.smoothPoint(plan, buf, x[0], x[1], mapRes, out);
                    const err = Math.hypot(gs.fx[0] - out[0], gs.fx[1] - out[1]);
                    if (mode === 'shortest') tot.shortest++;
                    assert.ok(err < 5 * tol, `${label} w=${width} ${mode}: the mean (${err / plan.R} R)`);
                }
            }
            assert.equal(done, N, `${label}: points of F`);
        }
    }
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. the word in w
// ═════════════════════════════════════════════════════════════════════════════
{
    // the class passes' decode (symmetrization_class.glsl.mjs smooth_word), in JS
    const codeOf = (w) => (w < -0.5) ? Math.trunc(-w - 0.5) : 0;
    const topOf = (code, base) => { let p = 1; for (let s = 0; s < 8; s++) { if (p > Math.trunc(code / base)) break; p *= base; } return p; };
    const digitsOf = (code, base) => {
        const out = [];
        if (code <= 0) return out;
        for (let p = topOf(code, base); p > 0; p = Math.trunc(p / base)) {
            let digit = Math.trunc(code / p);
            digit -= Math.trunc(digit / base) * base;
            out.push(digit - 1);
        }
        return out;
    };
    const rnd = lcg(5);
    for (const m of [2, 3, 4, 5, 6, 8, 12, 30]) {
        const base = m + 1;
        let maxDepth = 0;
        while (maxDepth < G.SMOOTH_MAX_DEPTH && Math.pow(base, maxDepth + 1) <= (1 << 24)) maxDepth++;
        for (let t = 0; t < 400; t++) {
            const len = Math.floor(rnd() * (maxDepth + 1));
            const word = Array.from({ length: len }, () => Math.floor(rnd() * m));
            const code = G.smoothWordCode({ base }, word);
            assert.deepEqual(G.smoothWordOfCode(base, code), word, 'the code round trips');
            const w = Math.fround(-1 - code);
            assert.equal(codeOf(w), code, `a float holds the code (m ${m}, depth ${len})`);
            assert.deepEqual(digitsOf(codeOf(w), base), word, 'the decode: the sides first crossed first');
            tot.words++;
        }
    }
    assert.equal(codeOf(0), 0, 'w 0: no word');
    assert.equal(codeOf(3), 0, 'a class: no word');
}

// ═════════════════════════════════════════════════════════════════════════════
//  6. the engine
// ═════════════════════════════════════════════════════════════════════════════
{
    const gpuSrc = readFileSync(new URL('../../apps/attractors/js/iterator_gpu.js', import.meta.url), 'utf8');
    const uniSrc = gpuSrc.slice(gpuSrc.indexOf('function smoothIteratorUniforms('), gpuSrc.indexOf('function iterate('));
    assert.match(uniSrc, /if \(!plan \|\| !folded\) return null;/, 'by every rule');
    assert.match(uniSrc, /uSmoothWord:\s*!!colorSym && !cells && uni\.uSmoothMode === 1/, 'the word under random with colour, not by the second rule');
    assert.match(uniSrc, /cells \? \{ uSubData: colorSym\.sampler \}/, 'the subgroup\'s data by the second rule');
    assert.match(gpuSrc, /attractor\.getIteratorProgram\(gl, smoothing \? mIterParams\.smooth\.gpu\.copies \+ \(cells \? 'H' : ''\) : 0\)/, 'the program of the plan\'s size');
    assert.match(gpuSrc, /if \(cells\) iterProg\.setUniforms\(\{ uSmoothCellW: classValid \}\);/, 'the class in w once folded');
    const attSrc = readFileSync(new URL('../../apps/attractors/js/IteratedAttractors.js', import.meta.url), 'utf8');
    assert.match(attSrc, /const cpuOnly = smoothing && !mSmoothPlan\.gpu;/, 'the CPU when the plan has no GPU data');
}

// ═════════════════════════════════════════════════════════════════════════════
//  7. the subgroup's domain
// ═════════════════════════════════════════════════════════════════════════════
{
    const { createAttractorColorSym, COLOR_RULE_SUBGROUP_DOMAIN } = await import('../../apps/attractors/js/modules.js');
    const { groupPresentation } = await import('../../lib/grouplib/GroupPresentation.js');
    const { subgroupsData } = await import('../../lib/sublib/src/sublib.js');
    const { Group } = await import('../../lib/invlib/invlib.js');
    const map = (p) => [0.7 * Math.sin(1.3 * p[1]) + 0.3 * p[0] - 0.05, 0.6 * Math.cos(1.1 * p[0]) - 0.2 * p[1] + 0.04];
    const mapRes = (x, y, out) => { const r = map([x, y]); out[0] = r[0]; out[1] = r[1]; return out; };
    for (const [cls, params] of [GROUPS[0], GROUPS[2], GROUPS[5], GROUPS[9], GROUPS[12]]) {
        let group = quiet(() => new G[cls](params).getGroup());
        if (!(group instanceof Group)) group = new Group(group);
        const label = `${cls}:${params.type || `${params.K}${params.L}${params.M}`}`;
        const pres = groupPresentation(group);
        const subs = quiet(() => subgroupsData({ name: 'g', gens: pres.gens, relators: pres.relators, maxIndex: 3 })).subgroups.filter(s => s.index >= 2);
        for (const sub of subs.slice(0, 2)) {
            const cs = createAttractorColorSym();
            cs.init(null);
            const st = quiet(() => cs.update({ colorRule: COLOR_RULE_SUBGROUP_DOMAIN, cosets: sub.cosets }, group, { width: 1000 }));
            if (!st || !st.cells) continue;
            tot.subgroups++;
            for (const mode of ['mean', 'equivariant', 'shortest']) {
                const plan = G.makeSmoothPlan(group, { mode, width: 0.25, cells: true });
                const u = G.smoothUniforms(plan);
                assert.equal(u.uSmoothMode, plan.equivariant ? 3 : 2, `${label}: ${mode} by the second rule`);
                const K = plan.gpu.copies, geom = plan.geometry.kind;
                const tol = 5 * (geom === 'hyperbolic' ? 2e-4 : 2e-5) * plan.R;
                const rnd = lcg(91 + tot.cellSteps);
                const buf = G.makeSmoothBuffer(), out = [0, 0];
                let done = 0, tries = 0;
                while (done < 150 && tries++ < 20000) {
                    const a = 2 * Math.PI * rnd(), r = 1.5 * plan.R * Math.sqrt(rnd());
                    const f = group.toFundDomain({ pnt: iPoint([plan.centre[0] + r * Math.cos(a), plan.centre[1] + r * Math.sin(a), 0, 0]), maxIterations: 100 });
                    if (!f.inDomain) continue;
                    const x = [f.pnt.v[0], f.pnt.v[1]];
                    const c0 = Math.floor(rnd() * st.n);
                    const z = c0 > 0 ? st.cells[c0].transform(iPoint([x[0], x[1], 0, 0])).v.slice(0, 2) : x;
                    const cell = { cls: c0, next: st.next, cells: st.cells, zx: z[0], zy: z[1] };
                    const n = G.smoothCellPoint(plan, buf, x[0], x[1], cell, mapRes, out);
                    if (n <= 1) continue;
                    done++;
                    const gs = shaderStep(u, K, z, map(z), map, () => 0.5, cell);
                    assert.equal(gs.n, n, `${label} ${mode}: the copies`);
                    const err = Math.hypot(gs.fx[0] - out[0], gs.fx[1] - out[1]);
                    assert.ok(err < tol, `${label} [${sub.index}] ${mode}: the shader's step the CPU's (${err / plan.R} R)`);
                    tot.cellSteps++;
                    for (let k = 1; k < n; k++) if (buf.cls[k] < 0) tot.cellSelf++;
                }
                assert.equal(done, 150, `${label}: points near the sides`);
            }
        }
    }
    assert.ok(tot.subgroups >= 6, `subgroups: ${tot.subgroups}`);
}

console.log(`programs: ${tot.programs} smooth (${G.SMOOTH_GPU_COPIES.join(', ')} copies, plain and 'H') and their plain ones`);
console.log(`the subgroup's domain: ${tot.subgroups} subgroups, ${tot.cellSteps} steps the CPU's (${tot.cellSelf} copies the point itself)`);
console.log(`groups ${tot.groups}, widths ${WIDTHS.join(', ')}: ${tot.points} points of F, ${tot.near} near the sides with ${tot.copies} copies (at most ${tot.mostCopies}), the shader's step the CPU's`);
console.log(`words: ${tot.words} codes decoded; shortest: ${tot.shortest} steps the CPU's`);
console.log('smooth_gpu: all passed');
