/**
 * SwiftHohenbergContext.js
 *
 * Shared multi-buffer simulation context for Swift-Hohenberg & Phase-Field
 * Crystal (O(N) S_N multi-component, compact 1-buffer signed Z_2, conserved
 * PFC, Lifshitz-Petrich dual-scale quasicrystal, and G-invariant r(p)).
 *
 * Buffer policy:
 *   - `colorMode === 'off'`: ZERO extra VRAM. Primary RG32F DoubleFBO stores
 *     (.r = u, .g = w/mu) across ALL variants (SH, PFC, LP, LP+PFC).
 *   - `colorMode === 'signed-z2'`: ZERO TEXTURE_2D_ARRAY VRAM. Allocates a
 *     single ping-pong RGBA32F/RGBA16F 2D buffer holding (.r = u, .g = 0,
 *     .b = w/mu, .a = 1) so VisualizationField renders exact Escher-like
 *     counter-change stripes via complexPhaseTwist + FoldBuffer.ensurePerm24.
 *   - `colorMode === 'subgroup'`: Allocates `mSpeciesLayers` (ping-pong
 *     TEXTURE_2D_ARRAY, depth = ceil(N/4), 2 <= N <= 24), one ephemeral
 *     `mAuxLayers` scratch ping-pong array (reused across SH, PFC, and LP),
 *     and single-sided `mDiagBuffer` (.r = domMargin, .g = rmsAmplitude).
 */

import {
    makeMultiComponentPatternData,
    initFragments,
    SH_programs,
    shFragments,
    foldPointWithFrameAndPerm,
    transformWithFrame,
    resolveMetricParams,
    detectHalfPlaneModel,
    METRIC_KIND_KLEINIAN,
    buildKulkarniPinkallMetricField,
    isFoldBufferSupported,
    MAX_COLORS_COUNT,
    swapHome,
    fieldSpecFromFluidLayers,
    fieldSpecFromComplexLayers,
    fieldSpecFromBufferComponent,
    SPLANE_PLANE,
    SPLANE_SPHERE,
    saveBufferData,
    loadBufferData,
    fa2str,
    str2fa,
} from './modules.js';

const UV_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    0.5,
    u_rotation: 0.0,
    u_center:   [0.5, 0.5],
};

const WORLD_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    1.0,
    u_rotation: 0.0,
    u_center:   [0.0, 0.0],
};

/** Lifshitz-Petrich 12-fold quasicrystal wavenumber ratio k_2 / k_1 = 2 cos(pi/12). */
export const SH_LP_RATIO = 2 * Math.cos(Math.PI / 12);

/**
 * Pure check: returns true iff every permutation in `perms` belongs to S_2
 * (i.e. valid index-2 sign-flipping quotient Z_2 = {id, swap(0, 1)}).
 */
export function isIndex2Group(perms, n) {
    if (!Array.isArray(perms) || perms.length === 0 || n !== 2) return false;
    for (let i = 0; i < perms.length; i++) {
        const p = perms[i];
        if (!Array.isArray(p) || p.length !== 2) return false;
        const okId = (p[0] === 0 && p[1] === 1);
        const okSw = (p[0] === 1 && p[1] === 0);
        if (!okId && !okSw) return false;
    }
    return true;
}

/**
 * Estimate the centroid and bounding radius of the group's fundamental domain
 * inside simulation coordinates [-1, 1]^2.
 */
export function estimateDomainBounds(group) {
    const fallback = { center: [0, 0], radius: 0.45 };
    if (!group || typeof group.getFundDomain !== 'function') return fallback;
    const fd = group.getFundDomain();
    if (!Array.isArray(fd) || fd.length === 0) return fallback;

    const isInside = (x, y) => {
        for (let i = 0; i < fd.length; i++) {
            const sp = fd[i];
            if (!sp || !Array.isArray(sp.v)) continue;
            const v = sp.v;
            if (sp.type === SPLANE_PLANE) {
                const d = x * v[0] + y * v[1] - (v[3] || 0);
                if (d > 1e-6) return false;
            } else if (sp.type === SPLANE_SPHERE) {
                const dx = x - v[0], dy = y - v[1];
                const r = v[3];
                const sgn = r >= 0 ? 1 : -1;
                const d = sgn * (Math.hypot(dx, dy) - Math.abs(r));
                if (d > 1e-6) return false;
            }
        }
        return true;
    };

    const hp = detectHalfPlaneModel(group);
    const N = 29;
    let sumX = 0, sumY = 0, count = 0;
    const pts = [];
    for (let iy = 0; iy < N; iy++) {
        const y = -0.94 + (1.88 * iy) / (N - 1);
        for (let ix = 0; ix < N; ix++) {
            const x = -0.94 + (1.88 * ix) / (N - 1);
            if (hp) {
                const sd = hp.normal[0] * x + hp.normal[1] * y - hp.offset;
                if (sd <= 0.05) continue;
            }
            if (isInside(x, y)) {
                sumX += x;
                sumY += y;
                count++;
                pts.push([x, y]);
            }
        }
    }
    if (count < 4) return fallback;

    const cx = sumX / count;
    const cy = sumY / count;
    let maxD = 0;
    for (let i = 0; i < pts.length; i++) {
        const d = Math.hypot(pts[i][0] - cx, pts[i][1] - cy);
        if (d > maxD) maxD = d;
    }
    return {
        center: [cx, cy],
        radius: Math.max(0.15, Math.min(0.85, maxD)),
    };
}

/**
 * Create a SwiftHohenbergContext bound to PipelineManager's lifecycle API.
 */
