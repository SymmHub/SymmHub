import {
    ObjectFactory,
    VisualizationColormap,
    VisualizationTexmap,
    VisualizationBumpmap,
    VisualizationOverlay,
    OverlayIsolines,
    OverlayWorldGrid,
    OverlayScreenGrid,
} from './modules.js';

// ── Default layer list ───────────────────────────────────────────────────────
// Each entry: { name, visLayer }. The name becomes the layer's editable id.
function makeDefaultLayers() {
    return [
        { name: 'colormap',  visLayer: VisualizationColormap({ config: { enabled: true  } }) },
        { name: 'colormap2', visLayer: VisualizationColormap({ config: { enabled: false } }) },
        { name: 'texmap',    visLayer: VisualizationTexmap(  { config: { enabled: false } }) },
        { name: 'bumpmap',   visLayer: VisualizationBumpmap( { config: { enabled: false } }) },
        { name: 'overlay',   visLayer: VisualizationOverlay( { config: { enabled: false } }) },
    ];
}

// ── Factory ───────────────────────────────────────────────────────────────────
// A factory-creator function for the standard set of visualization layers.
// Signature: (getGLCtx, getOnChange, getChildren, getInitPar) => ObjectFactory
//
// getGLCtx    : () => glCtx   — returns the current GL context (may be null before init)
// getOnChange : () => fn      — returns the current onChange callback
// getChildren : () => layer[] — returns the current live layer list (for unique naming)
//
// Returns an ObjectFactory whose getObject(className) creates a fully initialized
// layer with a collision-free default id (e.g. 'colormap3').
//
function VisualizationLayerFactory(getGLCtx, getOnChange, getChildren, getInitPar) {

    // Return the next unused id for a given base name.
    // E.g. if 'colormap' and 'colormap2' exist, returns 'colormap3'.
    function makeUniqueName(baseName) {
        const existing = getChildren().map(l => l.getId()).filter(Boolean);
        if (!existing.includes(baseName)) return baseName;
        let n = 2;
        while (existing.includes(baseName + n)) n++;
        return baseName + n;
    }

    // Build a creator thunk for a given layer constructor / default config / base name.
    function make(ctor, cfg, baseName) {
        return () => {
            const id    = makeUniqueName(baseName);
            const layer = ctor({ config: cfg, id });
            const ctx   = getGLCtx();
            if (ctx) layer.init({ ...(getInitPar ? getInitPar() : {}), glCtx: ctx, onChange: getOnChange() });
            return layer;
        };
    }

    return ObjectFactory({
        defaultName: 'VisualizationColormap',
        infoArray: [
            { name: 'VisualizationColormap', label: 'Colormap', creator: make(VisualizationColormap, { enabled: false }, 'colormap') },
            { name: 'VisualizationTexmap',   label: 'Texmap',   creator: make(VisualizationTexmap,   { enabled: false }, 'texmap'  ) },
            { name: 'VisualizationBumpmap',  label: 'Bumpmap',  creator: make(VisualizationBumpmap,  { enabled: false }, 'bumpmap' ) },
            { name: 'VisualizationOverlay',  label: 'Overlay',  creator: make(VisualizationOverlay,  { enabled: false }, 'overlay' ) },
            // general overlay items, usable as layers of their own (e.g. isolines between the image and the colour tiles)
            { name: 'OverlayIsolines',   label: 'isolines',    creator: make(OverlayIsolines,   { enabled: true }, 'isolines'  ) },
            { name: 'OverlayWorldGrid',  label: 'world grid',  creator: make(OverlayWorldGrid,  { enabled: true }, 'worldGrid' ) },
            { name: 'OverlayScreenGrid', label: 'screen grid', creator: make(OverlayScreenGrid, { enabled: true }, 'screenGrid') },
        ],
    });
}

export { VisualizationLayerFactory, makeDefaultLayers };
