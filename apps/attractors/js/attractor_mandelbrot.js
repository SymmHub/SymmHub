import {
    ParamFloat,
    ParamChoice,
    ParamFunc,
    EventDispatcher,
    AttPrograms,
    MandelbrotTypes,
    searchChaoticParams,
    mutateAttractorParams,
} from './modules.js';

const MYNAME = 'MandelbrotAttractor';
const DEBUG = false;

const paramNames = ['a', 'b'];
const DEFAULTS = { a: -0.75, b: 0.11, type: MandelbrotTypes.getDefault() };
const FORMULA  = 'z\u2032 = z\u00B2 + (a + b\u00B7i)  (or inverse / scale / shift)';

function MandelbrotAttractor() {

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
        mParams.a.updateDisplay();
        mParams.b.updateDisplay();
        mParams.type.updateDisplay();
    }

    function randomize(lockedSet) {
        const changed = searchChaoticParams({
            config: mConfig,
            paramNames,
            lockedSet,
            cpuIteratePoint,
            maxTries: 40,
            propose: (unlocked) => {
                for (const k of unlocked) {
                    mConfig[k] = Math.round(1.5 * (2 * Math.random() - 1) * 10000) / 10000;
                }
            },
        });
        if (!changed) return false;
        updateDisplays();
        onParamChanged();
        return true;
    }

    function mutate(strength = 0.06, lockedSet = null) {
        const changed = mutateAttractorParams({
            config: mConfig,
            paramNames,
            lockedSet,
            strength,
            bounds: [-4, 4],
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
        const typeParam = ParamChoice({
            obj: cfg,
            key: 'type',
            choice: MandelbrotTypes.getNames(),
            onChange: onc,
        });
        const origSetValue = typeParam.setValue;
        typeParam.setValue = (val) => origSetValue(MandelbrotTypes.normalize(val));

        return {
            a:      ParamFloat({ obj: cfg, key: 'a', min: -4, max: 4, step: 0.0001, onChange: onc }),
            b:      ParamFloat({ obj: cfg, key: 'b', min: -4, max: 4, step: 0.0001, onChange: onc }),
            type:   typeParam,
            random: ParamFunc({ func: onRandomParams, name: 'Random!' }),
        };
    }

    function getUniforms() {
        const { a, b, type } = mConfig;
        return { u_a: a, u_b: b, u_type: MandelbrotTypes.getIndex(type) };
    }

    function cpuIteratePoint(pnt0, pnt1) {
        const { a, b, type } = mConfig;
        let x = pnt0.x;
        let y = pnt0.y;
        const idx = MandelbrotTypes.getIndex(type);

        switch (idx) {
            case 1: { // Inverse Mandelbrot: cInv(mandelbrot(cInv(p)))
                const r2 = x * x + y * y;
                if (r2 < 1e-20) { pnt1.x = 0; pnt1.y = 0; return; }
                const ix = x / r2;
                const iy = -y / r2;
                const mx = ix * ix - iy * iy + a;
                const my = 2 * ix * iy + b;
                const mr2 = mx * mx + my * my;
                if (mr2 < 1e-20) { pnt1.x = 0; pnt1.y = 0; return; }
                pnt1.x = mx / mr2;
                pnt1.y = -my / mr2;
                return;
            }
            case 2: { // Scale: (a + ib) * p
                pnt1.x = a * x - b * y;
                pnt1.y = a * y + b * x;
                return;
            }
            case 3: { // Shift: p + (a, b)
                pnt1.x = x + a;
                pnt1.y = y + b;
                return;
            }
            default: { // Mandelbrot: z^2 + c
                pnt1.x = x * x - y * y + a;
                pnt1.y = 2.0 * x * y + b;
            }
        }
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
        return AttPrograms.getProgram(gl, smooth ? 'iteratorMandelbrotSmooth' + smooth : 'iteratorMandelbrot');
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
    MandelbrotAttractor,
};
