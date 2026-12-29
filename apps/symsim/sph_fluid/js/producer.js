/**
 * apps/symsim/sph_fluid/js/producer.js
 *
 * Dynamic PatternProducer adapter for Grid-Clustered Multi-Species SPH Fluid simulation.
 */

import {
    PipelineManager,
    createSPHContext,
    createSPHBrushTool,
    makeSPHWorkerFactory,
    createPipelinePanel,
} from './modules.js';

export const SPH_PANEL_OPTIONS = Object.freeze({
    id:    'simulation',
    label: 'Simulation',
    title: 'Grid-clustered multi-species SPH fluid pipeline (RGBA32UI)',
});

export function createSPHFluidProducer(options = {}) {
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
        gridSize: options.gridSize ?? 128,
        createContext: (api) => createSPHContext({
            ...api,
            getColorStyle: (n) => (typeof colorStyleGetter === 'function' ? colorStyleGetter(n) : null),
        }),
        createUITool: (host) => {
            activeBrushTool = createSPHBrushTool(host);
            return activeBrushTool;
        },
        workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) => {
            activeGetChildren = getChildren;
            return makeSPHWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                onColorStateChanged: emitFieldsChanged,
                onColorModeChanged:  (_active, state) => emitFieldsChanged(state),
            });
        },
        defaultWorkers: (factory) => [
            factory.getObject('SPHInitializer'),
            factory.getObject('SPHWorker'),
            factory.getObject('SPHSymmetrizationWorker'),
        ],
    });
    pipeRef = pipe;

    return {
        ...pipe,
        typeId:        'sph_fluid',
        getLabel:      () => 'SPH Fluid',
        getImageLabel: () => 'SPH Fluid',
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
    typeId:          'sph_fluid',
    label:           'SPH Fluid',
    shortId:         'sph',
    category:        'PDE Simulations',
    create:          createSPHFluidProducer,
    createInspector: (host, slotOpt = {}) => createPipelinePanel(host, {
        ...SPH_PANEL_OPTIONS,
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
            colormap:    'red blue',
            minValue:    0.0,
            maxValue:    1.4,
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
