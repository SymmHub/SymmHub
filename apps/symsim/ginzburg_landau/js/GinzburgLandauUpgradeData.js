/**
 * GinzburgLandauUpgradeData.js
 *
 * Upgrades JSON documents saved by the old GinzburgLandauSimulation
 * (className "Ginzburg-Landau") to the new PipelineManager format with
 * three workers: GinzburgLandauInitializer, GinzburgLandauWorker, and
 * SymmetrizationWorker.
 *
 * Old patternParams structure:
 *   { className: "Ginzburg-Landau",      (or "simulation" in files before mid 2025)
 *     params: {
 *       simParams:   { stepsCount, alpha, beta, alphaGradient, betaGradient, Da, Db, timestep, useHMetric,
 *                      buffer },
 *       simInit:     { initType: "noise" | "clear" | "sym noise" },
 *       simmetry:    { useSym, symIterations, symMix },     (sic: the files spell it so)
 *       clearValue:  { value0, value1 },
 *       simpleNoise: { noiseForce, noiseOffset, noiseCell },
 *     }
 *   }
 *
 * The oldest files (2024, e.g. the local presets) saved the same content
 * without the class: params.simulation = { preset, presetsPlot, simParams,
 * simInit, simmetry }, with the buffer inline as { width, height, buffer: <string> }.
 * SymRendererUpgradeData moves params.simulation to params.pattern.patternParams
 * as it is, so here it arrives as patternParams with no className and with
 * simParams directly inside ("flat" format).
 *
 * New patternParams structure:
 *   { className: "PipelineManager",
 *     params: {
 *       workers: {
 *         className: "ObjArray",
 *         params: {
 *           id: "workers",
 *           children: [
 *             { className: "GinzburgLandauInitializer", params: { initType, clearValue, noiseParams } },
 *             { className: "GinzburgLandauWorker",      params: { simParams } },
 *             { className: "SymmetrizationWorker",      params: {} },
 *           ]
 *         }
 *       }
 *     }
 *   }
 */

const MYNAME = 'GinzburgLandauUpgradeData';
// Class names of the old simulation objects:
//   'simulation'       — original name (files saved 2024 to mid 2025)
//   'Ginzburg-Landau'  — the name before the PipelineManager migration
const OLD_CLASS_NAMES = new Set(['Ginzburg-Landau', 'simulation']);

/** True when pp is one of the named old formats or the flat (no className) one. */
function isOldGLFormat(pp) {
    if (!pp) return false;
    if (OLD_CLASS_NAMES.has(pp.className)) return true;
    return pp.className == null && pp.simParams != null;
}

const LEGACY_GL_VISUAL_KEYS = [
    'inks',
    'waveGain',
    'waveMode',
    'waveFreq',
    'phaseOffset',
    'paperColor',
    'colorMask',
    'palette',
];

