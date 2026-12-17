/**
 * FluidContext.js
 *
 * Shared multi-buffer simulation context for the Navier-Stokes orbifold fluid
 * pipeline (passed as the 3rd argument to workers by PipelineManager).
 *
 * Owns:
 *   - dye (aliases PipelineManager's primary RGBA DoubleFBO at gridSize)
 *   - velocity (RG32F/RG16F DoubleFBO at simResolution)
 *   - curl (R32F/R16F FBO at simResolution)
 *   - divergence (R32F/R16F FBO at simResolution)
 *   - pressure (R32F/R16F DoubleFBO at simResolution)
 *   - velocityInit (optional RG32F/RG16F scratch FBO for implicit viscosity)
 *
 * Phase 6 color-symmetry seam:
 *   Dye buffers are accessed through getDyeBuffer(), getDyeLayerCount(), and
 *   forEachDyeLayer(fn), and splat() accepts an optional layerIndex (default 0).
 *   In Phase 6 this extends cleanly to N separated per-coset dye layers feeding
 *   PatternData.getDensityLayers().
 */

import {
    createFBO,
    createDoubleFBO,
    makeMultiComponentPatternData,
    initFragments,
    NS_programs,
    nsFragments,
    foldPointWithFrame,
    transformWithFrame,
    pushforwardVector,
    resolveMetricParams,
    saveBufferData,
    loadBufferData,
    fa2str,
    str2fa,
} from './modules.js';

