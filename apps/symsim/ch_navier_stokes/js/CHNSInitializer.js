/**
 * CHNSInitializer.js
 *
 * ProcessingWorker: seeds mass-conserving multi-phase concentrations
 * (filaments, droplets, spinodal noise, voronoi cells, color bands, pinwheel,
 * clear) and an optional initial G-symmetric velocity field (none, shear,
 * vortex pairs, curl noise, radial swirl).
 */

import {
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiRow,
    initFragments,
    CHNS_programs,
    chnsFragments,
} from './modules.js';

const MYNAME = 'CHNSInitializer';

export const CHNS_INIT_FILAMENTS = 'filaments';
export const CHNS_INIT_DROPLETS  = 'droplets';
export const CHNS_INIT_SPINODAL  = 'spinodal noise';
export const CHNS_INIT_VORONOI   = 'voronoi cells';
export const CHNS_INIT_BANDS     = 'color bands';
export const CHNS_INIT_PINWHEEL  = 'pinwheel';
export const CHNS_INIT_CLEAR     = 'clear';

export const CHNS_INIT_TYPES = [
    CHNS_INIT_FILAMENTS,
    CHNS_INIT_DROPLETS,
    CHNS_INIT_SPINODAL,
    CHNS_INIT_VORONOI,
    CHNS_INIT_BANDS,
    CHNS_INIT_PINWHEEL,
    CHNS_INIT_CLEAR,
];

const CHNS_INIT_ID = {
    [CHNS_INIT_FILAMENTS]: 0,
    [CHNS_INIT_DROPLETS]:  1,
    [CHNS_INIT_SPINODAL]:  2,
    [CHNS_INIT_VORONOI]:   3,
    [CHNS_INIT_BANDS]:     4,
    [CHNS_INIT_PINWHEEL]:  5,
    [CHNS_INIT_CLEAR]:     6,
};

export const CHNS_VEL_INIT_TYPES = ['none', 'shear', 'vortex pairs', 'curl noise', 'radial'];
const CHNS_VEL_INIT_ID = {
    'none':         0,
    'shear':        1,
    'vortex pairs': 2,
    'curl noise':   3,
    'radial':       4,
};

const RESTART_ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
    '<rect x="4.5" y="4.5" width="2.5" height="15" rx="0.5"/>' +
    '<polygon points="7.5,12 13.5,6 13.5,18"/>' +
    '<polygon points="13.5,12 19.5,6 19.5,18"/>' +
    '</svg>';

