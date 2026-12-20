/**
 * FluidContext.js
 *
 * Shared multi-buffer simulation context for the Navier-Stokes orbifold fluid
 * pipeline (passed as the 3rd argument to workers by PipelineManager).
 *
 * Owns:
 *   - dye          (aliases PipelineManager's primary RGBA DoubleFBO at gridSize)
 *   - dyeLayers    (lazy Phase 6A ping-pong TEXTURE_2D_ARRAY of ceil(N/4) packed
 *                   4-channel concentration slices when subgroup color symmetry is ON)
 *   - velocity     (RG32F/RG16F DoubleFBO at simResolution)
 *   - curl         (R32F/R16F FBO at simResolution)
 *   - divergence   (R32F/R16F FBO at simResolution)
 *   - pressure     (R32F/R16F DoubleFBO at simResolution)
 *   - velocityInit (optional RG32F/RG16F scratch FBO for implicit viscosity)
 */

import {
    createFBO,
    createDoubleFBO,
    makeMultiComponentPatternData,
    initFragments,
    NS_programs,
    nsFragments,
    foldPointWithFrame,
    foldPointWithFrameAndPerm,
    transformWithFrame,
    pushforwardVector,
    pullbackVector,
    resolveMetricParams,
    METRIC_KIND_KLEINIAN,
    buildKulkarniPinkallMetricField,
    fluidInkModeId,
    fluidColorLayerAlphas,
    fluidPlacementOf,
    fluidPaperRGBA,
    defaultLayerColors,
    MAX_COLORS_COUNT,
    MAX_ORBIT_COLORS,
    saveBufferData,
    loadBufferData,
    fa2str,
    str2fa,
} from './modules.js';

export const SIM_RESOLUTIONS = ['64', '128', '256', '512'];
export const SPLAT_SHAPES = ['gauss', 'disk', 'ring'];
export const MAX_VEL_LAYERS = 8;
const SPLAT_SHAPE_ID = { gauss: 0, disk: 1, ring: 2 };

const UV_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    0.5,
    u_rotation: 0.0,
    u_center:   [0.5, 0.5],
};

function parseSimRes(val, fallback = 256) {
    const n = parseInt(val, 10);
    return (Number.isFinite(n) && n >= 16 && n <= 2048) ? n : fallback;
}

function swapHome(c, placement) {
    return (c === 0) ? placement : ((c === placement) ? 0 : c);
}

