/**
 * apps/symsim/ch_navier_stokes/js/producer.js
 *
 * Dynamic PatternProducer adapter for Cahn-Hilliard–Navier-Stokes capillary phase-field fluid simulation.
 */

import {
    PipelineManager,
    createCHNSContext,
    createCHNSSplatTool,
    makeCHNSWorkerFactory,
    createPipelinePanel,
} from './modules.js';

export const CHNS_PANEL_OPTIONS = Object.freeze({
    id:    'simulation',
    label: 'Simulation',
    title: 'Cahn-Hilliard\u2013Navier-Stokes capillary phase-field fluid pipeline',
});

export function createCHNavierStokesProducer(options = {}) {
    let colorStyleGetter = options.getColorStyle || null;
    let activeGetChildren = null;
    let pipeRef = null;
    const simResolution = options.simResolution ?? 256;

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
        gridSize: options.gridSize ?? 256,
        createContext: (api) => createCHNSContext({
            ...api,
            getColorStyle: (n) => (typeof colorStyleGetter === 'function' ? colorStyleGetter(n) : null),
        }, { simResolution }),
        createUITool: (host) => createCHNSSplatTool(host),
        workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) => {
            activeGetChildren = getChildren;
            return makeCHNSWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                onColorStateChanged: emitFieldsChanged,
                onColorModeChanged:  (_active, state) => emitFieldsChanged(state),
            });
        },
        defaultWorkers: (factory) => [
            factory.getObject('CHNSInitializer'),
            factory.getObject('CHNSWorker'),
            factory.getObject('CHNSSymmetrizationWorker'),
        ],
    });
    pipeRef = pipe;

    return {
        ...pipe,
        typeId:        'ch_navier_stokes',
        getLabel:      () => 'CH-Navier-Stokes',
        getImageLabel: () => 'CH-Navier-Stokes',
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
    typeId:          'ch_navier_stokes',
    label:           'CH-Navier-Stokes',
    shortId:         'chns',
    category:        'PDE Simulations',
    create:          createCHNavierStokesProducer,
    createInspector: (host, slotOpt = {}) => createPipelinePanel(host, {
        ...CHNS_PANEL_OPTIONS,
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
