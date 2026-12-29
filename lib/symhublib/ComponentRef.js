/**
 * ComponentRef.js
 *
 * Canonical cross-producer component addressing using ':' as separator:
 *   '<producerId>:<componentId>'   e.g. 'gl:z_phase', 'draw:layer1', 'images:img1'
 *
 * Unqualified names (e.g. 'gs', 'layer1', 'auto', '') remain 100% valid for
 * backward compatibility with existing single-producer presets and resolve
 * against the layer's sourceProducer (or the default/first matching producer).
 *
 * Compatible with lib/uilib/ImageList.js grammar (spaces separate cosets,
 * '+' joins components in one coset, '-' means nothing).
 */

import {
    parseImageList,
    formatImageList,
} from './modules.js';

export const COMPONENT_REF_SEP = ':';

/** True when `raw` carries an explicit '<producerId>:' prefix. */
export function isQualifiedRef(raw) {
    if (typeof raw !== 'string') return false;
    const idx = raw.indexOf(COMPONENT_REF_SEP);
    return idx > 0;
}

/** Build a canonical qualified ref '<producerId>:<componentId>'. */
export function formatComponentRef(producerId, componentId) {
    const pid = String(producerId || '').trim();
    const cid = String(componentId || '').trim();
    if (!pid) return cid;
    if (!cid) return pid;
    return `${pid}${COMPONENT_REF_SEP}${cid}`;
}

/**
 * Split a component reference into { producerId, componentId }.
 * If `raw` is unqualified (no ':'), producerId is null.
 * Only the first ':' splits, so nested component ids stay intact.
 */
export function parseComponentRef(raw) {
    const s = String(raw || '').trim();
    if (!s) return { producerId: null, componentId: '' };
    const idx = s.indexOf(COMPONENT_REF_SEP);
    if (idx <= 0) return { producerId: null, componentId: s };
    return {
        producerId:  s.slice(0, idx),
        componentId: s.slice(idx + 1),
    };
}

/** Validate a producer slot id so it is safe inside ComponentRef & ImageList strings. */
export function producerIdProblem(id) {
    const s = String(id || '');
    if (!s) return 'the name is empty';
    if (/\s/.test(s)) return 'no spaces in a producer name';
    if (s.includes('+')) return 'no "+" in a producer name';
    if (s.includes(COMPONENT_REF_SEP)) return `no "${COMPONENT_REF_SEP}" in a producer name`;
    if (s === '-') return 'producer name cannot be "-"';
    return null;
}

/** Strip `producerId:` prefix when `raw` belongs to `producerId`. */
export function stripProducerPrefix(raw, producerId) {
    const parsed = parseComponentRef(raw);
    if (parsed.producerId && producerId && parsed.producerId === producerId) {
        return parsed.componentId;
    }
    return String(raw || '');
}

/** Rename producer `from` -> `to` inside a single component ref. */
export function renameProducerInRef(raw, from, to) {
    if (!raw || !from || !to || from === to) return raw;
    const parsed = parseComponentRef(raw);
    if (parsed.producerId === from) {
        return formatComponentRef(to, parsed.componentId);
    }
    return raw;
}

/**
 * Rename component `from` -> `to` owned by `producerId` inside a single ref.
 * Qualified refs update only when their producerId matches.
 * Unqualified refs update only when `layerSourceProducer === producerId`
 * (or when `matchUnqualified` is true).
 */
export function renameComponentInRef(raw, producerId, from, to, opts = {}) {
    if (!raw || !from || !to || from === to) return raw;
    const parsed = parseComponentRef(raw);
    if (parsed.producerId) {
        if (parsed.producerId === producerId && parsed.componentId === from) {
            return formatComponentRef(producerId, to);
        }
        return raw;
    }
    const matchUnqual = opts.matchUnqualified || (opts.layerSourceProducer && opts.layerSourceProducer === producerId);
    if (matchUnqual && parsed.componentId === from) {
        return to;
    }
    return raw;
}

/** Rename producer `from` -> `to` across all tokens of an ImageList string. */
export function renameProducerInImageList(listStr, from, to) {
    if (!listStr || !from || !to || from === to) return listStr;
    const entries = parseImageList(listStr);
    let changed = false;
    const next = entries.map(entry => entry.map(tok => {
        const updated = renameProducerInRef(tok, from, to);
        if (updated !== tok) changed = true;
        return updated;
    }));
    return changed ? formatImageList(next) : listStr;
}

