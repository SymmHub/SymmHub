import {
    ParamFloat,
    ParamGroup,
    ParamBool,
    ParamFunc,
} from './modules.js';

const PI = Math.PI;
const MYNAME = 'ParamsAnimator';
const DEBUG = false;
const initialOffsets = [-1.85, -2.5, -1.05, 0.585, 0.5];

const CODE_a = 'a'.charCodeAt(0);
const CODE_A = 'A'.charCodeAt(0);

export function ParamsAnimator(arg) {

    let mParams;

    const mConfig = {
        isModified: true,
        count:      4,
        enabled:    false,
        period:     10.0,
        fraction:   0,
        values:     [],
    };

    init(arg);

    function init(initArg = {}) {
        if (DEBUG) console.log(`${MYNAME}.init() `, initArg);
        mConfig.onChange = initArg.onChange || null;
        mConfig.count = initArg.count || 4;
        mConfig.values = initValues(mConfig.count);
        mConfig.paramSource = initArg.paramSource;
        mParams = makeParams(mConfig);
    }

    function setParamSource(paramSource) {
        mConfig.paramSource = paramSource;
    }

    function initValues(count) {
        const values = [];
        for (let i = 0; i < count; i++) {
            values[i] = {
                offset:    initialOffsets[i] ?? 0,
                freq:      1,
                phase:     0,
                amplitude: 0,
            };
        }
        return values;
    }

    function makeParams(config) {
        const onc = onParamChanged;
        const params = {
            enabled:     ParamBool({ obj: config, key: 'enabled', onChange: onc }),
            period:      ParamFloat({ obj: config, key: 'period', min: 0.1, max: 120, step: 0.1, onChange: onc }),
            fraction:    ParamFloat({ obj: config, key: 'fraction', min: 0, max: 1, step: 0.001, onChange: onc }),
            copyOffsets: ParamFunc({ func: onCopyOffsets, name: 'Copy current params' }),
        };

        const pargroup = {};
        for (let i = 0; i < config.count; i++) {
            const groupName = String.fromCharCode(CODE_A + i);
            pargroup[groupName] = makeValueParams(groupName, config.values[i], onc);
        }

        params.params = ParamGroup({ name: 'animParams', params: pargroup });
        return params;
    }

    function onCopyOffsets() {
        const { paramSource, count } = mConfig;
        if (!paramSource || !paramSource.getParams) return;
        const params = paramSource.getParams();
        for (let i = 0; i < count; i++) {
            const pkey = String.fromCharCode(CODE_a + i);
            if (params[pkey]) {
                const value = params[pkey].getValue();
                const gkey = String.fromCharCode(CODE_A + i);
                const valuesGroup = mParams.params[gkey];
                mConfig.values[i].offset = value;
                if (valuesGroup && valuesGroup.offset) valuesGroup.offset.updateDisplay();
            }
        }
        onParamChanged();
    }

    function makeValueParams(name, value, onchange) {
        return ParamGroup({
            name,
            params: {
                offset:    ParamFloat({ obj: value, key: 'offset', min: -8, max: 8, step: 0.001, onChange: onchange }),
                amplitude: ParamFloat({ obj: value, key: 'amplitude', min: 0, max: 5, step: 0.001, onChange: onchange }),
                freq:      ParamFloat({ obj: value, key: 'freq', min: 0, max: 10, step: 0.1, onChange: onchange }),
                phase:     ParamFloat({ obj: value, key: 'phase', min: 0, max: 1, step: 0.01, onChange: onchange }),
            },
        });
    }

    function onParamChanged() {
        mConfig.isModified = true;
        if (mConfig.onChange) mConfig.onChange();
    }

    function setTime(time) {
        const config = mConfig;
        const period = Math.max(0.001, config.period || 10);
        let fraction = (time / period) % 1.0;
        if (fraction < 0) fraction += 1.0;
        config.fraction = fraction;
        mConfig.isModified = true;
        mParams.fraction.updateDisplay();
    }

    function getValues() {
        const config = mConfig;
        if (!config.isModified) return config.lastValues;

        const values = [];
        const t = config.fraction;

        for (let i = 0; i < config.count; i++) {
            const v = config.values[i];
            values[i] = v.offset + v.amplitude * Math.sin(2 * PI * (t * v.freq + v.phase));
        }
        config.isModified = false;
        config.lastValues = values;
        return values;
    }

    function getParams() {
        return mParams;
    }

    return {
        init,
        setParamSource,
        getParams,
        setTime,
        getValues,
        get enabled()    { return mConfig.enabled; },
        get isModified() { return mConfig.isModified; },
        getName:         () => MYNAME,
        getClassName:    () => MYNAME,
    };
}
