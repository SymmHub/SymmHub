/**
 * LayerSourceBinding.js
 *
 * Shared helper for visualization layers to resolve their source producer
 * and component reference across single- and multi-producer scenes.
 *
 * Handles:
 *   - Explicit `config.sourceProducer` ('' = auto / default)
 *   - Qualified `ComponentRef` values ('<producerId>:<componentId>')
 *   - Unqualified legacy component ids ('gs', 'layer1', 'auto', 'default', '')
 *   - Per-producer pose uniforms (`uBufScale`, `uBufCenter`, `uBufBend`)
 *   - Clean missing-producer / missing-component flags (never throws)
 */

import {
    parseComponentRef,
    resolveComponentRef,
    parseImageList,
    formatImageList,
    extractProducersFromImageList,
    formatComponentRef,
} from './modules.js';

/**
 * Determine the target producer slot id for a layer based on its config
 * (`sourceProducer`, `fieldId`, `bufferSource`, `imageId`).
 */
export function inferLayerProducerId(config = {}) {
    if (config.sourceProducer) return String(config.sourceProducer);
    if (config.fieldId && config.fieldId !== 'auto') {
        const p = parseComponentRef(config.fieldId);
        if (p.producerId) return p.producerId;
    }
    if (config.bufferSource && config.bufferSource !== 'default') {
        const p = parseComponentRef(config.bufferSource);
        if (p.producerId) return p.producerId;
    }
    if (config.imageId) {
        const pids = extractProducersFromImageList(config.imageId);
        if (pids.length > 0) return pids[0];
    }
    return '';
}

/**
 * Strip `<producerId>:` prefixes from an ImageList string for passing into
 * a single producer's `getComponentBuffer()` / `getSprites()` / `getUnfoldedBuffer()`.
 */
export function stripProducerFromImageList(listStr, targetProducerId) {
    if (!listStr) return '';
    const entries = parseImageList(listStr);
    const stripped = entries.map(entry =>
        entry.map(tok => {
            const p = parseComponentRef(tok);
            if (!p.producerId) return p.componentId;
            if (!targetProducerId || p.producerId === targetProducerId) return p.componentId;
            return null;
        }).filter(Boolean)
    );
    return formatImageList(stripped);
}

/** Return true when an ImageList mixes explicit refs from >1 producer. */
export function hasCrossProducerMix(listStr) {
    return extractProducersFromImageList(listStr).length > 1;
}

/**
 * Resolve producer slot, patternData, dataBuffer, and pose uniforms for a
 * visualization layer during `VisualizationManager.render()`.
 */
export function resolveLayerSource(par, layerConfig = {}) {
    const pm = par.patternManager || null;
    if (!pm || typeof pm.getSlots !== 'function') {
        return {
            slot:            null,
            producerId:      null,
            patternData:     par.patternData || null,
            dataBuffer:      par.dataBuffer || null,
            poseUni:         null,
            missingProducer: false,
            localFieldId:    layerConfig.fieldId || '',
            localBufferSrc:  layerConfig.bufferSource || '',
            localImageId:    layerConfig.imageId || '',
        };
    }

    const explicit = inferLayerProducerId(layerConfig);
    const rawRef = explicit
        ? formatComponentRef(explicit, '')
        : (layerConfig.fieldId && layerConfig.fieldId !== 'auto'
            ? layerConfig.fieldId
            : (layerConfig.bufferSource && layerConfig.bufferSource !== 'default'
                ? layerConfig.bufferSource
                : ''));

    const resolved = explicit
        ? {
            producerId:      explicit,
            slot:            pm.getSlot(explicit),
            missingProducer: !pm.getSlot(explicit),
        }
        : resolveComponentRef(rawRef, { sourceProducer: '', patternManager: pm });

    const slot = resolved.slot || null;
    if (!slot || !slot.enabled || !slot.instance || slot.instance.isMissing) {
        return {
            slot,
            producerId:      resolved.producerId || null,
            patternData:     null,
            dataBuffer:      null,
            poseUni:         null,
            missingProducer: !!resolved.missingProducer,
            disabledProducer: !!(slot && !slot.enabled),
            localFieldId:    stripRef(layerConfig.fieldId, resolved.producerId),
            localBufferSrc:  stripRef(layerConfig.bufferSource, resolved.producerId),
            localImageId:    stripProducerFromImageList(layerConfig.imageId || '', resolved.producerId),
        };
    }

    const patternData = pm.getPatternDataForSlot(slot, par.renderParams || {});
    const dataBuffer = patternData?.getMainBuffer?.() || null;
    const poseUni = pm.getSlotPoseUniforms(slot);

    return {
        slot,
        producerId:       slot.id,
        patternData,
        dataBuffer,
        poseUni,
        missingProducer:  false,
        disabledProducer: false,
        localFieldId:     stripRef(layerConfig.fieldId, slot.id),
        localBufferSrc:   stripRef(layerConfig.bufferSource, slot.id),
        localImageId:     stripProducerFromImageList(layerConfig.imageId || '', slot.id),
    };
}

function stripRef(raw, producerId) {
    if (!raw) return '';
    const p = parseComponentRef(raw);
    if (!p.producerId) return p.componentId;
    if (!producerId || p.producerId === producerId) return p.componentId;
    return raw;
}

/**
 * Compute producer selector choices for a visualization layer dropdown.
 * `['auto', ...slotIds]` (preserving any missing referenced id so UI can flag it).
 */
export function getProducerChoices(patternManager, currentVal = '') {
    const out = ['auto'];
    if (patternManager && typeof patternManager.getSlots === 'function') {
        for (const s of patternManager.getSlots()) {
            if (s && s.id && !out.includes(s.id)) out.push(s.id);
        }
    }
    if (currentVal && !out.includes(currentVal)) out.push(currentVal);
    return out;
}