/** Rename component `from` -> `to` of `producerId` across an ImageList string. */
export function renameComponentInImageList(listStr, producerId, from, to, opts = {}) {
    if (!listStr || !from || !to || from === to) return listStr;
    const entries = parseImageList(listStr);
    let changed = false;
    const next = entries.map(entry => entry.map(tok => {
        const updated = renameComponentInRef(tok, producerId, from, to, opts);
        if (updated !== tok) changed = true;
        return updated;
    }));
    return changed ? formatImageList(next) : listStr;
}

/** Return the unique explicit producer ids referenced in an ImageList string. */
export function extractProducersFromImageList(listStr) {
    const out = new Set();
    const entries = parseImageList(listStr || '');
    for (const entry of entries) {
        for (const tok of entry) {
            const { producerId } = parseComponentRef(tok);
            if (producerId) out.add(producerId);
        }
    }
    return [...out];
}

/**
 * Recursively prefix every node id in a producer's component tree with
 * `<producerId>:` while preserving the human-readable `label`.
 */
export function prefixComponentTree(producerId, nodes, opts = {}) {
    const qualify = opts.qualify !== false;
    if (!Array.isArray(nodes)) return [];
    const walk = (list) => list.map(n => {
        if (!n) return null;
        const rawId = String(n.id || '');
        const id = qualify ? formatComponentRef(producerId, rawId) : rawId;
        return {
            ...n,
            id,
            rawId,
            producerId,
            label:    n.label || rawId,
            children: Array.isArray(n.children) ? walk(n.children) : [],
        };
    }).filter(Boolean);
    return walk(nodes);
}

/**
 * Resolve a component reference against a PatternManager (or null).
 *
 * Returns:
 *   { producerId, componentId, slot, producer, missingProducer }
 */
export function resolveComponentRef(raw, { sourceProducer = '', patternManager = null } = {}) {
    const parsed = parseComponentRef(raw);
    const wantedPid = parsed.producerId || (sourceProducer ? String(sourceProducer) : null);

    if (!patternManager || typeof patternManager.getSlots !== 'function') {
        return {
            producerId:      wantedPid,
            componentId:     parsed.componentId,
            slot:            null,
            producer:        null,
            missingProducer: false,
        };
    }

    if (wantedPid) {
        const slot = patternManager.getSlot ? patternManager.getSlot(wantedPid) : null;
        return {
            producerId:      wantedPid,
            componentId:     parsed.componentId,
            slot:            slot || null,
            producer:        slot ? slot.instance : null,
            missingProducer: !slot,
        };
    }

    // Unqualified ref with no explicit layer sourceProducer:
    // match the first enabled slot exposing that component id, else active slot.
    const slots = patternManager.getSlots();
    if (parsed.componentId && parsed.componentId !== 'auto' && parsed.componentId !== 'default') {
        for (const s of slots) {
            if (!s || !s.enabled || !s.instance) continue;
            const fields = typeof s.instance.getFieldSpecs === 'function' ? s.instance.getFieldSpecs() : null;
            if (Array.isArray(fields) && fields.some(f => f && f.id === parsed.componentId)) {
                return {
                    producerId:      s.id,
                    componentId:     parsed.componentId,
                    slot:            s,
                    producer:        s.instance,
                    missingProducer: false,
                };
            }
            const tree = typeof s.instance.getComponentTree === 'function' ? s.instance.getComponentTree() : null;
            if (treeContainsId(tree, parsed.componentId)) {
                return {
                    producerId:      s.id,
                    componentId:     parsed.componentId,
                    slot:            s,
                    producer:        s.instance,
                    missingProducer: false,
                };
            }
        }
    }

    const active = patternManager.getActiveSlot ? patternManager.getActiveSlot() : (slots[0] || null);
    return {
        producerId:      active ? active.id : null,
        componentId:     parsed.componentId,
        slot:            active || null,
        producer:        active ? active.instance : null,
        missingProducer: false,
    };
}

function treeContainsId(nodes, targetId) {
    if (!Array.isArray(nodes) || !targetId) return false;
    for (const n of nodes) {
        if (!n) continue;
        if (n.id === targetId || n.rawId === targetId) return true;
        if (Array.isArray(n.children) && treeContainsId(n.children, targetId)) return true;
    }
    return false;
}
