/**
 * PatternProducer.js
 *
 * Formal contract and compatibility adapter for dynamic pattern producers
 * (simulations, image arrays, vector drawings, chaotic attractors, etc.).
 *
 * Standard events:
 *   - 'imageChanged'
 *   - 'fieldsChanged'      (color-symmetry state, field specs, or component tree changed)
 *   - 'componentRenamed'   ({ from, to })
 *   - 'selectionChanged'   ({ id })
 *   - 'undoChanged'
 *   - 'runChanged'         ({ running })
 */

import {
    EventDispatcher,
    ParamGroup,
    ParamCustom,
} from './modules.js';

export const PRODUCER_EVENTS = Object.freeze([
    'imageChanged',
    'fieldsChanged',
    'componentRenamed',
    'selectionChanged',
    'undoChanged',
    'runChanged',
]);

/**
 * Wrap any legacy or modern pattern instance with safe defaults for optional
 * lifecycle methods without mutating the underlying object's behavior.
 */
export function normalizeProducer(raw, meta = {}) {
    if (!raw || typeof raw !== 'object') {
        throw new Error('normalizeProducer: producer instance is required');
    }
    if (raw.__isNormalizedProducer) return raw;

    const fallbackBus = new EventDispatcher();
    const hasNativeRemove = typeof raw.removeEventListener === 'function';
    const listenerWrappers = new WeakMap();

    return {
        __isNormalizedProducer: true,
        raw,
        get typeId() { return meta.typeId || raw.typeId || ''; },
        getLabel: () => raw.getLabel?.() || meta.label || raw.getName?.() || raw.getClassName?.() || 'Producer',
        getImageLabel: () => raw.getImageLabel?.() || meta.imageLabel || meta.label || null,
        getName: () => raw.getName?.() || raw.getClassName?.() || meta.label || 'Producer',
        getClassName: () => raw.getClassName?.() || raw.getName?.() || 'Producer',
        init: (env) => raw.init?.(env),
        dispose: (gl) => raw.dispose?.(gl),
        setGroup: (g, info) => raw.setGroup?.(g, info),
        setGroupTables: (tables) => raw.setGroupTables?.(tables),
        onPresentationChanged: (info) => raw.onPresentationChanged?.(info),
        getParams: () => raw.getParams?.() || {},
        setParamsMap: (v, init) => raw.setParamsMap?.(v, init),
        getPatternData: (par) => raw.getPatternData?.(par) || null,
        getFieldSpecs: () => {
            if (typeof raw.getFieldSpecs === 'function') return raw.getFieldSpecs();
            const pd = raw.getPatternData?.();
            return (pd && typeof pd.getFields === 'function') ? pd.getFields() : [];
        },
        getComponentTree: () => raw.getComponentTree?.() || null,
        getSelectedIds: () => raw.getSelectedIds?.() || [],
        getImageTransforms: () => raw.getImageTransforms?.() || null,
        getRequiredPrograms: (ctx) => raw.getRequiredPrograms?.(ctx) || [],
        doStep: raw.doStep ? () => raw.doStep() : undefined,
        singleStep: raw.singleStep ? () => raw.singleStep() : undefined,
        render: raw.render ? (opt) => raw.render(opt) : undefined,
        setRunning: (r) => raw.setRunning?.(r),
        initSimulation: raw.initSimulation ? (opt) => raw.initSimulation(opt) : undefined,
        restart: raw.restart ? () => raw.restart() : undefined,
        setExportScale: (s, opt) => raw.setExportScale?.(s, opt),
        getStatusText: () => raw.getStatusText?.() || '',
        get canAnimate() { return !!(raw.canAnimate || raw.doStep); },
        canBend: () => !!(raw.canBend && raw.canBend()),
        usesSprites: () => !!(raw.usesSprites && raw.usesSprites()),
        supportsUnfolded: () => !!(raw.supportsUnfolded && raw.supportsUnfolded()),
        usesDensityLayers: () => !!(raw.usesDensityLayers && raw.usesDensityLayers()),
        usesFluidColorLayers: () => !!(raw.usesFluidColorLayers && raw.usesFluidColorLayers()),
        usesComplexColorLayers: () => !!(raw.usesComplexColorLayers && raw.usesComplexColorLayers()),
        getComplexColorMode: () => raw.getComplexColorMode?.() || null,
        createUITool: raw.createUITool ? (host) => raw.createUITool(host) : undefined,
        createToolUI: raw.createToolUI ? (host) => raw.createToolUI(host) : undefined,
        getToolboxCommands: () => raw.getToolboxCommands?.() || [],
        pushUndo: raw.pushUndo ? (e) => raw.pushUndo(e) : undefined,
        undo: raw.undo ? () => raw.undo() : undefined,
        redo: raw.redo ? () => raw.redo() : undefined,
        canUndo: () => !!(raw.canUndo && raw.canUndo()),
        canRedo: () => !!(raw.canRedo && raw.canRedo()),
        undoLabel: () => raw.undoLabel?.() || '',
        redoLabel: () => raw.redoLabel?.() || '',
        addUndoFlush: (fn) => raw.addUndoFlush?.(fn),
        toolWorldChanged: (H) => raw.toolWorldChanged?.(H),
        addEventListener: (type, fn) => {
            if (typeof raw.addEventListener === 'function') {
                if (hasNativeRemove) {
                    raw.addEventListener(type, fn);
                } else {
                    const wrapped = (e) => { if (!wrapped.__removed) fn(e); };
                    wrapped.__removed = false;
                    let map = listenerWrappers.get(fn);
                    if (!map) { map = new Map(); listenerWrappers.set(fn, map); }
                    map.set(type, wrapped);
                    raw.addEventListener(type, wrapped);
                }
            } else {
                fallbackBus.addEventListener(type, fn);
            }
        },
        removeEventListener: (type, fn) => {
            if (hasNativeRemove) {
                raw.removeEventListener(type, fn);
            } else if (typeof raw.addEventListener === 'function') {
                const map = listenerWrappers.get(fn);
                const wrapped = map?.get(type);
                if (wrapped) {
                    wrapped.__removed = true;
                    map.delete(type);
                }
            } else {
                fallbackBus.removeEventListener(type, fn);
            }
        },
    };
}

/**
 * Inert placeholder producer used when a dynamic module fails to load during
 * document restoration. Preserves raw serialized data so saving never wipes it.
 */
export function createMissingProducerStub({ id = 'missing', typeId = 'unknown', reason = 'Failed to load producer', rawData = null } = {}) {
    const bus = new EventDispatcher();
    let mRaw = rawData;

    const params = ParamGroup({
        name: id,
        params: {
            raw: ParamCustom({
                getValue: () => mRaw,
                setValue: (v) => { mRaw = v; },
            }),
        },
    });

    return {
        isMissing: true,
        typeId,
        reason,
        getClassName: () => 'MissingProducer',
        getName: () => `Missing (${typeId})`,
        getLabel: () => `Missing: ${typeId}`,
        getId: () => id,
        getReason: () => reason,
        getRawData: () => mRaw,
        init: () => {},
        dispose: () => {},
        setGroup: () => {},
        setGroupTables: () => {},
        getParams: () => params,
        setParamsMap: (v) => { mRaw = v; },
        getPatternData: () => null,
        getFieldSpecs: () => [],
        getComponentTree: () => [],
        getSelectedIds: () => [],
        getRequiredPrograms: () => [],
        canAnimate: false,
        canBend: () => false,
        addEventListener: (t, fn) => bus.addEventListener(t, fn),
        removeEventListener: (t, fn) => bus.removeEventListener(t, fn),
    };
}
