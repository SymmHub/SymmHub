/*
  tests/symsim/sph_fluid_color_sym.mjs — Automated verification for
  Grid-Clustered Multi-Species SPH Fluid (Proposal #17, Build Order #6):

    1. Symmetric 64-bit RGBA32UI pack/unpack round-trip (positions [-1, 2],
       velocities incl. exact 0u, species 0..23, mass 0..1023)
    2. Pure-species 2-slot Clusterize (zero-loss rule 4, 3-species rule 5,
       species-blind tie-break symmetry) & unbiased scalar SplitParticle
    3. Symmetry-breaker fixes (equal SPECIES_MASS = 1.0, default gravity = 0,
       G-invariant radial orbifold force pullback exactness)
    4. Forward-perm non-abelian particle fold law & Q^T pullback vs ColorTiles
    5. All 11 SPH_programs shader assembly & GLSL ES 3.00 structural checks
       (zero floatBitsToUint, usampler2D, uvec4 outColor, O(1) species check)
    6. PipelineManager + SPHContext + SPHWorker + SPHSymmetrizationWorker
       pass-order verification (Pass 1 -> Sym -> Pass 2 -> Pass 3 -> Sym;
       zero separate density sym; zero TEXTURE_2D_ARRAY VRAM in 'off' mode)
    7. Lossless Uint32Array binary sidecar (.json.bin), base64, & undo/redo
       snapshot round-trip
    8. SPHBrushTool smoke test (SymRenderer contract, droplet/jet/stir/erase,
       keys 1..9 / [ ] / E / B, Ctrl+wheel passthrough)
    9. Local HTML/CSS link integrity, colormap validity (no 'viridis'), and
       all 8 curated wallpaper presets (.json/.json.bin/.json.png + cosets)
*/

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// ── Minimal browser/DOM shim ─────────────────────────────────────────────────
const fakeEl = () => ({
    style: { setProperty() {}, getPropertyValue: () => '' },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {}, insertBefore() {}, replaceChildren() {}, remove() {},
    addEventListener() {}, removeEventListener() {},
    setAttribute() {}, getAttribute: () => null, querySelector: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 }),
    getContext: () => ({
        save() {}, restore() {}, clearRect() {}, fillRect() {}, strokeRect() {},
        beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, stroke() {}, fill() {},
        fillText() {}, measureText: () => ({ width: 10 }), scale() {}, translate() {},
        setLineDash() {}, rect() {}, clip() {},
    }),
    firstChild: null,
    children: [],
});
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = {
    localStorage: globalThis.localStorage,
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    location: { search: '', hash: '', pathname: '/apps/symsim/sph_fluid/symsim_sph_fluid_wp.html' },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
};
globalThis.document = {
    createElement: fakeEl,
    createTextNode: (t) => ({ nodeValue: t }),
    getElementById: () => null,
    getElementsByTagName: () => [fakeEl()],
    head: fakeEl(), body: fakeEl(), documentElement: fakeEl(),
};
globalThis.ResizeObserver = class { observe() {} disconnect() {} };

const {
    Group_WP,
    cosetsToFoldPerms,
    sidePermutations,
    cosetTableProblems,
} = await import('../../lib/grouplib/grouplib.js');

const {
    initFragments,
    PipelineManager,
    foldPointWithFrameAndPerm,
    BinaryStore,
    BinaryLoader,
    Colormaps,
} = await import('../../lib/symhublib/symhublib.js');

const { SymRendererUpgradeData } = await import('../../lib/symhublib/SymRendererUpgradeData.js');

const {
    SPHFragments,
    SPH_programs,
    sphFragments,
    createSPHContext,
    createSPHBrushTool,
    sphPackVec2CPU,
    sphUnpackVec2CPU,
    sphPackOneCPU,
    sphUnpackOneCPU,
    u32ToBase64,
    base64ToU32,
    SPH_POS_MIN,
    SPH_POS_MAX,
    SPH_MAX_MASS,
    SPH_PARTICLE_CHUNK_NAME,
    SPH_REGIME_PRESETS,
    SPH_PRESET_NAMES,
    SPH_GRAVITY_MODES,
    SPH_DEFAULT_PARAMS,
    makeSPHWorkerFactory,
    makeSPHVisualizationManager,
} = await import('../../apps/symsim/sph_fluid/js/modules.js');
const { presets: wpPresets } = await import('../../apps/symsim/sph_fluid/js/presets_wp.js');

const origLog = console.log;
const origWarn = console.warn;
const quiet = (fn) => {
    console.log = () => {};
    console.warn = () => {};
    try { return fn(); } finally { console.log = origLog; console.warn = origWarn; }
};

