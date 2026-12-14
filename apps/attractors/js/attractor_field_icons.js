import {
    ParamFloat,
    ParamInt,
    ParamFunc,
    EventDispatcher,
    AttPrograms,
    cPow,
    cMul,
    cAdd,
    cAbs2,
    conj,
    mul,
    searchChaoticParams,
    mutateAttractorParams,
} from './modules.js';

const MYNAME = 'FieldIconsAttractor';
const DEBUG = false;

const paramNames = ['a', 'b', 'c', 'd', 'e'];
const DEFAULTS = { n: 3, a: 1.336, b: -0.832, c: 1.105, d: 0.596, e: 0.367 };
const FORMULA  = 'z\u2032 = (a + b|z|\u00B2 + c\u00B7Re(z\u207F) + d\u00B7i)z + e\u00B7conj(z\u207F\u207B\u00B9)';

function FieldIconsAttractor() {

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
        mParams.n.updateDisplay();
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
                if (set.has('a')) mConfig.a = Math.round(2.5 * (2 * Math.random() - 1) * 10000) / 10000;
                if (set.has('b')) mConfig.b = Math.round((-Math.abs(mConfig.a) * 0.7 - 0.1 + 0.5 * (2 * Math.random() - 1)) * 10000) / 10000;
                if (set.has('c')) mConfig.c = Math.round(1.2 * (2 * Math.random() - 1) * 10000) / 10000;
                if (set.has('d')) mConfig.d = Math.round(1.5 * (2 * Math.random() - 1) * 10000) / 10000;
                if (set.has('e')) mConfig.e = Math.round(0.8 * (2 * Math.random() - 1) * 10000) / 10000;
            },
        });
        if (!changed) return false;
        updateDisplays();
        onParamChanged();
        return true;
    }

    function mutate(strength = 0.05, lockedSet = null) {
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
            n:      ParamInt({ obj: cfg, key: 'n', min: 2, max: 12, onChange: onc }),
            a:      ParamFloat({ obj: cfg, key: 'a', min: -5, max: 5, step: 0.0001, onChange: onc }),
            b:      ParamFloat({ obj: cfg, key: 'b', min: -5, max: 5, step: 0.0001, onChange: onc }),
            c:      ParamFloat({ obj: cfg, key: 'c', min: -5, max: 5, step: 0.0001, onChange: onc }),
            d:      ParamFloat({ obj: cfg, key: 'd', min: -5, max: 5, step: 0.0001, onChange: onc }),
            e:      ParamFloat({ obj: cfg, key: 'e', min: -5, max: 5, step: 0.0001, onChange: onc }),
            random: ParamFunc({ func: onRandomParams, name: 'Random!' }),
        };
    }

    function getUniforms() {
        const { n, a, b, c, d, e } = mConfig;
        return { u_a: a, u_b: b, u_c: c, u_d: d, u_e: e, u_n: n };
    }

    function cpuIteratePoint(pnt0, pnt1) {
        const { a, b, c, d, e, n } = mConfig;
        const z = [pnt0.x, pnt0.y];
        const zn = cPow(z, n);
        const zn1 = cPow(z, n - 1);

        const z1 = [a + b * cAbs2(z) + c * zn[0], d];
        const z4 = cMul(z1, z);
        const e_zn1 = mul(conj(zn1), e);
        const zz = cAdd(z4, e_zn1);

        pnt1.x = zz[0];
        pnt1.y = zz[1];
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
        return AttPrograms.getProgram(gl, smooth ? 'iteratorFieldIconsSmooth' + smooth : 'iteratorFieldIcons');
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
    FieldIconsAttractor,
};