export function createSwiftHohenbergContext(api = {}) {
    let mGLCtx        = null;
    let mMainBuffer   = null;
    let mGroup        = null;
    let mGroupTables  = null;
    let mUseHalf      = false;
    let mManualFilter = false;

    // Color-symmetry state & lazy GPU resources
    let mColorSym      = null;
    let mGetColorStyle = api.getColorStyle || null;
    let mSpeciesLayers = null;  // ping-pong RGBA32F/RGBA16F TEXTURE_2D_ARRAY (u_k)
    let mAuxLayers     = null;  // ephemeral ping-pong TEXTURE_2D_ARRAY (w_k / mu_k)
    let mSignedBuffer  = null;  // ping-pong single 2D RGBA32F/RGBA16F (u, 0, w/mu, 1)
    let mDiagBuffer    = null;  // single-sided RG32F/RG16F (.r = domMargin, .g = rmsAmp)
    const mDiagView    = {
        get read()   { return mDiagBuffer; },
        get width()  { return mDiagBuffer ? mDiagBuffer.width : 0; },
        get height() { return mDiagBuffer ? mDiagBuffer.height : 0; },
    };
    let mActiveClass   = 0;
    let mOnClassChange = null;
    let mDomainBounds  = { center: [0, 0], radius: 0.45 };

    // Static simulation-grid Fold LUT (MRT: RGBA32F geom + RGBA32UI invPerm)
    let mFoldLut        = null;
    let mFoldLutKey     = '';
    let mLutSupported   = null;
    let mDummyUintTex   = null;
    let mDummyMetricTex = null;
    let mKleinianTex    = null;
    let mKleinianKey    = '';
    let mGroupVersion   = 0;
    let mPendingAux     = null;
    let mMetricParams   = resolveMetricParams(null, 'auto', 1.0);
    let mMetricKey      = '0:0,0:0,1:0:1';

    function isLoading() {
        return !!(api && typeof api.isLoading === 'function' && api.isLoading());
    }

    function resolveFloatFormats(glCtx) {
        const gl  = glCtx.gl;
        const ext = glCtx.ext;
        const extLinear = (ext && ext.supportLinearFiltering !== undefined)
            ? !!ext.supportLinearFiltering
            : !!(gl && typeof gl.getExtension === 'function' && gl.getExtension('OES_texture_float_linear'));
        mUseHalf = !extLinear && !!(gl.RGBA16F && gl.HALF_FLOAT);
        mManualFilter = !extLinear && !mUseHalf;
        return {
            rgbaIntFmt: mUseHalf ? gl.RGBA16F : gl.RGBA32F,
            rgIntFmt:   mUseHalf ? gl.RG16F   : gl.RG32F,
            type:       mUseHalf ? gl.HALF_FLOAT : gl.FLOAT,
            filter:     mManualFilter ? gl.NEAREST : gl.LINEAR,
        };
    }

    function getDummyMetricTex() {
        if (!mGLCtx?.gl) return null;
        if (!mDummyMetricTex) {
            const gl = mGLCtx.gl;
            gl.activeTexture(gl.TEXTURE0);
            const t = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, t);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 0, 255]));
            gl.bindTexture(gl.TEXTURE_2D, null);
            mDummyMetricTex = t;
        }
        return mDummyMetricTex;
    }

    function disposeKleinianTex(gl) {
        if (!gl || !mKleinianTex) return;
        try { gl.deleteTexture(mKleinianTex); } catch (_) { /* ignore */ }
        mKleinianTex = null;
        mKleinianKey = '';
    }

    function getMetricTexture() {
        if (!mGLCtx?.gl) return null;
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
        const fmt = resolveFloatFormats(mGLCtx);
        if (!mKleinianTex) mKleinianTex = gl.createTexture();
        const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, mKleinianTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, fmt.filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, fmt.filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        const payload = (fmt.type === gl.FLOAT) ? field.data : float32ToFloat16Array(field.data);
        gl.texImage2D(gl.TEXTURE_2D, 0, fmt.rgbaIntFmt, field.width, field.height, 0, gl.RGBA, fmt.type, payload);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        mKleinianKey = key;
        return mKleinianTex;
    }

    function getDummyUintTex() {
        if (!mGLCtx?.gl) return null;
        if (!mDummyUintTex) {
            const gl = mGLCtx.gl;
            gl.activeTexture(gl.TEXTURE0);
            const t = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, t);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, 1, 1, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, new Uint32Array([0, 0, 0, 0]));
            gl.bindTexture(gl.TEXTURE_2D, null);
            mDummyUintTex = t;
        }
        return mDummyUintTex;
    }

    // ── GPU allocation & disposal ────────────────────────────────────────────

    function disposeTexArrayPair(gl, pair) {
        if (!gl || !pair) return;
        try {
            if (pair.readTex)  gl.deleteTexture(pair.readTex);
            if (pair.writeTex) gl.deleteTexture(pair.writeTex);
            for (const t of (pair.readFBOs || []))  if (t?.fbo) gl.deleteFramebuffer(t.fbo);
            for (const t of (pair.writeFBOs || [])) if (t?.fbo) gl.deleteFramebuffer(t.fbo);
        } catch (_) { /* ignore */ }
    }

    function disposeSpeciesLayers(gl) {
        disposeTexArrayPair(gl, mSpeciesLayers);
        mSpeciesLayers = null;
    }

    function disposeAuxLayers(gl) {
        disposeTexArrayPair(gl, mAuxLayers);
        mAuxLayers = null;
    }

    function disposeSignedBuffer(gl) {
        if (!gl || !mSignedBuffer) return;
        try {
            if (mSignedBuffer.read?.texture)  gl.deleteTexture(mSignedBuffer.read.texture);
            if (mSignedBuffer.write?.texture) gl.deleteTexture(mSignedBuffer.write.texture);
            if (mSignedBuffer.read?.fbo)      gl.deleteFramebuffer(mSignedBuffer.read.fbo);
            if (mSignedBuffer.write?.fbo)     gl.deleteFramebuffer(mSignedBuffer.write.fbo);
        } catch (_) { /* ignore */ }
        mSignedBuffer = null;
    }

    function disposeDiagnostics(gl) {
        if (!gl || !mDiagBuffer) return;
        try {
            if (mDiagBuffer.texture) gl.deleteTexture(mDiagBuffer.texture);
            if (mDiagBuffer.fbo)     gl.deleteFramebuffer(mDiagBuffer.fbo);
        } catch (_) { /* ignore */ }
        mDiagBuffer = null;
    }

    function disposeFoldLut(gl) {
        if (!gl || !mFoldLut) return;
        try {
            if (mFoldLut.geomTex) gl.deleteTexture(mFoldLut.geomTex);
            if (mFoldLut.permTex) gl.deleteTexture(mFoldLut.permTex);
            if (mFoldLut.fbo)     gl.deleteFramebuffer(mFoldLut.fbo);
        } catch (_) { /* ignore */ }
        mFoldLut = null;
        mFoldLutKey = '';
    }

    function makeTexArrayPair(gl, width, height, layerCount, fmt) {
        const n = Math.max(2, Math.min(MAX_COLORS_COUNT, layerCount | 0));
        const sliceCount = Math.ceil(n / 4);

        const makeTex = () => {
            const tex = gl.createTexture();
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, fmt.filter);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, fmt.filter);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage3D(
                gl.TEXTURE_2D_ARRAY, 0, fmt.rgbaIntFmt,
                width, height, sliceCount, 0,
                gl.RGBA, fmt.type, null,
            );
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
            return tex;
        };

        const makeSliceFBOs = (tex) => {
            const out = [];
            for (let s = 0; s < sliceCount; s++) {
                const fbo = gl.createFramebuffer();
                gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
                gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, s);
                gl.viewport(0, 0, width, height);
                gl.clearColor(0, 0, 0, 0);
                gl.clear(gl.COLOR_BUFFER_BIT);
                out.push({ fbo, width, height });
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return out;
        };

        const readTex   = makeTex();
        const writeTex  = makeTex();
        const readFBOs  = makeSliceFBOs(readTex);
        const writeFBOs = makeSliceFBOs(writeTex);

        return {
            readTex,
            writeTex,
            readFBOs,
            writeFBOs,
            width,
            height,
            layerCount: n,
            sliceCount,
            internalFormat: fmt.rgbaIntFmt,
            type:           fmt.type,
            swap() {
                const t = this.readTex;  this.readTex  = this.writeTex;  this.writeTex  = t;
                const f = this.readFBOs; this.readFBOs = this.writeFBOs; this.writeFBOs = f;
            },
        };
    }

    function makeRGBAFBO(gl, width, height, fmt, initA = 1.0) {
        gl.activeTexture(gl.TEXTURE0);
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, fmt.filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, fmt.filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, fmt.rgbaIntFmt, width, height, 0, gl.RGBA, fmt.type, null);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        gl.viewport(0, 0, width, height);
        gl.clearColor(0, 0, 0, initA);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, null);
        return {
            texture,
            fbo,
            width,
            height,
            texelSizeX: 1 / width,
            texelSizeY: 1 / height,
            attach(id) {
                gl.activeTexture(gl.TEXTURE0 + id);
                gl.bindTexture(gl.TEXTURE_2D, texture);
                return id;
            },
        };
    }

    function makeRGFBO(gl, width, height, fmt, initR = 0, initG = 0) {
        gl.activeTexture(gl.TEXTURE0);
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, fmt.filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, fmt.filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, fmt.rgIntFmt, width, height, 0, gl.RG, fmt.type, null);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        gl.viewport(0, 0, width, height);
        gl.clearColor(initR, initG, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, null);
        return {
            texture,
            fbo,
            width,
            height,
            texelSizeX: 1 / width,
            texelSizeY: 1 / height,
            attach(id) {
                gl.activeTexture(gl.TEXTURE0 + id);
                gl.bindTexture(gl.TEXTURE_2D, texture);
                return id;
            },
        };
    }

    function ensureSignedBuffer(width, height) {
        if (!mGLCtx?.gl) return null;
        const gl = mGLCtx.gl;
        if (mSignedBuffer && mSignedBuffer.width === width && mSignedBuffer.height === height) {
            return mSignedBuffer;
        }
        disposeSignedBuffer(gl);
        const fmt = resolveFloatFormats(mGLCtx);
        const read  = makeRGBAFBO(gl, width, height, fmt, 1.0);
        const write = makeRGBAFBO(gl, width, height, fmt, 1.0);
        mSignedBuffer = {
            read,
            write,
            width,
            height,
            internalFormat: fmt.rgbaIntFmt,
            type:           fmt.type,
            swap() {
                const t = this.read;
                this.read = this.write;
                this.write = t;
            },
        };
        return mSignedBuffer;
    }

    function ensureDiagBuffer(width, height) {
        if (!mGLCtx?.gl) return null;
        const gl = mGLCtx.gl;
        if (typeof gl.createFramebuffer !== 'function' || typeof gl.framebufferTexture2D !== 'function') return null;
        if (mDiagBuffer && mDiagBuffer.width === width && mDiagBuffer.height === height) return mDiagBuffer;
        disposeDiagnostics(gl);
        const fmt = resolveFloatFormats(mGLCtx);
        mDiagBuffer = makeRGFBO(gl, width, height, fmt, 0.0, 0.0);
        return mDiagBuffer;
    }

    function ensureAuxLayers(width, height, layerCount) {
        if (!mGLCtx?.gl) return null;
        const gl = mGLCtx.gl;
        const n = Math.max(2, Math.min(MAX_COLORS_COUNT, layerCount | 0));
        const sliceCount = Math.ceil(n / 4);
        if (mAuxLayers && mAuxLayers.width === width && mAuxLayers.height === height
            && mAuxLayers.sliceCount === sliceCount && mAuxLayers.layerCount === n) {
            return mAuxLayers;
        }
        disposeAuxLayers(gl);
        const fmt = resolveFloatFormats(mGLCtx);
        mAuxLayers = makeTexArrayPair(gl, width, height, n, fmt);
        return mAuxLayers;
    }

    function readScalarIntoSlice0(gl, mainBuf, width, height) {
        if (!gl || !mainBuf?.read?.fbo) return null;
        if (mainBuf.width !== width || mainBuf.height !== height) return null;
        if (typeof gl.readPixels !== 'function') return null;
        try {
            const raw = new Float32Array(width * height * 4);
            gl.bindFramebuffer(gl.FRAMEBUFFER, mainBuf.read.fbo);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, raw);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const slice0 = new Float32Array(width * height * 4);
            let any = false;
            for (let i = 0; i < width * height; i++) {
                const u = Math.max(-4, Math.min(4, raw[4 * i]));
                slice0[4 * i] = u;
                if (Math.abs(u) > 1e-5) any = true;
            }
            return any ? slice0 : null;
        } catch (_) {
            try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); } catch (__) { /* ignore */ }
            return null;
        }
    }

    function writeLayer0ToMainBuffer(gl, layers, mainBuf) {
        if (!gl || !layers || !mainBuf?.read || !mainBuf?.write) return false;
        if (mainBuf.width !== layers.width || mainBuf.height !== layers.height) return false;
        const data = readLayersFloat();
        if (!data) return false;
        const { width, height } = layers;
        const count = width * height;
        const isRgba = mainBuf.internalFormat === gl.RGBA32F || mainBuf.internalFormat === gl.RGBA16F;
        const out = new Float32Array(count * (isRgba ? 4 : 2));
        for (let i = 0; i < count; i++) {
            const u0 = Math.max(-4, Math.min(4, data[i * 4]));
            if (isRgba) {
                out[4 * i]     = u0;
                out[4 * i + 3] = 1;
            } else {
                out[2 * i] = u0;
            }
        }
        const internalFmt = mainBuf.internalFormat || (mUseHalf ? gl.RG16F : gl.RG32F);
        const fmt = isRgba ? gl.RGBA : gl.RG;
        const useHalfUpload = (internalFmt === gl.RG16F || internalFmt === gl.RGBA16F) && mUseHalf;
        const payload = useHalfUpload ? float32ToFloat16Array(out) : out;
        const type = useHalfUpload ? gl.HALF_FLOAT : gl.FLOAT;
        const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        for (const side of [mainBuf.read, mainBuf.write]) {
            if (typeof side.attach === 'function') side.attach(0);
            else {
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, side.texture);
            }
            gl.texImage2D(gl.TEXTURE_2D, 0, internalFmt, width, height, 0, fmt, type, payload);
        }
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        return true;
    }

    function allocateLayers(width, height, layerCount, options = {}) {
        if (!mGLCtx?.gl) return null;
        const gl = mGLCtx.gl;
        const n = Math.max(2, Math.min(MAX_COLORS_COUNT, layerCount | 0));
        const sliceCount = Math.ceil(n / 4);

        if (mSpeciesLayers && mSpeciesLayers.width === width && mSpeciesLayers.height === height
            && mSpeciesLayers.sliceCount === sliceCount && mSpeciesLayers.layerCount === n) {
            ensureAuxLayers(width, height, n);
            return mSpeciesLayers;
        }

        const preserve = (options.preserve !== undefined) ? !!options.preserve : !isLoading();
        let prev = null;
        let prevScalar = null;
        if (preserve) {
            if (mSpeciesLayers && mSpeciesLayers.width === width && mSpeciesLayers.height === height) {
                const data = readLayersFloat();
                if (data) prev = { layerCount: mSpeciesLayers.layerCount, sliceCount: mSpeciesLayers.sliceCount, data };
            } else if (!mSpeciesLayers && mMainBuffer) {
                prevScalar = readScalarIntoSlice0(gl, mMainBuffer, width, height);
            }
        }

        disposeSpeciesLayers(gl);
        const fmt = resolveFloatFormats(mGLCtx);
        mSpeciesLayers = makeTexArrayPair(gl, width, height, n, fmt);
        ensureAuxLayers(width, height, n);

        const sliceLen = width * height * 4;
        if (prev && prev.data) {
            const keepN = Math.min(prev.layerCount, n);
            const copySlices = Math.min(prev.sliceCount, sliceCount, Math.ceil(keepN / 4));
            if (copySlices > 0) {
                const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                for (let s = 0; s < copySlices; s++) {
                    const sub = new Float32Array(prev.data.subarray(s * sliceLen, (s + 1) * sliceLen));
                    const validCh = keepN - s * 4;
                    if (validCh < 4) {
                        for (let i = 0; i < width * height; i++) {
                            const base = i * 4;
                            for (let ch = validCh; ch < 4; ch++) sub[base + ch] = 0;
                        }
                    }
                    const payload = (mSpeciesLayers.type === gl.FLOAT) ? sub : float32ToFloat16Array(sub);
                    for (const tex of [mSpeciesLayers.readTex, mSpeciesLayers.writeTex]) {
                        gl.activeTexture(gl.TEXTURE0);
                        gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
                        gl.texSubImage3D(
                            gl.TEXTURE_2D_ARRAY, 0, 0, 0, s,
                            width, height, 1, gl.RGBA, mSpeciesLayers.type, payload,
                        );
                    }
                }
                gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
            }
        } else if (prevScalar) {
            const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            const payload = (mSpeciesLayers.type === gl.FLOAT)
                ? prevScalar : float32ToFloat16Array(prevScalar);
            for (const tex of [mSpeciesLayers.readTex, mSpeciesLayers.writeTex]) {
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
                gl.texSubImage3D(
                    gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0,
                    width, height, 1, gl.RGBA, mSpeciesLayers.type, payload,
                );
            }
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        }

        return mSpeciesLayers;
    }

    // ── Fold LUT ─────────────────────────────────────────────────────────────

    function ensureFoldLutStorage(width, height) {
        if (!mGLCtx?.gl) return null;
        const gl = mGLCtx.gl;
        if (mLutSupported === null) mLutSupported = isFoldBufferSupported(gl);
        if (!mLutSupported) return null;
        if (mFoldLut && mFoldLut.width === width && mFoldLut.height === height) return mFoldLut;

        disposeFoldLut(gl);
        gl.activeTexture(gl.TEXTURE0);
        const geomTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, geomTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, null);

        const permTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, permTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, width, height, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
        gl.bindTexture(gl.TEXTURE_2D, null);

        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, geomTex, 0);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, permTex, 0);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
        const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);

        if (!ok) {
            gl.deleteFramebuffer(fbo);
            gl.deleteTexture(geomTex);
            gl.deleteTexture(permTex);
            mLutSupported = false;
            return null;
        }

        mFoldLut = { fbo, geomTex, permTex, width, height };
        mFoldLutKey = '';
        return mFoldLut;
    }

    function invalidateFoldLut() {
        mFoldLutKey = '';
    }

    function setMetricParams(mp) {
        if (!mp) return;
        const gTag = mp.kind === METRIC_KIND_KLEINIAN ? `g${mGroupVersion}` : '';
        const key = `${mp.kind}:${gTag}:${mp.center?.[0]?.toFixed(4)},${mp.center?.[1]?.toFixed(4)}:${mp.normal?.[0]?.toFixed(4)},${mp.normal?.[1]?.toFixed(4)}:${(mp.offset || 0).toFixed(4)}:${(mp.radius || 1).toFixed(4)}:${(mp.gain ?? 1).toFixed(4)}:${(mp.minMu || 0.05).toFixed(4)}`;
        mMetricParams = mp;
        if (key !== mMetricKey) {
            mMetricKey = key;
            mFoldLutKey = '';
        }
    }

    function ensureFoldLut({ groupDataSampler, permUni, iterations, groupKey, permKey }) {
        if (!mGLCtx?.gl || !mMainBuffer || !groupDataSampler) return null;
        const w = mMainBuffer.width;
        const h = mMainBuffer.height;
        const lut = ensureFoldLutStorage(w, h);
        if (!lut) return null;

        const key = `${w}x${h}|${groupKey || ''}|${permKey || ''}|${iterations | 0}|${mMetricKey}`;
        if (mFoldLutKey === key) return lut;

        const gl = mGLCtx.gl;
        const prog = SH_programs.getProgram(gl, 'shFoldLut');
        if (!prog) return null;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, w, h);
        prog.bind();
        prog.setUniforms({
            ...WORLD_QUAD_UNI,
            u_aspect: h / w,
        });
        const mp = mMetricParams || resolveMetricParams(mGroup, 'auto', 1.0);
        const fastPermTex = permUni.uFastPermData || getDummyUintTex();
        prog.setUniforms({
            uGroupData:       groupDataSampler,
            uPermData:        permUni.uPermData,
            uPermSize:        permUni.uPermSize,
            uAnchorPerm:      permUni.uAnchorPerm,
            uFastPermEnabled: !!(permUni.uFastPermEnabled && permUni.uFastPermData),
            uFastPermData:    fastPermTex,
            uIterations:      iterations | 0,
            uLutTexel:        [1 / w, 1 / h],
            uNoFastFold:      false,
            uMetricKind:      mp.kind,
            uMetricCenter:    mp.center,
            uMetricNormal:    mp.normal || [0, 1],
            uMetricOffset:    mp.offset || 0,
            uMetricRadius:    mp.radius,
            uMetricGain:      mp.gain ?? 1.0,
            uMetricMinMu:     mp.minMu,
            uMetricTex:       getMetricTexture(),
            uManualFilter:    mManualFilter,
        });

        prog.blit({ fbo: lut.fbo, textures: [lut.geomTex, lut.permTex], width: w, height: h });
        mFoldLutKey = key;
        return lut;
    }

    // ── Lifecycle hooks called by PipelineManager ────────────────────────────

    function init(glCtx, mainBuffer) {
        mGLCtx = glCtx;
        mMainBuffer = mainBuffer;
        initFragments(shFragments);
        resolveFloatFormats(glCtx);
        if (isSignedZ2Active() && mMainBuffer) {
            ensureSignedBuffer(mMainBuffer.width, mMainBuffer.height);
        } else if (isColorSymActive() && mMainBuffer) {
            allocateLayers(mMainBuffer.width, mMainBuffer.height, mColorSym.n);
            ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
        }
        if (mPendingAux) {
            const matches = (mPendingAux.mode === 'signed-z2' && isSignedZ2Active())
                || (mPendingAux.mode !== 'signed-z2' && isColorSymActive() && mColorSym.n === mPendingAux.layerCount);
            if (matches) {
                const p = mPendingAux;
                mPendingAux = null;
                applyPendingAux(p);
            }
        }
    }

    function onResize(mainBuffer) {
        mMainBuffer = mainBuffer;
        invalidateFoldLut();
        if (!mGLCtx || !mMainBuffer) return;
        if (isSignedZ2Active()) {
            ensureSignedBuffer(mMainBuffer.width, mMainBuffer.height);
        } else if (isColorSymActive()) {
            allocateLayers(mMainBuffer.width, mMainBuffer.height, mColorSym.n);
            ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
        }
    }

    function resamplePose({ map, newSize, runResample }) {
        if (!mGLCtx?.gl || typeof runResample !== 'function') return;
        const gl = mGLCtx.gl;
        const fmt = resolveFloatFormats(mGLCtx);
        if (isSignedZ2Active() && mSignedBuffer) {
            const src = mSignedBuffer;
            const nextRead  = makeRGBAFBO(gl, newSize, newSize, fmt, 1.0);
            const nextWrite = makeRGBAFBO(gl, newSize, newSize, fmt, 1.0);
            runResample({ source: src.read, isArray: false, target: nextRead,  width: newSize, height: newSize, map, hasGroup: false, isVector: false });
            runResample({ source: src.read, isArray: false, target: nextWrite, width: newSize, height: newSize, map, hasGroup: false, isVector: false });
            disposeSignedBuffer(gl);
            mSignedBuffer = {
                read: nextRead,
                write: nextWrite,
                width: newSize,
                height: newSize,
                internalFormat: fmt.rgbaIntFmt,
                type: fmt.type,
                swap() { const t = this.read; this.read = this.write; this.write = t; },
            };
            invalidateFoldLut();
            return;
        }
        if (!isColorSymActive() || !mSpeciesLayers) return;
        const src = mSpeciesLayers;
        const { sliceCount, layerCount } = src;
        const next = makeTexArrayPair(gl, newSize, newSize, layerCount, fmt);
        for (let s = 0; s < sliceCount; s++) {
            runResample({ source: src.readTex, isArray: true, srcLayer: s, target: next.readFBOs[s],  width: newSize, height: newSize, map, hasGroup: false, isVector: false });
            runResample({ source: src.readTex, isArray: true, srcLayer: s, target: next.writeFBOs[s], width: newSize, height: newSize, map, hasGroup: false, isVector: false });
        }
        disposeSpeciesLayers(gl);
        mSpeciesLayers = next;
        ensureAuxLayers(newSize, newSize, layerCount);
        invalidateFoldLut();
        ensureDiagBuffer(newSize, newSize);
    }

    function setGroup(group) {
        mGroup = group;
        mGroupVersion++;
        mKleinianKey = '';
        mDomainBounds = estimateDomainBounds(group);
        invalidateFoldLut();
    }

    function setGroupTables(tables) {
        mGroupTables = tables;
    }

    // ── Color-symmetry state ─────────────────────────────────────────────────

    function isColorSymActive() {
        return !!(mColorSym && mColorSym.active && mColorSym.mode === 'subgroup' && mColorSym.n >= 2);
    }

    function isSignedZ2Active() {
        return !!(mColorSym && mColorSym.active && mColorSym.mode === 'signed-z2' && mColorSym.n === 2);
    }

    function isAnyColorSymActive() {
        return isColorSymActive() || isSignedZ2Active();
    }

    function getColorSymState() {
        return mColorSym;
    }

    function getLayerCount() {
        return isAnyColorSymActive() ? mColorSym.n : 1;
    }

    function getLayersBuffer() {
        if (!isColorSymActive()) return null;
        if (!mSpeciesLayers && mGLCtx && mMainBuffer) {
            allocateLayers(mMainBuffer.width, mMainBuffer.height, mColorSym.n);
        }
        return mSpeciesLayers;
    }

    function getAuxLayersBuffer() {
        if (!isColorSymActive()) return null;
        if (!mAuxLayers && mGLCtx && mMainBuffer) {
            ensureAuxLayers(mMainBuffer.width, mMainBuffer.height, mColorSym.n);
        }
        return mAuxLayers;
    }

    function getSignedBuffer() {
        if (!isSignedZ2Active()) return null;
        if (!mSignedBuffer && mGLCtx && mMainBuffer) {
            ensureSignedBuffer(mMainBuffer.width, mMainBuffer.height);
        }
        return mSignedBuffer;
    }

    function setColorSymState(nextState) {
        const prev = mColorSym;
        const prevMode = (prev && prev.active) ? (prev.mode || 'subgroup') : 'off';
        const nextMode = (nextState && nextState.active) ? (nextState.mode || 'subgroup') : 'off';
        const prevActive = prevMode !== 'off';
        const nextActive = nextMode !== 'off';
        const activeChanged = prevActive !== nextActive || prevMode !== nextMode;
        const layerCountChanged = (prevActive ? prev.n : 1) !== (nextActive ? nextState.n : 1);
        const prevCosetKey = prev?.placedCosets || prev?.cosets || '';
        const nextCosetKey = nextState?.placedCosets || nextState?.cosets || '';
        const cosetsChanged = prevCosetKey !== nextCosetKey;

        mColorSym = nextActive ? { ...nextState, mode: nextMode } : null;

        if (nextMode === 'off') {
            if (prevMode === 'subgroup' && !isLoading() && !mPendingAux && mGLCtx?.gl && mSpeciesLayers && mMainBuffer) {
                writeLayer0ToMainBuffer(mGLCtx.gl, mSpeciesLayers, mMainBuffer);
            }
            if (mGLCtx?.gl) {
                disposeSpeciesLayers(mGLCtx.gl);
                disposeAuxLayers(mGLCtx.gl);
                disposeSignedBuffer(mGLCtx.gl);
                disposeDiagnostics(mGLCtx.gl);
            }
            mActiveClass = 0;
        } else if (nextMode === 'signed-z2') {
            if (mGLCtx?.gl) {
                disposeSpeciesLayers(mGLCtx.gl);
                disposeAuxLayers(mGLCtx.gl);
                disposeDiagnostics(mGLCtx.gl);
            }
            if (mActiveClass >= 2) {
                mActiveClass = 0;
                if (mOnClassChange) mOnClassChange(mActiveClass);
            }
            if (mGLCtx && mMainBuffer) {
                if (mPendingAux && mPendingAux.mode === 'signed-z2') {
                    const p = mPendingAux;
                    mPendingAux = null;
                    applyPendingAux(p);
                } else {
                    ensureSignedBuffer(mMainBuffer.width, mMainBuffer.height);
                }
            }
        } else {
            // subgroup mode
            if (mGLCtx?.gl) disposeSignedBuffer(mGLCtx.gl);
            if (mActiveClass >= nextState.n) {
                mActiveClass = 0;
                if (mOnClassChange) mOnClassChange(mActiveClass);
            }
            if (mGLCtx && mMainBuffer) {
                if (mPendingAux && mPendingAux.mode !== 'signed-z2' && mPendingAux.layerCount === nextState.n) {
                    const p = mPendingAux;
                    mPendingAux = null;
                    applyPendingAux(p);
                } else {
                    allocateLayers(mMainBuffer.width, mMainBuffer.height, nextState.n);
                }
                ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
            }
        }

        if (activeChanged || layerCountChanged || cosetsChanged) {
            invalidateFoldLut();
        }

        return { activeChanged, layerCountChanged, cosetsChanged, mode: nextMode };
    }

    // ── Preview composite ────────────────────────────────────────────────────

    function syncPreviewBuffer() {
        if (!mGLCtx?.gl || !mMainBuffer) return;
        const gl = mGLCtx.gl;
        if (typeof gl.createShader !== 'function') return;

        if (isSignedZ2Active() && mSignedBuffer) {
            const prog = SH_programs.getProgram(gl, 'shPreviewSignedZ2');
            if (prog) {
                gl.disable(gl.BLEND);
                gl.viewport(0, 0, mMainBuffer.width, mMainBuffer.height);
                prog.bind();
                prog.setUniforms(UV_QUAD_UNI);
                prog.setUniforms({ uSignedBuffer: mSignedBuffer.read });
                prog.blit(mMainBuffer.write);
                mMainBuffer.swap();
            }
            return;
        }

        if (!mSpeciesLayers || !isColorSymActive()) return;
        const prog = SH_programs.getProgram(gl, 'shPreviewComposite');
        if (prog) {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, mMainBuffer.width, mMainBuffer.height);
            prog.bind();
            prog.setUniforms(UV_QUAD_UNI);
            prog.setUniforms({
                uPhaseLayers: mSpeciesLayers.readTex,
                uLayerCount:  mSpeciesLayers.layerCount,
                uSliceCount:  mSpeciesLayers.sliceCount,
            });
            prog.blit(mMainBuffer.write);
            mMainBuffer.swap();
        }

        const diag = ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
        const diagProg = diag ? SH_programs.getProgram(gl, 'shDiagnostics') : null;
        if (diag && diagProg) {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, diag.width, diag.height);
            diagProg.bind();
            diagProg.setUniforms(UV_QUAD_UNI);
            diagProg.setUniforms({
                uPhaseLayers: mSpeciesLayers.readTex,
                uLayerCount:  mSpeciesLayers.layerCount,
                uSliceCount:  mSpeciesLayers.sliceCount,
            });
            diagProg.blit(diag);
        }
    }

    // ── Interactive Brush Splat & Sampling ───────────────────────────────────

    function resolveColorStyle() {
        const n = getLayerCount();
        const ext = (typeof mGetColorStyle === 'function') ? mGetColorStyle(n, mColorSym) : null;
        return {
            inks:       ext?.inks || 'mix',
            valueGain:  Number.isFinite(Number(ext?.valueGain)) && Number(ext.valueGain) > 0 ? Number(ext.valueGain) : 1.4,
            waveMode:   ext?.waveMode || 'amplitude',
            phaseOffset: Number.isFinite(Number(ext?.phaseOffset)) ? Number(ext.phaseOffset) : 0.0,
            waveFreq:   Number.isFinite(Number(ext?.waveFreq)) ? Number(ext.waveFreq) : 1.0,
            paper:      Array.isArray(ext?.paper) ? ext.paper : [0, 0, 0, 0],
            colors:     Array.isArray(ext?.colors) ? ext.colors : null,
            paletteHex: Array.isArray(ext?.paletteHex) ? ext.paletteHex : null,
            alphas:     ext?.alphas || null,
            mask:       typeof ext?.mask === 'string' ? ext.mask : '',
        };
    }

    function splatColorLayer(opt = {}) {
        if (!mGLCtx?.gl || !mMainBuffer) return false;
        const gl = mGLCtx.gl;
        const rawPt = Array.isArray(opt.point) ? opt.point : [0, 0];
        const radius = Math.max(0.01, Number(opt.radius) || 0.08);
        const strength = Math.max(0, Math.min(1, Number(opt.strength) ?? 0.9));
        const eraseMode = !!opt.eraseMode;
        const brushVal = Math.max(-2.0, Math.min(2.0, Number.isFinite(opt.brushVal) ? opt.brushVal : 0.85));

        if (isSignedZ2Active() && mSignedBuffer) {
            const progZ = SH_programs.getProgram(gl, 'shSplatSignedZ2');
            if (!progZ) return false;
            const cs = mColorSym;
            const screenClass = ((opt.layerIndex ?? mActiveClass) % 2 + 2) % 2;
            const unswapped = swapHome(screenClass, cs.placement || 0);
            const stamps = [];
            if (mGroup && Array.isArray(cs.sidePerms) && cs.sidePerms.length > 0) {
                const folded = foldPointWithFrameAndPerm(mGroup, rawPt, cs.sidePerms, false);
                if (!folded.inDomain) return false;
                const homeClass = (folded.invPerm && folded.invPerm.length === 2)
                    ? folded.invPerm[unswapped] : unswapped;
                stamps.push({ pt: folded.pnt, val: (homeClass === 0 ? 1 : -1) * brushVal });
                const dirTrs = (typeof mGroup.getTransforms === 'function') ? mGroup.getTransforms() : [];
                for (let g = 0; g < dirTrs.length && g < cs.sidePerms.length; g++) {
                    const nb = transformWithFrame(dirTrs[g], folded.pnt);
                    if (Math.abs(nb.pnt[0]) <= 1.25 && Math.abs(nb.pnt[1]) <= 1.25) {
                        const nbClass = cs.sidePerms[g][homeClass];
                        stamps.push({ pt: nb.pnt, val: (nbClass === 0 ? 1 : -1) * brushVal });
                    }
                }
            } else {
                stamps.push({ pt: rawPt, val: (unswapped === 0 ? 1 : -1) * brushVal });
            }
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, mSignedBuffer.width, mSignedBuffer.height);
            progZ.bind();
            progZ.setUniforms(UV_QUAD_UNI);
            for (const st of stamps) {
                progZ.setUniforms({
                    uSignedBuffer: mSignedBuffer.read,
                    uPoint:        st.pt,
                    uRadius:       radius,
                    uStrength:     strength,
                    uBrushVal:     st.val,
                    uEraseMode:    eraseMode,
                });
                progZ.blit(mSignedBuffer.write);
                mSignedBuffer.swap();
            }
            mPendingAux = null;
            applySymmetry('signed', { silent: true });
            syncPreviewBuffer();
            return true;
        }

        if (!isColorSymActive() || !mSpeciesLayers) {
            const progS = SH_programs.getProgram(gl, 'shSplatScalar');
            if (!progS) return false;
            const pts = [];
            if (mGroup) {
                const folded = foldPointWithFrameAndPerm(mGroup, rawPt, [], false);
                if (!folded.inDomain) return false;
                pts.push(folded.pnt);
                const dirTrs = (typeof mGroup.getTransforms === 'function') ? mGroup.getTransforms() : [];
                for (let g = 0; g < dirTrs.length; g++) {
                    const nb = transformWithFrame(dirTrs[g], folded.pnt);
                    if (Math.abs(nb.pnt[0]) <= 1.25 && Math.abs(nb.pnt[1]) <= 1.25) pts.push(nb.pnt);
                }
            } else {
                pts.push(rawPt);
            }
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, mMainBuffer.width, mMainBuffer.height);
            progS.bind();
            progS.setUniforms(UV_QUAD_UNI);
            for (const pt of pts) {
                progS.setUniforms({
                    uSource:    mMainBuffer.read,
                    uPoint:     pt,
                    uRadius:    radius,
                    uStrength:  strength,
                    uBrushVal:  brushVal,
                    uEraseMode: eraseMode,
                });
                progS.blit(mMainBuffer.write);
                mMainBuffer.swap();
            }
            applySymmetry('scalar', { silent: true });
            return true;
        }

        const prog = SH_programs.getProgram(gl, 'shSplatLayer');
        if (!prog) return false;

        const cs = mColorSym;
        const n = cs.n;
        const exclusive = opt.exclusive !== false;
        const screenColor = ((opt.layerIndex ?? mActiveClass) % n + n) % n;
        const unswapped = swapHome(screenColor, cs.placement || 0);

        const stamps = [];
        if (mGroup && Array.isArray(cs.sidePerms) && cs.sidePerms.length > 0) {
            const folded = foldPointWithFrameAndPerm(mGroup, rawPt, cs.sidePerms, false);
            if (!folded.inDomain) return false;
            const homeLayer = (folded.invPerm && folded.invPerm.length === n)
                ? folded.invPerm[unswapped] : unswapped;
            stamps.push({ pt: folded.pnt, layer: homeLayer });

            const dirTrs = (typeof mGroup.getTransforms === 'function') ? mGroup.getTransforms() : [];
            for (let g = 0; g < dirTrs.length && g < cs.sidePerms.length; g++) {
                const nb = transformWithFrame(dirTrs[g], folded.pnt);
                if (Math.abs(nb.pnt[0]) <= 1.25 && Math.abs(nb.pnt[1]) <= 1.25) {
                    stamps.push({ pt: nb.pnt, layer: cs.sidePerms[g][homeLayer] });
                }
            }
        } else {
            stamps.push({ pt: rawPt, layer: unswapped });
        }

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mSpeciesLayers.width, mSpeciesLayers.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);

        for (const st of stamps) {
            for (let s = 0; s < mSpeciesLayers.sliceCount; s++) {
                prog.setUniforms({
                    uPhaseLayers: mSpeciesLayers.readTex,
                    uSliceIndex:  s,
                    uLayerCount:  mSpeciesLayers.layerCount,
                    uTargetLayer: st.layer,
                    uPoint:       st.pt,
                    uRadius:      radius,
                    uStrength:    strength,
                    uBrushVal:    brushVal,
                    uExclusive:   exclusive,
                    uEraseMode:   eraseMode,
                });
                prog.blit(mSpeciesLayers.writeFBOs[s]);
            }
            mSpeciesLayers.swap();
        }

        if (mPendingAux && mPendingAux.layerCount === mSpeciesLayers.layerCount) {
            mPendingAux = null;
        }
        applySymmetry('layers', { silent: true });
        syncPreviewBuffer();
        return true;
    }

    function clearColorLayers() {
        mPendingAux = null;
        if (!mGLCtx?.gl) return false;
        const gl = mGLCtx.gl;
        if (isSignedZ2Active() && mSignedBuffer) {
            gl.clearColor(0.0, 0.0, 0.0, 1.0);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mSignedBuffer.read.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mSignedBuffer.write.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            syncPreviewBuffer();
            return true;
        }
        if (!mSpeciesLayers || !isColorSymActive()) {
            if (!mMainBuffer?.read?.fbo || !mMainBuffer?.write?.fbo) return false;
            gl.clearColor(0.0, 0.0, 0.0, 1.0);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mMainBuffer.read.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mMainBuffer.write.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return true;
        }
        gl.clearColor(0.0, 0.0, 0.0, 0.0);
        for (let s = 0; s < mSpeciesLayers.sliceCount; s++) {
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mSpeciesLayers.readFBOs[s].fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mSpeciesLayers.writeFBOs[s].fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        syncPreviewBuffer();
        return true;
    }

    function sampleColorLayersAt(simPnt) {
        if (!mGLCtx?.gl || !simPnt) return null;
        const gl = mGLCtx.gl;
        if (typeof gl.readPixels !== 'function') return null;

        if (isSignedZ2Active() && mSignedBuffer) {
            const cs = mColorSym;
            let pt = [simPnt[0], simPnt[1]];
            let sgn = 1;
            if (mGroup && Array.isArray(cs.sidePerms) && cs.sidePerms.length > 0) {
                const folded = foldPointWithFrameAndPerm(mGroup, pt, cs.sidePerms, false);
                if (!folded.inDomain) return null;
                pt = folded.pnt;
                if (Array.isArray(folded.perm) && folded.perm[0] === 1) sgn = -1;
            }
            const u = Math.max(0, Math.min(1, 0.5 * pt[0] + 0.5));
            const v = Math.max(0, Math.min(1, 0.5 * pt[1] + 0.5));
            const px = Math.max(0, Math.min(mSignedBuffer.width - 1, Math.floor(u * mSignedBuffer.width)));
            const py = Math.max(0, Math.min(mSignedBuffer.height - 1, Math.floor(v * mSignedBuffer.height)));
            const pix = new Float32Array(4);
            gl.bindFramebuffer(gl.FRAMEBUFFER, mSignedBuffer.read.fbo);
            gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, pix);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const uVal = sgn * pix[0];
            return {
                mode: 'signed-z2',
                u: uVal,
                sumU: uVal,
                classes: [Math.max(0, uVal), Math.max(0, -uVal)],
            };
        }

        if (!mSpeciesLayers || !isColorSymActive()) return null;
        const cs = mColorSym;
        const n = cs.n;
        let pt = [simPnt[0], simPnt[1]];
        let perm = Array.from({ length: n }, (_, k) => k);
        if (mGroup && Array.isArray(cs.sidePerms) && cs.sidePerms.length > 0) {
            const folded = foldPointWithFrameAndPerm(mGroup, pt, cs.sidePerms, false);
            if (!folded.inDomain) return null;
            pt = folded.pnt;
            if (Array.isArray(folded.perm) && folded.perm.length === n) perm = folded.perm;
        }
        const u = Math.max(0, Math.min(1, 0.5 * pt[0] + 0.5));
        const v = Math.max(0, Math.min(1, 0.5 * pt[1] + 0.5));
        const px = Math.max(0, Math.min(mSpeciesLayers.width - 1, Math.floor(u * mSpeciesLayers.width)));
        const py = Math.max(0, Math.min(mSpeciesLayers.height - 1, Math.floor(v * mSpeciesLayers.height)));

        const pix = new Float32Array(4);
        const classes = new Array(n).fill(0);
        let sumU = 0;
        const pl = cs.placement || 0;
        for (let s = 0; s < mSpeciesLayers.sliceCount; s++) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, mSpeciesLayers.readFBOs[s].fbo);
            gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, pix);
            for (let ch = 0; ch < 4; ch++) {
                const j = s * 4 + ch;
                if (j >= n) break;
                const raw = pix[ch];
                const screenIdx = swapHome(perm[j], pl);
                classes[screenIdx] = raw;
                sumU += raw;
            }
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return { mode: 'subgroup', sumU, classes };
    }

    // ── Snapshots & Binary Save/Load ─────────────────────────────────────────

    function readLayersFloat() {
        if (!mGLCtx?.gl || !mSpeciesLayers) return null;
        const gl = mGLCtx.gl;
        if (typeof gl.readPixels !== 'function') return null;
        const { width, height, sliceCount } = mSpeciesLayers;
        const sliceLen = 4 * width * height;
        const out = new Float32Array(sliceLen * sliceCount);
        const tmp = new Float32Array(sliceLen);
        for (let s = 0; s < sliceCount; s++) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, mSpeciesLayers.readFBOs[s].fbo);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, tmp);
            out.set(tmp, s * sliceLen);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return out;
    }

    function readSignedFloat() {
        if (!mGLCtx?.gl || !mSignedBuffer) return null;
        const gl = mGLCtx.gl;
        if (typeof gl.readPixels !== 'function') return null;
        const { width, height } = mSignedBuffer;
        const out = new Float32Array(4 * width * height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, mSignedBuffer.read.fbo);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, out);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return out;
    }

    function writeLayersFloat(uFa, width, height, layerCount) {
        if (!uFa || !(width > 0) || !(height > 0)) return;
        if (!mGLCtx?.gl) {
            mPendingAux = { mode: 'subgroup', uFa, width, height, layerCount };
            return;
        }
        const gl = mGLCtx.gl;
        const layers = allocateLayers(width, height, layerCount, { preserve: false });
        if (!layers) return;
        const sliceLen = 4 * width * height;
        if (uFa.length < sliceLen * layers.sliceCount) return;

        const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        const payload = (layers.type === gl.FLOAT)
            ? uFa : float32ToFloat16Array(uFa.subarray(0, sliceLen * layers.sliceCount));
        for (const tex of [layers.readTex, layers.writeTex]) {
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
            gl.texSubImage3D(
                gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0,
                width, height, layers.sliceCount,
                gl.RGBA, layers.type, payload,
            );
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        }
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        syncPreviewBuffer();
    }

    function writeSignedFloat(uFa, width, height) {
        if (!uFa || !(width > 0) || !(height > 0)) return;
        if (!mGLCtx?.gl) {
            mPendingAux = { mode: 'signed-z2', uFa, width, height, layerCount: 2 };
            return;
        }
        const gl = mGLCtx.gl;
        const sb = ensureSignedBuffer(width, height);
        if (!sb) return;
        const need = 4 * width * height;
        if (uFa.length < need) return;

        const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        const payload = (sb.type === gl.FLOAT) ? uFa : float32ToFloat16Array(uFa.subarray(0, need));
        for (const side of [sb.read, sb.write]) {
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, side.texture);
            gl.texImage2D(gl.TEXTURE_2D, 0, sb.internalFormat, width, height, 0, gl.RGBA, sb.type, payload);
        }
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        syncPreviewBuffer();
    }

    function applyPendingAux(p) {
        if (!p) return;
        if (p.mode === 'signed-z2') writeSignedFloat(p.uFa, p.width, p.height);
        else writeLayersFloat(p.uFa, p.width, p.height, p.layerCount);
    }

    function captureAuxSnapshot() {
        if (isSignedZ2Active() && mSignedBuffer) {
            const uData = readSignedFloat();
            if (!uData) return null;
            return { mode: 'signed-z2', width: mSignedBuffer.width, height: mSignedBuffer.height, layerCount: 2, uData };
        }
        if (!isColorSymActive() || !mSpeciesLayers) return null;
        const uData = readLayersFloat();
        if (!uData) return null;
        return {
            mode:       'subgroup',
            width:      mSpeciesLayers.width,
            height:     mSpeciesLayers.height,
            layerCount: mSpeciesLayers.layerCount,
            uData,
        };
    }

    function restoreAuxSnapshot(snap) {
        if (!snap || !snap.uData) return;
        if (snap.mode === 'signed-z2') writeSignedFloat(snap.uData, snap.width, snap.height);
        else writeLayersFloat(snap.uData, snap.width, snap.height, snap.layerCount);
    }

    function getAuxBufferData() {
        if (isSignedZ2Active() && mSignedBuffer) {
            const { width, height } = mSignedBuffer;
            return {
                shSignedBuffer: {
                    data: saveBufferData({
                        name:          'SwiftHohenberg.shSignedBuffer',
                        width,
                        height,
                        components:    4,
                        useBinary:     true,
                        readData:      readSignedFloat,
                        getLegacyData: () => fa2str(readSignedFloat()),
                    }),
                },
            };
        }
        if (!isColorSymActive() || !mSpeciesLayers) return null;
        const { width, height, sliceCount, layerCount } = mSpeciesLayers;
        return {
            shSpeciesLayers: {
                layerCount,
                sliceCount,
                data: saveBufferData({
                    name:          'SwiftHohenberg.shSpeciesLayers',
                    width,
                    height:        height * sliceCount,
                    components:    4,
                    useBinary:     true,
                    readData:      readLayersFloat,
                    getLegacyData: () => fa2str(readLayersFloat()),
                }),
            },
        };
    }

    function setAuxBufferData(aux) {
        if (!aux) return;
        if (aux.shSignedBuffer?.data) {
            loadBufferData(aux.shSignedBuffer.data, {
                name: 'SwiftHohenberg.shSignedBuffer',
                writeData: (fa, width, height) => {
                    const canUploadNow = !!(mGLCtx?.gl && isSignedZ2Active());
                    if (!canUploadNow || isLoading()) {
                        mPendingAux = { mode: 'signed-z2', uFa: new Float32Array(fa), width, height, layerCount: 2 };
                    } else {
                        mPendingAux = null;
                    }
                    if (canUploadNow) writeSignedFloat(fa, width, height);
                },
                writeLegacy: (d) => {
                    const fa = str2fa(d.buffer);
                    const canUploadNow = !!(mGLCtx?.gl && isSignedZ2Active());
                    if (!canUploadNow || isLoading()) {
                        mPendingAux = { mode: 'signed-z2', uFa: new Float32Array(fa), width: d.width, height: d.height, layerCount: 2 };
                    } else {
                        mPendingAux = null;
                    }
                    if (canUploadNow) writeSignedFloat(fa, d.width, d.height);
                },
            });
            return;
        }
        if (!aux.shSpeciesLayers?.data) return;
        const info = aux.shSpeciesLayers;
        const layerCount = info.layerCount | 0;
        const sliceCount = Math.max(1, info.sliceCount | 0);
        if (layerCount < 2) return;

        loadBufferData(info.data, {
            name: 'SwiftHohenberg.shSpeciesLayers',
            writeData: (fa, width, height) => {
                const h = Math.floor(height / sliceCount);
                const canUploadNow = !!(mGLCtx?.gl && isColorSymActive() && mColorSym.n === layerCount);
                if (!canUploadNow || isLoading()) {
                    mPendingAux = { mode: 'subgroup', uFa: new Float32Array(fa), width, height: h, layerCount };
                } else {
                    mPendingAux = null;
                }
                if (canUploadNow) writeLayersFloat(fa, width, h, layerCount);
            },
            writeLegacy: (d) => {
                const fa = str2fa(d.buffer);
                const h = Math.floor(d.height / sliceCount);
                const canUploadNow = !!(mGLCtx?.gl && isColorSymActive() && mColorSym.n === layerCount);
                if (!canUploadNow || isLoading()) {
                    mPendingAux = { mode: 'subgroup', uFa: new Float32Array(fa), width: d.width, height: h, layerCount };
                } else {
                    mPendingAux = null;
                }
                if (canUploadNow) writeLayersFloat(fa, d.width, h, layerCount);
            },
        });
    }

    // ── PatternData & Rendering Descriptors ──────────────────────────────────

    function getFluidColorLayers() {
        if (!isColorSymActive() || !mSpeciesLayers) return null;
        const cs = mColorSym;
        const st = resolveColorStyle();
        return {
            texture:          mSpeciesLayers.readTex,
            n:                cs.n,
            generatorPerms:   cs.generatorPerms,
            sidePerms:        cs.sidePerms,
            placement:        cs.placement,
            hasExternalStyle: true,
            inks:             st.inks,
            valueGain:        st.valueGain,
            colors:           st.colors,
            alphas:           st.alphas,
            mask:             st.mask,
            paper:            st.paper,
        };
    }

    function getComplexColorLayers() {
        if (!isSignedZ2Active() || !mSignedBuffer) return null;
        const cs = mColorSym;
        const st = resolveColorStyle();
        return {
            mode:             'phase-twist',
            texture:          mSignedBuffer.read,
            channelOffset:    0, // (.r = u, .g = 0.0) -> pure real Z_2 counter-change
            allowDihedral:    false,
            n:                2,
            generatorPerms:   cs.generatorPerms,
            sidePerms:        cs.sidePerms,
            placement:        0,
            hasExternalStyle: true,
            inks:             st.inks,
            waveMode:         st.waveMode,
            phaseOffset:      st.phaseOffset,
            waveFreq:         st.waveFreq,
            waveGain:         st.valueGain,
            colors:           st.colors,
            alphas:           st.alphas,
            mask:             st.mask,
            paper:            st.paper,
        };
    }

    function getFieldSpecs(mainBuffer) {
        const primary = mainBuffer || mMainBuffer;
        const fields = [];
        if (isSignedZ2Active() && mSignedBuffer) {
            const cpx = getComplexColorLayers();
            const cpxSpec = cpx ? fieldSpecFromComplexLayers(cpx, 'sh_signed_z2') : null;
            if (cpxSpec) {
                cpxSpec.label = 'Signed Z_2 (u, -u)';
                cpxSpec.styleHint = { ...(cpxSpec.styleHint || {}), source: 'layer' };
                fields.push(cpxSpec);
            }
        } else if (isColorSymActive() && mSpeciesLayers) {
            const fl = getFluidColorLayers();
            const flSpec = fl ? fieldSpecFromFluidLayers(fl, 'u_layers') : null;
            if (flSpec) {
                flSpec.styleHint = { ...(flSpec.styleHint || {}), source: 'layer' };
                fields.push(flSpec);
            }
        }
        if (primary) {
            fields.push(fieldSpecFromBufferComponent('sh', primary, {
                label:         isColorSymActive()
                    ? 'Fields (max u, |u|)'
                    : (isSignedZ2Active() ? 'Signed Z_2 (u, |u|)' : 'Swift-Hohenberg (u, w)'),
                kind:          'scalar',
                channels:      [0, 1],
                channelLabels: isColorSymActive()
                    ? ['max u', '|u|']
                    : (isSignedZ2Active() ? ['u', '|u|'] : ['u', 'w']),
                domain:        'signed',
                defaultRange:  [-1, 1],
            }));
        }
        if (isColorSymActive() && mDiagBuffer) {
            fields.push(fieldSpecFromBufferComponent('diagnostics', mDiagView, {
                label:         'Diagnostics (margin, rms)',
                kind:          'scalar',
                channels:      [0, 1],
                channelLabels: ['margin', 'rms'],
                domain:        'unit_01',
                defaultRange:  [0, 1],
            }));
        }
        return fields;
    }

    function getPatternData(mainBuffer) {
        const primary = mainBuffer || mMainBuffer;
        const components = [{ name: 'sh', buffer: primary }];
        if (isColorSymActive() && mDiagBuffer) {
            components.push({ name: 'diagnostics', buffer: mDiagView });
        }
        return makeMultiComponentPatternData({
            components,
            getFluidColorLayers,
            getComplexColorLayers,
            getFields: () => getFieldSpecs(primary),
        });
    }

    function getComponentTree() {
        return [
            { id: 'sh', kind: 'buffer', children: [] },
            { id: 'diagnostics', kind: 'buffer', children: [] },
        ];
    }

    function applySymmetry(which = 'all', opt = {}) {
        if (api && typeof api.applySymmetry === 'function') {
            api.applySymmetry(which, opt);
        }
    }

    function hasActiveSymmetrization() {
        if (!api || typeof api.getWorkers !== 'function') return false;
        const workers = api.getWorkers() || [];
        return workers.some(w => {
            if (!w || !w.enabled) return false;
            const cls = typeof w.getClassName === 'function' ? w.getClassName() : '';
            return /Symmetrization/i.test(String(cls));
        });
    }

    function beforeInitialize() {
        mPendingAux = null;
    }

    function dispose(gl) {
        const g = gl || mGLCtx?.gl;
        if (!g) return;
        disposeSpeciesLayers(g);
        disposeAuxLayers(g);
        disposeSignedBuffer(g);
        disposeDiagnostics(g);
        disposeFoldLut(g);
        disposeKleinianTex(g);
        mPendingAux = null;
        if (mDummyUintTex) {
            try { g.deleteTexture(mDummyUintTex); } catch (_) { /* ignore */ }
            mDummyUintTex = null;
        }
        if (mDummyMetricTex) {
            try { g.deleteTexture(mDummyMetricTex); } catch (_) { /* ignore */ }
            mDummyMetricTex = null;
        }
    }

    return {
        init,
        onResize,
        resamplePose,
        setGroup,
        setGroupTables,
        getGroup:              () => mGroup,
        getGroupTables:        () => mGroupTables,
        getDomainBounds:       () => mDomainBounds,
        setMetricParams,
        getMetricParams:       () => mMetricParams,
        getMetricTexture,
        usesManualFilter:      () => mManualFilter,
        isColorSymActive,
        isSignedZ2Active,
        isAnyColorSymActive,
        getColorSymState,
        setColorSymState,
        getColorStyle:         resolveColorStyle,
        setColorStyleGetter:   (fn) => { mGetColorStyle = fn; },
        getLayerCount,
        getLayersBuffer,
        getAuxLayersBuffer,
        getSignedBuffer,
        getDiagnosticsBuffer:  () => (isColorSymActive() && mDiagBuffer ? mDiagView : null),
        ensureFoldLut,
        invalidateFoldLut,
        getDummyUintTex,
        syncPreviewBuffer,
        splatColorLayer,
        clearColorLayers,
        sampleColorLayersAt,
        applySymmetry,
        requestReinit:         () => api?.requestReinit?.(),
        isLoading,
        notifyImageChanged:    () => api?.notifyImageChanged?.(),
        beginBufferEdit:       (label) => api?.beginBufferEdit?.(label),
        markBufferDirty:       () => api?.markBufferDirty?.(),
        endBufferEdit:         () => api?.endBufferEdit?.(),
        hasActiveSymmetrization,
        getActiveClass:        () => mActiveClass,
        setActiveClass:        (k) => {
            const n = getLayerCount();
            mActiveClass = ((k | 0) % n + n) % n;
            if (mOnClassChange) mOnClassChange(mActiveClass);
        },
        setOnClassChange:      (fn) => { mOnClassChange = fn; },
        captureAuxSnapshot,
        restoreAuxSnapshot,
        getAuxBufferData,
        setAuxBufferData,
        beforeInitialize,
        getFluidColorLayers,
        getComplexColorLayers,
        getFieldSpecs,
        getPatternData,
        getComponentTree,
        dispose,
    };
}

// Minimal IEEE-754 float32 -> float16 encoder for RGBA16F/RG16F upload fallback
function float32ToFloat16Array(src) {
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