function cloneJson(v) {
    return (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
}

/**
 * Phase 5 migration: move purely visual color-group styling keys from
 * GLSymmetrizationWorker into VisualizationField (remapping waveGain -> valueGain).
 * Safe and idempotent on both legacy and already-migrated presets.
 */
function migrateColorStylingToField(data) {
    const pp = data?.params?.pattern?.patternParams;
    if (!pp || pp.className !== 'PipelineManager') return;
    const workers = pp.params?.workers?.params?.children;
    if (!Array.isArray(workers)) return;

    const symW = workers.find(w => w && w.className === 'GLSymmetrizationWorker');
    if (!symW || !symW.params || typeof symW.params !== 'object') return;

    const symP = symW.params;
    const isColorOn = (symP.colorMode === 'subgroup' || symP.colorMode === 'phase-twist');

    const extracted = {};
    let hadLegacyVisual = false;
    for (const key of LEGACY_GL_VISUAL_KEYS) {
        if (Object.prototype.hasOwnProperty.call(symP, key)) {
            const targetKey = (key === 'waveGain') ? 'valueGain' : key;
            extracted[targetKey] = cloneJson(symP[key]);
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
        inks:        'light',
        valueGain:   1.15,
        waveMode:    'wave crest',
        waveFreq:    1.0,
        phaseOffset: 0.0,
        paperColor:  '#f7f5ef',
        colorMask:   '',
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
        && (!l.params?.imageId || l.params.imageId === 'gl')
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

function upgradePipelineSymWorker(pipe) {
    if (!pipe || pipe.className !== 'PipelineManager') return;
    const workers = pipe.params?.workers?.params?.children;
    if (!Array.isArray(workers)) return;
    for (const w of workers) {
        if (w && w.className === 'SymmetrizationWorker') {
            console.log(`${MYNAME}: upgrading legacy SymmetrizationWorker to GLSymmetrizationWorker`);
            w.className = 'GLSymmetrizationWorker';
            if (!w.params || typeof w.params !== 'object') w.params = {};
        }
    }
}

/**
 * Upgrade legacy generic SymmetrizationWorker inside Ginzburg-Landau pipelines
 * (both standalone patternParams and Composer ProducerSlots) to
 * GLSymmetrizationWorker (Fold LUT >= 48 iters, zero interior blur, thin-halo substeps).
 */
function upgradeLegacySymWorker(data) {
    const pattern = data?.params?.pattern;
    if (!pattern) return;
    upgradePipelineSymWorker(pattern.patternParams);

    const slots = pattern.producers?.params?.children ?? pattern.producers?.children;
    if (Array.isArray(slots)) {
        for (const slot of slots) {
            const sp = slot?.className === 'ProducerSlot' ? slot.params : slot;
            const prod = sp?.producer;
            if (!prod || prod.className !== 'PipelineManager') continue;
            const workers = prod.params?.workers?.params?.children;
            const isGL = (sp?.typeId === 'ginzburg_landau')
                || (Array.isArray(workers) && workers.some(w => w?.className === 'GinzburgLandauWorker'));
            if (isGL) upgradePipelineSymWorker(prod);
        }
    }
}

function upgrade(data) {
    const pattern = data?.params?.pattern;
    if (!pattern) return;

    const pp = pattern.patternParams;
    if (isOldGLFormat(pp)) {
        upgradeOldGLFormat(pattern, pp);
    }
    upgradeLegacySymWorker(data);
    migrateColorStylingToField(data);
}

function upgradeOldGLFormat(pattern, pp) {

    console.log(`${MYNAME}: upgrading old "${pp.className ?? 'flat'}" format to PipelineManager`);

    // the named format wraps its content in pp.params, the flat one is pp itself
    const old = (pp.className != null) ? (pp.params ?? {}) : pp;
    // the files spell the symmetry group "simmetry"
    const oldSym = old.simmetry ?? old.symmetry ?? {};

    // ── GinzburgLandauInitializer params ──────────────────────────────────────
    // Old key "simpleNoise" becomes "noiseParams" in the new initializer.
    const initParams = {
        initType:   old.simInit?.initType ?? old.initType ?? 'noise',
        clearValue: old.clearValue ?? { value0: 0, value1: 0 },
        noiseParams: {
            noiseForce:  old.simpleNoise?.noiseForce  ?? 0.5,
            noiseOffset: old.simpleNoise?.noiseOffset ?? -0.5,
            noiseCell:   old.simpleNoise?.noiseCell   ?? 4,
        },
    };

    // ── GinzburgLandauWorker params ───────────────────────────────────────────
    // getParams() returns a FLAT object (alpha, beta, stepsCount, … at top level).
    // Do NOT wrap in simParams — spread the old simParams directly.
    // Extract 'buffer' separately: old sim stored it inside simParams, but
    // PipelineManager expects it at its own top-level params.buffer.
    const { buffer: oldBuffer, ...simFields } = old.simParams ?? {};
    const workerParams = { ...simFields };

    // ── Assemble the new patternParams ────────────────────────────────────────
    pattern.patternParams = {
        className: 'PipelineManager',
        params: {
            // Lift the buffer to PipelineManager level so setBufferData() picks it up.
            ...(oldBuffer != null ? { buffer: oldBuffer } : {}),
            workers: {
                className: 'ObjArray',
                params: {
                    id: 'workers',
                    children: [
                        { className: 'GinzburgLandauInitializer', params: initParams },
                        { className: 'GinzburgLandauWorker',      params: workerParams },
                        { className: 'GLSymmetrizationWorker', params: {
                            enabled:       oldSym.useSym ?? oldSym.symSim ?? true,
                            symMix:        oldSym.symMix        ?? 1.0,
                            symIterations: oldSym.symIterations ?? 2,
                        }},
                    ],
                },
            },
        },
    };

    console.log(`${MYNAME}: upgrade complete`, pattern.patternParams);
}

export const GinzburgLandauUpgradeData = { upgrade };
