/**
 * SymSimLayerFactory.js
 *
 * Shared visualization layer factory and manager helper for all SymSim apps
 * (Gray-Scott, Ginzburg-Landau, Navier-Stokes, and future PDE pipelines).
 *
 * Offers the full modern SymmHub layer catalog in the Layers "+" menu:
 *   - Colormap, Texmap, Bumpmap (scalar/2-channel PDE visualization)
 *   - Image (direct RGBA buffer display, e.g. fluid dye)
 *   - Color Tiles & Color Images (unified subgroup colour symmetry)
 *   - Overlay + standalone overlay items (isolines, world grid, screen grid)
 */

import {
    ObjectFactory,
    VisualizationManager,
    VisualizationField,
    VisualizationColormap,
    VisualizationImage,
    VisualizationColorTiles,
    VisualizationColorSym,
    VisualizationTexmap,
    VisualizationBumpmap,
    VisualizationOverlay,
    OverlayIsolines,
    OverlayWorldGrid,
    OverlayScreenGrid,
} from './modules.js';

export const SYMSIM_UPGRADE_MAPPING = [
    { key: 'field',         cls: 'VisualizationField'      },
    { key: 'colormap',      cls: 'VisualizationColormap'   },
    { key: 'colormap2',     cls: 'VisualizationColormap'   },
    { key: 'texmap',        cls: 'VisualizationTexmap'     },
    { key: 'bumpmap',       cls: 'VisualizationBumpmap'    },
    { key: 'image',         cls: 'VisualizationImage'      },
    { key: 'colorTiles',    cls: 'VisualizationColorTiles' },
    { key: 'colorImages',   cls: 'VisualizationColorSym'   },
    { key: 'imageColorSym', cls: 'VisualizationColorSym'   },
    { key: 'overlay',       cls: 'VisualizationOverlay'    },
];

export function createSymSimLayerFactory(factoryOpt = {}) {
    const imageLabel = factoryOpt.imageLabel || null;
    const defaultName = factoryOpt.defaultLayer || 'VisualizationColormap';

    return function SymSimLayerFactory(getGLCtx, getOnChange, getChildren, getInitPar) {
        function makeUniqueName(baseName) {
            const existing = getChildren().map(l => l.getId()).filter(Boolean);
            if (!existing.includes(baseName)) return baseName;
            let n = 2;
            while (existing.includes(baseName + n)) n++;
            return baseName + n;
        }

        function make(ctor, baseName, extraCfg = {}, extraPar = {}) {
            return () => {
                const id    = makeUniqueName(baseName);
                const layer = ctor({ config: { enabled: true, ...extraCfg }, id, ...extraPar });
                const ctx   = getGLCtx();
                if (ctx) layer.init({ ...(getInitPar ? getInitPar() : {}), glCtx: ctx, onChange: getOnChange() });
                return layer;
            };
        }

        const imgPar = imageLabel ? { imageLabel } : {};

        return ObjectFactory({
            defaultName,
            infoArray: [
                { name: 'VisualizationField',      label: 'Field',        creator: make(VisualizationField,      'field') },
                { name: 'VisualizationColormap',   label: 'Colormap',     creator: make(VisualizationColormap,   'colormap') },
                { name: 'VisualizationImage',      label: 'Image',        creator: make(VisualizationImage,      'image',       {},                           imgPar) },
                { name: 'VisualizationColorTiles', label: 'Color Tiles',  creator: make(VisualizationColorTiles, 'colorTiles') },
                { name: 'VisualizationColorSym',   label: 'Color Images', creator: make(VisualizationColorSym,   'colorImages', { coloringType: 'hueShift' }, imgPar) },
                { name: 'VisualizationTexmap',     label: 'Texmap',       creator: make(VisualizationTexmap,     'texmap') },
                { name: 'VisualizationBumpmap',    label: 'Bumpmap',      creator: make(VisualizationBumpmap,    'bumpmap') },
                { name: 'VisualizationOverlay',    label: 'Overlay',      creator: make(VisualizationOverlay,    'overlay') },
                // general overlay items usable as standalone layers
                { name: 'OverlayIsolines',   label: 'isolines',    creator: make(OverlayIsolines,   'isolines') },
                { name: 'OverlayWorldGrid',  label: 'world grid',  creator: make(OverlayWorldGrid,  'worldGrid') },
                { name: 'OverlayScreenGrid', label: 'screen grid', creator: make(OverlayScreenGrid, 'screenGrid') },
            ],
        });
    };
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
