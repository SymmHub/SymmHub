/**
 * DocumentImport.js
 *
 * Headless orchestration for importing and exporting SymmHub producers and/or
 * visualization layers across both multi-producer Composer documents and legacy
 * single-producer presets (including optional `.json.bin` SYMM sidecars).
 *
 * Zero DOM dependencies and zero static `apps/*` imports — unit-testable in Node.
 */

import {
    BinaryLoader,
    BinaryStore,
    SymRendererUpgradeData,
    VisualizationManagerUpgradeData,
    UNIFIED_UPGRADE_MAPPING,
    getSharedProducerRegistry,
    parseComponentRef,
    formatComponentRef,
    producerIdProblem,
    renameProducerInRef,
    renameProducerInImageList,
    inferLayerProducerId,
    hasCrossProducerMix,
    parseImageList,
    formatImageList,
    extractProducersFromImageList,
} from './modules.js';

const DEFAULT_POSE = Object.freeze({
    centerX:   0,
    centerY:   0,
    scale:     0.5,
    angle:     0,
    pivotX:    0,
    pivotY:    0,
    bendX:     0,
    bendY:     0,
    geometric: true,
});

const POSE_KEYS = ['centerX', 'centerY', 'scale', 'angle', 'pivotX', 'pivotY', 'bendX', 'bendY', 'geometric'];
const POSE_EPS = 1e-6;

function cloneJson(v) {
    if (v === undefined || v === null) return v;
    try { return structuredClone(v); } catch (_) { /* ignore */ }
    return JSON.parse(JSON.stringify(v));
}

function normalizePose(p) {
    const src = (p && typeof p === 'object') ? p : {};
    return {
        centerX:   Number.isFinite(src.centerX) ? src.centerX : DEFAULT_POSE.centerX,
        centerY:   Number.isFinite(src.centerY) ? src.centerY : DEFAULT_POSE.centerY,
        scale:     (Number.isFinite(src.scale) && src.scale > 0) ? src.scale : DEFAULT_POSE.scale,
        angle:     Number.isFinite(src.angle) ? src.angle : DEFAULT_POSE.angle,
        pivotX:    Number.isFinite(src.pivotX) ? src.pivotX : DEFAULT_POSE.pivotX,
        pivotY:    Number.isFinite(src.pivotY) ? src.pivotY : DEFAULT_POSE.pivotY,
        bendX:     Number.isFinite(src.bendX) ? src.bendX : DEFAULT_POSE.bendX,
        bendY:     Number.isFinite(src.bendY) ? src.bendY : DEFAULT_POSE.bendY,
        geometric: src.geometric !== undefined ? !!src.geometric : DEFAULT_POSE.geometric,
    };
}

export function posesDiffer(a, b, eps = POSE_EPS) {
    const pa = normalizePose(a);
    const pb = normalizePose(b);
    for (const k of POSE_KEYS) {
        if (k === 'geometric') {
            if (pa.geometric !== pb.geometric) return true;
        } else if (Math.abs((pa[k] || 0) - (pb[k] || 0)) > eps) {
            return true;
        }
    }
    return false;
}

/** True for visualization layers that do not depend on a source producer. */
export function isProducerIndependentLayer(className) {
    if (!className || typeof className !== 'string') return false;
    return /^(VisualizationOverlay|Overlay)/.test(className);
}

/** Clean a raw slot id candidate so it satisfies ComponentRef & ImageList constraints. */
export function sanitizeProducerId(raw, fallback = 'producer') {
    let s = String(raw || '').trim().replace(/[\s+:]+/g, '_');
    if (!s || s === '-') s = fallback;
    return s;
}

function sanitizeLayerId(raw, fallback = 'layer') {
    const s = String(raw || '').trim().replace(/\s+/g, '_');
    return s || fallback;
}

function makeUniqueId(baseRaw, takenSet, fallback = 'item', sanitize = sanitizeProducerId) {
    const base = sanitize(baseRaw, fallback);
    if (!takenSet.has(base)) {
        takenSet.add(base);
        return base;
    }
    let n = 2;
    while (takenSet.has(`${base}${n}`)) n++;
    const picked = `${base}${n}`;
    takenSet.add(picked);
    return picked;
}

function shortKindLabel(className) {
    if (!className) return 'Layer';
    if (className === 'VisualizationColorSym') return 'Color Images';
    if (className === 'VisualizationColorTiles') return 'Color Tiles';
    return String(className).replace(/^Visualization/, '').replace(/^Overlay/, '');
}

function summarizeSymmetry(sym) {
    if (!sym || typeof sym !== 'object') return null;
    const grp = sym.group || {};
    const gp = grp.params || {};
    const groupType = sym.groupType || '';
    const subType = gp.type || gp.name || '';
    const className = grp.className || '';
    const label = [groupType || className, subType].filter(Boolean).join(' · ') || 'Unknown';
    return {
        groupType,
        className,
        subType,
        label,
        raw: cloneJson(sym),
    };
}

function summarizeBinaryChunks(binaryData) {
    if (!binaryData || typeof binaryData !== 'object') {
        return { declared: false, file: '', chunkNames: [], hasChunks: false };
    }
    const chunks = (binaryData.chunks && typeof binaryData.chunks === 'object')
        ? Object.keys(binaryData.chunks)
        : [];
    return {
        declared:   true,
        file:       binaryData.file || '',
        chunkNames: chunks,
        hasChunks:  chunks.length > 0,
    };
}

/** Recursively check whether a serialized value contains any referenced `{ __chunk }` sentinel. */
function collectReferencedChunks(val, out = new Set()) {
    if (!val || typeof val !== 'object') return out;
    if (Array.isArray(val)) {
        for (const item of val) collectReferencedChunks(item, out);
        return out;
    }
    if (BinaryLoader.isChunkSentinel(val)) {
        out.add(BinaryLoader.chunkName(val));
        return out;
    }
    if (typeof val.binaryData === 'string' && val.binaryData) {
        out.add(val.binaryData);
    }
    for (const k of Object.keys(val)) {
        collectReferencedChunks(val[k], out);
    }
    return out;
}

