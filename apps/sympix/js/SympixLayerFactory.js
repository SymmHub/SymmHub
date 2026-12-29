import {
    createUnifiedLayerFactory,
} from './modules.js';

// Unified layer catalog with SymPix defaults (crown enabled on Image / Color Images).
const SympixLayerFactory      = createUnifiedLayerFactory({ defaultLayer: 'VisualizationImage' });
const SympixColorLayerFactory = createUnifiedLayerFactory({ defaultLayer: 'VisualizationColorSym' });

export { SympixLayerFactory, SympixColorLayerFactory };
