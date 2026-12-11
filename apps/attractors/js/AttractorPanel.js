//
//  AttractorPanel.js: dedicated StudioUI inspector tab for SymChaos.
//
//  Layout:
//   1. Hero action & convergence bar (.studio-panel-bar):
//      - Row 1: Randomize (R), Mutate (N), History (◀ n/m ▶ + popup menu), Star (★)
//      - Row 2: Play/Pause (P), Step (.), Restart (Shift+R)
//      - Row 3: Live convergence progress bar + point count + status readout
//   2. Compact formula & parameter-lock strip (synced on attType change):
//      - Displays the active attractor's mathematical formula
//      - One-click Lock chips for each coefficient (a, b, c, ...) respected by Randomize & Mutate
//      - Reset defaults action
//   3. Clean, flat DatGUI inspector organized with ParamUiFolder & ParamUiRow:
//      - attractor selector + attractor params (open, duplicate Random! hidden)
//      - tone mapping (open, with preset hamburger menu)
//      - point coloring, attractor transform, pattern box, iterations & GPU,
//        orbit symmetry, animation (closed by default, debug buttons omitted)
//

import {
    DatGUI,
    createInternalWindow,
    createParamUI,
    ParamUiFolder,
    ParamUiRow,
    showPopupMenu,
} from './modules.js';

const STYLE_ID = 'symchaos-attractor-panel-style';

const PANEL_CSS = `
.symchaos-bar-row {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 4px;
}
.symchaos-bar-row .studio-panel-btn {
    flex: 1 1 auto;
    min-width: 0;
    justify-content: center;
    padding: 4px 8px;
}
.symchaos-hist-group {
    display: inline-flex;
    align-items: stretch;
    flex: 0 0 auto;
    border: 1px solid var(--border-subtle, rgba(0, 0, 0, 0.16));
    border-radius: 4px;
    overflow: hidden;
    background: var(--bg-elevated, var(--bg-panel));
}
.symchaos-hist-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 26px;
    padding: 0 6px;
    border: 0;
    background: transparent;
    color: var(--text-primary);
    font: 500 11px/1 var(--font-sans, system-ui, sans-serif);
    cursor: pointer;
}
.symchaos-hist-btn:hover:not(:disabled) {
    background: var(--bg-hover);
}
.symchaos-hist-btn:disabled {
    opacity: 0.35;
    cursor: default;
}
.symchaos-hist-btn--count {
    padding: 0 7px;
    border-left: 1px solid var(--border-subtle);
    border-right: 1px solid var(--border-subtle);
    font-variant-numeric: tabular-nums;
    color: var(--text-secondary);
}
.symchaos-star-btn {
    flex: 0 0 auto !important;
    width: 28px;
    padding: 0 !important;
    font-size: 13px !important;
}
.symchaos-star-btn--on {
    color: #d97706 !important;
    border-color: rgba(217, 119, 6, 0.55) !important;
    background: rgba(245, 158, 11, 0.12) !important;
}
.studio-progress__fill--done {
    background: #2da44e !important;
}
[data-theme="dark"] .studio-progress__fill--done {
    background: #3fb950 !important;
}
.symchaos-formula-card {
    padding: 6px 8px;
    border-bottom: 1px solid var(--border-subtle, rgba(0, 0, 0, 0.1));
    background: var(--bg-panel, #f6f8fa);
    display: flex;
    flex-direction: column;
    gap: 5px;
}
.symchaos-formula-text {
    font: 11px/1.35 var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    color: var(--text-secondary, #57606a);
    word-break: break-word;
    user-select: text;
}
.symchaos-lock-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    font: 11px/1 var(--font-sans, system-ui, sans-serif);
    color: var(--text-muted, #6e7781);
}
.symchaos-lock-chip {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 20px;
    padding: 0 6px;
    border: 1px solid var(--border-subtle);
    border-radius: 999px;
    background: var(--bg-chip, var(--bg-elevated, var(--bg-panel)));
    color: var(--text-primary);
    font: 500 11px/1 var(--font-mono, ui-monospace, monospace);
    cursor: pointer;
    transition: background 0.12s, border-color 0.12s, color 0.12s;
}
.symchaos-lock-chip:hover {
    border-color: var(--accent);
    background: var(--bg-hover);
}
.symchaos-lock-chip--locked {
    background: var(--bg-active);
    border-color: var(--accent-border, var(--accent));
    color: var(--accent);
}
.symchaos-lock-spacer {
    flex: 1 1 auto;
}
.symchaos-link-btn {
    border: 0;
    background: transparent;
    color: var(--text-muted, #6e7781);
    font: 500 11px/1 var(--font-sans, system-ui, sans-serif);
    padding: 2px 4px;
    border-radius: 3px;
    cursor: pointer;
}
.symchaos-link-btn:hover {
    color: var(--accent, #0969da);
    background: var(--bg-hover, rgba(0, 0, 0, 0.05));
}
`;

