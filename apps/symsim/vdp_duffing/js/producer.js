/**
 * apps/symsim/vdp_duffing/js/producer.js
 *
 * Dynamic PatternProducer adapter for diffusively coupled Van der Pol & Duffing oscillators.
 */

import {
    PipelineManager,
    createVdPDuffingContext,
    createVdPBrushTool,
    makeVDPWorkerFactory,
    createPipelinePanel,
} from './modules.js';

export const VDP_PANEL_OPTIONS = Object.freeze({
    id:    'simulation',
    label: 'Simulation',
    title: 'Diffusively coupled Van der Pol & Duffing oscillators PDE pipeline',
});

export function createVdPDuffingProducer(options = {}) {
    let colorStyleGetter = options.getColorStyle || null;
    let activeGetChildren = null;
    let activeBrushTool = null;
    let pipeRef = null;

    const emitFieldsChanged = (state) => {
        const workers = (typeof activeGetChildren === 'function') ? (activeGetChildren() || []) : [];
        const simW = workers.find(w => w && typeof w.updateRegimeInfo === 'function');
        if (simW) simW.updateRegimeInfo(state);
        activeBrushTool?.refreshProperties?.();
        pipeRef?.emitEvent?.({
            type:       'fieldsChanged',
            target:     pipeRef,
            state:      state || null,
            colorCount: state?.n || 0,
        });
    };

    const pipe = PipelineManager({
        gridSize: options.gridSize ?? 256,
        createContext: (api) => createVdPDuffingContext({
            ...api,
            getColorStyle: (n) => (typeof colorStyleGetter === 'function' ? colorStyleGetter(n) : null),
        }),
        createUITool: (host) => {
            activeBrushTool = createVdPBrushTool(host);
            return activeBrushTool;
        },
        workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) => {
            activeGetChildren = getChildren;
            return makeVDPWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                onColorStateChanged: emitFieldsChanged,
                onColorModeChanged:  (_active, state) => emitFieldsChanged(state),
            });
        },
        defaultWorkers: (factory) => [
            factory.getObject('VdPDuffingInitializer'),
            factory.getObject('VdPDuffingWorker'),
            factory.getObject('VdPSymmetrizationWorker'),
        ],
    });
    pipeRef = pipe;

    return {
        ...pipe,
        typeId:        'vdp_duffing',
        getLabel:      () => 'Van der Pol & Duffing',
        getImageLabel: () => 'Van der Pol & Duffing',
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
    typeId:          'vdp_duffing',
    label:           'Van der Pol & Duffing',
    shortId:         'vdp',
    category:        'PDE Simulations',
    create:          createVdPDuffingProducer,
    createInspector: (host, slotOpt = {}) => createPipelinePanel(host, {
        ...VDP_PANEL_OPTIONS,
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
            waveMode:    'wave crest',
            valueGain:   1.05,
            paperColor:  '#0b0f18',
            colormap:    'red blue',
            minValue:    -2.2,
            maxValue:    2.2,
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