function CHNSInitializer(options = {}) {

    let mGLCtx           = null;
    let mSimCtx          = options.simCtx || null;
    let mGroup           = null;
    let mParams          = null;
    let mOnChange        = options.onChange || null;
    let mOnIdChange      = null;
    let mOnInitializeNow = null;
    const mIdRef         = { id: options.id ?? 'CH-NS initialization' };

    const mConfig = {
        enabled:     options.enabled     ?? true,
        initType:    options.initType    ?? CHNS_INIT_DROPLETS,
        initVel:     options.initVel     ?? 'vortex pairs',
        velStrength: options.velStrength ?? 1.2,
        noiseScale:  options.noiseScale  ?? 3.0,
        seed:        options.seed        ?? 7,
        noiseCell:   options.noiseCell   ?? 0.16,
        noiseFactor: options.noiseFactor ?? 0.45,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(chnsFragments);
    }

    function setGroup(group) {
        mGroup = group;
    }

    function getRequiredPrograms(ctx = {}) {
        if (!mConfig.enabled || !ctx.needsInit) return [];
        const specs = [
            { builder: CHNS_programs, name: 'chnsInitVelocity', label: 'CH-NS Velocity Init', weight: 1, expectedMs: 90 },
        ];
        if (mSimCtx?.isColorSymActive?.()) {
            specs.push({ builder: CHNS_programs, name: 'chnsInitLayers', label: 'CH-NS Phase Init', weight: 1, expectedMs: 140 });
        } else {
            specs.push({ builder: CHNS_programs, name: 'chnsInitScalar', label: 'CH-NS Binary Init', weight: 1, expectedMs: 100 });
        }
        return specs;
    }

    function initVelocity(ctx, bounds) {
        const vel = ctx.getVelocityBuffer?.();
        if (!vel) return;
        const gl = mGLCtx.gl;
        ctx.clearVelocity?.();
        ctx.clearPressure?.();

        const velModeId = CHNS_VEL_INIT_ID[mConfig.initVel] ?? 0;
        if (velModeId === 0 || Math.abs(mConfig.velStrength) <= 1e-6) return;

        const prog = CHNS_programs.getProgram(gl, 'chnsInitVelocity');
        if (!prog) return;
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, vel.width, vel.height);
        prog.bind();
        prog.setUniforms({
            u_aspect:      1.0,
            u_scale:       0.5,
            u_rotation:    0,
            u_center:      [0.5, 0.5],
            uVelMode:      velModeId,
            uDomainCenter: bounds.center,
            uDomainRadius: bounds.radius,
            uVelStrength:  Number(mConfig.velStrength) || 0,
            uNoiseScale:   Number(mConfig.noiseScale) || 3.0,
            uSeed:         mConfig.seed | 0,
        });
        prog.blit(vel.write);
        vel.swap();
        ctx.applySymmetry?.('velocity', { silent: true });
    }

    function initialize(buffer, simCtx) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simCtx || mSimCtx;
        if (!ctx) return;

        const bounds = ctx.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const modeId = CHNS_INIT_ID[mConfig.initType] ?? 0;
        const gl = mGLCtx.gl;

        if (ctx.isColorSymActive?.()) {
            const layers = ctx.getLayersBuffer?.();
            const prog = CHNS_programs.getProgram(gl, 'chnsInitLayers');
            if (layers && prog) {
                gl.disable(gl.BLEND);
                gl.viewport(0, 0, layers.width, layers.height);
                prog.bind();
                prog.setUniforms({
                    u_aspect:      layers.height / layers.width,
                    u_scale:       0.5,
                    u_rotation:    0,
                    u_center:      [0.5, 0.5],
                    uInitMode:     modeId,
                    uLayerCount:   layers.layerCount,
                    uDomainCenter: bounds.center,
                    uDomainRadius: bounds.radius,
                    uNoiseCell:    mConfig.noiseCell,
                    uNoiseFactor:  mConfig.noiseFactor,
                    uSeed:         mConfig.seed | 0,
                });
                for (let s = 0; s < layers.sliceCount; s++) {
                    prog.setUniforms({ uSliceIndex: s });
                    prog.blit(layers.writeFBOs[s]);
                }
                layers.swap();
                ctx.applySymmetry?.('layers', { silent: true });
                ctx.syncPreviewBuffer?.();
            }
        } else if (buffer) {
            if (mConfig.initType === CHNS_INIT_CLEAR) {
                ctx.clearPhase?.();
            } else {
                const prog = CHNS_programs.getProgram(gl, 'chnsInitScalar');
                if (prog) {
                    gl.disable(gl.BLEND);
                    gl.viewport(0, 0, buffer.width, buffer.height);
                    prog.bind();
                    prog.setUniforms({
                        u_aspect:      buffer.height / buffer.width,
                        u_scale:       0.5,
                        u_rotation:    0,
                        u_center:      [0.5, 0.5],
                        uInitMode:     modeId,
                        uDomainCenter: bounds.center,
                        uDomainRadius: bounds.radius,
                        uNoiseCell:    mConfig.noiseCell,
                        uNoiseFactor:  mConfig.noiseFactor,
                        uSeed:         mConfig.seed | 0,
                    });
                    prog.blit(buffer.write);
                    buffer.swap();
                    ctx.applySymmetry?.('scalar', { silent: true });
                }
            }
        }

        if (mConfig.initType === CHNS_INIT_CLEAR) {
            ctx.clearVelocity?.();
            ctx.clearPressure?.();
        } else {
            initVelocity(ctx, bounds);
        }
        ctx.computeCurl?.();
    }

    function runUndoableAction(label, fn) {
        const ctx = mSimCtx;
        if (!ctx) return;
        ctx.beginBufferEdit?.(label);
        fn(ctx);
        ctx.markBufferDirty?.();
        ctx.endBufferEdit?.();
        ctx.notifyImageChanged?.();
    }

    function getQuickActions() {
        return [
            {
                id:     'clearVel',
                label:  'Clear Vel',
                title:  'Zero velocity and pressure while keeping phase droplets',
                action: () => runUndoableAction('clear velocity', (ctx) => {
                    ctx.clearVelocity?.();
                    ctx.clearPressure?.();
                }),
            },
            {
                id:     'addShear',
                label:  'Add Shear',
                title:  'Apply fresh symmetric shear velocity field',
                action: () => runUndoableAction('add shear', (ctx) => {
                    const prevMode = mConfig.initVel;
                    const prevStr = mConfig.velStrength;
                    mConfig.initVel = 'shear';
                    mConfig.velStrength = Math.max(1.2, prevStr || 1.2);
                    initVelocity(ctx, ctx.getDomainBounds?.() || { center: [0, 0], radius: 0.45 });
                    mConfig.initVel = prevMode;
                    mConfig.velStrength = prevStr;
                    ctx.computeCurl?.();
                }),
            },
        ];
    }

    function process() { /* no-op: only runs via initialize() */ }

    function makeParams() {
        const c = mConfig;
        const oc = notifyChange;
        return {
            id:          ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:     ParamBool({   obj: c, key: 'enabled',     name: 'enabled',     tooltip: 'Toggle initialization pass', onChange: oc }),
            initType:    ParamChoice({ obj: c, key: 'initType',    choice: CHNS_INIT_TYPES,     name: 'phase init',   tooltip: 'Mass-conserving initial phase distribution inside F', onChange: oc }),
            initVel:     ParamChoice({ obj: c, key: 'initVel',     choice: CHNS_VEL_INIT_TYPES, name: 'vel init',     tooltip: 'Initial shared G-symmetric velocity field', onChange: oc }),
            velStrength: ParamFloat({  obj: c, key: 'velStrength', min: 0.0, max: 10.0, step: 0.1, name: 'vel speed', tooltip: 'Initial velocity magnitude', onChange: oc }),
            noiseScale:  ParamFloat({  obj: c, key: 'noiseScale',  min: 0.5, max: 12.0, step: 0.25, name: 'curl scale', tooltip: 'Curl-noise velocity frequency', onChange: oc }),
            seed:        ParamInt({    obj: c, key: 'seed',        min: 0, max: 9999, step: 1, name: 'seed', tooltip: 'Deterministic RNG seed', onChange: oc }),
            noiseCell:   ParamFloat({  obj: c, key: 'noiseCell',   min: 0.04, max: 1.0, step: 0.01, name: 'noise cell', tooltip: 'Spatial feature scale for initial perturbation', onChange: oc }),
            noiseFactor: ParamFloat({  obj: c, key: 'noiseFactor', min: -0.5, max: 1.0, step: 0.05, name: 'perturbation', tooltip: 'Perturbation amplitude', onChange: oc }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const initRow = ParamUiRow({
            name: 'phase init',
            labelWidth: '40%',
            tooltip: 'Initial phase distribution inside F (normalized to sum 1)',
            action: {
                icon: RESTART_ICON,
                title: 'Run Initialize Now',
                onClick: () => { if (typeof mOnInitializeNow === 'function') mOnInitializeNow(); },
            },
        });
        return {
            _initRow:    initRow,
            initType:    initRow.contain(p.initType),
            initVel:     p.initVel,
            velStrength: p.velStrength,
            seed:        p.seed,
            noiseCell:   p.noiseCell,
            noiseFactor: p.noiseFactor,
            noiseScale:  p.noiseScale,
        };
    }

    return {
        init,
        getRequiredPrograms,
        process,
        initialize,
        getQuickActions,
        hasInlineInitButton: true,
        setOnInitializeNow:  (fn) => { mOnInitializeNow = fn; },
        setGroup,
        getId:         () => mIdRef.id,
        setId:         (id) => { mIdRef.id = id; },
        setOnIdChange: (fn) => { mOnIdChange = fn; },
        setOnChange:   (fn) => { mOnChange = fn; },
        getName:       () => mIdRef.id || 'CH-NS initialization',
        getClassName:  () => MYNAME,
        getParams,
        getPanelParams,
        get enabled()  { return !!mConfig.enabled; },
    };
}

export { CHNSInitializer };