const NOT_TYPED_INPUTS = /^(button|image|submit|reset|checkbox|radio|color|file)$/;

function isTypingTarget(t) {
    if (!t) return false;
    if (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return true;
    return t.tagName === 'INPUT' && !NOT_TYPED_INPUTS.test(t.type);
}

function ensureStyle() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = PANEL_CSS;
    document.head.appendChild(style);
}

function formatPoints(n) {
    if (!Number.isFinite(n) || n <= 0) return '0 pts';
    if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B pts`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M pts`;
    if (n >= 1e3) return `${Math.round(n / 1e3)}k pts`;
    return `${Math.round(n)} pts`;
}

function buildPatternBoxParams(ptParam) {
    if (!ptParam) return {};
    const resetBox = () => {
        ptParam.centerX?.setValue(0);
        ptParam.centerY?.setValue(0);
        ptParam.scale?.setValue(1);
        ptParam.angle?.setValue(0);
        ptParam.pivotX?.setValue(0);
        ptParam.pivotY?.setValue(0);
        ptParam.bendX?.setValue(0);
        ptParam.bendY?.setValue(0);
    };
    const resetBend = () => {
        ptParam.bendX?.setValue(0);
        ptParam.bendY?.setValue(0);
    };
    const resetPivot = () => {
        ptParam.pivotX?.setValue(0);
        ptParam.pivotY?.setValue(0);
    };

    const folder = ParamUiFolder({ name: 'pattern box', open: false });
    const out = { _patternBoxFolder: folder };

    const modeRow = ParamUiRow({
        name: 'box',
        menu: () => [
            { label: 'Reset pattern box', title: 'Reset center, scale, angle, pivot, and bend', action: resetBox },
            { label: 'Reset bend',        title: 'Clear M\u00F6bius bend (bend X, bend Y)',     action: resetBend },
            { label: 'Reset pivot',       title: 'Reset pivot to (0, 0)',                       action: resetPivot },
        ],
        menuTooltip: 'Pattern box commands',
    });
    out._patternBoxModeRow = folder.contain(modeRow);
    if (ptParam.geometric) {
        out.geometric = folder.contain(modeRow.contain(ptParam.geometric, {
            label:   'in geometry',
            tooltip: 'Move pattern box in the symmetry group geometry',
        }));
    }
    if (ptParam.centerX) out.centerX = folder.contain(ptParam.centerX);
    if (ptParam.centerY) out.centerY = folder.contain(ptParam.centerY);
    if (ptParam.scale)   out.scale   = folder.contain(ptParam.scale);
    if (ptParam.angle)   out.angle   = folder.contain(ptParam.angle);

    if (ptParam.pivotX || ptParam.pivotY) {
        const pivotRow = ParamUiRow({ name: 'pivot', tooltip: 'Pivot (X, Y) for rotation and scaling' });
        out._patternBoxPivotRow = folder.contain(pivotRow);
        if (ptParam.pivotX) out.pivotX = folder.contain(pivotRow.contain(ptParam.pivotX, { tooltip: 'Pivot X' }));
        if (ptParam.pivotY) out.pivotY = folder.contain(pivotRow.contain(ptParam.pivotY, { tooltip: 'Pivot Y' }));
    }

    if (ptParam.bendX) out.bendX = folder.contain(ptParam.bendX);
    if (ptParam.bendY) out.bendY = folder.contain(ptParam.bendY);

    return out;
}

/**
 * Hide the duplicate `Random!` function row inside the nested `attractor params`
 * folder in StudioUI since the hero bar already has Randomize + Mutate.
 */
