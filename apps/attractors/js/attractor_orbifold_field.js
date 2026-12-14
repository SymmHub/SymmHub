import {
    ParamFloat,
    ParamInt,
    ParamChoice,
    ParamFunc,
    EventDispatcher,
    AttPrograms,
    OF_MAX_FREQ,
    OF_MULTIPLIERS,
    OF_IDENTITY,
    multiplierSearchRange,
    searchChaoticMap,
    orbifoldGroupData,
    multiplierTable,
    makeOrbifoldField,
    orbifoldFieldMap,
    orbifoldFieldUniforms,
    probeOrbifoldMap,
} from './modules.js';

//
//  attractor_orbifold_field.js — the attractor whose map is a map of the orbifold of the
//  wallpaper group the points fold by (docs/symchaos_orbifold_field_plan.md, outside the
//  repository; the library's lib/grouplib/OrbifoldField.js):
//
//      z' = c + M (z - c) + M v(z),   v = amp * (grad a + J grad b),   M a multiplier that passes
//
//  in the group's coordinates: a and b are random waves summed over G / L, so v is
//  equivariant and the folded orbits never jump at a seam of F. The other attractors know no
//  group; this one takes the group the points fold by and the transform between the
//  attractor's coordinates and the group's from the engine (setGroupContext, at every
//  restart; the transform read as it is when the map runs), and steps in the group's
//  coordinates, so the transform of the attractor changes nothing in the picture.
//
//  A group that is not a wallpaper group (none, a rosette, a frieze, hyperbolic, spherical)
//  gets the field of the square torus of side 1: no map of that group's orbifold.
//

const MYNAME = 'OrbifoldFieldAttractor';
const DEBUG = false;

// the names of the parameters the locks, the animation and setParamValues know, in order
const paramNames = ['amp', 'curl', 'morph', 'seed'];
// the animation drives the continuous ones only
const ANIMATED = ['amp', 'curl', 'morph'];
// no one set of parameters is chaotic on all 17 wallpaper groups: the engine has the attractor
// search on the group when the user picks it (fitToGroup)
const DEFAULTS = { seed: 6, amp: 0.55, curl: 0.5, morph: 0, freq: 1, multiplier: OF_IDENTITY };
const MULTIPLIER_NAMES = OF_MULTIPLIERS.map(m => m.name);
// the search draws amp (log-uniform) and curl from the multiplier's ranges (multiplierSearchRange,
// docs/symchaos_orbifold_field_plan.md section 6)
const SEARCH_TRIES = 120;
const MUTATE_TRIES = 30;

