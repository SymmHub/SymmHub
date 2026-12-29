/**
 * apps/symsim/navier_stokes/js/producer.js
 *
 * Dynamic PatternProducer adapter for Navier-Stokes fluid simulation.
 */

import {
    PipelineManager,
    createFluidContext,
    createFluidSplatTool,
    FluidUpgradeData,
    makeNSWorkerFactory,
    createPipelinePanel,
} from './modules.js';

export const NS_PANEL_OPTIONS = Object.freeze({
    id:    'simulation',
    label: 'Fluid',
    title: 'Navier-Stokes Fluid Simulation Pipeline',
});

export function createNavierStokesProducer(options = {}) {
    let colorStyleGetter = options.getColorStyle || null;
    let pipeRef = null;
    const simResolution = options.simResolution ?? 256;

    const emitFieldsChanged = (state) => {
        pipeRef?.emitEvent?.({
            type:       'fieldsChanged',
            target:     pipeRef,
            state:      state || null,
            colorCount: state?.n || 0,
        });
    };

    const pipe = PipelineManager({
        bufferFormat: 'RGBA32F',
        gridSize:     options.gridSize ?? 512,
        createContext: (api) => createFluidContext({
            ...api,
            getColorStyle: (n) => (typeof colorStyleGetter === 'function' ? colorStyleGetter(n) : null),
        }, { simResolution }),
        createUITool: (host) => createFluidSplatTool(host),
        workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) =>
            makeNSWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                onColorStateChanged: emitFieldsChanged,
            }),
        defaultWorkers: (factory) => [
            factory.getObject('FluidInitializer'),
            factory.getObject('NavierStokesWorker'),
            factory.getObject('FluidSymmetrizationWorker'),
        ],
    });
    pipeRef = pipe;

    return {
        ...pipe,
        typeId:        'navier_stokes',
        getLabel:      () => 'Navier-Stokes Fluid',
        getImageLabel: () => 'Fluid Dye',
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
    typeId:          'navier_stokes',
    label:           'Navier-Stokes Fluid',
    shortId:         'ns',
    category:        'PDE Simulations',
    create:          createNavierStokesProducer,
    upgradeData:     (data) => FluidUpgradeData.upgrade(data),
    createInspector: (host, slotOpt = {}) => createPipelinePanel(host, {
        ...NS_PANEL_OPTIONS,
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
            inks:        'light',
            valueGain:   1.0,
            paperColor:  '#f7f5ef',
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
