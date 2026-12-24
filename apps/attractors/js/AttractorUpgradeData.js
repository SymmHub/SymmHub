//
//  AttractorUpgradeData.js
//
//  Upgrades legacy SymChaos / IteratedAttractor presets (both `params.simulation`
//  format and older `params.pattern.patternParams` variants) to the current schema,
//  and centralizes named enum mappings for coloringType and Mandelbrot type.
//

export const COLORING_TYPES = [
    'angle',
    'delta angle',
    'cross angle',
    'step length',
];

export const MANDELBROT_TYPES = [
    'Mandelbrot',
    'Inverse Mandelbrot',
    'Scale',
    'Shift',
];

export const ColoringTypes = {
    getDefault: () => COLORING_TYPES[0],
    getNames:   () => COLORING_TYPES,
    normalize:  (val) => {
        if (typeof val === 'number' && Number.isFinite(val)) {
            const idx = Math.max(0, Math.min(COLORING_TYPES.length - 1, Math.trunc(val)));
            return COLORING_TYPES[idx];
        }
        if (typeof val === 'string' && COLORING_TYPES.includes(val)) return val;
        return COLORING_TYPES[0];
    },
    getIndex: (val) => {
        if (typeof val === 'number' && Number.isFinite(val)) {
            return Math.max(0, Math.min(COLORING_TYPES.length - 1, Math.trunc(val)));
        }
        const idx = COLORING_TYPES.indexOf(val);
        return idx >= 0 ? idx : 0;
    },
};

export const MandelbrotTypes = {
    getDefault: () => MANDELBROT_TYPES[0],
    getNames:   () => MANDELBROT_TYPES,
    normalize:  (val) => {
        if (typeof val === 'number' && Number.isFinite(val)) {
            const idx = Math.max(0, Math.min(MANDELBROT_TYPES.length - 1, Math.trunc(val)));
            return MANDELBROT_TYPES[idx];
        }
        if (typeof val === 'string' && MANDELBROT_TYPES.includes(val)) return val;
        return MANDELBROT_TYPES[0];
    },
    getIndex: (val) => {
        if (typeof val === 'number' && Number.isFinite(val)) {
            return Math.max(0, Math.min(MANDELBROT_TYPES.length - 1, Math.trunc(val)));
        }
        const idx = MANDELBROT_TYPES.indexOf(val);
        return idx >= 0 ? idx : 0;
    },
};

const CLASSNAME_TO_ATT_TYPE = {
    'CliffordAttractor-class':   'Clifford',
    'CliffordAttractor':         'Clifford',
    'deJongAttractor':           'DeJong',
    'DeJongAttractor':           'DeJong',
    'deJongAttractor-class':     'DeJong',
    'ConradiAttractor':          'Conradi',
    'ConradiAttractor-class':    'Conradi',
    'FieldIconsAttractor':       'Field Icons',
    'FieldIconsAttractor-class': 'Field Icons',
    'MandelbrotAttractor':       'Mandelbrot',
    'MandelbrotAttractor-class': 'Mandelbrot',
    'TinkerbellAttractor':       'Tinkerbell',
    'TinkerbellAttractor-class': 'Tinkerbell',
    'OrbifoldFieldAttractor':    'Orbifold Field',
};

const LEGACY_COLORING_KEYS = [
    'gamma',
    'contrast',
    'brightness',
    'saturation',
    'dynamicRange',
    'invert',
    'coloringType',
    'colorSpeed',
    'colorPhase',
    'pointSize',
    'colorSign',
    'jitter',
    'pointsAA',
    'pointShape',
];

const LEGACY_ITERATION_KEYS = [
    'isRunning',
    'accumulate',
];

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function finiteOr(v, fallback) {
    return (typeof v === 'number' && Number.isFinite(v)) ? v : fallback;
}

