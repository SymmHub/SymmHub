/**
 * FluidUpgradeData.js
 *
 * Phase 5 migration for Navier-Stokes presets: moves purely visual color-group
 * styling keys (inks, paperColor, colorMask, palette) from
 * FluidSymmetrizationWorker into VisualizationField.
 * Safe and idempotent on both legacy and already-migrated presets.
 */

const LEGACY_NS_VISUAL_KEYS = ['inks', 'paperColor', 'colorMask', 'palette'];

function cloneJson(v) {
    return (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
}

function migrateColorStylingToField(data) {
    const pp = data?.params?.pattern?.patternParams;
    if (!pp || pp.className !== 'PipelineManager') return;
    const workers = pp.params?.workers?.params?.children;
    if (!Array.isArray(workers)) return;

    const symW = workers.find(w => w && w.className === 'FluidSymmetrizationWorker');
    if (!symW || !symW.params || typeof symW.params !== 'object') return;

    const symP = symW.params;
    const isColorOn = (symP.colorMode === 'subgroup');

    const extracted = {};
    let hadLegacyVisual = false;
    for (const key of LEGACY_NS_VISUAL_KEYS) {
        if (Object.prototype.hasOwnProperty.call(symP, key)) {
            extracted[key] = cloneJson(symP[key]);
            delete symP[key];
            hadLegacyVisual = true;
        }
    }
    if (!hadLegacyVisual || !isColorOn) return;

    if (!data.params.visualization) {
        data.params.visualization = {
            className: 'VisualizationManager',
            params: { layers: { className: 'ObjArray', params: { id: 'layers', children: [] } } },
        };
    }
    const visParams = data.params.visualization.params || (data.params.visualization.params = {});
    const layersObj = visParams.layers || (visParams.layers = { className: 'ObjArray', params: { id: 'layers', children: [] } });
    const layersParams = layersObj.params || (layersObj.params = { id: 'layers', children: [] });
    if (!Array.isArray(layersParams.children)) layersParams.children = [];
    const children = layersParams.children;

    const defaults = {
        inks:       'light',
        valueGain:  1.0,
        paperColor: '#f7f5ef',
        colorMask:  '',
    };

    const existingField = children.find(l => l && l.className === 'VisualizationField');
    if (existingField) {
        existingField.params = existingField.params || {};
        for (const [k, v] of Object.entries(extracted)) {
            if (!Object.prototype.hasOwnProperty.call(existingField.params, k)) {
                existingField.params[k] = v;
            }
        }
        return;
    }

    const imgIdx = children.findIndex(l =>
        l && l.className === 'VisualizationImage'
        && (!l.params?.imageId || l.params.imageId === 'dye')
    );
    const imgP = imgIdx >= 0 ? (children[imgIdx].params || {}) : null;

    const fieldEntry = {
        className: 'VisualizationField',
        params: {
            id:            'field',
            enabled:       imgP ? (imgP.enabled !== false) : true,
            useSymmetry:   imgP ? (imgP.useSymmetry !== false) : true,
            opacity:       (imgP && Number.isFinite(imgP.opacity)) ? imgP.opacity : 1,
            fieldId:       'auto',
            mapper:        'auto',
            interpolation: imgP?.interpolation || 'linear',
            useMipmap:     !!imgP?.useMipmap,
            imageChannel:  imgP?.dataSource || 'rgba',
            ...defaults,
            ...extracted,
        },
    };

    if (imgIdx >= 0) children[imgIdx] = fieldEntry;
    else children.unshift(fieldEntry);
}

function upgrade(data) {
    if (!data?.params) return;
    migrateColorStylingToField(data);
}

export const FluidUpgradeData = { upgrade };
