/**
 * GinzburgLandauContext.js
 *
 * Shared multi-buffer simulation context for the orbifold Ginzburg-Landau
 * pipeline (passed as the 3rd argument to workers by PipelineManager).
 *
 * Zero VRAM overhead when color symmetry is OFF (`colorMode === 'off'`):
 *   - Primary buffer aliases PipelineManager's RG32F DoubleFBO.
 *   - `mLayers` (ping-pong RGBA32F/RGBA16F TEXTURE_2D_ARRAY of depth ceil(N / 2),
 *     packing 2 complex fields per RGBA slice) is allocated lazily ONLY when
 *     subgroup color symmetry is active (`2 <= N <= 24`, cosets-only).
 *   - `mFoldLut` (MRT RGBA32F geom + RGBA32UI perm) caches the static
 *     simulation-grid orbifold fold once per group/subgroup/metric change so
 *     every-substep ghost-halo symmetrization executes with zero folding loops
 *     and zero interior resampling blur.
 */

import {
    makeMultiComponentPatternData,
    initFragments,
    GL_programs,
    gsFragments,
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
 * Pure check: returns true iff every permutation p in `perms` is a pure cyclic
 * shift p[k] = (k + s_p) mod N (required for cyclic Rock-Paper-Scissors
 * asymmetric coupling k+1 vs k-1 to commute identically with the color group).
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
 * Pure check for Phase D (1-field Z_N phase-twisted CGLE, N >= 2):
 * returns a cyclic character descriptor iff `perms` generates a regular
 * cyclic group Z_N (includes every index-2 subgroup and cyclic index-3/4/6/...
 * quotients; rejects non-abelian actions like S_3 and non-cyclic abelian
 * quotients like Z_2 x Z_2).
 *
 * `canonicalize(list)` conjugates permutations into the canonical shift basis
 * p'[m] = (m + s_p) mod N so perm[0] is the exact Z_N character value.
 */
export function resolveCyclicCharacter(perms, n) {
    if (!Array.isArray(perms) || perms.length === 0 || !(n >= 2) || n > MAX_COLORS_COUNT) {
        return null;
    }
    for (let i = 0; i < perms.length; i++) {
        const p = perms[i];
        if (!Array.isArray(p) || p.length !== n) return null;
        const seen = new Uint8Array(n);
        for (let k = 0; k < n; k++) {
            const v = p[k] | 0;
            if (v < 0 || v >= n || seen[v]) return null;
            seen[v] = 1;
        }
    }

    // Fast path: already literal cyclic shifts k -> (k + p[0]) mod n.
    let allLiteral = true;
    for (let i = 0; i < perms.length; i++) {
        const p = perms[i];
        const shift = p[0] | 0;
        for (let k = 0; k < n; k++) {
            if (p[k] !== ((k + shift) % n)) { allLiteral = false; break; }
        }
        if (!allLiteral) break;
    }
    if (allLiteral) {
        const id = Array.from({ length: n }, (_, k) => k);
        // Confirm generated subgroup is transitive of order n (i.e. not trivial).
        const hasNonTrivial = perms.some(p => p[0] !== 0);
        if (!hasNonTrivial) return null;
        const shifts = perms.map(p => p[0] | 0);
        let g = shifts[0];
        const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
        for (let i = 1; i < shifts.length; i++) g = gcd(g, shifts[i]);
        if (gcd(g, n) !== 1) return null;
        return {
            order:          n,
            isLiteralShift: true,
            relabel:        id,
            invRelabel:     id,
            shifts,
            canonicalize:   (list) => list.map(p => p.slice()),
        };
    }

    // General path: verify pairwise commutativity, closure size == n, and an element of order n.
    const compose = (a, b) => {
        const out = new Array(n);
        for (let k = 0; k < n; k++) out[k] = a[b[k]];
        return out;
    };
    const keyOf = (p) => p.join(',');

    for (let i = 0; i < perms.length; i++) {
        for (let j = i + 1; j < perms.length; j++) {
            const ab = compose(perms[i], perms[j]);
            const ba = compose(perms[j], perms[i]);
            for (let k = 0; k < n; k++) {
                if (ab[k] !== ba[k]) return null;
            }
        }
    }

    const identity = Array.from({ length: n }, (_, k) => k);
    const seen = new Map([[keyOf(identity), identity]]);
    const queue = [identity];
    while (queue.length > 0 && seen.size <= n) {
        const cur = queue.shift();
        for (let i = 0; i < perms.length; i++) {
            const nxt = compose(perms[i], cur);
            const k = keyOf(nxt);
            if (!seen.has(k)) {
                seen.set(k, nxt);
                queue.push(nxt);
                if (seen.size > n) return null;
            }
        }
    }
    if (seen.size !== n) return null;

    // Must contain a single n-cycle generator (excludes Z_2 x Z_2, etc.).
    let generator = null;
    for (const p of seen.values()) {
        let cur = 0;
        let steps = 0;
        do {
            cur = p[cur];
            steps++;
        } while (cur !== 0 && steps <= n);
        if (steps === n) { generator = p; break; }
    }
    if (!generator) return null;

    const relabel = new Array(n);
    const invRelabel = new Array(n);
    let cur = 0;
    for (let m = 0; m < n; m++) {
        relabel[m] = cur;
        invRelabel[cur] = m;
        cur = generator[cur];
    }
    const canonicalize = (list) => list.map(p => {
        const out = new Array(n);
        for (let m = 0; m < n; m++) out[m] = invRelabel[p[relabel[m]]];
        return out;
    });
    const canonPerms = canonicalize(perms);
    // Double check every generator is now a literal cyclic shift.
    for (let i = 0; i < canonPerms.length; i++) {
        const p = canonPerms[i];
        const s = p[0];
        for (let k = 0; k < n; k++) {
            if (p[k] !== ((k + s) % n)) return null;
        }
    }
    return {
        order:          n,
        isLiteralShift: false,
        relabel,
        invRelabel,
        shifts:         canonPerms.map(p => p[0] | 0),
        canonicalize,
    };
}

/**
 * Estimate the centroid and bounding radius of the group's fundamental domain
 * inside simulation coordinates [-1, 1]^2 (works for Wallpaper, Poincaré disk,
 * Poincaré UHP half-plane, and spherical orbifolds).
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
 * Create a GinzburgLandauContext bound to PipelineManager's lifecycle API.
 */
export function createGinzburgLandauContext(api = {}) {
    let mGLCtx       = null;
    let mMainBuffer  = null;
    let mGroup       = null;
    let mGroupTables = null;
    let mUseHalf     = false;
    let mManualFilter = false;

    // Coupled Multi-Component S_N color-symmetry state & GPU resources
    let mColorSym      = null;  // descriptor pushed by GLSymmetrizationWorker
    let mGetColorStyle = api.getColorStyle || null;
    let mLayers       = null;  // lazy ping-pong RGBA32F/RGBA16F TEXTURE_2D_ARRAY (depth ceil(N/2))
    let mDiagBuffer   = null;  // lazy single-sided RG32F/RG16F FBO: .x = ||A||^2, .y = |mean(A)|
    const mDiagView   = {
        get read()   { return mDiagBuffer; },
        get width()  { return mDiagBuffer ? mDiagBuffer.width : 0; },
        get height() { return mDiagBuffer ? mDiagBuffer.height : 0; },
    };
    let mActiveClass  = 0;
    let mOnClassChange = null;
    let mDomainBounds = { center: [0, 0], radius: 0.45 };

    // Static simulation-grid Fold LUT (MRT: RGBA32F geom + RGBA32UI invPerm)
    let mFoldLut      = null;
    let mFoldLutKey   = '';
    let mLutSupported = null;
    let mDummyUintTex = null;
    let mDummyMetricTex = null;
    let mKleinianTex    = null;
    let mKleinianKey    = '';
    let mGroupVersion   = 0;
    let mPendingAuxLayers = null;
    let mMetricParams = resolveMetricParams(null, 'auto', 1.0);
    let mMetricKey    = '0:0,0:0,1:0:1';

    function getDummyMetricTex() {
        if (!mGLCtx || !mGLCtx.gl) return null;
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
        if (!mGLCtx || !mGLCtx.gl) return null;
        const mp = mMetricParams;
        if (!mp || mp.kind !== METRIC_KIND_KLEINIAN || !mGroup) {
            return getDummyMetricTex();
        }
        const safeScale = (Number.isFinite(mp.gain) && mp.gain > 1e-4 && mp.kind === METRIC_KIND_KLEINIAN)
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
        const prevFlip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, mKleinianTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, fmt.filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, fmt.filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (fmt.rgbaType === gl.FLOAT) {
            gl.texImage2D(gl.TEXTURE_2D, 0, fmt.rgbaIntFmt, field.width, field.height, 0, gl.RGBA, gl.FLOAT, field.data);
        } else {
            const halfData = float32ToFloat16Array(field.data);
            gl.texImage2D(gl.TEXTURE_2D, 0, fmt.rgbaIntFmt, field.width, field.height, 0, gl.RGBA, gl.HALF_FLOAT, halfData);
        }
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlip);
        mKleinianKey = key;
        return mKleinianTex;
    }

    function getDummyUintTex() {
        if (!mGLCtx || !mGLCtx.gl) return null;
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
            rgbaType:   mUseHalf ? gl.HALF_FLOAT : gl.FLOAT,
            filter:     mManualFilter ? gl.NEAREST : gl.LINEAR,
        };
    }

    function disposeLayers(gl) {
        if (!gl || !mLayers) return;
        try {
            if (mLayers.readTex)  gl.deleteTexture(mLayers.readTex);
            if (mLayers.writeTex) gl.deleteTexture(mLayers.writeTex);
            for (const t of (mLayers.readFBOs || []))  if (t && t.fbo) gl.deleteFramebuffer(t.fbo);
            for (const t of (mLayers.writeFBOs || [])) if (t && t.fbo) gl.deleteFramebuffer(t.fbo);
        } catch (_) { /* ignore */ }
        mLayers = null;
    }

    function disposeDiagnostics(gl) {
        if (!gl || !mDiagBuffer) return;
        try {
            if (mDiagBuffer.texture) gl.deleteTexture(mDiagBuffer.texture);
            if (mDiagBuffer.fbo)     gl.deleteFramebuffer(mDiagBuffer.fbo);
        } catch (_) { /* ignore */ }
        mDiagBuffer = null;
    }

    function ensureDiagBuffer(width, height) {
        if (!mGLCtx || !mGLCtx.gl) return null;
        const gl = mGLCtx.gl;
        if (typeof gl.createFramebuffer !== 'function' || typeof gl.framebufferTexture2D !== 'function') return null;
        if (mDiagBuffer && mDiagBuffer.width === width && mDiagBuffer.height === height) {
            return mDiagBuffer;
        }
        disposeDiagnostics(gl);
        const fmt = resolveFloatFormats(mGLCtx);
        const rgIntFmt = mUseHalf ? gl.RG16F : gl.RG32F;
        gl.activeTexture(gl.TEXTURE0);
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, fmt.filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, fmt.filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, rgIntFmt, width, height, 0, gl.RG, fmt.rgbaType, null);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        gl.viewport(0, 0, width, height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, null);
        mDiagBuffer = {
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
        return mDiagBuffer;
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

    function isLoading() {
        return !!(api && typeof api.isLoading === 'function' && api.isLoading());
    }

    function readScalarIntoSlice0(gl, mainBuf, width, height) {
        if (!gl || !mainBuf || !mainBuf.read || !mainBuf.read.fbo) return null;
        if (mainBuf.width !== width || mainBuf.height !== height) return null;
        if (typeof gl.readPixels !== 'function') return null;
        try {
            const raw = new Float32Array(width * height * 4);
            gl.bindFramebuffer(gl.FRAMEBUFFER, mainBuf.read.fbo);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, raw);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const slice0 = new Float32Array(width * height * 4);
            let anyNonZero = false;
            for (let i = 0; i < width * height; i++) {
                const re = raw[4 * i];
                const im = raw[4 * i + 1];
                if (Math.abs(re) > 1e-6 || Math.abs(im) > 1e-6) {
                    slice0[4 * i]     = re;
                    slice0[4 * i + 1] = im;
                    anyNonZero = true;
                }
            }
            return anyNonZero ? slice0 : null;
        } catch (_) {
            try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); } catch (__) { /* ignore */ }
            return null;
        }
    }

    function writeDominantLayerToMainBuffer(gl, layers, mainBuf) {
        if (!gl || !layers || !mainBuf || !mainBuf.read || !mainBuf.write) return false;
        if (mainBuf.width !== layers.width || mainBuf.height !== layers.height) return false;
        const data = readLayersFloat();
        if (!data) return false;
        const { width, height, layerCount } = layers;
        const count = width * height;
        const sliceLen = count * 4;
        const isRgba = mainBuf.internalFormat === gl.RGBA32F || mainBuf.internalFormat === gl.RGBA16F;
        const out = new Float32Array(count * (isRgba ? 4 : 2));
        for (let i = 0; i < count; i++) {
            let bestAmp2 = -1;
            let bestRe = 0;
            let bestIm = 0;
            for (let k = 0; k < layerCount; k++) {
                const s = k >> 1;
                const ch = (k & 1) ? 2 : 0;
                const off = s * sliceLen + i * 4 + ch;
                const re = data[off];
                const im = data[off + 1];
                const a2 = re * re + im * im;
                if (a2 > bestAmp2) {
                    bestAmp2 = a2;
                    bestRe = re;
                    bestIm = im;
                }
            }
            if (isRgba) {
                out[4 * i]     = bestRe;
                out[4 * i + 1] = bestIm;
                out[4 * i + 3] = 1;
            } else {
                out[2 * i]     = bestRe;
                out[2 * i + 1] = bestIm;
            }
        }
        const internalFmt = mainBuf.internalFormat || (mUseHalf ? gl.RG16F : gl.RG32F);
        const fmt = isRgba ? gl.RGBA : gl.RG;
        const useHalfUpload = (internalFmt === gl.RG16F || internalFmt === gl.RGBA16F) && mUseHalf;
        const payload = useHalfUpload ? float32ToFloat16Array(out) : out;
        const type = useHalfUpload ? gl.HALF_FLOAT : gl.FLOAT;
        const prevFlip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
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
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlip);
        return true;
    }

    function allocateLayers(width, height, layerCount, options = {}) {
        if (!mGLCtx || !mGLCtx.gl) return null;
        const gl = mGLCtx.gl;
        const n = Math.max(2, Math.min(MAX_COLORS_COUNT, layerCount | 0));
        const sliceCount = Math.ceil(n / 2);

        if (mLayers && mLayers.width === width && mLayers.height === height
            && mLayers.sliceCount === sliceCount && mLayers.layerCount === n) {
            return mLayers;
        }

        // Preserve existing wavefields across color-count changes (0..min(oldN, n)-1)
        // and when enabling subgroup mode from a live scalar buffer (copied into A_0).
        const preserve = (options.preserve !== undefined) ? !!options.preserve : !isLoading();
        let prevLayers = null;
        let prevScalarSlice0 = null;
        if (preserve) {
            if (mLayers && mLayers.width === width && mLayers.height === height) {
                const prevData = readLayersFloat();
                if (prevData) {
                    prevLayers = {
                        layerCount: mLayers.layerCount,
                        sliceCount: mLayers.sliceCount,
                        data:       prevData,
                    };
                }
            } else if (!mLayers && mMainBuffer) {
                prevScalarSlice0 = readScalarIntoSlice0(gl, mMainBuffer, width, height);
            }
        }

        disposeLayers(gl);

        const fmt = resolveFloatFormats(mGLCtx);
        const makeTexArray = () => {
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
                gl.RGBA, fmt.rgbaType, null,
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

        const readTex   = makeTexArray();
        const writeTex  = makeTexArray();
        const readFBOs  = makeSliceFBOs(readTex);
        const writeFBOs = makeSliceFBOs(writeTex);

        mLayers = {
            readTex,
            writeTex,
            readFBOs,
            writeFBOs,
            width,
            height,
            layerCount: n,
            sliceCount,
            internalFormat: fmt.rgbaIntFmt,
            type:           fmt.rgbaType,
            swap() {
                const t = this.readTex;  this.readTex  = this.writeTex;  this.writeTex  = t;
                const f = this.readFBOs; this.readFBOs = this.writeFBOs; this.writeFBOs = f;
            },
        };

        const sliceLen = width * height * 4;
        if (prevLayers && prevLayers.data) {
            const keepN = Math.min(prevLayers.layerCount, n);
            const copySlices = Math.min(prevLayers.sliceCount, sliceCount, Math.ceil(keepN / 2));
            if (copySlices > 0) {
                const prevFlip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                for (let s = 0; s < copySlices; s++) {
                    const sub = new Float32Array(prevLayers.data.subarray(s * sliceLen, (s + 1) * sliceLen));
                    const validComplex = keepN - s * 2;
                    if (validComplex === 1) {
                        for (let i = 0; i < width * height; i++) {
                            const base = i * 4;
                            sub[base + 2] = 0;
                            sub[base + 3] = 0;
                        }
                    }
                    const payload = (mLayers.type === gl.FLOAT) ? sub : float32ToFloat16Array(sub);
                    for (const tex of [mLayers.readTex, mLayers.writeTex]) {
                        gl.activeTexture(gl.TEXTURE0);
                        gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
                        gl.texSubImage3D(
                            gl.TEXTURE_2D_ARRAY, 0, 0, 0, s,
                            width, height, 1, gl.RGBA, mLayers.type, payload,
                        );
                    }
                }
                gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlip);
            }
        } else if (prevScalarSlice0) {
            const prevFlip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            const payload = (mLayers.type === gl.FLOAT)
                ? prevScalarSlice0 : float32ToFloat16Array(prevScalarSlice0);
            for (const tex of [mLayers.readTex, mLayers.writeTex]) {
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
                gl.texSubImage3D(
                    gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0,
                    width, height, 1, gl.RGBA, mLayers.type, payload,
                );
            }
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlip);
        }

        return mLayers;
    }

    function ensureFoldLutStorage(width, height) {
        if (!mGLCtx || !mGLCtx.gl) return null;
        const gl = mGLCtx.gl;
        if (mLutSupported === null) mLutSupported = isFoldBufferSupported(gl);
        if (!mLutSupported) return null;

        if (mFoldLut && mFoldLut.width === width && mFoldLut.height === height) {
            return mFoldLut;
        }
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

    /**
     * Bake the static simulation-grid Fold LUT if group/subgroup/iterations/metric
     * changed since last bake. Returns `{ geomTex, permTex }` or null if MRT is unavailable.
     */
    function ensureFoldLut({ groupDataSampler, permUni, iterations, groupKey, permKey }) {
        if (!mGLCtx || !mGLCtx.gl || !mMainBuffer || !groupDataSampler) return null;
        const w = mMainBuffer.width;
        const h = mMainBuffer.height;
        const lut = ensureFoldLutStorage(w, h);
        if (!lut) return null;

        const key = `${w}x${h}|${groupKey || ''}|${permKey || ''}|${iterations | 0}|${mMetricKey}`;
        if (mFoldLutKey === key) return lut;

        const gl = mGLCtx.gl;
        const prog = GL_programs.getProgram(gl, 'glFoldLut');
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
            uPixelWorld:      2.0 / Math.max(1, Math.min(w, h)),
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
        initFragments(gsFragments);
        resolveFloatFormats(glCtx);
        if (isColorSymActive() && mMainBuffer) {
            allocateLayers(mMainBuffer.width, mMainBuffer.height, mColorSym.n);
            ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
        }
        if (mPendingAuxLayers && (!isColorSymActive() || mColorSym.n === mPendingAuxLayers.layerCount)) {
            const p = mPendingAuxLayers;
            mPendingAuxLayers = null;
            writeLayersFloat(p.fa, p.width, p.height, p.layerCount);
        }
    }

    function onResize(mainBuffer) {
        mMainBuffer = mainBuffer;
        invalidateFoldLut();
        if (mGLCtx && isColorSymActive() && mMainBuffer) {
            allocateLayers(mMainBuffer.width, mMainBuffer.height, mColorSym.n);
            ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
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
        mGroupTables = tables;
    }

    // ── Color-symmetry state & layer management ──────────────────────────────

    function isColorSymActive() {
        return !!(mColorSym && mColorSym.active && mColorSym.mode !== 'phase-twist' && mColorSym.n >= 2);
    }

    function isPhaseTwistActive() {
        return !!(mColorSym && mColorSym.active && mColorSym.mode === 'phase-twist' && mColorSym.n >= 2);
    }

    function isAnyColorSymActive() {
        return isColorSymActive() || isPhaseTwistActive();
    }

    function getColorSymState() {
        return mColorSym;
    }

    function getLayerCount() {
        return isColorSymActive() ? mColorSym.n : 1;
    }

    function getLayersBuffer() {
        if (!isColorSymActive()) return null;
        if (!mLayers && mGLCtx && mMainBuffer) {
            allocateLayers(mMainBuffer.width, mMainBuffer.height, mColorSym.n);
        }
        return mLayers;
    }

    function resamplePose({ map, newSize, runResample }) {
        if (!mGLCtx || !mGLCtx.gl || !isColorSymActive() || !mLayers || typeof runResample !== 'function') return;
        const gl = mGLCtx.gl;
        const src = mLayers;
        const { sliceCount, layerCount, internalFormat, type } = src;
        const fmt = resolveFloatFormats(mGLCtx);
        const makeTex = () => {
            const tex = gl.createTexture();
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, fmt.filter);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, fmt.filter);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, internalFormat, newSize, newSize, sliceCount, 0, gl.RGBA, type, null);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
            return tex;
        };
        const makeFBOs = (tex) => {
            const out = [];
            for (let s = 0; s < sliceCount; s++) {
                const fbo = gl.createFramebuffer();
                gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
                gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, s);
                out.push({ fbo, width: newSize, height: newSize });
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return out;
        };
        const readTex = makeTex();
        const writeTex = makeTex();
        const readFBOs = makeFBOs(readTex);
        const writeFBOs = makeFBOs(writeTex);
        for (let s = 0; s < sliceCount; s++) {
            runResample({ source: src.readTex, isArray: true, srcLayer: s, target: readFBOs[s], width: newSize, height: newSize, map, hasGroup: false, isVector: false });
            runResample({ source: src.readTex, isArray: true, srcLayer: s, target: writeFBOs[s], width: newSize, height: newSize, map, hasGroup: false, isVector: false });
        }
        disposeLayers(gl);
        mLayers = {
            readTex,
            writeTex,
            readFBOs,
            writeFBOs,
            width: newSize,
            height: newSize,
            layerCount,
            sliceCount,
            internalFormat,
            type,
            swap() {
                const t = this.readTex;  this.readTex  = this.writeTex;  this.writeTex  = t;
                const f = this.readFBOs; this.readFBOs = this.writeFBOs; this.writeFBOs = f;
            },
        };
        invalidateFoldLut();
        ensureDiagBuffer(newSize, newSize);
    }

    function setColorSymState(nextState) {
        const prev = mColorSym;
        const prevAny = !!(prev && prev.active && prev.n >= 2);
        const nextAny = !!(nextState && nextState.active && nextState.n >= 2);
        const prevMulti = prevAny && prev.mode !== 'phase-twist';
        const nextMulti = nextAny && nextState.mode !== 'phase-twist';
        const prevMode = prevAny ? (prev.mode || 'subgroup') : 'off';
        const nextMode = nextAny ? (nextState.mode || 'subgroup') : 'off';
        const activeChanged = prevAny !== nextAny;
        const modeChanged = prevMode !== nextMode;
        const multiActiveChanged = prevMulti !== nextMulti;
        const layerCountChanged = (prevMulti ? prev.n : 1) !== (nextMulti ? nextState.n : 1);
        const prevCosetKey = prev?.placedCosets || prev?.cosets || '';
        const nextCosetKey = nextState?.placedCosets || nextState?.cosets || '';
        const cosetsChanged = prevCosetKey !== nextCosetKey;

        mColorSym = nextAny ? { ...nextState } : null;

        if (!nextMulti) {
            if (prevMulti && !isLoading() && !mPendingAuxLayers && mGLCtx && mGLCtx.gl && mLayers && mMainBuffer) {
                writeDominantLayerToMainBuffer(mGLCtx.gl, mLayers, mMainBuffer);
            }
            if (mGLCtx && mGLCtx.gl) {
                disposeLayers(mGLCtx.gl);
                disposeDiagnostics(mGLCtx.gl);
            }
            mActiveClass = 0;
        } else {
            if (mActiveClass >= nextState.n) {
                mActiveClass = 0;
                if (mOnClassChange) mOnClassChange(mActiveClass);
            }
            if (mGLCtx && mMainBuffer) {
                if (mPendingAuxLayers && mPendingAuxLayers.layerCount === nextState.n) {
                    const p = mPendingAuxLayers;
                    mPendingAuxLayers = null;
                    writeLayersFloat(p.fa, p.width, p.height, p.layerCount);
                } else {
                    allocateLayers(mMainBuffer.width, mMainBuffer.height, nextState.n);
                }
                ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
            }
        }

        if (activeChanged || modeChanged || layerCountChanged || cosetsChanged) {
            invalidateFoldLut();
        }

        return { activeChanged, modeChanged, multiActiveChanged, layerCountChanged, cosetsChanged };
    }

    // ── Preview composite (syncs primary RG32F + companion G-invariant diagnostics) ─

    function syncPreviewBuffer() {
        if (!mGLCtx || !mGLCtx.gl || !mMainBuffer || !mLayers || !isColorSymActive()) return;
        const gl = mGLCtx.gl;
        if (typeof gl.createShader !== 'function') return;
        const prog = GL_programs.getProgram(gl, 'glPreviewComposite');
        if (!prog) return;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mMainBuffer.width, mMainBuffer.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);
        prog.setUniforms({
            uGLLayers:   mLayers.readTex,
            uLayerCount: mLayers.layerCount,
            uSliceCount: mLayers.sliceCount,
        });
        prog.blit(mMainBuffer.write);
        mMainBuffer.swap();

        const diag = ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
        const diagProg = diag ? GL_programs.getProgram(gl, 'glDiagnostics') : null;
        if (diag && diagProg) {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, diag.width, diag.height);
            diagProg.bind();
            diagProg.setUniforms(UV_QUAD_UNI);
            diagProg.setUniforms({
                uGLLayers:   mLayers.readTex,
                uLayerCount: mLayers.layerCount,
                uSliceCount: mLayers.sliceCount,
            });
            diagProg.blit(diag);
        }
    }

    // ── Interactive color-class brush / vortex splat ─────────────────────────

    function resolveColorStyle() {
        const n = getLayerCount();
        const ext = (typeof mGetColorStyle === 'function') ? mGetColorStyle(n, mColorSym) : null;
        return {
            inks:        ext?.inks || 'light',
            waveGain:    Number.isFinite(Number(ext?.waveGain ?? ext?.valueGain)) && Number(ext?.waveGain ?? ext?.valueGain) > 0 ? Number(ext?.waveGain ?? ext?.valueGain) : 1.15,
            waveMode:    ext?.waveMode || 'wave crest',
            waveFreq:    Number.isFinite(Number(ext?.waveFreq)) && Number(ext.waveFreq) >= 0.5 ? Number(ext.waveFreq) : 1.0,
            phaseOffset: Number.isFinite(Number(ext?.phaseOffset)) ? Number(ext.phaseOffset) : 0.0,
            paper:       Array.isArray(ext?.paper) ? ext.paper : [0, 0, 0, 0],
            colors:      Array.isArray(ext?.colors) ? ext.colors : null,
            paletteHex:  Array.isArray(ext?.paletteHex) ? ext.paletteHex : null,
            alphas:      ext?.alphas || null,
            mask:        typeof ext?.mask === 'string' ? ext.mask : '',
        };
    }

    function splatPhaseTwist(opt = {}) {
        if (!mGLCtx || !mGLCtx.gl || !mMainBuffer || !isPhaseTwistActive()) return false;
        const gl = mGLCtx.gl;
        const prog = GL_programs.getProgram(gl, 'glSplatScalar');
        if (!prog) return false;

        const cs = mColorSym;
        const n = cs.n;
        const rawPt = Array.isArray(opt.point) ? opt.point : [0, 0];
        const radius = Math.max(0.01, Number(opt.radius) || 0.12);
        const strength = Math.max(0, Math.min(1, Number(opt.strength) ?? 0.85));
        const vortexMode = !!opt.vortexMode;
        const vortexTwist = Number.isFinite(opt.vortexTwist) ? opt.vortexTwist : 1.0;
        const vortexWave = Number.isFinite(opt.vortexWave) ? opt.vortexWave : 5.0;
        const brushValue = Array.isArray(opt.value) ? opt.value : [1.0, 0.0];
        const screenColor = ((opt.layerIndex ?? mActiveClass) % n + n) % n;
        const st = resolveColorStyle();
        const phaseOffsetRad = (Number.isFinite(st.phaseOffset) ? st.phaseOffset : 0) * (Math.PI / 180);
        // Center the stamped phase on color class `screenColor` after phaseOffset is applied by complexPhaseTwist.
        const targetPhase = (2 * Math.PI * screenColor) / n - phaseOffsetRad;

        const stamps = [];
        if (mGroup && Array.isArray(cs.sidePerms) && cs.sidePerms.length > 0) {
            const folded = foldPointWithFrameAndPerm(mGroup, rawPt, cs.sidePerms, false);
            if (!folded.inDomain) return false;
            // invPerm[0] = (N - perm[0]) % N, so +2*pi*invPerm[0]/N == -2*pi*perm[0]/N (cancels screen twist).
            const invShift = (folded.invPerm && folded.invPerm.length === n) ? folded.invPerm[0] : 0;
            const homePhase = targetPhase + (2 * Math.PI * invShift) / n;
            stamps.push({
                pt:    folded.pnt,
                phase: homePhase,
                twist: folded.det < 0 ? -vortexTwist : vortexTwist,
            });

            // Also stamp immediate crown neighbor images near walls with exact Z_N shift
            const revTrs = (typeof mGroup.getReverseITransforms === 'function')
                ? mGroup.getReverseITransforms() : [];
            for (let g = 0; g < revTrs.length && g < cs.sidePerms.length; g++) {
                const nb = transformWithFrame(revTrs[g], folded.pnt);
                if (Math.abs(nb.pnt[0]) <= 1.25 && Math.abs(nb.pnt[1]) <= 1.25) {
                    const nbShift = cs.sidePerms[g][0] | 0;
                    stamps.push({
                        pt:    nb.pnt,
                        phase: homePhase + (2 * Math.PI * nbShift) / n,
                        twist: (folded.det * nb.det) < 0 ? -vortexTwist : vortexTwist,
                    });
                }
            }
        } else {
            stamps.push({ pt: rawPt, phase: targetPhase, twist: vortexTwist });
        }

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mMainBuffer.width, mMainBuffer.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);
        for (const st of stamps) {
            prog.setUniforms({
                uSource:      mMainBuffer.read,
                uPoint:       st.pt,
                uRadius:      radius,
                uStrength:    strength,
                uBrushValue:  brushValue,
                uVortexMode:  vortexMode,
                uVortexTwist: st.twist,
                uVortexWave:  vortexWave,
                uPhaseShift:  st.phase,
            });
            prog.blit(mMainBuffer.write);
            mMainBuffer.swap();
        }

        // Re-apply Z_N halo twist immediately so walls/nodal lines stay exact during strokes.
        applySymmetry('scalar', { silent: true });
        return true;
    }

    function splatColorLayer(opt = {}) {
        if (isPhaseTwistActive()) return splatPhaseTwist(opt);
        if (!mGLCtx || !mGLCtx.gl || !mLayers || !isColorSymActive()) return false;
        const gl = mGLCtx.gl;
        const prog = GL_programs.getProgram(gl, 'glSplatLayer');
        if (!prog) return false;

        const cs = mColorSym;
        const n = cs.n;
        const rawPt = Array.isArray(opt.point) ? opt.point : [0, 0];
        const radius = Math.max(0.01, Number(opt.radius) || 0.12);
        const strength = Math.max(0, Math.min(1, Number(opt.strength) ?? 0.85));
        const vortexMode = !!opt.vortexMode;
        const vortexTwist = Number.isFinite(opt.vortexTwist) ? opt.vortexTwist : 1.0;
        const vortexWave = Number.isFinite(opt.vortexWave) ? opt.vortexWave : 5.0;
        const exclusive = opt.exclusive !== false;
        const brushValue = Array.isArray(opt.value) ? opt.value : [1.0, 0.0];
        const screenColor = ((opt.layerIndex ?? mActiveClass) % n + n) % n;
        const unswapped = swapHome(screenColor, cs.placement || 0);

        // Fold cursor point into F and map screen color -> home layer inside F
        const stamps = [];
        if (mGroup && Array.isArray(cs.sidePerms) && cs.sidePerms.length > 0) {
            const folded = foldPointWithFrameAndPerm(mGroup, rawPt, cs.sidePerms, false);
            if (!folded.inDomain) return false;
            const homeLayer = (folded.invPerm && folded.invPerm.length === n)
                ? folded.invPerm[unswapped] : unswapped;
            stamps.push({ pt: folded.pnt, layer: homeLayer, twist: folded.det < 0 ? -vortexTwist : vortexTwist });

            // Also stamp immediate crown neighbor images near walls so strokes cross boundaries seamlessly
            const revTrs = (typeof mGroup.getReverseITransforms === 'function')
                ? mGroup.getReverseITransforms() : [];
            for (let g = 0; g < revTrs.length && g < cs.sidePerms.length; g++) {
                const nb = transformWithFrame(revTrs[g], folded.pnt);
                if (Math.abs(nb.pnt[0]) <= 1.25 && Math.abs(nb.pnt[1]) <= 1.25) {
                    const nbLayer = cs.sidePerms[g][homeLayer];
                    stamps.push({ pt: nb.pnt, layer: nbLayer, twist: (folded.det * nb.det) < 0 ? -vortexTwist : vortexTwist });
                }
            }
        } else {
            stamps.push({ pt: rawPt, layer: unswapped, twist: vortexTwist });
        }

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mLayers.width, mLayers.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);

        for (const st of stamps) {
            for (let s = 0; s < mLayers.sliceCount; s++) {
                prog.setUniforms({
                    uGLLayers:    mLayers.readTex,
                    uSliceIndex:  s,
                    uLayerCount:  mLayers.layerCount,
                    uTargetLayer: st.layer,
                    uPoint:       st.pt,
                    uRadius:      radius,
                    uStrength:    strength,
                    uBrushValue:  brushValue,
                    uVortexMode:  vortexMode,
                    uVortexTwist: st.twist,
                    uVortexWave:  vortexWave,
                    uExclusive:   exclusive,
                });
                prog.blit(mLayers.writeFBOs[s]);
            }
            mLayers.swap();
        }

        if (mPendingAuxLayers && mPendingAuxLayers.layerCount === mLayers.layerCount) {
            mPendingAuxLayers = null;
        }
        applySymmetry('layers', { silent: true });
        syncPreviewBuffer();
        return true;
    }

    // ── Snapshots & Binary Save/Load ─────────────────────────────────────────

    function readLayersFloat() {
        if (!mGLCtx || !mGLCtx.gl || !mLayers) return null;
        const gl = mGLCtx.gl;
        const { width, height, sliceCount } = mLayers;
        const sliceLen = 4 * width * height;
        const out = new Float32Array(sliceLen * sliceCount);
        const tmp = new Float32Array(sliceLen);
        for (let s = 0; s < sliceCount; s++) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, mLayers.readFBOs[s].fbo);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, tmp);
            out.set(tmp, s * sliceLen);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return out;
    }

    function writeLayersFloat(fa, width, height, layerCount) {
        if (!fa || !(width > 0) || !(height > 0)) return;
        if (!mGLCtx || !mGLCtx.gl) {
            mPendingAuxLayers = { fa, width, height, layerCount };
            return;
        }
        const gl = mGLCtx.gl;
        const layers = allocateLayers(width, height, layerCount, { preserve: false });
        if (!layers) return;
        const sliceLen = 4 * width * height;
        if (fa.length < sliceLen * layers.sliceCount) return;

        // Upload RGBA float into both read and write texture arrays while preserving pixelStore state
        const prevFlip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        const upload = (tex) => {
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
            if (layers.type === gl.FLOAT) {
                gl.texSubImage3D(
                    gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0,
                    width, height, layers.sliceCount,
                    gl.RGBA, gl.FLOAT, fa,
                );
            } else {
                // Convert Float32 -> Uint16 half-float fallback if needed
                const halfData = float32ToFloat16Array(fa.subarray(0, sliceLen * layers.sliceCount));
                gl.texSubImage3D(
                    gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0,
                    width, height, layers.sliceCount,
                    gl.RGBA, gl.HALF_FLOAT, halfData,
                );
            }
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        };
        upload(layers.readTex);
        upload(layers.writeTex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlip);
        syncPreviewBuffer();
    }

    function captureAuxSnapshot() {
        if (!isColorSymActive() || !mLayers) return null;
        const data = readLayersFloat();
        if (!data) return null;
        return {
            width:      mLayers.width,
            height:     mLayers.height,
            layerCount: mLayers.layerCount,
            data,
        };
    }

    function restoreAuxSnapshot(snap) {
        if (!snap || !snap.data) return;
        writeLayersFloat(snap.data, snap.width, snap.height, snap.layerCount);
    }

    function getAuxBufferData() {
        if (!isColorSymActive() || !mLayers) return null;
        const { width, height, sliceCount, layerCount } = mLayers;
        return {
            glLayers: {
                layerCount,
                sliceCount,
                data: saveBufferData({
                    name:          'GinzburgLandau.glLayers',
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
        if (!aux || !aux.glLayers || !aux.glLayers.data) return;
        const info = aux.glLayers;
        const layerCount = info.layerCount | 0;
        const sliceCount = Math.max(1, info.sliceCount | 0);
        if (layerCount < 2) return;
        loadBufferData(info.data, {
            name: 'GinzburgLandau.glLayers',
            writeData: (fa, width, height) => {
                const h = Math.floor(height / sliceCount);
                // SymRenderer applies `pattern` before `symmetry`; when switching groups,
                // cosets may fail against the old group and dispose mLayers before the new
                // group arrives. Keep a copy pending until matching color symmetry activates.
                const canUploadNow = !!(mGLCtx && mGLCtx.gl && isColorSymActive() && mColorSym.n === layerCount);
                if (!canUploadNow || isLoading()) {
                    mPendingAuxLayers = { fa: new Float32Array(fa), width, height: h, layerCount };
                } else {
                    mPendingAuxLayers = null;
                }
                if (canUploadNow) {
                    writeLayersFloat(fa, width, h, layerCount);
                }
            },
            writeLegacy: (d) => {
                const fa = str2fa(d.buffer);
                const h = Math.floor(d.height / sliceCount);
                const canUploadNow = !!(mGLCtx && mGLCtx.gl && isColorSymActive() && mColorSym.n === layerCount);
                if (!canUploadNow || isLoading()) {
                    mPendingAuxLayers = { fa: new Float32Array(fa), width: d.width, height: h, layerCount };
                } else {
                    mPendingAuxLayers = null;
                }
                if (canUploadNow) {
                    writeLayersFloat(fa, d.width, h, layerCount);
                }
            },
        });
    }

    // ── PatternData & ComplexColorLayers descriptor ──────────────────────────

    function getComplexColorLayers() {
        if (isPhaseTwistActive() && mMainBuffer) {
            const cs = mColorSym;
            const st = resolveColorStyle();
            return {
                mode:             'phase-twist',
                texture:          mMainBuffer.read,
                n:                cs.n,
                generatorPerms:   cs.generatorPerms,
                sidePerms:        cs.sidePerms,
                placement:        0,
                hasExternalStyle: true,
                inks:             st.inks,
                waveMode:         st.waveMode,
                phaseOffset:      st.phaseOffset,
                waveFreq:         st.waveFreq,
                waveGain:         st.waveGain,
                colors:           st.colors,
                alphas:           st.alphas,
                mask:             st.mask,
                paper:            st.paper,
            };
        }
        if (!isColorSymActive() || !mLayers) return null;
        const cs = mColorSym;
        const st = resolveColorStyle();
        return {
            mode:             'subgroup',
            texture:          mLayers.readTex,
            n:                cs.n,
            generatorPerms:   cs.generatorPerms,
            sidePerms:        cs.sidePerms,
            placement:        cs.placement,
            hasExternalStyle: true,
            inks:             st.inks,
            waveMode:         st.waveMode,
            phaseOffset:      st.phaseOffset,
            waveFreq:         st.waveFreq,
            waveGain:         st.waveGain,
            colors:           st.colors,
            alphas:           st.alphas,
            mask:             st.mask,
            paper:            st.paper,
        };
    }

    function getFieldSpecs(mainBuffer) {
        const primary = mainBuffer || mMainBuffer;
        const fields = [];
        const cpx = getComplexColorLayers();
        if (cpx) {
            const spec = fieldSpecFromComplexLayers(cpx, cpx.mode === 'phase-twist' ? 'gl_phase' : 'a_layers');
            if (spec) {
                spec.styleHint = { ...(spec.styleHint || {}), source: 'layer' };
                fields.push(spec);
            }
        }
        if (primary) {
            fields.push(fieldSpecFromBufferComponent('gl', primary, {
                label:         'Ginzburg-Landau (Re A, Im A)',
                kind:          'complex',
                channels:      [0, 1],
                channelLabels: ['Re A', 'Im A'],
                domain:        'complex',
                defaultRange:  [-1, 1],
            }));
        }
        if (isColorSymActive() && mDiagBuffer) {
            fields.push(fieldSpecFromBufferComponent('diagnostics', mDiagView, {
                label:         'Diagnostics (||A||^2, coherence)',
                kind:          'scalar',
                channels:      [0, 1],
                channelLabels: ['||A||^2', 'coherence'],
                domain:        'unbounded',
                defaultRange:  [0, 2],
            }));
        }
        return fields;
    }

    function getPatternData(mainBuffer) {
        const primary = mainBuffer || mMainBuffer;
        const components = [{ name: 'gl', buffer: primary }];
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
            { id: 'gl', kind: 'buffer', children: [] },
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
        mPendingAuxLayers = null;
    }

    function clearColorLayers() {
        mPendingAuxLayers = null;
        if (!mGLCtx || !mGLCtx.gl) return false;
        if (isPhaseTwistActive() && mMainBuffer) {
            const gl = mGLCtx.gl;
            gl.clearColor(0, 0, 0, 0);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mMainBuffer.read.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mMainBuffer.write.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
            return true;
        }
        if (!mLayers || !isColorSymActive()) return false;
        const gl = mGLCtx.gl;
        gl.clearColor(0, 0, 0, 0);
        for (let s = 0; s < mLayers.sliceCount; s++) {
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mLayers.readFBOs[s].fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mLayers.writeFBOs[s].fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        syncPreviewBuffer();
        return true;
    }

    function dispose(gl) {
        const g = gl || mGLCtx?.gl;
        if (!g) return;
        disposeLayers(g);
        disposeDiagnostics(g);
        disposeFoldLut(g);
        disposeKleinianTex(g);
        mPendingAuxLayers = null;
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
        getGroup:                () => mGroup,
        getGroupTables:          () => mGroupTables,
        getDomainBounds:         () => mDomainBounds,
        setMetricParams,
        getMetricParams:         () => mMetricParams,
        getMetricTexture,
        usesManualFilter:        () => mManualFilter,
        isColorSymActive,
        isPhaseTwistActive,
        isAnyColorSymActive,
        getColorSymState,
        setColorSymState,
        getColorStyle:           resolveColorStyle,
        setColorStyleGetter:     (fn) => { mGetColorStyle = fn; },
        getLayerCount,
        getLayersBuffer,
        getDiagnosticsBuffer:    () => (isColorSymActive() && mDiagBuffer ? mDiagView : null),
        ensureFoldLut,
        invalidateFoldLut,
        getDummyUintTex,
        syncPreviewBuffer,
        splatColorLayer,
        clearColorLayers,
        applySymmetry,
        requestReinit:           () => api?.requestReinit?.(),
        isLoading,
        notifyImageChanged:      () => api?.notifyImageChanged?.(),
        beginBufferEdit:         (label) => api?.beginBufferEdit?.(label),
        markBufferDirty:         () => api?.markBufferDirty?.(),
        endBufferEdit:           () => api?.endBufferEdit?.(),
        hasActiveSymmetrization,
        getActiveClass:          () => mActiveClass,
        setActiveClass:          (k) => {
            const n = getLayerCount();
            mActiveClass = ((k | 0) % n + n) % n;
            if (mOnClassChange) mOnClassChange(mActiveClass);
        },
        setOnClassChange:        (fn) => { mOnClassChange = fn; },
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

// Minimal IEEE-754 float32 -> float16 encoder for RGBA16F upload fallback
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
        if (exp <= 0) {
            out[i] = sign;
        } else if (exp >= 31) {
            out[i] = sign | 0x7c00;
        } else {
            out[i] = sign | (exp << 10) | (mant >> 13);
        }
    }
    return out;
}
