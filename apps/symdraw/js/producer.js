/**
 * apps/symdraw/js/producer.js
 *
 * Dynamic PatternProducer adapter for SymDraw interactive vector drawings.
 */

import {
    PatternDrawingCreator,
} from './modules.js';

export function createSymDrawProducer(options = {}) {
    const inst = PatternDrawingCreator.create(options);
    return {
        ...inst,
        typeId: 'symdraw',
        getLabel: () => 'Vector Drawing (SymDraw)',
        getImageLabel: () => 'Drawing',
        init: (env) => {
            const isEnvObj = env && typeof env === 'object' && 'glCtx' in env;
            return inst.init(isEnvObj ? env.glCtx : env);
        },
    };
}

export const producer = {
    typeId:        'symdraw',
    label:         'Vector Drawing (SymDraw)',
    shortId:       'draw',
    category:      'Images & Vector',
    create:        createSymDrawProducer,
    upgradeData:   null,
    createInspector: (host) => {
        const p = host.getPattern?.();
        return p && typeof p.createInspector === 'function' ? p.createInspector(host) : null;
    },
    defaultLayer: {
        cls: 'VisualizationColorSym',
        baseName: 'drawing',
        config: {
            enabled:  true,
            useCrown: true,
        },
    },
    capabilities: {
        animate:     false,
        bend:        false,
        drawable:    false,
        vector:      true,
        sprites:     true,
        unfolded:    true,
        hasDataPlot: false,
    },
};

export default producer;