/**
 * Inspect producer params for heavy-PDE diagnostic hints (grid size, stepsPerFrame).
 */
function inspectProducerStats(rawProducer) {
    const inner = (rawProducer && typeof rawProducer === 'object')
        ? (rawProducer.params || rawProducer)
        : null;
    if (!inner || typeof inner !== 'object') return null;
    const gridSize = Number.isFinite(inner.gridSize) ? inner.gridSize : null;
    let stepsPerFrame = Number.isFinite(inner.stepsPerFrame) ? inner.stepsPerFrame : null;
    let workerSteps = null;
    const workers = inner.workers?.params?.children || inner.workers?.children;
    if (Array.isArray(workers)) {
        for (const w of workers) {
            const wp = w?.params || w;
            if (wp && Number.isFinite(wp.stepsCount)) {
                workerSteps = wp.stepsCount;
                break;
            }
        }
    }
    if (gridSize === null && stepsPerFrame === null && workerSteps === null) return null;
    return { gridSize, stepsPerFrame, workerSteps };
}

/**
 * Rewrite component references inside a single layer params object when importing.
 *
 * - If `targetProducerId` is provided (legacy unqualified layer bound to imported/existing slot),
 *   sets `sourceProducer` (for producer-dependent layers) and rewrites explicit refs if `idMap` matches.
 * - If `idMap` maps `oldId -> newId`, rewrites `sourceProducer`, `fieldId`, `bufferSource`, `imageId`.
 */
function rewriteLayerRefs(className, rawParams, { idMap = new Map(), explicitTarget = '', qualifyUnqualified = false } = {}) {
    const p = cloneJson(rawParams || {});
    if (isProducerIndependentLayer(className)) {
        return p;
    }

    const oldSource = typeof p.sourceProducer === 'string' ? p.sourceProducer : '';
    const inferredOld = inferLayerProducerId({
        sourceProducer: oldSource,
        fieldId:        p.fieldId,
        bufferSource:   p.bufferSource,
        imageId:        p.imageId,
    });

    if (explicitTarget === 'auto' || explicitTarget === '__auto__') {
        p.sourceProducer = '';
        // Strip producer prefix from single refs if they pointed at a producer not in the target scene
        if (p.fieldId && p.fieldId !== 'auto') {
            p.fieldId = parseComponentRef(p.fieldId).componentId;
        }
        if (p.bufferSource && p.bufferSource !== 'default') {
            p.bufferSource = parseComponentRef(p.bufferSource).componentId;
        }
        if (p.imageId) {
            const entries = parseImageList(p.imageId);
            p.imageId = formatImageList(entries.map(g => g.map(tok => parseComponentRef(tok).componentId)));
        }
        return p;
    }

    const mappedTarget = explicitTarget
        || (oldSource && idMap.has(oldSource) ? idMap.get(oldSource) : '')
        || (inferredOld && idMap.has(inferredOld) ? idMap.get(inferredOld) : '');

    if (oldSource && idMap.has(oldSource)) {
        p.sourceProducer = idMap.get(oldSource);
    } else if (mappedTarget) {
        p.sourceProducer = mappedTarget;
    } else if (explicitTarget === '') {
        p.sourceProducer = oldSource;
    }

    const rewriteSingleRef = (val, sentinel) => {
        if (typeof val !== 'string' || !val || val === sentinel) return val;
        const parsed = parseComponentRef(val);
        if (parsed.producerId) {
            if (idMap.has(parsed.producerId)) {
                return renameProducerInRef(val, parsed.producerId, idMap.get(parsed.producerId));
            }
            if (explicitTarget && explicitTarget !== parsed.producerId) {
                return formatComponentRef(explicitTarget, parsed.componentId);
            }
            return val;
        }
        if (qualifyUnqualified && mappedTarget) {
            return formatComponentRef(mappedTarget, parsed.componentId);
        }
        return val;
    };

    if ('fieldId' in p) p.fieldId = rewriteSingleRef(p.fieldId, 'auto');
    if ('bufferSource' in p) p.bufferSource = rewriteSingleRef(p.bufferSource, 'default');

    if (typeof p.imageId === 'string' && p.imageId.trim()) {
        const entries = parseImageList(p.imageId);
        const nextEntries = entries.map(group => group.map(tok => {
            const parsed = parseComponentRef(tok);
            if (parsed.producerId) {
                if (idMap.has(parsed.producerId)) {
                    return renameProducerInRef(tok, parsed.producerId, idMap.get(parsed.producerId));
                }
                if (explicitTarget && explicitTarget !== parsed.producerId) {
                    return formatComponentRef(explicitTarget, parsed.componentId);
                }
                return tok;
            }
            if (qualifyUnqualified && mappedTarget) {
                return formatComponentRef(mappedTarget, parsed.componentId);
            }
            return tok;
        }));
        p.imageId = formatImageList(nextEntries);
    }

    // Also handle VisualizationColorTiles transition image references if present
    if (className === 'VisualizationColorTiles' && p.transition && typeof p.transition === 'object') {
        const tp = p.transition.params || p.transition;
        if (typeof tp.imageId === 'string' && tp.imageId.trim()) {
            let imgStr = tp.imageId;
            for (const [from, to] of idMap.entries()) {
                imgStr = renameProducerInImageList(imgStr, from, to);
            }
            tp.imageId = imgStr;
        }
    }

    return p;
}

/**
 * Parse and normalize any SymmHub document JSON (multi-producer Composer doc,
 * legacy single-producer preset, or exported producer/layer snippet) without
 * mutating the input object.
 */
