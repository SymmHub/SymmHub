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
    OF_SCALE_DERIVATIVE,
    OF_SCALE_GRADIENT,
    OF_SQUEEZE,
    multiplierSearchRange,
    searchChaoticMap,
    orbifoldGroupData,
    multiplierTable,
    makeOrbifoldField,
    orbifoldFieldMap,
    orbifoldFieldUniforms,
    probeOrbifoldMap,
    makeBumpField,
    bumpFieldMap,
    bumpFieldUniforms,
} from './modules.js';

//
//  attractor_orbifold_field.js — the attractor whose map is a map of the orbifold of the group
//  the points fold by (docs/symchaos_orbifold_field_plan.md, outside the repository; the
//  library's lib/grouplib/OrbifoldField.js and BumpField.js):
//
//      z' = c + M (S (z - c) + v(z)),   v = amp * ((1 - curl) grad a + curl J grad b),
//
//  M a multiplier that passes, S the squeeze toward a frieze's axis or a rosette's centre (the
//  identity on a compact orbifold), in the group's coordinates; on a hyperbolic or spherical
//  group the geodesic step z' = exp_z(v(z)). The field (the row 'field'):
//    - waves: a and b random waves summed over G / L (the wallpaper groups, the friezes, the
//      rosettes of order at most 64);
//    - bumps: a and b sums of bumps at the orbit points of a few centres (every group with a
//      circle absolute or none: hyperbolic and spherical ones too).
//  v is equivariant, so the folded orbits never jump at a seam of F. The other attractors know
//  no group; this one takes the group the points fold by and the transform between the
//  attractor's coordinates and the group's from the engine (setGroupContext, at every
//  restart; the transform read as it is when the map runs), and steps in the group's
//  coordinates, so the transform of the attractor changes nothing in the picture. The engine
//  gives the group in its maker's coordinates (canonical): the pattern box, fitted to the
//  attractor on a frieze or a rosette, moves the group the points fold by, not this one.
//
//  A group of no such kind (none, a Kleinian group, the upper half plane's) gets the waves of
//  the square torus of side 1: no map of that group's orbifold.
//

const MYNAME = 'OrbifoldFieldAttractor';
const DEBUG = false;

// the names of the parameters the locks, the animation and setParamValues know, in order
const paramNames = ['amp', 'curl', 'morph', 'seed', 'squeeze'];
// the animation drives the continuous ones only
const ANIMATED = ['amp', 'curl', 'morph', 'squeeze'];
const OF_FIELD_WAVES = 'waves';
const OF_FIELD_BUMPS = 'bumps';
// no one set of parameters is chaotic on every group: the engine has the attractor search on
// the group when the user picks it, and so do Defaults and a change of multiplier or field
// (fitToGroup)
const DEFAULTS = {
    field: OF_FIELD_WAVES, multiplier: OF_IDENTITY, seed: 6, amp: 4, curl: 0.5, morph: 0, freq: 1,
    squeeze: OF_SQUEEZE, scale: OF_SCALE_DERIVATIVE,
};
const MULTIPLIER_NAMES = OF_MULTIPLIERS.map(m => m.name);
// the search draws amp (log-uniform) and curl from the multiplier's ranges (multiplierSearchRange,
// docs/symchaos_orbifold_field_plan.md sections 6 and 9.6), a frieze's or a rosette's squeeze
// from SQUEEZE_RANGE over the multiplier's factor across
const SEARCH_TRIES = 120;
const MUTATE_TRIES = 30;
const SQUEEZE_RANGE = [0.5, 0.95];
// a map is taken as chaotic when this many probes in a row say so
const CONFIRM_PROBES = 3;

