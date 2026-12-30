/**
 * ProducersPanel.js
 *
 * Dockable / floating scene Pattern Producers panel for SymmHub.
 * Lets users:
 *   - View and reorder all 0..N pattern producers in the scene
 *   - Toggle visibility (enabled) and independent simulation playback (running)
 *   - Add producers dynamically (lazy import() from PatternProducerRegistry)
 *     via a categorized picker dialog with an explicit "Add default layer" checkbox
 *   - Swap a slot's producer type in place (e.g. Gray-Scott -> Ginzburg-Landau -> Images)
 *   - Rename, duplicate, or remove producers
 *   - Switch a slot's pattern box pose between 'shared' and 'own'
 *   - Inspect the active producer's own panel (PipelinePanel, SymPixPatternPanel, etc.)
 */

import {
    createInternalWindow,
    createLayerList,
    showPopupMenu,
    DatGUI,
    createParamUI,
    ParamChoice,
    ParamFloat,
    ParamBool,
    hasOsFiles,
    extractDroppedFiles,
    readFilesAsImportSource,
    isProducerIndependentLayer,
    downloadExportSnippet,
    copyExportSnippet,
    showWarningBanner,
} from '../modules.js';

const STYLE_ID = 'sym-producers-panel-style';
const CSS = `
.sym-prod-panel { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; overflow: hidden; }
.sym-prod-list-wrap { flex: 0 0 auto; max-height: 44%; min-height: 110px; display: flex; flex-direction: column; border-bottom: 1px solid var(--border-subtle, rgba(128,128,128,0.28)); overflow: hidden; }
.sym-prod-list-wrap .drag-style { position: relative !important; inset: auto !important; width: 100% !important; height: 100% !important; box-shadow: none !important; border: none !important; display: flex !important; flex-direction: column !important; }
.sym-prod-detail { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: auto; }
.sym-prod-pose { flex: 0 0 auto; border-bottom: 1px solid var(--border-subtle, rgba(128,128,128,0.25)); }
.sym-prod-pose .dg.main { width: 100% !important; }
.sym-prod-inspector { flex: 1 1 auto; min-height: 160px; display: flex; flex-direction: column; overflow: auto; }
.sym-prod-inspector .drag-style { position: relative !important; inset: auto !important; width: 100% !important; height: 100% !important; box-shadow: none !important; border: none !important; }
.sym-prod-note { padding: 10px 12px; font-size: 11px; color: var(--text-muted, #8c96a4); line-height: 1.45; }
.sym-prod-error { padding: 10px 12px; font-size: 11px; color: var(--ui-error-color, #d03030); display: flex; flex-direction: column; gap: 6px; }
.sym-prod-status { padding: 4px 8px; font-size: 11px; color: var(--text-muted, #8c96a4); background: var(--bg-subtle, rgba(128,128,128,0.08)); border-bottom: 1px solid var(--border-subtle, rgba(128,128,128,0.2)); }
.sym-prod-bar { flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 4px 6px; border-bottom: 1px solid var(--border-subtle, rgba(128,128,128,0.22)); background: var(--bg-subtle, rgba(128,128,128,0.05)); }
.sym-prod-bar__btn { border: 1px solid var(--border-subtle, rgba(128,128,128,0.35)); background: var(--bg-input, transparent); color: inherit; border-radius: 3px; padding: 2px 7px; font-size: 11px; cursor: pointer; line-height: 1.3; }
.sym-prod-bar__btn:hover:not(:disabled) { background: var(--bg-hover, rgba(128,128,128,0.16)); }
.sym-prod-bar__btn:disabled { opacity: 0.4; cursor: default; }
.sym-prod-bar__info { margin-left: auto; font-size: 10px; color: var(--text-muted, #808a98); }
.sym-prod-panel--drop { outline: 2px dashed var(--accent-color, #0284c7); outline-offset: -2px; background: rgba(2,132,199,0.06); }
.sym-prod-backdrop { position: fixed; inset: 0; z-index: 10050; background: rgba(0, 0, 0, 0.35); display: flex; align-items: center; justify-content: center; padding: 16px; }
.sym-prod-dialog { width: min(460px, 100%); max-height: 80vh; display: flex; flex-direction: column; background: var(--bg-panel, #fff); color: var(--text-primary, #181c22); border: 1px solid var(--border-strong, rgba(128,128,128,0.45)); border-radius: 6px; box-shadow: 0 14px 40px rgba(0,0,0,0.35); overflow: hidden; font: 12px/1.35 system-ui, -apple-system, sans-serif; }
.sym-prod-dialog__hdr { padding: 10px 14px; font-weight: 600; font-size: 13px; border-bottom: 1px solid var(--border-subtle, rgba(128,128,128,0.28)); display: flex; align-items: center; justify-content: space-between; }
.sym-prod-dialog__close { border: none; background: transparent; color: inherit; cursor: pointer; font-size: 16px; line-height: 1; padding: 2px 6px; border-radius: 3px; }
.sym-prod-dialog__close:hover { background: var(--bg-hover, rgba(128,128,128,0.18)); }
.sym-prod-dialog__body { flex: 1 1 auto; overflow: auto; padding: 10px 14px; display: flex; flex-direction: column; gap: 10px; }
.sym-prod-cat { font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted, #808a98); margin-bottom: 4px; font-weight: 600; }
.sym-prod-item { width: 100%; text-align: left; display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; margin-bottom: 4px; border: 1px solid var(--border-subtle, rgba(128,128,128,0.3)); border-radius: 4px; background: var(--bg-input, transparent); color: inherit; cursor: pointer; }
.sym-prod-item:hover { background: var(--bg-hover, rgba(128,128,128,0.12)); border-color: var(--accent-border, #0284c7); }
.sym-prod-item__top { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-weight: 600; }
.sym-prod-item__badge { font-size: 10px; font-weight: 500; padding: 1px 6px; border-radius: 999px; background: rgba(2,132,199,0.14); color: var(--accent-color, #0284c7); }
.sym-prod-item__badge--lazy { background: rgba(128,128,128,0.14); color: var(--text-muted, #6f7782); }
.sym-prod-item__desc { font-size: 11px; color: var(--text-muted, #6f7782); }
.sym-prod-dialog__ftr { padding: 10px 14px; border-top: 1px solid var(--border-subtle, rgba(128,128,128,0.28)); display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12px; }
.sym-prod-dialog__chk { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; }
`;

