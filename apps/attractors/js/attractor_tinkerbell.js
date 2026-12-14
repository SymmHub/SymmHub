import {
    ParamFloat,
    ParamFunc,
    EventDispatcher,
    AttPrograms,
    searchChaoticParams,
    mutateAttractorParams,
} from './modules.js';

const MYNAME = 'TinkerbellAttractor';
const DEBUG = false;

const paramNames = ['a', 'b', 'c', 'd'];
const DEFAULTS = { a: 0.9, b: -0.6013, c: 2.0, d: 0.5 };
const FORMULA  = 'x\u2032 = x\u00B2 \u2212 y\u00B2 + a\u00B7x + b\u00B7y,  y\u2032 = 2xy + c\u00B7x + d\u00B7y';

function TinkerbellAttractor() {

    const mEventDispatcher = new EventDispatcher();
    const mConfig = { ...DEFAULTS };

    let mParams;
    let myself = null;

    initialize();

    function initialize() {
        if (DEBUG) console.log(`${MYNAME}.initialize()`);
        mParams = makeParams(mConfig, onParamChanged);
    }

    function updateDisplays() {
        for (const k of paramNames) mParams[k].updateDisplay();
    }

    function randomize(lockedSet) {
        const changed = searchChaoticParams({
            config: mConfig,
            paramNames,
            lockedSet,
            cpuIteratePoint,
            maxTries: 48,
            propose: (unlocked) => {
                const set = new Set(unlocked);
                if (set.has('a')) mConfig.a = Math.round((0.3 + 0.8 * (2 * Math.random() - 1)) * 10000) / 10000;
                if (set.has('b')) mConfig.b = Math.round((-0.4 + 0.6 * (2 * Math.random() - 1)) * 10000) / 10000;
                if (set.has('c')) mConfig.c = Math.round((1.8 + 0.8 * (2 * Math.random() - 1)) * 10000) / 10000;
                if (set.has('d')) mConfig.d = Math.round((0.4 + 0.6 * (2 * Math.random() - 1)) * 10000) / 10000;
            },
        });
        if (!changed) return false;
        updateDisplays();
        onParamChanged();
        return true;
    }

    function mutate(strength = 0.04, lockedSet = null) {
        const changed = mutateAttractorParams({
            config: mConfig,
            paramNames,
            lockedSet,
            strength,
            bounds: [-5, 5],
            cpuIteratePoint,
            maxTries: 28,
        });
        if (!changed) return false;
        updateDisplays();
        onParamChanged();
        return true;
    }

    function resetDefaults() {
        Object.assign(mConfig, DEFAULTS);
        updateDisplays();
        onParamChanged();
    }

    function onRandomParams() {
        randomize();
    }

    function makeParams(cfg, onc) {
        return {
            a:      ParamFloat({ obj: cfg, key: 'a', min: -5, max: 5, step: 0.0001, onChange: onc }),
            b:      ParamFloat({ obj: cfg, key: 'b', min: -5, max: 5, step: 0.0001, onChange: onc }),
            c:      ParamFloat({ obj: cfg, key: 'c', min: -5, max: 5, step: 0.0001, onChange: onc }),
            d:      ParamFloat({ obj: cfg, key: 'd', min: -5, max: 5, step: 0.0001, onChange: onc }),
            random: ParamFunc({ func: onRandomParams, name: 'Random!' }),
        };
    }

    function getUniforms() {
        const { a, b, c, d } = mConfig;
        return { u_a: a, u_b: b, u_c: c, u_d: d };
    }

    function cpuIteratePoint(pnt0, pnt1) {
        const { a, b, c, d } = mConfig;
        const x = pnt0.x;
        const y = pnt0.y;
        pnt1.x = x * x - y * y + a * x + b * y;
        pnt1.y = 2 * x * y + c * x + d * y;
    }

    function addEventListener(evtType, listener) {
        if (DEBUG) console.log(`${MYNAME}.addEventListener()`, evtType);
        mEventDispatcher.addEventListener(evtType, listener);
    }

    function informListeners() {
        mEventDispatcher.dispatchEvent({ type: 'attractorChanged', target: myself });
    }

    function onParamChanged() {
        if (DEBUG) console.log(`${MYNAME}.onParamChanged()`);
        informListeners();
    }

    function setParamValues(values) {
        for (let i = 0; i < values.length; i++) {
            const pname = paramNames[i];
            if (mParams[pname]) {
                mConfig[pname] = values[i];
                mParams[pname].updateDisplay();
            }
        }
        onParamChanged();
    }

    // smooth: 0, or the copies of a point the variant which mixes the map at them holds
    // (4, 8 or 16, att_programs.js)
    function getIteratorProgram(gl, smooth = 0) {
        return AttPrograms.getProgram(gl, smooth ? 'iteratorTinkerbellSmooth' + smooth : 'iteratorTinkerbell');
    }

    myself = {
        getParams:          () => mParams,
        getParamNames:      () => paramNames,
        getFormula:         () => FORMULA,
        getClassName:       () => MYNAME,
        addEventListener,
        cpuIteratePoint,
        getUniforms,
        setParamValues,
        randomize,
        mutate,
        resetDefaults,
        getIteratorProgram,
    };
    return myself;
}

export {
    TinkerbellAttractor,
};
