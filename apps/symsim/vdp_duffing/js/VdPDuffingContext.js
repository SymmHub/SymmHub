/**
 * VdPDuffingContext.js
 *
 * Shared multi-buffer simulation context for diffusively coupled Van der Pol
 * and Duffing oscillators (Proposal #4).
 *
 * Buffer policy:
 *   - `colorMode === 'off'`: zero TEXTURE_2D_ARRAY VRAM. Primary RG32F DoubleFBO
 *     stores (u, v) directly. RK2 lazily allocates one tiny 2D RG32F/RG16F
 *     midpoint scratch texture (`mScalarMid`); Verlet uses only primary ping-pong.
 *   - `colorMode === 'signed-z2'`: zero TEXTURE_2D_ARRAY VRAM. Allocates a
 *     single ping-pong 2D RGBA32F/RGBA16F buffer holding (.r = u, .g = v,
 *     .b = 0, .a = 1) at rest and (.b = u_mid, .a = v_mid) during RK2 midpoint.
 *     Rendered via complexPhaseTwist (channelOffset 0, allowDihedral false) so
 *     (u, v) -> (-u, -v) swaps colors identically across index-2 walls.
 *   - `colorMode === 'subgroup'`: allocates `mOscLayers` (ping-pong
 *     TEXTURE_2D_ARRAY, 2 pairs per RGBA slice, sliceCount = ceil(N / 2),
 *     2 <= N <= 24), ephemeral `mAuxLayers` (RK2 midpoint scratch), and
 *     single-sided `mDiagBuffer` (.r = phaseSpread, .g = rmsAmp).
 *
 * Deterministic simulation time `mSimTime` is tracked here so forcing
 * gamma * cos(omega * t) is reproducible under Single Step, Undo/Redo, and
 * JSON/binary save/load.
 */