function OrbifoldFieldAttractor() {

    const mEventDispatcher = new EventDispatcher();
    const mConfig = { ...DEFAULTS };

    let mParams;
    let myself = null;

    // the group's data (OrbifoldField.orbifoldGroupData), its multipliers, the field
    let mGroup = undefined;
    let mData = orbifoldGroupData(null);
    let mTable = multiplierTable(mData);
    let mField = null;
    let mUniforms = null;
    // the engine's bufTrans: transScale, transCenter (attractor -> group coordinates)
    let mTrans = null;
    const mOut = [0, 0];

    initialize();

    function initialize() {
        if (DEBUG) console.log(`${MYNAME}.initialize()`);
        mParams = makeParams(mConfig, onParamChanged);
    }

    // ── the group ────────────────────────────────────────────────────────────

    /**
     * the group the points fold by (the box's coordinates) and the engine's bufTrans; the
     * field is made again when the group is another. The menu of multipliers lists those that
     * pass for the group, and the one chosen (one that does not pass runs as the identity)
     */
    function setGroupContext(group, bufTrans) {
        mTrans = bufTrans || null;
        if (group === mGroup) return;
        mGroup = group;
        mData = orbifoldGroupData(group || null);
        mTable = multiplierTable(mData);
        mField = null;
        updateMultiplierChoices();
    }

    function updateMultiplierChoices() {
        const names = MULTIPLIER_NAMES.filter(n => mTable.has(n));
        if (!names.includes(mConfig.multiplier)) names.push(mConfig.multiplier);
        if (mParams.multiplier.updateChoices) mParams.multiplier.updateChoices(names);
    }

    function field() {
        if (!mField) {
            mField = makeOrbifoldField(mData, {
                seed:       Math.round(mConfig.seed),
                freq:       Math.round(mConfig.freq),
                morph:      mConfig.morph,
                amp:        mConfig.amp,
                curl:       mConfig.curl,
                multiplier: mConfig.multiplier,
                table:      mTable,
            });
            mUniforms = orbifoldFieldUniforms(mField);
        }
        return mField;
    }

    // ── the map ──────────────────────────────────────────────────────────────

    /** the map in the group's coordinates */
    function groupMap(x, y, out) {
        return orbifoldFieldMap(field(), x, y, out);
    }

    function cpuIteratePoint(pnt0, pnt1) {
        const s = mTrans && mTrans.transScale ? mTrans.transScale : ONE;
        const c = mTrans && mTrans.transCenter ? mTrans.transCenter : ZERO;
        // z = s p + c (complex)
        const zx = s[0]*pnt0.x - s[1]*pnt0.y + c[0];
        const zy = s[0]*pnt0.y + s[1]*pnt0.x + c[1];
        orbifoldFieldMap(field(), zx, zy, mOut);
        // p = (z - c) / s
        const dx = mOut[0] - c[0], dy = mOut[1] - c[1];
        const d = s[0]*s[0] + s[1]*s[1];
        pnt1.x = (dx*s[0] + dy*s[1]) / d;
        pnt1.y = (dy*s[0] - dx*s[1]) / d;
    }

    function getUniforms() {
        field();
        const s = mTrans && mTrans.transScale ? mTrans.transScale : ONE;
        const c = mTrans && mTrans.transCenter ? mTrans.transCenter : ZERO;
        return { ...mUniforms, uOfTransScale: [s[0], s[1]], uOfTransCenter: [c[0], c[1]] };
    }

    // ── the search ───────────────────────────────────────────────────────────

    /** the dynamics of the current parameters on the orbifold (OrbifoldField.probeOrbifoldMap) */
    function probe() {
        mField = null;
        return probeOrbifoldMap(mData, groupMap);
    }

    const round4 = (v) => Math.round(v * 10000) / 10000;

    /**
     * tries proposals until the map is chaotic on the orbifold (else keeps the best); locked
     * keys stay. bisect: amp, when free, is bisected in the multiplier's range toward the
     * window (searchChaoticMap)
     */
    function search(propose, tries, lockedSet, bisect = false) {
        const locked = lockedSet instanceof Set ? lockedSet : new Set(lockedSet || []);
        const keys = new Set(['seed', 'amp', 'curl', 'morph'].filter(k => !locked.has(k)));
        if (!keys.size) return false;
        const saved = { ...mConfig };
        const res = searchChaoticMap(
            (params) => { Object.assign(mConfig, params); return probe(); },
            () => { Object.assign(mConfig, saved); propose(keys, saved); return { ...mConfig }; },
            { tries, ampRange: bisect && keys.has('amp') ? searchRange().amp : null, lyap0: (mTable.get(mConfig.multiplier) || mTable.get(OF_IDENTITY)).lyap0, round: round4 });
        Object.assign(mConfig, res.params || saved);
        mField = null;
        return true;
    }

    // the ranges of the multiplier the map uses (the identity's where it does not pass)
    const searchRange = () => multiplierSearchRange(mTable.has(mConfig.multiplier) ? mConfig.multiplier : OF_IDENTITY);

    // a random proposal for the unlocked keys: a new seed shows its own waves (morph 0); with
    // the seed locked the morph moves them
    function propose(keys) {
        const { amp, curl } = searchRange();
        if (keys.has('seed')) mConfig.seed = 1 + Math.floor(Math.random() * 99999);
        if (keys.has('amp')) mConfig.amp = round4(amp[0] * Math.pow(amp[1] / amp[0], Math.random()));
        if (keys.has('curl')) mConfig.curl = round4(curl[0] + (curl[1] - curl[0]) * Math.random());
        if (keys.has('morph')) mConfig.morph = keys.has('seed') ? 0 : round4(Math.random());
    }

    function randomize(lockedSet) {
        const changed = search(propose, SEARCH_TRIES, lockedSet, true);
        if (!changed) return false;
        updateDisplays();
        onParamChanged();
        return true;
    }

    function mutate(strength = 0.05, lockedSet = null) {
        const changed = search((keys, saved) => {
            const r = () => 2 * Math.random() - 1;
            if (keys.has('amp')) mConfig.amp = round4(Math.max(0.001, Math.min(2, saved.amp * Math.exp(2 * strength * r()))));
            if (keys.has('curl')) mConfig.curl = round4(Math.max(0, Math.min(1, saved.curl + strength * r())));
            if (keys.has('morph')) mConfig.morph = round4(Math.max(0, Math.min(1, saved.morph + strength * r())));
        }, MUTATE_TRIES, lockedSet);
        if (!changed) return false;
        updateDisplays();
        onParamChanged();
        return true;
    }

    /**
     * the parameters made chaotic on the group when they are not (the engine, when the user
     * chooses this attractor): the search of randomize, quietly (the engine restarts)
     */
    function fitToGroup() {
        if (probe().chaotic) return false;
        search(propose, SEARCH_TRIES, null, true);
        updateDisplays();
        return true;
    }

    function resetDefaults() {
        Object.assign(mConfig, DEFAULTS);
        mField = null;
        updateMultiplierChoices();
        updateDisplays();
        onParamChanged();
    }

    // ── the parameters ───────────────────────────────────────────────────────

    function makeParams(cfg, onc) {
        return {
            multiplier: ParamChoice({ obj: cfg, key: 'multiplier', choice: MULTIPLIER_NAMES.filter(n => mTable.has(n)), onChange: onc }),
            seed:       ParamInt({ obj: cfg, key: 'seed', min: 0, max: 99999, onChange: onc }),
            amp:        ParamFloat({ obj: cfg, key: 'amp', min: 0, max: 2, step: 0.0001, onChange: onc }),
            curl:       ParamFloat({ obj: cfg, key: 'curl', min: 0, max: 1, step: 0.0001, onChange: onc }),
            morph:      ParamFloat({ obj: cfg, key: 'morph', min: 0, max: 1, step: 0.0001, onChange: onc }),
            freq:       ParamInt({ obj: cfg, key: 'freq', min: 1, max: OF_MAX_FREQ, onChange: onc }),
            random:     ParamFunc({ func: () => randomize(), name: 'Random!' }),
        };
    }

    function updateDisplays() {
        for (const k of ['multiplier', 'seed', 'amp', 'curl', 'morph', 'freq']) mParams[k].updateDisplay();
    }

    function setParamValues(values) {
        for (let i = 0; i < values.length && i < ANIMATED.length; i++) {
            const v = values[i];
            if (Number.isFinite(v)) mConfig[ANIMATED[i]] = v;
        }
        for (const k of ANIMATED) mParams[k].updateDisplay();
        onParamChanged();
    }

    function getFormula() {
        const F = field();
        const name = F.multiplier;
        const map = name === OF_IDENTITY ? 'z′ = z + v(z)'
            : (name === 'c + v' ? 'z′ = c + v(z)' : `z′ = c + M(z − c + v(z)), M = ${name}`);
        const where = mData.euclidean
            ? `on G: |G/L| = ${mData.order}, ${F.n} waves`
            : 'the square torus: no wallpaper group';
        const note = F.substituted ? ` (${mConfig.multiplier} does not pass to this orbifold: z + v)` : '';
        return `${map}, v = amp·(∇a + J∇b) ${where}${note}`;
    }

    // ── events ───────────────────────────────────────────────────────────────

    function addEventListener(evtType, listener) {
        mEventDispatcher.addEventListener(evtType, listener);
    }

    function onParamChanged() {
        if (DEBUG) console.log(`${MYNAME}.onParamChanged()`);
        mField = null;
        mEventDispatcher.dispatchEvent({ type: 'attractorChanged', target: myself });
    }

    // smooth: 0, or the copies of the smooth variant (the engine smooths no map of the orbifold)
    function getIteratorProgram(gl, smooth = 0) {
        return AttPrograms.getProgram(gl, smooth ? 'iteratorOrbifoldFieldSmooth' + smooth : 'iteratorOrbifoldField');
    }

    myself = {
        getParams:          () => mParams,
        getParamNames:      () => paramNames,
        getFormula,
        getClassName:       () => MYNAME,
        addEventListener,
        cpuIteratePoint,
        getUniforms,
        setParamValues,
        randomize,
        mutate,
        resetDefaults,
        getIteratorProgram,
        // the engine's hooks: the group the points fold by, and a map of the orbifold already
        setGroupContext,
        fitToGroup,
        isOrbifoldMap:      () => mData.euclidean,
        // for the tests: the map in the group's coordinates, its dynamics
        groupMap,
        probe,
    };
    return myself;
}

const ONE = [1, 0];
const ZERO = [0, 0];

export {
    OrbifoldFieldAttractor,
};