function disposeFBO(gl, fbo) {
    if (!gl || !fbo) return;
    try {
        if (fbo.texture && gl.deleteTexture) gl.deleteTexture(fbo.texture);
        if (fbo.fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(fbo.fbo);
    } catch (_) { /* ignore */ }
}

function disposeDoubleFBO(gl, dbl) {
    if (!gl || !dbl) return;
    disposeFBO(gl, dbl.read);
    disposeFBO(gl, dbl.write);
}

/**
 * Create a FluidContext bound to a PipelineManager's lifecycle API.
 */
export function createFluidContext(api = {}, options = {}) {
    let mGLCtx          = null;
    let mDye            = null;
    let mGroup          = null;
    let mGroupTables    = null;
    let mSimResolution  = parseSimRes(options.simResolution ?? 256, 256);

    let mVelocity       = null;
    let mVelocityInit   = null;
    let mCurl           = null;
    let mDivergence     = null;
    let mPressure       = null;
    let mUseHalf        = false;
    let mManualFilter   = false;

    // Phase 6A subgroup color-symmetric separated dye layers
    let mColorSym       = null; // descriptor pushed by FluidSymmetrizationWorker
    let mDyeLayers      = null; // ping-pong packed TEXTURE_2D_ARRAY bundle
    let mActiveClass    = 0;
    let mOnClassChange  = null;

    // Phase 6B optional per-class H-symmetric velocity/pressure/divergence arrays (N <= MAX_VEL_LAYERS)
    let mVelocityLayers     = null; // ping-pong RG32F/RG16F TEXTURE_2D_ARRAY (depth N)
    let mPressureLayers     = null; // ping-pong R32F/R16F TEXTURE_2D_ARRAY (depth N)
    let mDivergenceLayers   = null; // single-sided R32F/R16F TEXTURE_2D_ARRAY (depth N)
    let mVelocityInitLayers = null; // lazy single-sided RG32F/RG16F TEXTURE_2D_ARRAY (viscosity > 0)
    let mDummyArrayTex      = null; // 1x1x1 dummy sampler2DArray when Phase 6B vel layers are inactive
    let mGroupVersion       = 0;
    let mMetricParams       = null;
    let mKleinianTex        = null;
    let mKleinianKey        = '';
    let mDummyMetricTex     = null;

    // DoubleFBO-like read wrapper for the single-sided curl FBO so
    // VisualizationColormap / VisualizationBumpmap / DataPlotPanel can read it directly.
    const mCurlView = {
        get read()   { return mCurl; },
        get width()  { return mCurl ? mCurl.width : 0; },
        get height() { return mCurl ? mCurl.height : 0; },
    };

    function resolveFloatFormats(glCtx) {
        const gl  = glCtx.gl;
        const ext = glCtx.ext;
        const noFloatLinear = !!(ext && ext.supportLinearFiltering === false);
        const hasHalf = !!(gl.RG16F && gl.R16F && gl.RGBA16F && gl.HALF_FLOAT);
        mUseHalf = noFloatLinear && hasHalf;
        mManualFilter = noFloatLinear && !hasHalf;

        const rgInt   = mUseHalf ? gl.RG16F   : gl.RG32F;
        const rInt    = mUseHalf ? gl.R16F    : gl.R32F;
        const rgbaInt = mUseHalf ? gl.RGBA16F : gl.RGBA32F;
        const type    = mUseHalf ? gl.HALF_FLOAT : gl.FLOAT;
        const filter  = mManualFilter ? gl.NEAREST : gl.LINEAR;
        return { rgInt, rInt, rgbaInt, type, filter };
    }

    // ── Packed 4-layer TEXTURE_2D_ARRAY management (Phase 6A) ────────────────

    function disposeDyeLayers(glOverride = null) {
        const gl = glOverride || mGLCtx?.gl;
        if (!mDyeLayers) return;
        if (gl) {
            try {
                if (mDyeLayers.readTex && gl.deleteTexture)  gl.deleteTexture(mDyeLayers.readTex);
                if (mDyeLayers.writeTex && gl.deleteTexture) gl.deleteTexture(mDyeLayers.writeTex);
                for (const f of (mDyeLayers.readFBOs || []))  if (f?.fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(f.fbo);
                for (const f of (mDyeLayers.writeFBOs || [])) if (f?.fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(f.fbo);
            } catch (_) { /* ignore */ }
        }
        mDyeLayers = null;
    }

    function createTypedArraySide(gl, width, height, depth, internalFormat, format, type, filter) {
        gl.activeTexture(gl.TEXTURE0);
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, internalFormat, width, height, depth, 0, format, type, null);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);

        const fbos = [];
        for (let s = 0; s < depth; s++) {
            const fbo = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, s);
            fbos.push({ fbo, width, height, slice: s });
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return { tex, fbos };
    }

    function createArraySide(gl, width, height, sliceCount, rgbaInt, type, filter) {
        return createTypedArraySide(gl, width, height, sliceCount, rgbaInt, gl.RGBA, type, filter);
    }

    function disposeArrayBundle(gl, bundle) {
        if (!gl || !bundle) return;
        try {
            if (bundle.tex && gl.deleteTexture)      gl.deleteTexture(bundle.tex);
            if (bundle.readTex && gl.deleteTexture)  gl.deleteTexture(bundle.readTex);
            if (bundle.writeTex && gl.deleteTexture) gl.deleteTexture(bundle.writeTex);
            for (const f of (bundle.fbos || []))      if (f?.fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(f.fbo);
            for (const f of (bundle.readFBOs || []))  if (f?.fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(f.fbo);
            for (const f of (bundle.writeFBOs || [])) if (f?.fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(f.fbo);
        } catch (_) { /* ignore */ }
    }

    function disposeVelLayers(glOverride = null) {
        const gl = glOverride || mGLCtx?.gl;
        if (gl) {
            disposeArrayBundle(gl, mVelocityLayers);
            disposeArrayBundle(gl, mPressureLayers);
            disposeArrayBundle(gl, mDivergenceLayers);
            disposeArrayBundle(gl, mVelocityInitLayers);
        }
        mVelocityLayers = null;
        mPressureLayers = null;
        mDivergenceLayers = null;
        mVelocityInitLayers = null;
    }

    function clearArrayBundle(bundle) {
        if (!mGLCtx || !mGLCtx.gl || !bundle) return;
        const gl = mGLCtx.gl;
        gl.disable(gl.BLEND);
        gl.clearColor(0, 0, 0, 0);
        const list = bundle.fbos ? [bundle.fbos] : [bundle.readFBOs, bundle.writeFBOs];
        for (const fbos of list) {
            for (let s = 0; s < (fbos ? fbos.length : 0); s++) {
                gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbos[s].fbo);
                gl.clear(gl.COLOR_BUFFER_BIT);
            }
        }
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    }

    function ensureDummyArrayTex() {
        if (mDummyArrayTex || !mGLCtx || !mGLCtx.gl) return mDummyArrayTex;
        const gl = mGLCtx.gl;
        const { rgbaInt, type, filter } = resolveFloatFormats(mGLCtx);
        gl.activeTexture(gl.TEXTURE0);
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, rgbaInt, 1, 1, 1, 0, gl.RGBA, type, null);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        mDummyArrayTex = tex;
        return mDummyArrayTex;
    }

    function ensureVelLayers() {
        if (!mGLCtx || !mGLCtx.gl) return null;
        const gl = mGLCtx.gl;
        const wantVelLayers = !!(mColorSym && mColorSym.active && mColorSym.velLayersActive
            && (mColorSym.n | 0) >= 2 && (mColorSym.n | 0) <= MAX_VEL_LAYERS);
        if (!wantVelLayers) {
            disposeVelLayers(gl);
            return null;
        }
        const size = mSimResolution;
        const n = mColorSym.n | 0;

        if (mVelocityLayers && mVelocityLayers.width === size && mVelocityLayers.height === size
            && mVelocityLayers.layerCount === n) {
            return mVelocityLayers;
        }

        // Preserve existing per-class velocities across color-count changes (or seed from shared mVelocity)
        let prevVelLayers = null;
        let prevSharedVel = null;
        if (mVelocityLayers && mVelocityLayers.width === size && mVelocityLayers.height === size) {
            prevVelLayers = readVelLayers();
        } else if (!mVelocityLayers && mVelocity && mVelocity.width === size && mVelocity.height === size) {
            prevSharedVel = readRG(mVelocity);
        }

        disposeVelLayers(gl);
        const { rgInt, rInt, type, filter } = resolveFloatFormats(mGLCtx);

        const velA = createTypedArraySide(gl, size, size, n, rgInt, gl.RG,  type, filter);
        const velB = createTypedArraySide(gl, size, size, n, rgInt, gl.RG,  type, filter);
        mVelocityLayers = {
            readTex:        velA.tex,
            writeTex:       velB.tex,
            readFBOs:       velA.fbos,
            writeFBOs:      velB.fbos,
            width:          size,
            height:         size,
            layerCount:     n,
            internalFormat: rgInt,
            swap() {
                const t = this.readTex;  this.readTex  = this.writeTex;  this.writeTex  = t;
                const f = this.readFBOs; this.readFBOs = this.writeFBOs; this.writeFBOs = f;
            },
        };

        const pA = createTypedArraySide(gl, size, size, n, rInt, gl.RED, type, filter);
        const pB = createTypedArraySide(gl, size, size, n, rInt, gl.RED, type, filter);
        mPressureLayers = {
            readTex:        pA.tex,
            writeTex:       pB.tex,
            readFBOs:       pA.fbos,
            writeFBOs:      pB.fbos,
            width:          size,
            height:         size,
            layerCount:     n,
            internalFormat: rInt,
            swap() {
                const t = this.readTex;  this.readTex  = this.writeTex;  this.writeTex  = t;
                const f = this.readFBOs; this.readFBOs = this.writeFBOs; this.writeFBOs = f;
            },
        };

        const divSide = createTypedArraySide(gl, size, size, n, rInt, gl.RED, type, gl.NEAREST);
        mDivergenceLayers = {
            tex:            divSide.tex,
            fbos:           divSide.fbos,
            width:          size,
            height:         size,
            layerCount:     n,
            internalFormat: rInt,
        };

        clearArrayBundle(mVelocityLayers);
        clearArrayBundle(mPressureLayers);
        clearArrayBundle(mDivergenceLayers);

        const sliceRG = size * size * 2;
        if (prevVelLayers && prevVelLayers.data) {
            const keepN = Math.min(prevVelLayers.layerCount, n);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            for (let k = 0; k < keepN; k++) {
                const sub = prevVelLayers.data.subarray(k * sliceRG, (k + 1) * sliceRG);
                for (const tex of [mVelocityLayers.readTex, mVelocityLayers.writeTex]) {
                    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
                    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, k, size, size, 1, gl.RG, gl.FLOAT, sub);
                }
            }
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        } else if (prevSharedVel && prevSharedVel.data) {
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            for (let k = 0; k < n; k++) {
                for (const tex of [mVelocityLayers.readTex, mVelocityLayers.writeTex]) {
                    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
                    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, k, size, size, 1, gl.RG, gl.FLOAT, prevSharedVel.data);
                }
            }
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        }

        return mVelocityLayers;
    }

    function ensureVelocityInitLayersBuffer() {
        if (!mGLCtx || !mGLCtx.gl || !mVelocityLayers) return null;
        const { width, height, layerCount } = mVelocityLayers;
        if (mVelocityInitLayers && mVelocityInitLayers.width === width
            && mVelocityInitLayers.height === height && mVelocityInitLayers.layerCount === layerCount) {
            return mVelocityInitLayers;
        }
        const gl = mGLCtx.gl;
        disposeArrayBundle(gl, mVelocityInitLayers);
        const { rgInt, type } = resolveFloatFormats(mGLCtx);
        const side = createTypedArraySide(gl, width, height, layerCount, rgInt, gl.RG, type, gl.NEAREST);
        mVelocityInitLayers = {
            tex:            side.tex,
            fbos:           side.fbos,
            width,
            height,
            layerCount,
            internalFormat: rgInt,
        };
        return mVelocityInitLayers;
    }

    function readPlainDyeCoverage(gl, dye, w, h) {
        if (!gl || !dye || !dye.read || !dye.read.fbo || dye.width !== w || dye.height !== h) return null;
        if (typeof gl.readPixels !== 'function') return null;
        try {
            const raw = new Float32Array(w * h * 4);
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, dye.read.fbo);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, raw);
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
            const slice0 = new Float32Array(w * h * 4);
            let anyNonZero = false;
            for (let i = 0; i < w * h; i++) {
                const r = raw[4 * i], g = raw[4 * i + 1], b = raw[4 * i + 2], a = raw[4 * i + 3];
                const cov = Math.max(0, Math.min(1, Math.max(a, r, g, b)));
                if (cov > 1e-6) {
                    slice0[4 * i] = cov;
                    anyNonZero = true;
                }
            }
            return anyNonZero ? slice0 : null;
        } catch (_) {
            try { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); } catch (__) { /* ignore */ }
            return null;
        }
    }

    function uploadDyeSlices(gl, target, packedData, sliceCountOverride = null) {
        const w = target.width, h = target.height;
        const sliceLen = w * h * 4;
        const count = Math.min(sliceCountOverride ?? target.sliceCount, target.sliceCount);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        for (let s = 0; s < count; s++) {
            const sub = packedData.subarray(s * sliceLen, (s + 1) * sliceLen);
            for (const tex of [target.readTex, target.writeTex]) {
                gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
                gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, s, w, h, 1, gl.RGBA, gl.FLOAT, sub);
            }
        }
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    }

    function ensureDyeLayers() {
        if (!mGLCtx || !mGLCtx.gl) return null;
        const gl = mGLCtx.gl;
        if (!mColorSym || !mColorSym.active || !(mColorSym.n >= 2)) {
            disposeDyeLayers(gl);
            return null;
        }
        const dye = getDyeBuffer();
        const w = dye ? dye.width : 512;
        const h = dye ? dye.height : 512;
        const n = Math.min(MAX_COLORS_COUNT, mColorSym.n | 0);
        const orbitGrid = !!(mColorSym.orbitGrid && n <= MAX_ORBIT_COLORS);
        const totalLayers = orbitGrid ? (n * n) : n;
        const sliceCount = Math.max(1, Math.ceil(totalLayers / 4));
        const nextPlacement = fluidPlacementOf(mColorSym);

        if (mDyeLayers && mDyeLayers.width === w && mDyeLayers.height === h
            && mDyeLayers.colorCount === n && mDyeLayers.layerCount === totalLayers
            && mDyeLayers.sliceCount === sliceCount && !!mDyeLayers.orbitGrid === orbitGrid) {
            return mDyeLayers;
        }

        // Preserve existing dye layers across color-count and Cosets <-> Orbits transitions;
        // newly added color classes or orbit cells stay empty (0.0).
        let prevLayers = null;
        let prevPlainSlice0 = null;
        if (mDyeLayers && mDyeLayers.width === w && mDyeLayers.height === h) {
            prevLayers = readDyeLayers();
        } else if (!mDyeLayers && dye) {
            prevPlainSlice0 = readPlainDyeCoverage(gl, dye, w, h);
        }

        disposeDyeLayers(gl);
        const { rgbaInt, type, filter } = resolveFloatFormats(mGLCtx);
        const sideA = createArraySide(gl, w, h, sliceCount, rgbaInt, type, filter);
        const sideB = createArraySide(gl, w, h, sliceCount, rgbaInt, type, filter);

        mDyeLayers = {
            readTex:        sideA.tex,
            writeTex:       sideB.tex,
            readFBOs:       sideA.fbos,
            writeFBOs:      sideB.fbos,
            width:          w,
            height:         h,
            colorCount:     n,
            layerCount:     totalLayers,
            sliceCount,
            orbitGrid,
            internalFormat: rgbaInt,
            swap() {
                const t = this.readTex;   this.readTex   = this.writeTex;  this.writeTex  = t;
                const f = this.readFBOs;  this.readFBOs  = this.writeFBOs; this.writeFBOs = f;
            },
        };

        clearDyeLayers();

        const pixCount = w * h;
        const sliceLen = pixCount * 4;
        if (prevLayers && prevLayers.data) {
            const prevN = prevLayers.colorCount || prevLayers.layerCount;
            const prevOrbit = !!prevLayers.orbitGrid;
            const prevPlacement = ((prevLayers.placement | 0) % Math.max(1, prevN) + Math.max(1, prevN)) % Math.max(1, prevN);

            if (!prevOrbit && !orbitGrid) {
                // Cosets -> Cosets: fast slice copy for 0..min(prevN, n)-1
                const keepN = Math.min(prevN, n);
                const copySlices = Math.min(prevLayers.sliceCount, sliceCount, Math.ceil(keepN / 4));
                if (copySlices > 0) {
                    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                    for (let s = 0; s < copySlices; s++) {
                        const sub = new Float32Array(prevLayers.data.subarray(s * sliceLen, (s + 1) * sliceLen));
                        const validCh = Math.min(4, keepN - s * 4);
                        if (validCh < 4) {
                            for (let i = 0; i < pixCount; i++) {
                                const base = i * 4;
                                for (let ch = validCh; ch < 4; ch++) sub[base + ch] = 0;
                            }
                        }
                        for (const tex of [mDyeLayers.readTex, mDyeLayers.writeTex]) {
                            gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
                            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, s, w, h, 1, gl.RGBA, gl.FLOAT, sub);
                        }
                    }
                    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
                    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
                }
            } else {
                const dstData = new Float32Array(sliceLen * sliceCount);
                const srcData = prevLayers.data;
                const copyChannel = (srcIdx, dstIdx) => {
                    const ss = srcIdx >> 2, sc = srcIdx & 3;
                    const ds = dstIdx >> 2, dc = dstIdx & 3;
                    const srcOff = ss * sliceLen + sc;
                    const dstOff = ds * sliceLen + dc;
                    for (let p = 0; p < pixCount; p++) {
                        dstData[dstOff + 4 * p] = srcData[srcOff + 4 * p];
                    }
                };
                const keepN = Math.min(prevN, n);
                if (prevOrbit && orbitGrid) {
                    // Orbits -> Orbits: preserve overlapping (c, d) cells
                    for (let c = 0; c < keepN; c++) {
                        for (let d = 0; d < keepN; d++) {
                            copyChannel(c * prevN + d, c * n + d);
                        }
                    }
                } else if (!prevOrbit && orbitGrid) {
                    // Cosets -> Orbits: place each coset color c onto diagonal cell (c, c)
                    for (let j = 0; j < prevN; j++) {
                        const c = swapHome(j, prevPlacement);
                        if (c < n) copyChannel(j, c * n + c);
                    }
                } else {
                    // Orbits -> Cosets: preserve diagonal (c, c) and any home-tile (c, prevPlacement) ink
                    for (let c = 0; c < keepN; c++) {
                        const dstLayer = swapHome(c, nextPlacement);
                        const ds = dstLayer >> 2, dc = dstLayer & 3;
                        const dstOff = ds * sliceLen + dc;
                        const diagIdx = c * prevN + c;
                        const homeIdx = c * prevN + prevPlacement;
                        const s1 = (diagIdx >> 2) * sliceLen + (diagIdx & 3);
                        const s2 = (homeIdx >> 2) * sliceLen + (homeIdx & 3);
                        if (diagIdx === homeIdx) {
                            for (let p = 0; p < pixCount; p++) {
                                dstData[dstOff + 4 * p] = srcData[s1 + 4 * p];
                            }
                        } else {
                            for (let p = 0; p < pixCount; p++) {
                                const a = srcData[s1 + 4 * p];
                                const b = srcData[s2 + 4 * p];
                                dstData[dstOff + 4 * p] = a > b ? a : b;
                            }
                        }
                    }
                }
                uploadDyeSlices(gl, mDyeLayers, dstData);
            }
        } else if (prevPlainSlice0) {
            if (orbitGrid) {
                const dstData = new Float32Array(sliceLen * sliceCount);
                const idx = nextPlacement * n + nextPlacement;
                const ds = idx >> 2, dc = idx & 3;
                const dstOff = ds * sliceLen + dc;
                for (let p = 0; p < pixCount; p++) {
                    dstData[dstOff + 4 * p] = prevPlainSlice0[4 * p];
                }
                uploadDyeSlices(gl, mDyeLayers, dstData);
            } else {
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                for (const tex of [mDyeLayers.readTex, mDyeLayers.writeTex]) {
                    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
                    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, w, h, 1, gl.RGBA, gl.FLOAT, prevPlainSlice0);
                }
                gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
            }
        }

        return mDyeLayers;
    }

    function clearDyeLayers() {
        if (!mGLCtx || !mGLCtx.gl || !mDyeLayers) return;
        const gl = mGLCtx.gl;
        gl.disable(gl.BLEND);
        gl.clearColor(0, 0, 0, 0);
        for (let s = 0; s < mDyeLayers.sliceCount; s++) {
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mDyeLayers.readFBOs[s].fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mDyeLayers.writeFBOs[s].fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    }

    // ── Simulation buffer allocation ─────────────────────────────────────────

    function allocateSimBuffers(size) {
        if (!mGLCtx || !mGLCtx.gl) return;
        const gl = mGLCtx.gl;
        if (mVelocity && mVelocity.width === size && mVelocity.height === size) return;

        const { rgInt, rInt, type, filter } = resolveFloatFormats(mGLCtx);

        disposeDoubleFBO(gl, mVelocity);
        disposeFBO(gl, mVelocityInit);
        disposeFBO(gl, mCurl);
        disposeFBO(gl, mDivergence);
        disposeDoubleFBO(gl, mPressure);
        mVelocityInit = null;

        mVelocity   = createDoubleFBO(gl, size, size, rgInt, gl.RG,  type, filter);
        mCurl       = createFBO(      gl, size, size, rInt,  gl.RED, type, gl.NEAREST);
        mDivergence = createFBO(      gl, size, size, rInt,  gl.RED, type, gl.NEAREST);
        mPressure   = createDoubleFBO(gl, size, size, rInt,  gl.RED, type, filter);

        clearVelocity();
        clearPressure();
        clearSingle(mCurl);
        clearSingle(mDivergence);
    }

    function ensureVelocityInitBuffer() {
        if (!mGLCtx || !mGLCtx.gl || !mVelocity) return null;
        if (mVelocityInit && mVelocityInit.width === mVelocity.width && mVelocityInit.height === mVelocity.height) {
            return mVelocityInit;
        }
        const gl = mGLCtx.gl;
        disposeFBO(gl, mVelocityInit);
        const { rgInt, type } = resolveFloatFormats(mGLCtx);
        mVelocityInit = createFBO(gl, mVelocity.width, mVelocity.height, rgInt, gl.RG, type, gl.NEAREST);
        return mVelocityInit;
    }

    function clearSingle(fbo, rgba = [0, 0, 0, 0]) {
        if (!mGLCtx || !mGLCtx.gl || !fbo) return;
        const gl = mGLCtx.gl;
        gl.disable(gl.BLEND);
        gl.clearColor(rgba[0], rgba[1], rgba[2], rgba[3]);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbo.fbo);
        gl.clear(gl.COLOR_BUFFER_BIT);
    }

    function clearDouble(dbl, rgba = [0, 0, 0, 0]) {
        if (!dbl) return;
        clearSingle(dbl.read, rgba);
        clearSingle(dbl.write, rgba);
    }

    function clearDye(rgba = [0, 0, 0, 0]) {
        forEachDyeLayer((buf) => clearDouble(buf, rgba));
        clearDyeLayers();
    }

    function clearVelocity() {
        clearDouble(mVelocity, [0, 0, 0, 0]);
        clearSingle(mCurl, [0, 0, 0, 0]);
        clearSingle(mDivergence, [0, 0, 0, 0]);
        clearArrayBundle(mVelocityLayers);
        clearArrayBundle(mDivergenceLayers);
    }

    function clearPressure() {
        clearDouble(mPressure, [0, 0, 0, 0]);
        clearArrayBundle(mPressureLayers);
    }

    function clearAll() {
        clearDye();
        clearVelocity();
        clearPressure();
    }

    // ── Lifecycle hooks called by PipelineManager ────────────────────────────

    function init(glCtx, mainBuffer) {
        mGLCtx = glCtx;
        mDye = mainBuffer;
        initFragments(nsFragments);
        allocateSimBuffers(mSimResolution);
        ensureDyeLayers();
        ensureVelLayers();
    }

    function onResize(mainBuffer) {
        mDye = mainBuffer;
        ensureDyeLayers();
    }

    function resamplePose({ map, newSize, runResample }) {
        if (!mGLCtx || !mGLCtx.gl || typeof runResample !== 'function') return;
        const gl = mGLCtx.gl;
        const { rgbaInt, rgInt, type, filter } = resolveFloatFormats(mGLCtx);

        if (mVelocity) {
            const vw = mVelocity.width, vh = mVelocity.height;
            const dstVel = createDoubleFBO(gl, vw, vh, rgInt, gl.RG, type, filter);
            runResample({ source: mVelocity.read, target: dstVel.read, width: vw, height: vh, map, hasGroup: false, isVector: true });
            runResample({ source: mVelocity.read, target: dstVel.write, width: vw, height: vh, map, hasGroup: false, isVector: true });
            disposeDoubleFBO(gl, mVelocity);
            mVelocity = dstVel;
            clearPressure();
            clearSingle(mCurl);
            clearSingle(mDivergence);
        }

        if (isColorSymActive() && mDyeLayers) {
            const src = mDyeLayers;
            const sideA = createArraySide(gl, newSize, newSize, src.sliceCount, rgbaInt, type, filter);
            const sideB = createArraySide(gl, newSize, newSize, src.sliceCount, rgbaInt, type, filter);
            for (let s = 0; s < src.sliceCount; s++) {
                runResample({ source: src.readTex, isArray: true, srcLayer: s, target: sideA.fbos[s], width: newSize, height: newSize, map, hasGroup: false, isVector: false });
                runResample({ source: src.readTex, isArray: true, srcLayer: s, target: sideB.fbos[s], width: newSize, height: newSize, map, hasGroup: false, isVector: false });
            }
            disposeDyeLayers(gl);
            mDyeLayers = {
                readTex:        sideA.tex,
                writeTex:       sideB.tex,
                readFBOs:       sideA.fbos,
                writeFBOs:      sideB.fbos,
                width:          newSize,
                height:         newSize,
                colorCount:     src.colorCount,
                layerCount:     src.layerCount,
                sliceCount:     src.sliceCount,
                orbitGrid:      src.orbitGrid,
                internalFormat: rgbaInt,
                swap() {
                    const t = this.readTex;   this.readTex   = this.writeTex;  this.writeTex  = t;
                    const f = this.readFBOs;  this.readFBOs  = this.writeFBOs; this.writeFBOs = f;
                },
            };
        }

        if (isVelLayersActive() && mVelocityLayers) {
            const src = mVelocityLayers;
            const vw = src.width, vh = src.height;
            const velA = createTypedArraySide(gl, vw, vh, src.layerCount, rgInt, gl.RG, type, filter);
            const velB = createTypedArraySide(gl, vw, vh, src.layerCount, rgInt, gl.RG, type, filter);
            for (let s = 0; s < src.layerCount; s++) {
                runResample({ source: src.readTex, isArray: true, srcLayer: s, target: velA.fbos[s], width: vw, height: vh, map, hasGroup: false, isVector: true });
                runResample({ source: src.readTex, isArray: true, srcLayer: s, target: velB.fbos[s], width: vw, height: vh, map, hasGroup: false, isVector: true });
            }
            disposeArrayBundle(gl, mVelocityLayers);
            mVelocityLayers = {
                readTex:        velA.tex,
                writeTex:       velB.tex,
                readFBOs:       velA.fbos,
                writeFBOs:      velB.fbos,
                width:          vw,
                height:         vh,
                layerCount:     src.layerCount,
                internalFormat: rgInt,
                swap() {
                    const t = this.readTex;  this.readTex  = this.writeTex;  this.writeTex  = t;
                    const f = this.readFBOs; this.readFBOs = this.writeFBOs; this.writeFBOs = f;
                },
            };
            clearArrayBundle(mPressureLayers);
        }
    }

    function setGroup(group) {
        mGroup = group;
        mGroupVersion++;
        mKleinianKey = '';
    }

    function setMetricParams(mp) {
        mMetricParams = mp || null;
    }

    function float32ToHalfArray(src) {
        const out = new Uint16Array(src.length);
        const f32 = new Float32Array(1);
        const u32 = new Uint32Array(f32.buffer);
        for (let i = 0; i < src.length; i++) {
            f32[0] = src[i];
            const x = u32[0];
            const sign = (x >> 16) & 0x8000;
            const exp  = ((x >> 23) & 0xff) - 112;
            const mant = x & 0x7fffff;
            if (exp <= 0) out[i] = sign;
            else if (exp >= 31) out[i] = sign | 0x7c00;
            else out[i] = sign | (exp << 10) | (mant >> 13);
        }
        return out;
    }

    function getDummyMetricTex() {
        if (!mGLCtx || !mGLCtx.gl) return null;
        if (!mDummyMetricTex) {
            const gl = mGLCtx.gl;
            const { rgbaInt, type, filter } = resolveFloatFormats(mGLCtx);
            const data = mUseHalf
                ? float32ToHalfArray(new Float32Array([1, 1, 0, 1]))
                : new Float32Array([1, 1, 0, 1]);
            const t = gl.createTexture();
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, t);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, rgbaInt, 1, 1, 0, gl.RGBA, type, data);
            gl.bindTexture(gl.TEXTURE_2D, null);
            mDummyMetricTex = t;
        }
        return mDummyMetricTex;
    }

    function disposeKleinianTex(gl) {
        if (!gl || !mKleinianTex) return;
        try { gl.deleteTexture?.(mKleinianTex); } catch (_) { /* ignore */ }
        mKleinianTex = null;
        mKleinianKey = '';
    }

    function getMetricTexture() {
        if (!mGLCtx || !mGLCtx.gl) return null;
        const mp = mMetricParams;
        if (!mp || mp.kind !== METRIC_KIND_KLEINIAN || !mGroup) {
            return getDummyMetricTex();
        }
        const safeScale = (Number.isFinite(mp.gain) && mp.gain > 1e-4)
            ? mp.gain
            : (1.0 / Math.max(mp.radius || 1.0, 1e-4));
        const minMu = mp.minMu ?? 0.05;
        const kpSize = Math.max(64, Math.min(256, (mp.kpSize | 0) || 128));
        const key = `g${mGroupVersion}|${kpSize}|${safeScale.toFixed(4)}|${minMu.toFixed(4)}`;
        if (mKleinianTex && mKleinianKey === key) return mKleinianTex;

        const field = buildKulkarniPinkallMetricField(mGroup, {
            size:        kpSize,
            metricScale: safeScale,
            minMu,
        });
        if (!field) {
            disposeKleinianTex(mGLCtx.gl);
            return getDummyMetricTex();
        }

        const gl = mGLCtx.gl;
        const { rgbaInt, type, filter } = resolveFloatFormats(mGLCtx);
        if (!mKleinianTex) mKleinianTex = gl.createTexture();
        const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, mKleinianTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        const payload = mUseHalf ? float32ToHalfArray(field.data) : field.data;
        gl.texImage2D(gl.TEXTURE_2D, 0, rgbaInt, field.width, field.height, 0, gl.RGBA, type, payload);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        mKleinianKey = key;
        return mKleinianTex;
    }

    function setGroupTables(tables) {
        mGroupTables = tables;
    }

    function setSimResolution(size) {
        const next = parseSimRes(size, 256);
        if (next === mSimResolution && mVelocity && mVelocity.width === next) return false;
        mSimResolution = next;
        if (mGLCtx) {
            allocateSimBuffers(next);
            ensureVelLayers();
            if (api.notifyImageChanged) api.notifyImageChanged();
        }
        return true;
    }

    // ── Phase 6A / 6B color-symmetry state & layer accessors ─────────────────

    function setColorSymState(desc) {
        const prevActive     = !!(mColorSym && mColorSym.active);
        const prevN          = prevActive ? (mColorSym.n | 0) : 1;
        const prevCosets     = prevActive ? String(mColorSym.placedCosets || mColorSym.cosets || '') : '';
        const prevUseOrbit   = prevActive ? !!mColorSym.useOrbit : false;
        const prevOrbitGrid  = prevActive ? !!mColorSym.orbitGrid : false;
        const prevVelLayers  = !!(prevActive && mColorSym.velLayersActive);
        const nextDesc       = (desc && desc.active && (desc.n | 0) >= 2) ? desc : null;
        const nextVelLayers  = !!(nextDesc && nextDesc.velLayersActive && (nextDesc.n | 0) <= MAX_VEL_LAYERS);

        // Preserve latest evolved composites before disposing layer arrays
        if (prevActive && !nextDesc && isColorSymActive()) {
            syncPreviewComposite();
        }
        if (prevVelLayers && !nextVelLayers && isVelLayersActive()) {
            syncVelocityPreview();
        }

        mColorSym = nextDesc;
        const nextActive    = !!mColorSym;
        const nextN         = nextActive ? (mColorSym.n | 0) : 1;
        const nextCosets    = nextActive ? String(mColorSym.placedCosets || mColorSym.cosets || '') : '';
        const nextUseOrbit  = nextActive ? !!mColorSym.useOrbit : false;
        const nextOrbitGrid = nextActive ? !!mColorSym.orbitGrid : false;

        ensureDyeLayers();
        ensureVelLayers();
        if (isColorSymActive()) {
            syncPreviewComposite();
        }
        if (isVelLayersActive()) {
            syncVelocityPreview();
        }
        api.notifyToolUIChanged?.();
        return {
            activeChanged:     prevActive !== nextActive,
            layerCountChanged: prevN !== nextN,
            cosetsChanged:     (prevCosets !== nextCosets) || (prevUseOrbit !== nextUseOrbit),
            orbitGridChanged:  prevOrbitGrid !== nextOrbitGrid,
            velModeChanged:    prevVelLayers !== nextVelLayers,
        };
    }

    function isColorSymActive() {
        return !!(mColorSym && mColorSym.active && mDyeLayers && mDyeLayers.colorCount >= 2);
    }

    function isVelLayersActive() {
        return !!(isColorSymActive() && mColorSym.velLayersActive && mVelocityLayers && mVelocityLayers.layerCount >= 2);
    }

    function syncVelocityPreview(metricParams = null) {
        if (!mGLCtx || !mGLCtx.gl || !isVelLayersActive() || !mVelocity) return;
        const gl = mGLCtx.gl;
        const prog = NS_programs.getProgram(gl, 'nsVelocityCoupling');
        if (!prog) return;
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mVelocity.width, mVelocity.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);
        prog.setUniforms({
            uVelocityLayers: mVelocityLayers.readTex,
            uLayerCount:     mVelocityLayers.layerCount,
            uLayerIndex:     0,
            uDecay:          1.0,
            uOutputMean:     true,
        });
        prog.blit(mVelocity.write);
        mVelocity.swap();
        computeCurl(metricParams);
    }

    function getDyeBuffer() {
        return mDye || (api.getBuffer ? api.getBuffer() : null);
    }

    function getDyeLayerCount() {
        return isColorSymActive() ? mDyeLayers.colorCount : 1;
    }

    function forEachDyeLayer(fn) {
        const dye = getDyeBuffer();
        if (dye && typeof fn === 'function') fn(dye, 0);
    }

    function forEachDyeSlice(fn) {
        if (!mDyeLayers || typeof fn !== 'function') return;
        for (let s = 0; s < mDyeLayers.sliceCount; s++) {
            fn(mDyeLayers.readTex, mDyeLayers.writeFBOs[s], s);
        }
    }

    /**
     * Composite packed color-symmetry layers into the primary RGBA `mDye` buffer
     * (identity permutation) so Bumpmap, Colormap ('dye'), and Slice Plot stay live.
     */
    function syncPreviewComposite() {
        if (!mGLCtx || !mGLCtx.gl || !isColorSymActive()) return;
        const dye = getDyeBuffer();
        if (!dye) return;
        const gl = mGLCtx.gl;
        const prog = NS_programs.getProgram(gl, 'nsPreviewComposite');
        const cs = mColorSym;
        const n = mDyeLayers.colorCount;
        const colorsFlat = new Float32Array(3 * MAX_COLORS_COUNT);
        const def = defaultLayerColors(Math.max(1, n));
        for (let c = 0; c < n; c++) {
            const col = (Array.isArray(cs.colors) && cs.colors[c]) || def[c];
            colorsFlat[3 * c]     = +col[0] || 0;
            colorsFlat[3 * c + 1] = +col[1] || 0;
            colorsFlat[3 * c + 2] = +col[2] || 0;
        }
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, dye.width, dye.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);
        prog.setUniforms({
            uDyeLayers:   mDyeLayers.readTex,
            uLayerCount:  mDyeLayers.layerCount,
            uColorCount:  n,
            uSliceCount:  mDyeLayers.sliceCount,
            uPlacement:   fluidPlacementOf(cs),
            uInkMode:     fluidInkModeId(cs.inks),
            uOrbitGrid:   !!mDyeLayers.orbitGrid,
            uPaperColor:  new Float32Array(fluidPaperRGBA(cs.paper)),
            uLayerColors: colorsFlat,
            uLayerAlpha:  fluidColorLayerAlphas(cs),
        });
        prog.blit(dye.write);
        dye.swap();
    }

    /** Descriptor passed through PatternData to VisualizationImage -> FluidColorLayers. */
    function getFluidColorLayers() {
        if (!isColorSymActive()) return null;
        const cs = mColorSym;
        return {
            texture:        mDyeLayers.readTex,
            n:              mDyeLayers.colorCount,
            sliceCount:     mDyeLayers.sliceCount,
            generatorPerms: cs.generatorPerms,
            sidePerms:      cs.sidePerms,
            useOrbit:       !!cs.useOrbit,
            orbitGrid:      !!mDyeLayers.orbitGrid,
            placement:      fluidPlacementOf(cs),
            inks:           cs.inks || 'light',
            colors:         cs.colors,
            alphas:         cs.alphas,
            mask:           cs.mask || '',
            paper:          cs.paper,
        };
    }

    // ── Multi-component PatternData & component tree ─────────────────────────

    function getPatternData(mainBuffer) {
        const dye = mainBuffer || getDyeBuffer();
        const components = [{ name: 'dye', buffer: dye }];
        if (mVelocity) components.push({ name: 'velocity',  buffer: mVelocity });
        if (mCurl)     components.push({ name: 'vorticity', buffer: mCurlView });
        if (mPressure) components.push({ name: 'pressure',  buffer: mPressure });
        return makeMultiComponentPatternData({
            components,
            getFluidColorLayers,
        });
    }

    function getComponentTree() {
        return [
            { id: 'dye',       kind: 'buffer', children: [] },
            { id: 'velocity',  kind: 'buffer', children: [] },
            { id: 'vorticity', kind: 'buffer', children: [] },
            { id: 'pressure',  kind: 'buffer', children: [] },
        ];
    }

    function getStatusSuffix() {
        const orbTag = (isColorSymActive() && mDyeLayers.orbitGrid) ? ' orbits' : '';
        if (isVelLayersActive()) {
            return `vel ${mSimResolution}\u00B2\u00D7${mVelocityLayers.layerCount} (H) \u00B7 ${mDyeLayers.colorCount} colors${orbTag}`;
        }
        if (isColorSymActive()) {
            return `vel ${mSimResolution}\u00B2 \u00B7 ${mDyeLayers.colorCount} colors${orbTag}`;
        }
        return `vel ${mSimResolution}\u00B2`;
    }

    // ── Shared GPU capsule splat (used by Initializer, Emitter, & SplatTool) ─

    function blitSplat(targetDbl, pA, pB, val4, radius, shapeId, ringAspect, blendMode) {
        if (!mGLCtx || !mGLCtx.gl || !targetDbl) return;
        const gl = mGLCtx.gl;
        const prog = NS_programs.getProgram(gl, 'nsSplat');
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, targetDbl.width, targetDbl.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);
        prog.setUniforms({
            uSource:     targetDbl.read,
            uPointA:     pA,
            uPointB:     pB,
            uValue:      val4,
            uRadius:     radius,
            uRingAspect: ringAspect,
            uShape:      shapeId,
            uBlendMode:  blendMode,
        });
        prog.blit(targetDbl.write);
        targetDbl.swap();
    }

    function blitVelLayerSplat(pA, pB, vel2, layerIdx, radius, shapeId, ringAspect) {
        if (!mGLCtx || !mGLCtx.gl || !mVelocityLayers) return;
        const gl = mGLCtx.gl;
        const prog = NS_programs.getProgram(gl, 'nsSplatVelLayer');
        if (!prog) return;
        const n = mVelocityLayers.layerCount;
        const targetLayer = ((layerIdx | 0) % n + n) % n;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mVelocityLayers.width, mVelocityLayers.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);
        prog.setUniforms({
            uSource:     mVelocityLayers.readTex,
            uPointA:     pA,
            uPointB:     pB,
            uRadius:     radius,
            uRingAspect: ringAspect,
            uShape:      shapeId,
            uBlendMode:  0,
        });
        // Update ALL N slices before swapping so non-target velocity layers never go stale
        for (let k = 0; k < n; k++) {
            prog.setUniforms({
                uLayerIndex: k,
                uValue:      (k === targetLayer) ? [vel2[0], vel2[1], 0, 0] : [0, 0, 0, 0],
            });
            prog.blit(mVelocityLayers.writeFBOs[k]);
        }
        mVelocityLayers.swap();
    }

    function blitLayerSplat(pA, pB, layerIdx, alpha, radius, shapeId, ringAspect, exclusive) {
        if (!mGLCtx || !mGLCtx.gl || !mDyeLayers) return;
        const gl = mGLCtx.gl;
        const prog = NS_programs.getProgram(gl, 'nsSplatLayer');
        const totalLayers = mDyeLayers.layerCount;
        const colorCount = mDyeLayers.colorCount || totalLayers;
        const isOrbit = !!mDyeLayers.orbitGrid;
        const safeIdx = ((layerIdx | 0) % totalLayers + totalLayers) % totalLayers;
        const targetSlice = Math.floor(safeIdx / 4);
        const targetCh = safeIdx - targetSlice * 4;
        const targetOrbitClass = isOrbit ? (safeIdx % colorCount) : -1;
        const mask = [
            targetCh === 0 ? 1 : 0,
            targetCh === 1 ? 1 : 0,
            targetCh === 2 ? 1 : 0,
            targetCh === 3 ? 1 : 0,
        ];

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mDyeLayers.width, mDyeLayers.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);
        prog.setUniforms({
            uDyeLayers:  mDyeLayers.readTex,
            uPointA:     pA,
            uPointB:     pB,
            uRadius:     radius,
            uRingAspect: ringAspect,
            uShape:      shapeId,
        });

        // Update ALL slices before swapping so non-target slices never go stale.
        // In Option A orbit mode, Carve only attenuates competing screen colors inside
        // the SAME orbit tile class `targetOrbitClass`, leaving other tiles untouched!
        for (let s = 0; s < mDyeLayers.sliceCount; s++) {
            const isTarget = (s === targetSlice);
            const carveMask = [0, 0, 0, 0];
            let hasCarve = false;
            if (exclusive) {
                for (let ch = 0; ch < 4; ch++) {
                    const idx = s * 4 + ch;
                    if (idx >= totalLayers || idx === safeIdx) continue;
                    if (!isOrbit || (idx % colorCount) === targetOrbitClass) {
                        carveMask[ch] = 1;
                        hasCarve = true;
                    }
                }
            }
            prog.setUniforms({
                uSliceIndex:  s,
                uChannelMask: isTarget ? mask : [0, 0, 0, 0],
                uCarveMask:   carveMask,
                uAlpha:       (isTarget || hasCarve) ? alpha : 0.0,
                uExclusive:   !!(exclusive && (isTarget || hasCarve)),
            });
            prog.blit(mDyeLayers.writeFBOs[s]);
        }
        mDyeLayers.swap();
    }

    /**
     * Stamp a directional velocity and/or dye splat (point or capsule) into the
     * fluid buffers with exact orbifold tangent-frame folding and seamless crown
     * stamping across fundamental-domain boundaries.
     *
     * In Phase 6A subgroup color-symmetry mode (`isColorSymActive()`):
     *   - `opt.layerIndex` chooses the SCREEN color class painted under the cursor.
     *   - Folding `pointA` yields `(pA0, Q, perm, invPerm)`; we inject into home
     *     layer `invPerm[swapHome(layerIndex, placement)]` inside F and into exact
     *     permuted layers `sidePerms[g][homeLayer]` across immediate crown walls!
     *   - `opt.exclusive` carves competing color classes under the stroke.
     */
    function splat(opt = {}) {
        if (!mGLCtx || !mGLCtx.gl) return;
        const colorActive = isColorSymActive();
        const dyeBuf = getDyeBuffer();
        const mode = opt.mode || 'both';
        const doVel = (mode === 'both' || mode === 'velocity') && !!mVelocity;
        const doDye = (mode === 'both' || mode === 'dye') && (colorActive ? !!mDyeLayers : !!dyeBuf);
        if (!doVel && !doDye) return;

        const pA = opt.pointA || [0, 0];
        const pB = opt.pointB || pA;
        const vx = opt.vx ?? 0;
        const vy = opt.vy ?? 0;
        const color = opt.color || [0.6, 0.2, 0.8, 0.8];
        const alpha = Number.isFinite(opt.alpha) ? opt.alpha : (color[3] ?? 0.85);
        const radius = Math.max(0.002, opt.radius ?? 0.06);
        const shapeId = SPLAT_SHAPE_ID[opt.shape] ?? 0;
        const ringAspect = opt.ringAspect ?? 0.5;
        const dyeBlendMode = (opt.dyeBlend === 'add') ? 2 : 1;
        const exclusive = !!opt.exclusive;
        const useSym = opt.symmetry !== false && !!mGroup;
        const wantApplySym = opt.applySym !== false;

        const stamps = [];
        if (colorActive) {
            const cs = mColorSym;
            const n = mDyeLayers.colorCount;
            const isOrbit = !!mDyeLayers.orbitGrid;
            const placement = fluidPlacementOf(cs);
            const screenClass = ((opt.layerIndex ?? 0) % n + n) % n;
            const unswappedScreen = swapHome(screenClass, placement);
            const sidePerms = cs.sidePerms || [];

            if (isOrbit) {
                // Option A seam-free orbit grid: dye cell = screenClass * N + d, vel layer = d.
                if (useSym) {
                    const folded = foldPointWithFrameAndPerm(mGroup, pA, sidePerms, true, 80);
                    const pA0 = folded.pnt;
                    const pB0 = (pB === pA) ? pA0 : transformWithFrame(folded.refs, pB).pnt;
                    const v0  = pushforwardVector(folded.Q, [vx, vy]);
                    const dHome = Number.isInteger(opt.orbitTileClass)
                        ? (((opt.orbitTileClass % n) + n) % n)
                        : ((folded.perm && folded.perm.length === n) ? folded.perm[placement] : placement);
                    stamps.push({ pA: pA0, pB: pB0, v: v0, dyeLayer: screenClass * n + dHome, velLayer: dHome });

                    // Immediate crown neighbors across each side g of F:
                    // A neighbor brush centered at nbA = tr(pA0) spills back into F where
                    // nsSymDyeLayers pulls (c, dHome) from (c, nbFold.invPerm[dHome]).
                    const directTrs = (typeof mGroup.getTransforms === 'function') ? mGroup.getTransforms() : [];
                    const bound = 1.0 + 2.5 * radius;
                    for (let g = 0; g < directTrs.length; g++) {
                        const tr = directTrs[g];
                        const nbA = transformWithFrame(tr, pA0);
                        if (Math.max(Math.abs(nbA.pnt[0]), Math.abs(nbA.pnt[1])) > bound) continue;
                        const nbB = (pB === pA) ? nbA.pnt : transformWithFrame(tr, pB0).pnt;
                        const nbV = pushforwardVector(nbA.Q, v0);
                        const nbFold = foldPointWithFrameAndPerm(mGroup, nbA.pnt, sidePerms, true, 20);
                        const dNb = (nbFold.invPerm && nbFold.invPerm.length === n)
                            ? nbFold.invPerm[dHome]
                            : dHome;
                        stamps.push({ pA: nbA.pnt, pB: nbB, v: nbV, dyeLayer: screenClass * n + dNb, velLayer: dNb });
                    }
                } else {
                    const dHome = Number.isInteger(opt.orbitTileClass)
                        ? (((opt.orbitTileClass % n) + n) % n)
                        : placement;
                    stamps.push({ pA, pB, v: [vx, vy], dyeLayer: screenClass * n + dHome, velLayer: dHome });
                }
            } else if (useSym) {
                const folded = foldPointWithFrameAndPerm(mGroup, pA, sidePerms, false, 80);
                const pA0 = folded.pnt;
                const pB0 = (pB === pA) ? pA0 : transformWithFrame(folded.refs, pB).pnt;
                const v0  = pushforwardVector(folded.Q, [vx, vy]);
                const homeLayer = (folded.invPerm && folded.invPerm.length === n)
                    ? folded.invPerm[unswappedScreen]
                    : unswappedScreen;
                stamps.push({ pA: pA0, pB: pB0, v: v0, dyeLayer: homeLayer, velLayer: homeLayer });

                // Immediate crown neighbors across each side g of F with exact permuted class
                const directTrs = (typeof mGroup.getTransforms === 'function') ? mGroup.getTransforms() : [];
                const bound = 1.0 + 2.5 * radius;
                for (let g = 0; g < directTrs.length; g++) {
                    const tr = directTrs[g];
                    const nbA = transformWithFrame(tr, pA0);
                    if (Math.max(Math.abs(nbA.pnt[0]), Math.abs(nbA.pnt[1])) > bound) continue;
                    const nbB = (pB === pA) ? nbA.pnt : transformWithFrame(tr, pB0).pnt;
                    const nbV = pushforwardVector(nbA.Q, v0);
                    // Compute exact fold permutation at neighbor point so paired non-involutive
                    // walls (translations / 3-fold / 4-fold / 6-fold rotations) match nsSymDyeLayers!
                    const nbFold = foldPointWithFrameAndPerm(mGroup, nbA.pnt, sidePerms, false, 20);
                    const nbLayer = (nbFold.perm && nbFold.perm.length === n)
                        ? nbFold.perm[homeLayer]
                        : ((sidePerms[g] && sidePerms[g].length === n) ? sidePerms[g][homeLayer] : homeLayer);
                    stamps.push({ pA: nbA.pnt, pB: nbB, v: nbV, dyeLayer: nbLayer, velLayer: nbLayer });
                }
            } else {
                stamps.push({ pA, pB, v: [vx, vy], dyeLayer: unswappedScreen, velLayer: unswappedScreen });
            }

            const useVelLayers = isVelLayersActive();
            for (let i = 0; i < stamps.length; i++) {
                const st = stamps[i];
                if (doVel) {
                    if (useVelLayers) {
                        blitVelLayerSplat(st.pA, st.pB, st.v, st.velLayer, radius, shapeId, ringAspect);
                    } else {
                        blitSplat(mVelocity, st.pA, st.pB, [st.v[0], st.v[1], 0, 0], radius, shapeId, ringAspect, 0);
                    }
                }
                if (doDye) {
                    blitLayerSplat(st.pA, st.pB, st.dyeLayer, alpha, radius, shapeId, ringAspect, exclusive);
                }
            }
        } else {
            if (useSym) {
                const folded = foldPointWithFrame(mGroup, pA, 80);
                const pA0 = folded.pnt;
                const pB0 = (pB === pA) ? pA0 : transformWithFrame(folded.transform, pB).pnt;
                const v0  = pushforwardVector(folded.Q, [vx, vy]);
                stamps.push({ pA: pA0, pB: pB0, v: v0 });

                const directTrs = (typeof mGroup.getTransforms === 'function') ? mGroup.getTransforms() : [];
                const bound = 1.0 + 2.5 * radius;
                for (let i = 0; i < directTrs.length; i++) {
                    const tr = directTrs[i];
                    const nbA = transformWithFrame(tr, pA0);
                    if (Math.max(Math.abs(nbA.pnt[0]), Math.abs(nbA.pnt[1])) > bound) continue;
                    const nbB = (pB === pA) ? nbA.pnt : transformWithFrame(tr, pB0).pnt;
                    const nbV = pushforwardVector(nbA.Q, v0);
                    stamps.push({ pA: nbA.pnt, pB: nbB, v: nbV });
                }
            } else {
                stamps.push({ pA, pB, v: [vx, vy] });
            }

            for (let i = 0; i < stamps.length; i++) {
                const st = stamps[i];
                if (doVel) {
                    blitSplat(mVelocity, st.pA, st.pB, [st.v[0], st.v[1], 0, 0], radius, shapeId, ringAspect, 0);
                }
                if (doDye) {
                    blitSplat(dyeBuf, st.pA, st.pB, color, radius, shapeId, ringAspect, dyeBlendMode);
                }
            }
        }

        if (useSym && wantApplySym && api.applySymmetry) {
            api.applySymmetry(mode === 'velocity' ? 'velocity' : (mode === 'dye' ? 'dye' : 'all'));
        } else {
            if (colorActive && doDye) syncPreviewComposite();
            if (isVelLayersActive() && doVel) syncVelocityPreview();
        }
    }

    /**
     * Inject continuous drifting curl-noise velocity forcing and/or organic
     * simplex dye clouds (used by FluidEmitterWorker's `noise field` mode).
     * Supports plain RGBA, Phase 6A Cosets, Phase 6B H-velocity, and Option A Orbits.
     */
    function emitNoiseField(opt = {}) {
        if (!mGLCtx || !mGLCtx.gl) return;
        const gl = mGLCtx.gl;
        const mode = opt.mode || 'both';
        const scale = Math.max(0.1, Number(opt.scale) || 3.0);
        const offset = Array.isArray(opt.offset) ? opt.offset : [0, 0];
        const strength = Number.isFinite(opt.strength) ? opt.strength : 1.0;
        const alpha = Math.max(0, Math.min(1, Number.isFinite(opt.alpha) ? opt.alpha : 0.4));
        const colorful = opt.colorful !== false;
        const col = Array.isArray(opt.color) ? opt.color : [1.0, 0.2, 0.4];
        const color3 = [+col[0] || 0, +col[1] || 0, +col[2] || 0];
        const hueOffset = Number.isFinite(opt.hueOffset) ? opt.hueOffset : 0.0;
        const targetClass = Number.isInteger(opt.targetClass) ? opt.targetClass : -1;
        const exclusive = !!opt.exclusive;

        const colorActive = isColorSymActive();
        const velLayersOn = isVelLayersActive();
        const dyeBuf = getDyeBuffer();
        const doVel = (mode === 'both' || mode === 'velocity') && Math.abs(strength) > 1e-6 && (velLayersOn ? !!mVelocityLayers : !!mVelocity);
        const doDye = (mode === 'both' || mode === 'dye') && alpha > 1e-6 && (colorActive ? !!mDyeLayers : !!dyeBuf);
        if (!doVel && !doDye) return;

        gl.disable(gl.BLEND);

        if (doVel) {
            if (velLayersOn) {
                const prog = NS_programs.getProgram(gl, 'nsEmitNoiseVelLayer');
                if (prog) {
                    gl.viewport(0, 0, mVelocityLayers.width, mVelocityLayers.height);
                    prog.bind();
                    prog.setUniforms(UV_QUAD_UNI);
                    prog.setUniforms({
                        uSource:    mVelocityLayers.readTex,
                        uMode:      0,
                        uScale:     scale,
                        uStrength:  strength,
                        uOffset:    offset,
                        uAlpha:     0.0,
                        uColorful:  false,
                        uColor:     [0, 0, 0],
                        uHueOffset: 0.0,
                    });
                    for (let k = 0; k < mVelocityLayers.layerCount; k++) {
                        prog.setUniforms({ uLayerIndex: k });
                        prog.blit(mVelocityLayers.writeFBOs[k]);
                    }
                    mVelocityLayers.swap();
                }
            } else {
                const prog = NS_programs.getProgram(gl, 'nsEmitNoise');
                if (prog) {
                    gl.viewport(0, 0, mVelocity.width, mVelocity.height);
                    prog.bind();
                    prog.setUniforms(UV_QUAD_UNI);
                    prog.setUniforms({
                        uSource:    mVelocity.read,
                        uMode:      0,
                        uScale:     scale,
                        uStrength:  strength,
                        uOffset:    offset,
                        uAlpha:     0.0,
                        uColorful:  false,
                        uColor:     [0, 0, 0],
                        uHueOffset: 0.0,
                    });
                    prog.blit(mVelocity.write);
                    mVelocity.swap();
                }
            }
        }

        if (doDye) {
            if (colorActive) {
                const prog = NS_programs.getProgram(gl, 'nsEmitNoiseLayers');
                if (prog) {
                    gl.viewport(0, 0, mDyeLayers.width, mDyeLayers.height);
                    prog.bind();
                    prog.setUniforms(UV_QUAD_UNI);
                    prog.setUniforms({
                        uDyeLayers:   mDyeLayers.readTex,
                        uLayerCount:  mDyeLayers.layerCount,
                        uColorCount:  mDyeLayers.colorCount || mDyeLayers.layerCount,
                        uOrbitGrid:   !!mDyeLayers.orbitGrid,
                        uTargetClass: targetClass,
                        uPlacement:   fluidPlacementOf(mColorSym),
                        uScale:       scale,
                        uOffset:      offset,
                        uAlpha:       alpha,
                        uExclusive:   exclusive,
                    });
                    for (let s = 0; s < mDyeLayers.sliceCount; s++) {
                        prog.setUniforms({ uSliceIndex: s });
                        prog.blit(mDyeLayers.writeFBOs[s]);
                    }
                    mDyeLayers.swap();
                }
            } else {
                const prog = NS_programs.getProgram(gl, 'nsEmitNoise');
                if (prog) {
                    gl.viewport(0, 0, dyeBuf.width, dyeBuf.height);
                    prog.bind();
                    prog.setUniforms(UV_QUAD_UNI);
                    prog.setUniforms({
                        uSource:    dyeBuf.read,
                        uMode:      1,
                        uScale:     scale,
                        uStrength:  0.0,
                        uOffset:    offset,
                        uAlpha:     alpha,
                        uColorful:  colorful,
                        uColor:     color3,
                        uHueOffset: hueOffset,
                    });
                    prog.blit(dyeBuf.write);
                    dyeBuf.swap();
                }
            }
        }

        if (opt.applySym && api.applySymmetry) {
            api.applySymmetry(mode === 'velocity' ? 'velocity' : (mode === 'dye' ? 'dye' : 'all'));
        } else {
            if (colorActive && doDye) syncPreviewComposite();
            if (velLayersOn && doVel) syncVelocityPreview();
        }
    }

    // ── Auxiliary buffer undo snapshots & save/load ──────────────────────────

    function readRG(dbl) {
        if (!mGLCtx || !mGLCtx.gl || !dbl || !dbl.read) return null;
        const gl = mGLCtx.gl;
        const w = dbl.width, h = dbl.height;
        const rgba = new Float32Array(4 * w * h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dbl.read.fbo);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, rgba);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        const rg = new Float32Array(2 * w * h);
        for (let i = 0, j = 0; i < rg.length; i += 2, j += 4) {
            rg[i]     = rgba[j];
            rg[i + 1] = rgba[j + 1];
        }
        return { width: w, height: h, data: rg };
    }

    function writeRG(dbl, fa, width, height) {
        if (!mGLCtx || !mGLCtx.gl || !dbl || !fa) return;
        const gl = mGLCtx.gl;
        if (width && height && (width !== dbl.width || height !== dbl.height)) {
            mSimResolution = width;
            allocateSimBuffers(width);
            dbl = mVelocity;
        }
        const { rgInt } = resolveFloatFormats(mGLCtx);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        dbl.read.attach(0);
        gl.texImage2D(gl.TEXTURE_2D, 0, rgInt, width, height, 0, gl.RG, gl.FLOAT, fa);
        dbl.write.attach(0);
        gl.texImage2D(gl.TEXTURE_2D, 0, rgInt, width, height, 0, gl.RG, gl.FLOAT, fa);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    }

    function readDyeLayers() {
        if (!mGLCtx || !mGLCtx.gl || !isColorSymActive()) return null;
        const gl = mGLCtx.gl;
        const { width: w, height: h, colorCount, layerCount, sliceCount, orbitGrid, readFBOs } = mDyeLayers;
        const sliceLen = 4 * w * h;
        const data = new Float32Array(sliceLen * sliceCount);
        const tmp = new Float32Array(sliceLen);
        for (let s = 0; s < sliceCount; s++) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, readFBOs[s].fbo);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, tmp);
            data.set(tmp, s * sliceLen);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return {
            width:      w,
            height:     h,
            colorCount,
            layerCount,
            sliceCount,
            orbitGrid:  !!orbitGrid,
            placement:  fluidPlacementOf(mColorSym),
            data,
        };
    }

    function writeDyeLayers(snap) {
        if (!mGLCtx || !mGLCtx.gl || !snap || !snap.data || !mDyeLayers) return;
        const gl = mGLCtx.gl;
        const w = snap.width, h = snap.height;
        const sCount = Math.min(snap.sliceCount || 1, mDyeLayers.sliceCount);
        if (w !== mDyeLayers.width || h !== mDyeLayers.height) return;
        const sliceLen = 4 * w * h;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        for (const tex of [mDyeLayers.readTex, mDyeLayers.writeTex]) {
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
            for (let s = 0; s < sCount; s++) {
                const sub = snap.data.subarray(s * sliceLen, (s + 1) * sliceLen);
                gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, s, w, h, 1, gl.RGBA, gl.FLOAT, sub);
            }
        }
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        syncPreviewComposite();
    }

    function readVelLayers() {
        if (!mGLCtx || !mGLCtx.gl || !mVelocityLayers) return null;
        const gl = mGLCtx.gl;
        const { width: w, height: h, layerCount, readFBOs } = mVelocityLayers;
        const sliceRG = 2 * w * h;
        const data = new Float32Array(sliceRG * layerCount);
        const rgba = new Float32Array(4 * w * h);
        for (let k = 0; k < layerCount; k++) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, readFBOs[k].fbo);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, rgba);
            const off = k * sliceRG;
            for (let i = 0; i < w * h; i++) {
                data[off + 2 * i]     = rgba[4 * i];
                data[off + 2 * i + 1] = rgba[4 * i + 1];
            }
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return { width: w, height: h, layerCount, data };
    }

    function writeVelLayers(snap) {
        if (!mGLCtx || !mGLCtx.gl || !snap || !snap.data || !mVelocityLayers) return;
        const gl = mGLCtx.gl;
        const w = snap.width, h = snap.height;
        if (w !== mVelocityLayers.width || h !== mVelocityLayers.height) return;
        const count = Math.min(snap.layerCount || 1, mVelocityLayers.layerCount);
        const sliceRG = 2 * w * h;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        for (const tex of [mVelocityLayers.readTex, mVelocityLayers.writeTex]) {
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
            for (let k = 0; k < count; k++) {
                const sub = snap.data.subarray(k * sliceRG, (k + 1) * sliceRG);
                gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, k, w, h, 1, gl.RG, gl.FLOAT, sub);
            }
        }
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        clearArrayBundle(mPressureLayers);
        syncVelocityPreview();
    }

    function captureAuxSnapshot() {
        const vel = readRG(mVelocity);
        const dyeLayers = isColorSymActive() ? readDyeLayers() : null;
        const velLayers = isVelLayersActive() ? readVelLayers() : null;
        if (!vel && !dyeLayers && !velLayers) return null;
        return {
            ...(vel ? { velocity: vel } : {}),
            ...(dyeLayers ? { dyeLayers } : {}),
            ...(velLayers ? { velLayers } : {}),
        };
    }

    function restoreAuxSnapshot(snap) {
        if (!snap) return;
        if (snap.velocity && snap.velocity.data) {
            const v = snap.velocity;
            writeRG(mVelocity, v.data, v.width, v.height);
            clearPressure();
        }
        if (snap.velLayers && snap.velLayers.data && isVelLayersActive()) {
            writeVelLayers(snap.velLayers);
        }
        if (snap.dyeLayers && snap.dyeLayers.data && isColorSymActive()) {
            writeDyeLayers(snap.dyeLayers);
        }
    }

    function getAuxBufferData() {
        const out = {};
        const vel = readRG(mVelocity);
        if (vel) {
            out.velocity = saveBufferData({
                name:          'FluidContext.velocity',
                width:         vel.width,
                height:        vel.height,
                components:    2,
                useBinary:     true,
                readData:      () => vel.data,
                getLegacyData: () => fa2str(vel.data),
            });
        }
        if (isVelLayersActive()) {
            const vl = readVelLayers();
            if (vl) {
                out.velLayers = {
                    layerCount: vl.layerCount,
                    width:      vl.width,
                    height:     vl.height,
                    packed: saveBufferData({
                        name:          'FluidContext.velLayers',
                        width:         vl.width,
                        height:        vl.height * vl.layerCount,
                        components:    2,
                        useBinary:     true,
                        readData:      () => vl.data,
                        getLegacyData: () => fa2str(vl.data),
                    }),
                };
            }
        }
        if (isColorSymActive()) {
            const dl = readDyeLayers();
            if (dl) {
                out.dyeLayers = {
                    colorCount: dl.colorCount,
                    layerCount: dl.layerCount,
                    sliceCount: dl.sliceCount,
                    orbitGrid:  !!dl.orbitGrid,
                    width:      dl.width,
                    height:     dl.height,
                    packed: saveBufferData({
                        name:          'FluidContext.dyeLayers',
                        width:         dl.width,
                        height:        dl.height * dl.sliceCount,
                        components:    4,
                        useBinary:     true,
                        readData:      () => dl.data,
                        getLegacyData: () => fa2str(dl.data),
                    }),
                };
            }
        }
        return Object.keys(out).length ? out : null;
    }

    function setAuxBufferData(data) {
        if (!data) return;
        if (data.velocity && mVelocity) {
            loadBufferData(data.velocity, {
                name:        'FluidContext.velocity',
                writeData:   (fa, w, h) => writeRG(mVelocity, fa, w, h),
                writeLegacy: (d) => writeRG(mVelocity, str2fa(d.buffer), d.width, d.height),
            });
            clearPressure();
        }
        if (data.velLayers && data.velLayers.packed && isVelLayersActive()) {
            const vl = data.velLayers;
            loadBufferData(vl.packed, {
                name: 'FluidContext.velLayers',
                writeData: (fa) => writeVelLayers({
                    width:      vl.width,
                    height:     vl.height,
                    layerCount: vl.layerCount,
                    data:       fa,
                }),
                writeLegacy: (d) => writeVelLayers({
                    width:      vl.width,
                    height:     vl.height,
                    layerCount: vl.layerCount,
                    data:       str2fa(d.buffer),
                }),
            });
        }
        if (data.dyeLayers && data.dyeLayers.packed && isColorSymActive()) {
            const dl = data.dyeLayers;
            loadBufferData(dl.packed, {
                name: 'FluidContext.dyeLayers',
                writeData: (fa) => writeDyeLayers({
                    width:      dl.width,
                    height:     dl.height,
                    layerCount: dl.layerCount,
                    sliceCount: dl.sliceCount,
                    data:       fa,
                }),
                writeLegacy: (d) => writeDyeLayers({
                    width:      dl.width,
                    height:     dl.height,
                    layerCount: dl.layerCount,
                    sliceCount: dl.sliceCount,
                    data:       str2fa(d.buffer),
                }),
            });
        }
    }

    // ── Sampling & diagnostic helpers ────────────────────────────────────────

    function hasActiveSymmetrization() {
        if (!mGroup) return false;
        const workers = typeof api.getWorkers === 'function' ? (api.getWorkers() || []) : [];
        return workers.some((w) => {
            if (!w || w.enabled === false) return false;
            const name = typeof w.getClassName === 'function' ? w.getClassName()
                       : (typeof w.getName === 'function' ? w.getName() : '');
            return /Symmetrization/i.test(String(name));
        });
    }

    function sampleVelocityAt(simPnt, screenClassHint = null) {
        if (!mGLCtx || !mGLCtx.gl || !simPnt) return null;
        const gl = mGLCtx.gl;
        if (isVelLayersActive()) {
            const cs = mColorSym;
            const n = mVelocityLayers.layerCount;
            const isOrbit = !!(mDyeLayers && mDyeLayers.orbitGrid);
            const placement = fluidPlacementOf(cs);
            let folded = null;
            let samplePnt = simPnt;
            if (mGroup && cs.sidePerms) {
                folded = foldPointWithFrameAndPerm(mGroup, simPnt, cs.sidePerms, !!cs.useOrbit, 80);
                samplePnt = folded.pnt;
            }
            let velSlice;
            if (isOrbit) {
                // Option A orbit velocity: slice d = perm[placement] directly
                velSlice = (folded && folded.perm && folded.perm.length === n)
                    ? folded.perm[placement] : placement;
            } else {
                let screenClass = Number.isInteger(screenClassHint) ? ((screenClassHint % n) + n) % n : null;
                if (screenClass === null) {
                    const classes = sampleDyeLayersAt(simPnt);
                    if (Array.isArray(classes) && classes.length > 0) {
                        let best = 0;
                        for (let i = 1; i < classes.length; i++) if (classes[i] > classes[best]) best = i;
                        screenClass = best;
                    } else {
                        screenClass = 0;
                    }
                }
                const unswapped = swapHome(screenClass, placement);
                velSlice = (folded && folded.invPerm && folded.invPerm.length === n)
                    ? folded.invPerm[unswapped] : unswapped;
            }
            const w = mVelocityLayers.width, h = mVelocityLayers.height;
            const px = Math.max(0, Math.min(w - 1, Math.floor((0.5 * samplePnt[0] + 0.5) * w)));
            const py = Math.max(0, Math.min(h - 1, Math.floor((0.5 * samplePnt[1] + 0.5) * h)));
            const out = new Float32Array(4);
            gl.bindFramebuffer(gl.FRAMEBUFFER, mVelocityLayers.readFBOs[velSlice].fbo);
            gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, out);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            if (folded && folded.Q) {
                // Pull back v(p) = Q^T * v0(g(p)) (column-major Q)
                return pullbackVector(folded.Q, [out[0], out[1]]);
            }
            return [out[0], out[1]];
        }
        if (!mVelocity || !mVelocity.read) return null;
        const w = mVelocity.width, h = mVelocity.height;
        const px = Math.max(0, Math.min(w - 1, Math.floor((0.5 * simPnt[0] + 0.5) * w)));
        const py = Math.max(0, Math.min(h - 1, Math.floor((0.5 * simPnt[1] + 0.5) * h)));
        const out = new Float32Array(4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, mVelocity.read.fbo);
        gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, out);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return [out[0], out[1]];
    }

    /**
     * Sample all N separated dye concentrations at simulation point `simPnt`,
     * returned ordered by SCREEN color class 0..N-1 (accounting for fold perm
     * and placement swap).
     */
    function sampleDyeLayersAt(simPnt) {
        if (!mGLCtx || !mGLCtx.gl || !isColorSymActive() || !simPnt) return null;
        const gl = mGLCtx.gl;
        const cs = mColorSym;
        const n = mDyeLayers.colorCount;
        const isOrbit = !!mDyeLayers.orbitGrid;
        const placement = fluidPlacementOf(cs);

        let samplePnt = simPnt;
        let perm = null;
        if (mGroup && cs.sidePerms) {
            const folded = foldPointWithFrameAndPerm(mGroup, simPnt, cs.sidePerms, !!cs.useOrbit, 80);
            samplePnt = folded.pnt;
            perm = folded.perm;
        }

        const w = mDyeLayers.width, h = mDyeLayers.height;
        const px = Math.max(0, Math.min(w - 1, Math.floor((0.5 * samplePnt[0] + 0.5) * w)));
        const py = Math.max(0, Math.min(h - 1, Math.floor((0.5 * samplePnt[1] + 0.5) * h)));

        if (isOrbit) {
            // Option A orbit grid: tile orbit class d = perm[placement]; screen color c reads idx = c * N + d
            const d = (perm && perm.length === n) ? perm[placement] : placement;
            const byScreen = new Array(n).fill(0);
            const tmp = new Float32Array(4);
            let cachedSlice = -1;
            for (let c = 0; c < n; c++) {
                const idx = c * n + d;
                const s = idx >> 2;
                const ch = idx & 3;
                if (s !== cachedSlice) {
                    cachedSlice = s;
                    gl.bindFramebuffer(gl.FRAMEBUFFER, mDyeLayers.readFBOs[s].fbo);
                    gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, tmp);
                }
                byScreen[c] = tmp[ch];
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return byScreen;
        }

        const rawByHome = new Float32Array(n);
        const tmp = new Float32Array(4);
        for (let s = 0; s < mDyeLayers.sliceCount; s++) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, mDyeLayers.readFBOs[s].fbo);
            gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, tmp);
            for (let ch = 0; ch < 4; ch++) {
                const j = s * 4 + ch;
                if (j < n) rawByHome[j] = tmp[ch];
            }
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);

        // Map home layer j -> screen color c = swapHome(perm[j], placement)
        const byScreen = new Array(n).fill(0);
        for (let j = 0; j < n; j++) {
            const pj = (perm && perm.length === n) ? perm[j] : j;
            const c = swapHome(pj, placement);
            byScreen[c] = rawByHome[j];
        }
        return byScreen;
    }

    function computeCurl(metricParams = null) {
        if (!mGLCtx || !mGLCtx.gl || !mVelocity || !mCurl) return;
        const gl = mGLCtx.gl;
        const mp = metricParams || resolveMetricParams(mGroup, 'auto', 1.0);
        const prog = NS_programs.getProgram(gl, 'nsCurl');
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mVelocity.width, mVelocity.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);
        prog.setUniforms({
            uVelocity:     mVelocity.read,
            uMetricKind:   mp.kind,
            uMetricCenter: mp.center,
            uMetricNormal: mp.normal || [0, 1],
            uMetricOffset: mp.offset || 0,
            uMetricRadius: mp.radius,
            uMetricGain:   mp.gain ?? 1.0,
            uMetricMinMu:  mp.minMu,
            uMetricTex:    getMetricTexture(),
            uManualFilter: mManualFilter,
        });
        prog.blit(mCurl);
    }

    function dispose(gl) {
        const g = gl || mGLCtx?.gl;
        if (!g) return;
        disposeDyeLayers(g);
        disposeVelLayers(g);
        if (mDummyArrayTex && g.deleteTexture) {
            try { g.deleteTexture(mDummyArrayTex); } catch (_) { /* ignore */ }
            mDummyArrayTex = null;
        }
        disposeKleinianTex(g);
        if (mDummyMetricTex && g.deleteTexture) {
            try { g.deleteTexture(mDummyMetricTex); } catch (_) { /* ignore */ }
            mDummyMetricTex = null;
        }
        disposeDoubleFBO(g, mVelocity);
        disposeFBO(g, mVelocityInit);
        disposeFBO(g, mCurl);
        disposeFBO(g, mDivergence);
        disposeDoubleFBO(g, mPressure);
        mVelocity = mVelocityInit = mCurl = mDivergence = mPressure = null;
    }

    return {
        // PipelineManager hooks
        init,
        onResize,
        resamplePose,
        setGroup,
        setGroupTables,
        getPatternData,
        getComponentTree,
        getStatusSuffix,
        captureAuxSnapshot,
        restoreAuxSnapshot,
        getAuxBufferData,
        setAuxBufferData,
        dispose,

        // Buffer, resolution & Phase 6A color-layer accessors
        getGLCtx:           () => mGLCtx,
        getGroup:           () => mGroup,
        getGroupTables:     () => mGroupTables,
        setMetricParams,
        getMetricTexture,
        getSimResolution:   () => mSimResolution,
        setSimResolution,
        usesManualFilter:   () => mManualFilter,
        setColorSymState,
        getColorSymState:     () => mColorSym,
        isColorSymActive,
        isVelLayersActive,
        getActivePaintClass:  () => mActiveClass,
        setActivePaintClass:  (cls) => {
            const n = getDyeLayerCount();
            const next = Math.max(0, Math.min(Math.max(0, n - 1), Math.round(cls || 0)));
            mActiveClass = next;
            if (typeof mOnClassChange === 'function') mOnClassChange(next);
            api.notifyToolUIChanged?.();
        },
        setOnPaintClassChange: (fn) => { mOnClassChange = fn || null; },
        getFluidColorLayers,
        getDyeBuffer,
        getDyeLayersBuffer: () => mDyeLayers,
        getDyeLayerCount,
        forEachDyeLayer,
        forEachDyeSlice,
        syncPreviewComposite,
        getVelocityBuffer:         () => mVelocity,
        getVelocityLayersBuffer:   () => mVelocityLayers,
        getPressureLayersBuffer:   () => mPressureLayers,
        getDivergenceLayersBuffer: () => mDivergenceLayers,
        getCurlBuffer:             () => mCurl,
        getDivergenceBuffer:       () => mDivergence,
        getPressureBuffer:         () => mPressure,
        ensureVelocityInitBuffer,
        ensureVelocityInitLayersBuffer,
        ensureDummyArrayTex,
        syncVelocityPreview,

        // Fluid operations
        clearDye,
        clearVelocity,
        clearPressure,
        clearAll,
        splat,
        emitNoiseField,
        sampleVelocityAt,
        sampleDyeLayersAt,
        computeCurl,
        hasActiveSymmetrization,
        applySymmetry:       (which, opt) => api.applySymmetry?.(which, opt),
        requestReinit:       () => api.requestReinit?.(),
        notifyImageChanged:  () => api.notifyImageChanged?.(),
        notifyToolUIChanged: () => api.notifyToolUIChanged?.(),
        beginBufferEdit:     (label) => api.beginBufferEdit?.(label),
        markBufferDirty:    () => api.markBufferDirty?.(),
        endBufferEdit:      () => api.endBufferEdit?.(),
    };
}
