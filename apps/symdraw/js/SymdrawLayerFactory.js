import {
    createUnifiedLayerFactory,
} from './modules.js';

// Unified layer catalog with SymDraw default (Color Images with crown).
const SymdrawLayerFactory = createUnifiedLayerFactory({ defaultLayer: 'VisualizationColorSym' });

export { SymdrawLayerFactory };