export function parseImportSource(jsonObj, options = {}) {
    if (!jsonObj || typeof jsonObj !== 'object') {
        throw new Error('Invalid JSON document: expected an object');
    }
    const registry = options.registry || getSharedProducerRegistry();
    const upgradeMapping = options.upgradeMapping || UNIFIED_UPGRADE_MAPPING;
    const defaultTypeId = options.defaultTypeId || '';

    const clone = cloneJson(jsonObj);
    const snippetKind = clone.symmhubSnippet || null;

    if (!clone.params || typeof clone.params !== 'object') {
        if (snippetKind === 'producers' || snippetKind === 'layers' || snippetKind === 'selection') {
            clone.params = {};
        } else {
            throw new Error('Document is missing a "params" object');
        }
    }

    // Run global SymRenderer upgrade pipeline on the clone (only for full documents)
    if (!snippetKind) {
        SymRendererUpgradeData(clone, { groupMakerFactory: options.groupMakerFactory || null });
    }

    const params = clone.params || {};
    const sharedPose = normalizePose(params.pattern?.patternTransform || clone.patternTransform || DEFAULT_POSE);

    // ── Extract producer slots ───────────────────────────────────────────────
    let isLegacy = false;
    const rawSlotEntries = [];

    if (snippetKind && Array.isArray(clone.producers)) {
        for (const s of clone.producers) rawSlotEntries.push(s);
    } else if (params.pattern?.producers) {
        const raw = params.pattern.producers;
        const list = raw?.params?.children ?? raw?.children ?? (Array.isArray(raw) ? raw : null);
        if (Array.isArray(list)) {
            for (const s of list) rawSlotEntries.push(s);
        }
    } else if (params.pattern?.patternParams !== undefined) {
        isLegacy = true;
        const pp = params.pattern.patternParams;
        const typeId = registry.inferTypeId(pp, defaultTypeId, { appInfo: clone.appInfo });
        const desc = typeId ? registry.getDescriptor(typeId) : null;
        rawSlotEntries.push({
            className: 'ProducerSlot',
            params: {
                id:               desc?.shortId || typeId || 'main',
                typeId:           typeId || '',
                enabled:          true,
                running:          true,
                transformMode:    'shared',
                patternTransform: sharedPose,
                producer:         pp,
            },
        });
    } else if (!snippetKind) {
        const appTypeId = registry.inferTypeIdFromAppInfo?.(clone.appInfo);
        if (appTypeId && registry.getDescriptor(appTypeId)) {
            isLegacy = true;
            const desc = registry.getDescriptor(appTypeId);
            rawSlotEntries.push({
                className: 'ProducerSlot',
                params: {
                    id:               desc?.shortId || appTypeId,
                    typeId:           appTypeId,
                    enabled:          true,
                    running:          true,
                    transformMode:    'shared',
                    patternTransform: sharedPose,
                    producer:         {},
                },
            });
        }
    }

    const producers = [];
    const seenIds = new Set();
    for (let i = 0; i < rawSlotEntries.length; i++) {
        const entry = rawSlotEntries[i];
        const ep = entry?.className === 'ProducerSlot' ? (entry.params || {}) : (entry || {});
        const typeId = registry.inferTypeId(entry, defaultTypeId, { appInfo: clone.appInfo }) || '';
        const desc = typeId ? registry.getDescriptor(typeId) : null;
        if (typeId === 'composer_empty') continue;

        const id = makeUniqueId(ep.id || desc?.shortId || typeId || `producer${i + 1}`, seenIds, 'producer', sanitizeProducerId);
        const transformMode = ep.transformMode === 'own' ? 'own' : 'shared';
        const effectivePose = transformMode === 'own' && ep.patternTransform
            ? normalizePose(ep.patternTransform)
            : sharedPose;
        const rawProd = ep.producer ?? ep;
        const slotSpec = {
            className: 'ProducerSlot',
            params: {
                id,
                typeId,
                enabled:          ep.enabled !== false,
                running:          ep.running !== false,
                transformMode,
                patternTransform: effectivePose,
                producer:         cloneJson(rawProd),
            },
        };
        const referencedChunks = [...collectReferencedChunks(rawProd)];
        producers.push({
            index:            i,
            id,
            typeId,
            label:            desc?.label || typeId || 'Unknown',
            knownType:        !!desc,
            enabled:          slotSpec.params.enabled,
            running:          slotSpec.params.running,
            canAnimate:       !!desc?.capabilities?.animate,
            transformMode,
            effectivePose,
            stats:            inspectProducerStats(rawProd),
            referencedChunks,
            defaultLayer:     desc?.defaultLayer || null,
            slotSpec,
        });
    }

    // ── Extract visualization layers ─────────────────────────────────────────
    let rawLayerList = [];
    if (snippetKind && Array.isArray(clone.layers)) {
        rawLayerList = clone.layers;
    } else if (params.visualization && typeof params.visualization === 'object') {
        const visRaw = (params.visualization.className === 'VisualizationManager' && params.visualization.params)
            ? cloneJson(params.visualization.params)
            : cloneJson(params.visualization);
        const upgraded = VisualizationManagerUpgradeData(visRaw, upgradeMapping);
        const children = upgraded?.layers?.params?.children ?? upgraded?.layers?.children ?? [];
        if (Array.isArray(children)) rawLayerList = children;
    }

    const layers = [];
    for (let i = 0; i < rawLayerList.length; i++) {
        const raw = rawLayerList[i];
        if (!raw || typeof raw !== 'object') continue;
        const className = raw.className || '';
        const lp = cloneJson(raw.params || {});
        const id = String(lp.id || shortKindLabel(className).toLowerCase().replace(/\s+/g, '_') || `layer${i + 1}`);
        const independent = isProducerIndependentLayer(className);
        const sourceProducer = independent ? '' : inferLayerProducerId({
            sourceProducer: lp.sourceProducer || '',
            fieldId:        lp.fieldId || '',
            bufferSource:   lp.bufferSource || '',
            imageId:        lp.imageId || '',
        });
        const explicitProducers = typeof lp.imageId === 'string'
            ? extractProducersFromImageList(lp.imageId)
            : [];
        const crossMix = !independent && typeof lp.imageId === 'string' && hasCrossProducerMix(lp.imageId);
        const referencedChunks = [...collectReferencedChunks(lp)];

        // Legacy single-producer doc: associate unqualified producer-bound layers with the single producer
        const inferredOwner = (!independent && !sourceProducer && producers.length === 1)
            ? producers[0].id
            : sourceProducer;

        layers.push({
            index:                 i,
            id,
            className,
            kind:                  shortKindLabel(className),
            enabled:               lp.enabled !== false,
            opacity:               typeof lp.opacity === 'number' ? lp.opacity : 1,
            sourceProducer:        inferredOwner,
            explicitSource:        sourceProducer,
            explicitProducers,
            isProducerIndependent: independent,
            hasCrossProducerMix:   crossMix,
            referencedChunks,
            rawLayer:              { className, params: { ...lp, id } },
        });
    }

    const binaryInfo = summarizeBinaryChunks(clone.binary_data);
    const backgroundColor = params.display?.backgroundColor || clone.backgroundColor || null;
    const symmetry = summarizeSymmetry(params.symmetry || clone.symmetry || null);

    return {
        name:            clone.name || options.sourceName || 'Imported',
        sourceUrl:       options.sourceUrl || null,
        appInfo:         clone.appInfo || null,
        snippetKind,
        isLegacy,
        symmetry,
        backgroundColor,
        sharedPose,
        binaryInfo,
        producers,
        layers,
        rawDocument:     clone,
    };
}

