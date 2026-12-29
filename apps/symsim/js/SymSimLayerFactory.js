/**
 * SymSimLayerFactory.js
 *
 * Thin wrapper delegating to UnifiedLayerFactory so SymSim apps expose all
 * SymmHub layer kinds (including Image / Color Images for dynamically added
 * SymPix or SymDraw producers).
 */

import {
    VisualizationManager,
    VisualizationColormap,
    VisualizationTexmap,
    VisualizationBumpmap,
    VisualizationOverlay,
    createUnifiedLayerFactory,
    UNIFIED_UPGRADE_MAPPING,
} from './modules.js';

export const SYMSIM_UPGRADE_MAPPING = UNIFIED_UPGRADE_MAPPING;

export function createSymSimLayerFactory(factoryOpt = {}) {
    return createUnifiedLayerFactory({
        imageLabel:   factoryOpt.imageLabel || null,
        defaultLayer: factoryOpt.defaultLayer || 'VisualizationColormap',
    });
}

export const SymSimLayerFactory = createSymSimLayerFactory();

export function makeDefaultSymSimLayers() {
    return [
        { name: 'colormap',  visLayer: VisualizationColormap({ config: { enabled: true  } }) },
        { name: 'colormap2', visLayer: VisualizationColormap({ config: { enabled: false } }) },
        { name: 'texmap',    visLayer: VisualizationTexmap(  { config: { enabled: false } }) },
        { name: 'bumpmap',   visLayer: VisualizationBumpmap( { config: { enabled: false } }) },
        { name: 'overlay',   visLayer: VisualizationOverlay( { config: { enabled: false } }) },
    ];
}

export function createSymSimVisualizationManager(options = {}) {
    const layerFactory = options.layerFactory || createSymSimLayerFactory({
        imageLabel:   options.imageLabel,
        defaultLayer: options.defaultLayer,
    });
    const visLayers = options.visLayers || makeDefaultSymSimLayers();
    const upgradeMapping = options.upgradeMapping || SYMSIM_UPGRADE_MAPPING;

    return VisualizationManager({
        layerFactory,
        upgradeMapping,
        visLayers,
    });
}