// the rows' tooltips: what each parameter does and where the map is chaotic (measured; the
// long form in docs/symchaos_orbifold_field_plan.md section 10, outside the repository).
// The map: z' = c + M(S(z - c) + v(z)), v = amp ((1 - curl) grad a + curl J grad b)
const TOOLTIPS = {
    field: 'what the field v is made of.\n'
        + 'waves: sines and cosines over the whole plane, with the group\'s symmetry (wallpaper groups, friezes, rosettes up to order 64).\n'
        + 'bumps: small hills at every copy of a few centres; between them the field is 0 (every group, hyperbolic and spherical too).\n'
        + 'A change searches for a chaotic setting.',
    multiplier: 'the linear part M in z\' = c + M(z - c + v(z)); the menu lists the ones that keep the map a map of this orbifold.\n'
        + 'x: none, z\' = z + v(z). -x: a half turn. 2x, -2x, 3x: expansions. ix, ωx: a quarter and a third turn. '
        + '(1+i)x, (2+i)x, (1-ω)x, (3+ω)x: expansions with a turn. stretch: doubles along one lattice vector. cat: the cat map.\n'
        + 'c + v: no z at all, z\' = c + v(z) (waves only).\n'
        + 'A change searches for a chaotic setting. Hyperbolic and spherical groups: x only.',
    seed: 'which random field: the waves\' coefficients (and directions on a frieze or rosette), or the bumps\' centres, size and heights.\n'
        + '0 to 99999; neighbouring seeds are unrelated fields. Every seed works, but amp has to suit it.',
    amp: 'the strength of the field: the RMS of its derivative.\n'
        + 'Too small: the points settle on cycles (dots); too large: a flat grey.\n'
        + 'Chaotic about 2.5 to 10 with x on most groups (bumps 5 to 10, the sphere up to 40); '
        + 'expansions lower: 2x about 1 to 3, 3x about 0.5 to 2.5. The window of one seed is often narrow.',
    curl: 'the mix of the field\'s two parts.\n'
        + '0: a gradient field, points pushed uphill on a (it folds).\n'
        + '1: a turning field, points pushed along the level lines of b (it swirls, nearly keeping area).\n'
        + 'With x anything from 0 to 1 works; expansions need a mostly gradient field (3x and the like: below 0.3).',
    morph: 'blends the field of seed (0) into the field of seed + 1 (1), keeping its size: a smooth path between two fields for the animation.\n'
        + 'With bumps the centres stay, the heights blend.',
    freq: 'the field\'s detail, 1 to 4.\n'
        + 'waves: how many frequencies beyond the group\'s lowest (p4: 6, 14, 24, 40 waves).\n'
        + 'bumps: 2 + 2·freq centres, smaller as freq grows.\n'
        + 'Hardly changes whether the map is chaotic; finer pictures, slower steps.',
    squeeze: 'friezes and rosettes only (elsewhere it does nothing): each step multiplies the distance from the axis (across it) or from the centre by this factor, so the points stay near.\n'
        + '1: no pull, some orbits wander off (with bumps they stop outside the hills). 0: every point put on the axis or the centre before the field acts.\n'
        + 'With a multiplier keep it below 1 / its factor across: 2x below 0.5, 3x below 0.33. Random draws 0.5 to 0.95 over that factor.',
    random: 'a new seed, amp, curl (and squeeze) drawn until the map is chaotic on this group; locked parameters stay',
};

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
    // the engine's bufTrans: transScale, transCenter (attractor -> the box's coordinates, the
    // group's), canonScale, canonCenter (attractor -> the canonical ones, the group's with canonical)
    let mTrans = null;
    let mCanonical = false;
    // the engine's test: is a change of a parameter the user's (not a load, not an undo)
    let mUserEdit = () => false;
    const mOut = [0, 0];

    initialize();

    function initialize() {
        if (DEBUG) console.log(`${MYNAME}.initialize()`);
        mParams = makeParams(mConfig, onParamChanged);
    }

    // ── the group ────────────────────────────────────────────────────────────

    /**
     * the group the points fold by (the box's coordinates) and the engine's bufTrans; the
     * field is made again when the group is another. The menus list the fields and the
     * multipliers the group has, and the ones chosen (a value the group does not have runs
     * as bumps or the identity)
     */
    function setGroupContext(group, bufTrans, options = null) {
        mTrans = bufTrans || null;
        mCanonical = !!(options && options.canonical);
        if (options && typeof options.userEdit === 'function') mUserEdit = options.userEdit;
        if (group === mGroup) return;
        mGroup = group;
        mData = orbifoldGroupData(group || null);
        mTable = multiplierTable(mData);
        mField = null;
        updateChoices();
    }

    /** the field that runs: bumps where chosen or where the group has no waves (a curved group), waves on the torus */
    function fieldKind() {
        if (!mData.sides) return OF_FIELD_WAVES;
        if (mConfig.field === OF_FIELD_BUMPS || !(mData.euclidean && mData.wavesOK)) return OF_FIELD_BUMPS;
        return OF_FIELD_WAVES;
    }

    /** the multiplier passes for the group and the field (bumps: not c + v) */
    function multiplierPasses(name, kind = fieldKind()) {
        const m = mTable.get(name);
        return !!m && (kind === OF_FIELD_WAVES || m.across > 0);
    }

    function updateChoices() {
        const fields = !mData.sides ? [OF_FIELD_WAVES]
            : (mData.euclidean && mData.wavesOK ? [OF_FIELD_WAVES, OF_FIELD_BUMPS] : [OF_FIELD_BUMPS]);
        if (!fields.includes(mConfig.field)) fields.push(mConfig.field);
        if (mParams.field.updateChoices) mParams.field.updateChoices(fields);
        const names = MULTIPLIER_NAMES.filter(n => multiplierPasses(n));
        if (!names.includes(mConfig.multiplier)) names.push(mConfig.multiplier);
        if (mParams.multiplier.updateChoices) mParams.multiplier.updateChoices(names);
    }

    // the multiplier that runs (the identity where the chosen one does not pass)
    const runningMultiplier = () => multiplierPasses(mConfig.multiplier) ? mConfig.multiplier : OF_IDENTITY;

    function field() {
        if (!mField) {
            const opts = {
                seed:       Math.round(mConfig.seed),
                freq:       Math.round(mConfig.freq),
                morph:      mConfig.morph,
                amp:        mConfig.amp,
                curl:       mConfig.curl,
                multiplier: mConfig.multiplier,
                table:      mTable,
                scale:      mConfig.scale,
                squeeze:    mConfig.squeeze,
            };
            const kind = fieldKind();
            const B = kind === OF_FIELD_BUMPS ? makeBumpField(mData, opts) : null;
            if (B) {
                mField = { kind, B, multiplier: B.multiplier, substituted: B.substituted, n: B.n };
                mUniforms = bumpFieldUniforms(B);
            } else {
                const F = makeOrbifoldField(mData, opts);
                mField = { kind: OF_FIELD_WAVES, F, multiplier: F.multiplier, substituted: F.substituted, n: F.n };
                mUniforms = orbifoldFieldUniforms(F);
            }
        }
        return mField;
    }

    // ── the map ──────────────────────────────────────────────────────────────

    /** the map in the group's coordinates */
    function groupMap(x, y, out) {
        const f = field();
        return f.B ? bumpFieldMap(f.B, x, y, out) : orbifoldFieldMap(f.F, x, y, out);
    }

    // the attractor's coordinates to the group's: z = s p + c
    function transScaleOf() {
        if (!mTrans) return ONE;
        return (mCanonical ? mTrans.canonScale : mTrans.transScale) || ONE;
    }
    function transCenterOf() {
        if (!mTrans) return ZERO;
        return (mCanonical ? mTrans.canonCenter : mTrans.transCenter) || ZERO;
    }

    function cpuIteratePoint(pnt0, pnt1) {
        const s = transScaleOf();
        const c = transCenterOf();
        // z = s p + c (complex)
        const zx = s[0]*pnt0.x - s[1]*pnt0.y + c[0];
        const zy = s[0]*pnt0.y + s[1]*pnt0.x + c[1];
        groupMap(zx, zy, mOut);
        // p = (z - c) / s
        const dx = mOut[0] - c[0], dy = mOut[1] - c[1];
        const d = s[0]*s[0] + s[1]*s[1];
        pnt1.x = (dx*s[0] + dy*s[1]) / d;
        pnt1.y = (dy*s[0] - dx*s[1]) / d;
    }

    function getUniforms() {
        field();
        const s = transScaleOf();
        const c = transCenterOf();
        return { ...mUniforms, uOfTransScale: [s[0], s[1]], uOfTransCenter: [c[0], c[1]] };
    }

    // ── the search ───────────────────────────────────────────────────────────

    /** the dynamics of the current parameters on the orbifold (OrbifoldField.probeOrbifoldMap) */
    function probe() {
        mField = null;
        return probeOrbifoldMap(mData, groupMap);
    }

    /** chaotic by CONFIRM_PROBES probes in a row (one probe's verdict is random at the window's edges) */
    function isChaotic() {
        for (let k = 0; k < CONFIRM_PROBES; k++) if (!probe().chaotic) return false;
        return true;
    }

    const round4 = (v) => Math.round(v * 10000) / 10000;

    /**
     * tries proposals until the map is chaotic on the orbifold (else keeps the best); locked
     * keys stay. bisect: amp, when free, is bisected in the multiplier's range toward the
     * window (searchChaoticMap)
     */
    function search(propose, tries, lockedSet, bisect = false) {
        const locked = lockedSet instanceof Set ? lockedSet : new Set(lockedSet || []);
        const keys = new Set(['seed', 'amp', 'curl', 'morph', 'squeeze'].filter(k => !locked.has(k)));
        if (!keys.size) return false;
        const saved = { ...mConfig };
        const res = searchChaoticMap(
            (params) => { Object.assign(mConfig, params); return probe(); },
            () => { Object.assign(mConfig, saved); propose(keys, saved); return { ...mConfig }; },
            { tries, ampRange: bisect && keys.has('amp') ? searchRange().amp : null, lyap0: mTable.get(runningMultiplier()).lyap0, confirm: CONFIRM_PROBES - 1, round: round4 });
        Object.assign(mConfig, res.params || saved);
        mField = null;
        return true;
    }

    // the ranges of the multiplier the map uses (the identity's where it does not pass)
    const searchRange = () => multiplierSearchRange(runningMultiplier());

    // the squeeze matters on a frieze or a rosette, for a multiplier with a linear part
    const squeezes = () => mData.euclidean && mData.rank < 2 && mTable.get(runningMultiplier()).across > 0;

    // a random proposal for the unlocked keys: a new seed shows its own waves (morph 0); with
    // the seed locked the morph moves them
    function propose(keys) {
        const { amp, curl } = searchRange();
        if (keys.has('seed')) mConfig.seed = 1 + Math.floor(Math.random() * 99999);
        if (keys.has('amp')) mConfig.amp = round4(amp[0] * Math.pow(amp[1] / amp[0], Math.random()));
        if (keys.has('curl')) mConfig.curl = round4(curl[0] + (curl[1] - curl[0]) * Math.random());
        if (keys.has('morph')) mConfig.morph = keys.has('seed') ? 0 : round4(Math.random());
        if (keys.has('squeeze') && squeezes()) {
            const across = Math.max(1, mTable.get(runningMultiplier()).across);
            mConfig.squeeze = round4((SQUEEZE_RANGE[0] + (SQUEEZE_RANGE[1] - SQUEEZE_RANGE[0]) * Math.random()) / across);
        }
    }

    function randomize(lockedSet) {
        // the search's ranges are those of the derivative's scale (a document of the first
        // version moves to it)
        mConfig.scale = OF_SCALE_DERIVATIVE;
        const changed = search(propose, SEARCH_TRIES, lockedSet, true);
        if (!changed) return false;
        updateDisplays();
        onParamChanged();
        return true;
    }

    function mutate(strength = 0.05, lockedSet = null) {
        const changed = search((keys, saved) => {
            const r = () => 2 * Math.random() - 1;
            if (keys.has('amp')) mConfig.amp = round4(Math.max(0.001, Math.min(40, saved.amp * Math.exp(2 * strength * r()))));
            if (keys.has('curl')) mConfig.curl = round4(Math.max(0, Math.min(1, saved.curl + strength * r())));
            if (keys.has('morph')) mConfig.morph = round4(Math.max(0, Math.min(1, saved.morph + strength * r())));
            if (keys.has('squeeze') && squeezes()) mConfig.squeeze = round4(Math.max(0.01, Math.min(1, saved.squeeze + strength * r())));
        }, MUTATE_TRIES, lockedSet);
        if (!changed) return false;
        updateDisplays();
        onParamChanged();
        return true;
    }

    /**
     * the parameters made chaotic on the group when they are not (the engine, when the user
     * chooses this attractor; Defaults; a user's change of multiplier or field): the search of
     * randomize, quietly (the caller restarts)
     */
    function fitToGroup() {
        // the row shows the field that runs (a curved group has bumps only)
        if (mConfig.field !== fieldKind()) {
            mConfig.field = fieldKind();
            updateChoices();
            mParams.field.updateDisplay();
        }
        if (isChaotic()) return false;
        mConfig.scale = OF_SCALE_DERIVATIVE;
        search(propose, SEARCH_TRIES, null, true);
        updateDisplays();
        return true;
    }

    /** the defaults, made chaotic on the group when they are not (plan G3) */
    function resetDefaults() {
        Object.assign(mConfig, DEFAULTS);
        mField = null;
        updateChoices();
        fitToGroup();
        updateDisplays();
        onParamChanged();
    }

    /**
     * a change of the multiplier or the field: the user's runs fitToGroup (plan G1: the window
     * moves with them); a load's or an undo's keeps the values it brings
     */
    function onMapChanged() {
        // the multipliers the field allows (bumps: no c + v)
        updateChoices();
        if (mUserEdit()) {
            mConfig.scale = OF_SCALE_DERIVATIVE;
            fitToGroup();
        }
        onParamChanged();
    }

    // ── the parameters ───────────────────────────────────────────────────────

    function makeParams(cfg, onc) {
        const T = TOOLTIPS;
        return {
            field:      ParamChoice({ obj: cfg, key: 'field', choice: [OF_FIELD_WAVES, OF_FIELD_BUMPS], onChange: () => onMapChanged(), tooltip: T.field }),
            multiplier: ParamChoice({ obj: cfg, key: 'multiplier', choice: MULTIPLIER_NAMES.filter(n => multiplierPasses(n, OF_FIELD_WAVES)), onChange: () => onMapChanged(), tooltip: T.multiplier }),
            seed:       ParamInt({ obj: cfg, key: 'seed', min: 0, max: 99999, onChange: onc, tooltip: T.seed }),
            amp:        ParamFloat({ obj: cfg, key: 'amp', min: 0, max: 40, step: 0.0001, onChange: onc, tooltip: T.amp }),
            curl:       ParamFloat({ obj: cfg, key: 'curl', min: 0, max: 1, step: 0.0001, onChange: onc, tooltip: T.curl }),
            morph:      ParamFloat({ obj: cfg, key: 'morph', min: 0, max: 1, step: 0.0001, onChange: onc, tooltip: T.morph }),
            freq:       ParamInt({ obj: cfg, key: 'freq', min: 1, max: OF_MAX_FREQ, onChange: onc, tooltip: T.freq }),
            // a frieze's or a rosette's: the contraction toward its axis or centre
            squeeze:    ParamFloat({ obj: cfg, key: 'squeeze', min: 0, max: 1, step: 0.0001, onChange: onc, tooltip: T.squeeze }),
            random:     ParamFunc({ func: () => randomize(), name: 'Random!', tooltip: T.random }),
            // saved, not shown: the field's scale (OF_SCALE_*; a document without it the first version's)
            scale:      ParamChoice({ obj: cfg, key: 'scale', choice: [OF_SCALE_DERIVATIVE, OF_SCALE_GRADIENT], onChange: onc }),
        };
    }

    /** the panel's rows: the saved ones but the scale */
    function getPanelParams() {
        const { scale, ...shown } = mParams;
        return shown;
    }

    function updateDisplays() {
        for (const k of ['field', 'multiplier', 'seed', 'amp', 'curl', 'morph', 'freq', 'squeeze']) mParams[k].updateDisplay();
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
        const f = field();
        const name = f.multiplier;
        const curved = mData.curved;
        const sq = squeezes() ? 'S(z − c)' : 'z − c';
        const map = curved ? 'z′ = exp_z(v(z))'
            : (name === OF_IDENTITY ? (squeezes() ? 'z′ = c + S(z − c) + v(z)' : 'z′ = z + v(z)')
            : (name === 'c + v' ? 'z′ = c + v(z)' : `z′ = c + M(${sq} + v(z)), M = ${name}`));
        const v = f.kind === OF_FIELD_BUMPS ? 'bumps' : 'waves';
        const where = mData.orbifold
            ? `${mData.kind}${mData.euclidean ? ` |G/L| = ${mData.order}` : ''}, ${f.n} ${f.kind === OF_FIELD_BUMPS ? 'orbit points' : 'waves'}`
            : 'the square torus: no group the field knows';
        const notes = [];
        if (squeezes()) notes.push(`S squeezes by ${mConfig.squeeze} ${mData.rank === 1 ? 'toward the axis' : 'toward the centre'}`);
        if (f.substituted) notes.push(`${mConfig.multiplier} does not pass here: the identity`);
        if (mConfig.field !== f.kind) notes.push(`no ${mConfig.field} for this group: ${f.kind}`);
        return `${map}, v = amp·(∇a + J∇b), ${v} on ${where}${notes.length ? ' (' + notes.join('; ') + ')' : ''}`;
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
        const name = field().kind === OF_FIELD_BUMPS ? 'iteratorOrbifoldBumps' : 'iteratorOrbifoldField';
        return AttPrograms.getProgram(gl, smooth ? name + 'Smooth' + smooth : name);
    }

    myself = {
        getParams:          () => mParams,
        getPanelParams,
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
        isOrbifoldMap:      () => mData.orbifold,
        // for the tests: the map in the group's coordinates, its dynamics, the field that runs
        groupMap,
        probe,
        isChaotic,
        fieldKind,
    };
    return myself;
}

const ONE = [1, 0];
const ZERO = [0, 0];

export {
    OrbifoldFieldAttractor,
};