import {
    makeMultiComponentPatternData,
    initFragments,
    VDP_programs,
    vdpFragments,
    foldPointWithFrameAndPerm,
    transformWithFrame,
    resolveMetricParams,
    detectHalfPlaneModel,
    METRIC_KIND_KLEINIAN,
    buildKulkarniPinkallMetricField,
    isFoldBufferSupported,
    MAX_COLORS_COUNT,
    swapHome,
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

/**
 * Pure check: returns true iff every permutation in `perms` belongs to S_2
 * (valid index-2 sign-flipping quotient Z_2 = {id, swap(0, 1)}).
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

export function createVdPDuffingContext(api = {}) {
    let mGLCtx        = null;
    let mMainBuffer   = null;
    let mGroup        = null;
    let mGroupTables  = null;
    let mUseHalf      = false;
    let mManualFilter = false;
    let mSimTime      = 0.0;

    // Color-symmetry state & lazy GPU resources
    let mColorSym      = null;
    let mGetColorStyle = api.getColorStyle || null;
    let mOscLayers     = null;  // ping-pong RGBA32F/RGBA16F TEXTURE_2D_ARRAY (depth = ceil(N/2))
    let mAuxLayers     = null;  // ephemeral ping-pong TEXTURE_2D_ARRAY for RK2 midpoint
    let mSignedBuffer  = null;  // ping-pong single 2D RGBA32F/RGBA16F (u, v, uMid, vMid)
    let mScalarMid     = null;  // single 2D RG32F/RG16F for 'off' mode RK2 midpoint
    let mDiagBuffer    = null;  // single-sided RG32F/RG16F (.r = phaseSpread, .g = rmsAmp)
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
        try { gl.deleteTexture?.(mKleinianTex); } catch (_) { /* ignore */ }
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
        const payload = mUseHalf ? float32ToFloat16Array(field.data) : field.data;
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
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, 1, 1, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, new Uint32Array(4));
            gl.bindTexture(gl.TEXTURE_2D, null);
            mDummyUintTex = t;
        }
        return mDummyUintTex;
    }

    // ── Disposers & Allocation ───────────────────────────────────────────────

    function disposeArrayPair(gl, arr) {
        if (!gl || !arr) return;
        try {
            if (Array.isArray(arr.readFBOs))  for (const f of arr.readFBOs)  if (f?.fbo) gl.deleteFramebuffer(f.fbo);
            if (Array.isArray(arr.writeFBOs)) for (const f of arr.writeFBOs) if (f?.fbo) gl.deleteFramebuffer(f.fbo);
            if (arr.readTex)  gl.deleteTexture(arr.readTex);
            if (arr.writeTex) gl.deleteTexture(arr.writeTex);
        } catch (_) { /* ignore */ }
    }

    function disposeOscLayers(gl) {
        disposeArrayPair(gl, mOscLayers);
        mOscLayers = null;
    }

    function disposeAuxLayers(gl) {
        disposeArrayPair(gl, mAuxLayers);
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

    function disposeScalarMid(gl) {
        if (!gl || !mScalarMid) return;
        try {
            if (mScalarMid.texture) gl.deleteTexture(mScalarMid.texture);
            if (mScalarMid.fbo)     gl.deleteFramebuffer(mScalarMid.fbo);
        } catch (_) { /* ignore */ }
        mScalarMid = null;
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
        // 2 oscillator pairs (u_k, v_k) per RGBA slice
        const sliceCount = Math.ceil(n / 2);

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

    function makeRGFBO(gl, width, height, fmt) {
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
        gl.clearColor(0, 0, 0, 1);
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
        if (mSignedBuffer && mSignedBuffer.width === width && mSignedBuffer.height === height) return mSignedBuffer;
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

    function ensureScalarMidBuffer(width, height) {
        if (!mGLCtx?.gl) return null;
        const gl = mGLCtx.gl;
        if (mScalarMid && mScalarMid.width === width && mScalarMid.height === height) return mScalarMid;
        disposeScalarMid(gl);
        const fmt = resolveFloatFormats(mGLCtx);
        mScalarMid = makeRGFBO(gl, width, height, fmt);
        return mScalarMid;
    }

    function ensureDiagBuffer(width, height) {
        if (!mGLCtx?.gl) return null;
        const gl = mGLCtx.gl;
        if (typeof gl.createFramebuffer !== 'function' || typeof gl.framebufferTexture2D !== 'function') return null;
        if (mDiagBuffer && mDiagBuffer.width === width && mDiagBuffer.height === height) return mDiagBuffer;
        disposeDiagnostics(gl);
        const fmt = resolveFloatFormats(mGLCtx);
        mDiagBuffer = makeRGFBO(gl, width, height, fmt);
        return mDiagBuffer;
    }

    function ensureAuxLayers(width, height, layerCount) {
        if (!mGLCtx?.gl) return null;
        const gl = mGLCtx.gl;
        const n = Math.max(2, Math.min(MAX_COLORS_COUNT, layerCount | 0));
        const sliceCount = Math.ceil(n / 2);
        if (mAuxLayers && mAuxLayers.width === width && mAuxLayers.height === height
            && mAuxLayers.sliceCount === sliceCount && mAuxLayers.layerCount === n) {
            return mAuxLayers;
        }
        disposeAuxLayers(gl);
        const fmt = resolveFloatFormats(mGLCtx);
        mAuxLayers = makeTexArrayPair(gl, width, height, n, fmt);
        return mAuxLayers;
    }

    function readLayersFloat() {
        if (!mGLCtx?.gl || !mOscLayers || typeof mGLCtx.gl.readPixels !== 'function') return null;
        const gl = mGLCtx.gl;
        const { width, height, sliceCount, readFBOs } = mOscLayers;
        const sliceLen = width * height * 4;
        const out = new Float32Array(sliceLen * sliceCount);
        const tmp = new Float32Array(sliceLen);
        try {
            for (let s = 0; s < sliceCount; s++) {
                gl.bindFramebuffer(gl.FRAMEBUFFER, readFBOs[s].fbo);
                gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, tmp);
                out.set(tmp, s * sliceLen);
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return out;
        } catch (_) {
            try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); } catch (__) { /* ignore */ }
            return null;
        }
    }

    function uploadLayersResized(data, width, height, srcLayerCount, dstLayerCount) {
        if (!mGLCtx?.gl || !data) return false;
        const gl = mGLCtx.gl;
        const srcN = Math.max(2, Math.min(MAX_COLORS_COUNT, srcLayerCount | 0));
        const dstN = Math.max(2, Math.min(MAX_COLORS_COUNT, dstLayerCount | 0));
        const arr = allocateLayers(width, height, dstN, { preserve: false });
        if (!arr) return false;
        const sliceLen = width * height * 4;
        const srcSlices = Math.ceil(srcN / 2);
        const dstSlices = arr.sliceCount;
        const useHalf = arr.type === gl.HALF_FLOAT;
        const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        for (let s = 0; s < dstSlices; s++) {
            let sub;
            if (srcN === dstN && s < srcSlices && (s + 1) * sliceLen <= data.length) {
                sub = data.subarray(s * sliceLen, (s + 1) * sliceLen);
            } else {
                sub = new Float32Array(sliceLen);
                for (let p = 0; p < 2; p++) {
                    const k = s * 2 + p;
                    if (k >= dstN) break;
                    const srcK = (k < srcN) ? k : (k % srcN);
                    const srcSlice = Math.floor(srcK / 2);
                    const srcOff = (srcK % 2) * 2;
                    const dstOff = p * 2;
                    const base = srcSlice * sliceLen;
                    if (srcSlice >= srcSlices || base + sliceLen > data.length) continue;
                    const pixCount = width * height;
                    for (let i = 0; i < pixCount; i++) {
                        sub[i * 4 + dstOff]     = data[base + i * 4 + srcOff];
                        sub[i * 4 + dstOff + 1] = data[base + i * 4 + srcOff + 1];
                    }
                }
            }
            const payload = useHalf ? float32ToFloat16Array(sub) : sub;
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, arr.readTex);
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, s, width, height, 1, gl.RGBA, arr.type, payload);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, arr.writeTex);
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, s, width, height, 1, gl.RGBA, arr.type, payload);
        }
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        return true;
    }

    function writeLayersFloat(data, width, height, layerCount) {
        const srcN = layerCount | 0;
        const dstN = isColorSymActive() ? mColorSym.n : srcN;
        return uploadLayersResized(data, width, height, srcN, dstN);
    }

    function readSignedFloat() {
        if (!mGLCtx?.gl || !mSignedBuffer || typeof mGLCtx.gl.readPixels !== 'function') return null;
        const gl = mGLCtx.gl;
        const { width, height, read } = mSignedBuffer;
        const out = new Float32Array(width * height * 4);
        try {
            gl.bindFramebuffer(gl.FRAMEBUFFER, read.fbo);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, out);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return out;
        } catch (_) {
            try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); } catch (__) { /* ignore */ }
            return null;
        }
    }

    function writeSignedFloat(data, width, height) {
        if (!mGLCtx?.gl || !data) return false;
        const gl = mGLCtx.gl;
        const sb = ensureSignedBuffer(width, height);
        if (!sb) return false;
        const useHalf = sb.type === gl.HALF_FLOAT;
        const payload = useHalf ? float32ToFloat16Array(data) : data;
        const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        for (const side of [sb.read, sb.write]) {
            side.attach(0);
            gl.texImage2D(gl.TEXTURE_2D, 0, sb.internalFormat, width, height, 0, gl.RGBA, sb.type, payload);
        }
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        return true;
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
            const u0 = Math.max(-8, Math.min(8, data[i * 4]));
            const v0 = Math.max(-24, Math.min(24, data[i * 4 + 1]));
            if (isRgba) {
                out[4 * i]     = u0;
                out[4 * i + 1] = v0;
                out[4 * i + 3] = 1;
            } else {
                out[2 * i]     = u0;
                out[2 * i + 1] = v0;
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

    function readScalarIntoSlice0(gl, mainBuf, width, height) {
        if (!gl || !mainBuf?.read?.fbo || mainBuf.width !== width || mainBuf.height !== height) return null;
        if (typeof gl.readPixels !== 'function') return null;
        try {
            const raw = new Float32Array(width * height * 4);
            gl.bindFramebuffer(gl.FRAMEBUFFER, mainBuf.read.fbo);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, raw);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const slice0 = new Float32Array(width * height * 4);
            let any = false;
            for (let i = 0; i < width * height; i++) {
                const u = Math.max(-8, Math.min(8, raw[4 * i]));
                const v = Math.max(-24, Math.min(24, raw[4 * i + 1]));
                slice0[4 * i]     = u;
                slice0[4 * i + 1] = v;
                if (Math.abs(u) > 1e-5 || Math.abs(v) > 1e-5) any = true;
            }
            return any ? slice0 : null;
        } catch (_) {
            try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); } catch (__) { /* ignore */ }
            return null;
        }
    }

    function allocateLayers(width, height, layerCount, options = {}) {
        if (!mGLCtx?.gl) return null;
        const gl = mGLCtx.gl;
        const n = Math.max(2, Math.min(MAX_COLORS_COUNT, layerCount | 0));
        const sliceCount = Math.ceil(n / 2);

        if (mOscLayers && mOscLayers.width === width && mOscLayers.height === height
            && mOscLayers.sliceCount === sliceCount && mOscLayers.layerCount === n) {
            return mOscLayers;
        }

        const preserve = (options.preserve !== undefined) ? !!options.preserve : !isLoading();
        let prev = null;
        let prevScalar = null;
        if (preserve) {
            if (mOscLayers && mOscLayers.width === width && mOscLayers.height === height) {
                const data = readLayersFloat();
                if (data) prev = { layerCount: mOscLayers.layerCount, sliceCount: mOscLayers.sliceCount, data };
            } else if (!mOscLayers && mMainBuffer) {
                prevScalar = readScalarIntoSlice0(gl, mMainBuffer, width, height);
            }
        }

        disposeOscLayers(gl);
        const fmt = resolveFloatFormats(mGLCtx);
        mOscLayers = makeTexArrayPair(gl, width, height, n, fmt);

        const sliceLen = width * height * 4;
        if (prev && prev.data) {
            const keepN = Math.min(prev.layerCount, n);
            const copySlices = Math.min(prev.sliceCount, sliceCount, Math.ceil(keepN / 2));
            if (copySlices > 0) {
                const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                for (let s = 0; s < copySlices; s++) {
                    const sub = new Float32Array(prev.data.subarray(s * sliceLen, (s + 1) * sliceLen));
                    const validPairs = keepN - s * 2;
                    if (validPairs < 2) {
                        for (let i = 0; i < width * height; i++) {
                            sub[i * 4 + 2] = 0;
                            sub[i * 4 + 3] = 0;
                        }
                    }
                    const payload = (fmt.type === gl.HALF_FLOAT) ? float32ToFloat16Array(sub) : sub;
                    gl.activeTexture(gl.TEXTURE0);
                    gl.bindTexture(gl.TEXTURE_2D_ARRAY, mOscLayers.readTex);
                    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, s, width, height, 1, gl.RGBA, fmt.type, payload);
                    gl.bindTexture(gl.TEXTURE_2D_ARRAY, mOscLayers.writeTex);
                    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, s, width, height, 1, gl.RGBA, fmt.type, payload);
                }
                gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
            }
        } else if (prevScalar) {
            const payload = (fmt.type === gl.HALF_FLOAT) ? float32ToFloat16Array(prevScalar) : prevScalar;
            const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, mOscLayers.readTex);
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, width, height, 1, gl.RGBA, fmt.type, payload);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, mOscLayers.writeTex);
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, width, height, 1, gl.RGBA, fmt.type, payload);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        }

        // Only allocate aux array if already active (lazy otherwise)
        if (mAuxLayers) ensureAuxLayers(width, height, n);
        return mOscLayers;
    }

    function applyPendingAux(pending) {
        if (!pending || !pending.uFa) return;
        if (pending.mode === 'signed-z2') {
            writeSignedFloat(pending.uFa, pending.width, pending.height);
        } else {
            const dstN = isColorSymActive() ? mColorSym.n : pending.layerCount;
            if (isColorSymActive() && pending.layerCount !== dstN) {
                console.warn(`VdPDuffingContext: saved vdpOscLayers has layerCount=${pending.layerCount}, active subgroup expects ${dstN}; adapting layers and re-symmetrizing.`);
                uploadLayersResized(pending.uFa, pending.width, pending.height, pending.layerCount, dstN);
                applySymmetry('layers', { silent: true });
                syncPreviewBuffer();
            } else {
                writeLayersFloat(pending.uFa, pending.width, pending.height, pending.layerCount);
            }
        }
    }

    function flushPendingAux() {
        if (!mPendingAux || !mGLCtx?.gl) return false;
        const p = mPendingAux;
        const exactMatch = (p.mode === 'signed-z2' && isSignedZ2Active())
            || (p.mode !== 'signed-z2' && isColorSymActive() && mColorSym.n === p.layerCount);
        if (exactMatch) {
            mPendingAux = null;
            applyPendingAux(p);
            return true;
        }
        if (isLoading()) return false;
        if (p.mode !== 'signed-z2' && isColorSymActive()) {
            mPendingAux = null;
            applyPendingAux(p);
            return true;
        }
        if (p.mode === 'signed-z2' && isColorSymActive()) {
            console.warn('VdPDuffingContext: saved vdpSignedBuffer does not match active subgroup mode; reinitializing.');
            mPendingAux = null;
            api?.requestReinit?.();
            return true;
        }
        if (p.mode !== 'signed-z2' && isSignedZ2Active()) {
            console.warn('VdPDuffingContext: saved vdpOscLayers does not match active signed-z2 mode; reinitializing.');
            mPendingAux = null;
            api?.requestReinit?.();
            return true;
        }
        return false;
    }

    // ── Lifecycle ────────────────────────────────────────────────────────────

    function init(glCtx, mainBuffer) {
        mGLCtx = glCtx;
        mMainBuffer = mainBuffer;
        initFragments(vdpFragments);
        resolveFloatFormats(glCtx);
        if (mGroup) mDomainBounds = estimateDomainBounds(mGroup);

        if (isSignedZ2Active() && mMainBuffer) {
            ensureSignedBuffer(mMainBuffer.width, mMainBuffer.height);
        } else if (isColorSymActive() && mMainBuffer) {
            allocateLayers(mMainBuffer.width, mMainBuffer.height, mColorSym.n, { preserve: false });
            ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
        }

        flushPendingAux();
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
        } else if (mScalarMid) {
            ensureScalarMidBuffer(mMainBuffer.width, mMainBuffer.height);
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
        if (!isColorSymActive() || !mOscLayers) {
            if (mScalarMid) ensureScalarMidBuffer(newSize, newSize);
            return;
        }
        const src = mOscLayers;
        const { sliceCount, layerCount } = src;
        const next = makeTexArrayPair(gl, newSize, newSize, layerCount, fmt);
        for (let s = 0; s < sliceCount; s++) {
            runResample({ source: src.readTex, isArray: true, srcLayer: s, target: next.readFBOs[s],  width: newSize, height: newSize, map, hasGroup: false, isVector: false });
            runResample({ source: src.readTex, isArray: true, srcLayer: s, target: next.writeFBOs[s], width: newSize, height: newSize, map, hasGroup: false, isVector: false });
        }
        disposeOscLayers(gl);
        mOscLayers = next;
        if (mAuxLayers) ensureAuxLayers(newSize, newSize, layerCount);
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

    function setMetricParams(mp) {
        if (!mp) return;
        const key = `${mp.kind}:${mp.center?.[0] ?? 0},${mp.center?.[1] ?? 0}:${mp.radius ?? 1}:${mp.gain ?? 1}:${mp.minMu ?? 0.05}`;
        if (key !== mMetricKey) {
            mMetricKey = key;
            mMetricParams = mp;
            invalidateFoldLut();
        }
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
        if (mPendingAux) flushPendingAux();
        if (!mOscLayers && mGLCtx && mMainBuffer) {
            allocateLayers(mMainBuffer.width, mMainBuffer.height, mColorSym.n);
        }
        return mOscLayers;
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
        if (mPendingAux) flushPendingAux();
        if (!mSignedBuffer && mGLCtx && mMainBuffer) {
            ensureSignedBuffer(mMainBuffer.width, mMainBuffer.height);
        }
        return mSignedBuffer;
    }

    function getScalarMidBuffer() {
        if (isAnyColorSymActive() || !mGLCtx || !mMainBuffer) return null;
        return ensureScalarMidBuffer(mMainBuffer.width, mMainBuffer.height);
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
            if (prevMode === 'subgroup' && !isLoading() && !mPendingAux && mGLCtx?.gl && mOscLayers && mMainBuffer) {
                writeLayer0ToMainBuffer(mGLCtx.gl, mOscLayers, mMainBuffer);
            }
            if (mGLCtx?.gl) {
                disposeOscLayers(mGLCtx.gl);
                disposeAuxLayers(mGLCtx.gl);
                disposeSignedBuffer(mGLCtx.gl);
                disposeDiagnostics(mGLCtx.gl);
            }
            mActiveClass = 0;
        } else if (nextMode === 'signed-z2') {
            if (mGLCtx?.gl) {
                disposeOscLayers(mGLCtx.gl);
                disposeAuxLayers(mGLCtx.gl);
                disposeScalarMid(mGLCtx.gl);
                disposeDiagnostics(mGLCtx.gl);
                if (mMainBuffer) ensureSignedBuffer(mMainBuffer.width, mMainBuffer.height);
            }
            mActiveClass = 0;
        } else {
            if (mGLCtx?.gl) {
                disposeSignedBuffer(mGLCtx.gl);
                disposeScalarMid(mGLCtx.gl);
                if (mMainBuffer) {
                    allocateLayers(mMainBuffer.width, mMainBuffer.height, nextState.n, { preserve: !isLoading() && !mPendingAux });
                    ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
                }
            }
            if (mActiveClass >= nextState.n) mActiveClass = 0;
        }

        if (activeChanged || layerCountChanged || cosetsChanged) {
            invalidateFoldLut();
        }
        flushPendingAux();
        return { activeChanged, layerCountChanged, cosetsChanged };
    }

    // ── Static MRT Fold LUT ──────────────────────────────────────────────────

    function invalidateFoldLut() {
        mFoldLutKey = '';
    }

    function ensureFoldLut({ groupDataSampler, permUni, iterations, groupKey, permKey }) {
        if (!mGLCtx?.gl || !mMainBuffer || !groupDataSampler || !permUni) return null;
        const gl = mGLCtx.gl;
        if (mLutSupported === null) {
            mLutSupported = !!isFoldBufferSupported(gl);
        }
        if (!mLutSupported) return null;

        const w = mMainBuffer.width;
        const h = mMainBuffer.height;
        const iters = Math.max(0, iterations | 0);
        const key = `${w}x${h}|${groupKey}|${permKey}|${iters}|${mMetricKey}|g${mGroupVersion}`;
        if (mFoldLut && mFoldLut.width === w && mFoldLut.height === h && mFoldLutKey === key) {
            return mFoldLut;
        }

        const prog = VDP_programs.getProgram(gl, 'vdpFoldLut');
        if (!prog) return null;

        if (!mFoldLut || mFoldLut.width !== w || mFoldLut.height !== h) {
            disposeFoldLut(gl);
            const geomTex = gl.createTexture();
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, geomTex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);

            const permTex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, permTex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, w, h, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
            gl.bindTexture(gl.TEXTURE_2D, null);

            const fbo = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, geomTex, 0);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, permTex, 0);
            gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
            const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            if (status !== gl.FRAMEBUFFER_COMPLETE) {
                try { gl.deleteTexture(geomTex); gl.deleteTexture(permTex); gl.deleteFramebuffer(fbo); } catch (_) { /* ignore */ }
                mLutSupported = false;
                return null;
            }
            mFoldLut = { geomTex, permTex, fbo, width: w, height: h };
        }

        const mp = mMetricParams || resolveMetricParams(null, 'euclidean', 1.0);
        const metricTex = getMetricTexture();
        const dummyUint = getDummyUintTex();
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, w, h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, mFoldLut.fbo);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
        prog.bind();
        prog.setUniforms({
            ...WORLD_QUAD_UNI,
            u_aspect:         h / w,
            uGroupData:       groupDataSampler,
            uPermData:        permUni.uPermData,
            uPermSize:        permUni.uPermSize,
            uAnchorPerm:      permUni.uAnchorPerm,
            uFastPermEnabled: !!(permUni.uFastPermEnabled && permUni.uFastPermData),
            uFastPermData:    permUni.uFastPermData || dummyUint,
            uIterations:      iters,
            uLutTexel:        [1 / w, 1 / h],
            uNoFastFold:      false,
            uMetricKind:      mp.kind,
            uMetricCenter:    mp.center,
            uMetricNormal:    mp.normal || [0, 1],
            uMetricOffset:    mp.offset || 0,
            uMetricRadius:    mp.radius,
            uMetricGain:      mp.gain ?? 1.0,
            uMetricMinMu:     mp.minMu,
            uManualFilter:    mManualFilter,
            ...(metricTex ? { uMetricTex: metricTex } : {}),
        });
        prog.blit({ fbo: mFoldLut.fbo, width: w, height: h });
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        mFoldLutKey = key;
        return mFoldLut;
    }

    // ── Preview Composite & Diagnostics ──────────────────────────────────────

    function syncPreviewBuffer() {
        if (!mGLCtx?.gl || !mMainBuffer) return;
        if (mPendingAux) flushPendingAux();
        const gl = mGLCtx.gl;
        if (isSignedZ2Active() && mSignedBuffer) {
            const prog = VDP_programs.getProgram(gl, 'vdpPreviewSignedZ2');
            if (!prog) return;
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, mMainBuffer.width, mMainBuffer.height);
            prog.bind();
            prog.setUniforms({
                ...UV_QUAD_UNI,
                u_aspect:      mMainBuffer.height / mMainBuffer.width,
                uSignedBuffer: mSignedBuffer.read,
            });
            prog.blit(mMainBuffer.write);
            mMainBuffer.swap();
            return;
        }
        if (!isColorSymActive() || !mOscLayers) return;
        const prog = VDP_programs.getProgram(gl, 'vdpPreviewComposite');
        if (prog) {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, mMainBuffer.width, mMainBuffer.height);
            prog.bind();
            prog.setUniforms({
                ...UV_QUAD_UNI,
                u_aspect:    mMainBuffer.height / mMainBuffer.width,
                uOscLayers:  mOscLayers.readTex,
                uLayerCount: mOscLayers.layerCount,
                uSliceCount: mOscLayers.sliceCount,
            });
            prog.blit(mMainBuffer.write);
            mMainBuffer.swap();
        }
        const diag = ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
        const diagProg = diag ? VDP_programs.getProgram(gl, 'vdpDiagnostics') : null;
        if (diag && diagProg) {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, diag.width, diag.height);
            diagProg.bind();
            diagProg.setUniforms({
                ...UV_QUAD_UNI,
                u_aspect:    diag.height / diag.width,
                uOscLayers:  mOscLayers.readTex,
                uLayerCount: mOscLayers.layerCount,
                uSliceCount: mOscLayers.sliceCount,
            });
            diagProg.blit(diag);
        }
    }

    // ── Interactive Brush Splat & Sampling ───────────────────────────────────

    function resolveColorStyle() {
        const n = getLayerCount();
        const ext = (typeof mGetColorStyle === 'function') ? mGetColorStyle(n, mColorSym) : null;
        return {
            inks:        ext?.inks || 'mix',
            valueGain:   Number.isFinite(Number(ext?.valueGain)) && Number(ext.valueGain) > 0 ? Number(ext.valueGain) : 0.85,
            waveMode:    ext?.waveMode || 'phase-shaded',
            phaseOffset: Number.isFinite(Number(ext?.phaseOffset)) ? Number(ext.phaseOffset) : 0.0,
            waveFreq:    Number.isFinite(Number(ext?.waveFreq)) ? Number(ext.waveFreq) : 1.0,
            paper:       Array.isArray(ext?.paper) ? ext.paper : [0, 0, 0, 0],
            colors:      Array.isArray(ext?.colors) ? ext.colors : null,
            paletteHex:  Array.isArray(ext?.paletteHex) ? ext.paletteHex : null,
            alphas:      ext?.alphas || null,
            mask:        typeof ext?.mask === 'string' ? ext.mask : '',
        };
    }

    function splatColorLayer(opt = {}) {
        if (!mGLCtx?.gl || !mMainBuffer) return false;
        const gl = mGLCtx.gl;
        const rawPt = Array.isArray(opt.point) ? opt.point : [0, 0];
        const radius = Math.max(0.01, Number(opt.radius) || 0.08);
        const strength = Math.max(0, Math.min(1, Number(opt.strength) ?? 0.9));
        const erase = !!opt.eraseMode;
        const paintU = opt.paintU !== false;
        const paintV = opt.paintV !== false;
        const targetU = Math.max(-8, Math.min(8, Number.isFinite(opt.targetU) ? opt.targetU : 1.4));
        const targetV = Math.max(-24, Math.min(24, Number.isFinite(opt.targetV) ? opt.targetV : 0.8));
        const useSym = opt.symmetry !== false;

        if (isSignedZ2Active() && mSignedBuffer) {
            const progZ = VDP_programs.getProgram(gl, 'vdpSplatSignedZ2');
            if (!progZ) return false;
            const cs = mColorSym;
            const screenClass = ((opt.layerIndex ?? mActiveClass) % 2 + 2) % 2;
            const unswapped = swapHome(screenClass, cs.placement || 0);
            const stamps = [];
            if (useSym && mGroup && Array.isArray(cs.sidePerms) && cs.sidePerms.length > 0) {
                const folded = foldPointWithFrameAndPerm(mGroup, rawPt, cs.sidePerms, false);
                if (!folded.inDomain) return false;
                const homeClass = (folded.invPerm && folded.invPerm.length === 2)
                    ? folded.invPerm[unswapped] : unswapped;
                const sgn = homeClass === 0 ? 1 : -1;
                stamps.push({ pt: folded.pnt, u: sgn * targetU, v: sgn * targetV });
                const dirTrs = (typeof mGroup.getTransforms === 'function') ? mGroup.getTransforms() : [];
                for (let g = 0; g < dirTrs.length && g < cs.sidePerms.length; g++) {
                    const nb = transformWithFrame(dirTrs[g], folded.pnt);
                    if (Math.abs(nb.pnt[0]) <= 1.25 && Math.abs(nb.pnt[1]) <= 1.25) {
                        const nbClass = cs.sidePerms[g][homeClass];
                        const nbSgn = nbClass === 0 ? 1 : -1;
                        stamps.push({ pt: nb.pnt, u: nbSgn * targetU, v: nbSgn * targetV });
                    }
                }
            } else {
                const sgn = unswapped === 0 ? 1 : -1;
                stamps.push({ pt: rawPt, u: sgn * targetU, v: sgn * targetV });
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
                    uTargetU:      st.u,
                    uTargetV:      st.v,
                    uPaintU:       paintU,
                    uPaintV:       paintV,
                    uErase:        erase,
                });
                progZ.blit(mSignedBuffer.write);
                mSignedBuffer.swap();
            }
            mPendingAux = null;
            applySymmetry('signed', { silent: true });
            syncPreviewBuffer();
            return true;
        }

        if (!isColorSymActive() || !mOscLayers) {
            const progS = VDP_programs.getProgram(gl, 'vdpSplatScalar');
            if (!progS) return false;
            const pts = [];
            if (useSym && mGroup) {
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
                    uSource:   mMainBuffer.read,
                    uPoint:    pt,
                    uRadius:   radius,
                    uStrength: strength,
                    uTargetU:  targetU,
                    uTargetV:  targetV,
                    uPaintU:   paintU,
                    uPaintV:   paintV,
                    uErase:    erase,
                });
                progS.blit(mMainBuffer.write);
                mMainBuffer.swap();
            }
            applySymmetry('scalar', { silent: true });
            return true;
        }

        const prog = VDP_programs.getProgram(gl, 'vdpSplatLayer');
        if (!prog) return false;

        const cs = mColorSym;
        const n = cs.n;
        const exclusive = opt.exclusive !== false;
        const screenColor = ((opt.layerIndex ?? mActiveClass) % n + n) % n;
        const unswapped = swapHome(screenColor, cs.placement || 0);

        const stamps = [];
        if (useSym && mGroup && Array.isArray(cs.sidePerms) && cs.sidePerms.length > 0) {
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
        gl.viewport(0, 0, mOscLayers.width, mOscLayers.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);
        for (const st of stamps) {
            for (let s = 0; s < mOscLayers.sliceCount; s++) {
                prog.setUniforms({
                    uOscLayers:   mOscLayers.readTex,
                    uSliceIndex:  s,
                    uLayerCount:  mOscLayers.layerCount,
                    uTargetLayer: st.layer,
                    uPoint:       st.pt,
                    uRadius:      radius,
                    uStrength:    strength,
                    uTargetU:     targetU,
                    uTargetV:     targetV,
                    uPaintU:      paintU,
                    uPaintV:      paintV,
                    uExclusive:   exclusive,
                    uErase:       erase,
                });
                prog.blit(mOscLayers.writeFBOs[s]);
            }
            mOscLayers.swap();
        }

        if (mPendingAux && mPendingAux.layerCount === mOscLayers.layerCount) mPendingAux = null;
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
        if (!mOscLayers || !isColorSymActive()) {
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
        for (let s = 0; s < mOscLayers.sliceCount; s++) {
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mOscLayers.readFBOs[s].fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mOscLayers.writeFBOs[s].fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        syncPreviewBuffer();
        return true;
    }

    function sampleColorLayersAt(simPnt) {
        if (!mGLCtx?.gl || !simPnt || typeof mGLCtx.gl.readPixels !== 'function') return null;
        const gl = mGLCtx.gl;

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
            const px = Math.max(0, Math.min(mSignedBuffer.width - 1, Math.floor((0.5 * pt[0] + 0.5) * mSignedBuffer.width)));
            const py = Math.max(0, Math.min(mSignedBuffer.height - 1, Math.floor((0.5 * pt[1] + 0.5) * mSignedBuffer.height)));
            const pix = new Float32Array(4);
            gl.bindFramebuffer(gl.FRAMEBUFFER, mSignedBuffer.read.fbo);
            gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, pix);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const u = sgn * pix[0];
            const v = sgn * pix[1];
            return {
                mode:    'signed-z2',
                u,
                v,
                amp:     Math.hypot(u, v),
                classes: [{ u, v, amp: Math.hypot(u, v) }],
            };
        }

        if (isColorSymActive() && mOscLayers) {
            const cs = mColorSym;
            let pt = [simPnt[0], simPnt[1]];
            let perm = null;
            if (mGroup && Array.isArray(cs.sidePerms) && cs.sidePerms.length > 0) {
                const folded = foldPointWithFrameAndPerm(mGroup, pt, cs.sidePerms, false);
                if (!folded.inDomain) return null;
                pt = folded.pnt;
                perm = folded.perm;
            }
            const px = Math.max(0, Math.min(mOscLayers.width - 1, Math.floor((0.5 * pt[0] + 0.5) * mOscLayers.width)));
            const py = Math.max(0, Math.min(mOscLayers.height - 1, Math.floor((0.5 * pt[1] + 0.5) * mOscLayers.height)));
            const pix = new Float32Array(4);
            const n = mOscLayers.layerCount;
            const classes = new Array(n);
            for (let s = 0; s < mOscLayers.sliceCount; s++) {
                gl.bindFramebuffer(gl.FRAMEBUFFER, mOscLayers.readFBOs[s].fbo);
                gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, pix);
                const k0 = s * 2;
                if (k0 < n)     classes[k0]     = { u: pix[0], v: pix[1], amp: Math.hypot(pix[0], pix[1]) };
                if (k0 + 1 < n) classes[k0 + 1] = { u: pix[2], v: pix[3], amp: Math.hypot(pix[2], pix[3]) };
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const screenClasses = new Array(n);
            for (let j = 0; j < n; j++) {
                const sc = perm ? swapHome(perm[j], cs.placement || 0) : swapHome(j, cs.placement || 0);
                screenClasses[sc] = classes[j];
            }
            return {
                mode:    'subgroup',
                classes: screenClasses,
            };
        }

        return null;
    }

    // ── Deterministic simulation time `t` ────────────────────────────────────

    function getSimTime() {
        return Number.isFinite(mSimTime) ? mSimTime : 0.0;
    }

    function setSimTime(t) {
        mSimTime = Number.isFinite(Number(t)) ? Number(t) : 0.0;
    }

    function advanceSimTime(dt) {
        const d = Number(dt);
        if (Number.isFinite(d)) mSimTime = getSimTime() + d;
    }

    function resetSimTime() {
        mSimTime = 0.0;
    }

    // ── Undo/Redo Snapshots & Binary Save/Load ───────────────────────────────

    function captureAuxSnapshot() {
        if (isSignedZ2Active() && mSignedBuffer) {
            const uData = readSignedFloat();
            return {
                mode:    'signed-z2',
                simTime: getSimTime(),
                width:   mSignedBuffer.width,
                height:  mSignedBuffer.height,
                uData,
            };
        }
        if (isColorSymActive() && mOscLayers) {
            const uData = readLayersFloat();
            return {
                mode:       'subgroup',
                simTime:    getSimTime(),
                width:      mOscLayers.width,
                height:     mOscLayers.height,
                layerCount: mOscLayers.layerCount,
                uData,
            };
        }
        return {
            mode:    'off',
            simTime: getSimTime(),
        };
    }

    function restoreAuxSnapshot(snap) {
        if (!snap) return;
        if (Number.isFinite(Number(snap.simTime))) setSimTime(snap.simTime);
        if (!snap.uData) return;
        if (snap.mode === 'signed-z2' && isSignedZ2Active()) {
            writeSignedFloat(snap.uData, snap.width, snap.height);
        } else if (snap.mode === 'subgroup' && isColorSymActive()) {
            if (snap.layerCount !== mColorSym.n) {
                uploadLayersResized(snap.uData, snap.width, snap.height, snap.layerCount, mColorSym.n);
            } else {
                writeLayersFloat(snap.uData, snap.width, snap.height, snap.layerCount);
            }
        }
    }

    function getAuxBufferData() {
        const base = {
            vdpState: {
                simTime: getSimTime(),
            },
        };
        if (isSignedZ2Active() && mSignedBuffer) {
            const { width, height } = mSignedBuffer;
            base.vdpSignedBuffer = {
                data: saveBufferData({
                    name:          'VdPDuffing.vdpSignedBuffer',
                    width,
                    height,
                    components:    4,
                    useBinary:     true,
                    readData:      readSignedFloat,
                    getLegacyData: () => fa2str(readSignedFloat()),
                }),
            };
            return base;
        }
        if (isColorSymActive() && mOscLayers) {
            if (mOscLayers.layerCount !== mColorSym.n) {
                console.warn(`VdPDuffingContext: refusing to serialize mismatched vdpOscLayers (buffer=${mOscLayers.layerCount}, active=${mColorSym.n}).`);
                return base;
            }
            const { width, height, sliceCount, layerCount } = mOscLayers;
            base.vdpOscLayers = {
                layerCount,
                sliceCount,
                data: saveBufferData({
                    name:          'VdPDuffing.vdpOscLayers',
                    width,
                    height:        height * sliceCount,
                    components:    4,
                    useBinary:     true,
                    readData:      readLayersFloat,
                    getLegacyData: () => fa2str(readLayersFloat()),
                }),
            };
            return base;
        }
        return base;
    }

    function setAuxBufferData(aux) {
        if (!aux) return;
        if (aux.vdpState && Number.isFinite(Number(aux.vdpState.simTime))) {
            setSimTime(aux.vdpState.simTime);
        }
        if (aux.vdpSignedBuffer?.data) {
            loadBufferData(aux.vdpSignedBuffer.data, {
                name: 'VdPDuffing.vdpSignedBuffer',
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
        if (aux.vdpOscLayers?.data) {
            const info = aux.vdpOscLayers;
            const layerCount = info.layerCount | 0;
            const sliceCount = Math.max(1, info.sliceCount | 0);
            if (layerCount < 2) return;
            const applyLoaded = (fa, width, h) => {
                const exactNow = !!(mGLCtx?.gl && isColorSymActive() && mColorSym.n === layerCount);
                const adaptNow = !!(mGLCtx?.gl && isColorSymActive() && !isLoading());
                if (!exactNow && !adaptNow) {
                    mPendingAux = { mode: 'subgroup', uFa: new Float32Array(fa), width, height: h, layerCount };
                    return;
                }
                if (isLoading()) {
                    mPendingAux = { mode: 'subgroup', uFa: new Float32Array(fa), width, height: h, layerCount };
                } else {
                    mPendingAux = null;
                }
                if (exactNow) {
                    writeLayersFloat(fa, width, h, layerCount);
                } else {
                    console.warn(`VdPDuffingContext: saved vdpOscLayers has layerCount=${layerCount}, active subgroup expects ${mColorSym.n}; adapting layers and re-symmetrizing.`);
                    uploadLayersResized(fa, width, h, layerCount, mColorSym.n);
                    applySymmetry('layers', { silent: true });
                    syncPreviewBuffer();
                }
            };
            loadBufferData(info.data, {
                name: 'VdPDuffing.vdpOscLayers',
                writeData: (fa, width, height) => {
                    applyLoaded(fa, width, Math.floor(height / sliceCount));
                },
                writeLegacy: (d) => {
                    applyLoaded(str2fa(d.buffer), d.width, Math.floor(d.height / sliceCount));
                },
            });
        }
    }

    // ── PatternData & Rendering Descriptors ──────────────────────────────────

    function getComplexColorLayers() {
        if (mPendingAux) flushPendingAux();
        if (isSignedZ2Active() && mSignedBuffer) {
            const cs = mColorSym;
            const st = resolveColorStyle();
            return {
                mode:             'phase-twist',
                texture:          mSignedBuffer.read,
                channelOffset:    0, // (.r = u, .g = v) -> (u, v) -> (-u, -v) shifts phase by pi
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
        if (isColorSymActive() && mOscLayers) {
            const cs = mColorSym;
            const st = resolveColorStyle();
            return {
                mode:             'subgroup',
                texture:          mOscLayers.readTex,
                n:                cs.n,
                generatorPerms:   cs.generatorPerms,
                sidePerms:        cs.sidePerms,
                placement:        cs.placement,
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
        return null;
    }

    function getFieldSpecs(mainBuffer) {
        const primary = mainBuffer || mMainBuffer;
        const fields = [];
        const cpx = getComplexColorLayers();
        if (cpx) {
            const spec = fieldSpecFromComplexLayers(cpx, isSignedZ2Active() ? 'vdp_signed_z2' : 'uv_layers');
            if (spec) {
                spec.label = isSignedZ2Active()
                    ? 'Signed Z_2 (u, v) ↔ (-u, -v)'
                    : `Oscillator Pairs (${cpx.n})`;
                spec.styleHint = { ...(spec.styleHint || {}), source: 'layer' };
                fields.push(spec);
            }
        }
        if (primary) {
            fields.push(fieldSpecFromBufferComponent('vdp', primary, {
                label: isColorSymActive()
                    ? 'Oscillators (max u, rms)'
                    : (isSignedZ2Active() ? 'Signed Z_2 (u, |u,v|)' : 'Oscillator (u, v)'),
                kind:          'scalar',
                channels:      [0, 1],
                channelLabels: isColorSymActive()
                    ? ['max u', 'rms']
                    : (isSignedZ2Active() ? ['u', '|u,v|'] : ['u', 'v']),
                domain:        'signed',
                defaultRange:  [-2.2, 2.2],
            }));
        }
        if (isColorSymActive() && mDiagBuffer) {
            fields.push(fieldSpecFromBufferComponent('diagnostics', mDiagView, {
                label:         'Diagnostics (spread, rms)',
                kind:          'scalar',
                channels:      [0, 1],
                channelLabels: ['spread', 'rms'],
                domain:        'unit_01',
                defaultRange:  [0, 2.0],
            }));
        }
        return fields;
    }

    function getPatternData(mainBuffer) {
        const primary = mainBuffer || mMainBuffer;
        const components = [{ name: 'vdp', buffer: primary }];
        if (isColorSymActive() && mDiagBuffer) {
            components.push({ name: 'diagnostics', buffer: mDiagView });
        }
        return makeMultiComponentPatternData({
            components,
            getComplexColorLayers,
            getFields: () => getFieldSpecs(primary),
        });
    }

    function getComponentTree() {
        return [
            { id: 'vdp', kind: 'buffer', children: [] },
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
        resetSimTime();
    }

    function dispose(gl) {
        const g = gl || mGLCtx?.gl;
        if (!g) return;
        disposeOscLayers(g);
        disposeAuxLayers(g);
        disposeSignedBuffer(g);
        disposeScalarMid(g);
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
        getScalarMidBuffer,
        getDiagnosticsBuffer:  () => (isColorSymActive() && mDiagBuffer ? mDiagView : null),
        getSimTime,
        setSimTime,
        advanceSimTime,
        resetSimTime,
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
        getComplexColorLayers,
        getFieldSpecs,
        getPatternData,
        getComponentTree,
        dispose,
    };
}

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