const RUN_TOGGLE = {
    key:      'running',
    on:       '<svg viewBox="0 0 24 24"><path d="M7 5 L19 12 L7 19 Z" fill="currentColor"/></svg>',
    off:      '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1" fill="var(--text-muted, #a0a0a0)"/><rect x="14" y="5" width="4" height="14" rx="1" fill="var(--text-muted, #a0a0a0)"/></svg>',
    titleOn:  'running with master Play (click to pause this producer)',
    titleOff: 'paused independently (click to resume this producer)',
};

function ensureStyle() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
}

/**
 * Modal categorized picker dialog for adding or swapping a pattern producer.
 * Includes an explicit checkbox for "Add default visualization layer".
 */
function openProducerPickerDialog({ registry, mode = 'add', slotLabel = '', defaultCreateLayer = true, onPick }) {
    if (typeof document === 'undefined') return;
    ensureStyle();

    const backdrop = document.createElement('div');
    backdrop.className = 'sym-prod-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');

    const dialog = document.createElement('div');
    dialog.className = 'sym-prod-dialog';

    const hdr = document.createElement('div');
    hdr.className = 'sym-prod-dialog__hdr';
    const titleEl = document.createElement('span');
    titleEl.textContent = mode === 'swap'
        ? `Swap "${slotLabel}" to\u2026`
        : 'Add Pattern Producer';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'sym-prod-dialog__close';
    closeBtn.textContent = '\u00D7';
    closeBtn.setAttribute('aria-label', 'Close');
    hdr.append(titleEl, closeBtn);

    const body = document.createElement('div');
    body.className = 'sym-prod-dialog__body';

    const ftr = document.createElement('div');
    ftr.className = 'sym-prod-dialog__ftr';
    const chkLabel = document.createElement('label');
    chkLabel.className = 'sym-prod-dialog__chk';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = !!defaultCreateLayer;
    const chkText = document.createElement('span');
    chkText.textContent = mode === 'swap'
        ? 'Also add default visualization layer'
        : 'Add default visualization layer';
    chkLabel.append(chk, chkText);
    ftr.appendChild(chkLabel);

    const close = () => {
        window.removeEventListener('keydown', onKey);
        backdrop.remove();
    };
    const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(); }
    };
    closeBtn.addEventListener('click', close);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
    window.addEventListener('keydown', onKey);

    for (const group of registry.getCategories()) {
        const sec = document.createElement('div');
        const cat = document.createElement('div');
        cat.className = 'sym-prod-cat';
        cat.textContent = group.category;
        sec.appendChild(cat);

        for (const desc of group.items) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'sym-prod-item';

            const top = document.createElement('div');
            top.className = 'sym-prod-item__top';
            const name = document.createElement('span');
            name.textContent = desc.label;
            const badge = document.createElement('span');
            const loaded = registry.isLoaded(desc.id);
            badge.className = 'sym-prod-item__badge' + (loaded ? '' : ' sym-prod-item__badge--lazy');
            badge.textContent = loaded ? 'loaded' : 'load on demand';
            top.append(name, badge);
            btn.appendChild(top);

            if (desc.description) {
                const d = document.createElement('div');
                d.className = 'sym-prod-item__desc';
                d.textContent = desc.description;
                btn.appendChild(d);
            }

            btn.addEventListener('click', () => {
                const createLayer = chk.checked;
                close();
                onPick?.(desc.id, { createLayer });
            });
            sec.appendChild(btn);
        }
        body.appendChild(sec);
    }

    dialog.append(hdr, body, ftr);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);
}

