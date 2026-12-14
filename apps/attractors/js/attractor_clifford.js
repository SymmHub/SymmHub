import {
    ParamFloat,
    ParamFunc,
    EventDispatcher,
    AttPrograms,
    searchChaoticParams,
    mutateAttractorParams,
} from './modules.js';

const MYNAME = 'CliffordAttractor';
const DEBUG = false;

const paramNames = ['a', 'b', 'c', 'd'];
const DEFAULTS = { a: -1.85, b: -2.5, c: -1.05, d: 0.585 };
const FORMULA  = 'x\u2032 = sin(a\u00B7y) + c\u00B7cos(a\u00B7x),  y\u2032 = sin(b\u00B7x) + d\u00B7cos(b\u00B7y)';

function CliffordAttractor() {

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
            maxTries: 32,
            propose: (unlocked) => {
                for (const k of unlocked) {
                    mConfig[k] = Math.round(3 * (2 * Math.random() - 1) * 10000) / 10000;
                }
            },
        });
        if (!changed) return false;
        updateDisplays();
        onParamChanged();
        return true;
    }

    function mutate(strength = 0.08, lockedSet = null) {
        const changed = mutateAttractorParams({
            config: mConfig,
            paramNames,
            lockedSet,
            strength,
            bounds: [-5, 5],
            cpuIteratePoint,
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
        pnt1.x = Math.sin(a * y) + c * Math.cos(a * x);
        pnt1.y = Math.sin(b * x) + d * Math.cos(b * y);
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
        return AttPrograms.getProgram(gl, smooth ? 'iteratorCliffordSmooth' + smooth : 'iteratorClifford');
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
    CliffordAttractor,
};
