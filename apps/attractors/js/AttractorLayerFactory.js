import {
    createUnifiedLayerFactory,
} from './modules.js';

// Unified layer catalog with SymChaos defaults.
const AttractorLayerFactory = createUnifiedLayerFactory({
    defaultLayer: 'VisualizationImage',
    imageLabel:   'Attractor',
});

export { AttractorLayerFactory };