export const SIM_RESOLUTIONS = ['64', '128', '256', '512'];
export const SPLAT_SHAPES = ['gauss', 'disk', 'ring'];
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
    let mSimResolution  = parseSimRes(options.simResolution ?? 256, 256);

    let mVelocity       = null;
    let mVelocityInit   = null;
    let mCurl           = null;
    let mDivergence     = null;
    let mPressure       = null;
    let mUseHalf        = false;
    let mManualFilter   = false;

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
        const hasHalf = !!(gl.RG16F && gl.R16F && gl.HALF_FLOAT);
        mUseHalf = noFloatLinear && hasHalf;
        mManualFilter = noFloatLinear && !hasHalf;

        const rgInt  = mUseHalf ? gl.RG16F : gl.RG32F;
        const rInt   = mUseHalf ? gl.R16F  : gl.R32F;
        const type   = mUseHalf ? gl.HALF_FLOAT : gl.FLOAT;
        const filter = mManualFilter ? gl.NEAREST : gl.LINEAR;
        return { rgInt, rInt, type, filter };
    }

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
    }

    function clearVelocity() {
        clearDouble(mVelocity, [0, 0, 0, 0]);
        clearSingle(mCurl, [0, 0, 0, 0]);
        clearSingle(mDivergence, [0, 0, 0, 0]);
    }

    function clearPressure() {
        clearDouble(mPressure, [0, 0, 0, 0]);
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
    }

    function onResize(mainBuffer) {
        mDye = mainBuffer;
    }

    function setGroup(group) {
        mGroup = group;
    }

    function setSimResolution(size) {
        const next = parseSimRes(size, 256);
        if (next === mSimResolution && mVelocity && mVelocity.width === next) return false;
        mSimResolution = next;
        if (mGLCtx) {
            allocateSimBuffers(next);
            if (api.notifyImageChanged) api.notifyImageChanged();
        }
        return true;
    }

    // ── Phase 6 color-symmetry dye-layer seam ────────────────────────────────

    function getDyeBuffer() {
        return mDye || (api.getBuffer ? api.getBuffer() : null);
    }

    function getDyeLayerCount() {
        return 1;
    }

    function forEachDyeLayer(fn) {
        const dye = getDyeBuffer();
        if (dye && typeof fn === 'function') fn(dye, 0);
    }

    // ── Multi-component PatternData & component tree ─────────────────────────

    function getPatternData(mainBuffer) {
        const dye = mainBuffer || getDyeBuffer();
        const components = [{ name: 'dye', buffer: dye }];
        if (mVelocity) components.push({ name: 'velocity',  buffer: mVelocity });
        if (mCurl)     components.push({ name: 'vorticity', buffer: mCurlView });
        if (mPressure) components.push({ name: 'pressure',  buffer: mPressure });
        return makeMultiComponentPatternData({ components });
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

    /**
     * Stamp a directional velocity and/or RGBA dye splat (point or capsule) into
     * the fluid buffers with optional exact orbifold tangent-frame folding and
     * seamless crown stamping across fundamental-domain boundaries.
     *
     * @param {object} opt
     * @param {number[]} opt.pointA       [x, y] in simulation coords [-1, 1]^2
     * @param {number[]} [opt.pointB]     [x, y] capsule end (defaults to pointA)
     * @param {number}   [opt.vx=0]       velocity impulse X (world units/sec)
     * @param {number}   [opt.vy=0]       velocity impulse Y (world units/sec)
     * @param {number[]} [opt.color]      premultiplied [r*a, g*a, b*a, a]
     * @param {number}   [opt.radius=0.06] world-unit splat radius
     * @param {string}   [opt.shape='gauss'] 'gauss' | 'disk' | 'ring'
     * @param {number}   [opt.ringAspect=0.5]
     * @param {string}   [opt.mode='both'] 'both' | 'velocity' | 'dye'
     * @param {string}   [opt.dyeBlend='over'] 'over' | 'add'
     * @param {boolean}  [opt.symmetry=true]
     * @param {boolean}  [opt.applySym=true] run applySymmetry() immediately after
     * @param {number}   [opt.layerIndex=0] Phase 6 color-class layer seam
     */
    function splat(opt = {}) {
        if (!mGLCtx || !mGLCtx.gl) return;
        const dyeBuf = getDyeBuffer();
        const mode = opt.mode || 'both';
        const doVel = (mode === 'both' || mode === 'velocity') && !!mVelocity;
        const doDye = (mode === 'both' || mode === 'dye') && !!dyeBuf;
        if (!doVel && !doDye) return;

        const pA = opt.pointA || [0, 0];
        const pB = opt.pointB || pA;
        const vx = opt.vx ?? 0;
        const vy = opt.vy ?? 0;
        const color = opt.color || [0.6, 0.2, 0.8, 0.8];
        const radius = Math.max(0.002, opt.radius ?? 0.06);
        const shapeId = SPLAT_SHAPE_ID[opt.shape] ?? 0;
        const ringAspect = opt.ringAspect ?? 0.5;
        const dyeBlendMode = (opt.dyeBlend === 'add') ? 2 : 1;
        const useSym = opt.symmetry !== false && !!mGroup;
        const wantApplySym = opt.applySym !== false;
        const _layerIndex = opt.layerIndex ?? 0; // Phase 6 seam

        // Build list of stamps: primary in FD (+ crown neighbors near FD boundary)
        const stamps = [];
        if (useSym) {
            const folded = foldPointWithFrame(mGroup, pA, 80);
            const pA0 = folded.pnt;
            const pB0 = (pB === pA) ? pA0 : transformWithFrame(folded.transform, pB).pnt;
            const v0  = pushforwardVector(folded.Q, [vx, vy]);
            stamps.push({ pA: pA0, pB: pB0, v: v0 });

            // Stamp immediate neighbor crown images that fall near [-1, 1]^2 so
            // splats near a wall or corner blend seamlessly across FD seams.
            const directTrs = (typeof mGroup.getTransforms === 'function') ? mGroup.getTransforms() : [];
            const bound = 1.0 + 2.5 * radius;
            for (let i = 0; i < directTrs.length; i++) {
                const tr = directTrs[i];
                const nbA = transformWithFrame(tr, pA0);
                const maxCoord = Math.max(Math.abs(nbA.pnt[0]), Math.abs(nbA.pnt[1]));
                if (maxCoord > bound) continue;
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

        if (useSym && wantApplySym && api.applySymmetry) {
            api.applySymmetry(mode === 'velocity' ? 'velocity' : (mode === 'dye' ? 'dye' : 'all'));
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

    function captureAuxSnapshot() {
        const vel = readRG(mVelocity);
        return vel ? { velocity: vel } : null;
    }

    function restoreAuxSnapshot(snap) {
        if (!snap || !snap.velocity || !snap.velocity.data) return;
        const v = snap.velocity;
        writeRG(mVelocity, v.data, v.width, v.height);
        clearPressure();
    }

    function getAuxBufferData() {
        const vel = readRG(mVelocity);
        if (!vel) return null;
        return {
            velocity: saveBufferData({
                name:          'FluidContext.velocity',
                width:         vel.width,
                height:        vel.height,
                components:    2,
                useBinary:     true,
                readData:      () => vel.data,
                getLegacyData: () => fa2str(vel.data),
            }),
        };
    }

    function setAuxBufferData(data) {
        if (!data || !data.velocity || !mVelocity) return;
        loadBufferData(data.velocity, {
            name:        'FluidContext.velocity',
            writeData:   (fa, w, h) => writeRG(mVelocity, fa, w, h),
            writeLegacy: (d) => writeRG(mVelocity, str2fa(d.buffer), d.width, d.height),
        });
        clearPressure();
    }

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

    function sampleVelocityAt(simPnt) {
        if (!mGLCtx || !mGLCtx.gl || !mVelocity || !mVelocity.read || !simPnt) return null;
        const gl = mGLCtx.gl;
        const w = mVelocity.width, h = mVelocity.height;
        const px = Math.max(0, Math.min(w - 1, Math.floor((0.5 * simPnt[0] + 0.5) * w)));
        const py = Math.max(0, Math.min(h - 1, Math.floor((0.5 * simPnt[1] + 0.5) * h)));
        const out = new Float32Array(4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, mVelocity.read.fbo);
        gl.readPixels(px, py, 1, 1, gl.RGBA, gl.FLOAT, out);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return [out[0], out[1]];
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
            uMetricRadius: mp.radius,
            uMetricMinMu:  mp.minMu,
            uManualFilter: mManualFilter,
        });
        prog.blit(mCurl);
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
    }

    return {
        // PipelineManager hooks
        init,
        onResize,
        setGroup,
        getPatternData,
        getComponentTree,
        getStatusSuffix,
        captureAuxSnapshot,
        restoreAuxSnapshot,
        getAuxBufferData,
        setAuxBufferData,
        dispose,

        // Buffer & resolution accessors
        getGLCtx:           () => mGLCtx,
        getGroup:           () => mGroup,
        getSimResolution:   () => mSimResolution,
        setSimResolution,
        usesManualFilter:   () => mManualFilter,
        getDyeBuffer,
        getDyeLayerCount,
        forEachDyeLayer,
        getVelocityBuffer:  () => mVelocity,
        getCurlBuffer:      () => mCurl,
        getDivergenceBuffer: () => mDivergence,
        getPressureBuffer:  () => mPressure,
        ensureVelocityInitBuffer,

        // Fluid operations
        clearDye,
        clearVelocity,
        clearPressure,
        clearAll,
        splat,
        sampleVelocityAt,
        computeCurl,
        hasActiveSymmetrization,
        applySymmetry:      (which, opt) => api.applySymmetry?.(which, opt),
        notifyImageChanged: () => api.notifyImageChanged?.(),
        beginBufferEdit:    (label) => api.beginBufferEdit?.(label),
        markBufferDirty:    () => api.markBufferDirty?.(),
        endBufferEdit:      () => api.endBufferEdit?.(),
    };
}
