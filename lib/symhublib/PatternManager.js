/**
 * PatternManager.js
 *
 * Manages a variable-count list (0..N) of pattern producer slots inside one
 * SymRenderer scene. Parallel to VisualizationManager.js.
 *
 * Each ProducerSlot holds:
 *   - id                unique slot id (safe for ComponentRef '<id>:<comp>')
 *   - typeId            PatternProducerRegistry key (e.g. 'gray_scott', 'ginzburg_landau')
 *   - enabled           visible / active in scene
 *   - running           independent simulation run flag (under master Play clock)
 *   - transformMode     'shared' (uses scene patternTransform) | 'own' (uses slot pose)
 *   - patternTransform  slot-local pose config when transformMode === 'own'
 *   - instance          normalized live PatternProducer (or MissingProducerStub)
 *
 * Owns the scene-level unified UndoStack (producer CRUD, slot settings, plus
 * SymRenderer's visualization/symmetry/transforms/patternBox undo entries).
 */

import {
    EventDispatcher,
    UndoStack,
    ParamGroup,
    ParamCustom,
    getParamValues,
    setParamValues,
    poseInverseTransform,
    poseBendUniform,
    TORADIANS,
    normalizeProducer,
    createMissingProducerStub,
    getSharedProducerRegistry,
    producerIdProblem,
    prefixComponentTree,
} from './modules.js';

const MYNAME = 'PatternManager';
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

function clonePose(p) {
    return {
        centerX:   Number.isFinite(p?.centerX) ? p.centerX : DEFAULT_POSE.centerX,
        centerY:   Number.isFinite(p?.centerY) ? p.centerY : DEFAULT_POSE.centerY,
        scale:     (Number.isFinite(p?.scale) && p.scale > 0) ? p.scale : DEFAULT_POSE.scale,
        angle:     Number.isFinite(p?.angle) ? p.angle : DEFAULT_POSE.angle,
        pivotX:    Number.isFinite(p?.pivotX) ? p.pivotX : DEFAULT_POSE.pivotX,
        pivotY:    Number.isFinite(p?.pivotY) ? p.pivotY : DEFAULT_POSE.pivotY,
        bendX:     Number.isFinite(p?.bendX) ? p.bendX : DEFAULT_POSE.bendX,
        bendY:     Number.isFinite(p?.bendY) ? p.bendY : DEFAULT_POSE.bendY,
        geometric: p?.geometric !== undefined ? !!p.geometric : DEFAULT_POSE.geometric,
    };
}

function poseUniforms(ptc) {
    const scale = (Number.isFinite(ptc.scale) && Math.abs(ptc.scale) > 1e-9) ? ptc.scale : 0.5;
    const ss = 0.5 / scale;
    const sa = (ptc.angle || 0) * TORADIANS;
    return {
        uBufScale:  [ss * Math.cos(sa), -ss * Math.sin(sa)],
        uBufCenter: [ptc.centerX || 0, ptc.centerY || 0],
        uBufBend:   poseBendUniform(ptc),
    };
}

function cloneJson(v) {
    if (v === undefined || v === null) return v;
    try { return structuredClone(v); } catch (_) { /* ignore */ }
    try { return JSON.parse(JSON.stringify(v)); } catch (_) { return v; }
}

/**
 * Create a PatternManager.
 *
 * @param {object} [options]
 * @param {object} [options.registry]          PatternProducerRegistry instance
 * @param {string} [options.defaultTypeId]     fallback typeId for legacy presets
 * @param {function} [options.getSharedPose]   () => scene patternTransConfig
 * @param {function} [options.getColorStyle]   (slotId, n) => style object | null
 * @param {function} [options.onCreateLayer]   (slot, defaultLayerSpec) => void
 * @param {function} [options.onProducerRenamed] (from, to) => void
 * @param {function} [options.onComponentRenamed] (producerId, from, to) => void
 * @param {function} [options.onFieldsChanged] (slotId, info) => void
 * @param {function} [options.onActiveChanged] (slot, prevSlot) => void
 * @param {function} [options.onProducersChanged] (info) => void
 * @param {function} [options.onImageChanged]  (slotId, ev) => void
 * @param {function} [options.onRunChanged]    (slotId, running) => void
 * @param {function} [options.onSelectionChanged] (slotId, ev) => void
 * @param {function} [options.onStatus]        (msg) => void
 */
