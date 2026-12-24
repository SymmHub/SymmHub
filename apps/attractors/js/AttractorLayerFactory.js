import {
    VisualizationImage,
    VisualizationField,
    VisualizationColorTiles,
    VisualizationColorSym,
    VisualizationOverlay,
    OverlayIsolines,
    OverlayWorldGrid,
    OverlayScreenGrid,
    ObjectFactory,
} from './modules.js';

//
// AttractorLayerFactory
//
// The visualization layers the "+" menu offers in SymChaos (all six variants:
// nosym, wp, frieze, spherical, klm, color).
// Extends ImageLayerFactory with the shared colour symmetry layers:
//   - Color Tiles  (VisualizationColorTiles): coloured symmetry tiles behind or over the attractor
//   - Color Images (VisualizationColorSym):   recolours / masks the attractor buffer per coset
//
// Signature: (getGLCtx, getOnChange, getChildren, getInitPar) => ObjectFactory,
// passed as options.layerFactory to VisualizationManager.
//
function AttractorLayerFactory(getGLCtx, getOnChange, getChildren, getInitPar) {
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
    return ObjectFactory({
        defaultName: 'VisualizationImage',
        infoArray: [
            { name: 'VisualizationImage',      label: 'Image',        creator: make(VisualizationImage,      'image',       {},                           { imageLabel: 'Attractor' }) },
            { name: 'VisualizationField',      label: 'Field',        creator: make(VisualizationField,      'field') },
            { name: 'VisualizationColorTiles', label: 'Color Tiles',  creator: make(VisualizationColorTiles, 'colorTiles' ) },
            { name: 'VisualizationColorSym',   label: 'Color Images', creator: make(VisualizationColorSym,   'colorImages', { coloringType: 'hueShift' }, { imageLabel: 'Attractor' }) },
            { name: 'VisualizationOverlay',    label: 'Overlay',      creator: make(VisualizationOverlay,    'overlay'    ) },
            // general overlay items, usable as layers of their own (e.g. isolines between the image and the colour tiles)
            { name: 'OverlayIsolines',   label: 'isolines',    creator: make(OverlayIsolines,   'isolines'  ) },
            { name: 'OverlayWorldGrid',  label: 'world grid',  creator: make(OverlayWorldGrid,  'worldGrid' ) },
            { name: 'OverlayScreenGrid', label: 'screen grid', creator: make(OverlayScreenGrid, 'screenGrid') },
        ],
    });
}

export { AttractorLayerFactory };
