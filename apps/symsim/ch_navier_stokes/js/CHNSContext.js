/**
 * CHNSContext.js
 *
 * Shared multi-buffer simulation context for Cahn-Hilliard–Navier-Stokes
 * (Proposal #8): combines a shared G-symmetric incompressible orbifold fluid
 * solver (velocity, curl, divergence, pressure at simResolution) with N
 * mass-conserving phase concentrations c_0..c_{N-1} packed 4-per-slice in a
 * TEXTURE_2D_ARRAY (plus ephemeral mu scratch & MRT Fold LUT).
 *
 * Zero TEXTURE_2D_ARRAY overhead when color symmetry is OFF (`colorMode === 'off'`):
 *   - Primary buffer aliases PipelineManager's RG32F DoubleFBO holding the
 *     exact binary Cahn-Hilliard state (.r = c, .g = mu).
 */

import {
    createFBO,
    createDoubleFBO,
    makeMultiComponentPatternData,
    initFragments,
    CHNS_programs,
    chnsFragments,
    foldPointWithFrame,
    foldPointWithFrameAndPerm,
    transformWithFrame,
    pushforwardVector,
    resolveMetricParams,
    detectHalfPlaneModel,
    METRIC_KIND_KLEINIAN,
    buildKulkarniPinkallMetricField,
    isFoldBufferSupported,
    MAX_COLORS_COUNT,
    swapHome,
    fieldSpecFromFluidLayers,
    fieldSpecFromBufferComponent,
    SPLANE_PLANE,
    SPLANE_SPHERE,
    saveBufferData,
    loadBufferData,
    fa2str,
    str2fa,
} from './modules.js';

export const CHNS_SIM_RESOLUTIONS = ['64', '128', '256', '512'];
export const CHNS_SPLAT_SHAPES    = ['gauss', 'disk', 'ring'];
const SPLAT_SHAPE_ID = { gauss: 0, disk: 1, ring: 2 };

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

