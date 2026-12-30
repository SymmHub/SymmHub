/**
 * GrayScottInitializer.js
 *
 * ProcessingWorker: fills the shared DoubleFBO with initial Gray-Scott data.
 *
 * Supports four init types:
 *   'clear uniform' — fills with the stable uniform solution UV for (feedCoeff, killCoeff)
 *   'clear 10'      — fills with [1, 0, 0, 1] (U=1, V=0)
 *   'noise'         — simplex noise via the gsNoise1 shader
 *   'sym noise'     — symmetrised noise via the symNoise shader (requires setGroup())
 *
 * By default (syncFeedKill: true), reads live (Feed, Kill) from the active
 * GrayScottWorker in the pipeline so Init always matches the current PDE state.
 */

import {
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamGroup,
    ParamString,
    ParamUiFolder,
    ParamUiRow,
    DataPacking,
    GroupUtils,
    initFragments,
    gs_uniformUV,
    GS_programs,
    gsFragments,
} from './modules.js';

const MYNAME = 'GrayScottInitializer';
const DEBUG  = false;

const INIT_TYPE_UNIFORM   = 'clear uniform';
const INIT_TYPE_CLEAR10   = 'clear 10';
const INIT_TYPE_NOISE     = 'noise';
const INIT_TYPE_SYM_NOISE = 'sym noise';

const initTypeNames = [INIT_TYPE_UNIFORM, INIT_TYPE_CLEAR10, INIT_TYPE_NOISE, INIT_TYPE_SYM_NOISE];

export const GS_COLOR_INIT_PATCHES = 'color patches';
export const GS_COLOR_INIT_SEEDS   = 'color seeds';
export const GS_COLOR_INIT_NOISE   = 'per-class noise';
export const GS_COLOR_INIT_CLEAR10 = 'clear 10';
export const GS_COLOR_INIT_TYPES   = [
    GS_COLOR_INIT_PATCHES,
    GS_COLOR_INIT_SEEDS,
    GS_COLOR_INIT_NOISE,
    GS_COLOR_INIT_CLEAR10,
];

const GS_COLOR_INIT_ID = {
    [GS_COLOR_INIT_PATCHES]: 0,
    [GS_COLOR_INIT_SEEDS]:   1,
    [GS_COLOR_INIT_NOISE]:   2,
    [GS_COLOR_INIT_CLEAR10]: 3,
};

const RESTART_ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
    '<rect x="4.5" y="4.5" width="2.5" height="15" rx="0.5"/>' +
    '<polygon points="7.5,12 13.5,6 13.5,18"/>' +
    '<polygon points="13.5,12 19.5,6 19.5,18"/>' +
    '</svg>';

// ── Worker ───────────────────────────────────────────────────────────────────

