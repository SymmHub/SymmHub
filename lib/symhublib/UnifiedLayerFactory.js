/**
 * UnifiedLayerFactory.js
 *
 * Shared visualization layer factory offering the complete SymmHub layer set
 * regardless of which producer(s) a page booted with. Adding SymPix Images to
 * a Gray-Scott page immediately lets you add an Image or Color Images layer.
 */

import {
    ObjectFactory,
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

export const UNIFIED_UPGRADE_MAPPING = [
    { key: 'field',         cls: 'VisualizationField'      },
    { key: 'colormap',      cls: 'VisualizationColormap'   },
    { key: 'colormap2',     cls: 'VisualizationColormap'   },
    { key: 'texmap',        cls: 'VisualizationTexmap'     },
    { key: 'bumpmap',       cls: 'VisualizationBumpmap'    },
    { key: 'image',         cls: 'VisualizationImage'      },
    { key: 'drawing',       cls: 'VisualizationColorSym'   },
    { key: 'colorTiles',    cls: 'VisualizationColorTiles' },
    { key: 'colorImages',   cls: 'VisualizationColorSym'   },
    { key: 'imageColorSym', cls: 'VisualizationColorSym'   },
    { key: 'overlay',       cls: 'VisualizationOverlay'    },
];

export function createUnifiedLayerFactory(factoryOpt = {}) {
    const defaultName = factoryOpt.defaultLayer || 'VisualizationField';
    const imageLabel = factoryOpt.imageLabel || null;

    return function UnifiedLayerFactory(getGLCtx, getOnChange, getChildren, getInitPar) {
        function makeUniqueName(baseName) {
            const existing = getChildren().map(l => l.getId()).filter(Boolean);
            if (!existing.includes(baseName)) return baseName;
            let n = 2;
            while (existing.includes(baseName + n)) n++;
            return baseName + n;
        }

        function make(ctor, baseName, extraCfg = {}, extraPar = {}) {
            return (overrideCfg = {}) => {
                const id = makeUniqueName(overrideCfg.baseName || baseName);
                const cfg = { enabled: true, ...extraCfg, ...(overrideCfg.config || {}) };
                const layer = ctor({ config: cfg, id, ...extraPar });
                const ctx = getGLCtx();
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
                { name: 'VisualizationImage',      label: 'Image',        creator: make(VisualizationImage,      'image',       { useCrown: true }, imgPar) },
                { name: 'VisualizationColorTiles', label: 'Color Tiles',  creator: make(VisualizationColorTiles, 'colorTiles') },
                { name: 'VisualizationColorSym',   label: 'Color Images', creator: make(VisualizationColorSym,   'colorImages', { useCrown: true, coloringType: 'hueShift' }, imgPar) },
                { name: 'VisualizationTexmap',     label: 'Texmap',       creator: make(VisualizationTexmap,     'texmap') },
                { name: 'VisualizationBumpmap',    label: 'Bumpmap',      creator: make(VisualizationBumpmap,    'bumpmap') },
                { name: 'VisualizationOverlay',    label: 'Overlay',      creator: make(VisualizationOverlay,    'overlay') },
                { name: 'OverlayIsolines',         label: 'isolines',     creator: make(OverlayIsolines,         'isolines') },
                { name: 'OverlayWorldGrid',        label: 'world grid',   creator: make(OverlayWorldGrid,        'worldGrid') },
                { name: 'OverlayScreenGrid',       label: 'screen grid',  creator: make(OverlayScreenGrid,       'screenGrid') },
            ],
        });
    };
}

export const UnifiedLayerFactory = createUnifiedLayerFactory();