/**
 * Pure planner: computes collision-free IDs, rewritten layer references, and
 * resolved poses before any mutation occurs.
 */
export function computeImportPlan(parsed, options = {}) {
    const existingProducerIds = new Set(options.existingProducerIds || []);
    const existingLayerIds = new Set(options.existingLayerIds || []);
    const selectedProducerSet = new Set(
        options.selectedProducerIds !== undefined
            ? options.selectedProducerIds
            : parsed.producers.map(p => p.id)
    );
    const selectedLayerSet = new Set(
        options.selectedLayerIndices !== undefined
            ? options.selectedLayerIndices
            : parsed.layers.map(l => l.index)
    );
    const producerIdOverrides = options.producerIdOverrides || {};
    const layerIdOverrides = options.layerIdOverrides || {};
    const layerTargetMap = options.layerTargetMap || {};
    const poseMode = options.poseMode || 'preserve_own_if_diff'; // 'preserve_own_if_diff' | 'always_own' | 'shared'
    const currentSharedPose = normalizePose(options.currentSharedPose || DEFAULT_POSE);
    const startPaused = !!options.startPaused;
    const addDefaultLayerForUnpaired = !!options.addDefaultLayerForUnpaired;

    const producerIdMap = new Map();
    const plannedProducers = [];
    const errors = [];

    for (const p of parsed.producers) {
        if (!selectedProducerSet.has(p.id)) continue;
        const override = producerIdOverrides[p.id];
        if (override !== undefined) {
            const trimmed = String(override).trim();
            const prob = producerIdProblem(trimmed);
            if (prob) {
                errors.push(`Producer "${p.id}": ${prob}`);
                continue;
            }
            if (existingProducerIds.has(trimmed)) {
                errors.push(`Producer id "${trimmed}" is already in use`);
                continue;
            }
        }
        const newId = override !== undefined
            ? String(override).trim()
            : makeUniqueId(p.id, existingProducerIds, 'producer', sanitizeProducerId);
        if (override !== undefined) existingProducerIds.add(newId);
        producerIdMap.set(p.id, newId);

        let transformMode = p.transformMode;
        let pose = normalizePose(p.effectivePose);
        if (poseMode === 'always_own') {
            transformMode = 'own';
        } else if (poseMode === 'shared') {
            transformMode = 'shared';
        } else {
            // preserve_own_if_diff
            if (p.transformMode === 'own' || posesDiffer(p.effectivePose, currentSharedPose)) {
                transformMode = 'own';
            } else {
                transformMode = 'shared';
            }
        }

        const slotSpec = {
            className: 'ProducerSlot',
            params: {
                ...cloneJson(p.slotSpec.params),
                id:               newId,
                transformMode,
                patternTransform: pose,
                running:          (startPaused && p.canAnimate) ? false : p.running,
            },
        };
        plannedProducers.push({
            oldId:         p.id,
            newId,
            typeId:        p.typeId,
            label:         p.label,
            transformMode,
            renamed:       newId !== p.id,
            defaultLayer:  p.defaultLayer,
            slotSpec,
        });
    }

    const plannedLayers = [];
    const layerIdMap = new Map();
    const coveredProducerNewIds = new Set();
    const shouldQualify = (existingProducerIds.size > 1) || (plannedProducers.length > 0);

    for (const l of parsed.layers) {
        if (!selectedLayerSet.has(l.index)) continue;
        const rawOverride = layerIdOverrides[l.index];
        const baseId = rawOverride !== undefined ? String(rawOverride).trim() : l.id;
        const newId = makeUniqueId(baseId || l.id, existingLayerIds, 'layer', sanitizeLayerId);
        layerIdMap.set(l.index, newId);

        let explicitTarget = '';
        if (!l.isProducerIndependent) {
            if (l.index in layerTargetMap && layerTargetMap[l.index] !== undefined) {
                explicitTarget = layerTargetMap[l.index];
                // If user targeted an imported source id that got renamed, follow the rename
                if (producerIdMap.has(explicitTarget)) {
                    explicitTarget = producerIdMap.get(explicitTarget);
                }
            } else if (l.sourceProducer && producerIdMap.has(l.sourceProducer)) {
                explicitTarget = producerIdMap.get(l.sourceProducer);
            }
        }

        const rewrittenParams = rewriteLayerRefs(l.className, l.rawLayer.params, {
            idMap:              producerIdMap,
            explicitTarget,
            qualifyUnqualified: shouldQualify && !!explicitTarget && explicitTarget !== 'auto',
        });
        rewrittenParams.id = newId;

        if (!l.isProducerIndependent && rewrittenParams.sourceProducer) {
            coveredProducerNewIds.add(rewrittenParams.sourceProducer);
        }

        plannedLayers.push({
            oldIndex:       l.index,
            oldId:          l.id,
            newId,
            className:      l.className,
            kind:           l.kind,
            sourceProducer: rewrittenParams.sourceProducer || '',
            layerSpec: {
                className: l.className,
                params:    rewrittenParams,
            },
        });
    }

    // Optionally add default layer(s) for producers imported without any selected source layer
    if (addDefaultLayerForUnpaired) {
        for (const pp of plannedProducers) {
            if (coveredProducerNewIds.has(pp.newId) || !pp.defaultLayer) continue;
            const spec = pp.defaultLayer;
            const baseName = `${pp.newId}_${spec.baseName || 'layer'}`;
            const newId = makeUniqueId(baseName, existingLayerIds, 'layer', sanitizeLayerId);
            const cfg = {
                enabled: true,
                ...(cloneJson(spec.config) || {}),
                id:             newId,
                sourceProducer: pp.newId,
            };
            if (spec.cls === 'VisualizationField' && !cfg.fieldId) cfg.fieldId = 'auto';
            plannedLayers.push({
                oldIndex:       -1,
                oldId:          '',
                newId,
                className:      spec.cls,
                kind:           shortKindLabel(spec.cls),
                sourceProducer: pp.newId,
                isDefaultLayer: true,
                layerSpec: {
                    className: spec.cls,
                    params:    cfg,
                },
            });
        }
    }

    // Check whether selected items reference binary chunks that actually exist
    const neededChunks = new Set();
    for (const p of parsed.producers) {
        if (!selectedProducerSet.has(p.id)) continue;
        for (const c of p.referencedChunks) neededChunks.add(c);
    }
    for (const l of parsed.layers) {
        if (!selectedLayerSet.has(l.index)) continue;
        for (const c of l.referencedChunks) neededChunks.add(c);
    }
    const missingBinary = parsed.binaryInfo.hasChunks && neededChunks.size > 0;

    return {
        errors,
        producerIdMap,
        layerIdMap,
        plannedProducers,
        plannedLayers,
        neededChunks:  [...neededChunks],
        missingBinary,
        applySymmetry:   !!options.applySymmetry,
        applyBackground: !!options.applyBackground,
    };
}