/**
 * Lossless pure-math conversion of legacy (attTrans, patternTransform, groupTransform)
 * into canonical group-relative attTrans A0:
 *   - legacy absolute === false: A_world = B_old ∘ A_old, A0 = Tg^-1 ∘ A_world
 *   - legacy absolute === true:  A_world = A_old,         A0 = Tg^-1 ∘ A_world
 * where Tg(p) = s_g R(rot_g) (p + t_g).
 */
function convertLegacyAttTransToGroupData(attTrans, patternTransform, groupTransform) {
    const at = attTrans || { absolute: true, centerX: 0, centerY: 0, scale: 1, angle: 0 };
    const atS = Math.max(1e-9, finiteOr(at.scale, 1));
    const atA = finiteOr(at.angle, 0) * DEG_TO_RAD;
    let sRe = atS * Math.cos(atA);
    let sIm = atS * Math.sin(atA);
    let cX  = finiteOr(at.centerX, 0);
    let cY  = finiteOr(at.centerY, 0);

    // If relative to old pattern box, compose with B_old -> world coordinates
    if (at.absolute === false && patternTransform && typeof patternTransform === 'object') {
        const bS = Math.max(1e-9, finiteOr(patternTransform.scale, 1));
        const bA = finiteOr(patternTransform.angle, 0) * DEG_TO_RAD;
        const bRe = bS * Math.cos(bA);
        const bIm = bS * Math.sin(bA);
        const bX  = finiteOr(patternTransform.centerX, 0);
        const bY  = finiteOr(patternTransform.centerY, 0);
        const nSRe = bRe * sRe - bIm * sIm;
        const nSIm = bRe * sIm + bIm * sRe;
        const nCX  = (bRe * cX - bIm * cY) + bX;
        const nCY  = (bRe * cY + bIm * cX) + bY;
        sRe = nSRe; sIm = nSIm; cX = nCX; cY = nCY;
    }

    // Apply Tg^-1: w -> (w - Sg*t) / Sg = w/Sg - t
    if (groupTransform && typeof groupTransform === 'object') {
        const gScale = finiteOr(groupTransform.scale, 1);
        const gs = Math.abs(gScale) > 1e-9 ? gScale : 1;
        const gRot = finiteOr(groupTransform.rotation, 0) * DEG_TO_RAD;
        const gTx = finiteOr(groupTransform.translationX, 0);
        const gTy = finiteOr(groupTransform.translationY, 0);
        const gRe = gs * Math.cos(gRot);
        const gIm = gs * Math.sin(gRot);
        const gDen = gRe * gRe + gIm * gIm;
        const nSRe = (sRe * gRe + sIm * gIm) / gDen;
        const nSIm = (sIm * gRe - sRe * gIm) / gDen;
        const nCX  = (cX * gRe + cY * gIm) / gDen - gTx;
        const nCY  = (cY * gRe - cX * gIm) / gDen - gTy;
        sRe = nSRe; sIm = nSIm; cX = nCX; cY = nCY;
    }

    const scale = Math.max(1e-9, Math.hypot(sRe, sIm));
    const angle = Math.atan2(sIm, sRe) * RAD_TO_DEG;
    return {
        autoFitBox: true,
        absolute:   true,
        centerX:    finiteOr(cX, 0),
        centerY:    finiteOr(cY, 0),
        scale:      finiteOr(scale, 1),
        angle:      finiteOr(angle, 0),
    };
}

/**
 * Upgrade a patternParams object in place (returning a clean ordered object so
 * `attType` always precedes `attractor` when setParamValues runs).
 */
