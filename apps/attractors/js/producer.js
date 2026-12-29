/**
 * apps/attractors/js/producer.js
 *
 * Dynamic PatternProducer adapter for SymChaos iterated attractors.
 * Decoupled from app-level visualization closures via `setColorStyleGetter`
 * and `fieldsChanged` events.
 */

import {
    IteratedAttractorCreator,
    AttractorUpgradeData,
    createAttractorPanel,
} from './modules.js';

export function createAttractorProducer(options = {}) {
    let colorStyleGetter = options.getColorStyle || null;
    let lastColorKey = '';
    let emitting = false;
    const raw = IteratedAttractorCreator.create();

    raw.setColorStyleGetter?.((n) => (
        typeof colorStyleGetter === 'function' ? colorStyleGetter(n) : null
    ));
    raw.setOnColorStateChange?.((cs) => {
        const key = cs ? `${cs.n}|${cs.rule || ''}|${cs.orbits ? 1 : 0}|${cs.placement ?? ''}` : '';
        if (key === lastColorKey || emitting) return;
        lastColorKey = key;
        emitting = true;
        try {
            raw.emitEvent?.({
                type:       'fieldsChanged',
                target:     raw,
                state:      cs || null,
                colorCount: cs?.n || 0,
            });
        } finally {
            emitting = false;
        }
    });

    return {
        ...raw,
        typeId:        'symchaos',
        getLabel:      () => 'SymChaos Attractors',
        getImageLabel: () => 'Attractor',
        getClassName:  () => 'IteratedAttractor',
        setColorStyleGetter: (fn) => {
            colorStyleGetter = typeof fn === 'function' ? fn : null;
            raw.setColorStyleGetter?.(colorStyleGetter);
        },
        init: (env) => {
            const isEnvObj = env && typeof env === 'object' && 'glCtx' in env;
            if (isEnvObj && typeof env.getColorStyle === 'function') {
                colorStyleGetter = env.getColorStyle;
                raw.setColorStyleGetter?.(colorStyleGetter);
            }
            return raw.init(isEnvObj ? env.glCtx : env);
        },
    };
}

export const producer = {
    typeId:          'symchaos',
    label:           'SymChaos Attractors',
    shortId:         'att',
    category:        'Chaos',
    create:          createAttractorProducer,
    upgradeData:     (data) => AttractorUpgradeData.upgrade(data),
    createInspector: (host) => createAttractorPanel(host),
    defaultLayer: {
        cls:      'VisualizationField',
        baseName: 'field',
        config: {
            enabled:       true,
            fieldId:       'auto',
            mapper:        'auto',
            styleSource:   'layer',
            inks:          'tone',
            classColoring: 'palette',
            paperColor:    '#ffffff00',
        },
    },
    capabilities: {
        animate:     true,
        bend:        false,
        drawable:    false,
        vector:      false,
        sprites:     false,
        unfolded:    false,
        hasDataPlot: false,
    },
};

export default producer;