/**
 * Execute a computed import plan against live PatternManager and VisualizationManager.
 * Records a single atomic Undo entry covering both imported producers and layers.
 */
export async function executeImport({
    parsed,
    plan,
    patternManager,
    visualizationManager,
    binaryBuffer = null,
    currentDocument = null,
    applySymmetry = false,
    applyBackground = false,
    applyParams = null,
    onStatus = null,
    recordUndo = true,
}) {
    if (!parsed || !plan) throw new Error('executeImport: parsed source and plan are required');
    if (plan.errors && plan.errors.length) {
        throw new Error(plan.errors.join('; '));
    }
    if (!plan.plannedProducers.length && !plan.plannedLayers.length && !applySymmetry && !applyBackground) {
        return { addedSlots: [], addedLayers: [], producerIdMap: plan.producerIdMap, layerIdMap: plan.layerIdMap };
    }

    const registry = patternManager.getRegistry();
    const typeIdsToLoad = [...new Set(
        plan.plannedProducers
            .map(p => p.typeId)
            .filter(id => id && registry.getDescriptor(id) && !registry.isLoaded(id))
    )];

    if (typeIdsToLoad.length > 0) {
        const resMap = await registry.loadMany(typeIdsToLoad, { onStatus });
        const failed = Object.entries(resMap).filter(([, r]) => !r.ok);
        if (failed.length) {
            const msg = failed.map(([id, r]) => `${id}: ${r.error?.message || r.error}`).join(', ');
            throw new Error(`Failed to load producer module(s): ${msg}`);
        }
    }

    // Run per-producer legacy upgradeData() on synthetic single-pattern wrappers
    const upgradedSlotSpecs = plan.plannedProducers.map((pp) => {
        const spec = cloneJson(pp.slotSpec);
        if (pp.typeId && registry.isLoaded(pp.typeId)) {
            const synthDoc = {
                appInfo: parsed.appInfo,
                params: {
                    ...(parsed.rawDocument?.params || {}),
                    pattern: { patternParams: spec.params.producer },
                },
            };
            registry.upgradeData(pp.typeId, synthDoc);
            if (synthDoc.params?.pattern?.patternParams) {
                spec.params.producer = synthDoc.params.pattern.patternParams;
            }
        }
        return spec;
    });

    // Optional scoped BinaryLoader for `.json.bin` sidecars
    let tempLoader = null;
    if (binaryBuffer) {
        const { manifest, binData } = BinaryLoader.parseFileBuffer(binaryBuffer);
        tempLoader = new BinaryLoader(manifest, binData);
    }

    const runWithLoader = (fn) => {
        if (tempLoader && currentDocument && typeof currentDocument.withBinaryLoader === 'function') {
            return currentDocument.withBinaryLoader(tempLoader, fn);
        }
        if (tempLoader && currentDocument && typeof currentDocument.beginLoad === 'function') {
            currentDocument.beginLoad(tempLoader);
            try { return fn(); } finally { currentDocument.endLoad?.(); }
        }
        return fn();
    };

    const prevSym = applySymmetry && applyParams?.getSymmetry ? cloneJson(applyParams.getSymmetry()) : null;
    const prevBg = applyBackground && applyParams?.getBackground ? applyParams.getBackground() : null;

    let addedSlots = [];
    let addedLayers = [];
    let addedSlotIds = [];
    let addedLayerIds = [];
    let slotSnapshots = [];
    let layerSnapshots = [];
    let redoBinaryLoader = null;

    const captureSnapshots = () => {
        const useStore = !!(currentDocument && typeof currentDocument.withBinaryStore === 'function');
        const redoStore = useStore ? new BinaryStore() : null;
        const capture = () => {
            if (addedSlots.length) {
                slotSnapshots = addedSlots.map(s => patternManager.serializeSlotById(s.id)).filter(Boolean);
            }
            if (addedLayers.length) {
                layerSnapshots = addedLayers.map(l => visualizationManager.serializeLayer(l)).filter(Boolean);
            }
        };
        if (redoStore) {
            currentDocument.withBinaryStore(redoStore, capture);
            if (redoStore.getChunkCount() > 0) {
                const manifest = redoStore.toManifest('undo.bin');
                const buf = redoStore.toFileBuffer(manifest);
                const parsedBin = BinaryLoader.parseFileBuffer(buf);
                redoBinaryLoader = new BinaryLoader(parsedBin.manifest, parsedBin.binData);
            }
        } else {
            capture();
        }
    };

    runWithLoader(() => {
        if (applySymmetry && parsed.symmetry?.raw && applyParams?.setSymmetry) {
            applyParams.setSymmetry(parsed.symmetry.raw);
        }
        if (applyBackground && parsed.backgroundColor && applyParams?.setBackground) {
            applyParams.setBackground(parsed.backgroundColor);
        }

        if (upgradedSlotSpecs.length > 0) {
            const res = patternManager.importSlots(upgradedSlotSpecs, {
                makeActive: true,
                recordUndo: false,
            });
            addedSlots = res.slots;
            addedSlotIds = addedSlots.map(s => s.id);
        }

        if (plan.plannedLayers.length > 0) {
            const layerSpecs = plan.plannedLayers.map(l => cloneJson(l.layerSpec));
            addedLayers = visualizationManager.importLayers(layerSpecs);
            addedLayerIds = addedLayers.map(l => l.getId());
        }
    });

    if (recordUndo && (addedSlotIds.length || addedLayerIds.length || prevSym || prevBg !== null)) {
        captureSnapshots();
        const parts = [];
        if (addedSlotIds.length) parts.push(`${addedSlotIds.length} producer${addedSlotIds.length > 1 ? 's' : ''}`);
        if (addedLayerIds.length) parts.push(`${addedLayerIds.length} layer${addedLayerIds.length > 1 ? 's' : ''}`);
        const label = `import ${parts.join(' & ') || parsed.name}`;

        const runRedoWithLoader = (fn) => {
            if (redoBinaryLoader && currentDocument && typeof currentDocument.withBinaryLoader === 'function') {
                return currentDocument.withBinaryLoader(redoBinaryLoader, fn);
            }
            return fn();
        };

        patternManager.pushUndo({
            label,
            undo: () => {
                if (addedLayerIds.length) visualizationManager.removeLayersByIds(addedLayerIds);
                for (const sid of addedSlotIds) {
                    patternManager.removeProducer(sid, { recordUndo: false });
                }
                if (prevSym && applyParams?.setSymmetry) applyParams.setSymmetry(prevSym);
                if (prevBg !== null && applyParams?.setBackground) applyParams.setBackground(prevBg);
            },
            redo: () => {
                runRedoWithLoader(() => {
                    if (applySymmetry && parsed.symmetry?.raw && applyParams?.setSymmetry) {
                        applyParams.setSymmetry(parsed.symmetry.raw);
                    }
                    if (applyBackground && parsed.backgroundColor && applyParams?.setBackground) {
                        applyParams.setBackground(parsed.backgroundColor);
                    }
                    if (slotSnapshots.length) {
                        patternManager.importSlots(cloneJson(slotSnapshots), {
                            preserveIds: true,
                            makeActive:  true,
                            recordUndo:  false,
                        });
                    }
                    if (layerSnapshots.length) {
                        visualizationManager.importLayers(cloneJson(layerSnapshots), {
                            preserveIds: true,
                        });
                    }
                });
            },
        });
    }

    return {
        addedSlots,
        addedLayers,
        producerIdMap: plan.producerIdMap,
        layerIdMap:    plan.layerIdMap,
    };
}

