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

// ── Worker ───────────────────────────────────────────────────────────────────

function GrayScottInitializer(options = {}) {

    let mGLCtx      = null;
    let mGroup      = null;
    let mParams     = null;
    let mOnChange   = options.onChange || null;
    let mOnIdChange = null;
    let mGetFeedKill = options.getFeedKill || null;
    const mIdRef    = { id: options.id ?? 'GS initialization' };

    const mConfig = {
        enabled:      options.enabled      ?? true,
        initType:     options.initType     ?? INIT_TYPE_NOISE,
        syncFeedKill: options.syncFeedKill ?? true,
        feedCoeff:    options.feedCoeff    ?? 0.062,
        killCoeff:    options.killCoeff    ?? 0.0609,
        noiseParams: {
            noiseCell:           options.noiseCell           ?? 0.2,
            noiseFactor:         options.noiseFactor         ?? 0.3,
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

    function init(glCtx) {
        if (DEBUG) console.log(`${MYNAME}.init()`);
        mGLCtx = glCtx;
        initFragments(gsFragments);
    }

    function getRequiredPrograms(ctx = {}) {
        if (!mConfig.enabled || !ctx.needsInit) return [];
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

    function initialize(buffer) {
        if (!mConfig.enabled || !mGLCtx) return;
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
            enabled:      ParamBool({   obj: c, key: 'enabled',      name: 'enabled',       tooltip: 'Toggle initialization pass', onChange: oc }),
            initType:     ParamChoice({ obj: c, key: 'initType',     choice: initTypeNames, name: 'init type', tooltip: 'Initial state generator', onChange: oc }),
            syncFeedKill: ParamBool({   obj: c, key: 'syncFeedKill', name: 'use sim F, k',  tooltip: 'Match active simulation F/k', onChange: oc }),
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
        const fkFolder = ParamUiFolder({ name: 'override F / k', open: false });
        const fkRow    = ParamUiRow({ name: 'F / k', tooltip: 'Manual Feed / Kill override (used when "use sim F, k" is off)' });
        return {
            initType:     p.initType,
            syncFeedKill: p.syncFeedKill,
            noiseParams:  p.noiseParams,
            _fkFolder:    fkFolder,
            _fkRow:       fkFolder.contain(fkRow),
            feedCoeff:    fkFolder.contain(fkRow.contain(p.feedCoeff, { tooltip: 'Override Feed (F)' })),
            killCoeff:    fkFolder.contain(fkRow.contain(p.killCoeff, { tooltip: 'Override Kill (k)' })),
        };
    }

    // ── public API ────────────────────────────────────────────────────────────

    return {
        init,
        getRequiredPrograms,
        process,
        initialize,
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
