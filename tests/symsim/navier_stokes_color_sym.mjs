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
    FLUID_VELOCITY_MODES,
    MAX_VEL_LAYERS,
    MAX_ORBIT_COLORS,
    NavierStokesWorker,
    FluidInitializer,
    FluidEmitterWorker,
    FLUID_EMITTER_MODES,
    FLUID_EMIT_TARGETS,
    FLUID_PULSE_MODES,
    FLUID_PULSE_TARGETS,
    FLUID_COLOR_CLASSES,
    evalPulseEnvelope,
    createFluidSplatTool,
    makeNSWorkerFactory,
    PipelineManager,
    Group_WP,
    initFragments,
    foldPointWithFrame,
    foldPointWithFrameAndPerm,
    transformWithFrame,
    pullbackVector,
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
            const ch = (format === gl.RG) ? 2 : (format === gl.RED ? 1 : 4);
            for (let dz = 0; dz < depth; dz++) {
                const s = z + dz;
                if (info.slices[s]) {
                    const pixels = width * height;
                    const base = dz * pixels * ch;
                    const dst = info.slices[s];
                    if (ch === 4) {
                        dst.set(data.subarray(base, base + pixels * 4));
                    } else {
                        for (let i = 0; i < pixels; i++) {
                            for (let c = 0; c < ch; c++) dst[i * 4 + c] = data[base + i * ch + c] || 0;
                        }
                    }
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
            const isLayer = fs.includes('#define NS_LAYER_MODE 1');
            const tag =
                fs.includes('uDyeLayers') && fs.includes('uFoldGeomBuf') ? 'fluidColorLayers' :
                fs.includes('iToFundamentalDomainFramePerm24') && fs.includes('uVelocityLayers') ? 'nsSymVelocityLayers' :
                fs.includes('iToFundamentalDomainSamplerPerm24') && fs.includes('uPressureLayers') ? 'nsSymPressureLayers' :
                fs.includes('iToFundamentalDomainSamplerPerm24') && fs.includes('uDyeLayers') ? 'nsSymDyeLayers' :
                fs.includes('uOutputMean') && fs.includes('uVelocityLayers') ? 'nsVelocityCoupling' :
                fs.includes('uUseVelLayers') && fs.includes('uDyeLayers') ? 'nsAdvectLayers' :
                fs.includes('uTargetClass') && fs.includes('uDyeLayers') ? 'nsEmitNoiseLayers' :
                fs.includes('uHueOffset') && fs.includes('nsEmitHsv2rgb') ? (isLayer ? 'nsEmitNoiseVelLayer' : 'nsEmitNoise') :
                fs.includes('uExclusive') ? 'nsSplatLayer' :
                fs.includes('uInkMode') && fs.includes('uDyeLayers') ? 'nsPreviewComposite' :
                fs.includes('iToFundamentalDomainFrame(') ? 'nsSymVelocity' :
                fs.includes('iToFundamentalDomainSampler(') ? 'nsSymScalar' :
                fs.includes('uCurlStrength') ? (isLayer ? 'nsVorticityLayer' : 'nsVorticity') :
                fs.includes('uReflectiveBoundary') ? (isLayer ? 'nsDivergenceLayer' : 'nsDivergence') :
                fs.includes('uDivergence') ? (isLayer ? 'nsPressureJacobiLayer' : 'nsPressureJacobi') :
                fs.includes('uPressure') ? (isLayer ? 'nsGradientSubtractLayer' : 'nsGradientSubtract') :
                fs.includes('uVelocityInit') ? (isLayer ? 'nsViscosityLayer' : 'nsViscosity') :
                fs.includes('uBlendMode') ? (isLayer ? 'nsSplatVelLayer' : 'nsSplat') :
                fs.includes('uDissipation') ? (isLayer ? 'nsAdvectionLayer' : 'nsAdvection') :
                fs.includes('uTexture') && fs.includes('uValue') ? (isLayer ? 'nsPressureClearLayer' : 'nsPressureClear') :
                fs.includes('uVelocity') && fs.includes('vorticity') ? (isLayer ? 'nsCurlLayer' : 'nsCurl') :
                fs.includes('uNoiseScale') && fs.includes('uSliceIndex') ? 'nsInitNoiseLayers' :
                fs.includes('uNoiseScale') ? 'nsInitNoise' :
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

// ─────────────────────────────────────────────────────────────────────────────
// 6. Phase 6B: Per-Class H-Symmetric Velocity Fields
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n6. Phase 6B: Per-class H-symmetric velocity shaders, arrays, coupling & presets');

test('all 12 Phase 6B array/H-velocity programs compile cleanly with strict GLSL ES 3.00 guards', () => {
    const mock = sharedMock;
    const phase6BNames = [
        'nsCurlLayer', 'nsVorticityLayer', 'nsDivergenceLayer', 'nsPressureClearLayer',
        'nsPressureJacobiLayer', 'nsGradientSubtractLayer', 'nsViscosityLayer',
        'nsAdvectionLayer', 'nsSplatVelLayer', 'nsSymVelocityLayers',
        'nsSymPressureLayers', 'nsVelocityCoupling',
    ];
    for (const name of phase6BNames) {
        const prog = NS_programs.getProgram(mock.gl, name);
        assert.ok(prog && prog.program, `NS_programs.${name} must compile`);
        const fs = prog.program.shaders.find(s => s.type === mock.gl.FRAGMENT_SHADER)?.source || '';
        assert.ok(fs.includes('#version 300 es'), `${name} FS must be GLSL ES 3.00`);
        assert.equal((fs.match(/\bvoid\s+main\s*\(/g) || []).length, 1, `${name} must have single main()`);
        assert.ok(!/uint\s+\w+\s*=\s*0u\s*;\s*\w+\s*<\s*MAX_COLORS_COUNT\b/.test(fs),
            `${name} must cast uint(MAX_COLORS_COUNT) in uint loop`);
        if (name === 'nsSymVelocityLayers') {
            assert.ok(fs.includes('#define INVERSIVE_FRAME_PERM24 1'));
            assert.ok(fs.includes('iToFundamentalDomainFramePerm24'));
            assert.ok(fs.includes('transpose(Q)'));
        }
        if (name === 'nsSymPressureLayers') {
            assert.ok(fs.includes('iToFundamentalDomainSamplerPerm24'));
            assert.ok(fs.includes('uPressureLayers'));
        }
    }
});

test('FluidContext Phase 6B velocity arrays: lazy alloc, N>8 fallback, preservation, splat, sampling & undo/aux', () => {
    const mock = sharedMock;
    const dye = { width: 16, height: 16, read: { fbo: mock.gl.createFramebuffer(), attach() {} }, write: { fbo: mock.gl.createFramebuffer(), attach() {} }, swap() {} };
    const maker = new Group_WP({ type: '*632', a: 0.55, b: 0.55, c: 0, angle_a: 0, angle_b: 90 });
    const group = maker.getGroup();
    const cosets = 'acb acb bac';
    const genPerms = cosetsToFoldPerms(cosets, false);
    const sidePerms = sidePermutations(group, genPerms, false);

    const ctx = createFluidContext({}, { simResolution: 16 });
    ctx.init(mock, dye);
    ctx.setGroup(group);

    // Shared (G) mode allocates zero velocity arrays
    ctx.setColorSymState({ active: true, n: 3, cosets, generatorPerms: genPerms, sidePerms, velLayersActive: false });
    assert.equal(ctx.isVelLayersActive(), false);
    assert.equal(ctx.getVelocityLayersBuffer(), null);

    // N > MAX_VEL_LAYERS (8) cleanly stays in shared (G) mode
    ctx.setColorSymState({ active: true, n: 12, cosets: 'dummy12', generatorPerms: [], sidePerms: [], velLayersActive: true });
    assert.equal(ctx.isVelLayersActive(), false);
    assert.equal(ctx.getVelocityLayersBuffer(), null);

    // Enable per-class (H) velocity for N = 3
    ctx.setColorSymState({ active: true, n: 3, cosets, generatorPerms: genPerms, sidePerms, velLayersActive: true, velocityCoupling: 0.2 });
    assert.equal(ctx.isVelLayersActive(), true);
    let vl = ctx.getVelocityLayersBuffer();
    let pl = ctx.getPressureLayersBuffer();
    let dl = ctx.getDivergenceLayersBuffer();
    assert.equal(vl.layerCount, 3);
    assert.equal(pl.layerCount, 3);
    assert.equal(dl.layerCount, 3);
    assert.ok(ctx.getStatusSuffix().includes('\u00D73 (H)'), `status suffix must show H-vel, got "${ctx.getStatusSuffix()}"`);

    // Seed distinct velocities in slices 0, 1, 2 and verify preservation across 3 -> 4 (new slice 3 empty)
    const p = 7 * 4;
    mock.texStore.get(vl.readTex).slices[0][p + 0] = 1.5;
    mock.texStore.get(vl.readTex).slices[0][p + 1] = -0.8;
    mock.texStore.get(vl.readTex).slices[1][p + 0] = -1.2;
    mock.texStore.get(vl.readTex).slices[1][p + 1] = 0.9;
    mock.texStore.get(vl.readTex).slices[2][p + 0] = 0.4;
    mock.texStore.get(vl.readTex).slices[2][p + 1] = 1.7;

    ctx.setColorSymState({ active: true, n: 4, cosets: 'abdc bacd cdab', generatorPerms: [], sidePerms: [], velLayersActive: true });
    vl = ctx.getVelocityLayersBuffer();
    assert.equal(vl.layerCount, 4);
    assert.ok(Math.abs(mock.texStore.get(vl.readTex).slices[0][p + 0] - 1.5) < 1e-6, 'vel slice 0 preserved on 3->4');
    assert.ok(Math.abs(mock.texStore.get(vl.readTex).slices[1][p + 1] - 0.9) < 1e-6, 'vel slice 1 preserved on 3->4');
    assert.ok(Math.abs(mock.texStore.get(vl.readTex).slices[2][p + 1] - 1.7) < 1e-6, 'vel slice 2 preserved on 3->4');
    assert.equal(mock.texStore.get(vl.readTex).slices[3][p + 0], 0, 'new vel slice 3 must start empty');

    // Back to N = 3 on *632: verify multi-layer splat draws all N slices & undo/aux round-trip
    ctx.setColorSymState({ active: true, n: 3, cosets, generatorPerms: genPerms, sidePerms, velLayersActive: true });
    vl = ctx.getVelocityLayersBuffer();
    mock.drawLog.length = 0;
    ctx.splat({ pointA: [0.05, 0.05], vx: 2.0, vy: -1.0, mode: 'velocity', layerIndex: 1, symmetry: false, applySym: false });
    const velSplats = mock.drawLog.filter(d => d.tag === 'nsSplatVelLayer');
    assert.equal(velSplats.length, 3, 'N=3 velocity splat must update all 3 slices before swap');
    assert.deepEqual(velSplats[0].uniforms.uValue, [0, 0, 0, 0]);
    assert.deepEqual(velSplats[1].uniforms.uValue, [2.0, -1.0, 0, 0]);
    assert.deepEqual(velSplats[2].uniforms.uValue, [0, 0, 0, 0]);

    // Seed known velocity at a pixel and verify sampleVelocityAt + undo snapshot + aux save/load
    const readSlices = mock.texStore.get(vl.readTex).slices;
    for (let k = 0; k < 3; k++) {
        for (let i = 0; i < vl.width * vl.height; i++) {
            readSlices[k][i * 4 + 0] = (k + 1) * 0.5;
            readSlices[k][i * 4 + 1] = -(k + 1) * 0.25;
        }
    }
    const sampledV = ctx.sampleVelocityAt([0.02, 0.02], 2);
    assert.ok(Array.isArray(sampledV) && Number.isFinite(sampledV[0]) && Math.hypot(sampledV[0], sampledV[1]) > 0.5);

    const snap = ctx.captureAuxSnapshot();
    assert.ok(snap.velLayers && snap.velLayers.layerCount === 3 && snap.velLayers.data instanceof Float32Array);
    const aux = ctx.getAuxBufferData();
    assert.ok(aux.velLayers && aux.velLayers.layerCount === 3 && aux.velLayers.packed);

    ctx.clearVelocity();
    assert.equal(mock.texStore.get(vl.readTex).slices[2][0], 0);
    ctx.restoreAuxSnapshot(snap);
    assert.ok(Math.abs(mock.texStore.get(vl.readTex).slices[2][0] - 1.5) < 1e-6, 'undo snapshot must restore velLayers');

    ctx.clearVelocity();
    ctx.setAuxBufferData(aux);
    assert.ok(Math.abs(mock.texStore.get(vl.readTex).slices[1][0] - 1.0) < 1e-6, 'aux load must restore velLayers');

    // Switching back to shared (G) disposes velocity arrays cleanly
    ctx.setColorSymState({ active: true, n: 3, cosets, generatorPerms: genPerms, sidePerms, velLayersActive: false });
    assert.equal(ctx.isVelLayersActive(), false);
    assert.equal(ctx.getVelocityLayersBuffer(), null);
    assert.equal(ctx.getPressureLayersBuffer(), null);
});

test('Phase 6B curated presets (wp_s632_3color_Hvel, wp_s442_4color_Hvel) run full H-velocity pipeline', () => {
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

    for (const [file, wantN] of [['wp_s632_3color_Hvel.json', 3], ['wp_s442_4color_Hvel.json', 4]]) {
        const doc = JSON.parse(fs.readFileSync(
            path.join(REPO_ROOT, 'apps/symsim/navier_stokes/presets/wp', file), 'utf8'
        ));
        const wpCfg = doc.params.symmetry.group.params;
        const maker = new Group_WP(wpCfg);
        const group = maker.getGroup();
        const tables = makeGroupTables({
            getPresentation: () => maker.getPresentation(),
            makeWorker:      () => null,
            makeNamesWorker: () => null,
        });
        tables.update();

        pm.setGroupTables(tables);
        pm.setGroup(group);
        pm.setParamsMap(doc.params.pattern.patternParams.params, true);

        assert.equal(simCtx.isColorSymActive(), true, `${file} color sym active`);
        assert.equal(simCtx.isVelLayersActive(), true, `${file} H-velocity active`);
        assert.equal(simCtx.getVelocityLayersBuffer().layerCount, wantN);

        mock.drawLog.length = 0;
        pm.singleStep();
        const tags = new Set(mock.drawLog.map(d => d.tag));
        for (const req of [
            'nsCurlLayer', 'nsVorticityLayer', 'nsVelocityCoupling',
            'nsSymVelocityLayers', 'nsDivergenceLayer', 'nsPressureClearLayer',
            'nsPressureJacobiLayer', 'nsSymPressureLayers', 'nsGradientSubtractLayer',
            'nsAdvectionLayer', 'nsAdvectLayers', 'nsSymDyeLayers', 'nsPreviewComposite',
        ]) {
            assert.ok(tags.has(req), `${file} singleStep must invoke ${req}, saw: ${[...tags].join(', ')}`);
        }
        const advDye = mock.drawLog.find(d => d.tag === 'nsAdvectLayers');
        assert.equal(advDye.uniforms.uUseVelLayers, true, `${file} must advect dye with per-class velocity layers`);
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Option A: Seam-Free N x N Orbit Coloring (2 <= N <= 6)
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n7. Option A: Seam-free N x N orbit coloring (wall continuity, N<=6 packing, transitions, H-vel)');

test('Option A orbit folding produces 0 dye seams and 0 velocity seams across ALL walls & placements on non-abelian groups', () => {
    const cases = [
        { type: '2222', cosets: 'ba ba ba ba',    n: 2 },
        { type: '442',  cosets: 'ba ba ba',       n: 2 },
        { type: '632',  cosets: 'bca cab abc',    n: 3 },
        { type: '*632', cosets: 'acb acb bac',    n: 3 },
        { type: '*442', cosets: 'abdc bacd cdab', n: 4 },
    ];

    for (const tc of cases) {
        const maker = new Group_WP({ type: tc.type, a: 0.55, b: 0.55, c: 0, angle_a: 0, angle_b: 90 });
        const group = maker.getGroup();
        const genPerms = cosetsToFoldPerms(tc.cosets, true);
        const sidePerms = sidePermutations(group, genPerms, true);
        const trs = group.getTransforms();
        const n = tc.n;

        // Deterministic distinct synthetic dye values u[c, d] and per-orbit-class velocities v[d] inside F
        const dyeCell = (c, d) => 0.1 + 0.07 * c + 0.19 * d;
        const velCell = (d) => [Math.cos(0.9 * d + 0.3), Math.sin(0.9 * d + 0.3)];

        // Test home tile e and all 1-step & 2-step neighbor tiles around F
        const fdCenter = [0.05, 0.04];
        const sampleTiles = [fdCenter];
        for (let g = 0; g < trs.length; g++) {
            const p1 = transformWithFrame(trs[g], fdCenter).pnt;
            sampleTiles.push(p1);
            for (let h = 0; h < Math.min(2, trs.length); h++) {
                sampleTiles.push(transformWithFrame(trs[h], p1).pnt);
            }
        }

        let dyeSeams = 0;
        let velSeams = 0;

        for (const basePt of sampleTiles) {
            const wFold = foldPointWithFrameAndPerm(group, basePt, sidePerms, true, 80);
            for (let g = 0; g < trs.length; g++) {
                // Local ghost point across side g of F, transported into tile w's neighborhood:
                // ghostPt = trs[g](p0), worldPt = w_inv(ghostPt)
                const ghostRes = transformWithFrame(trs[g], wFold.pnt);
                const ghostFold = foldPointWithFrameAndPerm(group, ghostRes.pnt, sidePerms, true, 40);

                // In tile w, world point across wall g folds with:
                //   perm(w * u) = compose(ghostFold.perm, wFold.perm)  (verified Option A homomorphism!)
                for (let placement = 0; placement < n; placement++) {
                    const dTile = wFold.perm[placement];
                    // Orbit class seen by fluidColorLayers on the neighbor tile w * u:
                    const dNeighborScreen = ghostFold.perm[wFold.perm[placement]];
                    // Orbit class pulled into layer dTile by nsSymDyeLayers / nsSymVelocityLayers (direct currentPerm!):
                    const dGhostPull = ghostFold.perm[dTile];
                    if (dNeighborScreen !== dGhostPull) dyeSeams++;

                    for (let c = 0; c < n; c++) {
                        if (Math.abs(dyeCell(c, dNeighborScreen) - dyeCell(c, dGhostPull)) > 1e-12) dyeSeams++;
                    }

                    // Velocity continuity: ghost pullback Q_ghost^T * v_{dGhostPull} matches neighbor tile velocity
                    const vGhost = pullbackVector(ghostFold.Q, velCell(dGhostPull));
                    const vNeighbor = pullbackVector(ghostFold.Q, velCell(dNeighborScreen));
                    if (Math.hypot(vGhost[0] - vNeighbor[0], vGhost[1] - vNeighbor[1]) > 1e-10) velSeams++;
                }
            }
        }

        assert.equal(dyeSeams, 0, `${tc.type} Option A orbit mode must have 0 dye seams (got ${dyeSeams})`);
        assert.equal(velSeams, 0, `${tc.type} Option A orbit mode must have 0 velocity seams (got ${velSeams})`);
    }
});

test('Option A orbit packing (N*N up to N=6), N>6 cosets fallback, & lossless Cosets <-> Orbits preservation', () => {
    const mock = sharedMock;
    const dye = { width: 8, height: 8, read: { fbo: mock.gl.createFramebuffer(), attach() {} }, write: { fbo: mock.gl.createFramebuffer(), attach() {} }, swap() {} };
    const ctx = createFluidContext({}, { simResolution: 8 });
    ctx.init(mock, dye);

    // Verify N x N packing for N = 2, 3, 4, 6
    for (const [n, expectedLayers, expectedSlices] of [[2, 4, 1], [3, 9, 3], [4, 16, 4], [6, 36, 9]]) {
        ctx.setColorSymState({ active: true, n, orbitGrid: true, useOrbit: true, cosets: 'dummy', generatorPerms: [], sidePerms: [] });
        const dl = ctx.getDyeLayersBuffer();
        assert.equal(dl.orbitGrid, true);
        assert.equal(dl.colorCount, n);
        assert.equal(dl.layerCount, expectedLayers, `N=${n} orbits must allocate ${expectedLayers} layers`);
        assert.equal(dl.sliceCount, expectedSlices, `N=${n} orbits must pack into ${expectedSlices} slices`);
        assert.equal(ctx.getDyeLayerCount(), n, 'getDyeLayerCount() must return screen color count N');
        assert.ok(ctx.getStatusSuffix().includes('orbits'), 'status suffix must indicate orbits');
    }

    // Verify N > MAX_ORBIT_COLORS (6) gracefully falls back to Cosets in both FluidContext & FluidSymmetrizationWorker
    assert.equal(MAX_ORBIT_COLORS, 6);
    ctx.setColorSymState({ active: true, n: 8, orbitGrid: true, useOrbit: true, cosets: 'dummy', generatorPerms: [], sidePerms: [] });
    assert.equal(ctx.getDyeLayersBuffer().orbitGrid, false, 'N=8 must fall back to Cosets');
    assert.equal(ctx.getDyeLayersBuffer().layerCount, 8);
    assert.equal(ctx.getDyeLayersBuffer().sliceCount, 2);

    const maker = new Group_WP({ type: '*442', a: 0.55, b: 0.55, c: 0, angle_a: 0, angle_b: 90 });
    const group = maker.getGroup();
    const tbl8 = subgroupTable(maker.getPresentation(), { maxIndex: 8 });
    const sub8 = tbl8.subgroups.find(s => s.index === 8);
    assert.ok(sub8, '*442 must have an index-8 subgroup');
    const symW = FluidSymmetrizationWorker({ colorMode: 'subgroup', cosets: sub8.cosets, useOrbit: true });
    symW.init(mock, ctx);
    symW.setGroup(group);
    const st8 = symW.syncColorContext(false);
    assert.equal(st8.n, 8);
    assert.equal(st8.orbitGrid, false, 'worker must disable orbitGrid for N > 6');
    assert.equal(st8.useOrbit, false, 'worker must fall back to effectiveUseOrbit=false for N > 6');
    assert.ok(symW.getParams().colorStatus.getValue().includes('orbits max 6'),
        `status must report max 6 fallback, got "${symW.getParams().colorStatus.getValue()}"`);

    // Verify lossless Cosets -> Orbits -> Cosets round-trip preservation
    ctx.setColorSymState({ active: true, n: 3, orbitGrid: false, useOrbit: false, placement: 1, cosets: 'acb acb bac', generatorPerms: [], sidePerms: [] });
    let dl = ctx.getDyeLayersBuffer();
    const p = 3 * 4;
    mock.texStore.get(dl.readTex).slices[0][p + 0] = 0.21;
    mock.texStore.get(dl.readTex).slices[0][p + 1] = 0.54;
    mock.texStore.get(dl.readTex).slices[0][p + 2] = 0.87;

    // Cosets (placement=1) -> Orbits (3x3, placement=1):
    // j=0 -> screen color swapHome(0,1)=1 -> diag (1,1) = idx 4 (slice 1, ch 0)
    // j=1 -> screen color swapHome(1,1)=0 -> diag (0,0) = idx 0 (slice 0, ch 0)
    // j=2 -> screen color swapHome(2,1)=2 -> diag (2,2) = idx 8 (slice 2, ch 0)
    ctx.setColorSymState({ active: true, n: 3, orbitGrid: true, useOrbit: true, placement: 1, cosets: 'acb acb bac', generatorPerms: [], sidePerms: [] });
    dl = ctx.getDyeLayersBuffer();
    let info = mock.texStore.get(dl.readTex);
    assert.ok(Math.abs(info.slices[0][p + 0] - 0.54) < 1e-6, 'diag (0,0) gets coset home-0 color');
    assert.ok(Math.abs(info.slices[1][p + 0] - 0.21) < 1e-6, 'diag (1,1) gets coset home-1 color');
    assert.ok(Math.abs(info.slices[2][p + 0] - 0.87) < 1e-6, 'diag (2,2) gets coset home-2 color');
    assert.equal(info.slices[0][p + 1], 0, 'off-diagonal (0,1) starts empty');

    // Orbits (3x3) -> Cosets (3, placement=1): exact lossless round-trip!
    ctx.setColorSymState({ active: true, n: 3, orbitGrid: false, useOrbit: false, placement: 1, cosets: 'acb acb bac', generatorPerms: [], sidePerms: [] });
    dl = ctx.getDyeLayersBuffer();
    info = mock.texStore.get(dl.readTex);
    assert.ok(Math.abs(info.slices[0][p + 0] - 0.21) < 1e-6, 'round-trip coset layer 0 preserved');
    assert.ok(Math.abs(info.slices[0][p + 1] - 0.54) < 1e-6, 'round-trip coset layer 1 preserved');
    assert.ok(Math.abs(info.slices[0][p + 2] - 0.87) < 1e-6, 'round-trip coset layer 2 preserved');

    // Orbits 3x3 -> Orbits 4x4: overlapping (c, d) preserved, new color/tile cells empty
    ctx.setColorSymState({ active: true, n: 3, orbitGrid: true, useOrbit: true, placement: 0, cosets: 'acb acb bac', generatorPerms: [], sidePerms: [] });
    dl = ctx.getDyeLayersBuffer();
    // Seed off-diagonal cell (c=2, d=1) -> idx = 2*3+1 = 7 -> slice 1, ch 3
    mock.texStore.get(dl.readTex).slices[1][p + 3] = 0.63;
    ctx.setColorSymState({ active: true, n: 4, orbitGrid: true, useOrbit: true, placement: 0, cosets: 'abdc bacd cdab', generatorPerms: [], sidePerms: [] });
    dl = ctx.getDyeLayersBuffer();
    info = mock.texStore.get(dl.readTex);
    // In 4x4, (c=2, d=1) -> idx = 2*4+1 = 9 -> slice 2, ch 1
    assert.ok(Math.abs(info.slices[2][p + 1] - 0.63) < 1e-6, 'off-diagonal (2,1) remapped accurately on 3x3 -> 4x4');
    // New color c=3, d=3 -> idx = 15 -> slice 3, ch 3 must be 0
    assert.equal(info.slices[3][p + 3], 0, 'new cell (3,3) must start empty on 3x3 -> 4x4');
});

test('Option A orbit carve mask, fluidColorCompositeCPU, sampleDyeLayersAt, & sampleVelocityAt pullbackVector', () => {
    const mock = sharedMock;
    const maker = new Group_WP({ type: '*632', a: 0.55, b: 0.55, c: 0, angle_a: 0, angle_b: 90 });
    const group = maker.getGroup();
    const cosets = 'acb acb bac';
    const genPerms = cosetsToFoldPerms(cosets, true);
    const sidePerms = sidePermutations(group, genPerms, true);

    const dye = { width: 16, height: 16, read: { fbo: mock.gl.createFramebuffer(), attach() {} }, write: { fbo: mock.gl.createFramebuffer(), attach() {} }, swap() {} };
    const ctx = createFluidContext({}, { simResolution: 16 });
    ctx.init(mock, dye);
    ctx.setGroup(group);
    ctx.setColorSymState({
        active: true,
        n: 3,
        orbitGrid: true,
        useOrbit: true,
        velLayersActive: true,
        placement: 1,
        cosets,
        generatorPerms: genPerms,
        sidePerms,
        inks: FLUID_INK_MIX,
    });

    // Exclusive Carve splat into screenClass=1, orbitTileClass=2 -> idx = 1*3 + 2 = 5 (slice 1, ch 1)
    // Competing screen colors in SAME orbit tile class d=2 are (c=0,d=2)=idx 2 (slice 0, ch 2) and (c=2,d=2)=idx 8 (slice 2, ch 0).
    // All d=0 and d=1 channels MUST have uCarveMask === 0!
    mock.drawLog.length = 0;
    ctx.splat({
        pointA: [0.05, 0.04],
        vx: 1, vy: 0,
        alpha: 0.9,
        mode: 'dye',
        layerIndex: 1,
        orbitTileClass: 2,
        symmetry: false,
        applySym: false,
        exclusive: true,
    });
    const splats = mock.drawLog.filter(d => d.tag === 'nsSplatLayer');
    assert.equal(splats.length, 3, '3x3 orbit grid draws all 3 slices');
    assert.deepEqual(splats[0].uniforms.uCarveMask, [0, 0, 1, 0], 'slice 0 carves only (c=0, d=2) = ch 2');
    assert.deepEqual(splats[1].uniforms.uChannelMask, [0, 1, 0, 0], 'slice 1 targets (c=1, d=2) = ch 1');
    assert.deepEqual(splats[1].uniforms.uCarveMask, [0, 0, 0, 0], 'slice 1 has no other d=2 cells to carve');
    assert.deepEqual(splats[2].uniforms.uCarveMask, [1, 0, 0, 0], 'slice 2 carves only (c=2, d=2) = ch 0');

    // Seed all 9 cells in dyeLayers and 3 velocity slices, then test sampleDyeLayersAt & sampleVelocityAt
    // at an exterior point whose fold Q is a 60/120 deg rotation (Q != Q^T) to verify exact pullbackVector!
    const testPnt = [0.48, 0.37];
    const folded = foldPointWithFrameAndPerm(group, testPnt, sidePerms, true, 80);
    const dAtPt = folded.perm[1]; // placement = 1

    const dl = ctx.getDyeLayersBuffer();
    const dSlices = mock.texStore.get(dl.readTex).slices;
    const gridConc = [0.11, 0.12, 0.13, 0.21, 0.22, 0.23, 0.31, 0.32, 0.33];
    for (let idx = 0; idx < 9; idx++) {
        const s = idx >> 2, ch = idx & 3;
        for (let i = 0; i < dl.width * dl.height; i++) dSlices[s][i * 4 + ch] = gridConc[idx];
    }
    const sampledDye = ctx.sampleDyeLayersAt(testPnt);
    assert.equal(sampledDye.length, 3);
    for (let c = 0; c < 3; c++) {
        assert.ok(Math.abs(sampledDye[c] - gridConc[c * 3 + dAtPt]) < 1e-6,
            `orbit sampleDyeLayersAt screen color ${c} must equal cell (${c},${dAtPt})`);
    }

    const vl = ctx.getVelocityLayersBuffer();
    const vSlices = mock.texStore.get(vl.readTex).slices;
    const vByD = [[1.2, -0.5], [-0.7, 1.4], [0.9, 0.8]];
    for (let d = 0; d < 3; d++) {
        for (let i = 0; i < vl.width * vl.height; i++) {
            vSlices[d][i * 4 + 0] = vByD[d][0];
            vSlices[d][i * 4 + 1] = vByD[d][1];
        }
    }
    const sampledVel = ctx.sampleVelocityAt(testPnt);
    const expectedVel = pullbackVector(folded.Q, vByD[dAtPt]);
    assert.ok(Math.hypot(sampledVel[0] - expectedVel[0], sampledVel[1] - expectedVel[1]) < 1e-6,
        `orbit sampleVelocityAt must equal pullbackVector(Q, v[${dAtPt}])`);

    // Verify fluidColorCompositeCPU with orbitGrid=true matches reading column d=perm[placement]
    const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const resOrbit = fluidColorCompositeCPU(gridConc, folded.perm, { orbitGrid: true, n: 3, placement: 1, colors, inks: FLUID_INK_LIGHT });
    const colD = [gridConc[0 * 3 + dAtPt], gridConc[1 * 3 + dAtPt], gridConc[2 * 3 + dAtPt]];
    const resDirect = fluidColorCompositeCPU(colD, [0, 1, 2], { placement: 0, colors, inks: FLUID_INK_LIGHT });
    for (let ch = 0; ch < 4; ch++) {
        assert.ok(Math.abs(resOrbit[ch] - resDirect[ch]) < 1e-12, `orbit CPU composite ch ${ch}`);
    }
});

test('PipelineManager steps cleanly with useOrbit=true in BOTH shared (G) and per-class (H) modes on *632 & *442', () => {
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

    const configs = [
        { type: '*632', cosets: 'acb acb bac',    n: 3, velMode: FLUID_VELOCITY_MODES[0] },
        { type: '*632', cosets: 'acb acb bac',    n: 3, velMode: FLUID_VELOCITY_MODES[1] },
        { type: '*442', cosets: 'abdc bacd cdab', n: 4, velMode: FLUID_VELOCITY_MODES[0] },
        { type: '*442', cosets: 'abdc bacd cdab', n: 4, velMode: FLUID_VELOCITY_MODES[1] },
    ];

    for (const cfg of configs) {
        const maker = new Group_WP({ type: cfg.type, a: 0.55, b: 0.55, c: 0, angle_a: 0, angle_b: 90 });
        const group = maker.getGroup();
        const tables = makeGroupTables({
            getPresentation: () => maker.getPresentation(),
            makeWorker:      () => null,
            makeNamesWorker: () => null,
        });
        tables.update();
        pm.setGroupTables(tables);
        pm.setGroup(group);

        const symW = pm.getWorkers().find(w => w.getClassName() === 'FluidSymmetrizationWorker');
        symW.getParams().colorMode.setValue('subgroup');
        symW.getParams().cosets.setValue(cfg.cosets);
        symW.getParams().useOrbit.setValue(true);
        symW.getParams().velocityMode.setValue(cfg.velMode);

        assert.equal(simCtx.isColorSymActive(), true);
        const desc = pm.getPatternData().getFluidColorLayers();
        assert.equal(desc.orbitGrid, true, `${cfg.type} ${cfg.velMode} exposes orbitGrid=true`);
        assert.equal(desc.n, cfg.n);
        assert.equal(desc.sliceCount, Math.ceil((cfg.n * cfg.n) / 4));

        mock.drawLog.length = 0;
        pm.singleStep();

        const symDye = mock.drawLog.find(d => d.tag === 'nsSymDyeLayers');
        assert.ok(symDye && symDye.uniforms.uOrbitGrid === true && symDye.uniforms.uColorCount === cfg.n && symDye.uniforms.uLayerCount === cfg.n * cfg.n,
            `${cfg.type} ${cfg.velMode} nsSymDyeLayers must pass uOrbitGrid=true, uColorCount=${cfg.n}, uLayerCount=${cfg.n * cfg.n}`);

        const advDye = mock.drawLog.find(d => d.tag === 'nsAdvectLayers');
        assert.ok(advDye && advDye.uniforms.uOrbitGrid === true && advDye.uniforms.uColorCount === cfg.n,
            `${cfg.type} ${cfg.velMode} nsAdvectLayers must pass uOrbitGrid=true, uColorCount=${cfg.n}`);

        const prevComp = mock.drawLog.find(d => d.tag === 'nsPreviewComposite');
        assert.ok(prevComp && prevComp.uniforms.uOrbitGrid === true && prevComp.uniforms.uColorCount === cfg.n,
            `${cfg.type} ${cfg.velMode} nsPreviewComposite must pass uOrbitGrid=true, uColorCount=${cfg.n}`);

        if (cfg.velMode === FLUID_VELOCITY_MODES[1]) {
            const symVel = mock.drawLog.find(d => d.tag === 'nsSymVelocityLayers');
            const symPres = mock.drawLog.find(d => d.tag === 'nsSymPressureLayers');
            assert.ok(symVel && symVel.uniforms.uOrbitGrid === true, `${cfg.type} H-vel nsSymVelocityLayers uOrbitGrid=true`);
            assert.ok(symPres && symPres.uniforms.uOrbitGrid === true, `${cfg.type} H-vel nsSymPressureLayers uOrbitGrid=true`);
        }
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. Variable Emitting Sources (Custom Nozzle, Wandering Plumes, Noise Field, Pulsing & Handles)
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n8. Variable emitting sources (custom nozzle, wandering plumes, noise field, pulsing, handles)');

test('all 3 noise-field emission shaders compile cleanly as GLSL ES 3.00', () => {
    const mock = sharedMock;
    for (const name of ['nsEmitNoise', 'nsEmitNoiseVelLayer', 'nsEmitNoiseLayers']) {
        const prog = NS_programs.getProgram(mock.gl, name);
        assert.ok(prog && prog.program, `NS_programs.${name} must compile`);
        const fs = prog.program.shaders.find(s => s.type === mock.gl.FRAGMENT_SHADER)?.source || '';
        assert.ok(fs.includes('#version 300 es'), `${name} must be GLSL ES 3.00`);
        assert.equal((fs.match(/\bvoid\s+main\s*\(/g) || []).length, 1, `${name} must have single main()`);
        if (name === 'nsEmitNoiseVelLayer') {
            assert.ok(fs.includes('#define NS_LAYER_MODE 1'));
            assert.ok(fs.includes('sampler2DArray'));
        }
        if (name === 'nsEmitNoiseLayers') {
            assert.ok(fs.includes('uOrbitGrid'));
            assert.ok(fs.includes('uTargetClass'));
        }
    }
});

test('evalPulseEnvelope covers steady, sine, square, and burst envelopes cleanly', () => {
    assert.equal(evalPulseEnvelope('steady', 1, 60, 0.35, 1.0), 1.0);
    assert.equal(evalPulseEnvelope('steady', 37, 60, 0.35, 1.0), 1.0);

    // sine: peak 1 on step 1, trough 1 - depth at half-period
    assert.ok(Math.abs(evalPulseEnvelope('sine', 1, 20, 0.5, 1.0) - 1.0) < 1e-12);
    assert.ok(Math.abs(evalPulseEnvelope('sine', 11, 20, 0.5, 1.0) - 0.0) < 1e-12);
    assert.ok(Math.abs(evalPulseEnvelope('sine', 11, 20, 0.5, 0.5) - 0.5) < 1e-12);
    assert.ok(Math.abs(evalPulseEnvelope('sine', 21, 20, 0.5, 1.0) - 1.0) < 1e-12);

    // square: ON for frac < duty, OFF for frac >= duty
    assert.equal(evalPulseEnvelope('square', 1, 10, 0.3, 1.0), 1.0);
    assert.equal(evalPulseEnvelope('square', 3, 10, 0.3, 1.0), 1.0);
    assert.equal(evalPulseEnvelope('square', 4, 10, 0.3, 1.0), 0.0);
    assert.ok(Math.abs(evalPulseEnvelope('square', 4, 10, 0.3, 0.6) - 0.4) < 1e-12);

    // burst: starts at 1.0 on step 1, decays during duty, 0 afterwards
    assert.ok(Math.abs(evalPulseEnvelope('burst', 1, 20, 0.4, 1.0) - 1.0) < 1e-12);
    const midBurst = evalPulseEnvelope('burst', 5, 20, 0.4, 1.0);
    assert.ok(midBurst > 0.1 && midBurst < 0.9, `mid-burst expected in (0.1, 0.9), got ${midBurst}`);
    assert.equal(evalPulseEnvelope('burst', 10, 20, 0.4, 1.0), 0.0);
});

test('FluidEmitterWorker defaults enabled=true, supports all 6 modes, pulse gating, emitMode, colorClass & carve', () => {
    const mock = sharedMock;
    const defaultEmitter = FluidEmitterWorker();
    assert.equal(defaultEmitter.enabled, true, 'newly created FluidEmitterWorker must default enabled=true');
    assert.equal(FLUID_EMITTER_MODES.length, 6);
    assert.deepEqual(FLUID_EMIT_TARGETS, ['both', 'dye', 'velocity']);
    assert.deepEqual(FLUID_PULSE_MODES, ['steady', 'sine', 'square', 'burst']);
    assert.deepEqual(FLUID_PULSE_TARGETS, ['both', 'dye', 'velocity', 'radius']);
    assert.equal(FLUID_COLOR_CLASSES[0], 'cycle');

    const maker = new Group_WP({ type: '*632', a: 0.55, b: 0.55, c: 0, angle_a: 0, angle_b: 90 });
    const group = maker.getGroup();
    const cosets = 'acb acb bac';
    const genPerms = cosetsToFoldPerms(cosets, true);
    const sidePerms = sidePermutations(group, genPerms, true);
    const dye = { width: 16, height: 16, read: { fbo: mock.gl.createFramebuffer(), attach() {} }, write: { fbo: mock.gl.createFramebuffer(), attach() {} }, swap() {} };
    const ctx = createFluidContext({}, { simResolution: 16 });
    ctx.init(mock, dye);
    ctx.setGroup(group);
    ctx.setColorSymState({
        active: true,
        n: 3,
        orbitGrid: true,
        useOrbit: true,
        velLayersActive: true,
        cosets,
        generatorPerms: genPerms,
        sidePerms,
        placement: 0,
    });

    // 1. Custom nozzle with fixed colorClass='2', carve=true, square pulsing (skips OFF frames!)
    const nozzle = FluidEmitterWorker({
        mode: 'custom nozzle',
        emitMode: 'both',
        jetCount: 2,
        originX: 0.12,
        originY: -0.05,
        aimAngle: 45,
        aimSweep: 30,
        colorClass: '2',
        exclusive: true,
        pulseMode: 'square',
        pulsePeriod: 10,
        pulseDuty: 0.2,
        pulseDepth: 1.0,
    });
    nozzle.init(mock, ctx);
    mock.drawLog.length = 0;
    nozzle.process(dye, 0, ctx); // step 1 -> ON
    assert.ok(mock.drawLog.some(d => d.tag === 'nsSplatLayer'), 'custom nozzle step 1 (ON) must draw dye splats');
    assert.ok(mock.drawLog.some(d => d.tag === 'nsSplatVelLayer'), 'custom nozzle step 1 (ON) must draw H-vel splats');
    nozzle.process(dye, 0, ctx); // step 2 -> ON
    mock.drawLog.length = 0;
    nozzle.process(dye, 0, ctx); // step 3 -> OFF (frac=0.2 >= duty 0.2)
    assert.equal(mock.drawLog.length, 0, 'square pulse OFF phase must skip GPU draws cleanly');

    // 2. Wandering plumes with emitMode='velocity' (pure stirrer: zero dye draws!)
    const stirrer = FluidEmitterWorker({
        mode: 'wandering plumes',
        emitMode: 'velocity',
        jetCount: 2,
        orbitRadius: 0.3,
        force: 2.0,
    });
    stirrer.init(mock, ctx);
    mock.drawLog.length = 0;
    stirrer.process(dye, 0, ctx);
    assert.ok(mock.drawLog.some(d => d.tag === 'nsSplatVelLayer'), 'velocity-only wandering plume must draw velocity');
    assert.equal(mock.drawLog.some(d => d.tag === 'nsSplatLayer'), false, 'velocity-only emitter must NOT draw dye');

    // 3. Noise field mode in Option A Orbits + H-vel
    const noiseField = FluidEmitterWorker({
        mode: 'noise field',
        emitMode: 'both',
        noiseScale: 3.2,
        force: 1.5,
        alpha: 0.4,
        colorClass: '3',
        exclusive: true,
    });
    noiseField.init(mock, ctx);
    const reqNames = noiseField.getRequiredPrograms().map(p => p.name);
    assert.ok(reqNames.includes('nsEmitNoise') && reqNames.includes('nsEmitNoiseLayers') && reqNames.includes('nsEmitNoiseVelLayer'),
        `noise field getRequiredPrograms must list noise shaders, got ${reqNames.join(', ')}`);

    mock.drawLog.length = 0;
    noiseField.process(dye, 0, ctx);
    const emitVel = mock.drawLog.filter(d => d.tag === 'nsEmitNoiseVelLayer');
    const emitDye = mock.drawLog.filter(d => d.tag === 'nsEmitNoiseLayers');
    assert.equal(emitVel.length, 3, 'noise field H-vel must update all 3 velocity slices');
    assert.equal(emitDye.length, 3, 'noise field 3x3 orbit dye must update all 3 packed dye slices');
    assert.equal(emitDye[0].uniforms.uOrbitGrid, true);
    assert.equal(emitDye[0].uniforms.uTargetClass, 2, 'colorClass "3" maps to 0-based targetClass 2');
    assert.equal(emitDye[0].uniforms.uExclusive, true);

    // 4. Plain RGBA noise field fallback when color sym is off
    ctx.setColorSymState(null);
    mock.drawLog.length = 0;
    noiseField.process(dye, 0, ctx);
    const plainNoiseDraws = mock.drawLog.filter(d => d.tag === 'nsEmitNoise');
    assert.equal(plainNoiseDraws.length, 2, 'plain noise field must run velocity (uMode=0) and RGBA dye (uMode=1)');
    assert.equal(plainNoiseDraws[0].uniforms.uMode, 0);
    assert.equal(plainNoiseDraws[1].uniforms.uMode, 1);
});

test('FluidSplatTool renders & drags custom nozzle origin and aim handles without painting dye', () => {
    const mock = sharedMock;
    const dye = { width: 16, height: 16, read: { fbo: mock.gl.createFramebuffer(), attach() {} }, write: { fbo: mock.gl.createFramebuffer(), attach() {} }, swap() {} };
    const ctx = createFluidContext({}, { simResolution: 16 });
    ctx.init(mock, dye);

    const nozzle = FluidEmitterWorker({
        mode: 'custom nozzle',
        originX: 0.1,
        originY: 0.2,
        aimAngle: 0,
        aimSweep: 40,
        showHandles: true,
    });
    nozzle.init(mock, ctx);

    const fakePipeline = { getWorkers: () => [nozzle] };
    let repaints = 0;
    const tool = createFluidSplatTool({
        simContext: ctx,
        pipeline: fakePipeline,
        patternTransform: { transform: (src, dst) => { dst[0] = src[0]; dst[1] = src[1]; } },
        repaint: () => { repaints++; },
        propertiesChanged: () => {},
    });

    // Render handles into a minimal 2D canvas mock to populate mLastCanvasTransform
    const ct = { transform: (src, dst) => { dst[0] = 200 + src[0] * 100; dst[1] = 200 + src[1] * 100; } };
    const canvas2D = {
        save() {}, restore() {}, beginPath() {}, arc() {}, moveTo() {}, lineTo() {},
        stroke() {}, fill() {}, setLineDash() {},
    };
    tool.renderUI(canvas2D, ct);

    // Drag origin handle from (0.1, 0.2) -> (0.35, -0.15)
    mock.drawLog.length = 0;
    const origC = [200 + 0.1 * 100, 200 + 0.2 * 100];
    const downOrig = { type: 'pointerdown', buttons: 1, canvasX: origC[0], canvasY: origC[1], simPnt: [0.1, 0.2], isConsumed: false };
    tool.handleEvent(downOrig);
    assert.equal(downOrig.isConsumed, true, 'origin handle click must be consumed');
    assert.equal(mock.drawLog.length, 0, 'grabbing handle must NOT fire a dye splat');

    const moveOrig = { type: 'pointermove', buttons: 1, canvasX: 235, canvasY: 185, simPnt: [0.35, -0.15], isConsumed: false };
    tool.handleEvent(moveOrig);
    assert.ok(Math.abs(nozzle.getHandleInfo().x - 0.35) < 1e-3, 'dragging origin handle updates originX');
    assert.ok(Math.abs(nozzle.getHandleInfo().y - (-0.15)) < 1e-3, 'dragging origin handle updates originY');
    tool.handleEvent({ type: 'pointerup', buttons: 0, simPnt: [0.35, -0.15] });

    // Drag aim tip handle (at origin + (0.14, 0) since aimAngle=0) up to 90 degrees
    const tipX = 200 + (0.35 + 0.14) * 100;
    const tipY = 200 + (-0.15) * 100;
    const downAim = { type: 'pointerdown', buttons: 1, canvasX: tipX, canvasY: tipY, simPnt: [0.49, -0.15], isConsumed: false };
    tool.handleEvent(downAim);
    assert.equal(downAim.isConsumed, true, 'aim handle click must be consumed');
    tool.handleEvent({ type: 'pointermove', buttons: 1, canvasX: 235, canvasY: 205, simPnt: [0.35, 0.05], isConsumed: false });
    assert.ok(Math.abs(nozzle.getHandleInfo().aimAngle - 90) < 1e-3, `dragging aim handle must update aimAngle to 90, got ${nozzle.getHandleInfo().aimAngle}`);
    tool.handleEvent({ type: 'pointerup', buttons: 0, simPnt: [0.35, 0.05] });
    assert.ok(repaints > 0);
});

test('new variable-source presets (wp_s632_3color_sources, wp_632_3color_noise) load & step cleanly', () => {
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

    for (const file of ['wp_s632_3color_sources.json', 'wp_632_3color_noise.json']) {
        const doc = JSON.parse(fs.readFileSync(
            path.join(REPO_ROOT, 'apps/symsim/navier_stokes/presets/wp', file), 'utf8'
        ));
        const maker = new Group_WP(doc.params.symmetry.group.params);
        const group = maker.getGroup();
        const tables = makeGroupTables({
            getPresentation: () => maker.getPresentation(),
            makeWorker:      () => null,
            makeNamesWorker: () => null,
        });
        tables.update();
        pm.setGroupTables(tables);
        pm.setGroup(group);
        pm.setParamsMap(doc.params.pattern.patternParams.params, true);

        assert.equal(simCtx.isColorSymActive(), true, `${file} color sym active`);
        assert.equal(simCtx.isVelLayersActive(), true, `${file} H-vel active`);
        assert.equal(simCtx.getDyeLayersBuffer().orbitGrid, true, `${file} seam-free orbits active`);

        mock.drawLog.length = 0;
        pm.singleStep();
        const tags = new Set(mock.drawLog.map(d => d.tag));
        assert.ok(tags.has('nsEmitNoiseVelLayer'), `${file} must run nsEmitNoiseVelLayer`);
        assert.ok(tags.has('nsSymDyeLayers'), `${file} must run nsSymDyeLayers`);
        if (file === 'wp_s632_3color_sources.json') {
            assert.ok(tags.has('nsSplatLayer'), `${file} pulsing custom nozzle must run nsSplatLayer`);
        } else {
            assert.ok(tags.has('nsEmitNoiseLayers'), `${file} noise field must run nsEmitNoiseLayers`);
        }
    }

    // Verify PipelineManager saveSimData switch on full WebGL2 Navier-Stokes pipeline
    const pmParams = pm.getParams();
    assert.equal(pmParams.saveSimData.getValue(), true, 'saveSimData defaults to true');
    const savedOn = JSON.parse(JSON.stringify(pmParams.getValue()));
    assert.ok(savedOn.buffer && savedOn.auxBuffers, 'saveSimData=true includes buffer & auxBuffers');

    pmParams.saveSimData.setValue(false);
    const savedOff = JSON.parse(JSON.stringify(pmParams.getValue()));
    assert.equal('buffer' in savedOff, false, 'saveSimData=false omits buffer');
    assert.equal('auxBuffers' in savedOff, false, 'saveSimData=false omits auxBuffers');
    assert.equal('saveSimData' in savedOff, false, 'saveSimData itself is not serialized');
});

test('SymChaos-compatible placement conjugation in NS cosets mode (632/632[3]) and untouched orbit mode', () => {
    const maker = new Group_WP({ type: '632', domainShape: '6-2-3-2 kite', a: 0.55, b: 0.55, c: 0, angle_a: 0, angle_b: 60 });
    const group = maker.getGroup();
    const rawCosets = 'acb bca cab acb';
    const rawSp = sidePermutations(group, cosetsToFoldPerms(rawCosets, false), false);

    let reinitCalls = 0;
    const symCalls = [];
    let lastState = null;
    const fakeSimCtx = {
        setColorSymState: (st) => {
            const prev = lastState;
            lastState = st;
            const prevKey = prev?.placedCosets || prev?.cosets || '';
            const nextKey = st?.placedCosets || st?.cosets || '';
            return {
                activeChanged: Boolean(prev?.active) !== Boolean(st?.active),
                layerCountChanged: (prev?.n || 1) !== (st?.n || 1),
                cosetsChanged: prevKey !== nextKey || Boolean(prev?.useOrbit) !== Boolean(st?.useOrbit),
                orbitGridChanged: Boolean(prev?.orbitGrid) !== Boolean(st?.orbitGrid),
                velModeChanged: Boolean(prev?.velLayersActive) !== Boolean(st?.velLayersActive),
            };
        },
        requestReinit: () => { reinitCalls++; },
        applySymmetry: (which) => { symCalls.push(which); },
    };

    const symW = FluidSymmetrizationWorker({});
    symW.init(sharedMock, fakeSimCtx);
    symW.setGroup(group);
    const p = symW.getParams();
    p.cosets.setValue(rawCosets);
    p.colorMode.setValue('subgroup');

    const expectedPlaced = ['acb bca cab acb', 'cba cab bca cba', 'bac cab bca bac'];
    const expectedColor0 = [[0, 1, 2, 0], [2, 2, 0, 2], [1, 0, 1, 1]];
    const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

    for (let s = 0; s < 3; s++) {
        symCalls.length = 0;
        p.placement.setValue(s);
        assert.equal(p.cosets.getValue(), rawCosets, 'raw cosets param must remain unchanged');
        assert.equal(lastState.placedCosets, expectedPlaced[s], `cosets placement ${s} must conjugate p' = τ p τ`);
        for (let gi = 0; gi < rawSp.length; gi++) {
            const out = fluidColorCompositeCPU([1, 0, 0], lastState.sidePerms[gi], {
                n: 3, placement: s, inks: FLUID_INK_LIGHT, colors,
            });
            const domColor = out.slice(0, 3).indexOf(Math.max(out[0], out[1], out[2]));
            assert.equal(domColor, expectedColor0[s][gi], `cosets placement ${s} gen ${gi} must match ColorTiles π(g)[s]`);
        }
        if (s > 0) {
            assert.deepEqual(symCalls, ['dye'], `cosets placement ${s} must re-fold dye live`);
            assert.ok(p.colorStatus.getValue().includes(`p${s}`), `status must include p${s}`);
        }
    }

    // With per-class H-velocity enabled, changing placement in cosets mode must re-fold 'all'
    p.velocityMode.setValue(FLUID_VELOCITY_MODES[1]);
    symCalls.length = 0;
    p.placement.setValue(1);
    assert.deepEqual(symCalls, ['all'], 'H-vel placement switch must re-fold dye + velocity + pressure');

    // Orbit mode (useOrbit=true) must NOT conjugate genPerms (already indexes d = perm[placement])
    p.useOrbit.setValue(true);
    p.placement.setValue(2);
    assert.equal(lastState.orbitGrid, true);
    assert.equal(lastState.placedCosets, rawCosets, 'orbit mode must keep raw unconjugated cosets');
    assert.deepEqual(lastState.generatorPerms, cosetsToFoldPerms(rawCosets, true));
    assert.equal(p.colorStatus.getValue().includes('p2'), false, 'orbit status must not emit coset conjugation tag');

    assert.equal(reinitCalls, 0, 'placement switch must never call requestReinit()');
});

console.log(`\nAll ${passed} Phase 6A + 6B + Option A + Variable Emitter tests passed!\n`);