/**
 * Serialize a selected subset of producers and/or layers as a reusable snippet
 * JSON (plus optional SYMM `.bin` ArrayBuffer if any ParamCustom registers binary data).
 */
export function buildExportSnippet({
    name = 'snippet',
    slotIds = [],
    layerIds = [],
    includeLinkedLayers = false,
    patternManager = null,
    visualizationManager = null,
    currentDocument = null,
    appInfo = null,
    withBinary = true,
}) {
    const store = withBinary ? new BinaryStore() : null;
    const runWithStore = (fn) => {
        if (store && currentDocument && typeof currentDocument.withBinaryStore === 'function') {
            return currentDocument.withBinaryStore(store, fn);
        }
        return fn();
    };

    const wantedSlotIds = [...new Set((slotIds || []).filter(Boolean))];
    const wantedLayerIdSet = new Set((layerIds || []).filter(Boolean));
    if (includeLinkedLayers && wantedSlotIds.length && visualizationManager) {
        const slotSet = new Set(wantedSlotIds);
        for (const layer of visualizationManager.getLayers()) {
            const pid = layer.getSourceProducerId?.() || '';
            if (pid && slotSet.has(pid)) wantedLayerIdSet.add(layer.getId());
        }
    }

    let producers = [];
    let layers = [];
    runWithStore(() => {
        if (patternManager && wantedSlotIds.length) {
            producers = wantedSlotIds.map(id => patternManager.serializeSlotById(id)).filter(Boolean);
        }
        if (visualizationManager && wantedLayerIdSet.size) {
            layers = visualizationManager.getLayers()
                .filter(l => wantedLayerIdSet.has(l.getId()))
                .map(l => visualizationManager.serializeLayer(l))
                .filter(Boolean);
        }
    });

    const snippetKind = (producers.length && layers.length)
        ? 'selection'
        : (producers.length ? 'producers' : 'layers');

    const baseName = String(name || 'snippet').replace(/\.json$/i, '').replace(/[^\w.-]+/g, '_') || 'snippet';
    const out = {
        name:           baseName,
        symmhubSnippet: snippetKind,
        appInfo:        appInfo ? cloneJson(appInfo) : { fileFormatRelease: 1 },
        producers,
        layers,
    };

    let binBuffer = null;
    let binFileName = null;
    if (store && store.getChunkCount() > 0) {
        binFileName = `${baseName}.json.bin`;
        const manifest = store.toManifest(binFileName);
        out.binary_data = manifest;
        binBuffer = store.toFileBuffer(manifest);
    }

    return {
        suggestedName: baseName,
        fileName:      `${baseName}.json`,
        binFileName,
        jsonObj:       out,
        jsonText:      JSON.stringify(out, null, 4),
        binBuffer,
    };
}

