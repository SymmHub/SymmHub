/**
 * GrayScottContext.js
 *
 * Shared multi-buffer simulation context for Shared-Substrate Color-Symmetric
 * Gray-Scott (Family 1: 1 U + N V_k, plus optional Family 3 conservative cyclic
 * Rock-Paper-Scissors invasion when pi(G) <= Z_N, N >= 3).
 *
 * Zero VRAM overhead when color symmetry is OFF (`colorMode === 'off'`):
 *   - Primary buffer aliases PipelineManager's RG32F DoubleFBO holding (U, V).
 *   - `mUBuffer` (ping-pong RG32F/RG16F: .r = U, .g = S),
 *     `mVLayers` (ping-pong RGBA32F/RGBA16F TEXTURE_2D_ARRAY of depth ceil(N/4),
 *     packing 4 real activators per slice), and
 *     `mDiagBuffer` (single-sided RG32F/RG16F: .r = S, .g = wallEntropy)
 *     are allocated lazily ONLY when `colorMode === 'subgroup'` (2 <= N <= 24).
 *   - `mFoldLut` (MRT RGBA32F geom + RGBA32UI invPerm) caches the static
 *     simulation-grid orbifold fold once per group/subgroup/metric change so
 *     every-substep halo symmetrization has zero folding loops and zero blur.
 */