/**
 * Create a slot-scoped host proxy so existing producer inspector factories
 * (PipelinePanel, SymPixPatternPanel, etc.) work unmodified inside ProducersPanel.
 */
function makeSlotHost(host, pm, slot) {
    const baseParams = host.getParams ? host.getParams() : {};
    const poseObj = {
        get centerX()   { return pm.getEffectivePose(slot).centerX; },
        set centerX(v)  { pm.updateSlotPose(slot.id, { centerX: v }); },
        get centerY()   { return pm.getEffectivePose(slot).centerY; },
        set centerY(v)  { pm.updateSlotPose(slot.id, { centerY: v }); },
        get scale()     { return pm.getEffectivePose(slot).scale; },
        set scale(v)    { pm.updateSlotPose(slot.id, { scale: v }); },
        get angle()     { return pm.getEffectivePose(slot).angle; },
        set angle(v)    { pm.updateSlotPose(slot.id, { angle: v }); },
        get bendX()     { return pm.getEffectivePose(slot).bendX; },
        set bendX(v)    { pm.updateSlotPose(slot.id, { bendX: v }); },
        get bendY()     { return pm.getEffectivePose(slot).bendY; },
        set bendY(v)    { pm.updateSlotPose(slot.id, { bendY: v }); },
        get pivotX()    { return pm.getEffectivePose(slot).pivotX; },
        set pivotX(v)   { pm.updateSlotPose(slot.id, { pivotX: v }); },
        get pivotY()    { return pm.getEffectivePose(slot).pivotY; },
        set pivotY(v)   { pm.updateSlotPose(slot.id, { pivotY: v }); },
        get geometric() { return pm.getEffectivePose(slot).geometric; },
        set geometric(v){ pm.updateSlotPose(slot.id, { geometric: !!v }); },
    };
    const sharedPT = baseParams.pattern?.patternTransform || null;
    const slotParams = {
        ...baseParams,
        pattern: {
            ...(baseParams.pattern || {}),
            patternParams:    slot.instance?.getParams?.() || {},
            patternTransform: slot.transformMode === 'own'
                ? makePoseParamGroup(poseObj, () => host.scheduleRepaint?.())
                : sharedPT,
        },
    };
    return {
        ...host,
        isSlotHost:       true,
        getPattern:       () => slot.instance?.raw || slot.instance,
        getParams:        () => slotParams,
        initSimulation:   () => pm.initSimulation({ slotId: slot.id }),
        storageKey:       (name) => host.storageKey(`producer_${slot.id}_${name}`),
    };
}

function makePoseParamGroup(obj, onChange) {
    const inc = 0.0001;
    return {
        centerX:   ParamFloat({ obj, key: 'centerX',   min: -10, max: 10,  step: inc, name: 'center X', onChange }),
        centerY:   ParamFloat({ obj, key: 'centerY',   min: -10, max: 10,  step: inc, name: 'center Y', onChange }),
        scale:     ParamFloat({ obj, key: 'scale',     min: 0.0001, max: 100, step: inc, name: 'scale', onChange }),
        angle:     ParamFloat({ obj, key: 'angle',     min: -360, max: 360, step: 0.1, name: 'angle(deg)', onChange }),
        pivotX:    ParamFloat({ obj, key: 'pivotX',    step: inc, name: 'pivot X', onChange }),
        pivotY:    ParamFloat({ obj, key: 'pivotY',    step: inc, name: 'pivot Y', onChange }),
        bendX:     ParamFloat({ obj, key: 'bendX',     min: -100, max: 100, step: inc, name: 'bend X', onChange }),
        bendY:     ParamFloat({ obj, key: 'bendY',     min: -100, max: 100, step: inc, name: 'bend Y', onChange }),
        geometric: ParamBool({  obj, key: 'geometric', name: 'in geometry', onChange }),
        setValue: (patch) => {
            if (!patch) return;
            for (const k of Object.keys(patch)) {
                if (k in obj) obj[k] = patch[k];
            }
            onChange?.();
        },
        updateDisplay: () => {},
    };
}