/**
 * Pair a FileList / File[] containing a `.json` document and optional matching `.json.bin`.
 */
export async function readFilesAsImportSource(files) {
    const arr = Array.from(files || []).filter(Boolean);
    const jsonFile = arr.find(f => /\.json$/i.test(f.name));
    if (!jsonFile) {
        throw new Error('Select a .json document (and optional matching .json.bin sidecar).');
    }
    const baseLower = jsonFile.name.toLowerCase();
    const text = await jsonFile.text();
    let jsonObj;
    try {
        jsonObj = JSON.parse(text);
    } catch (err) {
        throw new Error(`Invalid JSON in "${jsonFile.name}": ${err.message}`);
    }
    let binFile = arr.find(f => f.name.toLowerCase() === `${baseLower}.bin`)
        || (jsonObj.binary_data?.file
            ? arr.find(f => f.name.toLowerCase() === jsonObj.binary_data.file.toLowerCase())
            : null)
        || arr.find(f => /\.bin$/i.test(f.name))
        || null;
    const binBuffer = binFile ? await binFile.arrayBuffer() : null;
    return {
        jsonObj,
        binBuffer,
        sourceName: jsonFile.name.replace(/\.json$/i, ''),
        binName:    binFile ? binFile.name : null,
    };
}

/** Read a `.json` + optional `.json.bin` pair from FileSystemFileHandles. */
export async function readHandlesAsImportSource(jsonHandle, binHandle = null) {
    const jsonFile = await jsonHandle.getFile();
    const binFile = binHandle ? await binHandle.getFile() : null;
    return readFilesAsImportSource(binFile ? [jsonFile, binFile] : [jsonFile]);
}

/** Load preset entries for one pack from PRESET_LIBRARY_CATALOG. */
export async function loadPresetPackEntries(pack, { rootUrl = '', loader = (u) => import(u) } = {}) {
    if (!pack || !pack.manifest) return [];
    const baseRoot = rootUrl || new URL('../../', import.meta.url).href;
    const manifestUrl = new URL(pack.manifest, baseRoot).href;
    const mod = await loader(manifestUrl);

    if (pack.format === 'examples') {
        const list = mod?.[pack.exportName || 'COMPOSER_EXAMPLES'] || [];
        return list.map(ex => ({
            id:       ex.id || ex.jsonUrl,
            label:    ex.label || ex.jsonUrl,
            jsonUrl:  new URL(`${pack.presetsDir}/${ex.jsonUrl}`, baseRoot).href,
            thumbUrl: ex.thumbUrl ? new URL(`${pack.presetsDir}/${ex.thumbUrl}`, baseRoot).href : null,
        }));
    }

    const raw = mod?.[pack.exportName || 'presets'] || '';
    const lines = String(raw)
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(s => s && !s.startsWith('#') && /\.json$/i.test(s));

    return lines.map(file => ({
        id:       file,
        label:    file.replace(/\.json$/i, ''),
        jsonUrl:  new URL(`${pack.presetsDir}/${file}`, baseRoot).href,
        thumbUrl: new URL(`${pack.presetsDir}/${file}.png`, baseRoot).href,
    }));
}

/** Fetch a preset JSON by URL and optionally fetch its `.json.bin` sidecar if non-empty chunks exist. */
export async function fetchPresetImportSource(jsonUrl, { fetchFn = fetch } = {}) {
    const resp = await fetchFn(jsonUrl);
    if (!resp.ok) throw new Error(`Failed to fetch preset (${resp.status} ${resp.statusText})`);
    const jsonObj = await resp.json();
    let binBuffer = null;
    let binName = null;
    const bInfo = summarizeBinaryChunks(jsonObj.binary_data);
    if (bInfo.hasChunks && bInfo.file) {
        try {
            const binUrl = new URL(bInfo.file, jsonUrl).href;
            const binResp = await fetchFn(binUrl);
            if (binResp.ok) {
                binBuffer = await binResp.arrayBuffer();
                binName = bInfo.file;
            }
        } catch (_) {
            // Leave binBuffer null so the dialog warns clearly
        }
    }
    const cleanName = decodeURIComponent(String(jsonUrl).split('/').pop() || 'preset').replace(/\.json$/i, '');
    return {
        jsonObj,
        binBuffer,
        sourceName: jsonObj.name || cleanName,
        sourceUrl:  jsonUrl,
        binName,
    };
}

/**
 * Extract structured Properties dialog sections (Document, Producers, Visualizers)
 * from a parsed SymmHub JSON document (or report raw header/parse error details).
 * Zero DOM dependencies — unit-testable in Node.
 */