function parseSimRes(val, fallback = 256) {
    const n = parseInt(val, 10);
    return (Number.isFinite(n) && n >= 16 && n <= 2048) ? n : fallback;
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
 * Pure check: returns true iff every permutation p in `perms` is a pure cyclic
 * shift p[k] = (k + s_p) mod N (required for cyclic NRCH c_{k+1} - c_{k-1} to
 * commute identically with the color group). Returns false for N < 3 because
 * c_{k+1 mod 2} - c_{k-1 mod 2} === 0 identically.
 */
export function isCyclicShiftGroup(perms, n) {
    if (!Array.isArray(perms) || perms.length === 0 || !(n >= 3)) return false;
    for (let i = 0; i < perms.length; i++) {
        const p = perms[i];
        if (!Array.isArray(p) || p.length !== n) return false;
        const shift = ((p[0] | 0) % n + n) % n;
        for (let k = 0; k < n; k++) {
            if (p[k] !== ((k + shift) % n)) return false;
        }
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
                if (x * v[0] + y * v[1] - (v[3] || 0) > 1e-6) return false;
            } else if (sp.type === SPLANE_SPHERE) {
                const r = v[3];
                const sgn = r >= 0 ? 1 : -1;
                if (sgn * (Math.hypot(x - v[0], y - v[1]) - Math.abs(r)) > 1e-6) return false;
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
            if (hp && (hp.normal[0] * x + hp.normal[1] * y - hp.offset) <= 0.05) continue;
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

/**
 * Create a CHNSContext bound to PipelineManager's lifecycle API.
 */
export function createCHNSContext(api = {}, options = {}) {
    let mGLCtx         = null;
    let mMainBuffer    = null;
    let mGroup         = null;
    let mGroupTables   = null;
    let mSimResolution = parseSimRes(options.simResolution ?? 256, 256);
    let mUseHalf       = false;
    let mManualFilter  = false;

    // Shared G-symmetric incompressible fluid buffers
    let mVelocity     = null;
    let mVelocityInit = null;
    let mCurl         = null;
    let mDivergence   = null;
    let mPressure     = null;
    const mCurlView   = {
        get read()   { return mCurl; },
        get width()  { return mCurl ? mCurl.width : 0; },
        get height() { return mCurl ? mCurl.height : 0; },
    };

    // Multi-phase Cahn-Hilliard state & lazy GPU resources
    let mColorSym      = null;
    let mGetColorStyle = api.getColorStyle || null;
    let mSpeciesLayers = null;
    let mMuLayers      = null;
    let mDiagBuffer    = null;
    const mDiagView    = {
        get read()   { return mDiagBuffer; },
        get width()  { return mDiagBuffer ? mDiagBuffer.width : 0; },
        get height() { return mDiagBuffer ? mDiagBuffer.height : 0; },
    };
    let mActiveClass   = 0;
    let mOnClassChange = null;
    let mDomainBounds  = { center: [0, 0], radius: 0.45 };

    // Static simulation-grid MRT Fold LUT (RGBA32F geom + RGBA32UI invPerm)
    let mFoldLut        = null;
    let mFoldLutKey     = '';
    let mLutSupported   = null;
    let mDummyUintTex   = null;
    let mDummyMetricTex = null;
    let mKleinianTex    = null;
    let mKleinianKey    = '';
    let mGroupVersion   = 0;
    let mPendingLayers  = null;
    let mPendingVel     = null;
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
        const hasHalf = !!(gl.RGBA16F && gl.RG16F && gl.R16F && gl.HALF_FLOAT);
        mUseHalf = !extLinear && hasHalf;
        mManualFilter = !extLinear && !hasHalf;
        return {
            rgbaInt: mUseHalf ? gl.RGBA16F : gl.RGBA32F,
            rgInt:   mUseHalf ? gl.RG16F   : gl.RG32F,
            rInt:    mUseHalf ? gl.R16F    : gl.R32F,
            type:    mUseHalf ? gl.HALF_FLOAT : gl.FLOAT,
            filter:  mManualFilter ? gl.NEAREST : gl.LINEAR,
        };
    }

    function clearSingle(fbo, rgba = [0, 0, 0, 0]) {
        if (!mGLCtx?.gl || !fbo) return;
        const gl = mGLCtx.gl;
        gl.disable(gl.BLEND);
        gl.clearColor(rgba[0], rgba[1], rgba[2], rgba[3]);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbo.fbo);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    }

    function clearDouble(dbl, rgba = [0, 0, 0, 0]) {
        if (!dbl) return;
        clearSingle(dbl.read, rgba);
        clearSingle(dbl.write, rgba);
    }

    // ── Conformal Metric Texture ──────────────────────────────────────────────

    function getDummyMetricTex() {
        if (!mGLCtx?.gl) return null;
        if (!mDummyMetricTex) {
            const gl = mGLCtx.gl;
            const { rgbaInt, type, filter } = resolveFloatFormats(mGLCtx);
            const data = mUseHalf
                ? float32ToFloat16Array(new Float32Array([1, 1, 0, 1]))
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
        if (!mGLCtx?.gl) return null;
        const mp = mMetricParams;
        if (!mp || mp.kind !== METRIC_KIND_KLEINIAN || !mGroup) return getDummyMetricTex();
        const safeScale = (Number.isFinite(mp.gain) && mp.gain > 1e-4)
            ? mp.gain
            : (1.0 / Math.max(mp.radius || 1.0, 1e-4));
        const minMu = mp.minMu ?? 0.05;
        const kpSize = Math.max(64, Math.min(256, (mp.kpSize | 0) || 128));
        const key = `g${mGroupVersion}|${kpSize}|${safeScale.toFixed(4)}|${minMu.toFixed(4)}`;
        if (mKleinianTex && mKleinianKey === key) return mKleinianTex;

        const field = buildKulkarniPinkallMetricField(mGroup, { size: kpSize, metricScale: safeScale, minMu });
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
        gl.texImage2D(gl.TEXTURE_2D, 0, fmt.rgbaInt, field.width, field.height, 0, gl.RGBA, fmt.type, payload);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        mKleinianKey = key;
        return mKleinianTex;
    }

    function metricUniforms(mpOverride = null) {
        const mp = mpOverride || mMetricParams || resolveMetricParams(mGroup, 'auto', 1.0);
        const metricTex = getMetricTexture();
        return {
            uMetricKind:   mp.kind,
            uMetricCenter: mp.center,
            uMetricNormal: mp.normal || [0, 1],
            uMetricOffset: mp.offset || 0,
            uMetricRadius: mp.radius,
            uMetricGain:   mp.gain ?? 1.0,
            uMetricMinMu:  mp.minMu,
            uManualFilter: mManualFilter,
            ...(metricTex ? { uMetricTex: metricTex } : {}),
        };
    }

    function setMetricParams(mp) {
        const next = mp || resolveMetricParams(mGroup, 'auto', 1.0);
        const key = `${next.kind}:${(next.center || [0, 0]).join(',')}:${(next.normal || [0, 1]).join(',')}:${next.offset || 0}:${next.radius}:${next.gain ?? 1}:${next.minMu}`;
        if (key !== mMetricKey) {
            mMetricParams = next;
            mMetricKey = key;
            invalidateFoldLut();
        }
    }

    // ── Fluid Buffer Allocation ───────────────────────────────────────────────

    function allocateSimBuffers(size) {
        if (!mGLCtx?.gl) return;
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
    }

    function ensureVelocityInitBuffer() {
        if (!mGLCtx?.gl || !mVelocity) return null;
        if (mVelocityInit && mVelocityInit.width === mVelocity.width && mVelocityInit.height === mVelocity.height) {
            return mVelocityInit;
        }
        const gl = mGLCtx.gl;
        disposeFBO(gl, mVelocityInit);
        const { rgInt, type } = resolveFloatFormats(mGLCtx);
        mVelocityInit = createFBO(gl, mVelocity.width, mVelocity.height, rgInt, gl.RG, type, gl.NEAREST);
        return mVelocityInit;
    }

    function clearVelocity() {
        clearDouble(mVelocity, [0, 0, 0, 0]);
        clearSingle(mCurl, [0, 0, 0, 0]);
        clearSingle(mDivergence, [0, 0, 0, 0]);
    }

    function clearPressure() {
        clearDouble(mPressure, [0, 0, 0, 0]);
    }

    function setSimResolution(size) {
        const next = parseSimRes(size, 256);
        if (next === mSimResolution && mVelocity && mVelocity.width === next) return false;
        mSimResolution = next;
        if (mGLCtx) {
            allocateSimBuffers(next);
            api.notifyImageChanged?.();
        }
        return true;
    }

    // ── Packed TEXTURE_2D_ARRAY Management (Phases + Ephemeral mu) ───────────

    function createArraySide(gl, width, height, sliceCount, fmt) {
        gl.activeTexture(gl.TEXTURE0);
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, fmt.filter);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, fmt.filter);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, fmt.rgbaInt, width, height, sliceCount, 0, gl.RGBA, fmt.type, null);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);

        const fbos = [];
        for (let s = 0; s < sliceCount; s++) {
            const fbo = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, s);
            fbos.push({ fbo, width, height, slice: s });
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return { tex, fbos };
    }

    function disposeArrayBundle(gl, bundle) {
        if (!gl || !bundle) return;
        try {
            if (bundle.readTex  && gl.deleteTexture)     gl.deleteTexture(bundle.readTex);
            if (bundle.writeTex && gl.deleteTexture)     gl.deleteTexture(bundle.writeTex);
            for (const f of (bundle.readFBOs  || [])) if (f?.fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(f.fbo);
            for (const f of (bundle.writeFBOs || [])) if (f?.fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(f.fbo);
        } catch (_) { /* ignore */ }
    }

    function disposeSpeciesLayers(gl) {
        disposeArrayBundle(gl || mGLCtx?.gl, mSpeciesLayers);
        mSpeciesLayers = null;
    }

    function disposeMuLayers(gl) {
        disposeArrayBundle(gl || mGLCtx?.gl, mMuLayers);
        mMuLayers = null;
    }

    function disposeDiagnostics(gl) {
        disposeFBO(gl || mGLCtx?.gl, mDiagBuffer);
        mDiagBuffer = null;
    }

    function allocateArrayBundle(width, height, layerCount) {
        const gl = mGLCtx.gl;
        const fmt = resolveFloatFormats(mGLCtx);
        const n = Math.max(2, Math.min(MAX_COLORS_COUNT, layerCount | 0));
        const sliceCount = Math.max(1, Math.ceil(n / 4));
        const sideA = createArraySide(gl, width, height, sliceCount, fmt);
        const sideB = createArraySide(gl, width, height, sliceCount, fmt);
        const bundle = {
            readTex:        sideA.tex,
            writeTex:       sideB.tex,
            readFBOs:       sideA.fbos,
            writeFBOs:      sideB.fbos,
            width,
            height,
            layerCount:     n,
            sliceCount,
            internalFormat: fmt.rgbaInt,
            type:           fmt.type,
            swap() {
                const t = this.readTex;  this.readTex  = this.writeTex;  this.writeTex  = t;
                const f = this.readFBOs; this.readFBOs = this.writeFBOs; this.writeFBOs = f;
            },
        };
        gl.disable(gl.BLEND);
        gl.clearColor(0, 0, 0, 0);
        for (let s = 0; s < sliceCount; s++) {
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, bundle.readFBOs[s].fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, bundle.writeFBOs[s].fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        return bundle;
    }

    function allocateLayers(width, height, layerCount, { preserve = true } = {}) {
        if (!mGLCtx?.gl) return null;
        const gl = mGLCtx.gl;
        const n = Math.max(2, Math.min(MAX_COLORS_COUNT, layerCount | 0));
        const sliceCount = Math.max(1, Math.ceil(n / 4));

        if (mSpeciesLayers && mSpeciesLayers.width === width && mSpeciesLayers.height === height
            && mSpeciesLayers.layerCount === n && mSpeciesLayers.sliceCount === sliceCount) {
            return mSpeciesLayers;
        }

        let prevData = null;
        let prevN = 0;
        let prevSlices = 0;
        if (preserve && mSpeciesLayers && mSpeciesLayers.width === width && mSpeciesLayers.height === height) {
            prevData = readLayersFloat();
            prevN = mSpeciesLayers.layerCount;
            prevSlices = mSpeciesLayers.sliceCount;
        }

        disposeSpeciesLayers(gl);
        disposeMuLayers(gl);
        mSpeciesLayers = allocateArrayBundle(width, height, n);
        mMuLayers = allocateArrayBundle(width, height, n);

        const fmt = resolveFloatFormats(mGLCtx);
        if (!mDiagBuffer || mDiagBuffer.width !== width || mDiagBuffer.height !== height) {
            disposeDiagnostics(gl);
            mDiagBuffer = createFBO(gl, width, height, fmt.rgInt, gl.RG, fmt.type, fmt.filter);
        }

        if (prevData && prevSlices > 0) {
            const pixCount = width * height;
            const sliceLen = pixCount * 4;
            const keepN = Math.min(prevN, n);
            const copySlices = Math.min(prevSlices, sliceCount, Math.ceil(keepN / 4));
            const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            for (let s = 0; s < copySlices; s++) {
                const sub = new Float32Array(prevData.subarray(s * sliceLen, (s + 1) * sliceLen));
                const validCh = Math.min(4, keepN - s * 4);
                if (validCh < 4) {
                    for (let i = 0; i < pixCount; i++) {
                        for (let ch = validCh; ch < 4; ch++) sub[i * 4 + ch] = 0;
                    }
                }
                const payload = (mSpeciesLayers.type === gl.FLOAT) ? sub : float32ToFloat16Array(sub);
                for (const tex of [mSpeciesLayers.readTex, mSpeciesLayers.writeTex]) {
                    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
                    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, s, width, height, 1, gl.RGBA, mSpeciesLayers.type, payload);
                }
            }
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        }

        return mSpeciesLayers;
    }

    function clearColorLayers() {
        if (!mGLCtx?.gl || !mSpeciesLayers) return;
        const gl = mGLCtx.gl;
        gl.disable(gl.BLEND);
        gl.clearColor(0, 0, 0, 0);
        for (const bundle of [mSpeciesLayers, mMuLayers]) {
            if (!bundle) continue;
            for (let s = 0; s < bundle.sliceCount; s++) {
                gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, bundle.readFBOs[s].fbo);
                gl.clear(gl.COLOR_BUFFER_BIT);
                gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, bundle.writeFBOs[s].fbo);
                gl.clear(gl.COLOR_BUFFER_BIT);
            }
        }
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        if (mMainBuffer) clearDouble(mMainBuffer, [0, 0, 0, 1]);
    }

    function clearPhase() {
        if (isColorSymActive()) {
            clearColorLayers();
        } else {
            clearDouble(mMainBuffer, [0, 0, 0, 1]);
        }
    }

    function clearAll() {
        clearPhase();
        clearVelocity();
        clearPressure();
    }

    // ── Static Simulation-Grid MRT Fold LUT ──────────────────────────────────

    function disposeFoldLut(gl) {
        const g = gl || mGLCtx?.gl;
        if (!mFoldLut || !g) { mFoldLut = null; mFoldLutKey = ''; return; }
        try {
            if (mFoldLut.geomTex && g.deleteTexture) g.deleteTexture(mFoldLut.geomTex);
            if (mFoldLut.permTex && g.deleteTexture) g.deleteTexture(mFoldLut.permTex);
            if (mFoldLut.fbo && g.deleteFramebuffer) g.deleteFramebuffer(mFoldLut.fbo);
        } catch (_) { /* ignore */ }
        mFoldLut = null;
        mFoldLutKey = '';
    }

    function invalidateFoldLut() {
        mFoldLutKey = '';
    }

    function getDummyUintTex() {
        if (!mGLCtx?.gl) return null;
        if (!mDummyUintTex) {
            const gl = mGLCtx.gl;
            const t = gl.createTexture();
            gl.activeTexture(gl.TEXTURE0);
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

    function ensureFoldLut({ groupDataSampler, permUni, iterations, groupKey, permKey }) {
        if (!mGLCtx?.gl || !mSpeciesLayers || !groupDataSampler || !permUni) return null;
        const gl = mGLCtx.gl;
        if (mLutSupported === null) {
            mLutSupported = !!(isFoldBufferSupported(gl) && typeof gl.drawBuffers === 'function' && gl.RGBA32UI);
        }
        if (!mLutSupported) return null;

        const w = mSpeciesLayers.width;
        const h = mSpeciesLayers.height;
        const key = `${w}x${h}|${iterations}|${groupKey}|${permKey}|${mMetricKey}`;
        if (mFoldLut && mFoldLut.width === w && mFoldLut.height === h && mFoldLutKey === key) {
            return mFoldLut;
        }

        const prog = CHNS_programs.getProgram(gl, 'chnsFoldLut');
        if (!prog) return null;

        if (!mFoldLut || mFoldLut.width !== w || mFoldLut.height !== h) {
            disposeFoldLut(gl);
            gl.activeTexture(gl.TEXTURE0);
            const geomTex = gl.createTexture();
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
            const complete = (typeof gl.checkFramebufferStatus !== 'function')
                || gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            if (!complete) {
                try { gl.deleteTexture(geomTex); gl.deleteTexture(permTex); gl.deleteFramebuffer(fbo); } catch (_) { /* ignore */ }
                mLutSupported = false;
                return null;
            }
            mFoldLut = { fbo, geomTex, permTex, width: w, height: h };
        }

        gl.disable(gl.BLEND);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mFoldLut.fbo);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
        gl.viewport(0, 0, w, h);
        prog.bind();
        prog.setUniforms({
            ...WORLD_QUAD_UNI,
            u_aspect:         h / w,
            uGroupData:       groupDataSampler,
            uPermData:        permUni.uPermData,
            uPermSize:        permUni.uPermSize,
            uAnchorPerm:      permUni.uAnchorPerm,
            uFastPermEnabled: !!(permUni.uFastPermEnabled && permUni.uFastPermData),
            uFastPermData:    permUni.uFastPermData || getDummyUintTex(),
            uIterations:      iterations | 0,
            uLutTexel:        [1.0 / w, 1.0 / h],
            uNoFastFold:      false,
            ...metricUniforms(),
        });
        prog.blit({ fbo: mFoldLut.fbo, width: w, height: h });
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mFoldLut.fbo);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        mFoldLutKey = key;
        return mFoldLut;
    }

    // ── Lifecycle Hooks Called by PipelineManager ────────────────────────────

    function init(glCtx, mainBuffer) {
        mGLCtx = glCtx;
        mMainBuffer = mainBuffer;
        initFragments(chnsFragments);
        resolveFloatFormats(glCtx);
        allocateSimBuffers(mSimResolution);
        if (mColorSym?.active && mainBuffer) {
            allocateLayers(mainBuffer.width, mainBuffer.height, mColorSym.n, { preserve: false });
        }
        if (mPendingLayers) {
            const p = mPendingLayers;
            mPendingLayers = null;
            applyPendingLayers(p);
        }
        if (mPendingVel) {
            const p = mPendingVel;
            mPendingVel = null;
            writeVelocityFloat(p.data, p.width, p.height);
        }
    }

    function onResize(mainBuffer) {
        mMainBuffer = mainBuffer;
        if (mColorSym?.active && mainBuffer && mGLCtx?.gl) {
            allocateLayers(mainBuffer.width, mainBuffer.height, mColorSym.n, { preserve: true });
            invalidateFoldLut();
        }
    }

    function resamplePose({ map, newSize, runResample }) {
        if (!mGLCtx?.gl || typeof runResample !== 'function') return;
        const gl = mGLCtx.gl;
        const fmt = resolveFloatFormats(mGLCtx);

        if (mVelocity) {
            const vw = mVelocity.width, vh = mVelocity.height;
            const dstVel = createDoubleFBO(gl, vw, vh, fmt.rgInt, gl.RG, fmt.type, fmt.filter);
            runResample({ source: mVelocity.read, target: dstVel.read,  width: vw, height: vh, map, hasGroup: false, isVector: true });
            runResample({ source: mVelocity.read, target: dstVel.write, width: vw, height: vh, map, hasGroup: false, isVector: true });
            disposeDoubleFBO(gl, mVelocity);
            mVelocity = dstVel;
            clearPressure();
            clearSingle(mCurl, [0, 0, 0, 0]);
            clearSingle(mDivergence, [0, 0, 0, 0]);
        }

        if (isColorSymActive() && mSpeciesLayers) {
            const src = mSpeciesLayers;
            const next = allocateArrayBundle(newSize, newSize, src.layerCount);
            for (let s = 0; s < src.sliceCount; s++) {
                runResample({ source: src.readTex, isArray: true, srcLayer: s, target: next.readFBOs[s],  width: newSize, height: newSize, map, hasGroup: false, isVector: false });
                runResample({ source: src.readTex, isArray: true, srcLayer: s, target: next.writeFBOs[s], width: newSize, height: newSize, map, hasGroup: false, isVector: false });
            }
            disposeSpeciesLayers(gl);
            disposeMuLayers(gl);
            mSpeciesLayers = next;
            mMuLayers = allocateArrayBundle(newSize, newSize, src.layerCount);
            disposeDiagnostics(gl);
            mDiagBuffer = createFBO(gl, newSize, newSize, fmt.rgInt, gl.RG, fmt.type, fmt.filter);
            invalidateFoldLut();
            syncPreviewBuffer();
        }
    }

    function setGroup(group) {
        mGroup = group;
        mGroupVersion++;
        mKleinianKey = '';
        mDomainBounds = estimateDomainBounds(group);
        invalidateFoldLut();
    }

    function setGroupTables(tables) {
        mGroupTables = tables || null;
    }

    // ── Color Symmetry State ──────────────────────────────────────────────────

    function isColorSymActive() {
        return !!(mColorSym && mColorSym.active && mColorSym.n >= 2);
    }

    function getLayerCount() {
        return isColorSymActive() ? (mColorSym.n | 0) : 1;
    }

    function setColorSymState(desc) {
        const prevActive = isColorSymActive();
        const prevN      = prevActive ? (mColorSym.n | 0) : 1;
        const prevCosets = prevActive ? String(mColorSym.placedCosets || mColorSym.cosets || '') : '';

        const nextDesc   = (desc && desc.active && (desc.n | 0) >= 2) ? desc : null;
        mColorSym = nextDesc;

        const nextActive = isColorSymActive();
        const nextN      = nextActive ? (mColorSym.n | 0) : 1;
        const nextCosets = nextActive ? String(mColorSym.placedCosets || mColorSym.cosets || '') : '';

        if (nextActive && mGLCtx?.gl && mMainBuffer) {
            allocateLayers(mMainBuffer.width, mMainBuffer.height, nextN, { preserve: prevActive });
            if (mPendingLayers && mPendingLayers.layerCount === nextN) {
                const p = mPendingLayers;
                mPendingLayers = null;
                applyPendingLayers(p);
            }
            if (mActiveClass >= nextN) mActiveClass = 0;
        } else if (!nextActive) {
            disposeSpeciesLayers(mGLCtx?.gl);
            disposeMuLayers(mGLCtx?.gl);
            disposeDiagnostics(mGLCtx?.gl);
            disposeFoldLut(mGLCtx?.gl);
            mActiveClass = 0;
        }

        invalidateFoldLut();
        api.notifyToolUIChanged?.();

        return {
            activeChanged:     prevActive !== nextActive,
            layerCountChanged: prevN !== nextN,
            cosetsChanged:     prevCosets !== nextCosets,
        };
    }

    function resolveColorStyle() {
        const n = getLayerCount();
        const ext = (typeof mGetColorStyle === 'function') ? mGetColorStyle(n, mColorSym) : null;
        return {
            inks:       ext?.inks || 'mix',
            valueGain:  (Number.isFinite(Number(ext?.valueGain)) && Number(ext.valueGain) > 0) ? Number(ext.valueGain) : 1.0,
            paper:      Array.isArray(ext?.paper) ? ext.paper : [0.043, 0.059, 0.094, 1.0],
            colors:     Array.isArray(ext?.colors) ? ext.colors : null,
            paletteHex: Array.isArray(ext?.paletteHex) ? ext.paletteHex : null,
            alphas:     ext?.alphas || null,
            mask:       typeof ext?.mask === 'string' ? ext.mask : '',
        };
    }

    function syncPreviewBuffer() {
        if (!mGLCtx?.gl || !isColorSymActive() || !mSpeciesLayers || !mMainBuffer) return;
        const gl = mGLCtx.gl;
        const compProg = CHNS_programs.getProgram(gl, 'chnsPreviewComposite');
        if (compProg) {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, mMainBuffer.width, mMainBuffer.height);
            compProg.bind();
            compProg.setUniforms({
                ...UV_QUAD_UNI,
                u_aspect:     mMainBuffer.height / mMainBuffer.width,
                uPhaseLayers: mSpeciesLayers.readTex,
                uLayerCount:  mSpeciesLayers.layerCount,
                uSliceCount:  mSpeciesLayers.sliceCount,
            });
            compProg.blit(mMainBuffer.write);
            mMainBuffer.swap();
        }
        const diagProg = CHNS_programs.getProgram(gl, 'chnsDiagnostics');
        if (diagProg && mDiagBuffer) {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, mDiagBuffer.width, mDiagBuffer.height);
            diagProg.bind();
            diagProg.setUniforms({
                ...UV_QUAD_UNI,
                u_aspect:     mDiagBuffer.height / mDiagBuffer.width,
                uPhaseLayers: mSpeciesLayers.readTex,
                uLayerCount:  mSpeciesLayers.layerCount,
                uSliceCount:  mSpeciesLayers.sliceCount,
            });
            diagProg.blit(mDiagBuffer);
        }
    }

    function computeCurl(mpOverride = null) {
        if (!mGLCtx?.gl || !mVelocity || !mCurl) return;
        const gl = mGLCtx.gl;
        const prog = CHNS_programs.getProgram(gl, 'chnsCurl');
        if (!prog) return;
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mVelocity.width, mVelocity.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);
        prog.setUniforms(metricUniforms(mpOverride));
        prog.setUniforms({ uVelocity: mVelocity.read });
        prog.blit(mCurl);
    }

    // ── Interactive Orbifold Splat (Velocity Q^T + Phase Layer InvPerm) ──────

    function blitVelSplat(pA, pB, vel2, radius, shapeId, ringAspect) {
        if (!mGLCtx?.gl || !mVelocity) return;
        const gl = mGLCtx.gl;
        const prog = CHNS_programs.getProgram(gl, 'chnsSplat');
        if (!prog) return;
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mVelocity.width, mVelocity.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);
        prog.setUniforms({
            uSource:     mVelocity.read,
            uPointA:     pA,
            uPointB:     pB,
            uValue:      [vel2[0], vel2[1], 0, 0],
            uRadius:     radius,
            uRingAspect: ringAspect,
            uShape:      shapeId,
            uBlendMode:  0,
        });
        prog.blit(mVelocity.write);
        mVelocity.swap();
    }

    function blitPhaseLayerSplat(pA, pB, layerIdx, strength, brushVal, radius, exclusive, eraseMode) {
        if (!mGLCtx?.gl || !mSpeciesLayers) return;
        const gl = mGLCtx.gl;
        const prog = CHNS_programs.getProgram(gl, 'chnsSplatLayer');
        if (!prog) return;
        const n = mSpeciesLayers.layerCount;
        const target = ((layerIdx | 0) % n + n) % n;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mSpeciesLayers.width, mSpeciesLayers.height);
        prog.bind();
        prog.setUniforms({
            ...UV_QUAD_UNI,
            u_aspect:     mSpeciesLayers.height / mSpeciesLayers.width,
            uPhaseLayers: mSpeciesLayers.readTex,
            uLayerCount:  n,
            uTargetLayer: target,
            uPointA:      pA,
            uPointB:      pB,
            uRadius:      radius,
            uStrength:    strength,
            uBrushVal:    brushVal,
            uExclusive:   !!exclusive,
            uEraseMode:   !!eraseMode,
        });
        for (let s = 0; s < mSpeciesLayers.sliceCount; s++) {
            prog.setUniforms({ uSliceIndex: s });
            prog.blit(mSpeciesLayers.writeFBOs[s]);
        }
        mSpeciesLayers.swap();
    }

    function blitScalarPhaseSplat(pA, pB, strength, brushVal, radius, eraseMode) {
        if (!mGLCtx?.gl || !mMainBuffer) return;
        const gl = mGLCtx.gl;
        const prog = CHNS_programs.getProgram(gl, 'chnsSplatScalar');
        if (!prog) return;
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mMainBuffer.width, mMainBuffer.height);
        prog.bind();
        prog.setUniforms({
            ...UV_QUAD_UNI,
            u_aspect:   mMainBuffer.height / mMainBuffer.width,
            uSource:    mMainBuffer.read,
            uPointA:    pA,
            uPointB:    pB,
            uRadius:    radius,
            uStrength:  strength,
            uBrushVal:  brushVal,
            uEraseMode: !!eraseMode,
        });
        prog.blit(mMainBuffer.write);
        mMainBuffer.swap();
    }

    function splat(opt = {}) {
        if (!mGLCtx?.gl) return;
        const mode = opt.mode || 'both';
        const colorOn = isColorSymActive();
        const doVel = (mode === 'both' || mode === 'velocity') && !!mVelocity;
        const doPhase = (mode === 'both' || mode === 'phase') && (colorOn ? !!mSpeciesLayers : !!mMainBuffer);
        if (!doVel && !doPhase) return;

        const pA = opt.pointA || opt.point || [0, 0];
        const pB = opt.pointB || pA;
        const vx = opt.vx ?? 0;
        const vy = opt.vy ?? 0;
        const radius = Math.max(0.005, Number(opt.radius) || 0.06);
        const shapeId = SPLAT_SHAPE_ID[opt.shape] ?? 0;
        const ringAspect = opt.ringAspect ?? 0.5;
        const strength = Math.max(0, Math.min(1, Number.isFinite(Number(opt.strength)) ? Number(opt.strength) : 0.9));
        const brushVal = Math.max(0, Math.min(1, Number.isFinite(Number(opt.brushVal)) ? Number(opt.brushVal) : 1.0));
        const exclusive = !!opt.exclusive;
        const eraseMode = !!opt.eraseMode;
        const useSym = opt.symmetry !== false && !!mGroup;
        const wantApplySym = opt.applySym !== false;

        if (colorOn) {
            const cs = mColorSym;
            const n = cs.n;
            const pl = cs.placement | 0;
            const screenClass = ((opt.layerIndex ?? 0) % n + n) % n;
            const unswapped = swapHome(screenClass, pl);
            const sidePerms = cs.sidePerms || [];

            if (useSym) {
                const folded = foldPointWithFrameAndPerm(mGroup, pA, sidePerms, false, 80);
                const pA0 = folded.pnt;
                const pB0 = (pB === pA) ? pA0 : transformWithFrame(folded.refs, pB).pnt;
                const v0 = pushforwardVector(folded.Q, [vx, vy]);
                const homeLayer = (folded.invPerm && folded.invPerm.length === n)
                    ? folded.invPerm[unswapped]
                    : unswapped;

                if (doVel) blitVelSplat(pA0, pB0, v0, radius, shapeId, ringAspect);
                if (doPhase) blitPhaseLayerSplat(pA0, pB0, homeLayer, strength, brushVal, radius, exclusive, eraseMode);

                const directTrs = (typeof mGroup.getTransforms === 'function') ? mGroup.getTransforms() : [];
                const bound = 1.0 + 2.5 * radius;
                for (let g = 0; g < directTrs.length; g++) {
                    const nbA = transformWithFrame(directTrs[g], pA0);
                    if (Math.max(Math.abs(nbA.pnt[0]), Math.abs(nbA.pnt[1])) > bound) continue;
                    const nbB = (pB === pA) ? nbA.pnt : transformWithFrame(directTrs[g], pB0).pnt;
                    const nbV = pushforwardVector(nbA.Q, v0);
                    const nbFold = foldPointWithFrameAndPerm(mGroup, nbA.pnt, sidePerms, false, 20);
                    const nbLayer = (nbFold.perm && nbFold.perm.length === n)
                        ? nbFold.perm[homeLayer]
                        : ((sidePerms[g] && sidePerms[g].length === n) ? sidePerms[g][homeLayer] : homeLayer);
                    if (doVel) blitVelSplat(nbA.pnt, nbB, nbV, radius, shapeId, ringAspect);
                    if (doPhase) blitPhaseLayerSplat(nbA.pnt, nbB, nbLayer, strength, brushVal, radius, exclusive, eraseMode);
                }
            } else {
                if (doVel) blitVelSplat(pA, pB, [vx, vy], radius, shapeId, ringAspect);
                if (doPhase) blitPhaseLayerSplat(pA, pB, unswapped, strength, brushVal, radius, exclusive, eraseMode);
            }
        } else {
            if (useSym) {
                const folded = foldPointWithFrame(mGroup, pA, 80);
                const pA0 = folded.pnt;
                const pB0 = (pB === pA) ? pA0 : transformWithFrame(folded.transform, pB).pnt;
                const v0 = pushforwardVector(folded.Q, [vx, vy]);

                if (doVel) blitVelSplat(pA0, pB0, v0, radius, shapeId, ringAspect);
                if (doPhase) blitScalarPhaseSplat(pA0, pB0, strength, brushVal, radius, eraseMode);

                const directTrs = (typeof mGroup.getTransforms === 'function') ? mGroup.getTransforms() : [];
                const bound = 1.0 + 2.5 * radius;
                for (let g = 0; g < directTrs.length; g++) {
                    const nbA = transformWithFrame(directTrs[g], pA0);
                    if (Math.max(Math.abs(nbA.pnt[0]), Math.abs(nbA.pnt[1])) > bound) continue;
                    const nbB = (pB === pA) ? nbA.pnt : transformWithFrame(directTrs[g], pB0).pnt;
                    const nbV = pushforwardVector(nbA.Q, v0);
                    if (doVel) blitVelSplat(nbA.pnt, nbB, nbV, radius, shapeId, ringAspect);
                    if (doPhase) blitScalarPhaseSplat(nbA.pnt, nbB, strength, brushVal, radius, eraseMode);
                }
            } else {
                if (doVel) blitVelSplat(pA, pB, [vx, vy], radius, shapeId, ringAspect);
                if (doPhase) blitScalarPhaseSplat(pA, pB, strength, brushVal, radius, eraseMode);
            }
        }

        if (useSym && wantApplySym && api.applySymmetry) {
            if (doVel) api.applySymmetry('velocity', { silent: true });
            if (doPhase) api.applySymmetry(colorOn ? 'layers' : 'scalar', { silent: true });
        }
        if (colorOn && doPhase) syncPreviewBuffer();
        if (doVel) computeCurl();
    }

    // ── Pick / Readout Sampling ──────────────────────────────────────────────

    function sampleVelocityAt(simPnt) {
        if (!mGLCtx?.gl || !mVelocity || !simPnt || typeof mGLCtx.gl.readPixels !== 'function') return null;
        const gl = mGLCtx.gl;
        let p = simPnt;
        let Q = null;
        if (mGroup) {
            const folded = foldPointWithFrame(mGroup, simPnt, 80);
            if (folded.inDomain) { p = folded.pnt; Q = folded.Q; }
        }
        const uvx = Math.max(0, Math.min(1, 0.5 * p[0] + 0.5));
        const uvy = Math.max(0, Math.min(1, 0.5 * p[1] + 0.5));
        const px = Math.min(mVelocity.width - 1, Math.max(0, Math.floor(uvx * mVelocity.width)));
        const py = Math.min(mVelocity.height - 1, Math.max(0, Math.floor(uvy * mVelocity.height)));
        const buf = new Float32Array(4);
        try {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, mVelocity.read.fbo);
            gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, buf);
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        } catch (_) {
            try { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); } catch (__) { /* ignore */ }
            return null;
        }
        if (!Q) return [buf[0], buf[1]];
        // Pullback v(p) = Q^T v(p0)
        return [
            Q[0][0] * buf[0] + Q[1][0] * buf[1],
            Q[0][1] * buf[0] + Q[1][1] * buf[1],
        ];
    }

    function sampleColorLayersAt(simPnt) {
        if (!mGLCtx?.gl || !isColorSymActive() || !mSpeciesLayers || !simPnt || typeof mGLCtx.gl.readPixels !== 'function') return null;
        const gl = mGLCtx.gl;
        const cs = mColorSym;
        const n = cs.n;
        const pl = cs.placement | 0;
        let p = simPnt;
        let perm = Array.from({ length: n }, (_, i) => i);
        if (mGroup) {
            const folded = foldPointWithFrameAndPerm(mGroup, simPnt, cs.sidePerms || [], false, 80);
            if (!folded.inDomain) return { sumC: 0, classes: new Array(n).fill(0) };
            p = folded.pnt;
            if (folded.perm && folded.perm.length === n) perm = folded.perm;
        }
        const uvx = Math.max(0, Math.min(1, 0.5 * p[0] + 0.5));
        const uvy = Math.max(0, Math.min(1, 0.5 * p[1] + 0.5));
        const px = Math.min(mSpeciesLayers.width - 1, Math.max(0, Math.floor(uvx * mSpeciesLayers.width)));
        const py = Math.min(mSpeciesLayers.height - 1, Math.max(0, Math.floor(uvy * mSpeciesLayers.height)));
        const classes = new Array(n).fill(0);
        const pix = new Float32Array(4);
        let sumC = 0;
        for (let s = 0; s < mSpeciesLayers.sliceCount; s++) {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, mSpeciesLayers.readFBOs[s].fbo);
            gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, pix);
            for (let ch = 0; ch < 4; ch++) {
                const j = s * 4 + ch;
                if (j >= n) break;
                const raw = pix[ch];
                const screenIdx = swapHome(perm[j], pl);
                classes[screenIdx] = Math.max(0, Math.min(1, raw));
                sumC += raw;
            }
        }
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        return { sumC, classes };
    }

    // ── Snapshots & Binary Save/Load (Phases + Velocity) ─────────────────────

    function readLayersFloat() {
        if (!mGLCtx?.gl || !mSpeciesLayers || typeof mGLCtx.gl.readPixels !== 'function') return null;
        const gl = mGLCtx.gl;
        const { width, height, sliceCount } = mSpeciesLayers;
        const sliceLen = 4 * width * height;
        const out = new Float32Array(sliceLen * sliceCount);
        const tmp = new Float32Array(sliceLen);
        for (let s = 0; s < sliceCount; s++) {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, mSpeciesLayers.readFBOs[s].fbo);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, tmp);
            out.set(tmp, s * sliceLen);
        }
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        return out;
    }

    function readVelocityFloat() {
        if (!mGLCtx?.gl || !mVelocity || typeof mGLCtx.gl.readPixels !== 'function') return null;
        const gl = mGLCtx.gl;
        const { width, height } = mVelocity;
        const rgba = new Float32Array(4 * width * height);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, mVelocity.read.fbo);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, rgba);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        const out = new Float32Array(2 * width * height);
        for (let i = 0; i < width * height; i++) {
            out[2 * i]     = rgba[4 * i];
            out[2 * i + 1] = rgba[4 * i + 1];
        }
        return out;
    }

    function writeLayersFloat(uFa, width, height, layerCount) {
        if (!uFa || !(width > 0) || !(height > 0)) return;
        if (!mGLCtx?.gl) {
            mPendingLayers = { uFa, width, height, layerCount };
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
            ? uFa
            : float32ToFloat16Array(uFa.subarray(0, sliceLen * layers.sliceCount));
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

    function writeVelocityFloat(data, width, height) {
        if (!data || !(width > 0) || !(height > 0)) return;
        if (!mGLCtx?.gl) {
            mPendingVel = { data, width, height };
            return;
        }
        const gl = mGLCtx.gl;
        mSimResolution = width;
        allocateSimBuffers(width);
        if (!mVelocity || data.length < 2 * width * height) return;
        const { type } = resolveFloatFormats(mGLCtx);
        const payload = (type === gl.FLOAT) ? data : float32ToFloat16Array(data.subarray(0, 2 * width * height));
        const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        for (const side of [mVelocity.read, mVelocity.write]) {
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, side.texture);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RG, type, payload);
            gl.bindTexture(gl.TEXTURE_2D, null);
        }
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        clearPressure();
        computeCurl();
    }

    function applyPendingLayers(p) {
        if (!p) return;
        writeLayersFloat(p.uFa, p.width, p.height, p.layerCount);
    }

    function captureAuxSnapshot() {
        const layers = (isColorSymActive() && mSpeciesLayers) ? readLayersFloat() : null;
        const vel = mVelocity ? readVelocityFloat() : null;
        if (!layers && !vel) return null;
        return {
            layers: layers ? {
                width:      mSpeciesLayers.width,
                height:     mSpeciesLayers.height,
                layerCount: mSpeciesLayers.layerCount,
                uData:      layers,
            } : null,
            vel: vel ? {
                width:  mVelocity.width,
                height: mVelocity.height,
                data:   vel,
            } : null,
        };
    }

    function restoreAuxSnapshot(snap) {
        if (!snap) return;
        if (snap.layers?.uData) {
            writeLayersFloat(snap.layers.uData, snap.layers.width, snap.layers.height, snap.layers.layerCount);
        }
        if (snap.vel?.data) {
            writeVelocityFloat(snap.vel.data, snap.vel.width, snap.vel.height);
        }
    }

    function getAuxBufferData() {
        const out = {};
        if (mVelocity) {
            out.chnsVelocity = {
                data: saveBufferData({
                    name:          'CHNS.chnsVelocity',
                    width:         mVelocity.width,
                    height:        mVelocity.height,
                    components:    2,
                    useBinary:     true,
                    readData:      readVelocityFloat,
                    getLegacyData: () => fa2str(readVelocityFloat()),
                }),
            };
        }
        if (isColorSymActive() && mSpeciesLayers) {
            const { width, height, sliceCount, layerCount } = mSpeciesLayers;
            out.chnsSpeciesLayers = {
                layerCount,
                sliceCount,
                data: saveBufferData({
                    name:          'CHNS.chnsSpeciesLayers',
                    width,
                    height:        height * sliceCount,
                    components:    4,
                    useBinary:     true,
                    readData:      readLayersFloat,
                    getLegacyData: () => fa2str(readLayersFloat()),
                }),
            };
        }
        return Object.keys(out).length > 0 ? out : null;
    }

    function setAuxBufferData(aux) {
        if (!aux) return;
        if (aux.chnsVelocity?.data) {
            loadBufferData(aux.chnsVelocity.data, {
                name: 'CHNS.chnsVelocity',
                writeData: (fa, width, height) => {
                    if (mGLCtx?.gl && !isLoading()) {
                        mPendingVel = null;
                        writeVelocityFloat(fa, width, height);
                    } else {
                        mPendingVel = { data: new Float32Array(fa), width, height };
                    }
                },
                writeLegacy: (d) => {
                    const fa = str2fa(d.buffer);
                    if (mGLCtx?.gl && !isLoading()) {
                        mPendingVel = null;
                        writeVelocityFloat(fa, d.width, d.height);
                    } else {
                        mPendingVel = { data: new Float32Array(fa), width: d.width, height: d.height };
                    }
                },
            });
        }
        if (aux.chnsSpeciesLayers?.data) {
            const info = aux.chnsSpeciesLayers;
            const layerCount = info.layerCount | 0;
            const sliceCount = Math.max(1, info.sliceCount | 0);
            if (layerCount < 2) return;
            loadBufferData(info.data, {
                name: 'CHNS.chnsSpeciesLayers',
                writeData: (fa, width, height) => {
                    const h = Math.floor(height / sliceCount);
                    const canUploadNow = !!(mGLCtx?.gl && isColorSymActive() && mColorSym.n === layerCount && !isLoading());
                    if (canUploadNow) {
                        mPendingLayers = null;
                        writeLayersFloat(fa, width, h, layerCount);
                    } else {
                        mPendingLayers = { uFa: new Float32Array(fa), width, height: h, layerCount };
                    }
                },
                writeLegacy: (d) => {
                    const fa = str2fa(d.buffer);
                    const h = Math.floor(d.height / sliceCount);
                    const canUploadNow = !!(mGLCtx?.gl && isColorSymActive() && mColorSym.n === layerCount && !isLoading());
                    if (canUploadNow) {
                        mPendingLayers = null;
                        writeLayersFloat(fa, d.width, h, layerCount);
                    } else {
                        mPendingLayers = { uFa: new Float32Array(fa), width: d.width, height: h, layerCount };
                    }
                },
            });
        }
    }

    // ── PatternData & FluidColorLayers Descriptor ────────────────────────────

    function getFluidColorLayers() {
        if (!isColorSymActive() || !mSpeciesLayers) return null;
        const cs = mColorSym;
        const st = resolveColorStyle();
        return {
            texture:          mSpeciesLayers.readTex,
            n:                cs.n,
            sliceCount:       mSpeciesLayers.sliceCount,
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

    function getFieldSpecs(mainBuffer) {
        const primary = mainBuffer || mMainBuffer;
        const fields = [];
        if (isColorSymActive() && mSpeciesLayers) {
            const fl = getFluidColorLayers();
            const flSpec = fl ? fieldSpecFromFluidLayers(fl, 'c_layers') : null;
            if (flSpec) {
                flSpec.styleHint = { ...(flSpec.styleHint || {}), source: 'layer' };
                fields.push(flSpec);
            }
        }
        if (primary) {
            fields.push(fieldSpecFromBufferComponent('ch', primary, {
                label:         isColorSymActive() ? 'Phases (max c, S)' : 'Binary CH (c, mu)',
                kind:          'scalar',
                channels:      [0, 1],
                channelLabels: isColorSymActive() ? ['max c', 'S'] : ['c', 'mu'],
                domain:        'unit_01',
                defaultRange:  [0, 1],
            }));
        }
        if (mVelocity) {
            fields.push(fieldSpecFromBufferComponent('velocity', mVelocity, {
                label:         'Velocity (vx, vy)',
                kind:          'vec2',
                channels:      [0, 1],
                channelLabels: ['vx', 'vy'],
                domain:        'signed',
                defaultRange:  [-1, 1],
                groupAction:   { type: 'tangent' },
            }));
        }
        if (mCurl) {
            fields.push(fieldSpecFromBufferComponent('vorticity', mCurlView, {
                label:         'Vorticity (omega)',
                kind:          'scalar',
                channels:      [0],
                channelLabels: ['\u03C9'],
                domain:        'signed',
                defaultRange:  [-0.5, 0.5],
            }));
        }
        if (mPressure) {
            fields.push(fieldSpecFromBufferComponent('pressure', mPressure, {
                label:         'Pressure (P)',
                kind:          'scalar',
                channels:      [0],
                channelLabels: ['P'],
                domain:        'signed',
                defaultRange:  [-0.5, 0.5],
            }));
        }
        if (isColorSymActive() && mDiagBuffer) {
            fields.push(fieldSpecFromBufferComponent('diagnostics', mDiagView, {
                label:         'Diagnostics (margin, wall)',
                kind:          'scalar',
                channels:      [0, 1],
                channelLabels: ['margin', 'wall'],
                domain:        'unit_01',
                defaultRange:  [0, 1],
            }));
        }
        return fields;
    }

    function getPatternData(mainBuffer) {
        const primary = mainBuffer || mMainBuffer;
        const components = [{ name: 'ch', buffer: primary }];
        if (mVelocity) components.push({ name: 'velocity', buffer: mVelocity });
        if (mCurl)     components.push({ name: 'vorticity', buffer: mCurlView });
        if (mPressure) components.push({ name: 'pressure', buffer: mPressure });
        if (isColorSymActive() && mDiagBuffer) components.push({ name: 'diagnostics', buffer: mDiagView });
        return makeMultiComponentPatternData({
            components,
            getFluidColorLayers,
            getFields: () => getFieldSpecs(primary),
        });
    }

    function getComponentTree() {
        return [
            { id: 'ch',          kind: 'buffer', children: [] },
            { id: 'velocity',    kind: 'buffer', children: [] },
            { id: 'vorticity',   kind: 'buffer', children: [] },
            { id: 'pressure',    kind: 'buffer', children: [] },
            { id: 'diagnostics', kind: 'buffer', children: [] },
        ];
    }

    function applySymmetry(which = 'all', opt = {}) {
        api?.applySymmetry?.(which, opt);
    }

    function hasActiveSymmetrization() {
        if (!api || typeof api.getWorkers !== 'function') return false;
        const workers = api.getWorkers() || [];
        return workers.some(w => w && w.enabled && /Symmetrization/i.test(String(w.getClassName?.() || '')));
    }

    function beforeInitialize() {
        mPendingLayers = null;
        mPendingVel = null;
    }

    function dispose(gl) {
        const g = gl || mGLCtx?.gl;
        if (!g) return;
        disposeDoubleFBO(g, mVelocity);
        disposeFBO(g, mVelocityInit);
        disposeFBO(g, mCurl);
        disposeFBO(g, mDivergence);
        disposeDoubleFBO(g, mPressure);
        mVelocity = mVelocityInit = mCurl = mDivergence = mPressure = null;
        disposeSpeciesLayers(g);
        disposeMuLayers(g);
        disposeDiagnostics(g);
        disposeFoldLut(g);
        disposeKleinianTex(g);
        mPendingLayers = null;
        mPendingVel = null;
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
        metricUniforms,
        usesManualFilter:      () => mManualFilter,
        setSimResolution,
        getSimResolution:      () => mSimResolution,
        getVelocityBuffer:     () => mVelocity,
        ensureVelocityInitBuffer,
        getCurlBuffer:         () => mCurl,
        getDivergenceBuffer:   () => mDivergence,
        getPressureBuffer:     () => mPressure,
        computeCurl,
        isColorSymActive,
        isAnyColorSymActive:   isColorSymActive,
        getColorSymState:      () => mColorSym,
        setColorSymState,
        getColorStyle:         resolveColorStyle,
        setColorStyleGetter:   (fn) => { mGetColorStyle = fn; },
        getLayerCount,
        getLayersBuffer:       () => (isColorSymActive() ? mSpeciesLayers : null),
        getMuLayersBuffer:     () => (isColorSymActive() ? mMuLayers : null),
        getDiagnosticsBuffer:  () => (isColorSymActive() && mDiagBuffer ? mDiagView : null),
        ensureFoldLut,
        invalidateFoldLut,
        getDummyUintTex,
        syncPreviewBuffer,
        splat,
        clearPhase,
        clearVelocity,
        clearPressure,
        clearColorLayers,
        clearAll,
        sampleVelocityAt,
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
            mOnClassChange?.(mActiveClass);
        },
        setOnClassChange:      (fn) => { mOnClassChange = fn; },
        captureAuxSnapshot,
        restoreAuxSnapshot,
        getAuxBufferData,
        setAuxBufferData,
        beforeInitialize,
        getFluidColorLayers,
        getFieldSpecs,
        getPatternData,
        getComponentTree,
        getStatusSuffix:       () => isColorSymActive()
            ? `vel ${mSimResolution}\u00B2 \u00B7 ${mColorSym.n} phases`
            : `vel ${mSimResolution}\u00B2 \u00B7 binary`,
        dispose,
    };
}
