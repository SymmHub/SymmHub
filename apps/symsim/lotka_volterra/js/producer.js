/**
 * apps/symsim/lotka_volterra/js/producer.js
 *
 * Dynamic PatternProducer adapter for Cyclic Competition (Lotka-Volterra) PDE simulation.
 */

import {
    PipelineManager,
    createLotkaVolterraContext,
    createLVBrushTool,
    makeLVWorkerFactory,
    createPipelinePanel,
} from './modules.js';

export const LV_PANEL_OPTIONS = Object.freeze({
    id:    'simulation',
    label: 'Simulation',
    title: 'Cyclic Competition (Lotka-Volterra) PDE pipeline & subgroup color symmetry',
});

export function createLotkaVolterraProducer(options = {}) {
    let colorStyleGetter = options.getColorStyle || null;
    let activeGetChildren = null;
    let pipeRef = null;

    const emitFieldsChanged = (state) => {
        const workers = (typeof activeGetChildren === 'function') ? (activeGetChildren() || []) : [];
        const simW = workers.find(w => w && typeof w.updateRegimeInfo === 'function');
        if (simW) simW.updateRegimeInfo(state);
        pipeRef?.emitEvent?.({
            type:       'fieldsChanged',
            target:     pipeRef,
            state:      state || null,
            colorCount: state?.n || 0,
        });
    };

    const pipe = PipelineManager({
        gridSize: options.gridSize ?? 512,
        createContext: (api) => createLotkaVolterraContext({
            ...api,
            getColorStyle: (n) => (typeof colorStyleGetter === 'function' ? colorStyleGetter(n) : null),
        }),
        createUITool: (host) => createLVBrushTool(host),
        workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) => {
            activeGetChildren = getChildren;
            return makeLVWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                onColorStateChanged: emitFieldsChanged,
                onColorModeChanged:  (_active, state) => emitFieldsChanged(state),
            });
        },
        defaultWorkers: (factory) => [
            factory.getObject('LotkaVolterraInitializer'),
            factory.getObject('LotkaVolterraWorker'),
            factory.getObject('LVSymmetrizationWorker'),
        ],
    });
    pipeRef = pipe;

    return {
        ...pipe,
        typeId:        'lotka_volterra',
        getLabel:      () => 'Lotka-Volterra',
        getImageLabel: () => 'Lotka-Volterra',
        setColorStyleGetter: (fn) => {
            colorStyleGetter = typeof fn === 'function' ? fn : null;
            pipe.getSimContext?.()?.setColorStyleGetter?.(colorStyleGetter);
        },
        init: (env) => {
            const isEnvObj = env && typeof env === 'object' && 'glCtx' in env;
            if (isEnvObj && typeof env.getColorStyle === 'function') {
                colorStyleGetter = env.getColorStyle;
                pipe.getSimContext?.()?.setColorStyleGetter?.(colorStyleGetter);
            }
            return pipe.init(isEnvObj ? env.glCtx : env);
        },
    };
}

export const producer = {
    typeId:          'lotka_volterra',
    label:           'Lotka-Volterra',
    shortId:         'lv',
    category:        'PDE Simulations',
    create:          createLotkaVolterraProducer,
    createInspector: (host, slotOpt = {}) => createPipelinePanel(host, {
        ...LV_PANEL_OPTIONS,
        ...(slotOpt.panelOptions || {}),
    }),
    defaultLayer: {
        cls:      'VisualizationField',
        baseName: 'field',
        config: {
            enabled:     true,
            fieldId:     'auto',
            mapper:      'auto',
            styleSource: 'layer',
            inks:        'mix',
            valueGain:   1.0,
            paperColor:  '#0b0f18',
        },
    },
    capabilities: {
        animate:     true,
        bend:        true,
        drawable:    true,
        vector:      false,
        sprites:     false,
        unfolded:    false,
        hasDataPlot: false,
    },
};

export default producer;
