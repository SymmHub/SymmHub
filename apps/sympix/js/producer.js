/**
 * apps/sympix/js/producer.js
 *
 * Dynamic PatternProducer adapter for SymPix layered images (PatternImageArray).
 */

import {
    PatternImageArray,
    createSymPixPatternPanel,
} from './modules.js';

export function createSymPixProducer(options = {}) {
    const inst = PatternImageArray({
        initialCount: options.initialCount ?? 1,
        ...(options.sprites !== undefined ? { sprites: options.sprites } : {}),
    });
    return {
        ...inst,
        typeId: 'sympix_images',
        getLabel: () => 'Images (SymPix)',
        getImageLabel: () => 'Images',
        init: (env) => {
            const isEnvObj = env && typeof env === 'object' && 'glCtx' in env;
            return inst.init(isEnvObj ? env.glCtx : env);
        },
    };
}

export const producer = {
    typeId:        'sympix_images',
    label:         'Images (SymPix)',
    shortId:       'images',
    category:      'Images & Vector',
    create:        createSymPixProducer,
    upgradeData:   null,
    createInspector: (host) => createSymPixPatternPanel(host),
    defaultLayer: {
        cls: 'VisualizationImage',
        baseName: 'image',
        config: {
            enabled:  true,
            useCrown: true,
        },
    },
    capabilities: {
        animate:     false,
        bend:        true,
        drawable:    false,
        vector:      false,
        sprites:     true,
        unfolded:    false,
        hasDataPlot: false,
    },
};

export default producer;
