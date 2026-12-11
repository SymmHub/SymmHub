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
            absolute: false,
            scale,
            angle:    0,
            centerX:  -scale * cx,
            centerY:  -scale * cy,
        };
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

    // Ensure attType is the first key so ParamChoice switches attractor before attractor params apply
    const { attType: _ignored, ...rest } = pmap;
    return { attType, ...rest };
}

/**
 * Full document upgrader compatible with SymRenderer's `dataUpgrader` interface.
 */
export const AttractorUpgradeData = {
    upgrade(data) {
        if (!data || !data.params) return data;
        const p = data.params;
        if (p.pattern && p.pattern.patternParams) {
            p.pattern.patternParams = upgradeAttractorParams(p.pattern.patternParams);
        }
        return data;
    },
};