function hideDuplicateRandomRow(gui) {
    if (!gui || !gui.__folders) return;
    const attFolder = gui.__folders['attractor params'];
    if (!attFolder || !attFolder.__controllers) return;
    for (const c of attFolder.__controllers) {
        if (!c || !c.__li) continue;
        const nameEl = c.__li.querySelector('.property-name');
        const label = nameEl ? nameEl.textContent.trim() : '';
        if (c.property === 'random' || label === 'Random!') {
            c.__li.style.display = 'none';
        }
    }
}

export function createAttractorPanel(host) {
    ensureStyle();

    let gui = null;
    const win = createInternalWindow({
        title:     'attractor',
        width:     '320px',
        height:    '560px',
        left:      'calc(100% - 340px)',
        top:       '80px',
        canClose:  true,
        canResize: true,
        storageId: host.storageKey('attractor_window'),
        onResize:  () => fitGuiWidth(),
    });

    const interior = win.interior;
    interior.classList.add('gui-window-interior');

    const pattern = host.getPattern();
    const patParam = host.getParams ? host.getParams().pattern : null;
    const pp = pattern && pattern.getParams ? pattern.getParams() : null;

    function fitGuiWidth() {
        if (gui && interior) {
            gui.width = Math.max(180, interior.clientWidth || 300);
        }
    }

    function keepCanvasFocus(el) {
        el.addEventListener('pointerdown', (e) => {
            if (e.pointerType === 'mouse') e.preventDefault();
        });
    }

    // ── 1. Hero Action Bar + Live Convergence Progress ───────────────────────

    const bar = document.createElement('div');
    bar.className = 'studio-panel-bar';

    // Row 1: Randomize | Mutate | History ◀ n/m ▶ | ★
    const exploreRow = document.createElement('div');
    exploreRow.className = 'symchaos-bar-row';

    const rndBtn = document.createElement('button');
    rndBtn.type = 'button';
    rndBtn.className = 'studio-panel-btn studio-panel-btn--primary';
    rndBtn.textContent = 'Randomize';
    rndBtn.title = 'Generate random unlocked attractor parameters (R)';
    keepCanvasFocus(rndBtn);
    rndBtn.addEventListener('click', () => {
        if (pattern && pattern.randomize) pattern.randomize();
        host.scheduleRepaint();
    });

    const mutateBtn = document.createElement('button');
    mutateBtn.type = 'button';
    mutateBtn.className = 'studio-panel-btn';
    mutateBtn.textContent = 'Mutate';
    mutateBtn.title = 'Slightly perturb unlocked parameters (N; Shift+click for larger step)';
    keepCanvasFocus(mutateBtn);
    mutateBtn.addEventListener('click', (e) => {
        if (pattern && pattern.mutate) {
            pattern.mutate(e.shiftKey ? 0.22 : undefined);
        }
        host.scheduleRepaint();
    });

    const histGroup = document.createElement('div');
    histGroup.className = 'symchaos-hist-group';

    const histBackBtn = document.createElement('button');
    histBackBtn.type = 'button';
    histBackBtn.className = 'symchaos-hist-btn';
    histBackBtn.textContent = '\u25C0';
    histBackBtn.title = 'Previous explored attractor (Alt+\u2190)';
    histBackBtn.setAttribute('aria-label', 'Previous explored attractor');
    keepCanvasFocus(histBackBtn);
    histBackBtn.addEventListener('click', () => {
        if (pattern && pattern.historyBack) pattern.historyBack();
        host.scheduleRepaint();
    });

    const histCountBtn = document.createElement('button');
    histCountBtn.type = 'button';
    histCountBtn.className = 'symchaos-hist-btn symchaos-hist-btn--count';
    histCountBtn.textContent = '1/1';
    histCountBtn.title = 'Browse exploration history and starred favorites';
    histCountBtn.setAttribute('aria-haspopup', 'menu');
    keepCanvasFocus(histCountBtn);
    histCountBtn.addEventListener('click', () => {
        showPopupMenu({ anchor: histCountBtn, items: buildHistoryMenuItems() });
    });

    const histFwdBtn = document.createElement('button');
    histFwdBtn.type = 'button';
    histFwdBtn.className = 'symchaos-hist-btn';
    histFwdBtn.textContent = '\u25B6';
    histFwdBtn.title = 'Next explored attractor (Alt+\u2192)';
    histFwdBtn.setAttribute('aria-label', 'Next explored attractor');
    keepCanvasFocus(histFwdBtn);
    histFwdBtn.addEventListener('click', () => {
        if (pattern && pattern.historyForward) pattern.historyForward();
        host.scheduleRepaint();
    });

    histGroup.append(histBackBtn, histCountBtn, histFwdBtn);

    const starBtn = document.createElement('button');
    starBtn.type = 'button';
    starBtn.className = 'studio-panel-btn symchaos-star-btn';
    starBtn.textContent = '\u2606';
    starBtn.title = 'Bookmark current attractor in session favorites';
    starBtn.setAttribute('aria-label', 'Bookmark current attractor');
    keepCanvasFocus(starBtn);
    starBtn.addEventListener('click', () => {
        if (pattern && pattern.toggleStar) pattern.toggleStar();
        syncExploreState();
    });

    exploreRow.append(rndBtn, mutateBtn, histGroup, starBtn);

    // Row 2: Play/Pause | Step | Restart
    const transportRow = document.createElement('div');
    transportRow.className = 'symchaos-bar-row';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'studio-panel-btn';
    playBtn.textContent = 'Play';
    playBtn.title = 'Pause or resume point accumulation (P)';
    keepCanvasFocus(playBtn);
    playBtn.addEventListener('click', () => {
        if (host.toggleRun) host.toggleRun();
    });

    const stepBtn = document.createElement('button');
    stepBtn.type = 'button';
    stepBtn.className = 'studio-panel-btn';
    stepBtn.textContent = 'Step';
    stepBtn.title = 'Accumulate one additional batch (.)';
    keepCanvasFocus(stepBtn);
    stepBtn.addEventListener('click', () => {
        if (pattern && pattern.singleStep) pattern.singleStep();
        host.scheduleRepaint();
    });

    const restartBtn = document.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'studio-panel-btn';
    restartBtn.textContent = 'Restart';
    restartBtn.title = 'Clear histogram and re-accumulate from batch 0 (Shift+R)';
    keepCanvasFocus(restartBtn);
    restartBtn.addEventListener('click', () => {
        if (host.restart) host.restart();
        else if (pattern && pattern.restart) pattern.restart();
        host.scheduleRepaint();
    });

    transportRow.append(playBtn, stepBtn, restartBtn);

    // Row 3: Live Convergence Progress Bar
    const progress = document.createElement('div');
    progress.className = 'studio-progress';
    const progressRow = document.createElement('div');
    progressRow.className = 'studio-progress__row';
    const progressLabel = document.createElement('span');
    progressLabel.textContent = 'Convergence';
    const progressVal = document.createElement('span');
    progressVal.textContent = '0 / 100';
    progressRow.append(progressLabel, progressVal);
    const track = document.createElement('div');
    track.className = 'studio-progress__track';
    const fill = document.createElement('div');
    fill.className = 'studio-progress__fill';
    track.appendChild(fill);
    progress.append(progressRow, track);

    bar.append(exploreRow, transportRow, progress);
    interior.appendChild(bar);

    // ── 2. Formula & Parameter Locks Card ────────────────────────────────────

    const formulaCard = document.createElement('div');
    formulaCard.className = 'symchaos-formula-card';

    const formulaText = document.createElement('div');
    formulaText.className = 'symchaos-formula-text';

    const lockRow = document.createElement('div');
    lockRow.className = 'symchaos-lock-row';

    formulaCard.append(formulaText, lockRow);
    interior.appendChild(formulaCard);

    function rebuildFormulaAndLocks() {
        const att = pattern && pattern.getAttractor ? pattern.getAttractor() : null;
        formulaText.textContent = (att && att.getFormula) ? att.getFormula() : '';
        formulaText.hidden = !formulaText.textContent;

        lockRow.replaceChildren();
        const names = (att && att.getParamNames) ? att.getParamNames() : [];
        if (names.length) {
            const lbl = document.createElement('span');
            lbl.textContent = 'Lock:';
            lbl.title = 'Locked parameters stay fixed during Randomize and Mutate';
            lockRow.appendChild(lbl);

            for (const key of names) {
                const locked = !!(pattern && pattern.isParamLocked && pattern.isParamLocked(key));
                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = 'symchaos-lock-chip' + (locked ? ' symchaos-lock-chip--locked' : '');
                chip.textContent = (locked ? '\uD83D\uDD12 ' : '') + key;
                chip.title = locked
                    ? `${key} is locked (click to unlock for Randomize / Mutate)`
                    : `Click to lock ${key} during Randomize / Mutate`;
                chip.setAttribute('aria-pressed', locked ? 'true' : 'false');
                keepCanvasFocus(chip);
                chip.addEventListener('click', () => {
                    if (pattern && pattern.toggleParamLock) pattern.toggleParamLock(key);
                    rebuildFormulaAndLocks();
                });
                lockRow.appendChild(chip);
            }
        }

        const spacer = document.createElement('span');
        spacer.className = 'symchaos-lock-spacer';
        lockRow.appendChild(spacer);

        const lockedCount = pattern && pattern.getLockedParams ? pattern.getLockedParams().length : 0;
        if (lockedCount > 0) {
            const unlockBtn = document.createElement('button');
            unlockBtn.type = 'button';
            unlockBtn.className = 'symchaos-link-btn';
            unlockBtn.textContent = 'Unlock';
            unlockBtn.title = 'Unlock all parameters';
            keepCanvasFocus(unlockBtn);
            unlockBtn.addEventListener('click', () => {
                pattern.clearParamLocks();
                rebuildFormulaAndLocks();
            });
            lockRow.appendChild(unlockBtn);
        }

        const resetAttBtn = document.createElement('button');
        resetAttBtn.type = 'button';
        resetAttBtn.className = 'symchaos-link-btn';
        resetAttBtn.textContent = 'Defaults';
        resetAttBtn.title = 'Reset active attractor coefficients to defaults';
        keepCanvasFocus(resetAttBtn);
        resetAttBtn.addEventListener('click', () => {
            if (pattern && pattern.resetAttractor) pattern.resetAttractor();
            host.scheduleRepaint();
        });
        lockRow.appendChild(resetAttBtn);
    }

    function buildHistoryMenuItems() {
        const items = [];
        const starred = pattern && pattern.getStarred ? pattern.getStarred() : [];
        if (starred.length) {
            items.push({ label: `Starred Favorites (${starred.length})`, disabled: true });
            for (const s of starred.slice(0, 12)) {
                items.push({
                    label: `\u2605 ${s.label}`,
                    action: () => {
                        pattern.applyStarred(s.id);
                        host.scheduleRepaint();
                    },
                });
            }
            items.push({ separator: true });
        }

        const hist = pattern && pattern.getHistory ? pattern.getHistory() : [];
        const curIdx = pattern && pattern.getHistoryIndex ? pattern.getHistoryIndex() : -1;
        items.push({ label: `Session History (${hist.length})`, disabled: true });
        for (let i = hist.length - 1; i >= Math.max(0, hist.length - 15); i--) {
            const h = hist[i];
            items.push({
                label: `${i + 1}. ${h.label}`,
                checked: i === curIdx,
                action: () => {
                    pattern.selectHistory(i);
                    host.scheduleRepaint();
                },
            });
        }
        return items;
    }

    // ── 3. Organized DatGUI Parameter Folders ────────────────────────────────

    gui = new DatGUI({ autoPlace: false, width: 300 });
    gui.domElement.classList.add('gui-window-panel');
    interior.appendChild(gui.domElement);

    if (pp) {
        const uiTree = {};

        // Direct top-level attractor selector + live attractor params (open)
        if (pp.attType)   uiTree.attType = pp.attType;
        if (pp.attractor) uiTree.attractor = pp.attractor;

        // Tone Mapping (open by default — instant post-processing without clearing histogram)
        if (pp.coloring) {
            const col = pp.coloring;
            const toneFolder = ParamUiFolder({ name: 'tone mapping', open: true });
            uiTree._toneFolder = toneFolder;
            if (col.gamma)        uiTree.gamma        = toneFolder.contain(col.gamma);
            if (col.contrast)     uiTree.contrast     = toneFolder.contain(col.contrast);
            if (col.brightness)   uiTree.brightness   = toneFolder.contain(col.brightness);
            if (col.saturation)   uiTree.saturation   = toneFolder.contain(col.saturation);
            if (col.dynamicRange) uiTree.dynamicRange = toneFolder.contain(col.dynamicRange);

            const toneModeRow = ParamUiRow({
                name: 'tone',
                menu: () => [
                    { label: 'Default tone',          action: () => pattern.applyTonePreset('default') },
                    { label: 'High contrast',         action: () => pattern.applyTonePreset('highContrast') },
                    { label: 'Soft pastel',           action: () => pattern.applyTonePreset('softPastel') },
                    { label: 'Dark glow (inverted)',  action: () => pattern.applyTonePreset('darkGlow') },
                ],
                menuTooltip: 'Tone mapping presets',
            });
            uiTree._toneModeRow = toneFolder.contain(toneModeRow);
            if (col.invert) {
                uiTree.invert = toneFolder.contain(toneModeRow.contain(col.invert, {
                    label:   'invert (dark bg)',
                    tooltip: 'Invert luminance for dark-background glow rendering',
                }));
            }

            // Point Coloring (closed — changes re-accumulate points)
            const ptFolder = ParamUiFolder({ name: 'point coloring', open: false });
            uiTree._pointColorFolder = ptFolder;
            if (col.coloringType) uiTree.coloringType = ptFolder.contain(col.coloringType);
            if (col.colorSpeed)   uiTree.colorSpeed   = ptFolder.contain(col.colorSpeed);
            if (col.colorPhase)   uiTree.colorPhase   = ptFolder.contain(col.colorPhase);
            if (col.colorSign)    uiTree.colorSign    = ptFolder.contain(col.colorSign);
            if (col.pointShape)   uiTree.pointShape   = ptFolder.contain(col.pointShape);
            if (col.pointSize)    uiTree.pointSize    = ptFolder.contain(col.pointSize);
            if (col.pointsAA)     uiTree.pointsAA     = ptFolder.contain(col.pointsAA);
            if (col.jitter)       uiTree.jitter       = ptFolder.contain(col.jitter);
        }

        // Attractor Transform (closed — also directly draggable with Attractor tool [A])
        if (pp.attTrans) {
            const at = pp.attTrans;
            const atFolder = ParamUiFolder({ name: 'attractor transform', open: false });
            uiTree._attTransFolder = atFolder;

            const atModeRow = ParamUiRow({
                name: 'mode',
                menu: () => [
                    { label: 'Select Attractor tool (A)', action: () => { if (host.setTool) host.setTool('pattern.attractorTransform', true); } },
                    { separator: true },
                    { label: 'Convert abs \u2194 rel',    action: () => pattern.convertAttTransAbsRel() },
                    { label: 'Center at origin',          action: () => pattern.centerAttTrans() },
                    { label: 'Reset attractor transform', action: () => pattern.resetAttTrans() },
                ],
                menuTooltip: 'Attractor transform commands',
            });
            uiTree._attTransModeRow = atFolder.contain(atModeRow);
            if (at.absolute) {
                uiTree.attAbsolute = atFolder.contain(atModeRow.contain(at.absolute, {
                    label:   'absolute (world)',
                    tooltip: 'Keep attractor transform in world space rather than relative to Pattern Box',
                }));
            }
            if (at.centerX || at.centerY) {
                const cRow = ParamUiRow({ name: 'center', tooltip: 'Attractor center (X, Y)' });
                uiTree._attCenterRow = atFolder.contain(cRow);
                if (at.centerX) uiTree.attCenterX = atFolder.contain(cRow.contain(at.centerX, { tooltip: 'Center X' }));
                if (at.centerY) uiTree.attCenterY = atFolder.contain(cRow.contain(at.centerY, { tooltip: 'Center Y' }));
            }
            if (at.scale) uiTree.attScale = atFolder.contain(at.scale);
            if (at.angle) uiTree.attAngle = atFolder.contain(at.angle);
        }

        // Pattern Box (closed — matches SymPix / SymSim)
        Object.assign(uiTree, buildPatternBoxParams(patParam?.patternTransform));

        // Iterations & GPU (closed — debug buttons omitted)
        if (pp.iterations) {
            const it = pp.iterations;
            const iterFolder = ParamUiFolder({ name: 'iterations & GPU', open: false });
            uiTree._iterFolder = iterFolder;

            const engRow = ParamUiRow({ name: 'engine' });
            uiTree._iterEngRow = iterFolder.contain(engRow);
            if (it.useGPU)     uiTree.useGPU     = iterFolder.contain(engRow.contain(it.useGPU,     { label: 'GPU',        tooltip: 'Use WebGL GPU iterator (faster for large batches & crown folding)' }));
            if (it.accumulate) uiTree.accumulate = iterFolder.contain(engRow.contain(it.accumulate, { label: 'accumulate', tooltip: 'Accumulate histogram across batches' }));

            if (it.bufferWidth)    uiTree.bufferWidth    = iterFolder.contain(it.bufferWidth);
            if (it.batchSize)      uiTree.batchSize      = iterFolder.contain(it.batchSize);
            if (it.maxBatchCount)  uiTree.maxBatchCount  = iterFolder.contain(it.maxBatchCount);
            if (it.iterPerFrame)   uiTree.iterPerFrame   = iterFolder.contain(it.iterPerFrame);
            if (it.startCount)     uiTree.startCount     = iterFolder.contain(it.startCount);
            if (it.seed)           uiTree.seed           = iterFolder.contain(it.seed);
            if (it.accumThreshold) uiTree.accumThreshold = iterFolder.contain(it.accumThreshold);

            if (it.cloudCenterX || it.cloudCenterY) {
                const ccRow = ParamUiRow({ name: 'cloud', tooltip: 'Initial seed cloud center (X, Y)' });
                uiTree._cloudCenterRow = iterFolder.contain(ccRow);
                if (it.cloudCenterX) uiTree.cloudCenterX = iterFolder.contain(ccRow.contain(it.cloudCenterX, { tooltip: 'Cloud center X' }));
                if (it.cloudCenterY) uiTree.cloudCenterY = iterFolder.contain(ccRow.contain(it.cloudCenterY, { tooltip: 'Cloud center Y' }));
            }
            if (it.cloudSizeX || it.cloudSizeY) {
                const csRow = ParamUiRow({ name: 'size', tooltip: 'Initial seed cloud extent (W, H)' });
                uiTree._cloudSizeRow = iterFolder.contain(csRow);
                if (it.cloudSizeX) uiTree.cloudSizeX = iterFolder.contain(csRow.contain(it.cloudSizeX, { tooltip: 'Cloud width' }));
                if (it.cloudSizeY) uiTree.cloudSizeY = iterFolder.contain(csRow.contain(it.cloudSizeY, { tooltip: 'Cloud height' }));
            }
        }

        // Orbit Symmetry (closed — folding points into fundamental domain during iteration)
        if (pp.symmetry) {
            const sym = pp.symmetry;
            const symFolder = ParamUiFolder({ name: 'orbit symmetry', open: false });
            uiTree._symFolder = symFolder;

            const symRow = ParamUiRow({ name: 'fold' });
            uiTree._symRow = symFolder.contain(symRow);
            if (sym.enabled)  uiTree.symEnabled  = symFolder.contain(symRow.contain(sym.enabled,  { label: 'fold orbit', tooltip: 'Fold each iterated point into the symmetry group fundamental domain' }));
            if (sym.useCrown) uiTree.symUseCrown = symFolder.contain(symRow.contain(sym.useCrown, { label: 'crown',      tooltip: 'Also splat nearby crown generator copies (GPU mode)' }));
            if (sym.maxIter)        uiTree.symMaxIter = symFolder.contain(sym.maxIter);
            if (sym.shellThickness) uiTree.symShell   = symFolder.contain(sym.shellThickness);
        }

        // Parameter Animation (closed)
        if (pp.animation) {
            uiTree.animation = pp.animation;
        }

        createParamUI(gui, uiTree);

        // Open attractor params folder and hide duplicate Random! row
        if (gui.__folders && gui.__folders['attractor params']) {
            gui.__folders['attractor params'].open();
        }
        hideDuplicateRandomRow(gui);
    } else if (patParam && patParam.createUI) {
        patParam.createUI(gui);
    }

    // ── 4. Live Sync Helpers ─────────────────────────────────────────────────

    function syncProgress() {
        if (!pattern || !pattern.getProgress) return;
        const { batchCount, maxBatchCount, totalCount, isRunning, isConverged, isAnimating } = pattern.getProgress();
        const max = Math.max(1, maxBatchCount || 1);
        const cur = Math.max(0, batchCount || 0);
        const pct = Math.min(100, Math.round((cur / max) * 100));

        if (isAnimating && isRunning) {
            progressLabel.textContent = 'Animating';
        } else if (isConverged) {
            progressLabel.textContent = 'Converged';
        } else if (isRunning) {
            progressLabel.textContent = 'Accumulating';
        } else {
            progressLabel.textContent = 'Paused';
        }

        const pts = formatPoints(totalCount);
        progressVal.textContent = `${cur} / ${max} (${pct}%) \u00B7 ${pts}`;
        fill.style.width = pct + '%';
        fill.classList.toggle('studio-progress__fill--done', !!isConverged && !isAnimating);

        const running = host.isRunning ? host.isRunning() : !!isRunning;
        playBtn.textContent = running ? 'Pause' : (isConverged && !isAnimating ? 'Replay' : 'Play');
        playBtn.classList.toggle('studio-panel-btn--active', running);
        playBtn.setAttribute('aria-pressed', running ? 'true' : 'false');
    }

    function syncExploreState() {
        const hist = pattern && pattern.getHistory ? pattern.getHistory() : [];
        const idx = pattern && pattern.getHistoryIndex ? pattern.getHistoryIndex() : -1;
        histBackBtn.disabled = !(pattern && pattern.canHistoryBack && pattern.canHistoryBack());
        histFwdBtn.disabled = !(pattern && pattern.canHistoryForward && pattern.canHistoryForward());
        histCountBtn.textContent = hist.length ? `${Math.max(1, idx + 1)}/${hist.length}` : '0/0';

        const starred = !!(pattern && pattern.isCurrentStarred && pattern.isCurrentStarred());
        starBtn.textContent = starred ? '\u2605' : '\u2606';
        starBtn.classList.toggle('symchaos-star-btn--on', starred);
        starBtn.setAttribute('aria-pressed', starred ? 'true' : 'false');
        starBtn.title = starred ? 'Remove current attractor from favorites' : 'Bookmark current attractor in favorites';
    }

    function refreshAll() {
        hideDuplicateRandomRow(gui);
        rebuildFormulaAndLocks();
        syncExploreState();
        syncProgress();
    }

    if (pattern && pattern.addListener) {
        pattern.addListener((info) => {
            if (info?.reason === 'attType' || info?.reason === 'load' || info?.reason === 'undoApply') {
                hideDuplicateRandomRow(gui);
                rebuildFormulaAndLocks();
            } else if (info?.reason === 'locks') {
                rebuildFormulaAndLocks();
            }
            syncExploreState();
            syncProgress();
        });
    }

    if (host.addEventListener) {
        host.addEventListener('frameRendered', syncProgress);
        host.addEventListener('runChanged', syncProgress);
        host.addEventListener('documentLoaded', refreshAll);
    }

    // ── 5. SymChaos Exploration Keyboard Shortcuts ───────────────────────────

    if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('keydown', (e) => {
            if (!e || e.isConsumed || e.repeat || isTypingTarget(e.target)) return;
            if (e.ctrlKey || e.metaKey) return;

            if (e.altKey && !e.shiftKey) {
                if (e.code === 'ArrowLeft' && pattern && pattern.canHistoryBack?.()) {
                    pattern.historyBack();
                    host.scheduleRepaint();
                    e.isConsumed = true;
                    e.preventDefault();
                } else if (e.code === 'ArrowRight' && pattern && pattern.canHistoryForward?.()) {
                    pattern.historyForward();
                    host.scheduleRepaint();
                    e.isConsumed = true;
                    e.preventDefault();
                }
                return;
            }
            if (e.altKey) return;

            // R: Randomize (Shift+R is Restart handled by StudioUI)
            if (e.code === 'KeyR' && !e.shiftKey) {
                if (pattern && pattern.randomize) {
                    pattern.randomize();
                    host.scheduleRepaint();
                    e.isConsumed = true;
                    e.preventDefault();
                }
                return;
            }
            // N: Mutate (Shift+N: larger mutation step)
            if (e.code === 'KeyN') {
                if (pattern && pattern.mutate) {
                    pattern.mutate(e.shiftKey ? 0.22 : undefined);
                    host.scheduleRepaint();
                    e.isConsumed = true;
                    e.preventDefault();
                }
            }
        });
    }

    if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(fitGuiWidth).observe(interior);
    }
    fitGuiWidth();
    refreshAll();

    return {
        id:      'attractor',
        label:   'Attractor',
        title:   'Chaotic attractor parameters, randomization, locks, history, and tone mapping',
        window:  win,
        refresh: refreshAll,
    };
}
