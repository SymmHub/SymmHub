import {
    ParamFloat,
    ParamFunc,
    EventDispatcher,
    AttPrograms,
    searchChaoticParams,
    mutateAttractorParams,
} from './modules.js';

const MYNAME = 'ConradiAttractor';
const DEBUG = false;

const paramNames = ['a', 'b'];
const DEFAULTS = { a: 3.69, b: 4.51 };
const FORMULA  = 'x\u2032 = sin(x\u00B2 \u2212 y\u00B2 + a),  y\u2032 = cos(2xy + b)';

function ConradiAttractor() {

    const mEventDispatcher = new EventDispatcher();
    const mConfig = { ...DEFAULTS, coloring: 0 };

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
                    mConfig[k] = Math.round(6 * (2 * Math.random() - 1) * 10000) / 10000;
                }
            },
        });
        if (!changed) return false;
        updateDisplays();
        onParamChanged();
        return true;
    }

    function mutate(strength = 0.12, lockedSet = null) {
        const changed = mutateAttractorParams({
            config: mConfig,
            paramNames,
            lockedSet,
            strength,
            bounds: [-8, 8],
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
            a:      ParamFloat({ obj: cfg, key: 'a', min: -8, max: 8, step: 0.0001, onChange: onc }),
            b:      ParamFloat({ obj: cfg, key: 'b', min: -8, max: 8, step: 0.0001, onChange: onc }),
            random: ParamFunc({ func: onRandomParams, name: 'Random!' }),
        };
    }

    function getUniforms() {
        const { a, b } = mConfig;
        return { u_a: a, u_b: b };
    }

    function cpuIteratePoint(pnt0, pnt1) {
        const { a, b } = mConfig;
        const x = pnt0.x;
        const y = pnt0.y;
        pnt1.x = Math.sin(x * x - y * y + a);
        pnt1.y = Math.cos(2.0 * x * y + b);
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
        return AttPrograms.getProgram(gl, smooth ? 'iteratorConradiSmooth' + smooth : 'iteratorConradi');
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
    ConradiAttractor,
};