export function createPatternManager(options = {}) {
    const mRegistry = options.registry || getSharedProducerRegistry();
    const mDefaultTypeId = options.defaultTypeId || '';
    const mAlwaysSerializeMulti = !!options.alwaysSerializeMulti;
    const mEventBus = new EventDispatcher();
    const mListeners = new Set();
    const mUndoFlushers = new Set();

    let mGLCtx = null;
    let mGroup = null;
    let mGroupTables = null;
    let mGroupMeta = null; // { groupTransform, canonicalGroup }
    let mSlots = [];
    let mActiveId = null;
    let mLoading = 0;
    let mOwn = 0;
    let mBusyTypeIds = new Set(); // types currently loading via add/swap

    // Per-slot listener cleanup maps
    const mSlotUnsub = new WeakMap();

    const mUndoStack = UndoStack({
        onChange: () => {
            mEventBus.dispatchEvent({ type: 'undoChanged', target: myself });
        },
    });

    function own(fn) {
        mOwn++;
        try { return fn(); } finally { mOwn--; }
    }

    function notify(extra = {}) {
        const info = { system: mOwn > 0, load: mLoading > 0, ...extra };
        for (const fn of mListeners) fn(info);
        options.onProducersChanged?.(info);
    }

    function flushUndo() {
        for (const fn of mUndoFlushers) {
            try { fn(); } catch (_) { /* ignore */ }
        }
    }

    function pushUndo(entry) {
        return mUndoStack.push(entry);
    }

    function getSharedPose() {
        const p = options.getSharedPose?.();
        return clonePose(p || DEFAULT_POSE);
    }

    function getEffectivePose(slot) {
        if (!slot) return getSharedPose();
        if (slot.transformMode === 'own' && slot.patternTransform) {
            return clonePose(slot.patternTransform);
        }
        return getSharedPose();
    }

    function makeUniqueId(baseRaw, excludeSlot = null) {
        const cleanBase = String(baseRaw || 'producer')
            .trim()
            .replace(/[\s+:]/g, '_') || 'producer';
        const base = cleanBase === '-' ? 'producer' : cleanBase;
        const taken = new Set(mSlots.filter(s => s !== excludeSlot).map(s => s.id));
        if (!taken.has(base)) return base;
        let n = 2;
        while (taken.has(`${base}${n}`)) n++;
        return `${base}${n}`;
    }

    function getSlot(id) {
        if (!id) return null;
        return mSlots.find(s => s.id === id) || null;
    }

    function getActiveSlot() {
        if (mActiveId) {
            const exact = getSlot(mActiveId);
            if (exact) return exact;
        }
        return mSlots[0] || null;
    }

    function getSlotPoseUniforms(slotOrId) {
        const slot = (typeof slotOrId === 'string') ? getSlot(slotOrId) : slotOrId;
        return poseUniforms(getEffectivePose(slot));
    }

    function syncSlotGroup(slot) {
        if (!slot || !slot.instance || !mGroup) return;
        const ptc = getEffectivePose(slot);
        let transGroup = mGroup;
        if (typeof mGroup.clone === 'function' && typeof mGroup.applyTransform === 'function') {
            transGroup = mGroup.clone();
            transGroup.applyTransform(poseInverseTransform(ptc));
        }
        slot.transGroup = transGroup;
        slot.instance.setGroup?.(transGroup, {
            ptc: { ...ptc },
            groupTransform: mGroupMeta?.groupTransform || null,
            canonicalGroup: mGroupMeta?.canonicalGroup || null,
        });
    }

    function attachSlotListeners(slot) {
        detachSlotListeners(slot);
        const inst = slot.instance;
        if (!inst) return;
        const unsubs = [];
        const on = (type, fn) => {
            inst.addEventListener?.(type, fn);
            unsubs.push(() => inst.removeEventListener?.(type, fn));
        };

        on('imageChanged', (ev) => {
            options.onImageChanged?.(slot.id, ev);
            mEventBus.dispatchEvent({ type: 'imageChanged', slotId: slot.id, target: myself });
        });
        on('fieldsChanged', (ev) => {
            options.onFieldsChanged?.(slot.id, ev);
            mEventBus.dispatchEvent({ type: 'fieldsChanged', slotId: slot.id, state: ev?.state || null, target: myself });
            notify({ fieldsChanged: true, slotId: slot.id });
        });
        on('componentRenamed', (ev) => {
            if (!ev || !ev.from || !ev.to) return;
            options.onComponentRenamed?.(slot.id, ev.from, ev.to);
            mEventBus.dispatchEvent({ type: 'componentRenamed', producerId: slot.id, from: ev.from, to: ev.to, target: myself });
            notify({ componentRenamed: true, slotId: slot.id });
        });
        on('selectionChanged', (ev) => {
            if (slot.id === mActiveId) {
                options.onSelectionChanged?.(slot.id, ev);
                mEventBus.dispatchEvent({ type: 'selectionChanged', slotId: slot.id, id: ev?.id ?? null, target: myself });
            }
        });
        on('undoChanged', () => {
            if (slot.id === mActiveId) {
                mEventBus.dispatchEvent({ type: 'undoChanged', slotId: slot.id, target: myself });
            }
        });
        on('runChanged', (ev) => {
            options.onRunChanged?.(slot.id, !!(ev && ev.running));
        });

        mSlotUnsub.set(slot, unsubs);
    }

    function detachSlotListeners(slot) {
        const unsubs = mSlotUnsub.get(slot);
        if (!unsubs) return;
        for (const fn of unsubs) {
            try { fn(); } catch (_) { /* ignore */ }
        }
        mSlotUnsub.delete(slot);
    }

    function initSlotInstance(slot) {
        if (!mGLCtx || !slot || !slot.instance || slot.__inited) return;
        slot.__inited = true;
        if (slot.instance.raw?.setColorStyleGetter) {
            slot.instance.raw.setColorStyleGetter((n) => (
                typeof options.getColorStyle === 'function' ? options.getColorStyle(slot.id, n) : null
            ));
        }
        // Pass mGLCtx directly so both producer.js adapters and unadapted legacy
        // producers (SampleApp, IteratedAttractors, remaining SymSim PDEs) work seamlessly.
        slot.instance.init(mGLCtx);
        if (mGroupTables) slot.instance.setGroupTables?.(mGroupTables);
        syncSlotGroup(slot);
    }

    function buildSlot({ id, typeId, label, rawInstance, enabled = true, running = true, transformMode = 'shared', patternTransform = null, defaultLayer = null }) {
        const norm = rawInstance?.isMissing
            ? rawInstance
            : normalizeProducer(rawInstance, { typeId, label });
        const slot = {
            id,
            typeId,
            label:            label || norm.getLabel?.() || typeId,
            enabled:          enabled !== false,
            running:          running !== false,
            transformMode:    transformMode === 'own' ? 'own' : 'shared',
            patternTransform: clonePose(patternTransform || getSharedPose()),
            instance:         norm,
            transGroup:       null,
            defaultLayer:     defaultLayer || null,
            __inited:         false,
        };
        if (norm.raw?.setColorStyleGetter) {
            norm.raw.setColorStyleGetter((n) => (
                typeof options.getColorStyle === 'function' ? options.getColorStyle(slot.id, n) : null
            ));
        }
        attachSlotListeners(slot);
        if (mGLCtx) initSlotInstance(slot);
        return slot;
    }

    function disposeSlot(slot) {
        if (!slot) return;
        detachSlotListeners(slot);
        const gl = mGLCtx?.gl || null;
        try {
            slot.instance?.dispose?.(gl);
        } catch (err) {
            console.warn(`${MYNAME}: error disposing producer "${slot.id}"`, err);
        }
    }

    function serializeSlot(slot) {
        const raw = slot.instance?.raw || slot.instance;
        let producerVal;
        if (slot.instance?.isMissing) {
            producerVal = cloneJson(slot.instance.getRawData?.() || null);
        } else {
            const p = slot.instance.getParams?.() || {};
            const cls = slot.instance.getClassName?.() || '';
            const val = (p && (typeof p.getValue === 'function' || typeof p === 'object')) ? getParamValues(p) : {};
            producerVal = cls ? { className: cls, params: val } : val;
        }
        return {
            className: 'ProducerSlot',
            params: {
                id:               slot.id,
                typeId:           slot.typeId,
                enabled:          !!slot.enabled,
                running:          !!slot.running,
                transformMode:    slot.transformMode === 'own' ? 'own' : 'shared',
                patternTransform: clonePose(slot.patternTransform),
                producer:         producerVal,
            },
        };
    }

    function setActiveSlot(id, { silent = false } = {}) {
        const target = getSlot(id) || mSlots[0] || null;
        const prev = getActiveSlot();
        const nextId = target ? target.id : null;
        if (nextId === mActiveId && target === prev) return target;
        flushUndo();
        mActiveId = nextId;
        if (!silent) {
            options.onActiveChanged?.(target, prev);
            mEventBus.dispatchEvent({ type: 'activeProducerChanged', slot: target, prev, target: myself });
            notify({ activeChanged: true });
        }
        return target;
    }

    /**
     * Mount a pre-created producer instance synchronously (used by single-producer
     * pages on boot so they incur zero extra network requests).
     */
    function addLoadedInstance({ id, typeId, label, instance, enabled = true, running = true, transformMode = 'shared', patternTransform = null, defaultLayer = null, index = mSlots.length, makeActive = true }) {
        const slotId = makeUniqueId(id || typeId || 'producer');
        const slot = buildSlot({
            id: slotId,
            typeId,
            label,
            rawInstance: instance,
            enabled,
            running,
            transformMode,
            patternTransform,
            defaultLayer,
        });
        const at = Math.max(0, Math.min(index, mSlots.length));
        mSlots.splice(at, 0, slot);
        if (makeActive || !mActiveId) setActiveSlot(slot.id, { silent: true });
        notify({ added: slot.id });
        return slot;
    }

    /** Dynamically load (if needed) and add a new producer slot. */
    async function addProducer(typeId, opt = {}) {
        const desc = mRegistry.getDescriptor(typeId);
        if (!desc) throw new Error(`Unknown producer type "${typeId}"`);
        mBusyTypeIds.add(typeId);
        notify({ loading: true, typeId });
        try {
            const adapter = await mRegistry.load(typeId, { onStatus: options.onStatus });
            const rawInstance = adapter.create(opt.createOptions || {});
            const slotId = makeUniqueId(opt.id || adapter.shortId || desc.shortId || typeId);
            const at = (typeof opt.index === 'number')
                ? Math.max(0, Math.min(opt.index, mSlots.length))
                : mSlots.length;
            const slot = buildSlot({
                id:               slotId,
                typeId,
                label:            adapter.label || desc.label,
                rawInstance,
                enabled:          opt.enabled !== false,
                running:          opt.running !== false,
                transformMode:    opt.transformMode || 'shared',
                patternTransform: opt.patternTransform || null,
                defaultLayer:     adapter.defaultLayer || desc.defaultLayer || null,
            });
            mSlots.splice(at, 0, slot);
            if (opt.initParams) {
                own(() => slot.instance.setParamsMap?.(opt.initParams, true));
            }
            if (opt.createLayer && typeof options.onCreateLayer === 'function' && slot.defaultLayer) {
                options.onCreateLayer(slot, slot.defaultLayer);
            }
            if (opt.makeActive !== false) {
                setActiveSlot(slot.id);
            }
            if (opt.recordUndo !== false) {
                const snap = serializeSlot(slot);
                pushUndo({
                    label: `add producer ${slot.id}`,
                    undo: () => { removeProducer(slot.id, { recordUndo: false }); },
                    redo: () => { restoreSlotFromSnapshot(snap, at); },
                });
            }
            notify({ added: slot.id });
            mEventBus.dispatchEvent({ type: 'imageChanged', slotId: slot.id, target: myself });
            return slot;
        } finally {
            mBusyTypeIds.delete(typeId);
            notify({ loading: false, typeId });
        }
    }

    /**
     * Load newTypeId first; only after it succeeds, dispose the old instance and
     * mount the new one under the same slot id (and pose if preservePose=true).
     */
    async function swapProducerType(slotId, newTypeId, opt = {}) {
        const slot = getSlot(slotId);
        if (!slot) throw new Error(`Producer slot "${slotId}" not found`);
        if (slot.typeId === newTypeId && !slot.instance?.isMissing) return slot;

        const desc = mRegistry.getDescriptor(newTypeId);
        if (!desc) throw new Error(`Unknown producer type "${newTypeId}"`);

        mBusyTypeIds.add(newTypeId);
        notify({ loading: true, typeId: newTypeId, slotId });
        try {
            const adapter = await mRegistry.load(newTypeId, { onStatus: options.onStatus });
            const oldSnap = opt.recordUndo !== false ? serializeSlot(slot) : null;
            const prevActive = getActiveSlot();
            const wasActive = (prevActive?.id === slot.id);

            flushUndo();
            const rawNew = adapter.create(opt.createOptions || {});
            const nextInst = normalizeProducer(rawNew, { typeId: newTypeId, label: adapter.label || desc.label });
            if (nextInst.raw?.setColorStyleGetter) {
                nextInst.raw.setColorStyleGetter((n) => (
                    typeof options.getColorStyle === 'function' ? options.getColorStyle(slot.id, n) : null
                ));
            }

            // Tear down old instance cleanly
            detachSlotListeners(slot);
            try { slot.instance?.dispose?.(mGLCtx?.gl || null); } catch (_) { /* ignore */ }

            slot.typeId = newTypeId;
            slot.label = adapter.label || desc.label;
            slot.defaultLayer = adapter.defaultLayer || desc.defaultLayer || null;
            if (opt.preservePose === false) {
                slot.transformMode = 'shared';
                slot.patternTransform = getSharedPose();
            }
            slot.instance = nextInst;
            slot.__inited = false;
            attachSlotListeners(slot);
            if (mGLCtx) initSlotInstance(slot);

            if (opt.createLayer && typeof options.onCreateLayer === 'function' && slot.defaultLayer) {
                options.onCreateLayer(slot, slot.defaultLayer);
            }
            if (wasActive) {
                options.onActiveChanged?.(slot, slot);
                mEventBus.dispatchEvent({ type: 'activeProducerChanged', slot, prev: slot, target: myself });
            }
            options.onFieldsChanged?.(slot.id, { swapped: true, typeId: newTypeId });
            mEventBus.dispatchEvent({ type: 'fieldsChanged', slotId: slot.id, swapped: true, target: myself });
            mEventBus.dispatchEvent({ type: 'imageChanged', slotId: slot.id, target: myself });

            if (oldSnap) {
                const newSnap = serializeSlot(slot);
                pushUndo({
                    label: `swap ${slot.id} to ${slot.label}`,
                    undo: () => { applySnapshotToSlot(slot.id, oldSnap); },
                    redo: () => { applySnapshotToSlot(slot.id, newSnap); },
                });
            }

            notify({ swapped: slot.id, typeId: newTypeId });
            return slot;
        } finally {
            mBusyTypeIds.delete(newTypeId);
            notify({ loading: false, typeId: newTypeId, slotId });
        }
    }

    function applySnapshotToSlot(slotId, snap) {
        const idx = mSlots.findIndex(s => s.id === slotId);
        if (idx < 0 || !snap) return;
        const slot = mSlots[idx];
        const p = snap.params || {};
        const typeId = p.typeId || slot.typeId;
        const adapter = mRegistry.getLoaded(typeId);
        const rawInst = adapter
            ? adapter.create()
            : createMissingProducerStub({ id: slotId, typeId, reason: `Producer "${typeId}" is not loaded`, rawData: p.producer });
        detachSlotListeners(slot);
        try { slot.instance?.dispose?.(mGLCtx?.gl || null); } catch (_) { /* ignore */ }
        slot.typeId = typeId;
        slot.label = adapter?.label || mRegistry.getDescriptor(typeId)?.label || typeId;
        slot.enabled = p.enabled !== false;
        slot.running = p.running !== false;
        slot.transformMode = p.transformMode === 'own' ? 'own' : 'shared';
        slot.patternTransform = clonePose(p.patternTransform || getSharedPose());
        slot.instance = rawInst.isMissing ? rawInst : normalizeProducer(rawInst, { typeId, label: slot.label });
        if (slot.instance.raw?.setColorStyleGetter) {
            slot.instance.raw.setColorStyleGetter((n) => (
                typeof options.getColorStyle === 'function' ? options.getColorStyle(slot.id, n) : null
            ));
        }
        slot.__inited = false;
        attachSlotListeners(slot);
        if (mGLCtx) initSlotInstance(slot);
        if (p.producer && !slot.instance.isMissing) {
            own(() => slot.instance.setParamsMap?.(p.producer.params ?? p.producer, true));
        }
        options.onFieldsChanged?.(slot.id, { restored: true });
        options.onActiveChanged?.(getActiveSlot(), null);
        notify({ swapped: slot.id });
        mEventBus.dispatchEvent({ type: 'imageChanged', slotId: slot.id, target: myself });
    }

    function restoreSlotFromSnapshot(snap, index = mSlots.length) {
        if (!snap || !snap.params) return null;
        const p = snap.params;
        const typeId = p.typeId || mDefaultTypeId;
        const adapter = mRegistry.getLoaded(typeId);
        const rawInst = adapter
            ? adapter.create()
            : createMissingProducerStub({ id: p.id, typeId, reason: `Producer "${typeId}" is not loaded`, rawData: p.producer });
        const slot = buildSlot({
            id:               makeUniqueId(p.id || typeId),
            typeId,
            label:            adapter?.label || mRegistry.getDescriptor(typeId)?.label || typeId,
            rawInstance:      rawInst,
            enabled:          p.enabled !== false,
            running:          p.running !== false,
            transformMode:    p.transformMode === 'own' ? 'own' : 'shared',
            patternTransform: clonePose(p.patternTransform || getSharedPose()),
            defaultLayer:     adapter?.defaultLayer || mRegistry.getDescriptor(typeId)?.defaultLayer || null,
        });
        if (p.producer && !slot.instance.isMissing) {
            own(() => slot.instance.setParamsMap?.(p.producer.params ?? p.producer, true));
        }
        const at = Math.max(0, Math.min(index, mSlots.length));
        mSlots.splice(at, 0, slot);
        setActiveSlot(slot.id);
        notify({ added: slot.id });
        mEventBus.dispatchEvent({ type: 'imageChanged', slotId: slot.id, target: myself });
        return slot;
    }

    function removeProducer(slotId, opt = {}) {
        const idx = mSlots.findIndex(s => s.id === slotId);
        if (idx < 0) return false;
        flushUndo();
        const slot = mSlots[idx];
        const snap = opt.recordUndo !== false ? serializeSlot(slot) : null;
        const wasActive = (mActiveId === slot.id);
        mSlots.splice(idx, 1);
        disposeSlot(slot);

        if (wasActive) {
            const next = mSlots[Math.min(idx, mSlots.length - 1)] || null;
            mActiveId = next ? next.id : null;
            options.onActiveChanged?.(next, slot);
            mEventBus.dispatchEvent({ type: 'activeProducerChanged', slot: next, prev: slot, target: myself });
        }
        if (snap) {
            pushUndo({
                label: `remove producer ${slot.id}`,
                undo: () => { restoreSlotFromSnapshot(snap, idx); },
                redo: () => { removeProducer(slot.id, { recordUndo: false }); },
            });
        }
        notify({ removed: slotId });
        mEventBus.dispatchEvent({ type: 'fieldsChanged', slotId, removed: true, target: myself });
        mEventBus.dispatchEvent({ type: 'imageChanged', target: myself });
        return true;
    }

    function renameProducer(fromId, toRaw, opt = {}) {
        const slot = getSlot(fromId);
        if (!slot) return { ok: false, error: `Producer "${fromId}" not found` };
        const to = String(toRaw || '').trim();
        const prob = producerIdProblem(to);
        if (prob) return { ok: false, error: prob };
        if (to === fromId) return { ok: true };
        if (mSlots.some(s => s !== slot && s.id === to)) {
            return { ok: false, error: `"${to}" is already taken` };
        }
        slot.id = to;
        if (mActiveId === fromId) mActiveId = to;
        options.onProducerRenamed?.(fromId, to);
        if (opt.recordUndo !== false) {
            pushUndo({
                label: `rename producer ${fromId} → ${to}`,
                undo: () => { renameProducer(to, fromId, { recordUndo: false }); },
                redo: () => { renameProducer(fromId, to, { recordUndo: false }); },
            });
        }
        notify({ renamed: { from: fromId, to } });
        mEventBus.dispatchEvent({ type: 'fieldsChanged', slotId: to, renamed: { from: fromId, to }, target: myself });
        return { ok: true };
    }

    function moveProducer(fromIdx, toIdx, opt = {}) {
        const n = mSlots.length;
        if (fromIdx < 0 || fromIdx >= n) return false;
        const dst = Math.max(0, Math.min(toIdx, n - 1));
        if (fromIdx === dst) return false;
        const [moved] = mSlots.splice(fromIdx, 1);
        mSlots.splice(dst, 0, moved);
        if (opt.recordUndo !== false) {
            pushUndo({
                label: `move producer ${moved.id}`,
                undo: () => { moveProducer(dst, fromIdx, { recordUndo: false }); },
                redo: () => { moveProducer(fromIdx, dst, { recordUndo: false }); },
            });
        }
        notify({ moved: true });
        return true;
    }

    async function duplicateProducer(slotId) {
        const src = getSlot(slotId);
        if (!src) return null;
        const snap = serializeSlot(src);
        const newId = makeUniqueId(`${src.id}_copy`);
        snap.params.id = newId;
        const idx = mSlots.indexOf(src);
        if (!mRegistry.isLoaded(src.typeId)) {
            await mRegistry.load(src.typeId, { onStatus: options.onStatus });
        }
        const copy = restoreSlotFromSnapshot(snap, idx + 1);
        if (copy) {
            pushUndo({
                label: `duplicate producer ${src.id}`,
                undo: () => { removeProducer(copy.id, { recordUndo: false }); },
                redo: () => { restoreSlotFromSnapshot(snap, idx + 1); },
            });
        }
        return copy;
    }

    function setSlotEnabled(slotId, enabled, opt = {}) {
        const slot = getSlot(slotId);
        if (!slot) return false;
        const next = !!enabled;
        if (slot.enabled === next) return false;
        const prev = slot.enabled;
        slot.enabled = next;
        if (opt.recordUndo !== false) {
            pushUndo({
                label: `${next ? 'show' : 'hide'} ${slot.id}`,
                undo: () => setSlotEnabled(slotId, prev, { recordUndo: false }),
                redo: () => setSlotEnabled(slotId, next, { recordUndo: false }),
            });
        }
        notify({ slotEnabled: slotId });
        mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
        return true;
    }

    function setSlotRunning(slotId, running, opt = {}) {
        const slot = getSlot(slotId);
        if (!slot) return false;
        const next = !!running;
        if (slot.running === next) return false;
        const prev = slot.running;
        slot.running = next;
        slot.instance?.setRunning?.(next);
        if (opt.recordUndo !== false) {
            pushUndo({
                label: `${next ? 'resume' : 'pause'} ${slot.id}`,
                undo: () => setSlotRunning(slotId, prev, { recordUndo: false }),
                redo: () => setSlotRunning(slotId, next, { recordUndo: false }),
            });
        }
        notify({ slotRunning: slotId });
        return true;
    }

    function setSlotTransformMode(slotId, mode, opt = {}) {
        const slot = getSlot(slotId);
        if (!slot) return false;
        const next = mode === 'own' ? 'own' : 'shared';
        if (slot.transformMode === next) return false;
        const prev = slot.transformMode;
        if (next === 'own') {
            slot.patternTransform = getSharedPose();
        }
        slot.transformMode = next;
        syncSlotGroup(slot);
        if (opt.recordUndo !== false) {
            pushUndo({
                label: `${slot.id} pose: ${next}`,
                undo: () => setSlotTransformMode(slotId, prev, { recordUndo: false }),
                redo: () => setSlotTransformMode(slotId, next, { recordUndo: false }),
            });
        }
        notify({ slotTransform: slotId });
        mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
        return true;
    }

    function updateSlotPose(slotId, patch) {
        const slot = getSlot(slotId);
        if (!slot || !patch) return false;
        slot.patternTransform = clonePose({ ...slot.patternTransform, ...patch });
        if (slot.transformMode === 'own') {
            syncSlotGroup(slot);
            mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
        }
        return true;
    }

    /** Copy the current scene shared pose into `slotId` and switch it to 'own'. */
    function copySharedToOwn(slotId, opt = {}) {
        const slot = getSlot(slotId);
        if (!slot) return false;
        const prevMode = slot.transformMode;
        const prevPose = clonePose(slot.patternTransform);
        const nextPose = getSharedPose();
        slot.patternTransform = nextPose;
        slot.transformMode = 'own';
        syncSlotGroup(slot);
        if (opt.recordUndo !== false) {
            pushUndo({
                label: `${slot.id}: shared \u2192 own pose`,
                undo: () => {
                    const s = getSlot(slotId);
                    if (!s) return;
                    s.transformMode = prevMode;
                    s.patternTransform = prevPose;
                    syncSlotGroup(s);
                    notify({ slotTransform: slotId });
                    mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
                },
                redo: () => copySharedToOwn(slotId, { recordUndo: false }),
            });
        }
        notify({ slotTransform: slotId });
        mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
        return true;
    }

    /** Apply `slotId`'s effective pose to the scene shared pattern box. */
    function applyOwnToShared(slotId, opt = {}) {
        const slot = getSlot(slotId);
        if (!slot || typeof options.setSharedPose !== 'function') return false;
        const prevShared = getSharedPose();
        const nextShared = clonePose(getEffectivePose(slot));
        options.setSharedPose(nextShared);
        onSharedPoseChanged();
        if (opt.recordUndo !== false) {
            pushUndo({
                label: `${slot.id}: own \u2192 shared pose`,
                undo: () => {
                    options.setSharedPose(prevShared);
                    onSharedPoseChanged();
                    notify({ slotTransform: slotId });
                    mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
                },
                redo: () => {
                    options.setSharedPose(nextShared);
                    onSharedPoseChanged();
                    notify({ slotTransform: slotId });
                    mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
                },
            });
        }
        notify({ slotTransform: slotId });
        mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
        return true;
    }

    /** Copy another slot's effective pose onto `slotId` (switching it to 'own'). */
    function matchSlotPose(slotId, sourceSlotId, opt = {}) {
        const slot = getSlot(slotId);
        const src = getSlot(sourceSlotId);
        if (!slot || !src || slot === src) return false;
        const prevMode = slot.transformMode;
        const prevPose = clonePose(slot.patternTransform);
        const nextPose = clonePose(getEffectivePose(src));
        slot.patternTransform = nextPose;
        slot.transformMode = 'own';
        syncSlotGroup(slot);
        if (opt.recordUndo !== false) {
            pushUndo({
                label: `${slot.id}: match pose of ${src.id}`,
                undo: () => {
                    const s = getSlot(slotId);
                    if (!s) return;
                    s.transformMode = prevMode;
                    s.patternTransform = prevPose;
                    syncSlotGroup(s);
                    notify({ slotTransform: slotId });
                    mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
                },
                redo: () => matchSlotPose(slotId, sourceSlotId, { recordUndo: false }),
            });
        }
        notify({ slotTransform: slotId });
        mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
        return true;
    }

    /** Reset `slotId`'s pose (own pose if 'own', else shared scene pose) to DEFAULT_POSE. */
    function resetSlotPose(slotId, opt = {}) {
        const slot = getSlot(slotId);
        if (!slot) return false;
        const resetPose = clonePose(DEFAULT_POSE);
        if (slot.transformMode === 'own') {
            const prevPose = clonePose(slot.patternTransform);
            slot.patternTransform = resetPose;
            syncSlotGroup(slot);
            if (opt.recordUndo !== false) {
                pushUndo({
                    label: `${slot.id}: reset pose`,
                    undo: () => {
                        const s = getSlot(slotId);
                        if (!s) return;
                        s.patternTransform = prevPose;
                        syncSlotGroup(s);
                        notify({ slotTransform: slotId });
                        mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
                    },
                    redo: () => resetSlotPose(slotId, { recordUndo: false }),
                });
            }
        } else if (typeof options.setSharedPose === 'function') {
            const prevShared = getSharedPose();
            options.setSharedPose(resetPose);
            onSharedPoseChanged();
            if (opt.recordUndo !== false) {
                pushUndo({
                    label: 'reset shared pattern box',
                    undo: () => {
                        options.setSharedPose(prevShared);
                        onSharedPoseChanged();
                        notify({ slotTransform: slotId });
                        mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
                    },
                    redo: () => {
                        options.setSharedPose(resetPose);
                        onSharedPoseChanged();
                        notify({ slotTransform: slotId });
                        mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
                    },
                });
            }
        } else {
            return false;
        }
        notify({ slotTransform: slotId });
        mEventBus.dispatchEvent({ type: 'imageChanged', slotId, target: myself });
        return true;
    }

    /** Batch-update enabled flags across slots in one atomic Undo step (used by Solo). */
    function setEnabledStates(stateMap, label = 'solo producer', opt = {}) {
        if (!stateMap || !stateMap.size) return false;
        const prev = new Map();
        for (const s of mSlots) {
            if (stateMap.has(s.id)) {
                prev.set(s.id, s.enabled);
                s.enabled = !!stateMap.get(s.id);
            }
        }
        if (opt.recordUndo !== false) {
            const next = new Map([...stateMap.entries()].map(([k, v]) => [k, !!v]));
            pushUndo({
                label,
                undo: () => setEnabledStates(prev, label, { recordUndo: false }),
                redo: () => setEnabledStates(next, label, { recordUndo: false }),
            });
        }
        notify({ slotEnabledBatch: true });
        mEventBus.dispatchEvent({ type: 'imageChanged', target: myself });
        return true;
    }

    // ── Async preloading before synchronous setParamValues() ─────────────────

    let mPendingLegacyTypeId = null;

    function extractSlotList(jsonObj) {
        const pat = jsonObj?.params?.pattern;
        if (!pat || typeof pat !== 'object') return null;
        if (pat.producers) {
            const raw = pat.producers;
            const list = raw?.params?.children ?? raw?.children ?? (Array.isArray(raw) ? raw : null);
            if (Array.isArray(list)) return { kind: 'multi', list, activeId: pat.activeProducerId || null };
        }
        if (pat.patternParams !== undefined) {
            return { kind: 'legacy', entry: pat.patternParams };
        }
        return null;
    }

    async function ensureProducersLoaded(jsonObj) {
        mPendingLegacyTypeId = null;
        let extracted = extractSlotList(jsonObj);
        if (!extracted) {
            const appTypeId = mRegistry.inferTypeIdFromAppInfo?.(jsonObj?.appInfo);
            if (!appTypeId || !mRegistry.getDescriptor(appTypeId)) return;
            jsonObj.params = jsonObj.params || {};
            jsonObj.params.pattern = jsonObj.params.pattern || {};
            if (jsonObj.params.pattern.patternParams === undefined) {
                jsonObj.params.pattern.patternParams = {};
            }
            extracted = { kind: 'legacy', entry: jsonObj.params.pattern.patternParams };
        }

        if (extracted.kind === 'legacy') {
            const typeId = mRegistry.inferTypeId(extracted.entry, mDefaultTypeId, { appInfo: jsonObj.appInfo });
            if (typeId && mRegistry.getDescriptor(typeId) && !mRegistry.isLoaded(typeId)) {
                await mRegistry.load(typeId, { onStatus: options.onStatus });
            }
            if (typeId && mRegistry.isLoaded(typeId)) {
                mRegistry.upgradeData(typeId, jsonObj);
            }
            if (typeId && mRegistry.getDescriptor(typeId)) {
                mPendingLegacyTypeId = typeId;
            }
            return;
        }

        const typeIds = [];
        for (const item of extracted.list) {
            const typeId = mRegistry.inferTypeId(item, mDefaultTypeId);
            if (typeId && mRegistry.getDescriptor(typeId) && !mRegistry.isLoaded(typeId)) {
                typeIds.push(typeId);
            }
        }
        if (typeIds.length > 0) {
            await mRegistry.loadMany(typeIds, { onStatus: options.onStatus });
        }

        // Run per-producer legacy upgradeData() against a synthetic single-pattern wrapper
        for (const item of extracted.list) {
            const p = item?.params || item;
            if (!p || !p.producer) continue;
            const typeId = mRegistry.inferTypeId(item, mDefaultTypeId);
            if (!typeId || !mRegistry.isLoaded(typeId)) continue;
            const synthDoc = {
                appInfo: jsonObj.appInfo,
                params: {
                    ...jsonObj.params,
                    pattern: { patternParams: p.producer },
                },
            };
            mRegistry.upgradeData(typeId, synthDoc);
            if (synthDoc.params?.pattern?.patternParams) {
                p.producer = synthDoc.params.pattern.patternParams;
            }
        }
    }

    // ── Serialization (compatible with legacy patternParams) ─────────────────

    function shouldSerializeMulti() {
        if (mAlwaysSerializeMulti) return true;
        if (mSlots.length !== 1) return true;
        const s = mSlots[0];
        return s.transformMode === 'own' || !s.enabled || !s.running || !!s.instance?.isMissing;
    }

    function serializeSlotById(slotId) {
        const slot = getSlot(slotId);
        return slot ? serializeSlot(slot) : null;
    }

    /**
     * Hydrate and append serialized ProducerSlot specs (used by DocumentImport).
     * Assumes required producer modules have already been loaded into mRegistry.
     * Does NOT auto-create default visualization layers (the import plan handles layers).
     */
    function importSlots(slotSpecs, opt = {}) {
        const list = Array.isArray(slotSpecs) ? slotSpecs : [];
        if (!list.length) return { slots: [], idMap: new Map() };

        const idMap = new Map();
        const added = [];
        const insertBase = (typeof opt.index === 'number')
            ? Math.max(0, Math.min(opt.index, mSlots.length))
            : mSlots.length;

        mLoading++;
        try {
            for (let i = 0; i < list.length; i++) {
                const entry = list[i];
                const ep = entry?.className === 'ProducerSlot' ? (entry.params || {}) : (entry || {});
                const typeId = mRegistry.inferTypeId(entry, mDefaultTypeId) || mDefaultTypeId;
                const wantedRaw = ep.id || mRegistry.getDescriptor(typeId)?.shortId || typeId;
                const slotId = opt.preserveIds && !mSlots.some(s => s.id === wantedRaw)
                    ? String(wantedRaw)
                    : makeUniqueId(wantedRaw);
                if (wantedRaw && wantedRaw !== slotId) idMap.set(wantedRaw, slotId);
                else if (wantedRaw) idMap.set(wantedRaw, slotId);

                const adapter = mRegistry.getLoaded(typeId);
                const rawInst = adapter
                    ? adapter.create(opt.createOptions || {})
                    : createMissingProducerStub({
                        id:      slotId,
                        typeId,
                        reason:  `Producer module "${typeId}" is not loaded`,
                        rawData: ep.producer ?? ep,
                    });

                const slot = buildSlot({
                    id:               slotId,
                    typeId,
                    label:            adapter?.label || mRegistry.getDescriptor(typeId)?.label || typeId,
                    rawInstance:      rawInst,
                    enabled:          ep.enabled !== false,
                    running:          ep.running !== false,
                    transformMode:    ep.transformMode === 'own' ? 'own' : 'shared',
                    patternTransform: ep.patternTransform ? clonePose(ep.patternTransform) : getSharedPose(),
                    defaultLayer:     adapter?.defaultLayer || mRegistry.getDescriptor(typeId)?.defaultLayer || null,
                });

                const at = Math.max(0, Math.min(insertBase + i, mSlots.length));
                mSlots.splice(at, 0, slot);

                if (ep.producer && !slot.instance.isMissing) {
                    const prodVal = ep.producer.params ?? ep.producer;
                    own(() => slot.instance.setParamsMap?.(prodVal, true));
                }
                if (mGLCtx) syncSlotGroup(slot);
                added.push(slot);
            }

            if (opt.makeActive !== false && added.length > 0) {
                setActiveSlot(added[added.length - 1].id, { silent: true });
            }
            if (opt.recordUndo !== false && added.length > 0) {
                const snaps = added.map(serializeSlot);
                const ids = added.map(s => s.id);
                pushUndo({
                    label: `import ${ids.length} producer${ids.length > 1 ? 's' : ''}`,
                    undo: () => { for (const id of ids) removeProducer(id, { recordUndo: false }); },
                    redo: () => { importSlots(snaps, { preserveIds: true, makeActive: true, recordUndo: false }); },
                });
            }
            notify({ added: added.map(s => s.id), imported: true });
            if (opt.makeActive !== false && added.length > 0) {
                const active = getActiveSlot();
                options.onActiveChanged?.(active, null);
                mEventBus.dispatchEvent({ type: 'activeProducerChanged', slot: active, prev: null, target: myself });
            }
            mEventBus.dispatchEvent({ type: 'fieldsChanged', imported: true, target: myself });
            mEventBus.dispatchEvent({ type: 'imageChanged', target: myself });
        } finally {
            mLoading--;
        }
        return { slots: added, idMap };
    }

    /** Set running state for every animated slot (Pause all / Resume all). */
    function setAllRunning(running, opt = {}) {
        const next = !!running;
        const animSlots = mSlots.filter(s => s.instance?.canAnimate && s.running !== next);
        if (!animSlots.length) return false;
        const prevMap = new Map(animSlots.map(s => [s.id, s.running]));
        for (const s of animSlots) {
            s.running = next;
            s.instance?.setRunning?.(next);
        }
        if (opt.recordUndo !== false) {
            pushUndo({
                label: next ? 'resume all producers' : 'pause all producers',
                undo: () => {
                    for (const [id, r] of prevMap.entries()) {
                        setSlotRunning(id, r, { recordUndo: false });
                    }
                },
                redo: () => {
                    for (const id of prevMap.keys()) {
                        setSlotRunning(id, next, { recordUndo: false });
                    }
                },
            });
        }
        notify({ slotRunningAll: next });
        return true;
    }

    /** Read lightweight runtime stats (gridSize, stepsPerFrame) for ProducerPanel diagnostics. */
    function getSlotStats(slotId) {
        const slot = getSlot(slotId);
        if (!slot || !slot.instance || slot.instance.isMissing) return null;
        try {
            const p = slot.instance.getParams?.();
            if (!p || typeof p !== 'object') return null;
            const gridSize = p.gridSize?.getValue?.();
            const stepsPerFrame = p.stepsPerFrame?.getValue?.();
            const out = {};
            if (Number.isFinite(gridSize)) out.gridSize = gridSize;
            if (Number.isFinite(stepsPerFrame)) out.stepsPerFrame = stepsPerFrame;
            return Object.keys(out).length ? out : null;
        } catch (_) {
            return null;
        }
    }

    function getSerializedPattern(sharedPoseObj) {
        const pose = clonePose(sharedPoseObj || getSharedPose());
        if (!shouldSerializeMulti() && mSlots.length === 1) {
            const s = mSlots[0];
            const raw = s.instance?.getParams?.() || {};
            const cls = s.instance?.getClassName?.() || '';
            const val = getParamValues(raw);
            return {
                patternParams:    cls ? { className: cls, params: val } : val,
                patternTransform: pose,
            };
        }
        return {
            activeProducerId: mActiveId,
            patternTransform: pose,
            producers: {
                className: 'ObjArray',
                params: {
                    id:       'producers',
                    children: mSlots.map(serializeSlot),
                },
            },
        };
    }

    function applyProducersValue(val, initialize = false, opt = {}) {
        if (!val) return;
        const list = val?.params?.children ?? val?.children ?? (Array.isArray(val) ? val : null);
        if (!Array.isArray(list)) return;

        mLoading++;
        try {
            const oldById = new Map(mSlots.map(s => [s.id, s]));
            const nextSlots = [];

            for (let i = 0; i < list.length; i++) {
                const entry = list[i];
                const ep = entry?.className === 'ProducerSlot' ? (entry.params || {}) : (entry || {});
                const typeId = mRegistry.inferTypeId(entry, mDefaultTypeId) || mDefaultTypeId;
                const wantedId = makeUniqueIdInList(ep.id || mRegistry.getDescriptor(typeId)?.shortId || typeId, nextSlots);
                const existing = oldById.get(wantedId);

                let slot;
                if (existing && existing.typeId === typeId && !existing.instance?.isMissing) {
                    oldById.delete(wantedId);
                    slot = existing;
                    slot.enabled = ep.enabled !== false;
                    slot.running = ep.running !== false;
                    slot.transformMode = ep.transformMode === 'own' ? 'own' : 'shared';
                    if (ep.patternTransform) slot.patternTransform = clonePose(ep.patternTransform);
                } else {
                    const adapter = mRegistry.getLoaded(typeId);
                    const rawInst = adapter
                        ? adapter.create()
                        : createMissingProducerStub({
                            id:      wantedId,
                            typeId,
                            reason:  `Producer module "${typeId}" is not loaded`,
                            rawData: ep.producer ?? ep,
                        });
                    slot = buildSlot({
                        id:               wantedId,
                        typeId,
                        label:            adapter?.label || mRegistry.getDescriptor(typeId)?.label || typeId,
                        rawInstance:      rawInst,
                        enabled:          ep.enabled !== false,
                        running:          ep.running !== false,
                        transformMode:    ep.transformMode === 'own' ? 'own' : 'shared',
                        patternTransform: ep.patternTransform ? clonePose(ep.patternTransform) : getSharedPose(),
                        defaultLayer:     adapter?.defaultLayer || mRegistry.getDescriptor(typeId)?.defaultLayer || null,
                    });
                }

                if (ep.producer && !slot.instance.isMissing) {
                    const prodVal = ep.producer.params ?? ep.producer;
                    own(() => slot.instance.setParamsMap?.(prodVal, initialize));
                }
                if (mGLCtx) syncSlotGroup(slot);
                nextSlots.push(slot);
            }

            // Dispose any leftover old slots not reused
            for (const leftover of oldById.values()) {
                disposeSlot(leftover);
            }

            mSlots = nextSlots;
            if (opt.activeId && mSlots.some(s => s.id === opt.activeId)) {
                mActiveId = opt.activeId;
            } else if (!mSlots.some(s => s.id === mActiveId)) {
                mActiveId = mSlots[0]?.id || null;
            }
            if (initialize) mUndoStack.clear();
            own(() => notify({ load: !!initialize }));
            options.onActiveChanged?.(getActiveSlot(), null);
        } finally {
            mLoading--;
        }
    }

    function applyLegacyPatternParams(val, initialize = false) {
        if (!val) return;
        const pending = mPendingLegacyTypeId;
        mPendingLegacyTypeId = null;
        const typeId = mRegistry.inferTypeId(val, pending || mDefaultTypeId) || pending || mDefaultTypeId;
        const active = mSlots.length === 1 ? mSlots[0] : null;
        const adapter = mRegistry.getLoaded(typeId);
        const existingId = active?.id || mRegistry.getDescriptor(typeId)?.shortId || 'main';
        const wrapped = {
            className: 'ProducerSlot',
            params: {
                id:               existingId,
                typeId,
                enabled:          true,
                running:          true,
                transformMode:    'shared',
                patternTransform: getSharedPose(),
                producer:         (val && val.className) ? val : { className: adapter?.label || typeId, params: val },
            },
        };
        applyProducersValue([wrapped], initialize);
    }

    function makeUniqueIdInList(baseRaw, list) {
        const cleanBase = String(baseRaw || 'producer').trim().replace(/[\s+:]/g, '_') || 'producer';
        const base = cleanBase === '-' ? 'producer' : cleanBase;
        const taken = new Set(list.map(s => s.id));
        if (!taken.has(base)) return base;
        let n = 2;
        while (taken.has(`${base}${n}`)) n++;
        return `${base}${n}`;
    }

    // ── Lifecycle, stepping, rendering ───────────────────────────────────────

    function init(glCtx) {
        mGLCtx = glCtx;
        for (const slot of mSlots) {
            initSlotInstance(slot);
        }
    }

    function setGroup(group, meta = null) {
        mGroup = group;
        mGroupMeta = meta;
        for (const slot of mSlots) {
            syncSlotGroup(slot);
        }
    }

    function onSharedPoseChanged() {
        for (const slot of mSlots) {
            if (slot.transformMode === 'shared') syncSlotGroup(slot);
        }
    }

    function setGroupTables(tables) {
        mGroupTables = tables;
        for (const slot of mSlots) {
            slot.instance?.setGroupTables?.(tables);
        }
    }

    function onPresentationChanged(info) {
        for (const slot of mSlots) {
            slot.instance?.onPresentationChanged?.(info);
        }
    }

    function setRunning(running) {
        for (const slot of mSlots) {
            if (slot.enabled && slot.running) {
                slot.instance?.setRunning?.(!!running);
            } else {
                slot.instance?.setRunning?.(false);
            }
        }
    }

    function stepAndRender({ gl, animationTime, timed } = {}) {
        for (const slot of mSlots) {
            if (!slot.enabled || !slot.running || !slot.instance || slot.instance.isMissing) continue;
            const run = () => {
                slot.instance.doStep?.();
                slot.instance.render?.({ gl, animationTime });
            };
            if (timed) timed(`sim:${slot.id}`, run);
            else run();
        }
    }

    function initSimulation(opt = {}) {
        const target = opt.slotId ? getSlot(opt.slotId) : getActiveSlot();
        if (opt.all) {
            for (const s of mSlots) {
                if (s.enabled && !s.instance?.isMissing) s.instance.initSimulation?.();
            }
            return;
        }
        target?.instance?.initSimulation?.();
    }

    function restart(opt = {}) {
        if (opt.all) {
            for (const s of mSlots) {
                if (!s.enabled || s.instance?.isMissing) continue;
                if (s.instance.restart) s.instance.restart();
                else s.instance.initSimulation?.();
            }
            return;
        }
        const target = opt.slotId ? getSlot(opt.slotId) : getActiveSlot();
        if (!target || target.instance?.isMissing) return;
        if (target.instance.restart) target.instance.restart();
        else target.instance.initSimulation?.();
    }

    function singleStep(slotId = null) {
        if (slotId) {
            getSlot(slotId)?.instance?.singleStep?.();
            return;
        }
        const active = getActiveSlot();
        if (active?.instance?.singleStep) {
            active.instance.singleStep();
            return;
        }
        for (const s of mSlots) {
            if (s.enabled && s.running) s.instance?.singleStep?.();
        }
    }

    function setExportScale(scale) {
        for (const slot of mSlots) {
            slot.instance?.setExportScale?.(scale);
        }
    }

    function getRequiredPrograms(ctx = {}) {
        const out = [];
        for (const slot of mSlots) {
            if (!slot.enabled || slot.instance?.isMissing) continue;
            const list = slot.instance.getRequiredPrograms?.(ctx);
            if (Array.isArray(list)) out.push(...list);
        }
        return out;
    }

    /** Per-producer program compilation context for a visualization layer. */
    function buildShaderCtxForSlot(slot, baseCtx = {}) {
        const p = slot?.instance;
        if (!p || p.isMissing) return { ...baseCtx };
        return {
            ...baseCtx,
            hasSprites:             !!p.usesSprites?.(),
            supportsUnfolded:       !!p.supportsUnfolded?.(),
            hasDensityLayers:       !!p.usesDensityLayers?.(),
            hasFluidColorLayers:    !!p.usesFluidColorLayers?.(),
            hasComplexColorLayers:  !!p.usesComplexColorLayers?.(),
            complexColorMode:       p.getComplexColorMode?.() || null,
            activeFieldSpecs:       p.getFieldSpecs?.() || null,
        };
    }

    /** Return combined component tree across all slots (prefixed with `<slotId>:` when multi). */
    function getComponentTree({ qualify = null } = {}) {
        const multi = mSlots.length > 1;
        const useQualify = qualify !== null ? !!qualify : multi;
        if (!multi && !useQualify) {
            const s = mSlots[0];
            return s?.instance?.getComponentTree?.() || null;
        }
        const groups = [];
        for (const s of mSlots) {
            if (!s.instance || s.instance.isMissing) {
                groups.push({ id: s.id, label: `${s.id} (missing)`, kind: 'missing', producerId: s.id, children: [] });
                continue;
            }
            const rawTree = s.instance.getComponentTree?.();
            let children;
            if (Array.isArray(rawTree) && rawTree.length > 0) {
                children = prefixComponentTree(s.id, rawTree, { qualify: true });
            } else {
                const fields = s.instance.getFieldSpecs?.() || [];
                children = fields.map(f => ({
                    id:         `${s.id}:${f.id}`,
                    rawId:      f.id,
                    producerId: s.id,
                    label:      f.label || f.id,
                    kind:       f.kind || 'field',
                    children:   [],
                }));
            }
            groups.push({
                id:         s.id,
                rawId:      s.id,
                producerId: s.id,
                label:      `${s.id} (${s.label})`,
                kind:       'producer',
                selectable: false,
                children,
            });
        }
        return groups;
    }

    function getSelectedIds() {
        const active = getActiveSlot();
        if (!active || !active.instance) return [];
        const ids = active.instance.getSelectedIds?.() || [];
        if (mSlots.length > 1) return ids.map(id => `${active.id}:${id}`);
        return ids;
    }

    function getPatternDataForSlot(slot, renderParams = {}) {
        if (!slot || !slot.enabled || !slot.instance || slot.instance.isMissing) return null;
        const pose = getEffectivePose(slot);
        const pd = slot.instance.getPatternData?.({ ...renderParams, patternTransConfig: pose });
        if (!pd) return null;
        if (pd.__producerId === slot.id) return pd;
        // Attach non-mutating producerId hint so downstream layers know origin
        return Object.assign(Object.create(pd), { __producerId: slot.id });
    }

    /** Create a stable ParamGroup wrapper for SymRenderer's params.pattern.producers. */
    function makeProducersParam() {
        return ParamCustom({
            getValue: () => ({
                className: 'ObjArray',
                params: {
                    id:       'producers',
                    children: mSlots.map(serializeSlot),
                },
            }),
            setValue: (v, initialize) => applyProducersValue(v, initialize),
        });
    }

    function makeLegacyPatternParamsParam() {
        return {
            getValue: () => {
                if (mSlots.length !== 1) return undefined;
                const s = mSlots[0];
                if (s.transformMode === 'own' || !s.enabled || !s.running || s.instance?.isMissing) return undefined;
                const raw = s.instance?.getParams?.() || {};
                const cls = s.instance?.getClassName?.() || '';
                const val = getParamValues(raw);
                return cls ? { className: cls, params: val } : val;
            },
            setValue: (v, initialize) => applyLegacyPatternParams(v, initialize),
            updateDisplay: () => {
                const a = getActiveSlot();
                if (!a?.instance?.getParams) return;
                const p = a.instance.getParams();
                if (p && typeof p.updateDisplay === 'function') p.updateDisplay();
            },
            createUI: () => {},
            serializable: true,
        };
    }

    function dispose() {
        for (const slot of mSlots) {
            disposeSlot(slot);
        }
        mSlots = [];
        mActiveId = null;
        mListeners.clear();
        mUndoFlushers.clear();
    }

    const myself = {
        getClassName:        () => MYNAME,
        getRegistry:         () => mRegistry,
        getSlots:            () => mSlots.slice(),
        getSlotCount:        () => mSlots.length,
        getSlot,
        getActiveSlot,
        getActiveId:         () => mActiveId,
        getActiveProducer:   () => getActiveSlot()?.instance || null,
        setActiveSlot,
        getBusyTypes:        () => [...mBusyTypeIds],
        isLoadingType:       (t) => mBusyTypeIds.has(t),

        addLoadedInstance,
        addProducer,
        importSlots,
        serializeSlotById,
        getSlotStats,
        swapProducerType,
        removeProducer,
        renameProducer,
        moveProducer,
        duplicateProducer,
        setSlotEnabled,
        setEnabledStates,
        setSlotRunning,
        setAllRunning,
        setSlotTransformMode,
        updateSlotPose,
        copySharedToOwn,
        applyOwnToShared,
        matchSlotPose,
        resetSlotPose,
        getEffectivePose,
        getSlotPoseUniforms,

        ensureProducersLoaded,
        getSerializedPattern,
        makeProducersParam,
        makeLegacyPatternParamsParam,
        applyProducersValue,
        applyLegacyPatternParams,

        init,
        dispose,
        setGroup,
        onSharedPoseChanged,
        setGroupTables,
        onPresentationChanged,
        setRunning,
        stepAndRender,
        initSimulation,
        restart,
        singleStep,
        setExportScale,
        getRequiredPrograms,
        buildShaderCtxForSlot,
        getComponentTree,
        getSelectedIds,
        getPatternDataForSlot,

        canAnimate:          () => mSlots.some(s => s.enabled && s.instance?.canAnimate),
        canBend:             () => !!getActiveSlot()?.instance?.canBend?.(),

        // Listeners
        addListener:         (fn) => { mListeners.add(fn); },
        removeListener:      (fn) => { mListeners.delete(fn); },
        addEventListener:    (t, fn) => mEventBus.addEventListener(t, fn),
        removeEventListener: (t, fn) => mEventBus.removeEventListener(t, fn),

        // Scene-level unified UndoStack
        pushUndo,
        undo: () => {
            flushUndo();
            if (mUndoStack.canUndo()) return mUndoStack.undo();
            return getActiveSlot()?.instance?.undo?.() ?? false;
        },
        redo: () => {
            flushUndo();
            if (mUndoStack.canRedo()) return mUndoStack.redo();
            return getActiveSlot()?.instance?.redo?.() ?? false;
        },
        canUndo: () => mUndoStack.canUndo() || !!getActiveSlot()?.instance?.canUndo?.(),
        canRedo: () => mUndoStack.canRedo() || !!getActiveSlot()?.instance?.canRedo?.(),
        undoLabel: () => mUndoStack.undoLabel() || getActiveSlot()?.instance?.undoLabel?.() || '',
        redoLabel: () => mUndoStack.redoLabel() || getActiveSlot()?.instance?.redoLabel?.() || '',
        addUndoFlush: (fn) => { if (typeof fn === 'function') mUndoFlushers.add(fn); },
    };

    return myself;
}
