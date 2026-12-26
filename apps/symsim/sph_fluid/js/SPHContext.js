/**
 * SPHContext.js
 *
 * Shared GPU state & helper context for Grid-Clustered Multi-Species SPH Fluid
 * (Proposal #17):
 *   - Authoritative ping-pong WebGL2 RGBA32UI particle buffer (`mParticles`):
 *     2 symmetric 64-bit pure-species slots per texel (N = 2..24 in O(1)).
 *   - Companion RG32F density scratch (`mDensity`): computed over F + halo after
 *     Pass 1 symmetrization (never symmetrized separately!).
 *   - 3-attachment MRT Fold LUT (`mFoldLut`): (p0_tex, Q in O(2), forward perm).
 *   - Reconstructed `TEXTURE_2D_ARRAY` (`mSpeciesLayers`, S = ceil(N/4), lazy:
 *     0 VRAM when colorMode === 'off') via 5x5 smoothstep splat over F + halo so
 *     VisualizationField + FluidColorLayers + FoldBuffer.ensurePerm24 sample
 *     seamlessly across dF with light/mix/print symmetric inks.
 *   - Companion RG32F preview buffers: primary `mMainBuffer` (totalRho, speed)
 *     and `mVelocityPreview` (vx, vy, tangent Q^T flow wheel).
 *   - Authoritative lossless binary save/load & undo/redo via Uint32Array
 *     (`type: 'Uint32'` chunk `SPHFluid.particles` in BinaryStore).
 */

import {
    createFBO,
    createDoubleFBO,
    makeMultiComponentPatternData,
    initFragments,
    SPH_programs,
    sphFragments,
    foldPointWithFrameAndPerm,
    transformWithFrame,
    pushforwardVector,
    isFoldBufferSupported,
    MAX_COLORS_COUNT,
    swapHome,
    fieldSpecFromFluidLayers,
    fieldSpecFromBufferComponent,
    SPLANE_PLANE,
    SPLANE_SPHERE,
    getCurrentDocument,
} from './modules.js';

export const SPH_PARTICLE_CHUNK_NAME = 'SPHFluid.particles';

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

// ── CPU Mirror of Symmetric 64-bit Particle Packing (used by tests & tools) ─

export const SPH_POS_MIN  = -1.0;
export const SPH_POS_MAX  =  2.0;
export const SPH_POS_SPAN =  3.0;
export const SPH_MAX_MASS = 255;

export function sphPackVec2CPU(vx, vy) {
    const m = Math.max(Math.abs(vx), Math.abs(vy));
    if (!(m > 1e-12)) return 0;
    const e = Math.max(-16, Math.min(15, Math.ceil(Math.log2(m))));
    const s = Math.pow(2, -e);
    const sx = Math.max(-1, Math.min(1, vx * s));
    const sy = Math.max(-1, Math.min(1, vy * s));
    const qx = Math.round(sx * 1023 + 1023) & 0x7FF;
    const qy = Math.round(sy * 1023 + 1023) & 0x7FF;
    const ue = (e + 16) & 0x1F;
    return (ue | (qx << 5) | (qy << 16)) >>> 0;
}

export function sphUnpackVec2CPU(w) {
    w = w >>> 0;
    if (w === 0) return [0, 0];
    const ue = w & 0x1F;
    const qx = (w >>> 5) & 0x7FF;
    const qy = (w >>> 16) & 0x7FF;
    const s = Math.pow(2, ue - 16);
    return [((qx - 1023) / 1023) * s, ((qy - 1023) / 1023) * s];
}

export function sphPackOneCPU(p, cx = 0, cy = 0) {
    const m = Math.min(1023, Math.max(0, Math.round(p.mass || 0))) >>> 0;
    if (m === 0) return [0, 0];
    const rx = Math.max(0, Math.min(1, ((p.pos[0] - cx) - SPH_POS_MIN) / SPH_POS_SPAN));
    const ry = Math.max(0, Math.min(1, ((p.pos[1] - cy) - SPH_POS_MIN) / SPH_POS_SPAN));
    const qx = Math.round(rx * 1023) & 0x3FF;
    const qy = Math.round(ry * 1023) & 0x3FF;
    const sp = (p.species | 0) & 0x1F;
    const v  = sphPackVec2CPU(p.vel?.[0] || 0, p.vel?.[1] || 0) & 0x07FFFFFF;
    return [
        (qx | (qy << 10) | (m << 20)) >>> 0,
        (v  | (sp << 27)) >>> 0,
    ];
}