import {
    makeMultiComponentPatternData,
    initFragments,
    GS_programs,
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

/**
 * Pure check: returns true iff every permutation p in `perms` is a pure cyclic
 * shift p[k] = (k + s_p) mod N (required for cyclic Rock-Paper-Scissors
 * chasing k-1 vs k+1 to commute identically with the color group).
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
 * Resolve a cyclic Z_N (N >= 2) or dihedral D_N (N >= 3, including non-abelian
 * S_3 ~= D_3 on *632 index-3!) permutation action into the canonical regular
 * N-gon basis where every permutation obeys p[m] = (s + r * m) mod N with
 * r in {+1, -1}. Returns null for non-dihedral groups (e.g. Z_2 x Z_2, S_4).
 */
export function resolveDihedralCharacter(perms, n) {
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

    const compose = (a, b) => {
        const out = new Array(n);
        for (let k = 0; k < n; k++) out[k] = a[b[k]];
        return out;
    };
    const keyOf = (p) => p.join(',');

    // Fast path: already canonical cyclic/dihedral
    const checkCanonical = (list) => {
        let hasRefl = false;
        let hasNonTrivial = false;
        for (let i = 0; i < list.length; i++) {
            const p = list[i];
            const s = p[0] | 0;
            if (s !== 0) hasNonTrivial = true;
            const rRaw = (p[1] - s + n) % n;
            const r = (rRaw === 1) ? 1 : ((n >= 3 && rRaw === n - 1) ? -1 : 0);
            if (r === 0) return null;
            if (n >= 3 && r === -1) hasRefl = true;
            for (let m = 0; m < n; m++) {
                const expected = ((s + r * m) % n + n) % n;
                if (p[m] !== expected) return null;
            }
        }
        return hasNonTrivial ? { hasRefl } : null;
    };

    const maxSize = (n === 2) ? 2 : 2 * n;
    const identity = Array.from({ length: n }, (_, k) => k);
    const seen = new Map([[keyOf(identity), identity]]);
    const queue = [identity];
    while (queue.length > 0 && seen.size <= maxSize) {
        const cur = queue.shift();
        for (let i = 0; i < perms.length; i++) {
            const nxt = compose(perms[i], cur);
            const k = keyOf(nxt);
            if (!seen.has(k)) {
                seen.set(k, nxt);
                queue.push(nxt);
                if (seen.size > maxSize) return null;
            }
        }
    }
    if (seen.size < n) return null;

    // Must contain an n-cycle rotation generator (excludes Z_2 x Z_2, etc.).
    let rotGen = null;
    for (const p of seen.values()) {
        let cur = 0, steps = 0;
        do { cur = p[cur]; steps++; } while (cur !== 0 && steps <= n);
        if (steps === n) { rotGen = p; break; }
    }
    if (!rotGen) return null;

    // Check fast canonical basis first (preserves user's 0..N-1 labeling if valid)
    const fast = checkCanonical(perms);
    if (fast) {
        const id = Array.from({ length: n }, (_, k) => k);
        return {
            order:        n,
            kind:         fast.hasRefl ? 'dihedral' : 'cyclic',
            isDihedral:   fast.hasRefl,
            relabel:      id,
            invRelabel:   id,
            canonicalize: (list) => list.map(p => p.slice()),
        };
    }

    // Relabel into the orbit of the n-cycle generator: v_m = rotGen^m(0)
    const relabel = new Array(n);
    const invRelabel = new Array(n);
    let cur = 0;
    for (let m = 0; m < n; m++) {
        relabel[m] = cur;
        invRelabel[cur] = m;
        cur = rotGen[cur];
    }
    const canonicalize = (list) => list.map(p => {
        const out = new Array(n);
        for (let m = 0; m < n; m++) out[m] = invRelabel[p[relabel[m]]];
        return out;
    });
    const canonPerms = canonicalize(perms);
    const verified = checkCanonical(canonPerms);
    if (!verified) return null;

    return {
        order:        n,
        kind:         verified.hasRefl ? 'dihedral' : 'cyclic',
        isDihedral:   verified.hasRefl,
        relabel,
        invRelabel,
        canonicalize,
    };
}

/**
 * Apply canonical dihedral/cyclic character twist T_q(Z) = exp(+i 2pi q[0]/N) * Z^(r_q).
 * This is an exact homomorphism D_N -> O(2) (for both rotations r=+1 and reflections r=-1),
 * so the inverse of T_perm is simply T_invPerm = applyDihedralTwistVec(z, invPerm, n, allowDihedral).
 */
function applyDihedralTwistVec(z, perm, n, allowDihedral) {
    if (!Array.isArray(perm) || perm.length < n || n < 2) return [z[0], z[1]];
    const s = perm[0] | 0;
    let zy = z[1];
    if (allowDihedral && n >= 3 && ((perm[1] - s + n) % n) === (n - 1)) {
        zy = -zy;
    }
    const ang = (2 * Math.PI * s) / n;
    const cs = Math.cos(ang), sn = Math.sin(ang);
    return [z[0] * cs - zy * sn, z[0] * sn + zy * cs];
}

/**
 * Estimate the centroid and bounding radius of the group's fundamental domain
 * inside simulation coordinates [-1, 1]^2 (supports Wallpaper, Poincaré disk,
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
 * Create a GrayScottContext bound to PipelineManager's lifecycle API.
 */
export function createGrayScottContext(api = {}) {
    let mGLCtx        = null;
    let mMainBuffer   = null;
    let mGroup        = null;
    let mGroupTables  = null;
    let mUseHalf      = false;
    let mManualFilter = false;

    // Color-symmetry state & lazy GPU resources
    let mColorSym      = null;
    let mGetColorStyle = api.getColorStyle || null;
    let mUBuffer       = null;  // subgroup: ping-pong RG32F/RG16F (.r = U, .g = S)
    let mVLayers      = null;  // subgroup: ping-pong RGBA32F/RGBA16F TEXTURE_2D_ARRAY (depth ceil(N/4))
    let mPhaseBuffer  = null;  // phase-twist: single ping-pong RGBA32F/RGBA16F (.r = U, .g = ReZ, .b = ImZ)
    let mDiagBuffer   = null;  // single-sided RG32F/RG16F
    const mDiagView   = {
        get read()   { return mDiagBuffer; },
        get width()  { return mDiagBuffer ? mDiagBuffer.width : 0; },
        get height() { return mDiagBuffer ? mDiagBuffer.height : 0; },
    };
    let mActiveClass  = 0;
    let mOnClassChange = null;
    let mDomainBounds = { center: [0, 0], radius: 0.45 };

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
    let mPendingPhase   = null;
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

    // ── GPU allocation & disposal ────────────────────────────────────────────

    function disposeSubstrate(gl) {
        if (!gl || !mUBuffer) return;
        try {
            if (mUBuffer.read?.texture)  gl.deleteTexture(mUBuffer.read.texture);
            if (mUBuffer.write?.texture) gl.deleteTexture(mUBuffer.write.texture);
            if (mUBuffer.read?.fbo)      gl.deleteFramebuffer(mUBuffer.read.fbo);
            if (mUBuffer.write?.fbo)     gl.deleteFramebuffer(mUBuffer.write.fbo);
        } catch (_) { /* ignore */ }
        mUBuffer = null;
    }

    function disposeVLayers(gl) {
        if (!gl || !mVLayers) return;
        try {
            if (mVLayers.readTex)  gl.deleteTexture(mVLayers.readTex);
            if (mVLayers.writeTex) gl.deleteTexture(mVLayers.writeTex);
            for (const t of (mVLayers.readFBOs || []))  if (t?.fbo) gl.deleteFramebuffer(t.fbo);
            for (const t of (mVLayers.writeFBOs || [])) if (t?.fbo) gl.deleteFramebuffer(t.fbo);
        } catch (_) { /* ignore */ }
        mVLayers = null;
    }

    function disposePhaseBuffer(gl) {
        if (!gl || !mPhaseBuffer) return;
        try {
            if (mPhaseBuffer.read?.texture)  gl.deleteTexture(mPhaseBuffer.read.texture);
            if (mPhaseBuffer.write?.texture) gl.deleteTexture(mPhaseBuffer.write.texture);
            if (mPhaseBuffer.read?.fbo)      gl.deleteFramebuffer(mPhaseBuffer.read.fbo);
            if (mPhaseBuffer.write?.fbo)     gl.deleteFramebuffer(mPhaseBuffer.write.fbo);
        } catch (_) { /* ignore */ }
        mPhaseBuffer = null;
    }

    function makeRGBAFBO(gl, width, height, fmt, r = 1, g = 0, b = 0, a = 1) {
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
        gl.clearColor(r, g, b, a);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, null);
        return {
            texture, fbo, width, height,
            texelSizeX: 1 / width, texelSizeY: 1 / height,
            attach(id) { gl.activeTexture(gl.TEXTURE0 + id); gl.bindTexture(gl.TEXTURE_2D, texture); return id; },
        };
    }

    function ensurePhaseBuffer(width, height) {
        if (!mGLCtx?.gl) return null;
        const gl = mGLCtx.gl;
        if (mPhaseBuffer && mPhaseBuffer.width === width && mPhaseBuffer.height === height) return mPhaseBuffer;
        const fmt = resolveFloatFormats(mGLCtx);
        disposePhaseBuffer(gl);
        const read  = makeRGBAFBO(gl, width, height, fmt, 1, 0, 0, 1);
        const write = makeRGBAFBO(gl, width, height, fmt, 1, 0, 0, 1);
        mPhaseBuffer = {
            read, write, width, height,
            internalFormat: fmt.rgbaIntFmt, type: fmt.type,
            swap() { const t = this.read; this.read = this.write; this.write = t; },
        };
        return mPhaseBuffer;
    }

    function readPhaseFloat() {
        if (!mGLCtx?.gl || !mPhaseBuffer?.read?.fbo) return null;
        const gl = mGLCtx.gl;
        if (typeof gl.readPixels !== 'function') return null;
        const { width, height } = mPhaseBuffer;
        try {
            const out = new Float32Array(width * height * 4);
            gl.bindFramebuffer(gl.FRAMEBUFFER, mPhaseBuffer.read.fbo);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, out);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return out;
        } catch (_) {
            try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); } catch (__) { /* ignore */ }
            return null;
        }
    }

    function writePhaseFloat(fa, width, height) {
        if (!fa || !(width > 0) || !(height > 0)) return;
        if (!mGLCtx?.gl) {
            mPendingPhase = { fa, width, height };
            return;
        }
        const gl = mGLCtx.gl;
        const pb = ensurePhaseBuffer(width, height);
        if (!pb || fa.length < width * height * 4) return;
        const payload = (pb.type === gl.FLOAT) ? fa : float32ToFloat16Array(fa.subarray(0, width * height * 4));
        const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        for (const side of [pb.read, pb.write]) {
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, side.texture);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, pb.type, payload);
        }
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        syncPreviewBuffer();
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

    function ensureSubstrate(width, height, options = {}) {
        if (!mGLCtx || !mGLCtx.gl) return null;
        const gl = mGLCtx.gl;
        if (mUBuffer && mUBuffer.width === width && mUBuffer.height === height) return mUBuffer;
        const fmt = resolveFloatFormats(mGLCtx);
        disposeSubstrate(gl);
        const read  = makeRGFBO(gl, width, height, fmt, 1.0, 0.0);
        const write = makeRGFBO(gl, width, height, fmt, 1.0, 0.0);
        mUBuffer = {
            read,
            write,
            width,
            height,
            internalFormat: fmt.rgIntFmt,
            type:           fmt.type,
            swap() {
                const t = this.read; this.read = this.write; this.write = t;
            },
        };
        if (options.initData) {
            uploadSubstrateData(gl, options.initData, width, height);
        }
        return mUBuffer;
    }

    function ensureDiagBuffer(width, height) {
        if (!mGLCtx || !mGLCtx.gl) return null;
        const gl = mGLCtx.gl;
        if (typeof gl.createFramebuffer !== 'function' || typeof gl.framebufferTexture2D !== 'function') return null;
        if (mDiagBuffer && mDiagBuffer.width === width && mDiagBuffer.height === height) return mDiagBuffer;
        disposeDiagnostics(gl);
        const fmt = resolveFloatFormats(mGLCtx);
        mDiagBuffer = makeRGFBO(gl, width, height, fmt, 0.0, 0.0);
        return mDiagBuffer;
    }

    function readSubstrateRG() {
        if (!mGLCtx || !mGLCtx.gl || !mUBuffer || !mUBuffer.read?.fbo) return null;
        const gl = mGLCtx.gl;
        if (typeof gl.readPixels !== 'function') return null;
        const { width, height } = mUBuffer;
        try {
            const raw = new Float32Array(width * height * 4);
            gl.bindFramebuffer(gl.FRAMEBUFFER, mUBuffer.read.fbo);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, raw);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const out = new Float32Array(width * height * 2);
            for (let i = 0; i < width * height; i++) {
                out[2 * i]     = raw[4 * i];
                out[2 * i + 1] = raw[4 * i + 1];
            }
            return out;
        } catch (_) {
            try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); } catch (__) { /* ignore */ }
            return null;
        }
    }

    function uploadSubstrateData(gl, rgFloat, width, height) {
        if (!mUBuffer || !rgFloat || rgFloat.length < width * height * 2) return;
        const payload = (mUBuffer.type === gl.FLOAT) ? rgFloat : float32ToFloat16Array(rgFloat.subarray(0, width * height * 2));
        const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        for (const side of [mUBuffer.read, mUBuffer.write]) {
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, side.texture);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RG, mUBuffer.type, payload);
        }
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
    }

    function readScalarIntoUV0(gl, mainBuf, width, height) {
        if (!gl || !mainBuf?.read?.fbo) return null;
        if (mainBuf.width !== width || mainBuf.height !== height) return null;
        if (typeof gl.readPixels !== 'function') return null;
        try {
            const raw = new Float32Array(width * height * 4);
            gl.bindFramebuffer(gl.FRAMEBUFFER, mainBuf.read.fbo);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, raw);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const uData = new Float32Array(width * height * 2);
            const vSlice0 = new Float32Array(width * height * 4);
            let anyV = false;
            for (let i = 0; i < width * height; i++) {
                const u = raw[4 * i];
                const v = Math.max(0, raw[4 * i + 1]);
                uData[2 * i]     = u;
                uData[2 * i + 1] = v;
                vSlice0[4 * i]   = v;
                if (v > 1e-5) anyV = true;
            }
            return anyV ? { uData, vSlice0 } : null;
        } catch (_) {
            try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); } catch (__) { /* ignore */ }
            return null;
        }
    }

    function writeDominantLayerToMainBuffer(gl, uBuf, vLayers, mainBuf) {
        if (!gl || !uBuf || !vLayers || !mainBuf?.read || !mainBuf?.write) return false;
        if (mainBuf.width !== vLayers.width || mainBuf.height !== vLayers.height) return false;
        const uData = readSubstrateRG();
        const vData = readVLayersFloat();
        if (!uData || !vData) return false;
        const { width, height, layerCount } = vLayers;
        const count = width * height;
        const sliceLen = count * 4;
        const isRgba = mainBuf.internalFormat === gl.RGBA32F || mainBuf.internalFormat === gl.RGBA16F;
        const out = new Float32Array(count * (isRgba ? 4 : 2));
        for (let i = 0; i < count; i++) {
            const u = uData[2 * i];
            let maxV = 0;
            for (let k = 0; k < layerCount; k++) {
                const s = k >> 2;
                const ch = k & 3;
                const v = vData[s * sliceLen + i * 4 + ch];
                if (v > maxV) maxV = v;
            }
            if (isRgba) {
                out[4 * i]     = u;
                out[4 * i + 1] = maxV;
                out[4 * i + 3] = 1;
            } else {
                out[2 * i]     = u;
                out[2 * i + 1] = maxV;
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
        if (!mGLCtx || !mGLCtx.gl) return null;
        const gl = mGLCtx.gl;
        const n = Math.max(2, Math.min(MAX_COLORS_COUNT, layerCount | 0));
        const sliceCount = Math.ceil(n / 4);

        if (mVLayers && mVLayers.width === width && mVLayers.height === height
            && mVLayers.sliceCount === sliceCount && mVLayers.layerCount === n
            && mUBuffer && mUBuffer.width === width && mUBuffer.height === height) {
            return mVLayers;
        }

        const preserve = (options.preserve !== undefined) ? !!options.preserve : !isLoading();
        let prevV = null;
        let prevU = null;
        let prevScalar = null;
        if (preserve) {
            if (mVLayers && mVLayers.width === width && mVLayers.height === height) {
                const vData = readVLayersFloat();
                if (vData) prevV = { layerCount: mVLayers.layerCount, sliceCount: mVLayers.sliceCount, data: vData };
                prevU = readSubstrateRG();
            } else if (!mVLayers && mMainBuffer) {
                prevScalar = readScalarIntoUV0(gl, mMainBuffer, width, height);
            }
        }

        disposeVLayers(gl);
        ensureSubstrate(width, height);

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

        const readTex   = makeTexArray();
        const writeTex  = makeTexArray();
        const readFBOs  = makeSliceFBOs(readTex);
        const writeFBOs = makeSliceFBOs(writeTex);

        mVLayers = {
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

        const sliceLen = width * height * 4;
        if (prevV && prevV.data) {
            if (prevU) uploadSubstrateData(gl, prevU, width, height);
            const keepN = Math.min(prevV.layerCount, n);
            const copySlices = Math.min(prevV.sliceCount, sliceCount, Math.ceil(keepN / 4));
            if (copySlices > 0) {
                const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                for (let s = 0; s < copySlices; s++) {
                    const sub = new Float32Array(prevV.data.subarray(s * sliceLen, (s + 1) * sliceLen));
                    const validCh = keepN - s * 4;
                    if (validCh < 4) {
                        for (let i = 0; i < width * height; i++) {
                            const base = i * 4;
                            for (let ch = validCh; ch < 4; ch++) sub[base + ch] = 0;
                        }
                    }
                    const payload = (mVLayers.type === gl.FLOAT) ? sub : float32ToFloat16Array(sub);
                    for (const tex of [mVLayers.readTex, mVLayers.writeTex]) {
                        gl.activeTexture(gl.TEXTURE0);
                        gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
                        gl.texSubImage3D(
                            gl.TEXTURE_2D_ARRAY, 0, 0, 0, s,
                            width, height, 1, gl.RGBA, mVLayers.type, payload,
                        );
                    }
                }
                gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
            }
        } else if (prevScalar) {
            uploadSubstrateData(gl, prevScalar.uData, width, height);
            const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            const payload = (mVLayers.type === gl.FLOAT)
                ? prevScalar.vSlice0 : float32ToFloat16Array(prevScalar.vSlice0);
            for (const tex of [mVLayers.readTex, mVLayers.writeTex]) {
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
                gl.texSubImage3D(
                    gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0,
                    width, height, 1, gl.RGBA, mVLayers.type, payload,
                );
            }
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        }

        return mVLayers;
    }

    // ── Fold LUT ─────────────────────────────────────────────────────────────

    function ensureFoldLutStorage(width, height) {
        if (!mGLCtx || !mGLCtx.gl) return null;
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
        if (!mGLCtx || !mGLCtx.gl || !mMainBuffer || !groupDataSampler) return null;
        const w = mMainBuffer.width;
        const h = mMainBuffer.height;
        const lut = ensureFoldLutStorage(w, h);
        if (!lut) return null;

        const key = `${w}x${h}|${groupKey || ''}|${permKey || ''}|${iterations | 0}|${mMetricKey}`;
        if (mFoldLutKey === key) return lut;

        const gl = mGLCtx.gl;
        const prog = GS_programs.getProgram(gl, 'gsFoldLut');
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
        } else if (isPhaseTwistActive() && mMainBuffer) {
            ensurePhaseBuffer(mMainBuffer.width, mMainBuffer.height);
            ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
        }
        if (mPendingAux && (!isColorSymActive() || mColorSym.n === mPendingAux.layerCount)) {
            const p = mPendingAux;
            mPendingAux = null;
            applyPendingAux(p);
        }
        if (mPendingPhase && isPhaseTwistActive()) {
            const pp = mPendingPhase;
            mPendingPhase = null;
            writePhaseFloat(pp.fa, pp.width, pp.height);
        }
    }

    function onResize(mainBuffer) {
        mMainBuffer = mainBuffer;
        invalidateFoldLut();
        if (mGLCtx && mMainBuffer) {
            if (isColorSymActive()) {
                allocateLayers(mMainBuffer.width, mMainBuffer.height, mColorSym.n);
                ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
            } else if (isPhaseTwistActive()) {
                ensurePhaseBuffer(mMainBuffer.width, mMainBuffer.height);
                ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
            }
        }
    }

    function resamplePose({ map, newSize, runResample }) {
        if (!mGLCtx || !mGLCtx.gl || typeof runResample !== 'function') return;
        if (isPhaseTwistActive() && mPhaseBuffer) {
            const gl = mGLCtx.gl;
            const fmt = resolveFloatFormats(mGLCtx);
            const oldP = mPhaseBuffer;
            const newRead  = makeRGBAFBO(gl, newSize, newSize, fmt, 1, 0, 0, 1);
            const newWrite = makeRGBAFBO(gl, newSize, newSize, fmt, 1, 0, 0, 1);
            runResample({ source: oldP.read.texture, isArray: false, target: newRead,  width: newSize, height: newSize, map, hasGroup: false, isVector: false });
            runResample({ source: oldP.read.texture, isArray: false, target: newWrite, width: newSize, height: newSize, map, hasGroup: false, isVector: false });
            disposePhaseBuffer(gl);
            mPhaseBuffer = {
                read: newRead, write: newWrite, width: newSize, height: newSize,
                internalFormat: fmt.rgbaIntFmt, type: fmt.type,
                swap() { const t = this.read; this.read = this.write; this.write = t; },
            };
            invalidateFoldLut();
            ensureDiagBuffer(newSize, newSize);
            return;
        }
        if (!isColorSymActive() || !mVLayers || !mUBuffer) return;
        const gl = mGLCtx.gl;
        const fmt = resolveFloatFormats(mGLCtx);

        // Resample substrate U buffer
        const oldU = mUBuffer;
        const newURead  = makeRGFBO(gl, newSize, newSize, fmt, 1.0, 0.0);
        const newUWrite = makeRGFBO(gl, newSize, newSize, fmt, 1.0, 0.0);
        runResample({ source: oldU.read.texture, isArray: false, target: newURead,  width: newSize, height: newSize, map, hasGroup: false, isVector: false });
        runResample({ source: oldU.read.texture, isArray: false, target: newUWrite, width: newSize, height: newSize, map, hasGroup: false, isVector: false });
        disposeSubstrate(gl);
        mUBuffer = {
            read: newURead, write: newUWrite, width: newSize, height: newSize,
            internalFormat: fmt.rgIntFmt, type: fmt.type,
            swap() { const t = this.read; this.read = this.write; this.write = t; },
        };

        // Resample packed V slices
        const src = mVLayers;
        const { sliceCount, layerCount, internalFormat, type } = src;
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
            runResample({ source: src.readTex, isArray: true, srcLayer: s, target: readFBOs[s],  width: newSize, height: newSize, map, hasGroup: false, isVector: false });
            runResample({ source: src.readTex, isArray: true, srcLayer: s, target: writeFBOs[s], width: newSize, height: newSize, map, hasGroup: false, isVector: false });
        }
        disposeVLayers(gl);
        mVLayers = {
            readTex, writeTex, readFBOs, writeFBOs,
            width: newSize, height: newSize, layerCount, sliceCount,
            internalFormat, type,
            swap() {
                const t = this.readTex;  this.readTex  = this.writeTex;  this.writeTex  = t;
                const f = this.readFBOs; this.readFBOs = this.writeFBOs; this.writeFBOs = f;
            },
        };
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
        return isAnyColorSymActive() ? mColorSym.n : 1;
    }

    function getSubstrateBuffer() {
        if (!isColorSymActive()) return null;
        if (!mUBuffer && mGLCtx && mMainBuffer) {
            ensureSubstrate(mMainBuffer.width, mMainBuffer.height);
        }
        return mUBuffer;
    }

    function getLayersBuffer() {
        if (!isColorSymActive()) return null;
        if (!mVLayers && mGLCtx && mMainBuffer) {
            allocateLayers(mMainBuffer.width, mMainBuffer.height, mColorSym.n);
        }
        return mVLayers;
    }

    function getPhaseBuffer() {
        if (!isPhaseTwistActive()) return null;
        if (!mPhaseBuffer && mGLCtx && mMainBuffer) {
            ensurePhaseBuffer(mMainBuffer.width, mMainBuffer.height);
        }
        return mPhaseBuffer;
    }

    function setColorSymState(nextState) {
        const prev = mColorSym;
        const prevAny = !!(prev && prev.active && prev.n >= 2);
        const nextAny = !!(nextState && nextState.active && nextState.n >= 2);
        const prevMulti = prevAny && prev.mode !== 'phase-twist';
        const nextMulti = nextAny && nextState.mode !== 'phase-twist';
        const prevTwist = prevAny && prev.mode === 'phase-twist';
        const nextTwist = nextAny && nextState.mode === 'phase-twist';
        const prevMode = prevAny ? (prev.mode || 'subgroup') : 'off';
        const nextMode = nextAny ? (nextState.mode || 'subgroup') : 'off';
        const activeChanged = prevAny !== nextAny;
        const modeChanged = prevMode !== nextMode;
        const multiActiveChanged = prevMulti !== nextMulti;
        const layerCountChanged = (prevAny ? prev.n : 1) !== (nextAny ? nextState.n : 1);
        const prevCosetKey = prev?.placedCosets || prev?.cosets || '';
        const nextCosetKey = nextState?.placedCosets || nextState?.cosets || '';
        const cosetsChanged = prevCosetKey !== nextCosetKey;

        mColorSym = nextAny ? { ...nextState } : null;

        if (!nextMulti) {
            if (prevMulti && !nextTwist && !isLoading() && !mPendingAux && mGLCtx?.gl && mUBuffer && mVLayers && mMainBuffer) {
                writeDominantLayerToMainBuffer(mGLCtx.gl, mUBuffer, mVLayers, mMainBuffer);
            }
            if (mGLCtx?.gl) {
                disposeVLayers(mGLCtx.gl);
                disposeSubstrate(mGLCtx.gl);
                if (!nextTwist) disposeDiagnostics(mGLCtx.gl);
            }
        }
        if (!nextTwist) {
            if (mGLCtx?.gl) {
                disposePhaseBuffer(mGLCtx.gl);
                if (!nextMulti) disposeDiagnostics(mGLCtx.gl);
            }
        }

        if (!nextAny) {
            mActiveClass = 0;
        } else {
            if (mActiveClass >= nextState.n) {
                mActiveClass = 0;
                if (mOnClassChange) mOnClassChange(mActiveClass);
            }
            if (mGLCtx && mMainBuffer) {
                if (nextMulti) {
                    if (mPendingAux && mPendingAux.layerCount === nextState.n) {
                        const p = mPendingAux;
                        mPendingAux = null;
                        applyPendingAux(p);
                    } else {
                        allocateLayers(mMainBuffer.width, mMainBuffer.height, nextState.n);
                    }
                    ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
                } else if (nextTwist) {
                    if (mPendingPhase) {
                        const pp = mPendingPhase;
                        mPendingPhase = null;
                        writePhaseFloat(pp.fa, pp.width, pp.height);
                    } else {
                        ensurePhaseBuffer(mMainBuffer.width, mMainBuffer.height);
                    }
                    ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
                }
            }
        }

        if (activeChanged || modeChanged || layerCountChanged || cosetsChanged) {
            invalidateFoldLut();
        }

        return { activeChanged, modeChanged, multiActiveChanged, layerCountChanged, cosetsChanged };
    }

    // ── Preview composite ────────────────────────────────────────────────────

    function syncPreviewBuffer() {
        if (!mGLCtx?.gl || !mMainBuffer) return;
        const gl = mGLCtx.gl;
        if (typeof gl.createShader !== 'function') return;

        if (isPhaseTwistActive() && mPhaseBuffer) {
            const prog = GS_programs.getProgram(gl, 'gsPreviewPhaseTwist');
            if (prog) {
                gl.disable(gl.BLEND);
                gl.viewport(0, 0, mMainBuffer.width, mMainBuffer.height);
                prog.bind();
                prog.setUniforms(UV_QUAD_UNI);
                prog.setUniforms({ uPhaseBuffer: mPhaseBuffer.read });
                prog.blit(mMainBuffer.write);
                mMainBuffer.swap();
            }
            const diag = ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
            const dProg = diag ? GS_programs.getProgram(gl, 'gsDiagnosticsPhaseTwist') : null;
            if (diag && dProg) {
                gl.disable(gl.BLEND);
                gl.viewport(0, 0, diag.width, diag.height);
                dProg.bind();
                dProg.setUniforms(UV_QUAD_UNI);
                dProg.setUniforms({ uPhaseBuffer: mPhaseBuffer.read });
                dProg.blit(diag);
            }
            return;
        }

        if (!mUBuffer || !mVLayers || !isColorSymActive()) return;
        const prog = GS_programs.getProgram(gl, 'gsPreviewComposite');
        if (!prog) return;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mMainBuffer.width, mMainBuffer.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);
        prog.setUniforms({
            uSubstrate:  mUBuffer.read,
            uVLayers:    mVLayers.readTex,
            uLayerCount: mVLayers.layerCount,
            uSliceCount: mVLayers.sliceCount,
        });
        prog.blit(mMainBuffer.write);
        mMainBuffer.swap();

        const diag = ensureDiagBuffer(mMainBuffer.width, mMainBuffer.height);
        const diagProg = diag ? GS_programs.getProgram(gl, 'gsDiagnostics') : null;
        if (diag && diagProg) {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, diag.width, diag.height);
            diagProg.bind();
            diagProg.setUniforms(UV_QUAD_UNI);
            diagProg.setUniforms({
                uVLayers:    mVLayers.readTex,
                uLayerCount: mVLayers.layerCount,
                uSliceCount: mVLayers.sliceCount,
            });
            diagProg.blit(diag);
        }
    }

    // ── Interactive Brush Splat & Sampling ───────────────────────────────────

    function resolveColorStyle() {
        const n = getLayerCount();
        const ext = (typeof mGetColorStyle === 'function') ? mGetColorStyle(n, mColorSym) : null;
        return {
            inks:        ext?.inks || 'light',
            valueGain:   Number.isFinite(Number(ext?.valueGain)) && Number(ext.valueGain) > 0 ? Number(ext.valueGain) : 2.8,
            waveMode:    ext?.waveMode || 'amplitude',
            waveFreq:    Number.isFinite(Number(ext?.waveFreq)) && Number(ext.waveFreq) >= 0.5 ? Number(ext.waveFreq) : 1.0,
            phaseOffset: (mColorSym?.isDihedral) ? 0.0 : (Number.isFinite(Number(ext?.phaseOffset)) ? Number(ext.phaseOffset) : 0.0),
            paper:       Array.isArray(ext?.paper) ? ext.paper : [0, 0, 0, 0],
            colors:      Array.isArray(ext?.colors) ? ext.colors : null,
            paletteHex:  Array.isArray(ext?.paletteHex) ? ext.paletteHex : null,
            alphas:      ext?.alphas || null,
            mask:        typeof ext?.mask === 'string' ? ext.mask : '',
        };
    }

    function splatPhaseTwist(opt = {}) {
        if (!mGLCtx?.gl || !mPhaseBuffer || !isPhaseTwistActive()) return false;
        const gl = mGLCtx.gl;
        const prog = GS_programs.getProgram(gl, 'gsSplatPhaseTwist');
        if (!prog) return false;

        const cs = mColorSym;
        const st = resolveColorStyle();
        const n = cs.n;
        const rawPt = Array.isArray(opt.point) ? opt.point : [0, 0];
        const radius = Math.max(0.01, Number(opt.radius) || 0.08);
        const strength = Math.max(0, Math.min(1, Number(opt.strength) ?? 0.9));
        const eraseMode = !!opt.eraseMode;
        const brushU = Number.isFinite(opt.brushU) ? opt.brushU : 0.5;
        const brushV = Number.isFinite(opt.brushV) ? opt.brushV : 0.30;
        const screenColor = ((opt.layerIndex ?? mActiveClass) % n + n) % n;
        const phaseOffsetRad = (Number.isFinite(st.phaseOffset) ? st.phaseOffset : 0) * (Math.PI / 180);
        const targetAng = (2 * Math.PI * screenColor) / n - phaseOffsetRad;
        const screenZ = [brushV * Math.cos(targetAng), brushV * Math.sin(targetAng)];
        const allowDih = !!cs.isDihedral;

        const stamps = [];
        if (mGroup && Array.isArray(cs.sidePerms) && cs.sidePerms.length > 0) {
            const folded = foldPointWithFrameAndPerm(mGroup, rawPt, cs.sidePerms, false);
            if (!folded.inDomain) return false;
            const homeZ = applyDihedralTwistVec(screenZ, folded.invPerm, n, allowDih);
            stamps.push({ pt: folded.pnt, z: homeZ });

            const dirTrs = (typeof mGroup.getTransforms === 'function')
                ? mGroup.getTransforms() : [];
            for (let g = 0; g < dirTrs.length && g < cs.sidePerms.length; g++) {
                const nb = transformWithFrame(dirTrs[g], folded.pnt);
                if (Math.abs(nb.pnt[0]) <= 1.25 && Math.abs(nb.pnt[1]) <= 1.25) {
                    stamps.push({ pt: nb.pnt, z: applyDihedralTwistVec(homeZ, cs.sidePerms[g], n, allowDih) });
                }
            }
        } else {
            stamps.push({ pt: rawPt, z: screenZ });
        }

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mPhaseBuffer.width, mPhaseBuffer.height);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);
        for (const st of stamps) {
            prog.setUniforms({
                uPhaseBuffer: mPhaseBuffer.read,
                uPoint:       st.pt,
                uRadius:      radius,
                uStrength:    strength,
                uBrushU:      brushU,
                uBrushZ:      st.z,
                uEraseMode:   eraseMode,
            });
            prog.blit(mPhaseBuffer.write);
            mPhaseBuffer.swap();
        }
        mPendingPhase = null;
        applySymmetry('scalar', { silent: true });
        syncPreviewBuffer();
        return true;
    }

    function splatColorLayer(opt = {}) {
        if (isPhaseTwistActive()) return splatPhaseTwist(opt);
        if (!mGLCtx?.gl || !mUBuffer || !mVLayers || !isColorSymActive()) return false;
        const gl = mGLCtx.gl;
        const progU = GS_programs.getProgram(gl, 'gsSplatULayer');
        const progV = GS_programs.getProgram(gl, 'gsSplatVLayer');
        if (!progU || !progV) return false;

        const cs = mColorSym;
        const n = cs.n;
        const rawPt = Array.isArray(opt.point) ? opt.point : [0, 0];
        const radius = Math.max(0.01, Number(opt.radius) || 0.12);
        const strength = Math.max(0, Math.min(1, Number(opt.strength) ?? 0.9));
        const eraseMode = !!opt.eraseMode;
        const exclusive = opt.exclusive !== false;
        const brushU = Number.isFinite(opt.brushU) ? opt.brushU : 0.5;
        const brushV = Number.isFinite(opt.brushV) ? opt.brushV : 0.30;
        const screenColor = ((opt.layerIndex ?? mActiveClass) % n + n) % n;
        const unswapped = swapHome(screenColor, cs.placement || 0);

        const stamps = [];
        if (mGroup && Array.isArray(cs.sidePerms) && cs.sidePerms.length > 0) {
            const folded = foldPointWithFrameAndPerm(mGroup, rawPt, cs.sidePerms, false);
            if (!folded.inDomain) return false;
            const homeLayer = (folded.invPerm && folded.invPerm.length === n)
                ? folded.invPerm[unswapped] : unswapped;
            stamps.push({ pt: folded.pnt, layer: homeLayer });

            const dirTrs = (typeof mGroup.getTransforms === 'function')
                ? mGroup.getTransforms() : [];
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
        gl.viewport(0, 0, mVLayers.width, mVLayers.height);

        for (const st of stamps) {
            progU.bind();
            progU.setUniforms(UV_QUAD_UNI);
            progU.setUniforms({
                uSubstrate: mUBuffer.read,
                uPoint:     st.pt,
                uRadius:    radius,
                uStrength:  strength,
                uBrushU:    brushU,
                uEraseMode: eraseMode,
            });
            progU.blit(mUBuffer.write);

            progV.bind();
            progV.setUniforms(UV_QUAD_UNI);
            for (let s = 0; s < mVLayers.sliceCount; s++) {
                progV.setUniforms({
                    uVLayers:     mVLayers.readTex,
                    uSliceIndex:  s,
                    uLayerCount:  mVLayers.layerCount,
                    uTargetLayer: st.layer,
                    uPoint:       st.pt,
                    uRadius:      radius,
                    uStrength:    strength,
                    uBrushV:      brushV,
                    uExclusive:   exclusive,
                    uEraseMode:   eraseMode,
                });
                progV.blit(mVLayers.writeFBOs[s]);
            }

            mUBuffer.swap();
            mVLayers.swap();
        }

        if (mPendingAux && mPendingAux.layerCount === mVLayers.layerCount) {
            mPendingAux = null;
        }
        applySymmetry('layers', { silent: true });
        syncPreviewBuffer();
        return true;
    }

    function clearColorLayers() {
        mPendingAux = null;
        mPendingPhase = null;
        if (!mGLCtx?.gl) return false;
        if (isPhaseTwistActive() && mPhaseBuffer) {
            const gl = mGLCtx.gl;
            gl.clearColor(1.0, 0.0, 0.0, 1.0);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mPhaseBuffer.read.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mPhaseBuffer.write.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
            syncPreviewBuffer();
            return true;
        }
        if (!mUBuffer || !mVLayers || !isColorSymActive()) return false;
        const gl = mGLCtx.gl;
        gl.clearColor(1.0, 0.0, 0.0, 1.0);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mUBuffer.read.fbo);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mUBuffer.write.fbo);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.clearColor(0.0, 0.0, 0.0, 0.0);
        for (let s = 0; s < mVLayers.sliceCount; s++) {
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mVLayers.readFBOs[s].fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mVLayers.writeFBOs[s].fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        syncPreviewBuffer();
        return true;
    }

    /**
     * Sample { u, classes } at simulation coordinate `simPnt` in screen color order
     * (used by PickTool for live per-class concentration readout & click-to-pick).
     */
    function sampleColorLayersAt(simPnt) {
        if (!mGLCtx?.gl || !simPnt) return null;
        const gl = mGLCtx.gl;
        if (typeof gl.readPixels !== 'function') return null;

        if (isPhaseTwistActive() && mPhaseBuffer) {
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
            const px = Math.max(0, Math.min(mPhaseBuffer.width - 1, Math.floor(u * mPhaseBuffer.width)));
            const py = Math.max(0, Math.min(mPhaseBuffer.height - 1, Math.floor(v * mPhaseBuffer.height)));
            const pix = new Float32Array(4);
            gl.bindFramebuffer(gl.FRAMEBUFFER, mPhaseBuffer.read.fbo);
            gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, pix);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const zRot = applyDihedralTwistVec([pix[1], pix[2]], perm, n, !!cs.isDihedral);
            const amp = Math.hypot(zRot[0], zRot[1]);
            let phi = Math.atan2(zRot[1], zRot[0]);
            if (phi < 0) phi += 2 * Math.PI;
            const st = resolveColorStyle();
            const phaseOffsetRad = (Number.isFinite(st.phaseOffset) ? st.phaseOffset : 0) * (Math.PI / 180);
            let shifted = (phi + phaseOffsetRad) % (2 * Math.PI);
            if (shifted < 0) shifted += 2 * Math.PI;
            const dominantClass = Math.round((shifted / (2 * Math.PI)) * n) % n;
            const classes = new Array(n).fill(0);
            if (amp > 1e-5) classes[dominantClass] = amp;
            return {
                u: pix[0],
                amp,
                phiDeg: (phi * 180) / Math.PI,
                dominantClass,
                classes,
            };
        }

        if (!mUBuffer || !mVLayers || !isColorSymActive()) return null;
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
        const px = Math.max(0, Math.min(mVLayers.width - 1, Math.floor(u * mVLayers.width)));
        const py = Math.max(0, Math.min(mVLayers.height - 1, Math.floor(v * mVLayers.height)));

        const pix = new Float32Array(4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, mUBuffer.read.fbo);
        gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, pix);
        const uVal = pix[0];

        const classes = new Array(n).fill(0);
        const pl = cs.placement || 0;
        for (let s = 0; s < mVLayers.sliceCount; s++) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, mVLayers.readFBOs[s].fbo);
            gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, pix);
            for (let ch = 0; ch < 4; ch++) {
                const j = s * 4 + ch;
                if (j >= n) break;
                const screenIdx = swapHome(perm[j], pl);
                classes[screenIdx] = Math.max(0, pix[ch]);
            }
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return { u: uVal, classes };
    }

    // ── Snapshots & Binary Save/Load ─────────────────────────────────────────

    function readVLayersFloat() {
        if (!mGLCtx?.gl || !mVLayers) return null;
        const gl = mGLCtx.gl;
        if (typeof gl.readPixels !== 'function') return null;
        const { width, height, sliceCount } = mVLayers;
        const sliceLen = 4 * width * height;
        const out = new Float32Array(sliceLen * sliceCount);
        const tmp = new Float32Array(sliceLen);
        for (let s = 0; s < sliceCount; s++) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, mVLayers.readFBOs[s].fbo);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, tmp);
            out.set(tmp, s * sliceLen);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return out;
    }

    function writeLayersFloat(vFa, uFa, width, height, layerCount) {
        if (!vFa || !(width > 0) || !(height > 0)) return;
        if (!mGLCtx?.gl) {
            mPendingAux = { vFa, uFa, width, height, layerCount };
            return;
        }
        const gl = mGLCtx.gl;
        const layers = allocateLayers(width, height, layerCount, { preserve: false });
        if (!layers) return;
        const sliceLen = 4 * width * height;
        if (vFa.length < sliceLen * layers.sliceCount) return;

        const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        const uploadV = (tex) => {
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
            const payload = (layers.type === gl.FLOAT)
                ? vFa : float32ToFloat16Array(vFa.subarray(0, sliceLen * layers.sliceCount));
            gl.texSubImage3D(
                gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0,
                width, height, layers.sliceCount,
                gl.RGBA, layers.type, payload,
            );
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        };
        uploadV(layers.readTex);
        uploadV(layers.writeTex);
        if (uFa && uFa.length >= width * height * 2) {
            uploadSubstrateData(gl, uFa, width, height);
        }
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        syncPreviewBuffer();
    }

    function applyPendingAux(p) {
        if (!p) return;
        writeLayersFloat(p.vFa, p.uFa, p.width, p.height, p.layerCount);
    }

    function captureAuxSnapshot() {
        if (isPhaseTwistActive() && mPhaseBuffer) {
            const pData = readPhaseFloat();
            if (!pData) return null;
            return { mode: 'phase-twist', width: mPhaseBuffer.width, height: mPhaseBuffer.height, pData };
        }
        if (!isColorSymActive() || !mVLayers || !mUBuffer) return null;
        const vData = readVLayersFloat();
        const uData = readSubstrateRG();
        if (!vData) return null;
        return {
            mode:       'subgroup',
            width:      mVLayers.width,
            height:     mVLayers.height,
            layerCount: mVLayers.layerCount,
            vData,
            uData,
        };
    }

    function restoreAuxSnapshot(snap) {
        if (!snap) return;
        if (snap.mode === 'phase-twist' && snap.pData) {
            writePhaseFloat(snap.pData, snap.width, snap.height);
            return;
        }
        if (!snap.vData) return;
        writeLayersFloat(snap.vData, snap.uData, snap.width, snap.height, snap.layerCount);
    }

    function getAuxBufferData() {
        if (isPhaseTwistActive() && mPhaseBuffer) {
            const { width, height } = mPhaseBuffer;
            return {
                gsPhaseBuffer: {
                    data: saveBufferData({
                        name:          'GrayScott.gsPhaseBuffer',
                        width,
                        height,
                        components:    4,
                        useBinary:     true,
                        readData:      readPhaseFloat,
                        getLegacyData: () => fa2str(readPhaseFloat()),
                    }),
                },
            };
        }
        if (!isColorSymActive() || !mVLayers || !mUBuffer) return null;
        const { width, height, sliceCount, layerCount } = mVLayers;
        return {
            gsVLayers: {
                layerCount,
                sliceCount,
                data: saveBufferData({
                    name:          'GrayScott.gsVLayers',
                    width,
                    height:        height * sliceCount,
                    components:    4,
                    useBinary:     true,
                    readData:      readVLayersFloat,
                    getLegacyData: () => fa2str(readVLayersFloat()),
                }),
            },
            gsULayers: {
                data: saveBufferData({
                    name:          'GrayScott.gsULayers',
                    width,
                    height,
                    components:    2,
                    useBinary:     true,
                    readData:      readSubstrateRG,
                    getLegacyData: () => fa2str(readSubstrateRG()),
                }),
            },
        };
    }

    function setAuxBufferData(aux) {
        if (!aux) return;
        if (aux.gsPhaseBuffer?.data) {
            loadBufferData(aux.gsPhaseBuffer.data, {
                name: 'GrayScott.gsPhaseBuffer',
                writeData: (fa, width, height) => {
                    const canNow = !!(mGLCtx?.gl && isPhaseTwistActive());
                    if (!canNow || isLoading()) {
                        mPendingPhase = { fa: new Float32Array(fa), width, height };
                    } else {
                        mPendingPhase = null;
                    }
                    if (canNow) writePhaseFloat(fa, width, height);
                },
                writeLegacy: (d) => {
                    const fa = str2fa(d.buffer);
                    const canNow = !!(mGLCtx?.gl && isPhaseTwistActive());
                    if (!canNow || isLoading()) {
                        mPendingPhase = { fa: new Float32Array(fa), width: d.width, height: d.height };
                    } else {
                        mPendingPhase = null;
                    }
                    if (canNow) writePhaseFloat(fa, d.width, d.height);
                },
            });
            return;
        }
        if (!aux.gsVLayers?.data) return;
        const infoV = aux.gsVLayers;
        const layerCount = infoV.layerCount | 0;
        const sliceCount = Math.max(1, infoV.sliceCount | 0);
        if (layerCount < 2) return;

        let uFa = null;
        if (aux.gsULayers?.data) {
            loadBufferData(aux.gsULayers.data, {
                name: 'GrayScott.gsULayers',
                writeData: (fa) => { uFa = new Float32Array(fa); },
                writeLegacy: (d) => { uFa = str2fa(d.buffer); },
            });
        }

        loadBufferData(infoV.data, {
            name: 'GrayScott.gsVLayers',
            writeData: (fa, width, height) => {
                const h = Math.floor(height / sliceCount);
                const canUploadNow = !!(mGLCtx?.gl && isColorSymActive() && mColorSym.n === layerCount);
                if (!canUploadNow || isLoading()) {
                    mPendingAux = { vFa: new Float32Array(fa), uFa, width, height: h, layerCount };
                } else {
                    mPendingAux = null;
                }
                if (canUploadNow) writeLayersFloat(fa, uFa, width, h, layerCount);
            },
            writeLegacy: (d) => {
                const fa = str2fa(d.buffer);
                const h = Math.floor(d.height / sliceCount);
                const canUploadNow = !!(mGLCtx?.gl && isColorSymActive() && mColorSym.n === layerCount);
                if (!canUploadNow || isLoading()) {
                    mPendingAux = { vFa: new Float32Array(fa), uFa, width: d.width, height: h, layerCount };
                } else {
                    mPendingAux = null;
                }
                if (canUploadNow) writeLayersFloat(fa, uFa, d.width, h, layerCount);
            },
        });
    }

    // ── PatternData & FluidColorLayers descriptor ────────────────────────────

    function getFluidColorLayers() {
        if (!isColorSymActive() || !mVLayers) return null;
        const cs = mColorSym;
        const st = resolveColorStyle();
        return {
            texture:          mVLayers.readTex,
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
        if (!isPhaseTwistActive() || !mPhaseBuffer) return null;
        const cs = mColorSym;
        const st = resolveColorStyle();
        return {
            mode:             'phase-twist',
            texture:          mPhaseBuffer.read,
            channelOffset:    1, // .yz holds (Re Z, Im Z); .x holds U
            allowDihedral:    !!cs.isDihedral,
            n:                cs.n,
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
        if (isPhaseTwistActive() && mPhaseBuffer) {
            const cpx = getComplexColorLayers();
            const ptSpec = cpx ? fieldSpecFromComplexLayers(cpx, 'z_phase') : null;
            if (ptSpec) {
                ptSpec.styleHint = { ...(ptSpec.styleHint || {}), source: 'layer' };
                fields.push(ptSpec);
            }
            fields.push(fieldSpecFromBufferComponent('u', mPhaseBuffer, {
                label:         'Substrate (U)',
                kind:          'scalar',
                channels:      [0],
                channelLabels: ['U'],
                domain:        'unit_01',
                defaultRange:  [0, 1],
            }));
        } else if (isColorSymActive() && mVLayers) {
            const fl = getFluidColorLayers();
            const flSpec = fl ? fieldSpecFromFluidLayers(fl, 'v_layers') : null;
            if (flSpec) {
                flSpec.styleHint = { ...(flSpec.styleHint || {}), source: 'layer' };
                fields.push(flSpec);
            }
            if (mUBuffer) {
                fields.push(fieldSpecFromBufferComponent('u', mUBuffer, {
                    label:         'Substrate (U, sum V)',
                    kind:          'scalar',
                    channels:      [0, 1],
                    channelLabels: ['U', 'S'],
                    domain:        'unit_01',
                    defaultRange:  [0, 1],
                }));
            }
        }
        if (primary) {
            fields.push(fieldSpecFromBufferComponent('gs', primary, {
                label:         'Gray-Scott (U, V)',
                kind:          'scalar',
                channels:      [0, 1],
                channelLabels: ['U', 'V'],
                domain:        'unit_01',
                defaultRange:  [0, 1],
            }));
        }
        if (isAnyColorSymActive() && mDiagBuffer) {
            fields.push(fieldSpecFromBufferComponent('diagnostics', mDiagView, {
                label:         isPhaseTwistActive() ? 'Diagnostics (|Z|, phase)' : 'Diagnostics (S, entropy)',
                kind:          'scalar',
                channels:      [0, 1],
                channelLabels: isPhaseTwistActive() ? ['|Z|', 'phase'] : ['S', 'entropy'],
                domain:        'unit_01',
                defaultRange:  [0, 1],
            }));
        }
        return fields;
    }

    function getPatternData(mainBuffer) {
        const primary = mainBuffer || mMainBuffer;
        const components = [{ name: 'gs', buffer: primary }];
        if (isAnyColorSymActive() && mDiagBuffer) {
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
            { id: 'gs', kind: 'buffer', children: [] },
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
        mPendingPhase = null;
    }

    function dispose(gl) {
        const g = gl || mGLCtx?.gl;
        if (!g) return;
        disposeVLayers(g);
        disposeSubstrate(g);
        disposePhaseBuffer(g);
        disposeDiagnostics(g);
        disposeFoldLut(g);
        disposeKleinianTex(g);
        mPendingAux = null;
        mPendingPhase = null;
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
        getSubstrateBuffer,
        getLayersBuffer,
        getPhaseBuffer,
        getDiagnosticsBuffer:    () => (isAnyColorSymActive() && mDiagBuffer ? mDiagView : null),
        ensureFoldLut,
        invalidateFoldLut,
        getDummyUintTex,
        syncPreviewBuffer,
        splatColorLayer,
        clearColorLayers,
        sampleColorLayersAt,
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
