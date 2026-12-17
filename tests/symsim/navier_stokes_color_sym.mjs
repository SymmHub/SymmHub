/**
 * Phase 6A verification tests for Subgroup Color-Symmetric Navier-Stokes Fluid:
 *   1. foldPointWithFrameAndPerm exactness on abelian, non-involutive, & non-abelian WP subgroups
 *   2. All 17 NS_programs + FluidColorLayersPrograms() WebGL2 shader assembly & compilation
 *   3. Commutative ink modes (light / mix / print), placement swap, and per-class visibility mask
 *   4. Packed TEXTURE_2D_ARRAY allocation (S = ceil(N/4)), 16F fallback, zero-allocation when off,
 *      multi-slice splat updates, crown neighbor exact permutation, sampleDyeLayersAt, and
 *      atomic undo/redo + binary aux serialization across packed slices
 *   5. Full PipelineManager + all 5 curated Phase 6A WP presets + singleStep + FluidSplatTool
 *      (swatch strip, keys 1..9, Auto, Carve) + PickTool class readout & pick-to-paint sync
 *
 * Run with:
 *   node tests/symsim/navier_stokes_color_sym.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    NS_programs,
    nsFragments,
    createFluidContext,
    FluidSymmetrizationWorker,
    FLUID_COLOR_MODES,
    NavierStokesWorker,
    FluidInitializer,
    FluidEmitterWorker,
    createFluidSplatTool,
    makeNSWorkerFactory,
    PipelineManager,
    Group_WP,
    initFragments,
    foldPointWithFrame,
    foldPointWithFrameAndPerm,
    cosetsToFoldPerms,
    sidePermutations,
    cosetTableProblems,
    normalizeCosets,
    FLUID_INK_LIGHT,
    FLUID_INK_MIX,
    FLUID_INK_PRINT,
    fluidInkModeId,
    fluidColorLayerAlphas,
    fluidPlacementOf,
    fluidPaperRGBA,
} from '../../apps/symsim/navier_stokes/js/modules.js';

import {
    FluidColorLayersPrograms,
    fluidColorCompositeCPU,
    createFluidColorLayers,
    VisualizationImage,
} from '../../lib/symhublib/symhublib.js';

import {
    subgroupTable,
    makeGroupTables,
    standardFoldPoint,
    foldWordPerm,
} from '../../lib/grouplib/grouplib.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

// ── Mock WebGL2 Context supporting TEXTURE_2D_ARRAY, integer samplers & readPixels ──

function makeMockWebGL2({ supportLinearFloat = true, hasHalfFloat = true } = {}) {
    let nextId = 1;
    const drawLog = [];
    const compiledShaders = [];
    const linkedPrograms = [];
    const tex3DAllocations = [];
    const deletedTextures = [];

    let currentProgram = null;
    let currentDrawFbo = null;
    let currentReadFbo = null;
    let currentTex2D = null;
    let currentTex2DArray = null;
    let blendEnabled = true;
    let viewport = [0, 0, 0, 0];

    // Map fbo -> { tex, layer, width, height, pixels: Float32Array }
    const fboAttachments = new Map();
    // Map tex -> { target, width, height, depth, internalFormat, slices: Float32Array[] }
    const texStore = new Map();

    const gl = {
        TEXTURE_2D: 0x0DE1,
        TEXTURE_2D_ARRAY: 0x8C1A,
        TEXTURE0: 0x84C0,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        TEXTURE_WRAP_R: 0x8072,
        CLAMP_TO_EDGE: 0x812F,
        LINEAR: 0x2601,
        NEAREST: 0x2600,
        RGBA: 0x1908,
        RG: 0x8227,
        RED: 0x1903,
        RGBA_INTEGER: 0x8D99,
        RED_INTEGER: 0x8D94,
        RGBA32F: 0x8814,
        RGBA16F: hasHalfFloat ? 0x881A : undefined,
        RG32F: 0x8230,
        RG16F: hasHalfFloat ? 0x822F : undefined,
        R32F: 0x822E,
        R16F: hasHalfFloat ? 0x822D : undefined,
        RGBA32I: 0x8D82,
        R32I: 0x8235,
        RGBA8UI: 0x8D7C,
        FLOAT: 0x1406,
        HALF_FLOAT: hasHalfFloat ? 0x140B : undefined,
        INT: 0x1404,
        UNSIGNED_BYTE: 0x1401,
        FRAMEBUFFER: 0x8D40,
        DRAW_FRAMEBUFFER: 0x8CA9,
        READ_FRAMEBUFFER: 0x8CA8,
        COLOR_ATTACHMENT0: 0x8CE0,
        COLOR_BUFFER_BIT: 0x4000,
        BLEND: 0x0BE2,
        ARRAY_BUFFER: 0x8892,
        ELEMENT_ARRAY_BUFFER: 0x8893,
        STATIC_DRAW: 0x88E4,
        TRIANGLES: 0x0004,
        UNSIGNED_SHORT: 0x1403,
        VERTEX_SHADER: 0x8B31,
        FRAGMENT_SHADER: 0x8B30,
        COMPILE_STATUS: 0x8B81,
        LINK_STATUS: 0x8B82,
        ACTIVE_UNIFORMS: 0x8B86,
        UNPACK_ALIGNMENT: 0x0CF5,
        UNPACK_FLIP_Y_WEBGL: 0x9240,
        FLOAT_VEC2: 0x8B50,
        FLOAT_VEC3: 0x8B51,
        FLOAT_VEC4: 0x8B52,
        BOOL: 0x8B56,
        SAMPLER_2D: 0x8B5E,
        SAMPLER_2D_ARRAY: 0x8DC1,
        INT_SAMPLER_2D: 0x8DCA,
        UNSIGNED_INT_SAMPLER_2D: 0x8DD2,

        createTexture() {
            const tex = { id: nextId++ };
            texStore.set(tex, { target: 0, width: 0, height: 0, depth: 0, internalFormat: 0, slices: [] });
            return tex;
        },
        deleteTexture(tex) {
            if (tex) deletedTextures.push(tex);
            texStore.delete(tex);
        },
        activeTexture() {},
        bindTexture(target, tex) {
            if (target === gl.TEXTURE_2D_ARRAY) currentTex2DArray = tex;
            else currentTex2D = tex;
        },
        texParameteri() {},
        pixelStorei() {},
        texImage2D(target, level, internalFormat, width, height, border, format, type, data) {
            const info = texStore.get(currentTex2D);
            if (info) {
                info.target = target;
                info.width = width;
                info.height = height;
                info.depth = 1;
                info.internalFormat = internalFormat;
                const buf = new Float32Array(Math.max(1, width * height * 4));
                if (data && data.length) {
                    const ch = (format === gl.RG) ? 2 : (format === gl.RED ? 1 : 4);
                    for (let i = 0; i < width * height; i++) {
                        for (let c = 0; c < ch; c++) buf[i * 4 + c] = data[i * ch + c] || 0;
                    }
                }
                info.slices = [buf];
            }
        },
        texImage3D(target, level, internalFormat, width, height, depth, border, format, type, data) {
            const tex = currentTex2DArray;
            tex3DAllocations.push({ tex, target, internalFormat, width, height, depth, format, type });
            const info = texStore.get(tex);
            if (info) {
                info.target = target;
                info.width = width;
                info.height = height;
                info.depth = depth;
                info.internalFormat = internalFormat;
                info.slices = Array.from({ length: depth }, (_, s) => {
                    const arr = new Float32Array(width * height * 4);
                    if (data && data.length >= (s + 1) * width * height * 4) {
                        arr.set(data.subarray(s * width * height * 4, (s + 1) * width * height * 4));
                    }
                    return arr;
                });
            }
        },
        texSubImage3D(target, level, x, y, z, width, height, depth, format, type, data) {
            const info = texStore.get(currentTex2DArray);
            if (!info || !data) return;
            for (let dz = 0; dz < depth; dz++) {
                const s = z + dz;
                if (info.slices[s]) {
                    const count = width * height * 4;
                    info.slices[s].set(data.subarray(dz * count, (dz + 1) * count));
                }
            }
        },
        createFramebuffer() { return { id: nextId++ }; },
        deleteFramebuffer(fbo) { fboAttachments.delete(fbo); },
        bindFramebuffer(target, fbo) {
            if (target === gl.DRAW_FRAMEBUFFER) currentDrawFbo = fbo;
            else if (target === gl.READ_FRAMEBUFFER) currentReadFbo = fbo;
            else { currentDrawFbo = fbo; currentReadFbo = fbo; }
        },
        framebufferTexture2D(target, attachment, texTarget, tex) {
            const fbo = (target === gl.READ_FRAMEBUFFER) ? currentReadFbo : currentDrawFbo;
            if (fbo) fboAttachments.set(fbo, { tex, layer: 0 });
        },
        framebufferTextureLayer(target, attachment, tex, level, layer) {
            const fbo = (target === gl.READ_FRAMEBUFFER) ? currentReadFbo : currentDrawFbo;
            if (fbo) fboAttachments.set(fbo, { tex, layer });
        },
        checkFramebufferStatus() { return 0x8CD5; },
        drawBuffers() {},
        clearColor() {},
        clear() {
            const att = fboAttachments.get(currentDrawFbo);
            if (att) {
                const info = texStore.get(att.tex);
                if (info && info.slices[att.layer]) info.slices[att.layer].fill(0);
            }
        },
        readPixels(x, y, w, h, format, type, out) {
            const att = fboAttachments.get(currentReadFbo);
            if (!att || !out) return;
            const info = texStore.get(att.tex);
            if (!info || !info.slices[att.layer]) return;
            const src = info.slices[att.layer];
            const W = info.width;
            for (let row = 0; row < h; row++) {
                for (let col = 0; col < w; col++) {
                    const si = ((y + row) * W + (x + col)) * 4;
                    const di = (row * w + col) * 4;
                    out[di]     = src[si]     || 0;
                    out[di + 1] = src[si + 1] || 0;
                    out[di + 2] = src[si + 2] || 0;
                    out[di + 3] = src[si + 3] || 0;
                }
            }
        },
        disable(cap) { if (cap === gl.BLEND) blendEnabled = false; },
        enable(cap) { if (cap === gl.BLEND) blendEnabled = true; },
        blendFunc() {},
        blendFuncSeparate() {},
        viewport(x, y, w, h) { viewport = [x, y, w, h]; },
        createBuffer() { return { id: nextId++ }; },
        bindBuffer() {},
        bufferData() {},
        vertexAttribPointer() {},
        enableVertexAttribArray() {},

        createShader(type) { return { id: nextId++, type, source: '' }; },
        shaderSource(sh, src) { sh.source = src; },
        compileShader(sh) { compiledShaders.push({ type: sh.type, source: sh.source }); },
        getShaderParameter() { return true; },
        getShaderInfoLog() { return ''; },

        createProgram() {
            return { id: nextId++, shaders: [], uniforms: [], uniformValues: {} };
        },
        attachShader(prog, sh) { prog.shaders.push(sh); },
        linkProgram(prog) {
            const seen = new Map();
            const typeMap = {
                float: gl.FLOAT, int: gl.INT, bool: gl.BOOL,
                vec2: gl.FLOAT_VEC2, vec3: gl.FLOAT_VEC3, vec4: gl.FLOAT_VEC4,
                sampler2D: gl.SAMPLER_2D,
                sampler2DArray: gl.SAMPLER_2D_ARRAY,
                isampler2D: gl.INT_SAMPLER_2D,
                usampler2D: gl.UNSIGNED_INT_SAMPLER_2D,
            };
            for (const sh of prog.shaders) {
                const re = /^\s*uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?(float|int|bool|vec2|vec3|vec4|sampler2DArray|isampler2D|usampler2D|sampler2D)\s+([A-Za-z_]\w*)(?:\s*\[\s*([^\]]+)\s*\])?\s*;/gm;
                let m;
                while ((m = re.exec(sh.source)) !== null) {
                    const name = m[2];
                    if (!seen.has(name)) {
                        seen.set(name, { name, type: typeMap[m[1]] ?? gl.FLOAT, size: m[3] ? 24 : 1 });
                    }
                }
            }
            prog.uniforms = [...seen.values()];
            linkedPrograms.push(prog);
        },
        getProgramParameter(prog, pname) {
            if (pname === gl.LINK_STATUS) return true;
            if (pname === gl.ACTIVE_UNIFORMS) return prog.uniforms.length;
            return 0;
        },
        getProgramInfoLog() { return ''; },
        getActiveUniform(prog, i) { return prog.uniforms[i]; },
        getUniformLocation(prog, name) {
            const clean = name.replace(/\[0\]$/, '');
            return { prog, name: clean };
        },
        useProgram(prog) { currentProgram = prog; },
        uniform1i(loc, v) { if (loc) loc.prog.uniformValues[loc.name] = v; },
        uniform1f(loc, v) { if (loc) loc.prog.uniformValues[loc.name] = v; },
        uniform2f(loc, a, b) { if (loc) loc.prog.uniformValues[loc.name] = [a, b]; },
        uniform2fv(loc, v) { if (loc) loc.prog.uniformValues[loc.name] = Array.from(v); },
        uniform3fv(loc, v) { if (loc) loc.prog.uniformValues[loc.name] = Array.from(v); },
        uniform4fv(loc, v) { if (loc) loc.prog.uniformValues[loc.name] = Array.from(v); },
        uniform1fv(loc, v) { if (loc) loc.prog.uniformValues[loc.name] = Array.from(v); },
        uniform1iv(loc, v) { if (loc) loc.prog.uniformValues[loc.name] = Array.from(v); },

        drawElements() {
            const fs = currentProgram?.shaders?.find(s => s.type === gl.FRAGMENT_SHADER)?.source || '';
            const tag =
                fs.includes('uDyeLayers') && fs.includes('uFoldGeomBuf') ? 'fluidColorLayers' :
                fs.includes('iToFundamentalDomainSamplerPerm24') ? 'nsSymDyeLayers' :
                fs.includes('uSliceIndex') && fs.includes('uVelocity') ? 'nsAdvectLayers' :
                fs.includes('uExclusive') ? 'nsSplatLayer' :
                fs.includes('uInkMode') && fs.includes('uDyeLayers') ? 'nsPreviewComposite' :
                fs.includes('iToFundamentalDomainSamplerFrame') ? 'nsSymVelocity' :
                fs.includes('iToFundamentalDomainSampler(') ? 'nsSymScalar' :
                fs.includes('uVorticity') ? 'nsVorticity' :
                fs.includes('uCurl') ? 'nsCurl' :
                fs.includes('uDivergence') ? 'nsPressure' :
                fs.includes('uPressure') ? 'nsGradSubtract' :
                fs.includes('uNoiseScale') && fs.includes('uSliceIndex') ? 'nsInitNoiseLayers' :
                fs.includes('uNoiseScale') ? 'nsInitNoise' :
                fs.includes('uBlendMode') ? 'nsSplat' :
                fs.includes('uDissipation') ? 'nsAdvect' :
                'other';
            drawLog.push({
                tag,
                fbo: currentDrawFbo,
                blend: blendEnabled,
                viewport: [...viewport],
                uniforms: currentProgram ? { ...currentProgram.uniformValues } : {},
            });
        },
        getExtension() { return null; },
    };

    return {
        gl,
        ext: {
            supportLinearFiltering: supportLinearFloat,
            formatRGBA: { internalFormat: gl.RGBA32F, format: gl.RGBA },
            halfFloatTexType: gl.FLOAT,
        },
        drawLog,
        compiledShaders,
        linkedPrograms,
        tex3DAllocations,
        deletedTextures,
        texStore,
        fboAttachments,
    };
}

let passed = 0;
function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  PASS  ${name}`);
    } catch (err) {
        console.error(`  FAIL  ${name}`);
        throw err;
    }
}

console.log('=== Phase 6A: Subgroup Color-Symmetric Navier-Stokes Tests ===\n');

// ─────────────────────────────────────────────────────────────────────────────
// 1. foldPointWithFrameAndPerm exactness (abelian, non-involutive, non-abelian)
// ─────────────────────────────────────────────────────────────────────────────
console.log('1. foldPointWithFrameAndPerm & subgroup folding algebra');

test('exactness on abelian (2222, *442), non-involutive (632), & non-abelian S3/index-6 (*632)', () => {
    const cases = [
        { type: '2222', cosets: 'ba ba ba ba', n: 2 },
        { type: '*632', cosets: 'acb acb bac', n: 3 },
        { type: '632',  cosets: 'abc bca cab', n: 3 },
        { type: '*442', cosets: 'abdc bacd cdab', n: 4 },
    ];
    // Also grab an index-6 non-abelian subgroup of *632 dynamically
    const m632 = new Group_WP({ type: '*632', a: 0.55, b: 0.55, c: 0, angle_a: 0, angle_b: 90 });
    const tbl6 = subgroupTable(m632.getPresentation(), { maxIndex: 6 });
    const sub6 = tbl6.subgroups.find(s => s.index === 6);
    assert.ok(sub6 && sub6.cosets, 'expected index-6 subgroup of *632');
    cases.push({ type: '*632', cosets: sub6.cosets, n: 6 });

    for (const tc of cases) {
        const maker = new Group_WP({ type: tc.type, a: 0.5, b: 0.5, c: 0, angle_a: 0, angle_b: 90 });
        const group = maker.getGroup();
        const probs = cosetTableProblems({ group, cosets: tc.cosets });
        assert.deepEqual(probs, [], `${tc.type} cosets "${tc.cosets}" must have zero relator problems`);

        for (const useOrbit of [false, true]) {
            const genPerms = cosetsToFoldPerms(tc.cosets, useOrbit);
            const sidePerms = sidePermutations(group, genPerms, useOrbit);
            const seenImagesOf0 = new Set();

            for (let ix = -5; ix <= 5; ix++) {
                for (let iy = -5; iy <= 5; iy++) {
                    const p = [ix * 0.27 + 0.041, iy * 0.29 - 0.037];
                    const res = foldPointWithFrameAndPerm(group, p, sidePerms, useOrbit, 120);
                    const refFold = standardFoldPoint(group, p, 120);
                    const refPerm = foldWordPerm(refFold.word, sidePerms, useOrbit);
                    const plainFrame = foldPointWithFrame(group, p, 120);

                    assert.equal(res.perm.length, tc.n);
                    assert.equal(res.invPerm.length, tc.n);
                    assert.deepEqual(res.perm, refPerm, 'perm must match standardFoldPoint + foldWordPerm');
                    // Exact bijection inverse check
                    for (let k = 0; k < tc.n; k++) {
                        assert.equal(res.perm[res.invPerm[k]], k, 'perm[invPerm[k]] === k');
                        assert.equal(res.invPerm[res.perm[k]], k, 'invPerm[perm[k]] === k');
                    }
                    // Orthogonal tangent frame check
                    const [a, b, c, d] = res.Q;
                    assert.ok(Math.abs(a * a + c * c - 1) < 1e-6, 'col0 unit length');
                    assert.ok(Math.abs(b * b + d * d - 1) < 1e-6, 'col1 unit length');
                    assert.ok(Math.abs(a * b + c * d) < 1e-6, 'cols orthogonal');
                    assert.ok(Math.abs(Math.abs(res.det) - 1) < 1e-6, '|det Q| = 1');
                    // Position matches plain fold
                    assert.ok(Math.hypot(res.pnt[0] - plainFrame.pnt[0], res.pnt[1] - plainFrame.pnt[1]) < 1e-6);

                    seenImagesOf0.add(res.perm[0]);
                }
            }
            assert.equal(seenImagesOf0.size, tc.n, `${tc.type} (N=${tc.n}, orbit=${useOrbit}) must cover all ${tc.n} classes across tiles`);
        }
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Shader assembly & compilation (all 17 NS_programs + FluidColorLayers)
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n2. WebGL2 shader compilation (17 NS_programs + FluidColorLayers)');

const sharedMock = makeMockWebGL2();

test('all 17 NS_programs & fluidColorLayers compile cleanly with zero duplicate main()', () => {
    const mock = sharedMock;
    initFragments(nsFragments);

    const expectedNames = [
        'nsCurl', 'nsVorticity', 'nsDivergence', 'nsPressureClear', 'nsPressureJacobi',
        'nsGradientSubtract', 'nsAdvection', 'nsAdvectLayers', 'nsViscosity',
        'nsSplat', 'nsSplatLayer', 'nsInitNoise', 'nsInitNoiseLayers',
        'nsSymVelocity', 'nsSymScalar', 'nsSymDyeLayers', 'nsPreviewComposite',
    ];
    for (const name of expectedNames) {
        const prog = NS_programs.getProgram(mock.gl, name);
        assert.ok(prog && prog.program, `NS_programs.${name} must compile`);
        const fs = prog.program.shaders.find(s => s.type === mock.gl.FRAGMENT_SHADER)?.source || '';
        assert.ok(fs.includes('#version 300 es'), `${name} FS must be GLSL ES 3.00`);
        const mains = fs.match(/\bvoid\s+main\s*\(/g) || [];
        assert.equal(mains.length, 1, `${name} FS must contain exactly one main(), got ${mains.length}`);
        if (name === 'nsSymDyeLayers') {
            assert.ok(fs.includes('#define USE_GLOBAL_UPERM 1'), 'nsSymDyeLayers must define USE_GLOBAL_UPERM');
            assert.ok(fs.includes('#define NO_PLAIN_FOLD 1'), 'nsSymDyeLayers must define NO_PLAIN_FOLD');
            assert.ok(fs.includes('#define FF_MODE_GROUP 1'), 'nsSymDyeLayers must define FF_MODE_GROUP');
            assert.ok(fs.includes('iToFundamentalDomainSamplerPerm24'), 'nsSymDyeLayers must call perm24 folder');
            assert.ok(fs.includes('sampler2DArray uDyeLayers'), 'nsSymDyeLayers must sample uDyeLayers');
        }
    }

    const fclProgs = FluidColorLayersPrograms();
    const fcl = fclProgs.getProgram(mock.gl, 'fluidColorLayers');
    assert.ok(fcl && fcl.program, 'fluidColorLayers program must compile');
    const fclFs = fcl.program.shaders.find(s => s.type === mock.gl.FRAGMENT_SHADER)?.source || '';
    assert.ok(fclFs.includes('#version 300 es'));
    assert.equal((fclFs.match(/\bvoid\s+main\s*\(/g) || []).length, 1);
    assert.ok(fclFs.includes('sampler2DArray uDyeLayers'));
    assert.ok(fclFs.includes('uFoldGeomBuf'));
    assert.ok(fclFs.includes('uFoldPermBuf'));
    assert.ok(fclFs.includes('uPlacement'));
    assert.ok(fclFs.includes('uInkMode'));
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Commutative Ink Modes, Placement Swap & Visibility Mask
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n3. Commutative ink modes (light / mix / print), placement & mask');

test('light, mix, and print modes are strictly commutative under arbitrary layer permutations', () => {
    const conc   = [0.42, 0.71, 0.25, 0.63];
    const colors = [
        [0.95, 0.22, 0.35],
        [0.10, 0.78, 0.92],
        [0.98, 0.75, 0.12],
        [0.45, 0.32, 0.96],
    ];
    const alphas = [0.9, 1.0, 0.75, 0.85];
    const perm   = [2, 0, 3, 1];
    const pConc   = perm.map(i => conc[i]);
    const pColors = perm.map(i => colors[i]);
    const pAlphas = perm.map(i => alphas[i]);
    const paper   = [0.98, 0.96, 0.93, 1.0];

    const idPerm = [0, 1, 2, 3];
    for (const inks of [FLUID_INK_LIGHT, FLUID_INK_MIX, FLUID_INK_PRINT]) {
        const a = fluidColorCompositeCPU(conc, idPerm, { colors, alphas, inks, paper });
        const b = fluidColorCompositeCPU(pConc, idPerm, { colors: pColors, alphas: pAlphas, inks, paper });
        for (let ch = 0; ch < 4; ch++) {
            assert.ok(Number.isFinite(a[ch]) && Math.abs(a[ch] - b[ch]) < 1e-12, `ink=${inks} ch=${ch}: ${a[ch]} vs ${b[ch]}`);
        }
        // Also verify permuting via `perm` matches pre-permuted colors!
        const c = fluidColorCompositeCPU(conc, perm, { colors, alphas, inks, paper });
        const expectedC = fluidColorCompositeCPU(conc, idPerm, {
            colors: perm.map(k => colors[k]),
            alphas: perm.map(k => alphas[k]),
            inks,
            paper,
        });
        for (let ch = 0; ch < 4; ch++) {
            assert.ok(Math.abs(c[ch] - expectedC[ch]) < 1e-12, `perm ink=${inks} ch=${ch}`);
        }
    }

    // Zero concentration boundary conditions
    const zLight = fluidColorCompositeCPU([0, 0, 0], [0, 1, 2], { colors: colors.slice(0, 3), inks: FLUID_INK_LIGHT });
    assert.deepEqual(zLight, [0, 0, 0, 0]);
    const zPrint = fluidColorCompositeCPU([0, 0, 0], [0, 1, 2], { colors: colors.slice(0, 3), inks: FLUID_INK_PRINT, paper });
    assert.ok(Math.abs(zPrint[0] - paper[0]) < 1e-12 && Math.abs(zPrint[3] - 1) < 1e-12);

    // Mask & placement helpers (including Float32Array alphas from ColorTiles.getAlphas())
    assert.equal(fluidInkModeId('light'), 0);
    assert.equal(fluidInkModeId('mix'), 1);
    assert.equal(fluidInkModeId('print'), 2);
    assert.equal(fluidPlacementOf({ placement: 5, n: 3 }), 2);
    assert.deepEqual(fluidPaperRGBA([0.9, 0.8, 0.7, 1]), [0.9, 0.8, 0.7, 1]);

    const masked = fluidColorLayerAlphas({ n: 4, alphas: new Float32Array([1, 0.8, 0.6, 0.9]), mask: '1010' });
    assert.equal(masked[0], 1);
    assert.equal(masked[1], 0);
    assert.ok(Math.abs(masked[2] - 0.6) < 1e-6);
    assert.equal(masked[3], 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Packed TEXTURE_2D_ARRAY, 16F fallback, multi-slice splat, sampling & undo
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n4. FluidContext packed TEXTURE_2D_ARRAY, multi-slice splat, sampling & undo/aux');

test('zero TEXTURE_2D_ARRAY allocation when colorMode=off; S=ceil(N/4) & RGBA16F fallback when ON', () => {
    const mock = sharedMock;
    const allocBefore = mock.tex3DAllocations.length;
    const ctx = createFluidContext({ getBuffer: () => ({ width: 64, height: 64, read: { attach() {} }, write: { attach() {} }, swap() {} }) }, { simResolution: 32 });
    const dye = { width: 64, height: 64, read: { fbo: mock.gl.createFramebuffer(), attach() {} }, write: { fbo: mock.gl.createFramebuffer(), attach() {} }, swap() {} };
    ctx.init(mock, dye);

    assert.equal(ctx.isColorSymActive(), false);
    assert.equal(ctx.getDyeLayersBuffer(), null);
    assert.equal(mock.tex3DAllocations.length, allocBefore, 'must allocate zero TEXTURE_2D_ARRAY when off');

    for (const [n, expectedS] of [[2, 1], [4, 1], [5, 2], [6, 2], [12, 3]]) {
        ctx.setColorSymState({ active: true, n, cosets: 'dummy', generatorPerms: [], sidePerms: [] });
        assert.equal(ctx.isColorSymActive(), true);
        const dl = ctx.getDyeLayersBuffer();
        assert.equal(dl.layerCount, n);
        assert.equal(dl.sliceCount, expectedS, `N=${n} must pack into S=${expectedS} slices`);
        assert.equal(dl.internalFormat, mock.gl.RGBA32F);
    }

    // Disabling disposes TEXTURE_2D_ARRAY cleanly
    const deletedBefore = mock.deletedTextures.length;
    ctx.setColorSymState(null);
    assert.equal(ctx.isColorSymActive(), false);
    assert.equal(ctx.getDyeLayersBuffer(), null);
    assert.ok(mock.deletedTextures.length >= deletedBefore + 2, 'must delete both ping-pong array textures');

    // RGBA16F fallback when OES_texture_float_linear is absent
    const mock16 = makeMockWebGL2({ supportLinearFloat: false, hasHalfFloat: true });
    const ctx16 = createFluidContext({}, { simResolution: 32 });
    ctx16.init(mock16, dye);
    ctx16.setColorSymState({ active: true, n: 5, cosets: 'dummy', generatorPerms: [], sidePerms: [] });
    assert.equal(ctx16.getDyeLayersBuffer().internalFormat, mock16.gl.RGBA16F);
});

test('multi-slice splat updates ALL slices before swap, handles exclusive carve, & exact sampleDyeLayersAt', () => {
    const mock = sharedMock;
    const maker = new Group_WP({ type: '*632', a: 0.55, b: 0.55, c: 0, angle_a: 0, angle_b: 90 });
    const group = maker.getGroup();
    const tbl6 = subgroupTable(maker.getPresentation(), { maxIndex: 6 });
    const sub6 = tbl6.subgroups.find(s => s.index === 6);
    const genPerms = cosetsToFoldPerms(sub6.cosets, false);
    const sidePerms = sidePermutations(group, genPerms, false);

    const dye = { width: 16, height: 16, read: { fbo: mock.gl.createFramebuffer(), attach() {} }, write: { fbo: mock.gl.createFramebuffer(), attach() {} }, swap() {} };
    const ctx = createFluidContext({}, { simResolution: 16 });
    ctx.init(mock, dye);
    ctx.setGroup(group);
    ctx.setColorSymState({
        active: true,
        n: 6,
        cosets: sub6.cosets,
        generatorPerms: genPerms,
        sidePerms,
        useOrbit: false,
        placement: 2,
        inks: FLUID_INK_LIGHT,
    });

    mock.drawLog.length = 0;
    ctx.splat({
        pointA: [0.1, 0.05],
        vx: 1, vy: 0,
        alpha: 0.9,
        mode: 'dye',
        layerIndex: 4, // in slice 1 (channels 4..5)
        symmetry: false,
        applySym: false,
        exclusive: true,
    });

    const layerSplats = mock.drawLog.filter(d => d.tag === 'nsSplatLayer');
    assert.equal(layerSplats.length, 2, 'S=2 array must draw BOTH slices before swap');
    assert.equal(layerSplats[0].uniforms.uSliceIndex, 0);
    assert.equal(layerSplats[1].uniforms.uSliceIndex, 1);
    assert.equal(layerSplats[0].uniforms.uExclusive, true);
    assert.equal(layerSplats[1].uniforms.uExclusive, true);
    assert.ok(layerSplats[0].uniforms.uAlpha > 0, 'exclusive mode must carve non-target slice 0');

    // Seed known concentrations in slice 0 & slice 1 of readTex and verify sampleDyeLayersAt screen ordering
    const dl = ctx.getDyeLayersBuffer();
    const readInfo = mock.texStore.get(dl.readTex);
    const testPnt = [0.62, -0.31];
    const folded = foldPointWithFrameAndPerm(group, testPnt, sidePerms, false, 80);
    const u = Math.max(0, Math.min(1, 0.5 * folded.pnt[0] + 0.5));
    const v = Math.max(0, Math.min(1, 0.5 * folded.pnt[1] + 0.5));
    const px = Math.max(0, Math.min(dl.width - 1, Math.floor(u * dl.width)));
    const py = Math.max(0, Math.min(dl.height - 1, Math.floor(v * dl.height)));
    const pixIdx = (py * dl.width + px) * 4;

    const homeVals = [0.11, 0.22, 0.33, 0.44, 0.55, 0.66];
    readInfo.slices[0][pixIdx + 0] = homeVals[0];
    readInfo.slices[0][pixIdx + 1] = homeVals[1];
    readInfo.slices[0][pixIdx + 2] = homeVals[2];
    readInfo.slices[0][pixIdx + 3] = homeVals[3];
    readInfo.slices[1][pixIdx + 0] = homeVals[4];
    readInfo.slices[1][pixIdx + 1] = homeVals[5];

    const sampled = ctx.sampleDyeLayersAt(testPnt);
    assert.equal(sampled.length, 6);
    const swapHome = (c, pl) => (c === 0 ? pl : (c === pl ? 0 : c));
    for (let j = 0; j < 6; j++) {
        const expectedScreen = swapHome(folded.perm[j], 2);
        assert.ok(Math.abs(sampled[expectedScreen] - homeVals[j]) < 1e-6,
            `screen class ${expectedScreen} must carry home layer ${j} value ${homeVals[j]}, got ${sampled[expectedScreen]}`);
    }

    // Verify atomic undo snapshot & binary aux save/load preserve packed multi-slice dyeLayers
    const snap = ctx.captureAuxSnapshot();
    assert.ok(snap.dyeLayers && snap.dyeLayers.sliceCount === 2 && snap.dyeLayers.data instanceof Float32Array);
    const savedAux = ctx.getAuxBufferData();
    assert.ok(savedAux.dyeLayers && savedAux.dyeLayers.sliceCount === 2 && savedAux.dyeLayers.packed);

    ctx.clearDye();
    assert.equal(mock.texStore.get(dl.readTex).slices[1][pixIdx + 1], 0, 'cleared slice 1 must be 0');

    ctx.restoreAuxSnapshot(snap);
    assert.ok(Math.abs(mock.texStore.get(dl.readTex).slices[1][pixIdx + 1] - 0.66) < 1e-6, 'snapshot restore must recover slice 1');

    ctx.clearDye();
    ctx.setAuxBufferData(savedAux);
    assert.ok(Math.abs(mock.texStore.get(dl.readTex).slices[0][pixIdx + 2] - 0.33) < 1e-6, 'aux load must recover slice 0');
    assert.ok(Math.abs(mock.texStore.get(dl.readTex).slices[1][pixIdx + 0] - 0.55) < 1e-6, 'aux load must recover slice 1');
});

test('changing color count preserves existing dye layers and leaves newly added layers empty (0)', () => {
    const mock = sharedMock;
    const dye = { width: 8, height: 8, read: { fbo: mock.gl.createFramebuffer(), attach() {} }, write: { fbo: mock.gl.createFramebuffer(), attach() {} }, swap() {} };
    const ctx = createFluidContext({}, { simResolution: 8 });
    ctx.init(mock, dye);

    // Start with N = 2 and seed known values in layers 0 and 1 at pixel 5
    ctx.setColorSymState({ active: true, n: 2, cosets: 'ba ba ba ba', generatorPerms: [], sidePerms: [] });
    let dl = ctx.getDyeLayersBuffer();
    const p = 5 * 4;
    mock.texStore.get(dl.readTex).slices[0][p + 0] = 0.77;
    mock.texStore.get(dl.readTex).slices[0][p + 1] = 0.44;

    // Grow 2 -> 3 (same slice): layers 0 & 1 preserved, layer 2 empty
    ctx.setColorSymState({ active: true, n: 3, cosets: 'acb acb bac', generatorPerms: [], sidePerms: [] });
    dl = ctx.getDyeLayersBuffer();
    assert.equal(dl.layerCount, 3);
    let s0 = mock.texStore.get(dl.readTex).slices[0];
    assert.ok(Math.abs(s0[p + 0] - 0.77) < 1e-6, 'layer 0 preserved on 2->3');
    assert.ok(Math.abs(s0[p + 1] - 0.44) < 1e-6, 'layer 1 preserved on 2->3');
    assert.equal(s0[p + 2], 0, 'new layer 2 must be empty (0) on 2->3');

    // Paint layer 2, then grow 3 -> 6 (cross-slice S=1 -> S=2): layers 0..2 preserved, 3..5 empty
    s0[p + 2] = 0.61;
    ctx.setColorSymState({ active: true, n: 6, cosets: 'dummy6', generatorPerms: [], sidePerms: [] });
    dl = ctx.getDyeLayersBuffer();
    assert.equal(dl.layerCount, 6);
    assert.equal(dl.sliceCount, 2);
    s0 = mock.texStore.get(dl.readTex).slices[0];
    let s1 = mock.texStore.get(dl.readTex).slices[1];
    assert.ok(Math.abs(s0[p + 0] - 0.77) < 1e-6, 'layer 0 preserved on 3->6');
    assert.ok(Math.abs(s0[p + 1] - 0.44) < 1e-6, 'layer 1 preserved on 3->6');
    assert.ok(Math.abs(s0[p + 2] - 0.61) < 1e-6, 'layer 2 preserved on 3->6');
    assert.equal(s0[p + 3], 0, 'new layer 3 must be empty (0) on 3->6');
    assert.equal(s1[p + 0], 0, 'new layer 4 must be empty (0) on 3->6');
    assert.equal(s1[p + 1], 0, 'new layer 5 must be empty (0) on 3->6');

    // Shrink 6 -> 2 (S=2 -> S=1): layers 0..1 preserved, dropped channels zeroed
    ctx.setColorSymState({ active: true, n: 2, cosets: 'ba ba ba ba', generatorPerms: [], sidePerms: [] });
    dl = ctx.getDyeLayersBuffer();
    assert.equal(dl.layerCount, 2);
    assert.equal(dl.sliceCount, 1);
    s0 = mock.texStore.get(dl.readTex).slices[0];
    assert.ok(Math.abs(s0[p + 0] - 0.77) < 1e-6, 'layer 0 preserved on 6->2');
    assert.ok(Math.abs(s0[p + 1] - 0.44) < 1e-6, 'layer 1 preserved on 6->2');
    assert.equal(s0[p + 2], 0, 'dropped channel 2 must be zeroed on 6->2');
    assert.equal(s0[p + 3], 0, 'dropped channel 3 must be zeroed on 6->2');

    // Grow again 2 -> 4: dropped layer 2 stays empty (no stale resurrection)
    ctx.setColorSymState({ active: true, n: 4, cosets: 'abdc bacd cdab', generatorPerms: [], sidePerms: [] });
    dl = ctx.getDyeLayersBuffer();
    s0 = mock.texStore.get(dl.readTex).slices[0];
    assert.ok(Math.abs(s0[p + 0] - 0.77) < 1e-6, 'layer 0 preserved on 2->4');
    assert.ok(Math.abs(s0[p + 1] - 0.44) < 1e-6, 'layer 1 preserved on 2->4');
    assert.equal(s0[p + 2], 0, 'layer 2 stays empty on 2->4');
    assert.equal(s0[p + 3], 0, 'layer 3 stays empty on 2->4');
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Full PipelineManager + 5 Curated WP Color Presets + FluidSplatTool + PickTool
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n5. PipelineManager + all 5 WP color presets + FluidSplatTool + PickTool');

test('all 5 curated WP color presets load, validate, initialize, step, and expose FluidColorLayers', () => {
    const presetFiles = [
        { file: 'wp_2222_2color.json',       n: 2, inks: 'light' },
        { file: 'wp_442_2color.json',        n: 2, inks: 'light' },
        { file: 'wp_s632_3color.json',       n: 3, inks: 'light' },
        { file: 'wp_632_3color_print.json',  n: 3, inks: 'print' },
        { file: 'wp_s442_4color.json',       n: 4, inks: 'mix'   },
    ];

    const mock = sharedMock;
    const pm = PipelineManager({
        bufferFormat:  'RGBA32F',
        gridSize:      64,
        createContext: (api) => createFluidContext(api, { simResolution: 32 }),
        createUITool:  (host) => createFluidSplatTool(host),
        workerFactory: makeNSWorkerFactory,
        defaultWorkers: (factory) => [
            factory.getObject('FluidInitializer'),
            factory.getObject('NavierStokesWorker'),
            factory.getObject('FluidSymmetrizationWorker'),
        ],
    });
    pm.init(mock);

    const simCtx = pm.getSimContext();

    for (const pf of presetFiles) {
        const raw = fs.readFileSync(
            path.join(REPO_ROOT, 'apps/symsim/navier_stokes/presets/wp', pf.file),
            'utf8'
        );
        const doc = JSON.parse(raw);
        const wpCfg = doc.params.symmetry.group.params;
        const maker = new Group_WP(wpCfg);
        const group = maker.getGroup();
        const realTables = makeGroupTables({
            getPresentation: () => maker.getPresentation(),
            makeWorker:      () => null,
            makeNamesWorker: () => null,
        });
        realTables.update();

        pm.setGroupTables(realTables);
        pm.setGroup(group);
        pm.setParamsMap(doc.params.pattern.patternParams.params, true);

        const symWorker = pm.getWorkers().find(w => w.getClassName() === 'FluidSymmetrizationWorker');
        assert.ok(symWorker, `${pf.file} must include FluidSymmetrizationWorker`);
        const cosets = symWorker.getParams().cosets.getValue();
        assert.deepEqual(cosetTableProblems({ group, cosets }), [], `${pf.file} cosets must be valid`);

        assert.equal(simCtx.isColorSymActive(), true, `${pf.file} must activate color symmetry`);
        assert.equal(pm.usesFluidColorLayers(), true, 'PipelineManager.usesFluidColorLayers() must be true');

        // Deferred init via getPatternData + FluidColorLayers descriptor check
        const pd = pm.getPatternData();
        assert.equal(typeof pd.getFluidColorLayers, 'function');
        const desc = pd.getFluidColorLayers();
        assert.ok(desc && desc.texture, `${pf.file} must expose TEXTURE_2D_ARRAY descriptor`);
        assert.equal(desc.n, pf.n, `${pf.file} n === ${pf.n}`);
        assert.equal(desc.sliceCount, Math.ceil(pf.n / 4));
        assert.equal(desc.inks, pf.inks, `${pf.file} ink mode === ${pf.inks}`);

        // Single step runs nsAdvectLayers, nsSymDyeLayers, and nsPreviewComposite
        mock.drawLog.length = 0;
        pm.singleStep();
        const tags = new Set(mock.drawLog.map(d => d.tag));
        assert.ok(tags.has('nsAdvectLayers'),     `${pf.file} step must run nsAdvectLayers`);
        assert.ok(tags.has('nsSymDyeLayers'),     `${pf.file} step must run nsSymDyeLayers`);
        assert.ok(tags.has('nsPreviewComposite'), `${pf.file} step must run nsPreviewComposite`);
    }

    // Verify FluidSplatTool PropertyBar visibility, digit keys 1..9, Auto, Carve, & PickTool sync
    let propChanges = 0;
    const tool = pm.createUITool({
        repaint() {},
        propertiesChanged() { propChanges++; },
    });
    const props = tool.getProperties();
    const rainbowProp = props.find(p => p.text === 'Rainbow');
    const autoProp    = props.find(p => p.text === 'Auto');
    const carveProp   = props.find(p => p.text === 'Carve');
    assert.equal(rainbowProp.visible(), false, 'Rainbow must hide when color sym is active');
    assert.equal(autoProp.visible(), true,     'Auto must show when color sym is active');
    assert.equal(carveProp.visible(), true,    'Carve must show when color sym is active');

    // Keys 1..4 select classes 0..3 (last loaded preset is wp_s442_4color, N=4)
    const ev3 = { type: 'keydown', code: 'Digit3', key: '3', isConsumed: false };
    tool.handleKey(ev3);
    assert.equal(ev3.isConsumed, true);
    assert.equal(tool.getConfig().layerIndex, 2);

    // Out-of-range digit key (Digit9 when N=4) is ignored
    const ev9 = { type: 'keydown', code: 'Digit9', key: '9', isConsumed: false };
    tool.handleKey(ev9);
    assert.equal(ev9.isConsumed, false);
    assert.equal(tool.getConfig().layerIndex, 2);

    // PickTool readout & click-to-select class sync
    const dl = simCtx.getDyeLayersBuffer();
    const readInfo = mock.texStore.get(dl.readTex);
    // Fill every pixel in home layer 1 so class != 0 dominates everywhere
    for (let i = 0; i < dl.width * dl.height; i++) {
        readInfo.slices[0][i * 4 + 0] = 0.05;
        readInfo.slices[0][i * 4 + 1] = 0.85;
        readInfo.slices[0][i * 4 + 2] = 0.12;
        readInfo.slices[0][i * 4 + 3] = 0.02;
    }
    const brushInfo = pm.getBrushInfo();
    const readout = brushInfo.formatSample([0, 0, 0, 1], { pnt: [0.02, 0.02] });
    assert.ok(readout.startsWith('Class '), `PickTool readout must start with "Class ", got "${readout}"`);
    assert.ok(readout.includes('Vel('), `PickTool readout must include velocity, got "${readout}"`);

    brushInfo.onPick({ pnt: [0.02, 0.02] });
    assert.equal(tool.getConfig().layerIndex, 1, 'PickTool click must sync dominant class into FluidSplatTool');

    // Toggle colorMode -> 'off': disposes TEXTURE_2D_ARRAY & restores Rainbow UI
    const symWorker = pm.getWorkers().find(w => w.getClassName() === 'FluidSymmetrizationWorker');
    symWorker.getParams().colorMode.setValue('off');
    assert.equal(simCtx.isColorSymActive(), false);
    assert.equal(simCtx.getDyeLayersBuffer(), null);
    assert.equal(rainbowProp.visible(), true, 'Rainbow must reappear when color sym turns off');
    assert.equal(autoProp.visible(), false,   'Auto must hide when color sym turns off');
});

console.log(`\nAll ${passed} Phase 6A tests passed!\n`);