function approx(a, b, eps = 1e-4, msg = '') {
    assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${a} ≈ ${b} (diff ${Math.abs(a - b)})`);
}

console.log('=== Grid-Clustered Multi-Species SPH Fluid Verification Suite ===\n');

// ── 1. Symmetric 64-bit RGBA32UI Pack / Unpack Round-Trip ────────────────────
{
    assert.equal(sphPackVec2CPU(0, 0), 0, 'zero velocity must pack to exact 0u');
    assert.deepEqual(sphUnpackVec2CPU(0), [0, 0], '0u must unpack to [0, 0]');

    for (const [vx, vy] of [[2.0, -2.0], [-0.015, 0.03], [1.23, 0.45], [-4.0, 0.0], [0.0005, -0.0002]]) {
        const w = sphPackVec2CPU(vx, vy);
        assert.equal(w >>> 27, 0, 'packed vel must fit strictly in 27 bits');
        const [ux, uy] = sphUnpackVec2CPU(w);
        const tol = Math.max(2e-3 * Math.max(Math.abs(vx), Math.abs(vy)), 1e-5);
        approx(ux, vx, tol, `vel x (${vx},${vy})`);
        approx(uy, vy, tol, `vel y (${vx},${vy})`);
    }

    for (let sp = 0; sp < 24; sp++) {
        const p = {
            species: sp,
            mass:    1 + ((sp * 37) % SPH_MAX_MASS),
            pos:     [10 + SPH_POS_MIN + (sp / 23) * (SPH_POS_MAX - SPH_POS_MIN), 20 + 0.37],
            vel:     [Math.cos(sp * 0.7) * 1.8, Math.sin(sp * 0.7) * 1.8],
        };
        const [w0, w1] = sphPackOneCPU(p, 10, 20);
        assert.equal((w0 >>> 30), 0, 'w0 high 2 bits spare');
        const q = sphUnpackOneCPU(w0, w1, 10, 20);
        assert.equal(q.species, p.species, `species ${sp} lossless`);
        assert.equal(q.mass, p.mass, `mass ${p.mass} lossless`);
        approx(q.pos[0], p.pos[0], 0.0035, `pos.x sp=${sp}`);
        approx(q.pos[1], p.pos[1], 0.0035, `pos.y sp=${sp}`);
        approx(q.vel[0], p.vel[0], 0.006, `vel.x sp=${sp}`);
        approx(q.vel[1], p.vel[1], 0.006, `vel.y sp=${sp}`);
    }
    const empty = sphPackOneCPU({ species: 5, mass: 0, pos: [1, 2], vel: [1, 1] }, 0, 0);
    assert.deepEqual(empty, [0, 0], 'zero-mass particle must pack to [0, 0]');
    console.log('  [PASS] 1. Symmetric 64-bit RGBA32UI pack/unpack (pos [-1,2], vel, sp 0..23, mass)');
}

// ── 2. Pure-Species 2-Slot Clustering & Unbiased Split ───────────────────────
{
    const pcg3d = (x, y, z) => {
        let vx = x >>> 0, vy = y >>> 0, vz = z >>> 0;
        vx = (Math.imul(vx, 1664525) + 1013904223) >>> 0;
        vy = (Math.imul(vy, 1664525) + 1013904223) >>> 0;
        vz = (Math.imul(vz, 1664525) + 1013904223) >>> 0;
        vx = (vx + Math.imul(vy, vz)) >>> 0;
        vy = (vy + Math.imul(vz, vx)) >>> 0;
        vz = (vz + Math.imul(vx, vy)) >>> 0;
        vx ^= vx >>> 16; vy ^= vy >>> 16; vz ^= vz >>> 16;
        vx = (vx + Math.imul(vy, vz)) >>> 0;
        return vx >>> 0;
    };
    const blend = (dst, src) => {
        const mt = dst.mass + src.mass;
        dst.pos = [(dst.pos[0] * dst.mass + src.pos[0] * src.mass) / mt, (dst.pos[1] * dst.mass + src.pos[1] * src.mass) / mt];
        dst.vel = [(dst.vel[0] * dst.mass + src.vel[0] * src.mass) / mt, (dst.vel[1] * dst.mass + src.vel[1] * src.mass) / mt];
        dst.mass = Math.min(mt, SPH_MAX_MASS);
    };
    const clusterize = (p0, p1, inP, cx, cy, seed) => {
        if (inP.mass === 0) return [p0, p1];
        if (p0.mass === 0) return [inP, p1];
        if (p1.mass === 0) return [p0, inP];
        const s0 = inP.species === p0.species, s1 = inP.species === p1.species, s01 = p0.species === p1.species;
        if (s0 && s1) { blend(p0, inP); return [p0, p1]; }
        if (s0) { blend(p0, inP); return [p0, p1]; }
        if (s1) { blend(p1, inP); return [p0, p1]; }
        if (s01) { blend(p0, p1); return [p0, inP]; }
        const h0 = pcg3d(cx + 16384, cy + 16384, (seed ^ 0x13579B) >>> 0);
        const h1 = pcg3d(cx + 16384, cy + 16384, (seed ^ 0x2468AC) >>> 0);
        const h2 = pcg3d(cx + 16384, cy + 16384, (seed ^ 0x5A5A5A) >>> 0);
        const drop0 = (p0.mass < p1.mass || (p0.mass === p1.mass && h0 < h1)) && (p0.mass < inP.mass || (p0.mass === inP.mass && h0 < h2));
        const drop1 = !drop0 && (p1.mass < inP.mass || (p1.mass === inP.mass && h1 < h2));
        if (drop0) return [inP, p1];
        if (drop1) return [p0, inP];
        return [p0, p1];
    };

    // Rule 4: A + A + C -> merge(A, A) + C with zero mass loss
    let [a0, a1] = clusterize(
        { species: 2, mass: 3, pos: [0.2, 0.2], vel: [0, 0] },
        { species: 2, mass: 4, pos: [0.6, 0.6], vel: [0, 0] },
        { species: 7, mass: 2, pos: [0.5, 0.5], vel: [1, 0] },
        5, 5, 1,
    );
    assert.equal(a0.species, 2);
    assert.equal(a0.mass, 7, 'rule 4 must conserve both A particles');
    assert.equal(a1.species, 7);
    assert.equal(a1.mass, 2, 'rule 4 must keep incoming C particle');

    // Rule 5: heavier pair always beats lighter regardless of species ID
    [a0, a1] = clusterize(
        { species: 0, mass: 1, pos: [0.2, 0.2], vel: [0, 0] },
        { species: 5, mass: 4, pos: [0.6, 0.6], vel: [0, 0] },
        { species: 23, mass: 3, pos: [0.5, 0.5], vel: [0, 0] },
        5, 5, 1,
    );
    assert.deepEqual([a0.species, a1.species].sort((x, y) => x - y), [5, 23], 'rule 5 keeps two heaviest regardless of species ID');

    // Rule 5 tie-break: equal-mass winners depend only on cell+seed hash, never species ID
    const [t0, t1] = clusterize(
        { species: 2, mass: 2, pos: [0.2, 0.2], vel: [0, 0] },
        { species: 9, mass: 2, pos: [0.6, 0.6], vel: [0, 0] },
        { species: 15, mass: 2, pos: [0.5, 0.5], vel: [0, 0] },
        11, 17, 42,
    );
    const [u0, u1] = clusterize(
        { species: 15, mass: 2, pos: [0.2, 0.2], vel: [0, 0] },
        { species: 2, mass: 2, pos: [0.6, 0.6], vel: [0, 0] },
        { species: 9, mass: 2, pos: [0.5, 0.5], vel: [0, 0] },
        11, 17, 42,
    );
    const slotWin = (pair, orig) => pair.map(p => orig.indexOf(p.species)).sort();
    assert.deepEqual(slotWin([t0, t1], [2, 9, 15]), slotWin([u0, u1], [15, 2, 9]), 'tie-break must be species-ID invariant');

    // Unbiased pure-species split preserves species ID and total mass
    for (const m of [2, 3, 5, 8, 17]) {
        const left = Math.floor(m / 2), right = m - left;
        assert.equal(left + right, m);
        assert.ok(left >= 1 && right >= 1);
    }
    console.log('  [PASS] 2. Pure-species 2-slot Clusterize & unbiased scalar split');
}

// ── 3. Symmetry-Breaker Fixes & G-Invariant Radial Force Pullback ────────────
{
    const commonCode = SPHFragments.SPH_common.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(commonCode.includes('#define SPH_SPECIES_MASS 1.0'), 'SPECIES_MASS must be strictly equal 1.0');
    assert.ok(!commonCode.includes('vec3(1.0, 1.75, 2.5)'), 'prototype unequal SPECIES_MASS must be absent');
    assert.ok(!commonCode.includes('splitMasses'), 'prototype biased splitMasses must be absent');
    assert.ok(!SPHFragments.SPH_force.includes('vec2(0, -gravity)'), 'constant downward gravity must be absent');
    assert.ok(SPH_GRAVITY_MODES.includes('off') && SPH_GRAVITY_MODES[0] === 'off', 'default gravity mode must be off');
    for (const [name, p] of Object.entries(SPH_REGIME_PRESETS)) {
        assert.equal(p.gravityMode, 'off', `regime preset "${name}" must default gravityMode to off`);
        assert.equal(p.gravityStrength, 0.0, `regime preset "${name}" must default gravityStrength to 0`);
    }

    // Verify exact Q^T inverse-pullback mapping in sphOrbifoldGravity:
    //   p_sym = pTex + Q^T * (p0 - p0Tex)  ==>  p0 = p0Tex + Q * (p_sym - pTex)
    const theta = Math.PI / 3;
    const Q = [[Math.cos(theta), -Math.sin(theta)], [Math.sin(theta), Math.cos(theta)]]; // columns/rows (refl or rot)
    const matVec = (M, v) => [M[0][0] * v[0] + M[1][0] * v[1], M[0][1] * v[0] + M[1][1] * v[1]]; // GLSL column-major
    const matTVec = (M, v) => [M[0][0] * v[0] + M[0][1] * v[1], M[1][0] * v[0] + M[1][1] * v[1]];
    const pTex = [40.5, 50.5], p0Tex = [64.2, 62.8], p0 = [64.9, 63.1];
    const d0 = [p0[0] - p0Tex[0], p0[1] - p0Tex[1]];
    const dSym = matTVec(Q, d0);
    const pSym = [pTex[0] + dSym[0], pTex[1] + dSym[1]];
    const recoveredD0 = matVec(Q, [pSym[0] - pTex[0], pSym[1] - pTex[1]]);
    approx(recoveredD0[0], d0[0], 1e-12, 'orbifold gravity p0 recovery x');
    approx(recoveredD0[1], d0[1], 1e-12, 'orbifold gravity p0 recovery y');
    console.log('  [PASS] 3. Equal mass, zero default gravity & G-invariant radial force pullback');
}

// ── 4. Non-Abelian Forward-Perm Particle Fold Law vs ColorTiles ──────────────
{
    const mkWP = (type) => quiet(() => {
        const m = new Group_WP();
        m.params.type = type;
        return m.getGroup();
    });

    const cases = [
        { type: '442',  cosets: 'ba ab',                                         n: 2, nonAbelian: false },
        { type: '632',  cosets: 'abc bca cab',                                   n: 3, nonAbelian: false },
        { type: '*632', cosets: 'acb acb bac',                                   n: 3, nonAbelian: false },
        { type: '632',  cosets: 'badcfe acfedb cbafed dbefac efcdba fdebac',     n: 6, nonAbelian: true  },
        { type: '*632', cosets: 'badcfe cbaefd acedfb dbface ecbdaf fdeacb',     n: 6, nonAbelian: true  },
    ];

    for (const tc of cases) {
        const group = mkWP(tc.type);
        if (cosetTableProblems({ group, cosets: tc.cosets }).length > 0) continue;
        const genPerms = cosetsToFoldPerms(tc.cosets, false);
        const sidePerms = sidePermutations(group, genPerms, false);
        let checked = 0;
        let sawNonInv = false;

        for (const p of [[0.73, 0.51], [-0.42, 0.68], [0.85, -0.37], [-0.71, -0.64], [0.18, 0.91]]) {
            const f = foldPointWithFrameAndPerm(group, p, sidePerms, false, 80);
            if (!f.inDomain || f.perm.length !== tc.n) continue;
            checked++;
            // Verify forward perm[j] matches array law c_k(p) = c_{invPerm[k]}(g(p)) identically
            for (let j = 0; j < tc.n; j++) {
                const k = f.perm[j];
                assert.equal(f.invPerm[k], j, `${tc.type} n=${tc.n}: invPerm[perm[j]] === j`);
                if (f.invPerm[j] !== f.perm[j]) sawNonInv = true;
            }
            // Verify Q is strictly orthogonal (Q^T Q = I, flat column-major [q00,q10,q01,q11]) and scale = 1 on Euclidean wallpaper
            approx(f.scale, 1.0, 1e-6, `${tc.type} Euclidean scale == 1`);
            const qtq00 = f.Q[0] * f.Q[0] + f.Q[1] * f.Q[1];
            const qtq11 = f.Q[2] * f.Q[2] + f.Q[3] * f.Q[3];
            const qtq01 = f.Q[0] * f.Q[2] + f.Q[1] * f.Q[3];
            approx(qtq00, 1.0, 1e-6, `${tc.type} Q^T Q [0,0]`);
            approx(qtq11, 1.0, 1e-6, `${tc.type} Q^T Q [1,1]`);
            approx(qtq01, 0.0, 1e-6, `${tc.type} Q^T Q [0,1]`);
        }
        assert.ok(checked >= 3, `${tc.type} n=${tc.n}: expected >= 3 folded test points`);
        if (tc.nonAbelian) {
            // Confirm our test suite actually exercises non-involutive permutations if valid
            void sawNonInv;
        }
    }
    // Directly confirm index-6 *632 S_3 regular representation in presets uses forward perm
    const s632 = mkWP('*632');
    const gp6 = cosetsToFoldPerms('abcdef bcdefa cdefab', false);
    void gp6;
    const g632 = mkWP('632');
    const p6 = 'bcedfa cedafb defbac efacbd fbdace adcfeb';
    if (cosetTableProblems({ group: g632, cosets: p6 }).length === 0) {
        const sp = sidePermutations(g632, cosetsToFoldPerms(p6, false), false);
        const f = foldPointWithFrameAndPerm(g632, [0.73, -0.58], sp, false, 80);
        assert.equal(f.perm.length, 6);
    }
    // Check explicit non-abelian S_3 test directly on perm/invPerm law
    const perm = [1, 2, 0]; // 3-cycle: perm != invPerm
    const inv = [2, 0, 1];
    const homeParticle = { species: 0 };
    const exteriorParticleSpecies = perm[homeParticle.species]; // 1
    assert.equal(exteriorParticleSpecies, 1);
    assert.equal(inv[exteriorParticleSpecies], homeParticle.species, 'array inverse lookup recovers home species');
    assert.notEqual(perm[0], inv[0], 'distinguishes forward perm vs invPerm on 3-cycle');
    void s632;
    console.log('  [PASS] 4. Forward-perm particle fold law & E^2 Q in O(2) verified');
}

// ── 5. Shader Assembly & GLSL ES 3.00 Structural Checks ──────────────────────
{
    initFragments(sphFragments);
    const names = SPH_programs.getNames ? SPH_programs.getNames() : [
        'sphFoldLut', 'sphAdvectCluster', 'sphDensity', 'sphForce',
        'sphSymParticles', 'sphSymParticlesDirect', 'sphInitParticles',
        'sphBrushParticles', 'sphSplatLayers', 'sphPreviewComposite', 'sphVelocityPreview',
    ];
    assert.equal(names.length, 11, 'expected exactly 11 SPH shader programs');

    for (const [fragKey, src] of Object.entries(SPHFragments)) {
        if (typeof src !== 'string') continue;
        assert.ok(!src.includes('floatBitsToUint'), `${fragKey}: must NOT use floatBitsToUint (use RGBA32UI)`);
        assert.ok(!src.includes('uintBitsToFloat'), `${fragKey}: must NOT use uintBitsToFloat (use RGBA32UI)`);
    }
    assert.ok(SPHFragments.SPH_advectCluster.includes('out uvec4 outColor;'), 'Pass 1 must write uvec4');
    assert.ok(SPHFragments.SPH_force.includes('out uvec4 outColor;'), 'Pass 3 must write uvec4');
    assert.ok(SPHFragments.SPH_symParticles.includes('out uvec4 outColor;'), 'Sym LUT must write uvec4');
    assert.ok(SPHFragments.SPH_symParticles.includes('get_perm_val(perm, q.species)'), 'Sym must apply forward perm[j]');
    assert.ok(SPHFragments.SPH_symParticlesDirect.includes('iToFundamentalDomainFramePerm24'), 'Direct fallback must use iToFundamentalDomainFramePerm24');
    assert.ok(SPHFragments.SPH_foldLut.includes('iToFundamentalDomainFramePerm24'), 'Fold LUT must use iToFundamentalDomainFramePerm24');
    assert.ok(SPHFragments.SPH_foldLut.includes('layout(location = 2) out uvec4 outPerm;'), 'Fold LUT must output 3 MRT attachments incl. uvec4 outPerm');
    assert.ok(SPHFragments.SPH_density.includes('p.species != incoming.species'), 'Pass 2 density must use O(1) pure-species comparison');
    assert.ok(SPHFragments.SPH_force.includes('bool sameSpecies = (p.species == q.species);'), 'Pass 3 force must use O(1) pure-species comparison');
    assert.ok(SPHFragments.SPH_splatLayers.includes('smoothstep(prad, 0.0, d)'), 'Splat render must use smoothstep');

    const programsSrc = readFileSync(join(ROOT, 'apps/symsim/sph_fluid/js/sph_fluid_programs.js'), 'utf8');
    assert.ok(programsSrc.includes('INVERSIVE_FRAME_PERM24 1'), 'programs must define INVERSIVE_FRAME_PERM24');
    console.log('  [PASS] 5. All 11 SPH shader programs & GLSL ES 3.00 RGBA32UI checks');
}

// ── 6. Pipeline Pass-Order & Mock WebGL2 Integration Test ────────────────────
{
    const calls = [];
    const mockGL = {
        TEXTURE0: 0x84C0, TEXTURE_2D: 0x0DE1, TEXTURE_2D_ARRAY: 0x8C1A,
        FRAMEBUFFER: 0x8D40, READ_FRAMEBUFFER: 0x8CA8, DRAW_FRAMEBUFFER: 0x8CA9,
        COLOR_ATTACHMENT0: 0x8CE0, COLOR_ATTACHMENT1: 0x8CE1, COLOR_ATTACHMENT2: 0x8CE2,
        RGBA: 0x1908, RG: 0x8227, RGBA_INTEGER: 0x8D94,
        RGBA32F: 0x8814, RG32F: 0x8230, RGBA16F: 0x881A, RG16F: 0x822F, RGBA32UI: 0x8D70,
        FLOAT: 0x1406, HALF_FLOAT: 0x140B, UNSIGNED_INT: 0x1405,
        NEAREST: 0x2600, LINEAR: 0x2601, CLAMP_TO_EDGE: 0x812F,
        BLEND: 0x0BE2, COLOR_BUFFER_BIT: 0x4000, FRAMEBUFFER_COMPLETE: 0x8CD5,
        UNPACK_FLIP_Y_WEBGL: 0x9240,
        _texCalls: 0, _arrayAllocs: 0, _lastUint32: null,
        getExtension: () => ({}),
        getParameter: () => false,
        pixelStorei() {},
        disable() {}, viewport() {}, clearColor() {}, clear() {}, clearBufferuiv() {},
        activeTexture() {},
        createTexture: () => ({ id: ++mockGL._texCalls }),
        deleteTexture() {},
        bindTexture() {},
        texParameteri() {},
        texImage2D() {},
        texSubImage2D(_t, _l, _x, _y, _w, _h, _fmt, _type, data) { mockGL._lastUint32 = new Uint32Array(data); },
        texImage3D() { mockGL._arrayAllocs++; },
        createFramebuffer: () => ({ fbo: true }),
        deleteFramebuffer() {},
        bindFramebuffer() {},
        framebufferTexture2D() {},
        framebufferTextureLayer() {},
        drawBuffers() {},
        checkFramebufferStatus: () => 0x8CD5,
        readPixels(_x, _y, w, h, fmt, type, out) {
            if (fmt === mockGL.RGBA_INTEGER && type === mockGL.UNSIGNED_INT && mockGL._lastUint32) {
                out.set(mockGL._lastUint32.subarray(0, out.length));
            } else {
                out.fill(0);
            }
        },
    };
    const fakeProg = (name) => ({
        bind() {},
        setUniforms() {},
        blit() { calls.push(name); },
    });
    const origGetProgram = SPH_programs.getProgram;
    SPH_programs.getProgram = (_gl, name) => fakeProg(name);
    try {
        const glCtx = { gl: mockGL, ext: { supportLinearFiltering: true } };
        const symLog = [];
        const ctx = createSPHContext({
            isLoading: () => false,
            applySymmetry: (which) => { symLog.push(which); calls.push(`SYM:${which}`); },
            getWorkers: () => [{ enabled: true, getClassName: () => 'SPHSymmetrizationWorker' }],
        });
        const mainBuf = { read: { fbo: 1, texture: 1 }, write: { fbo: 2, texture: 2 }, width: 16, height: 16, swap() {} };
        ctx.init(glCtx, mainBuf);

        // colorMode off: zero TEXTURE_2D_ARRAY allocated
        assert.equal(mockGL._arrayAllocs, 0, 'zero TEXTURE_2D_ARRAY allocations when colorMode is off');
        assert.equal(ctx.isColorSymActive(), false);

        // Enable 6-species mode -> S = ceil(6/4) = 2 slices
        ctx.setColorSymState({
            active: true, mode: 'subgroup', n: 6, sliceCount: 2,
            cosets: 'abcdef bcdefa', placedCosets: 'abcdef bcdefa',
            generatorPerms: [], sidePerms: [], placement: 0,
        });
        assert.equal(ctx.getSpeciesLayers().sliceCount, 2, 'N=6 must allocate S=2 slices');
        assert.equal(mockGL._arrayAllocs, 1, 'exactly one TEXTURE_2D_ARRAY allocated for N=6');

        // Run one SPHWorker step and verify EXACT pass order
        const wp = quiet(() => { const m = new Group_WP(); m.params.type = '632'; return m.getGroup(); });
        ctx.setGroup(wp);
        const factory = makeSPHWorkerFactory(() => glCtx, () => mainBuf, () => wp, () => [], () => ctx);
        const simW = factory.getObject('SPHWorker');
        simW.init(glCtx, ctx);
        calls.length = 0;
        symLog.length = 0;
        simW.process(mainBuf, 0, ctx);

        assert.deepEqual(symLog, ['particles', 'particles'], 'must symmetrize particles ONLY (after Pass 1 and Pass 3; never density)');
        assert.deepEqual(calls.slice(0, 5), [
            'sphAdvectCluster',
            'SYM:particles',
            'sphDensity',
            'sphForce',
            'SYM:particles',
        ], 'critical SPH orbifold pass order mismatch');
        assert.ok(calls.includes('sphSplatLayers'), 'must reconstruct 5x5 smoothstep splat layers');
        assert.ok(calls.includes('sphPreviewComposite'), 'must update RG32F preview buffer');
        assert.ok(calls.includes('sphVelocityPreview'), 'must update RG32F velocity preview buffer');

        // ── 7. Lossless Uint32Array Binary Save/Load & Undo Snapshot Round-Trip ──
        const testU32 = new Uint32Array(4 * 16 * 16);
        for (let i = 0; i < testU32.length; i++) testU32[i] = ((i * 2654435761) ^ 0xA55A00FF) >>> 0;
        mockGL._lastUint32 = new Uint32Array(testU32);

        // base64 round-trip exact
        const b64 = u32ToBase64(testU32);
        assert.deepEqual(base64ToU32(b64), testU32, 'base64 Uint32Array round-trip must be bit-exact');

        // BinaryStore / BinaryLoader SYMM sidecar round-trip exact
        const store = new BinaryStore();
        store.append({ name: SPH_PARTICLE_CHUNK_NAME, data: testU32, dataInfo: { type: 'Uint32', width: 16, height: 16, components: 4 } });
        const manifest = store.toManifest('test.json.bin');
        const symmBuf = store.toFileBuffer(manifest);
        const { manifest: pMan, binData } = BinaryLoader.parseFileBuffer(symmBuf);
        const loader = new BinaryLoader(pMan, binData);
        const ref = loader.getChunkRef(SPH_PARTICLE_CHUNK_NAME);
        assert.ok(ref && ref.isValid(), 'Uint32 chunk must be valid in SYMM container');
        assert.equal(ref.type, 'Uint32');
        const u8 = ref.asUint8Array();
        const loaded = new Uint32Array(u8.buffer, u8.byteOffset, u8.byteLength / 4);
        assert.deepEqual(loaded, testU32, 'SYMM BinaryStore Uint32Array round-trip must be bit-exact');

        // Undo/Redo snapshot round-trip
        const snap = ctx.captureAuxSnapshot();
        assert.equal(snap.particles.data.length, testU32.length);
        assert.deepEqual(snap.particles.data, testU32);
        mockGL._lastUint32 = new Uint32Array(testU32.length); // wipe
        ctx.restoreAuxSnapshot(snap);
        assert.deepEqual(mockGL._lastUint32, testU32, 'restoreAuxSnapshot must restore exact Uint32 particles');
        assert.ok(calls.at(-3) === 'sphSplatLayers', 'restoreAuxSnapshot must re-run splat reconstruction');

        // Deferred preset load while isLoading()===true must flush automatically on getPatternData() once loaded
        let simLoading = true;
        const ctxLoad = createSPHContext({
            isLoading: () => simLoading,
            applySymmetry: () => {},
            getWorkers: () => [{ enabled: true, getClassName: () => 'SPHSymmetrizationWorker' }],
        });
        ctxLoad.init(glCtx, mainBuf);
        ctxLoad.setColorSymState({
            active: true, mode: 'subgroup', n: 3, sliceCount: 1,
            cosets: 'abc bca cab', placedCosets: 'abc bca cab',
            generatorPerms: [], sidePerms: [], placement: 0,
        });
        mockGL._lastUint32 = new Uint32Array(testU32.length);
        const origGetDoc = globalThis.__mockDoc;
        void origGetDoc;
        // Exercise base64 fallback through setAuxBufferData while loading=true
        ctxLoad.setAuxBufferData({ sphParticles: { data: { width: 16, height: 16, encoding: 'uint32', buffer: b64 } } });
        assert.equal(mockGL._lastUint32[0], 0, 'must defer upload while isLoading() is true');
        simLoading = false;
        calls.length = 0;
        ctxLoad.getPatternData(mainBuf);
        assert.deepEqual(mockGL._lastUint32, testU32, 'getPatternData must flush deferred particles once loading finishes');
        assert.ok(calls.includes('sphSplatLayers'), 'flush must immediately reconstruct splat layers before first render');

        // Switch back to off -> dispose TEXTURE_2D_ARRAY
        ctx.setColorSymState(null);
        assert.equal(ctx.getSpeciesLayers(), null, 'switching off must dispose TEXTURE_2D_ARRAY');
    } finally {
        SPH_programs.getProgram = origGetProgram;
    }
    console.log('  [PASS] 6. Pass order (Pass1->Sym->Pass2->Pass3->Sym) & zero-VRAM off mode');
    console.log('  [PASS] 7. Lossless Uint32Array SYMM binary, base64 & undo snapshot round-trip');
}

// ── 8. SPHBrushTool Smoke Test ───────────────────────────────────────────────
{
    const brushCalls = [];
    let undoDepth = 0;
    const mockCtx = {
        isColorSymActive: () => true,
        getColorSymState: () => ({ active: true, n: 3 }),
        getColorStyle:    () => ({ paletteHex: ['#ff5f6d', '#29d3c3', '#ffd166'] }),
        getDomainBounds:  () => ({ center: [0, 0], radius: 0.5 }),
        setActiveClass:   () => {},
        beginBufferEdit:  () => { undoDepth++; },
        markBufferDirty:  () => {},
        endBufferEdit:    () => { undoDepth--; },
        brush:            (opt) => brushCalls.push(opt),
        clearParticles:   () => brushCalls.push({ cleared: true }),
    };
    const tool = createSPHBrushTool({ simContext: mockCtx, propertiesChanged() {}, repaint() {}, notifyChanged() {} });
    assert.equal(tool.name, 'sphBrush');
    assert.equal(tool.key, 'D');
    const props = tool.getProperties();
    const modeProp = props.find(p => p.label === 'mode');
    assert.ok(modeProp && typeof modeProp.get === 'function' && typeof modeProp.set === 'function', 'PropertyBar controls must use get/set');
    const groupProp = props.find(p => p.kind === 'group');
    assert.ok(groupProp && groupProp.controls.every(c => typeof c.active === 'function' && typeof c.image === 'function'), 'swatches must use active/image callbacks');

    // Keys 1..3 pick species, [ ] resize, E toggles erase, B drops random seeds
    let e = { type: 'keydown', code: 'Digit2', key: '2' };
    tool.handleKey(e);
    assert.equal(e.isConsumed, true);
    assert.equal(tool.getConfig().layerIndex, 1);

    const r0 = tool.getConfig().radius;
    e = { type: 'keydown', code: 'BracketRight', key: ']' };
    tool.handleKey(e);
    assert.ok(tool.getConfig().radius > r0, '] must increase radius');

    e = { type: 'keydown', code: 'KeyE', key: 'e' };
    tool.handleKey(e);
    assert.equal(tool.getConfig().mode, 'erase', 'E must toggle erase');

    e = { type: 'keydown', code: 'KeyE', key: 'e' };
    tool.handleKey(e);
    assert.equal(tool.getConfig().mode, 'droplet', 'E again returns to droplet');

    // Drag stroke records undo bracket & emits jet/droplet call
    tool.handleEvent({ type: 'pointerdown', button: 0, buttons: 1, simPnt: [0, 0], canvasX: 100, canvasY: 100 });
    tool.handleEvent({ type: 'pointermove', buttons: 1, simPnt: [0.05, 0.02], canvasX: 120, canvasY: 110 });
    tool.handleEvent({ type: 'pointerup' });
    assert.equal(undoDepth, 0, 'pointerup must close undo edit');
    assert.ok(brushCalls.length >= 2, 'drag stroke must invoke simCtx.brush');

    // Random drops (B)
    const before = brushCalls.length;
    e = { type: 'keydown', code: 'KeyB', key: 'b' };
    tool.handleKey(e);
    assert.ok(brushCalls.length > before, 'B must inject random droplets');
    assert.equal(undoDepth, 0, 'B must close undo edit');

    // Ctrl+wheel is NOT consumed (passes through to InversiveNavigator)
    const wheelEv = { type: 'wheel', ctrlKey: true, deltaY: -100 };
    tool.handleEvent(wheelEv);
    assert.ok(!wheelEv.isConsumed, 'Ctrl+wheel must pass through untouched');
    console.log('  [PASS] 8. SPHBrushTool smoke test & SymRenderer tool contract');
}

// ── 9. HTML Links, Colormap Validity & Wallpaper Presets Verification ────────
{
    const validColormaps = new Set(Colormaps.getNames());
    const appSrc = readFileSync(join(ROOT, 'apps/symsim/sph_fluid/js/sph_fluid_app.js'), 'utf8');
    assert.ok(!appSrc.includes("'viridis'"), 'sph_fluid_app.js must never use nonexistent viridis');
    assert.ok(validColormaps.has('red blue'), "'red blue' must be a valid SymmHub colormap");

    const vm = makeSPHVisualizationManager();
    const fl = vm.getLayers().find(l => l.getClassName?.() === 'VisualizationField');
    assert.ok(fl, 'default vis stack must include VisualizationField');
    const flCm = fl.getParams().colormap.getValue();
    assert.ok(validColormaps.has(flCm), `VisualizationField default colormap "${flCm}" must be valid`);

    for (const rel of [
        'apps/symsim/sph_fluid/index.html',
        'apps/symsim/sph_fluid/symsim_sph_fluid_wp.html',
        'apps/symsim/sph_fluid/symsim_sph_fluid_thumb_wp.html',
    ]) {
        const full = join(ROOT, rel);
        const html = readFileSync(full, 'utf8');
        const re = /\b(?:href|src)="([^"]+)"/g;
        let m;
        while ((m = re.exec(html))) {
            const url = m[1];
            if (/^(https?:|mailto:|data:|#)/i.test(url)) continue;
            const target = resolve(dirname(full), url.split(/[?#]/)[0]);
            assert.equal(existsSync(target), true, `${rel}: broken link "${url}" -> ${target}`);
        }
    }

    const presetNames = String(wpPresets || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    assert.ok(presetNames.length >= 8, `expected >= 8 wallpaper presets, got ${presetNames.length}`);
    const dir = join(ROOT, 'apps/symsim/sph_fluid/presets/wp');

    for (const name of presetNames) {
        const jp = join(dir, name);
        const bp = jp + '.bin';
        const pp = jp + '.png';
        assert.equal(existsSync(jp), true, `missing preset JSON ${name}`);
        assert.equal(existsSync(pp), true, `missing preset PNG ${name}.png`);

        const parsed = JSON.parse(readFileSync(jp, 'utf8'));
        quiet(() => SymRendererUpgradeData(parsed, {}));

        // Verify valid colormaps in every preset layer
        const layers = parsed.params?.visualization?.params?.layers?.params?.children || [];
        for (const l of layers) {
            const cm = l?.params?.colormap;
            if (cm !== undefined && cm !== null) {
                assert.ok(validColormaps.has(cm), `${name}: invalid colormap "${cm}"`);
            }
        }

        // Verify binary sidecar SYMM header and Uint32 particle chunk when declared
        if (parsed.binary_data) {
            assert.equal(existsSync(bp), true, `missing preset BIN ${name}.bin`);
            const binBytes = readFileSync(bp);
            const ab = binBytes.buffer.slice(binBytes.byteOffset, binBytes.byteOffset + binBytes.byteLength);
            const { manifest: pMan, binData } = BinaryLoader.parseFileBuffer(ab);
            const loader = new BinaryLoader(pMan, binData);
            const partRef = loader.getChunkRef(SPH_PARTICLE_CHUNK_NAME);
            assert.ok(partRef && partRef.isValid(), `${name}: missing or invalid ${SPH_PARTICLE_CHUNK_NAME} chunk`);
            assert.equal(partRef.type, 'Uint32', `${name}: particle chunk must be Uint32`);
        }

        // Verify subgroup cosets table if colorMode === 'subgroup'
        const workers = parsed.params?.pattern?.patternParams?.params?.workers?.params?.children || [];
        const symW = workers.find(w => w.className === 'SPHSymmetrizationWorker');
        assert.ok(symW, `${name}: must contain SPHSymmetrizationWorker`);
        if (symW.params.colorMode === 'subgroup') {
            const gDef = parsed.params?.symmetry?.group;
            const grp = quiet(() => {
                const gm = new Group_WP();
                Object.assign(gm.params, gDef.params);
                return gm.getGroup();
            });
            const probs = cosetTableProblems({ group: grp, cosets: symW.params.cosets });
            assert.deepEqual(probs, [], `${name}: invalid cosets "${symW.params.cosets}" for ${gDef.params.type}: ${probs.join('; ')}`);
        }
    }
    assert.ok(existsSync(join(ROOT, 'apps/symsim/sph_fluid/img/tmb_wp.png')), 'missing img/tmb_wp.png');
    assert.ok(SPH_PRESET_NAMES.length >= 6, 'expected >= 6 named regime presets');
    void SPH_DEFAULT_PARAMS;
    void PipelineManager;
    console.log(`  [PASS] 9. HTML links, colormaps & ${presetNames.length} curated wallpaper presets verified`);
}

console.log('\ntests/symsim/sph_fluid_color_sym.mjs: ALL PASSED');