function GrayScottInitializer(options = {}) {

    let mGLCtx      = null;
    let mSimCtx     = options.simCtx || null;
    let mGroup      = null;
    let mParams     = null;
    let mOnChange   = options.onChange || null;
    let mOnIdChange = null;
    let mOnInitializeNow = null;
    let mGetFeedKill = options.getFeedKill || null;
    const mIdRef    = { id: options.id ?? 'GS initialization' };

    const mConfig = {
        enabled:       options.enabled       ?? true,
        initType:      options.initType      ?? INIT_TYPE_NOISE,
        colorInitType: options.colorInitType ?? GS_COLOR_INIT_PATCHES,
        seed:          options.seed          ?? 1,
        syncFeedKill:  options.syncFeedKill  ?? true,
        feedCoeff:    options.feedCoeff    ?? 0.062,
        killCoeff:    options.killCoeff    ?? 0.0609,
        noiseParams: {
            noiseCell:           options.noiseCell           ?? 0.2,
            noiseFactor:         options.noiseFactor         ?? -0.4,
            noiseX:              options.noiseX              ?? 0,
            noiseY:              options.noiseY              ?? 0,
            noiseCapSizeX:       options.noiseCapSizeX       ?? 0.2,
            noiseCapSizeY:       options.noiseCapSizeY       ?? 0.2,
            noiseCapCenterX:     options.noiseCapCenterX     ?? 0.2,
            noiseCapCenterY:     options.noiseCapCenterY     ?? 0,
            noiseCrownWordCount: options.noiseCrownWordCount ?? 1,
            lineThickness:       options.lineThickness       ?? 0.005,
        },
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function effectiveFeedKill() {
        if (mConfig.syncFeedKill && typeof mGetFeedKill === 'function') {
            const pair = mGetFeedKill();
            if (Array.isArray(pair) && pair.length >= 2 && Number.isFinite(pair[0]) && Number.isFinite(pair[1])) {
                return pair;
            }
        }
        return [mConfig.feedCoeff, mConfig.killCoeff];
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        if (DEBUG) console.log(`${MYNAME}.init()`);
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(gsFragments);
    }

    function getRequiredPrograms(ctx = {}) {
        if (!mConfig.enabled || !ctx.needsInit) return [];
        if (mSimCtx && typeof mSimCtx.isPhaseTwistActive === 'function' && mSimCtx.isPhaseTwistActive()) {
            return [{ builder: GS_programs, name: 'gsInitPhaseTwist', label: 'Phase-Twist GS Init', weight: 1, expectedMs: 120 }];
        }
        if (mSimCtx && typeof mSimCtx.isColorSymActive === 'function' && mSimCtx.isColorSymActive()) {
            return [
                { builder: GS_programs, name: 'gsInitULayers', label: 'Color GS Substrate Init', weight: 1, expectedMs: 120 },
                { builder: GS_programs, name: 'gsInitVLayers', label: 'Color GS Activator Init', weight: 1, expectedMs: 140 },
            ];
        }
        if (mConfig.initType === INIT_TYPE_SYM_NOISE && mGroup) {
            return [{ builder: GS_programs, name: 'symNoise', label: 'Symmetrized Noise', weight: 1, expectedMs: 140 }];
        }
        if (mConfig.initType === INIT_TYPE_NOISE || mConfig.initType === INIT_TYPE_SYM_NOISE) {
            return [{ builder: GS_programs, name: 'gsNoise1', label: 'Gray-Scott Noise', weight: 1, expectedMs: 120 }];
        }
        return [];
    }

    function setGroup(group) {
        mGroup = group;
    }

    // ── initialisation ────────────────────────────────────────────────────────

    function _initColorLayers(ctx) {
        const uBuf = ctx.getSubstrateBuffer ? ctx.getSubstrateBuffer() : null;
        const vLayers = ctx.getLayersBuffer ? ctx.getLayersBuffer() : null;
        if (!uBuf || !vLayers) return;

        const gl = mGLCtx.gl;
        const progU = GS_programs.getProgram(gl, 'gsInitULayers');
        const progV = GS_programs.getProgram(gl, 'gsInitVLayers');
        if (!progU || !progV) return;

        const n = mConfig.noiseParams;
        const bounds = ctx.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const modeId = GS_COLOR_INIT_ID[mConfig.colorInitType] ?? 0;

        const sharedUni = {
            u_aspect:      vLayers.height / vLayers.width,
            u_scale:       0.5,
            u_rotation:    0,
            u_center:      [0.5, 0.5],
            uInitMode:     modeId,
            uLayerCount:   vLayers.layerCount,
            uDomainCenter: bounds.center,
            uDomainRadius: bounds.radius,
            uNoiseCell:    n.noiseCell,
            uNoiseFactor:  n.noiseFactor,
            uSeed:         mConfig.seed | 0,
        };

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, vLayers.width, vLayers.height);

        progU.bind();
        progU.setUniforms(sharedUni);
        progU.blit(uBuf.write);

        progV.bind();
        progV.setUniforms(sharedUni);
        for (let s = 0; s < vLayers.sliceCount; s++) {
            progV.setUniforms({ uSliceIndex: s });
            progV.blit(vLayers.writeFBOs[s]);
        }

        uBuf.swap();
        vLayers.swap();

        ctx.applySymmetry?.('layers', { silent: true });
        ctx.syncPreviewBuffer?.();
    }

    function _initPhaseTwist(ctx) {
        const pb = ctx.getPhaseBuffer ? ctx.getPhaseBuffer() : null;
        if (!pb) return;
        const gl = mGLCtx.gl;
        const prog = GS_programs.getProgram(gl, 'gsInitPhaseTwist');
        if (!prog) return;
        const n = mConfig.noiseParams;
        const bounds = ctx.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const modeId = GS_COLOR_INIT_ID[mConfig.colorInitType] ?? 0;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, pb.width, pb.height);
        prog.bind();
        prog.setUniforms({
            u_aspect:      pb.height / pb.width,
            u_scale:       0.5,
            u_rotation:    0,
            u_center:      [0.5, 0.5],
            uInitMode:     modeId,
            uLayerCount:   ctx.getLayerCount ? ctx.getLayerCount() : 2,
            uDomainCenter: bounds.center,
            uDomainRadius: bounds.radius,
            uNoiseCell:    n.noiseCell,
            uNoiseFactor:  n.noiseFactor,
            uSeed:         mConfig.seed | 0,
        });
        prog.blit(pb.write);
        pb.swap();

        ctx.applySymmetry?.('scalar', { silent: true });
        ctx.syncPreviewBuffer?.();
    }

    function initialize(buffer, simCtx) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simCtx || mSimCtx;
        if (ctx && typeof ctx.isPhaseTwistActive === 'function' && ctx.isPhaseTwistActive()) {
            _initPhaseTwist(ctx);
            return;
        }
        if (ctx && typeof ctx.isColorSymActive === 'function' && ctx.isColorSymActive()) {
            _initColorLayers(ctx);
            return;
        }
        if (DEBUG) console.log(`${MYNAME}.initialize() initType:`, mConfig.initType);

        switch (mConfig.initType) {
        case INIT_TYPE_UNIFORM:
            _clearUniform(buffer);
            break;
        case INIT_TYPE_CLEAR10:
            _clearBuffer(buffer, [1, 0, 0, 1]);
            break;
        case INIT_TYPE_SYM_NOISE:
            if (mGroup) { _applySymNoise(buffer); break; }
            // Fall through to regular noise if no group is set
        case INIT_TYPE_NOISE:
        default:
            _applyNoise(buffer);
            break;
        }
    }

    /** Fill both FBO sides with a constant RGBA colour. */
    function _clearBuffer(buffer, color) {
        const gl = mGLCtx.gl;
        gl.clearColor(color[0], color[1], color[2], color[3]);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, buffer.write.fbo);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, buffer.read.fbo);
        gl.clear(gl.COLOR_BUFFER_BIT);
    }

    /** Fill with the stable uniform (U, V) solution for (feedCoeff, killCoeff). */
    function _clearUniform(buffer) {
        const [feed, kill] = effectiveFeedKill();
        const uv = gs_uniformUV(feed, kill);
        _clearBuffer(buffer, [uv[0], uv[1], 0, 1]);
    }

    /** Fill with simplex noise via the gsNoise1 shader. */
    function _applyNoise(buffer) {
        const gl      = mGLCtx.gl;
        const program = GS_programs.getProgram(gl, 'gsNoise1');
        const n       = mConfig.noiseParams;
        const [feed, kill] = effectiveFeedKill();

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, buffer.width, buffer.height);
        program.bind();

        program.setUniforms({
            u_aspect: buffer.height / buffer.width,
            u_scale:  1,
            u_rotation: 0, u_center: [0, 0],
        });

        program.setUniforms({
            killCoeff:   kill,
            feedCoeff:   feed,
            NoiseCell:   n.noiseCell,
            NoiseFactor: n.noiseFactor,
            NoiseCenter: [n.noiseX, n.noiseY],
        });

        program.blit(buffer.write);
        buffer.swap();
    }

    /** Fill with symmetrised noise via the symNoise shader (requires a group). */
    function _applySymNoise(buffer) {
        const gl      = mGLCtx.gl;
        const program = GS_programs.getProgram(gl, 'symNoise');
        const n       = mConfig.noiseParams;
        const group   = mGroup;
        const [feed, kill] = effectiveFeedKill();

        const gens  = group.getReverseITransforms();
        const trans = GroupUtils.makeTransforms(gens, { maxWordLength: n.noiseCrownWordCount });

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, buffer.width, buffer.height);
        program.bind();

        program.setUniforms({
            u_aspect: buffer.height / buffer.width,
            u_scale:  1,
            u_rotation: 0, u_center: [0, 0],
        });

        const fd               = group.getFundDomain();
        const crownDataSampler = DataPacking.createGroupDataSampler(gl);
        DataPacking.packGroupToSampler(gl, crownDataSampler, { s: fd, t: trans });

        const uv = gs_uniformUV(feed, kill);

        program.setUniforms({
            GroupData:      crownDataSampler,
            NoiseCell:      n.noiseCell,
            NoiseFactor:    n.noiseFactor,
            NoiseCenter:    [n.noiseX, n.noiseY],
            uLineThickness: n.lineThickness,
            CapRadius:      [n.noiseCapSizeX,   n.noiseCapSizeY  ],
            CapCenter:      [n.noiseCapCenterX, n.noiseCapCenterY],
            uBaseColor:     [uv[0], uv[1], 0, 0],
        });

        // Blit twice to initialise both FBO sides
        program.blit(buffer.write);
        buffer.swap();
        program.blit(buffer.write);
    }

    // ── process (no-op) ───────────────────────────────────────────────────────

    function process(buffer, time) { /* no-op: only runs via initialize() */ }

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        const c = mConfig;
        const n = c.noiseParams;
        const oc = notifyChange;
        return {
            id:           ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:       ParamBool({   obj: c, key: 'enabled',       name: 'enabled',       tooltip: 'Toggle initialization pass', onChange: oc }),
            initType:      ParamChoice({ obj: c, key: 'initType',      choice: initTypeNames, name: 'init type', tooltip: 'Initial state generator (scalar mode)', onChange: oc }),
            colorInitType: ParamChoice({ obj: c, key: 'colorInitType', choice: GS_COLOR_INIT_TYPES, name: 'color init', tooltip: 'Symmetry-breaking multi-class initializer (color sym mode)', onChange: oc }),
            seed:          ParamInt({    obj: c, key: 'seed',          min: 0, max: 9999, step: 1, name: 'seed', tooltip: 'Random seed for color patches/seeds/noise', onChange: oc }),
            syncFeedKill:  ParamBool({   obj: c, key: 'syncFeedKill',  name: 'use sim F, k',  tooltip: 'Match active simulation F/k', onChange: oc }),
            feedCoeff:    ParamFloat({  obj: c, key: 'feedCoeff',    min: -0.1, max: 1.0, step: 0.0000001, name: 'override F', tooltip: 'Manual Feed override', onChange: oc }),
            killCoeff:    ParamFloat({  obj: c, key: 'killCoeff',    min: -0.1, max: 1.0, step: 0.0000001, name: 'override k', tooltip: 'Manual Kill override', onChange: oc }),
            noiseParams: ParamGroup({
                name: 'noise params',
                params: {
                    noiseCell:           ParamFloat({ obj: n, key: 'noiseCell',           min: 0, max: 1,   step: 0.00001, name: 'noise cell',     tooltip: 'Simplex noise cell size', onChange: oc }),
                    noiseFactor:         ParamFloat({ obj: n, key: 'noiseFactor',         min: -1, max: 1,  step: 0.00001, name: 'noise factor',   tooltip: 'Noise perturbation amplitude', onChange: oc }),
                    lineThickness:       ParamFloat({ obj: n, key: 'lineThickness',       min: 0, max: 1,   step: 0.00001, name: 'line thickness', tooltip: 'Domain seed line width', onChange: oc }),
                    noiseX:              ParamFloat({ obj: n, key: 'noiseX',              min: -10, max: 10, step: 0.00001, name: 'noise x',       tooltip: 'Noise field offset X', onChange: oc }),
                    noiseY:              ParamFloat({ obj: n, key: 'noiseY',              min: -10, max: 10, step: 0.00001, name: 'noise y',       tooltip: 'Noise field offset Y', onChange: oc }),
                    noiseCapSizeX:       ParamFloat({ obj: n, key: 'noiseCapSizeX',       min: 0, max: 10,  step: 0.00001, name: 'cap size x',     tooltip: 'Seed cap radius X', onChange: oc }),
                    noiseCapSizeY:       ParamFloat({ obj: n, key: 'noiseCapSizeY',       min: 0, max: 10,  step: 0.00001, name: 'cap size y',     tooltip: 'Seed cap radius Y', onChange: oc }),
                    noiseCapCenterX:     ParamFloat({ obj: n, key: 'noiseCapCenterX',     min: 0, max: 10,  step: 0.00001, name: 'cap center x',   tooltip: 'Seed cap center X', onChange: oc }),
                    noiseCapCenterY:     ParamFloat({ obj: n, key: 'noiseCapCenterY',     min: 0, max: 10,  step: 0.00001, name: 'cap center y',   tooltip: 'Seed cap center Y', onChange: oc }),
                    noiseCrownWordCount: ParamInt({   obj: n, key: 'noiseCrownWordCount', min: 0, max: 10,               name: 'crown count',      tooltip: 'Neighbor crown word length', onChange: oc }),
                },
            }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const initRow = ParamUiRow({
            name: 'init type',
            labelWidth: '40%',
            tooltip: 'Initial state generator (scalar mode)',
            action: {
                icon: RESTART_ICON,
                title: 'Run Initialize Now',
                onClick: () => { if (typeof mOnInitializeNow === 'function') mOnInitializeNow(); },
            },
        });
        const fkFolder = ParamUiFolder({ name: 'override F / k', open: false });
        const fkRow    = ParamUiRow({ name: 'F / k', tooltip: 'Manual Feed / Kill override (used when "use sim F, k" is off)' });
        return {
            _initRow:      initRow,
            initType:      initRow.contain(p.initType),
            colorInitType: p.colorInitType,
            seed:          p.seed,
            syncFeedKill:  p.syncFeedKill,
            noiseParams:   p.noiseParams,
            _fkFolder:     fkFolder,
            _fkRow:        fkFolder.contain(fkRow),
            feedCoeff:     fkFolder.contain(fkRow.contain(p.feedCoeff, { tooltip: 'Override Feed (F)' })),
            killCoeff:     fkFolder.contain(fkRow.contain(p.killCoeff, { tooltip: 'Override Kill (k)' })),
        };
    }

    // ── public API ────────────────────────────────────────────────────────────

    return {
        init,
        getRequiredPrograms,
        process,
        initialize,
        hasInlineInitButton: true,
        setOnInitializeNow:  (fn) => { mOnInitializeNow = fn; },
        setGroup,
        setGetFeedKill:    (fn) => { mGetFeedKill = fn; },
        getEffectiveFeedKill: effectiveFeedKill,
        getId:             () => mIdRef.id,
        setId:             (id) => { mIdRef.id = id; },
        setOnIdChange:     (fn) => { mOnIdChange = fn; },
        setOnChange:       (fn) => { mOnChange = fn; },
        getName:           () => mIdRef.id || 'GS initialization',
        getClassName:      () => MYNAME,
        getParams,
        getPanelParams,
        get enabled()      { return !!mConfig.enabled; },
    };

} // GrayScottInitializer

export { GrayScottInitializer };