export function sphUnpackOneCPU(w0, w1, cx = 0, cy = 0) {
    w0 = w0 >>> 0;
    w1 = w1 >>> 0;
    const m = (w0 >>> 20) & 0x3FF;
    if (m === 0) return { species: 0, mass: 0, pos: [cx, cy], vel: [0, 0] };
    const qx = w0 & 0x3FF;
    const qy = (w0 >>> 10) & 0x3FF;
    return {
        species: (w1 >>> 27) & 0x1F,
        mass:    m,
        pos: [
            cx + SPH_POS_MIN + (qx / 1023) * SPH_POS_SPAN,
            cy + SPH_POS_MIN + (qy / 1023) * SPH_POS_SPAN,
        ],
        vel: sphUnpackVec2CPU(w1 & 0x07FFFFFF),
    };
}

// ── Fundamental Domain Bounds Helper ─────────────────────────────────────────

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

    const N = 29;
    let sumX = 0, sumY = 0, count = 0;
    const pts = [];
    for (let iy = 0; iy < N; iy++) {
        const y = -0.94 + (1.88 * iy) / (N - 1);
        for (let ix = 0; ix < N; ix++) {
            const x = -0.94 + (1.88 * ix) / (N - 1);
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

// ── Binary & Base64 Helpers for Uint32Array ──────────────────────────────────

export function u32ToBase64(u32) {
    const bytes = new Uint8Array(u32.buffer, u32.byteOffset, u32.byteLength);
    let bin = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
        bin += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return (typeof btoa === 'function')
        ? btoa(bin)
        : Buffer.from(bytes).toString('base64');
}

export function base64ToU32(b64) {
    let bytes;
    if (typeof atob === 'function') {
        const bin = atob(b64);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
        const buf = Buffer.from(b64, 'base64');
        bytes = new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    }
    return new Uint32Array(bytes.buffer, 0, Math.floor(bytes.byteLength / 4));
}

function saveUint32BufferData({ name, width, height, u32 }) {
    const store = getCurrentDocument?.()?.getBinaryStore?.();
    if (store) {
        const chunkName = store.getChunkName(name);
        store.append({
            name: chunkName,
            data: u32,
            dataInfo: { type: 'Uint32', width, height, components: 4 },
        });
        return { width, height, encoding: 'uint32', binaryData: chunkName };
    }
    return { width, height, encoding: 'uint32', buffer: u32ToBase64(u32) };
}

function loadUint32BufferData(data, { name, onLoaded }) {
    if (!data) return;
    const { width, height } = data;
    if (data.binaryData) {
        const loader = getCurrentDocument?.()?.getBinaryLoader?.();
        if (!loader) {
            console.error(`${name}: particle buffer "${data.binaryData}" could not be loaded — binary sidecar missing.`);
            return;
        }
        const chunkRef = loader.getChunkRef(data.binaryData);
        if (!chunkRef || !chunkRef.isValid()) {
            console.error(`${name}: invalid binary chunk "${data.binaryData}".`);
            return;
        }
        const u8 = chunkRef.asUint8Array();
        const u32 = (u8.byteOffset % 4 === 0)
            ? new Uint32Array(u8.buffer, u8.byteOffset, Math.floor(u8.byteLength / 4))
            : new Uint32Array(chunkRef.resolve());
        onLoaded(u32, width, height);
    } else if (typeof data.buffer === 'string') {
        onLoaded(base64ToU32(data.buffer), width, height);
    }
}

// ── WebGL2 Resource Helpers ──────────────────────────────────────────────────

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

function disposeFBO(gl, fbo) {
    if (!gl || !fbo) return;
    try {
        if (fbo.texture && gl.deleteTexture) gl.deleteTexture(fbo.texture);
        if (fbo.fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(fbo.fbo);
    } catch (_) { /* ignore */ }
}

function createUint32FBO(gl, width, height) {
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, width, height, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
    gl.bindTexture(gl.TEXTURE_2D, null);

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    return {
        texture: tex,
        fbo,
        width,
        height,
        attach(id) {
            gl.activeTexture(gl.TEXTURE0 + id);
            gl.bindTexture(gl.TEXTURE_2D, tex);
            return id;
        },
    };
}

function createUint32DoubleFBO(gl, width, height) {
    let fbo1 = createUint32FBO(gl, width, height);
    let fbo2 = createUint32FBO(gl, width, height);
    return {
        width,
        height,
        get read()  { return fbo1; },
        get write() { return fbo2; },
        swap() { const t = fbo1; fbo1 = fbo2; fbo2 = t; },
    };
}

function disposeUint32DoubleFBO(gl, dbl) {
    if (!gl || !dbl) return;
    disposeFBO(gl, dbl.read);
    disposeFBO(gl, dbl.write);
}

function clearUint32FBO(gl, side) {
    if (!gl || !side) return;
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, side.fbo);
    if (typeof gl.clearBufferuiv === 'function') {
        gl.clearBufferuiv(gl.COLOR, 0, new Uint32Array(4));
    }
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
}

// ── SPHContext Factory ───────────────────────────────────────────────────────

export function createSPHContext(api = {}, options = {}) {
    let mGLCtx      = null;
    let mMainBuffer = null;
    let mGroup      = null;
    let mGroupTables = null;
    let mUseHalf    = false;

    // Authoritative RGBA32UI particle ping-pong & RG32F density scratch
    let mParticles       = null;
    let mDensity         = null;
    let mVelocityPreview = null;
    const mVelPreviewView = {
        get read()   { return mVelocityPreview; },
        get width()  { return mVelocityPreview ? mVelocityPreview.width : 0; },
        get height() { return mVelocityPreview ? mVelocityPreview.height : 0; },
    };

    // Multi-species state & lazy splatted TEXTURE_2D_ARRAY
    let mColorSym      = null;
    let mGetColorStyle = api.getColorStyle || null;
    let mSpeciesLayers = null;
    let mActiveClass   = 0;
    let mOnClassChange = null;
    let mDomainBounds  = { center: [0, 0], radius: 0.45 };

    // Shared render parameters kept synced from SPHWorker for splat reconstruction
    let mSplatParams = {
        splatRadius: options.splatRadius ?? 2.0,
        restDensity: options.restDensity ?? 0.62,
        splatGain:   options.splatGain   ?? 1.0,
    };

    // 3-attachment MRT Fold LUT (geom, frame Q, forward perm)
    let mFoldLut      = null;
    let mFoldLutKey   = '';
    let mLutSupported = null;
    let mDummyUintTex = null;
    let mPendingParticles = null;
    let mBrushSeedCounter = 1;

    function isLoading() {
        return !!(api && typeof api.isLoading === 'function' && api.isLoading());
    }

    function resolveFloatFormats(glCtx) {
        const gl = glCtx.gl;
        const ext = glCtx.ext;
        const extLinear = (ext && ext.supportLinearFiltering !== undefined)
            ? !!ext.supportLinearFiltering
            : !!(gl && typeof gl.getExtension === 'function' && gl.getExtension('OES_texture_float_linear'));
        const hasHalf = !!(gl.RGBA16F && gl.RG16F && gl.HALF_FLOAT);
        mUseHalf = !extLinear && hasHalf;
        return {
            rgbaInt: mUseHalf ? gl.RGBA16F : gl.RGBA32F,
            rgInt:   mUseHalf ? gl.RG16F   : gl.RG32F,
            type:    mUseHalf ? gl.HALF_FLOAT : gl.FLOAT,
            filter:  gl.LINEAR,
        };
    }

    function allocateSimBuffers(width, height) {
        if (!mGLCtx?.gl || !(width > 0) || !(height > 0)) return;
        const gl = mGLCtx.gl;
        if (mParticles && mParticles.width === width && mParticles.height === height) return;

        disposeUint32DoubleFBO(gl, mParticles);
        disposeFBO(gl, mDensity);
        disposeFBO(gl, mVelocityPreview);
        disposeFoldLut(gl);

        mParticles = createUint32DoubleFBO(gl, width, height);
        clearUint32FBO(gl, mParticles.read);
        clearUint32FBO(gl, mParticles.write);

        const fmt = resolveFloatFormats(mGLCtx);
        mDensity = createFBO(gl, width, height, fmt.rgInt, gl.RG, fmt.type, gl.NEAREST);
        mVelocityPreview = createFBO(gl, width, height, fmt.rgInt, gl.RG, fmt.type, fmt.filter);

        if (mColorSym?.active) {
            allocateSpeciesLayers(width, height, mColorSym.n);
        }
    }

    function createArraySide(gl, width, height, sliceCount, fmt) {
        const tex = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0);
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

    function disposeSpeciesLayers(gl) {
        const g = gl || mGLCtx?.gl;
        if (!g || !mSpeciesLayers) { mSpeciesLayers = null; return; }
        try {
            if (mSpeciesLayers.tex && g.deleteTexture) g.deleteTexture(mSpeciesLayers.tex);
            for (const f of (mSpeciesLayers.fbos || [])) if (f?.fbo && g.deleteFramebuffer) g.deleteFramebuffer(f.fbo);
        } catch (_) { /* ignore */ }
        mSpeciesLayers = null;
    }

    function allocateSpeciesLayers(width, height, layerCount) {
        if (!mGLCtx?.gl) return null;
        const gl = mGLCtx.gl;
        const n = Math.max(2, Math.min(MAX_COLORS_COUNT, layerCount | 0));
        const sliceCount = Math.max(1, Math.ceil(n / 4));
        if (mSpeciesLayers && mSpeciesLayers.width === width && mSpeciesLayers.height === height
            && mSpeciesLayers.layerCount === n && mSpeciesLayers.sliceCount === sliceCount) {
            return mSpeciesLayers;
        }
        disposeSpeciesLayers(gl);
        const fmt = resolveFloatFormats(mGLCtx);
        const side = createArraySide(gl, width, height, sliceCount, fmt);
        mSpeciesLayers = {
            tex:            side.tex,
            readTex:        side.tex,
            fbos:           side.fbos,
            width,
            height,
            layerCount:     n,
            sliceCount,
            internalFormat: fmt.rgbaInt,
            type:           fmt.type,
        };
        gl.disable(gl.BLEND);
        gl.clearColor(0, 0, 0, 0);
        for (let s = 0; s < sliceCount; s++) {
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, side.fbos[s].fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        return mSpeciesLayers;
    }

    // ── 3-Attachment MRT Fold LUT ────────────────────────────────────────────

    function disposeFoldLut(gl) {
        const g = gl || mGLCtx?.gl;
        if (!mFoldLut || !g) { mFoldLut = null; mFoldLutKey = ''; return; }
        try {
            if (mFoldLut.geomTex  && g.deleteTexture)     g.deleteTexture(mFoldLut.geomTex);
            if (mFoldLut.frameTex && g.deleteTexture)     g.deleteTexture(mFoldLut.frameTex);
            if (mFoldLut.permTex  && g.deleteTexture)     g.deleteTexture(mFoldLut.permTex);
            if (mFoldLut.fbo      && g.deleteFramebuffer) g.deleteFramebuffer(mFoldLut.fbo);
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
        if (!mGLCtx?.gl || !mParticles || !groupDataSampler || !permUni) return null;
        const gl = mGLCtx.gl;
        if (mLutSupported === null) {
            mLutSupported = !!(isFoldBufferSupported(gl) && typeof gl.drawBuffers === 'function' && gl.RGBA32UI);
        }
        if (!mLutSupported) return null;

        const w = mParticles.width;
        const h = mParticles.height;
        const key = `${w}x${h}|${iterations}|${groupKey}|${permKey}`;
        if (mFoldLut && mFoldLut.width === w && mFoldLut.height === h && mFoldLutKey === key) {
            return mFoldLut;
        }

        const prog = SPH_programs.getProgram(gl, 'sphFoldLut');
        if (!prog) return null;

        if (!mFoldLut || mFoldLut.width !== w || mFoldLut.height !== h) {
            disposeFoldLut(gl);
            gl.activeTexture(gl.TEXTURE0);
            const makeTex = (internalFmt, fmt, type) => {
                const t = gl.createTexture();
                gl.bindTexture(gl.TEXTURE_2D, t);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.texImage2D(gl.TEXTURE_2D, 0, internalFmt, w, h, 0, fmt, type, null);
                return t;
            };
            const geomTex  = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT);
            const frameTex = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT);
            const permTex  = makeTex(gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT);
            gl.bindTexture(gl.TEXTURE_2D, null);

            const fbo = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, geomTex, 0);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, frameTex, 0);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, permTex, 0);
            const complete = (typeof gl.checkFramebufferStatus !== 'function')
                || gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            if (!complete) {
                try {
                    gl.deleteTexture(geomTex); gl.deleteTexture(frameTex);
                    gl.deleteTexture(permTex); gl.deleteFramebuffer(fbo);
                } catch (_) { /* ignore */ }
                mLutSupported = false;
                return null;
            }
            mFoldLut = { fbo, geomTex, frameTex, permTex, width: w, height: h };
        }

        gl.disable(gl.BLEND);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mFoldLut.fbo);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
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
            uGridSize:        [w, h],
            uNoFastFold:      false,
        });
        prog.blit({ fbo: mFoldLut.fbo, width: w, height: h });
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, mFoldLut.fbo);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        mFoldLutKey = key;
        return mFoldLut;
    }

    function getFoldLut() {
        return mFoldLut;
    }

    // ── Lifecycle ────────────────────────────────────────────────────────────

    function flushPendingParticles() {
        if (!mPendingParticles || !mGLCtx?.gl || isLoading()) return false;
        const p = mPendingParticles;
        mPendingParticles = null;
        writeParticlesUint32(p.u32, p.width, p.height);
        return true;
    }

    function init(glCtx, mainBuffer) {
        mGLCtx = glCtx;
        mMainBuffer = mainBuffer;
        initFragments(sphFragments);
        resolveFloatFormats(glCtx);
        if (mainBuffer) allocateSimBuffers(mainBuffer.width, mainBuffer.height);
        if (mColorSym?.active && mainBuffer) {
            allocateSpeciesLayers(mainBuffer.width, mainBuffer.height, mColorSym.n);
        }
        flushPendingParticles();
    }

    function onResize(mainBuffer) {
        mMainBuffer = mainBuffer;
        if (!mGLCtx?.gl || !mainBuffer) return;
        allocateSimBuffers(mainBuffer.width, mainBuffer.height);
        if (isColorSymActive()) allocateSpeciesLayers(mainBuffer.width, mainBuffer.height, mColorSym.n);
        syncPreviewBuffer();
    }

    function setGroup(group) {
        mGroup = group;
        mDomainBounds = estimateDomainBounds(group);
        invalidateFoldLut();
    }

    function setGroupTables(tables) {
        mGroupTables = tables;
    }

    function isColorSymActive() {
        return !!(mColorSym && mColorSym.active && mColorSym.n >= 2);
    }

    function getLayerCount() {
        return isColorSymActive() ? mColorSym.n : 1;
    }

    function setColorSymState(nextState) {
        const prevActive = isColorSymActive();
        const prevN = prevActive ? mColorSym.n : 0;
        const prevCosets = prevActive ? (mColorSym.placedCosets || mColorSym.cosets || '') : '';
        const prevPlacement = prevActive ? (mColorSym.placement | 0) : 0;

        mColorSym = (nextState && nextState.active && nextState.n >= 2) ? { ...nextState } : null;
        const nextActive = isColorSymActive();
        const nextN = nextActive ? mColorSym.n : 0;
        const nextCosets = nextActive ? (mColorSym.placedCosets || mColorSym.cosets || '') : '';
        const nextPlacement = nextActive ? (mColorSym.placement | 0) : 0;

        const diff = {
            activeChanged:     prevActive !== nextActive,
            layerCountChanged: prevN !== nextN,
            cosetsChanged:     prevCosets !== nextCosets,
            placementChanged:  prevPlacement !== nextPlacement,
        };

        if (diff.activeChanged || diff.layerCountChanged || diff.cosetsChanged) {
            invalidateFoldLut();
        }

        if (mGLCtx?.gl && mParticles) {
            if (nextActive) {
                allocateSpeciesLayers(mParticles.width, mParticles.height, nextN);
            } else {
                disposeSpeciesLayers(mGLCtx.gl);
            }
            if (mActiveClass >= getLayerCount()) {
                mActiveClass = 0;
                mOnClassChange?.(0);
            }
            if (!flushPendingParticles() && (diff.activeChanged || diff.layerCountChanged) && !isLoading()) {
                syncPreviewBuffer();
            }
        }
        return diff;
    }

    function resolveColorStyle() {
        const n = Math.max(2, getLayerCount());
        if (typeof mGetColorStyle === 'function') {
            const st = mGetColorStyle(n);
            if (st) return st;
        }
        return {
            n,
            inks:      'mix',
            valueGain: 1.0,
            colors:    null,
            alphas:    null,
            mask:      '',
            paper:     [0.04, 0.06, 0.09, 1],
        };
    }

    function setSplatParams(p = {}) {
        if (Number.isFinite(Number(p.splatRadius))) mSplatParams.splatRadius = Math.max(0.5, Number(p.splatRadius));
        if (Number.isFinite(Number(p.restDensity))) mSplatParams.restDensity = Math.max(0.1, Number(p.restDensity));
        if (Number.isFinite(Number(p.splatGain)))   mSplatParams.splatGain   = Math.max(0.05, Number(p.splatGain));
    }

    // ── Reconstruction: 5x5 Smoothstep Splat -> Layers & Preview Buffers ─────

    function syncPreviewBuffer() {
        if (!mGLCtx?.gl || !mParticles) return;
        const gl = mGLCtx.gl;
        gl.disable(gl.BLEND);

        const baseUni = {
            ...UV_QUAD_UNI,
            uParticles:   mParticles.read.texture,
            uSplatRadius: mSplatParams.splatRadius,
            uRestDensity: mSplatParams.restDensity,
            uSplatGain:   mSplatParams.splatGain,
        };

        if (isColorSymActive() && mSpeciesLayers) {
            const prog = SPH_programs.getProgram(gl, 'sphSplatLayers');
            if (prog) {
                gl.viewport(0, 0, mSpeciesLayers.width, mSpeciesLayers.height);
                prog.bind();
                prog.setUniforms({
                    ...baseUni,
                    uLayerCount: mSpeciesLayers.layerCount,
                });
                for (let s = 0; s < mSpeciesLayers.sliceCount; s++) {
                    prog.setUniforms({ uSliceIndex: s });
                    prog.blit(mSpeciesLayers.fbos[s]);
                }
            }
        }

        if (mMainBuffer) {
            const prog = SPH_programs.getProgram(gl, 'sphPreviewComposite');
            if (prog) {
                gl.viewport(0, 0, mMainBuffer.width, mMainBuffer.height);
                prog.bind();
                prog.setUniforms(baseUni);
                prog.blit(mMainBuffer.write);
                mMainBuffer.swap();
            }
        }

        if (mVelocityPreview) {
            const prog = SPH_programs.getProgram(gl, 'sphVelocityPreview');
            if (prog) {
                gl.viewport(0, 0, mVelocityPreview.width, mVelocityPreview.height);
                prog.bind();
                prog.setUniforms({
                    ...UV_QUAD_UNI,
                    uParticles:   mParticles.read.texture,
                    uSplatRadius: mSplatParams.splatRadius,
                    uRestDensity: mSplatParams.restDensity,
                });
                prog.blit(mVelocityPreview);
            }
        }
    }

    // ── Interactive Brush Splatting (Symmetric Particle Injection) ───────────

    function blitBrush(modeId, pATex, pBTex, radiusTex, velTex, species, intensity, maxVelocity, seed) {
        if (!mGLCtx?.gl || !mParticles) return;
        const gl = mGLCtx.gl;
        const prog = SPH_programs.getProgram(gl, 'sphBrushParticles');
        if (!prog) return;
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, mParticles.width, mParticles.height);
        prog.bind();
        prog.setUniforms({
            ...UV_QUAD_UNI,
            uParticles:   mParticles.read.texture,
            uMode:        modeId | 0,
            uPointATex:   pATex,
            uPointBTex:   pBTex,
            uRadiusTex:   radiusTex,
            uVelTex:      velTex,
            uSpecies:     species >>> 0,
            uIntensity:   intensity,
            uMaxVelocity: maxVelocity,
            uSeed:        seed >>> 0,
        });
        prog.blit(mParticles.write);
        mParticles.swap();
    }

    function simToTex(p) {
        const w = mParticles ? mParticles.width : 128;
        const h = mParticles ? mParticles.height : 128;
        return [(p[0] * 0.5 + 0.5) * w, (p[1] * 0.5 + 0.5) * h];
    }

    function brush(opt = {}) {
        if (!mGLCtx?.gl || !mParticles) return;
        const modeMap = { droplet: 0, jet: 1, stir: 2, erase: 3 };
        const modeId = modeMap[opt.mode] ?? 0;
        const pA = opt.pointA || opt.point || [0, 0];
        const pB = opt.pointB || pA;
        const vx = Number(opt.vx) || 0;
        const vy = Number(opt.vy) || 0;
        const w = mParticles.width;
        const radiusTex = Math.max(1.5, (Number(opt.radius) || 0.06) * 0.5 * w);
        const intensity = Math.max(0.05, Number(opt.intensity) || 1.2);
        const maxVelocity = Math.max(0.2, Number(opt.maxVelocity) || 2.0);
        const useSym = opt.symmetry !== false && !!mGroup;
        const wantApplySym = opt.applySym !== false;
        const seed = (mBrushSeedCounter = (mBrushSeedCounter + 1) >>> 0);

        const colorOn = isColorSymActive();
        const n = colorOn ? mColorSym.n : 1;
        const pl = colorOn ? (mColorSym.placement | 0) : 0;
        const screenClass = colorOn ? (((opt.layerIndex ?? 0) % n + n) % n) : 0;
        const unswapped = colorOn ? swapHome(screenClass, pl) : 0;
        const sidePerms = colorOn ? (mColorSym.sidePerms || []) : [];

        if (useSym) {
            const folded = foldPointWithFrameAndPerm(mGroup, pA, sidePerms, false, 80);
            const pA0 = folded.pnt;
            const pB0 = (pB === pA) ? pA0 : transformWithFrame(folded.refs, pB).pnt;
            const v0 = pushforwardVector(folded.Q, [vx, vy]);
            const homeSpecies = (colorOn && folded.invPerm && folded.invPerm.length === n)
                ? folded.invPerm[unswapped]
                : unswapped;

            blitBrush(modeId, simToTex(pA0), simToTex(pB0), radiusTex, v0, homeSpecies, intensity, maxVelocity, seed);

            // Also stamp immediate neighbor images crossing dF boundaries inside [-1, 1]^2
            const directTrs = (typeof mGroup.getTransforms === 'function') ? mGroup.getTransforms() : [];
            const bound = 1.0 + 2.5 * (Number(opt.radius) || 0.06);
            for (let g = 0; g < directTrs.length; g++) {
                const nbA = transformWithFrame(directTrs[g], pA0);
                if (Math.max(Math.abs(nbA.pnt[0]), Math.abs(nbA.pnt[1])) > bound) continue;
                const nbB = (pB === pA) ? nbA.pnt : transformWithFrame(directTrs[g], pB0).pnt;
                const nbV = pushforwardVector(nbA.Q, v0);
                let nbSp = 0;
                if (colorOn) {
                    const nbFold = foldPointWithFrameAndPerm(mGroup, nbA.pnt, sidePerms, false, 20);
                    nbSp = (nbFold.perm && nbFold.perm.length === n)
                        ? nbFold.perm[homeSpecies]
                        : ((sidePerms[g] && sidePerms[g].length === n) ? sidePerms[g][homeSpecies] : homeSpecies);
                }
                blitBrush(modeId, simToTex(nbA.pnt), simToTex(nbB), radiusTex, nbV, nbSp, intensity, maxVelocity, seed ^ ((g + 1) * 2654435761 >>> 0));
            }
        } else {
            blitBrush(modeId, simToTex(pA), simToTex(pB), radiusTex, [vx, vy], unswapped, intensity, maxVelocity, seed);
        }

        if (useSym && wantApplySym && api.applySymmetry) {
            api.applySymmetry('particles', { silent: true });
        }
        syncPreviewBuffer();
    }

    function clearParticles() {
        if (!mGLCtx?.gl || !mParticles) return;
        clearUint32FBO(mGLCtx.gl, mParticles.read);
        clearUint32FBO(mGLCtx.gl, mParticles.write);
        syncPreviewBuffer();
    }

    // ── Exact Particle Sampling (PickTool) ───────────────────────────────────

    function sampleParticleAt(simPnt) {
        if (!mGLCtx?.gl || !mParticles || !simPnt || typeof mGLCtx.gl.readPixels !== 'function') return null;
        flushPendingParticles();
        const gl = mGLCtx.gl;
        const colorOn = isColorSymActive();
        const n = colorOn ? mColorSym.n : 1;
        const pl = colorOn ? (mColorSym.placement | 0) : 0;
        let p = simPnt;
        let Q = [1, 0, 0, 1];
        let perm = Array.from({ length: n }, (_, i) => i);
        if (mGroup && colorOn) {
            const folded = foldPointWithFrameAndPerm(mGroup, simPnt, mColorSym.sidePerms || [], false, 80);
            if (folded.inDomain) {
                p = folded.pnt;
                Q = folded.Q;
                if (folded.perm && folded.perm.length === n) perm = folded.perm;
            }
        }
        const px = Math.min(mParticles.width - 1, Math.max(0, Math.floor((p[0] * 0.5 + 0.5) * mParticles.width)));
        const py = Math.min(mParticles.height - 1, Math.max(0, Math.floor((p[1] * 0.5 + 0.5) * mParticles.height)));
        const u32 = new Uint32Array(4);
        try {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, mParticles.read.fbo);
            gl.readPixels(px, py, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, u32);
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        } catch (_) {
            try { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); } catch (__) { /* ignore */ }
            return null;
        }
        const p0 = sphUnpackOneCPU(u32[0], u32[1], px, py);
        const p1 = sphUnpackOneCPU(u32[2], u32[3], px, py);
        const slots = [p0, p1].filter(s => s.mass > 0).map(s => {
            const screenClass = colorOn ? swapHome(perm[s.species % n] ?? s.species, pl) : 0;
            const vWorld = [
                Q[0] * s.vel[0] + Q[1] * s.vel[1],
                Q[2] * s.vel[0] + Q[3] * s.vel[1],
            ];
            return { species: screenClass, mass: s.mass, vel: vWorld };
        });
        return { slots, totalMass: slots.reduce((a, b) => a + b.mass, 0) };
    }

    // ── Lossless Uint32Array Snapshots & Binary Save/Load ────────────────────

    function readParticlesUint32() {
        if (!mGLCtx?.gl || !mParticles || typeof mGLCtx.gl.readPixels !== 'function') return null;
        const gl = mGLCtx.gl;
        const { width, height } = mParticles;
        const out = new Uint32Array(4 * width * height);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, mParticles.read.fbo);
        gl.readPixels(0, 0, width, height, gl.RGBA_INTEGER, gl.UNSIGNED_INT, out);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        return out;
    }

    function writeParticlesUint32(u32, width, height) {
        if (!u32 || !(width > 0) || !(height > 0)) return;
        if (!mGLCtx?.gl) {
            mPendingParticles = { u32: new Uint32Array(u32), width, height };
            return;
        }
        const gl = mGLCtx.gl;
        allocateSimBuffers(width, height);
        if (!mParticles || u32.length < 4 * width * height) return;
        const src = (u32.length === 4 * width * height) ? u32 : u32.subarray(0, 4 * width * height);
        const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        for (const side of [mParticles.read, mParticles.write]) {
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, side.texture);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA_INTEGER, gl.UNSIGNED_INT, src);
            gl.bindTexture(gl.TEXTURE_2D, null);
        }
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        syncPreviewBuffer();
    }

    function captureAuxSnapshot() {
        flushPendingParticles();
        const u32 = readParticlesUint32();
        if (!u32 || !mParticles) return null;
        return {
            particles: {
                width:  mParticles.width,
                height: mParticles.height,
                data:   u32,
            },
        };
    }

    function restoreAuxSnapshot(snap) {
        if (!snap?.particles?.data) return;
        writeParticlesUint32(snap.particles.data, snap.particles.width, snap.particles.height);
    }

    function getAuxBufferData() {
        if (!mParticles) return null;
        flushPendingParticles();
        const u32 = readParticlesUint32();
        if (!u32) return null;
        return {
            sphParticles: {
                data: saveUint32BufferData({
                    name:   SPH_PARTICLE_CHUNK_NAME,
                    width:  mParticles.width,
                    height: mParticles.height,
                    u32,
                }),
            },
        };
    }

    function setAuxBufferData(aux) {
        if (!aux?.sphParticles?.data) return;
        loadUint32BufferData(aux.sphParticles.data, {
            name: SPH_PARTICLE_CHUNK_NAME,
            onLoaded: (u32, width, height) => {
                if (mGLCtx?.gl && !isLoading()) {
                    mPendingParticles = null;
                    writeParticlesUint32(u32, width, height);
                } else {
                    mPendingParticles = { u32: new Uint32Array(u32), width, height };
                }
            },
        });
    }

    // ── PatternData & FluidColorLayers Descriptor ────────────────────────────

    function getFluidColorLayers() {
        if (!isColorSymActive()) return null;
        flushPendingParticles();
        if (!mSpeciesLayers) return null;
        const cs = mColorSym;
        const st = resolveColorStyle();
        return {
            texture:          mSpeciesLayers.tex,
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
            const flSpec = fl ? fieldSpecFromFluidLayers(fl, 'sph_species') : null;
            if (flSpec) {
                flSpec.label = `SPH Species (${mColorSym.n})`;
                flSpec.styleHint = { ...(flSpec.styleHint || {}), source: 'layer' };
                fields.push(flSpec);
            }
        }
        if (primary) {
            fields.push(fieldSpecFromBufferComponent('sph', primary, {
                label:         'SPH Density & Speed (rho, |v|)',
                kind:          'scalar',
                channels:      [0, 1],
                channelLabels: ['rho', '|v|'],
                domain:        'unit_01',
                defaultRange:  [0, 1.4],
            }));
        }
        if (mVelocityPreview) {
            fields.push(fieldSpecFromBufferComponent('velocity', mVelPreviewView, {
                label:         'SPH Velocity (vx, vy)',
                kind:          'vec2',
                channels:      [0, 1],
                channelLabels: ['vx', 'vy'],
                domain:        'signed',
                defaultRange:  [-2, 2],
                groupAction:   { type: 'tangent' },
            }));
        }
        return fields;
    }

    function getPatternData(mainBuffer) {
        flushPendingParticles();
        const primary = mainBuffer || mMainBuffer;
        const components = [{ name: 'sph', buffer: primary }];
        if (mVelocityPreview) components.push({ name: 'velocity', buffer: mVelPreviewView });
        return makeMultiComponentPatternData({
            components,
            getFluidColorLayers,
            getFields: () => getFieldSpecs(primary),
        });
    }

    function getComponentTree() {
        return [
            { id: 'sph',      kind: 'buffer', children: [] },
            { id: 'velocity', kind: 'buffer', children: [] },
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
        mPendingParticles = null;
    }

    function dispose(gl) {
        const g = gl || mGLCtx?.gl;
        if (!g) return;
        disposeUint32DoubleFBO(g, mParticles);
        disposeFBO(g, mDensity);
        disposeFBO(g, mVelocityPreview);
        mParticles = mDensity = mVelocityPreview = null;
        disposeSpeciesLayers(g);
        disposeFoldLut(g);
        mPendingParticles = null;
        if (mDummyUintTex) {
            try { g.deleteTexture(mDummyUintTex); } catch (_) { /* ignore */ }
            mDummyUintTex = null;
        }
    }

    return {
        init,
        onResize,
        setGroup,
        setGroupTables,
        getGroup:              () => mGroup,
        getGroupTables:        () => mGroupTables,
        getDomainBounds:       () => mDomainBounds,
        getParticlesBuffer:    () => mParticles,
        getDensityBuffer:      () => mDensity,
        getVelocityPreview:    () => mVelPreviewView,
        getSpeciesLayers:      () => (isColorSymActive() ? mSpeciesLayers : null),
        isColorSymActive,
        getColorSymState:      () => mColorSym,
        setColorSymState,
        getColorStyle:         resolveColorStyle,
        setColorStyleGetter:   (fn) => { mGetColorStyle = fn; },
        getLayerCount,
        setSplatParams,
        getSplatParams:        () => ({ ...mSplatParams }),
        ensureFoldLut,
        getFoldLut,
        invalidateFoldLut,
        getDummyUintTex,
        flushPendingParticles,
        syncPreviewBuffer,
        brush,
        clearParticles,
        sampleParticleAt,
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
            ? `SPH \u00B7 ${mColorSym.n} species`
            : 'SPH \u00B7 single species',
        dispose,
    };
}