export function buildDocumentPropertiesSections(jsonObj, options = {}) {
    const parseError = options.parseError || null;
    const docRows = [];

    if (!jsonObj || typeof jsonObj !== 'object') {
        docRows.push({
            label: 'Status',
            value: parseError ? `Invalid JSON: ${parseError}` : 'Unreadable JSON document',
            tone:  'error',
        });
        return [{ id: 'document', title: 'Document', rows: docRows }];
    }

    let parsed = null;
    let importError = null;
    try {
        parsed = parseImportSource(jsonObj, {
            registry:          options.registry,
            upgradeMapping:    options.upgradeMapping,
            groupMakerFactory: options.groupMakerFactory || null,
            defaultTypeId:     options.defaultTypeId || '',
            sourceName:        options.baseName || options.fileName || '',
        });
    } catch (e) {
        importError = e?.message || String(e);
    }

    const appInfo = parsed?.appInfo || jsonObj.appInfo || null;
    const rawCreator = typeof jsonObj.creator === 'string' && jsonObj.creator.trim()
        ? jsonObj.creator.trim()
        : '';
    const appName = typeof appInfo?.appName === 'string' && appInfo.appName.trim()
        ? appInfo.appName.trim()
        : '';
    const formatRelease = appInfo && Number.isFinite(appInfo.fileFormatRelease)
        ? appInfo.fileFormatRelease
        : null;

    if (typeof jsonObj.name === 'string' && jsonObj.name.trim()) {
        docRows.push({ label: 'Name', value: jsonObj.name.trim() });
    }

    if (rawCreator) {
        docRows.push({ label: 'Creator', value: rawCreator });
        if (appName) {
            docRows.push({ label: 'App', value: appName, mono: true });
        }
    } else if (appName) {
        docRows.push({ label: 'Creator', value: appName, mono: true });
    } else {
        docRows.push({ label: 'Creator', value: 'Unknown', tone: 'muted' });
    }

    if (formatRelease !== null) {
        docRows.push({ label: 'Format Release', value: String(formatRelease) });
    } else if (parsed) {
        docRows.push({ label: 'Format Release', value: '0 (legacy)', tone: 'muted' });
    }

    if (!parsed) {
        if (importError) {
            docRows.push({ label: 'Status', value: importError, tone: 'warn' });
        }
        return [{ id: 'document', title: 'Document', rows: docRows }];
    }

    const docKind = parsed.snippetKind
        ? `Snippet (${parsed.snippetKind})`
        : (parsed.isLegacy ? 'Single-producer (legacy)' : 'Multi-producer');
    docRows.push({ label: 'Document Kind', value: docKind });

    if (parsed.symmetry?.label) {
        docRows.push({ label: 'Symmetry', value: parsed.symmetry.label });
    } else if (!parsed.snippetKind) {
        docRows.push({ label: 'Symmetry', value: 'None', tone: 'muted' });
    }

    if (parsed.backgroundColor) {
        docRows.push({
            label:  'Background',
            value:  parsed.backgroundColor,
            mono:   true,
            swatch: parsed.backgroundColor,
        });
    }

    const activeProd = jsonObj.params?.pattern?.activeProducerId;
    if (typeof activeProd === 'string' && activeProd.trim()) {
        docRows.push({ label: 'Active Producer', value: activeProd.trim(), mono: true });
    }

    const producerItems = parsed.producers.map((p) => {
        const badges = [];
        if (!p.enabled) badges.push({ text: 'Disabled', tone: 'warn' });
        if (p.canAnimate && !p.running) badges.push('Paused');
        if (p.transformMode === 'own') badges.push('Own pose');
        if (!p.knownType && p.typeId) badges.push({ text: 'Unknown type', tone: 'warn' });

        const metaParts = [];
        if (p.typeId && p.label && p.label !== p.typeId) metaParts.push(p.typeId);
        if (p.stats?.gridSize) metaParts.push(`grid ${p.stats.gridSize}\u00d7${p.stats.gridSize}`);
        if (p.stats?.stepsPerFrame !== null && p.stats?.stepsPerFrame !== undefined) {
            metaParts.push(`${p.stats.stepsPerFrame} step${p.stats.stepsPerFrame === 1 ? '' : 's'}/frame`);
        }
        if (p.stats?.workerSteps !== null && p.stats?.workerSteps !== undefined) {
            metaParts.push(`${p.stats.workerSteps} worker steps`);
        }
        if (p.referencedChunks?.length) {
            metaParts.push(`${p.referencedChunks.length} bin chunk${p.referencedChunks.length === 1 ? '' : 's'}`);
        }

        const value = p.label && p.label !== p.id ? p.label : (p.typeId && p.typeId !== p.id ? p.typeId : '');
        return {
            primary: p.id,
            value,
            badges,
            meta: metaParts.join(' \u00b7 '),
        };
    });

    const visualizerItems = parsed.layers.map((l) => {
        const badges = [];
        if (!l.enabled) badges.push({ text: 'Disabled', tone: 'warn' });
        if (l.hasCrossProducerMix) badges.push({ text: 'Cross-producer mix', tone: 'warn' });

        const metaParts = [];
        if (l.isProducerIndependent) {
            metaParts.push('Independent');
        } else if (l.sourceProducer) {
            metaParts.push(`Source: ${l.sourceProducer}`);
        }
        if (Number.isFinite(l.opacity) && l.opacity < 1) {
            metaParts.push(`Opacity: ${Math.round(l.opacity * 100)}%`);
        }
        if (l.referencedChunks?.length) {
            metaParts.push(`${l.referencedChunks.length} bin chunk${l.referencedChunks.length === 1 ? '' : 's'}`);
        }

        const kindLabel = l.kind || (l.className ? l.className.replace(/^Visualization/, '') : 'Layer');
        const value = l.className && l.className !== kindLabel
            ? `${kindLabel} (${l.className})`
            : kindLabel;
        return {
            primary: l.id,
            value,
            badges,
            meta: metaParts.join(' \u00b7 '),
        };
    });

    return [
        { id: 'document', title: 'Document', rows: docRows },
        {
            id:        'producers',
            title:     `Producers (${producerItems.length})`,
            items:     producerItems,
            emptyText: 'None',
        },
        {
            id:        'visualizers',
            title:     `Visualizers (${visualizerItems.length})`,
            items:     visualizerItems,
            emptyText: 'None',
        },
    ];
}