export function upgradeAttractorParams(raw) {
    if (!raw || typeof raw !== 'object') return raw;
    const pmap = { ...raw };

    // 1. Legacy attTransform typo -> attTrans
    if (pmap.attTransform && !pmap.attTrans) {
        pmap.attTrans = pmap.attTransform;
        delete pmap.attTransform;
    }

    // 2. Legacy histWidth / histCenterX / histCenterY -> attTrans
    if (!pmap.attTrans && typeof pmap.histWidth === 'number' && Number.isFinite(pmap.histWidth) && pmap.histWidth !== 0) {
        const scale = 2.0 / pmap.histWidth;
        const cx = Number.isFinite(pmap.histCenterX) ? pmap.histCenterX : 0;
        const cy = Number.isFinite(pmap.histCenterY) ? pmap.histCenterY : 0;
        pmap.attTrans = {
            autoFitBox: false,
            absolute:   false,
            scale,
            angle:      0,
            centerX:    -scale * cx,
            centerY:    -scale * cy,
        };
    } else if (pmap.attTrans && typeof pmap.attTrans === 'object' && pmap.attTrans.autoFitBox === undefined && pmap.attTrans.absolute === false) {
        pmap.attTrans = { ...pmap.attTrans, autoFitBox: false };
    }
    delete pmap.histWidth;
    delete pmap.histCenterX;
    delete pmap.histCenterY;

    // 3. Legacy top-level coloring keys -> pmap.coloring
    const hasLegacyColoring = LEGACY_COLORING_KEYS.some(k => k in pmap);
    if (hasLegacyColoring || pmap.coloring) {
        const col = { ...(pmap.coloring || {}) };
        for (const k of LEGACY_COLORING_KEYS) {
            if (k in pmap) {
                if (!(k in col)) col[k] = pmap[k];
                delete pmap[k];
            }
        }
        if ('coloringType' in col) {
            col.coloringType = ColoringTypes.normalize(col.coloringType);
        }
        if ('pointsAA' in col) {
            col.pointsAA = Boolean(col.pointsAA);
        }
        pmap.coloring = col;
    }

    // 4. Legacy top-level iteration keys & iterPerBatch -> pmap.iterations
    const hasLegacyIter = LEGACY_ITERATION_KEYS.some(k => k in pmap);
    if (hasLegacyIter || pmap.iterations) {
        const iter = { ...(pmap.iterations || {}) };
        for (const k of LEGACY_ITERATION_KEYS) {
            if (k in pmap) {
                if (!(k in iter)) iter[k] = pmap[k];
                delete pmap[k];
            }
        }
        if ('iterPerBatch' in iter) {
            if (!('iterPerFrame' in iter)) iter.iterPerFrame = iter.iterPerBatch;
            delete iter.iterPerBatch;
        }
        pmap.iterations = iter;
    }
    delete pmap.iterate;

    // 5. Legacy symmetry.iterations -> symmetry.maxIter
    if (pmap.symmetry && typeof pmap.symmetry === 'object') {
        const sym = { ...pmap.symmetry };
        if ('iterations' in sym) {
            if (!('maxIter' in sym)) sym.maxIter = sym.iterations;
            delete sym.iterations;
        }
        pmap.symmetry = sym;
    }

    // 6. Infer missing attType from attractor.className, ensuring attType comes first
    let attType = pmap.attType;
    if (!attType) {
        const cls = pmap.attractor && pmap.attractor.className;
        attType = (cls && CLASSNAME_TO_ATT_TYPE[cls]) || 'Clifford';
    }

    // 7. Normalize Mandelbrot type (0..3 -> string name)
    if (attType === 'Mandelbrot' && pmap.attractor) {
        const att = { ...pmap.attractor };
        if (att.params && typeof att.params === 'object' && 'type' in att.params) {
            att.params = { ...att.params, type: MandelbrotTypes.normalize(att.params.type) };
        } else if ('type' in att) {
            att.type = MandelbrotTypes.normalize(att.type);
        }
        pmap.attractor = att;
    }

    // 8. The Orbifold Field of the first version (2026-12-14) scaled its field by the field's own
    //    RMS; since then by its derivative's (docs/symchaos_orbifold_field_plan.md 9.1): a
    //    document without the key keeps its look
    if (attType === 'Orbifold Field' && pmap.attractor && pmap.attractor.params
        && typeof pmap.attractor.params === 'object' && !('scale' in pmap.attractor.params)) {
        pmap.attractor = { ...pmap.attractor, params: { ...pmap.attractor.params, scale: 'gradient' } };
    }

    // Ensure attType is the first key so ParamChoice switches attractor before attractor params apply
    const { attType: _ignored, ...rest } = pmap;
    return { attType, ...rest };
}