export function createProducersPanel(host, opt = {}) {
    ensureStyle();
    const pm = host.getPatternManager();
    const registry = host.getProducerRegistry();

    const win = createInternalWindow({
        title:       'producers',
        storageId:   host.storageKey('producers_window'),
        left:        opt.left || 'calc(100% - 340px)',
        top:         opt.top || '80px',
        width:       opt.width || '320px',
        height:      opt.height || '540px',
        canClose:    true,
        canResize:   true,
        startHidden: false,
    });

    const root = document.createElement('div');
    root.className = 'sym-prod-panel';

    const statusBar = document.createElement('div');
    statusBar.className = 'sym-prod-status';
    statusBar.style.display = 'none';
    root.appendChild(statusBar);

    const actionBar = document.createElement('div');
    actionBar.className = 'sym-prod-bar';
    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'sym-prod-bar__btn';
    importBtn.textContent = 'Import\u2026';
    importBtn.title = 'Import producers and/or visualizers from a file or built-in preset';
    importBtn.addEventListener('click', () => host.openImportDialog?.({ initialFocus: 'producers' }));

    const pauseAllBtn = document.createElement('button');
    pauseAllBtn.type = 'button';
    pauseAllBtn.className = 'sym-prod-bar__btn';
    pauseAllBtn.textContent = 'Pause all';
    pauseAllBtn.title = 'Pause all animated producers independently';
    pauseAllBtn.addEventListener('click', () => { pm.setAllRunning?.(false); refresh(); });

    const resumeAllBtn = document.createElement('button');
    resumeAllBtn.type = 'button';
    resumeAllBtn.className = 'sym-prod-bar__btn';
    resumeAllBtn.textContent = 'Resume all';
    resumeAllBtn.title = 'Resume all animated producers';
    resumeAllBtn.addEventListener('click', () => { pm.setAllRunning?.(true); refresh(); });

    const initAllBtn = document.createElement('button');
    initAllBtn.type = 'button';
    initAllBtn.className = 'sym-prod-bar__btn';
    initAllBtn.textContent = 'Init all';
    initAllBtn.title = 'Re-initialize all enabled simulations';
    initAllBtn.addEventListener('click', () => { pm.initSimulation?.({ all: true }); host.scheduleRepaint?.(); });

    const barInfo = document.createElement('span');
    barInfo.className = 'sym-prod-bar__info';
    actionBar.append(importBtn, pauseAllBtn, resumeAllBtn, initAllBtn, barInfo);
    root.appendChild(actionBar);

    // Drag-and-drop JSON (+ optional .bin) directly onto Producers panel to import
    root.addEventListener('dragover', (e) => {
        if (!hasOsFiles(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        root.classList.add('sym-prod-panel--drop');
    });
    root.addEventListener('dragleave', (e) => {
        if (!root.contains(e.relatedTarget)) root.classList.remove('sym-prod-panel--drop');
    });
    root.addEventListener('drop', (e) => {
        if (!hasOsFiles(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        root.classList.remove('sym-prod-panel--drop');
        extractDroppedFiles(e.dataTransfer).then(async (files) => {
            if (!files.length) return;
            try {
                const source = await readFilesAsImportSource(files);
                host.openImportDialog?.({ initialFocus: 'producers', source });
            } catch (err) {
                showWarningBanner(err?.message || String(err), 5000);
            }
        });
    });

    const listWrap = document.createElement('div');
    listWrap.className = 'sym-prod-list-wrap';
    root.appendChild(listWrap);

    const detail = document.createElement('div');
    detail.className = 'sym-prod-detail';
    const poseWrap = document.createElement('div');
    poseWrap.className = 'sym-prod-pose';
    const inspWrap = document.createElement('div');
    inspWrap.className = 'sym-prod-inspector';
    detail.append(poseWrap, inspWrap);
    root.appendChild(detail);

    win.interior.style.padding = '0';
    win.interior.style.overflow = 'hidden';
    win.interior.appendChild(root);

    let mStatusText = '';
    let mErrorText = '';
    let mMountedKey = '';
    let mMountedInspector = null;
    let mMountingInspector = false;
    let mPoseGui = null;
    let mSoloState = null; // { id, prev: Map<slotId, boolean> }

    function toggleSolo(slotId) {
        const slots = pm.getSlots();
        if (!slots.length) return;
        if (mSoloState && mSoloState.id === slotId) {
            pm.setEnabledStates(mSoloState.prev, `unsolo ${slotId}`);
            mSoloState = null;
        } else {
            const prev = new Map(slots.map(s => [s.id, s.enabled]));
            const next = new Map(slots.map(s => [s.id, s.id === slotId]));
            mSoloState = { id: slotId, prev };
            pm.setEnabledStates(next, `solo ${slotId}`);
        }
        refresh();
    }

    function setStatus(msg, err = '') {
        mStatusText = msg || '';
        mErrorText = err || '';
        if (mErrorText) {
            statusBar.textContent = mErrorText;
            statusBar.style.color = 'var(--ui-error-color, #d03030)';
            statusBar.style.display = '';
        } else if (mStatusText) {
            statusBar.textContent = mStatusText;
            statusBar.style.color = 'var(--text-muted, #8c96a4)';
            statusBar.style.display = '';
        } else {
            statusBar.style.display = 'none';
        }
    }

    async function runAdd(typeId, { createLayer }) {
        const desc = registry.getDescriptor(typeId);
        setStatus(`Loading ${desc?.label || typeId}\u2026`);
        try {
            await pm.addProducer(typeId, { createLayer });
            setStatus('');
            refresh();
        } catch (err) {
            console.error('ProducersPanel add error:', err);
            setStatus('', `Failed to load ${desc?.label || typeId}: ${err?.message || err}`);
        }
    }

    async function runSwap(slotId, typeId, { createLayer }) {
        const desc = registry.getDescriptor(typeId);
        setStatus(`Switching "${slotId}" to ${desc?.label || typeId}\u2026`);
        try {
            await pm.swapProducerType(slotId, typeId, { createLayer, preservePose: true });
            setStatus('');
            refresh();
        } catch (err) {
            console.error('ProducersPanel swap error:', err);
            setStatus('', `Failed to load ${desc?.label || typeId}: ${err?.message || err}`);
        }
    }

    function openAddDialog() {
        openProducerPickerDialog({
            registry,
            mode: 'add',
            defaultCreateLayer: true,
            onPick: (typeId, opts) => runAdd(typeId, opts),
        });
    }

    function openSwapDialog(slot) {
        if (!slot) return;
        openProducerPickerDialog({
            registry,
            mode: 'swap',
            slotLabel: slot.id,
            defaultCreateLayer: false,
            onPick: (typeId, opts) => runSwap(slot.id, typeId, opts),
        });
    }

    function linkedLayerCounts(slotId, slotCount) {
        const vis = host.getVisualization?.();
        if (!vis || !vis.getLayers) return { total: 0, enabled: 0 };
        let total = 0;
        let enabled = 0;
        for (const l of vis.getLayers()) {
            if (!l || isProducerIndependentLayer(l.getClassName?.() || '')) continue;
            const srcId = l.getSourceProducerId?.() || '';
            const matches = srcId === slotId || (!srcId && slotCount === 1);
            if (!matches) continue;
            total++;
            if (l.enabled) enabled++;
        }
        return { total, enabled };
    }

    function timingMap() {
        const stats = host.getFrameTimingStats?.();
        if (!stats || !Array.isArray(stats.sections)) return null;
        const map = new Map();
        for (const s of stats.sections) {
            if (s && s.label && s.label.startsWith('sim:')) {
                const ms = s.gpu > 0 ? s.gpu : s.cpu;
                if (Number.isFinite(ms)) map.set(s.label.slice(4), ms);
            }
        }
        return map.size ? map : null;
    }

    function nodes() {
        const activeId = pm.getActiveId();
        const slots = pm.getSlots();
        const tMap = timingMap();
        return slots.map(s => {
            const canAnim = !!s.instance?.canAnimate;
            const tags = [s.instance?.isMissing ? `${s.typeId} (missing)` : s.label];
            if (mSoloState && mSoloState.id === s.id) tags.push('SOLO');
            if (s.transformMode === 'own') tags.push('own');
            const lc = linkedLayerCounts(s.id, slots.length);
            if (s.enabled && !s.instance?.isMissing) {
                if (lc.enabled === 0) tags.push('\u26A0 no layer');
                else tags.push(`${lc.enabled}L`);
            }
            const st = pm.getSlotStats?.(s.id);
            if (st?.gridSize) tags.push(`${st.gridSize}\u00B2`);
            if (tMap && tMap.has(s.id)) tags.push(`${tMap.get(s.id).toFixed(1)}ms`);
            return {
                id:      s.id,
                name:    s.id,
                kind:    tags.join(' \u00B7 '),
                visible: s.enabled,
                active:  s.id === activeId,
                ...(canAnim ? { running: !!s.running } : {}),
            };
        });
    }

    const list = createLayerList({
        title:       'producers',
        storageId:   host.storageKey('producers_list'),
        width:       '100%',
        height:      '100%',
        detail:      false,
        minLayers:   0,
        noun:        'producer',
        eyeTitles:   ['Active (click to disable producer)', 'Disabled (click to enable producer)'],
        getLayers:   nodes,
        toggles:     [RUN_TOGGLE],
        onToggle:    (id, name, val) => { if (name === 'running') pm.setSlotRunning(id, val); },
        onActivate:  (id) => { pm.setActiveSlot(id); refresh(); },
        onSelect:    (id) => { pm.setActiveSlot(id); refresh(); },
        onVisible:   (id, v) => { mSoloState = null; pm.setSlotEnabled(id, v); refresh(); },
        onSolo:      (id) => toggleSolo(id),
        onRename:    (id, nextName) => {
            const res = pm.renameProducer(id, nextName);
            if (!res.ok) return res.error || 'invalid name';
            refresh();
            return null;
        },
        addItems: () => [
            { label: 'Add Producer\u2026', title: 'Dynamically load and add a simulation, image array, or drawing', action: openAddDialog },
            ...(host.openImportDialog ? [
                { label: 'Import from file\u2026', title: 'Import producers and/or layers from a saved .json (+ optional .bin) file', action: () => host.openImportDialog({ initialFocus: 'producers', initialTab: 'file' }) },
                { label: 'Import from presets\u2026', title: 'Browse built-in SymmHub presets and import into this document', action: () => host.openImportDialog({ initialFocus: 'producers', initialTab: 'presets' }) },
                { label: 'Paste JSON snippet\u2026', title: 'Paste exported producer/layer JSON', action: () => host.openImportDialog({ initialFocus: 'producers', showPaste: true }) },
            ] : []),
            { separator: true },
            ...registry.list().map(d => ({
                label:  d.label + (registry.isLoaded(d.id) ? '' : ' (lazy)'),
                title:  d.description || d.label,
                action: () => runAdd(d.id, { createLayer: true }),
            })),
        ],
        addTitle:    'Add a pattern producer (loads dynamically on demand)',
        onAdd:       openAddDialog,
        onDuplicate: (id) => { pm.duplicateProducer(id).then(refresh); },
        onRemove:    (id) => { pm.removeProducer(id); refresh(); },
        onMove:      (from, to) => { pm.moveProducer(from, to); refresh(); },
        layerMenu:   (id, at) => {
            const slot = pm.getSlot(id);
            if (!slot) return [];
            const desc = registry.getDescriptor(slot.typeId);
            const others = pm.getSlots().filter(s => s.id !== id);
            const isSoloed = !!(mSoloState && mSoloState.id === id);
            return [
                {
                    label: isSoloed ? 'Unsolo (restore visibility)' : 'Solo (Alt+click eye)',
                    title: isSoloed ? 'Restore previous enabled states for all producers' : 'Hide all other producers to isolate this one',
                    action: () => toggleSolo(id),
                },
                { label: 'Swap type\u2026', title: 'Replace this producer with another type in place', action: () => openSwapDialog(slot) },
                {
                    label: 'Pattern box: Shared \u2192 Own',
                    title: 'Copy the scene shared pattern box into this producer as its own pose',
                    action: () => { pm.copySharedToOwn(id); refresh(); },
                },
                {
                    label: 'Pattern box: Apply \u2192 Shared',
                    title: 'Apply this producer pose to the scene shared pattern box',
                    action: () => { pm.applyOwnToShared(id); refresh(); },
                },
                ...(others.length ? [{
                    label: 'Match pose of\u2026',
                    title: 'Copy another producer pose into this slot as own',
                    action: () => showPopupMenu({
                        ...(at || { x: 200, y: 200 }),
                        title: `Match pose for ${id}`,
                        items: others.map(o => ({
                            label: `${o.id} (${o.transformMode})`,
                            action: () => { pm.matchSlotPose(id, o.id); refresh(); },
                        })),
                    }),
                }] : []),
                {
                    label: 'Reset pattern box',
                    title: 'Reset this producer pattern box (or shared box if shared) to default',
                    action: () => { pm.resetSlotPose(id); refresh(); },
                },
                {
                    label: 'Add default layer',
                    disabled: !(slot.defaultLayer || desc?.defaultLayer),
                    action: () => {
                        const spec = slot.defaultLayer || desc?.defaultLayer;
                        if (!spec) return;
                        const vis = host.getVisualization?.();
                        if (vis?.addLayer) {
                            vis.addLayer(spec.cls, {
                                baseName: `${slot.id}_${spec.baseName || 'layer'}`,
                                config: { ...(spec.config || {}), sourceProducer: slot.id },
                            });
                            host.scheduleRepaint?.();
                        }
                    },
                },
                ...(host.buildExportSnippet ? [
                    { separator: true },
                    {
                        label: 'Export producer (.json)\u2026',
                        title: 'Download this producer slot as a reusable snippet JSON (+ .bin if needed)',
                        action: () => downloadExportSnippet(host.buildExportSnippet({ name: slot.id, slotIds: [slot.id], includeLinkedLayers: false })),
                    },
                    {
                        label: 'Export producer + linked layers\u2026',
                        title: 'Download this producer together with all layers targeting it',
                        action: () => downloadExportSnippet(host.buildExportSnippet({ name: `${slot.id}_bundle`, slotIds: [slot.id], includeLinkedLayers: true })),
                    },
                    {
                        label: 'Copy producer JSON',
                        title: 'Copy this producer JSON snippet to the clipboard',
                        action: () => copyExportSnippet(host.buildExportSnippet({ name: slot.id, slotIds: [slot.id], includeLinkedLayers: false, withBinary: false })),
                    },
                ] : []),
            ];
        },
    });
    // Mount the LayerList interior directly into our wrapper (hide its outer floating shell)
    if (list.window.wnd) list.window.wnd.style.display = 'none';
    if (list.window.interior) {
        list.window.interior.style.position = 'static';
        list.window.interior.style.inset = 'auto';
        list.window.interior.style.width = '100%';
        list.window.interior.style.height = '100%';
        listWrap.appendChild(list.window.interior);
    }

    function renderPoseControls(slot) {
        if (mPoseGui) {
            try { mPoseGui.destroy?.(); } catch (_) { /* ignore */ }
            mPoseGui = null;
        }
        poseWrap.textContent = '';
        if (!slot) return;

        const gui = new DatGUI({ autoPlace: false, width: '100%' });
        mPoseGui = gui;
        const modeObj = {
            get mode() { return slot.transformMode; },
            set mode(v) {
                pm.setSlotTransformMode(slot.id, v);
                renderPoseControls(slot);
                host.scheduleRepaint?.();
            },
        };
        const poseParams = {
            poseMode: ParamChoice({
                obj: modeObj,
                key: 'mode',
                name: 'pattern box',
                choice: ['shared', 'own'],
                tooltip: 'shared: uses scene pattern box; own: independent center/scale/angle/bend for this producer',
            }),
        };
        if (slot.transformMode === 'own') {
            const pObj = {
                get centerX() { return pm.getEffectivePose(slot).centerX; },
                set centerX(v) { pm.updateSlotPose(slot.id, { centerX: v }); },
                get centerY() { return pm.getEffectivePose(slot).centerY; },
                set centerY(v) { pm.updateSlotPose(slot.id, { centerY: v }); },
                get scale()   { return pm.getEffectivePose(slot).scale; },
                set scale(v)  { pm.updateSlotPose(slot.id, { scale: v }); },
                get angle()   { return pm.getEffectivePose(slot).angle; },
                set angle(v)  { pm.updateSlotPose(slot.id, { angle: v }); },
                get bendX()   { return pm.getEffectivePose(slot).bendX; },
                set bendX(v)  { pm.updateSlotPose(slot.id, { bendX: v }); },
                get bendY()   { return pm.getEffectivePose(slot).bendY; },
                set bendY(v)  { pm.updateSlotPose(slot.id, { bendY: v }); },
            };
            poseParams.centerX = ParamFloat({ obj: pObj, key: 'centerX', min: -10, max: 10, step: 0.001, name: 'center X' });
            poseParams.centerY = ParamFloat({ obj: pObj, key: 'centerY', min: -10, max: 10, step: 0.001, name: 'center Y' });
            poseParams.scale   = ParamFloat({ obj: pObj, key: 'scale',   min: 0.001, max: 20, step: 0.001, name: 'scale' });
            poseParams.angle   = ParamFloat({ obj: pObj, key: 'angle',   min: -360, max: 360, step: 0.5, name: 'angle\u00B0' });
            if (slot.instance?.canBend?.()) {
                poseParams.bendX = ParamFloat({ obj: pObj, key: 'bendX', min: -5, max: 5, step: 0.001, name: 'bend X' });
                poseParams.bendY = ParamFloat({ obj: pObj, key: 'bendY', min: -5, max: 5, step: 0.001, name: 'bend Y' });
            }
        }
        createParamUI(gui, poseParams);
        poseWrap.appendChild(gui.domElement);

        const poseBtns = document.createElement('div');
        poseBtns.className = 'sym-prod-bar';
        poseBtns.style.borderBottom = 'none';
        const mkPoseBtn = (text, title, onClick) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'sym-prod-bar__btn';
            b.textContent = text;
            b.title = title;
            b.addEventListener('click', onClick);
            return b;
        };
        poseBtns.append(
            mkPoseBtn('Shared\u2192Own', 'Copy scene shared pattern box to this producer as own', () => {
                pm.copySharedToOwn(slot.id);
                mLastPoseKey = '';
                refresh();
            }),
            mkPoseBtn('Own\u2192Shared', 'Apply this producer pose to the scene shared pattern box', () => {
                pm.applyOwnToShared(slot.id);
                refresh();
            }),
        );
        const others = pm.getSlots().filter(s => s.id !== slot.id);
        if (others.length) {
            const matchBtn = mkPoseBtn('Match\u2026', 'Copy another producer pose into this slot as own', () => {
                showPopupMenu({
                    anchor: matchBtn,
                    title: `Match pose for ${slot.id}`,
                    items: others.map(o => ({
                        label: `${o.id} (${o.transformMode})`,
                        action: () => { pm.matchSlotPose(slot.id, o.id); mLastPoseKey = ''; refresh(); },
                    })),
                });
            });
            poseBtns.appendChild(matchBtn);
        }
        poseBtns.appendChild(mkPoseBtn('Reset', 'Reset pattern box to default', () => {
            pm.resetSlotPose(slot.id);
            refresh();
        }));
        poseWrap.appendChild(poseBtns);
    }

    function unmountInspector() {
        if (mMountedInspector) {
            try { mMountedInspector.dispose?.(); } catch (_) { /* ignore */ }
            const w = mMountedInspector.window;
            if (w && w.wnd && w.wnd.parentNode) {
                w.wnd.parentNode.removeChild(w.wnd);
            }
        }
        mMountedInspector = null;
        mMountedKey = '';
        inspWrap.textContent = '';
    }

    function renderInspector(slot) {
        if (mMountingInspector) return;
        if (!slot) {
            unmountInspector();
            const note = document.createElement('div');
            note.className = 'sym-prod-note';
            note.textContent = 'No pattern producers in this scene. Click + to add a simulation, image array, or drawing.';
            inspWrap.appendChild(note);
            return;
        }

        const key = `${slot.id}|${slot.typeId}|${slot.instance?.isMissing ? 'missing' : 'ok'}|${slot.transformMode}`;
        if (key === mMountedKey && mMountedInspector) {
            mMountedInspector.refresh?.();
            return;
        }
        unmountInspector();
        mMountedKey = key;

        if (slot.instance?.isMissing) {
            const box = document.createElement('div');
            box.className = 'sym-prod-error';
            const msg = document.createElement('div');
            msg.textContent = `Could not load producer "${slot.typeId}": ${slot.instance.getReason?.() || 'unknown error'}`;
            const row = document.createElement('div');
            row.style.display = 'flex';
            row.style.gap = '6px';
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'studio-panel-btn';
            retry.textContent = 'Retry load';
            retry.addEventListener('click', () => runSwap(slot.id, slot.typeId, { createLayer: false }));
            const swap = document.createElement('button');
            swap.type = 'button';
            swap.className = 'studio-panel-btn';
            swap.textContent = 'Swap type\u2026';
            swap.addEventListener('click', () => openSwapDialog(slot));
            row.append(retry, swap);
            box.append(msg, row);
            inspWrap.appendChild(box);
            return;
        }

        const adapter = registry.getLoaded(slot.typeId);
        if (adapter && typeof adapter.createInspector === 'function') {
            mMountingInspector = true;
            try {
                const slotHost = makeSlotHost(host, pm, slot);
                const panel = adapter.createInspector(slotHost, { slot });
                if (panel && panel.window) {
                    if (panel.window.wnd) panel.window.wnd.style.display = 'none';
                    const el = panel.window.interior || panel.window.domElement;
                    if (el) {
                        el.style.position = 'static';
                        el.style.inset = 'auto';
                        el.style.width = '100%';
                        el.style.height = '100%';
                        inspWrap.textContent = '';
                        inspWrap.appendChild(el);
                    }
                    mMountedInspector = panel;
                    return;
                }
                if (panel && panel.element) {
                    inspWrap.textContent = '';
                    inspWrap.appendChild(panel.element);
                    mMountedInspector = panel;
                    return;
                }
            } catch (err) {
                console.warn(`ProducersPanel: failed to mount inspector for "${slot.id}"`, err);
            } finally {
                mMountingInspector = false;
            }
        }

        const note = document.createElement('div');
        note.className = 'sym-prod-note';
        const desc = registry.getDescriptor(slot.typeId);
        note.textContent = desc?.description || `${slot.label} is active.`;
        inspWrap.appendChild(note);
    }

    let mPending = false;
    function schedule() {
        if (mPending) return;
        mPending = true;
        queueMicrotask(() => { mPending = false; refresh(); });
    }

    let mLastPoseKey = '';
    function refresh() {
        const slots = pm.getSlots();
        const animSlots = slots.filter(s => s.instance?.canAnimate && !s.instance?.isMissing);
        const anyRunning = animSlots.some(s => s.running);
        const anyPaused = animSlots.some(s => !s.running);
        pauseAllBtn.style.display = animSlots.length ? '' : 'none';
        resumeAllBtn.style.display = animSlots.length ? '' : 'none';
        initAllBtn.style.display = animSlots.length ? '' : 'none';
        pauseAllBtn.disabled = !anyRunning;
        resumeAllBtn.disabled = !anyPaused;
        const heavy = animSlots.filter(s => s.enabled && (pm.getSlotStats?.(s.id)?.gridSize || 0) >= 512).length;
        barInfo.textContent = heavy >= 2 ? `${heavy} \u00D7 \u2265512 PDE` : (slots.length ? `${slots.length} slot${slots.length > 1 ? 's' : ''}` : '');

        list.refresh();
        const slot = pm.getActiveSlot();
        const poseKey = slot ? `${slot.id}|${slot.transformMode}|${slot.typeId}` : '';
        if (poseKey !== mLastPoseKey) {
            mLastPoseKey = poseKey;
            renderPoseControls(slot);
        } else if (mPoseGui && mPoseGui.__controllers) {
            const active = (typeof document !== 'undefined') ? document.activeElement : null;
            for (const c of mPoseGui.__controllers) {
                if (active && c.__input && c.__input === active) continue;
                c.updateDisplay?.();
            }
        }
        renderInspector(slot);
    }

    pm.addListener(schedule);
    pm.addEventListener('activeProducerChanged', schedule);
    const vis = host.getVisualization?.();
    vis?.addListener?.(schedule);
    let mLastTimingRefresh = 0;
    host.addEventListener?.('frameTimed', () => {
        const now = performance.now();
        if (now - mLastTimingRefresh < 600) return;
        mLastTimingRefresh = now;
        list.refresh();
    });
    refresh();

    return {
        id:     'producers',
        label:  'Producers',
        title:  'Add, swap, pause, reorder, and configure dynamic pattern producers (PDEs, images, drawings)',
        window: win,
        refresh,
        openAddDialog,
        openSwapDialog,
    };
}