const LEGACY_SC_VISUAL_MAP = {
    classColoring: 'classColoring',
    classMask:     'colorMask',
    classPalette:  'palette',
    paperColor:    'paperColor',
};

function cloneJson(v) {
    return (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
}

/**
 * Phase 5 migration for SymChaos: move purely visual class styling keys
 * (classColoring, classPalette, classMask, classInks -> inks, paperColor)
 * into VisualizationField while keeping the density tone curve in coloring.
 * Safe and idempotent on both legacy and already-migrated presets.
 */
function migrateColorStylingToField(data) {
    const p = data?.params;
    const pp = p?.pattern?.patternParams;
    const col = pp?.coloring;
    if (!col || typeof col !== 'object') return;

    const colorRule = pp?.symmetry?.colorRule || 'off';
    const isColorOn = colorRule !== 'off';
    const extracted = {};
    let hadLegacyVisual = false;

    for (const [src, dst] of Object.entries(LEGACY_SC_VISUAL_MAP)) {
        if (Object.prototype.hasOwnProperty.call(col, src)) {
            extracted[dst] = cloneJson(col[src]);
            delete col[src];
            hadLegacyVisual = true;
        }
    }
    if (Object.prototype.hasOwnProperty.call(col, 'classInks')) {
        extracted.inks = (col.classInks === 'off') ? 'tone' : col.classInks;
        delete col.classInks;
        hadLegacyVisual = true;
    }
    if (!hadLegacyVisual || !isColorOn) return;

    if (!p.visualization) {
        p.visualization = {
            className: 'VisualizationManager',
            params: { layers: { className: 'ObjArray', params: { id: 'layers', children: [] } } },
        };
    }
    const visParams = p.visualization.params || (p.visualization.params = {});
    const layersObj = visParams.layers || (visParams.layers = { className: 'ObjArray', params: { id: 'layers', children: [] } });
    const layersParams = layersObj.params || (layersObj.params = { id: 'layers', children: [] });
    if (!Array.isArray(layersParams.children)) layersParams.children = [];
    const children = layersParams.children;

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

    const imgIdx = children.findIndex(l => l && l.className === 'VisualizationImage');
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
            inks:          'tone',
            classColoring: 'palette',
            paperColor:    '#ffffff00',
            colorMask:     '',
            ...extracted,
        },
    };
    if (imgIdx >= 0) children[imgIdx] = fieldEntry;
    else children.unshift(fieldEntry);
}

/**
 * Full document upgrader compatible with SymRenderer's `dataUpgrader` interface.
 */
export const AttractorUpgradeData = {
    upgrade(data) {
        if (!data || !data.params) return data;
        const p = data.params;
        if (p.pattern && p.pattern.patternParams) {
            const rawPP = p.pattern.patternParams;
            const rawAt = rawPP.attTrans || rawPP.attTransform;
            const hadExplicitAutoFit = !!(rawAt && typeof rawAt.autoFitBox === 'boolean');
            const upgraded = upgradeAttractorParams(rawPP);

            // Losslessly migrate legacy (attTrans + patternTransform + symmetry.transform)
            // into the single group-relative attTrans with autoFitBox enabled.
            if (!hadExplicitAutoFit) {
                upgraded.attTrans = convertLegacyAttTransToGroupData(
                    upgraded.attTrans,
                    p.pattern.patternTransform,
                    p.symmetry?.transform,
                );
            }
            p.pattern.patternParams = upgraded;
        }
        migrateColorStylingToField(data);
        return data;
    },
};
