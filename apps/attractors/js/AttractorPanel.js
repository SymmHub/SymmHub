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
//      - orbit symmetry ends with the colour symmetry (docs/symchaos_color_symmetry_plan.md
//        5.6): colour [rule]; subgroup [index] [name] [menu: the max index and the cosets
//        as text]; placement [s] [orbits]; last folds [k] (with the rule 'last fold');
//        colours [palette | hue shift] and the swatches of the classes; inks [off | mix |
//        print | light] [paper] (the paper with inks on, docs/symchaos_inks_plan.md); the
//        status. The rows after the rule show while colour is on.
//

import {
    DatGUI,
    createInternalWindow,
    createParamUI,
    ParamUiFolder,
    ParamUiRow,
    showPopupMenu,
    PERF_MODE_AUTO,
    PERF_MODE_AUTO_CPU,
    PERF_MODE_MANUAL,
    QUALITY_PRESETS,
    isAutoPerfMode,
    isCpuOnlyAutoMode,
    COLOR_RULE_LAST_FOLD,
    DENSITY_INKS_OFF,
} from './modules.js';

const STYLE_ID = 'symchaos-attractor-panel-style';
// the labels of the colour symmetry's rows ('max index' the longest)
const COLOR_LABEL_WIDTH = '5.2em';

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
.symchaos-perf-pill {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 18px;
    padding: 0 6px;
    margin-left: 5px;
    border: 1px solid var(--border-subtle);
    border-radius: 999px;
    background: var(--bg-chip, var(--bg-elevated, var(--bg-panel)));
    color: var(--text-secondary);
    font: 500 10px/1 var(--font-sans, system-ui, sans-serif);
    cursor: pointer;
    vertical-align: middle;
}
.symchaos-perf-pill:hover {
    border-color: var(--accent);
    color: var(--text-primary);
    background: var(--bg-hover);
}
.symchaos-perf-pill--cpu64 {
    border-color: var(--accent-border, var(--accent));
    background: var(--bg-active);
    color: var(--accent);
}
.symchaos-perf-telemetry {
    padding: 5px 8px;
    font: 11px/1.35 var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    color: var(--text-secondary);
    background: var(--bg-panel);
    border-bottom: 1px solid var(--border-subtle);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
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

function buildPatternBoxParams(ptParam, autoFitParam) {
    if (!ptParam && !autoFitParam) return {};
    const resetBox = () => {
        ptParam?.centerX?.setValue(0);
        ptParam?.centerY?.setValue(0);
        ptParam?.scale?.setValue(1);
        ptParam?.angle?.setValue(0);
        ptParam?.pivotX?.setValue(0);
        ptParam?.pivotY?.setValue(0);
        ptParam?.bendX?.setValue(0);
        ptParam?.bendY?.setValue(0);
    };
    const resetBend = () => {
        ptParam?.bendX?.setValue(0);
        ptParam?.bendY?.setValue(0);
    };
    const resetPivot = () => {
        ptParam?.pivotX?.setValue(0);
        ptParam?.pivotY?.setValue(0);
    };

    const folder = ParamUiFolder({ name: 'pattern box', open: false });
    const out = { _patternBoxFolder: folder };

    const autoRow = ParamUiRow({
        name: 'fit',
        menu: () => [
            { label: 'Reset pattern box', title: 'Reset center, scale, angle, pivot, and bend', action: resetBox },
            { label: 'Reset bend',        title: 'Clear M\u00F6bius bend (bend X, bend Y)',     action: resetBend },
            { label: 'Reset pivot',       title: 'Reset pivot to (0, 0)',                       action: resetPivot },
        ],
        menuTooltip: 'Pattern box commands',
    });
    out._patternBoxAutoRow = folder.contain(autoRow);
    if (autoFitParam) {
        out.autoFitBox = folder.contain(autoRow.contain(autoFitParam, {
            label:   'auto-fit to FD',
            tooltip: 'Automatically fit the histogram pattern box around the symmetry group fundamental domain so attractor points never clip',
        }));
    }

    if (ptParam) {
        const modeRow = ParamUiRow({ name: 'box' });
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
        out._patternBoxManualRows = [modeRow];
        if (out._patternBoxPivotRow) out._patternBoxManualRows.push(out._patternBoxPivotRow);
    }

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
    // the rows of the colour symmetry (orbit symmetry), shown while colour is on
    const colorRows = { textShown: false };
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

    // Row 3: Live Convergence Progress Bar + Quick Auto/CPU64 Mode Pill
    const progress = document.createElement('div');
    progress.className = 'studio-progress';
    const progressRow = document.createElement('div');
    progressRow.className = 'studio-progress__row';
    const progressLeft = document.createElement('span');
    progressLeft.style.display = 'inline-flex';
    progressLeft.style.alignItems = 'center';
    const progressLabel = document.createElement('span');
    progressLabel.textContent = 'Convergence';
    const perfPill = document.createElement('button');
    perfPill.type = 'button';
    perfPill.className = 'symchaos-perf-pill';
    perfPill.textContent = 'Auto \u25BE';
    perfPill.title = 'Iteration performance mode & quality (click to switch Auto GPU, Auto CPU 64-bit, or Manual)';
    perfPill.setAttribute('aria-haspopup', 'menu');
    keepCanvasFocus(perfPill);
    perfPill.addEventListener('click', () => {
        showPopupMenu({ anchor: perfPill, items: buildPerfMenuItems() });
    });
    progressLeft.append(progressLabel, perfPill);
    const progressVal = document.createElement('span');
    progressVal.textContent = '0 / 100';
    progressRow.append(progressLeft, progressVal);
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

    // the formula alone: it names the group and the values of some parameters, so it follows
    // a change of either (the text set only when it changes; the animation changes parameters
    // at every frame)
    function syncFormula() {
        const att = pattern && pattern.getAttractor ? pattern.getAttractor() : null;
        const text = (att && att.getFormula) ? att.getFormula() : '';
        if (formulaText.textContent !== text) formulaText.textContent = text;
        formulaText.hidden = !text;
    }

    function rebuildFormulaAndLocks() {
        const att = pattern && pattern.getAttractor ? pattern.getAttractor() : null;
        syncFormula();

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

    function buildPerfMenuItems() {
        const tel = pattern && pattern.getPerfTelemetry ? pattern.getPerfTelemetry() : null;
        const curMode = tel ? tel.mode : PERF_MODE_AUTO;
        const curQuality = tel ? tel.quality : 'Preset';
        const items = [
            { label: 'Performance Mode', disabled: true },
            {
                label: 'Auto (GPU / fastest)',
                checked: curMode === PERF_MODE_AUTO,
                action: () => { pattern.setPerfMode?.(PERF_MODE_AUTO); host.scheduleRepaint(); },
            },
            {
                label: 'Auto \u2014 CPU 64-bit (double precision)',
                checked: curMode === PERF_MODE_AUTO_CPU,
                action: () => { pattern.setPerfMode?.(PERF_MODE_AUTO_CPU); host.scheduleRepaint(); },
            },
            {
                label: 'Manual (explicit GPU / batch / iter)',
                checked: curMode === PERF_MODE_MANUAL,
                action: () => { pattern.setPerfMode?.(PERF_MODE_MANUAL); host.scheduleRepaint(); },
            },
        ];
        if (isAutoPerfMode(curMode)) {
            items.push({ separator: true });
            items.push({ label: 'Target Quality', disabled: true });
            for (const q of QUALITY_PRESETS) {
                items.push({
                    label: q,
                    checked: curQuality === q,
                    action: () => { pattern.setQualityPreset?.(q); host.scheduleRepaint(); },
                });
            }
        }
        items.push({ separator: true });
        items.push({
            label: 'Reset hardware calibration',
            title: 'Clear learned throughput profile and re-probe WebGL capabilities',
            action: () => { pattern.resetPerfProfile?.(); host.scheduleRepaint(); },
        });
        return items;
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
                    tooltip: 'Invert luminance for dark-background glow rendering (not with the inks of color symmetry: their paper is light or dark)',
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
        let attModeRow = null;
        if (pp.attTrans) {
            const at = pp.attTrans;
            const atFolder = ParamUiFolder({ name: 'attractor transform', open: false });
            uiTree._attTransFolder = atFolder;

            attModeRow = ParamUiRow({
                name: 'mode',
                menu: () => {
                    const autoFit = !!(pattern?.isAutoFitBoxEnabled && pattern.isAutoFitBoxEnabled());
                    const items = [
                        { label: 'Select Attractor tool (A)', action: () => { if (host.setTool) host.setTool('pattern.attractorTransform', true); } },
                        { separator: true },
                    ];
                    if (autoFit) {
                        items.push(
                            { label: 'Center on domain',        action: () => pattern.centerAttTrans() },
                            { label: 'Fit attractor to domain', action: () => (pattern.fitAttTransToDomain ? pattern.fitAttTransToDomain() : pattern.resetAttTrans()) },
                        );
                    } else {
                        items.push(
                            { label: 'Convert abs \u2194 rel', action: () => pattern.convertAttTransAbsRel() },
                            { label: 'Center at origin',       action: () => pattern.centerAttTrans() },
                        );
                    }
                    items.push({ label: 'Reset attractor transform', action: () => pattern.resetAttTrans() });
                    return items;
                },
                menuTooltip: 'Attractor transform commands',
            });
            uiTree._attTransModeRow = atFolder.contain(attModeRow);
            if (at.absolute) {
                uiTree.attAbsolute = atFolder.contain(attModeRow.contain(at.absolute, {
                    label:   'absolute (world)',
                    tooltip: 'Keep attractor transform in world space rather than relative to Pattern Box',
                }));
            }
            if (at.centerX || at.centerY) {
                const cRow = ParamUiRow({ name: 'center', tooltip: 'Attractor center (X, Y) relative to symmetry group' });
                uiTree._attCenterRow = atFolder.contain(cRow);
                if (at.centerX) uiTree.attCenterX = atFolder.contain(cRow.contain(at.centerX, { tooltip: 'Center X' }));
                if (at.centerY) uiTree.attCenterY = atFolder.contain(cRow.contain(at.centerY, { tooltip: 'Center Y' }));
            }
            if (at.scale) uiTree.attScale = atFolder.contain(at.scale);
            if (at.angle) uiTree.attAngle = atFolder.contain(at.angle);
        }

        // Pattern Box (closed — auto-fitted to FD by default; manual override available)
        const patternBoxBuilt = buildPatternBoxParams(patParam?.patternTransform, pp.attTrans?.autoFitBox);
        const patternBoxManualRows = patternBoxBuilt._patternBoxManualRows || [];
        delete patternBoxBuilt._patternBoxManualRows;
        Object.assign(uiTree, patternBoxBuilt);

        // Iterations & GPU (closed — supports Auto, Auto CPU 64-bit, and Manual modes)
        let iterModeRow = null;
        let iterQualityRow = null;
        let iterManualRows = [];
        let perfTelemetryLi = null;

        if (pp.iterations) {
            const it = pp.iterations;
            const iterFolder = ParamUiFolder({ name: 'iterations & GPU', open: false });
            uiTree._iterFolder = iterFolder;

            iterModeRow = ParamUiRow({
                name: 'mode',
                labelWidth: '4.2em',
                menu: buildPerfMenuItems,
                menuTooltip: 'Performance mode and calibration commands',
            });
            uiTree._iterModeRow = iterFolder.contain(iterModeRow);
            if (it.perfMode) {
                uiTree.perfMode = iterFolder.contain(iterModeRow.contain(it.perfMode, {
                    tooltip: 'Auto tunes GPU/CPU, batch size, and batches/frame; Auto (CPU 64-bit) forces double-precision CPU with auto batch/speed',
                }));
            }

            iterQualityRow = ParamUiRow({ name: 'quality', labelWidth: '4.2em', tooltip: 'Target accumulated samples in Auto modes' });
            uiTree._iterQualityRow = iterFolder.contain(iterQualityRow);
            if (it.quality) {
                uiTree.quality = iterFolder.contain(iterQualityRow.contain(it.quality, {
                    tooltip: 'Preset preserves loaded preset sample count; Fast/Standard/High/Ultra override total points',
                }));
            }

            // Manual-only execution controls (hidden automatically in Auto modes)
            const manualGpuRow = ParamUiRow({ name: 'engine', labelWidth: '4.2em' });
            uiTree._iterManualGpuRow = iterFolder.contain(manualGpuRow);
            if (it.useGPU) uiTree.useGPU = iterFolder.contain(manualGpuRow.contain(it.useGPU, { label: 'GPU', tooltip: 'Use WebGL GPU iterator (uncheck for 64-bit double-precision CPU)' }));
            if (it.accumulate) uiTree.accumulate = iterFolder.contain(manualGpuRow.contain(it.accumulate, { label: 'accumulate', tooltip: 'Accumulate histogram across batches' }));

            if (it.batchSize)     uiTree.batchSize     = iterFolder.contain(it.batchSize);
            if (it.maxBatchCount) uiTree.maxBatchCount = iterFolder.contain(it.maxBatchCount);
            if (it.iterPerFrame)  uiTree.iterPerFrame  = iterFolder.contain(it.iterPerFrame);

            if (it.bufferWidth)    uiTree.bufferWidth    = iterFolder.contain(it.bufferWidth);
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
            iterManualRows = [manualGpuRow];
        }

        // Orbit Symmetry (closed — folding points into fundamental domain during iteration)
        if (pp.symmetry) {
            const sym = pp.symmetry;
            const symFolder = ParamUiFolder({ name: 'orbit symmetry', open: false });
            uiTree._symFolder = symFolder;

            const symRow = ParamUiRow({ name: 'fold' });
            uiTree._symRow = symFolder.contain(symRow);
            if (sym.enabled)  uiTree.symEnabled  = symFolder.contain(symRow.contain(sym.enabled,  { label: 'fold orbit', tooltip: 'Fold each iterated point into the symmetry group fundamental domain' }));
            if (sym.crown)    uiTree.symCrown    = symFolder.contain(symRow.contain(sym.crown,    { label: 'crown',      tooltip: 'Draw the points near the sides of the domain again in the tiles round it, so the tiles meet without a seam' }));
            if (sym.maxIter)        uiTree.symMaxIter = symFolder.contain(sym.maxIter);
            // the map smoothed on the orbifold near the paired sides of the domain
            // (SmoothCopies.js): the mix of the copies and the band's width, one row
            if (sym.smooth && sym.smoothWidth) {
                const smoothRow = ParamUiRow({ name: 'smooth', labelWidth: COLOR_LABEL_WIDTH,
                    tooltip: 'smooth the map on the orbifold, so the cuts of the domain leave no edges in the attractor (CPU)' });
                uiTree._symSmoothRow = symFolder.contain(smoothRow);
                uiTree.symSmooth = symFolder.contain(smoothRow.contain(sym.smooth, {
                    tooltip: 'off: the map as it is; random: the step from a copy of the point drawn by its weight; equivariant: the images of the copies carried back and averaged; mean: the images of the copies averaged' }));
                uiTree.symSmoothWidth = symFolder.contain(smoothRow.contain(sym.smoothWidth, {
                    width: '4.6em', tooltip: 'the width of the band along the paired sides, as a part of the radius of the domain' }));
            }
            // colour symmetry (AttractorColorSym.js): the rule; the subgroup, chosen by its
            // index and its name (SubgroupChooser.js), the menu shows the max index and the
            // cosets as text; the colours of the classes (the picture only: coloring
            // parameters); the status line
            if (sym.colorRule) uiTree.symColorRule = symFolder.contain(sym.colorRule);
            if (sym.index && sym.subgroup) {
                const chooser = (pattern && pattern.getSubgroupChooser) ? pattern.getSubgroupChooser() : null;
                colorRows.subgroup = ParamUiRow({
                    name: 'subgroup', labelWidth: COLOR_LABEL_WIDTH,
                    tooltip: 'the subgroup whose classes color the points',
                    menu: () => [
                        {
                            label:   'Max index and cosets',
                            title:   'how far the lists go, and the subgroup as the permutations of its cosets (typed or pasted)',
                            checked: colorRows.textShown,
                            action:  () => { colorRows.textShown = !colorRows.textShown; syncColorRows(); },
                        },
                        ...(chooser ? [{ separator: true }, ...chooser.statusMenu()] : []),
                    ],
                    menuTooltip: 'the max index, cosets, and subgroup table',
                });
                uiTree._symSubgroupRow = symFolder.contain(colorRows.subgroup);
                uiTree.symIndex = symFolder.contain(colorRows.subgroup.contain(sym.index, {
                    width: '4.6em', tooltip: 'the index of the subgroup (how many subgroups it has)' }));
                uiTree.symSubgroup = symFolder.contain(colorRows.subgroup.contain(sym.subgroup, {
                    tooltip: 'the subgroups of the index, under their names in the catalogue' }));
            }
            if (sym.maxIndex) {
                colorRows.maxIndex = ParamUiRow({ name: 'max index', labelWidth: COLOR_LABEL_WIDTH, visible: false,
                    tooltip: 'the largest index the lists show' });
                uiTree._symMaxIndexRow = symFolder.contain(colorRows.maxIndex);
                uiTree.symMaxIndex = symFolder.contain(colorRows.maxIndex.contain(sym.maxIndex));
            }
            if (sym.cosets) {
                colorRows.cosets = ParamUiRow({ name: 'cosets', labelWidth: COLOR_LABEL_WIDTH, visible: false,
                    tooltip: 'the subgroup: the permutations of its cosets by the generators of the group, as an overlay item keeps it (Enter sets them)' });
                uiTree._symCosetsRow = symFolder.contain(colorRows.cosets);
                uiTree.symCosets = symFolder.contain(colorRows.cosets.contain(sym.cosets));
            }
            // SymPix's placement and orbits (plan 17): the class of the fundamental domain,
            // and the colouring by the orbits of the subgroup instead of its cosets
            if (sym.permIndex && sym.useOrbit) {
                colorRows.placement = ParamUiRow({ name: 'placement', labelWidth: COLOR_LABEL_WIDTH,
                    tooltip: 'the class of the fundamental domain: which conjugate of the subgroup colors the points' });
                uiTree._symPlacementRow = symFolder.contain(colorRows.placement);
                uiTree.symPermIndex = symFolder.contain(colorRows.placement.contain(sym.permIndex, {
                    tooltip: 'the class of the fundamental domain, from 0 to the index less one' }));
                uiTree.symUseOrbit = symFolder.contain(colorRows.placement.contain(sym.useOrbit, {
                    label: 'orbits', tooltip: 'color by the orbits of the subgroup instead of its cosets' }));
            }
            // the rule 'last fold' looks back k folds (plan 18): shown with that rule
            if (sym.lastFolds) {
                colorRows.lastFolds = ParamUiRow({ name: 'last folds', labelWidth: COLOR_LABEL_WIDTH,
                    tooltip: 'the color of a hit: the class its last k folds walk from the fundamental domain (1: the last fold only; by cosets)' });
                uiTree._symLastFoldsRow = symFolder.contain(colorRows.lastFolds);
                uiTree.symLastFolds = symFolder.contain(colorRows.lastFolds.contain(sym.lastFolds, {
                    tooltip: 'how many folds back the color of a hit looks: the more, the greyer' }));
            }
            const ctParams = pp.coloring?.classPalette?.getObj?.().getParams?.() || null;
            if (pp.coloring && pp.coloring.classColoring) {
                colorRows.colours = ParamUiRow({ name: 'colors', labelWidth: COLOR_LABEL_WIDTH,
                    tooltip: 'palette: a color per class (ColorTiles); hue shift: the points\' colors turned by the class' });
                uiTree._symColoursRow = symFolder.contain(colorRows.colours);
                uiTree.symClassColoring = symFolder.contain(colorRows.colours.contain(pp.coloring.classColoring));
                if (ctParams && ctParams.palette) {
                    colorRows.palette = colorRows.colours.contain(ctParams.palette, {
                        visible: false,
                        tooltip: 'built-in and saved palettes (shared with SymDraw and SymPix)',
                    });
                    uiTree.symClassPalette = symFolder.contain(colorRows.palette);
                }
            }
            if (ctParams && ctParams.strip) {
                colorRows.strip = ctParams.strip;
                colorRows.strip.setVisible(false);
                uiTree._symStrip = symFolder.contain(colorRows.strip);
            }
            if (ctParams && ctParams.paletteFolder) {
                colorRows.paletteFolder = ctParams.paletteFolder;
                colorRows.paletteFolder.setVisible(false);
                uiTree._symPaletteFolder = symFolder.contain(colorRows.paletteFolder);
                uiTree._symPalA      = ctParams.a;
                uiTree._symPalB      = ctParams.b;
                uiTree._symPalC      = ctParams.c;
                uiTree._symPalD      = ctParams.d;
                uiTree._symPalVary   = ctParams.vary;
                uiTree._symPalAdjust = ctParams.adjust;
            }
            if (pp.coloring && pp.coloring.classMask) {
                colorRows.mask = ParamUiRow({ name: 'mask', labelWidth: COLOR_LABEL_WIDTH, visible: false,
                    tooltip: 'visibility per class: 0 hides that color, 1 shows it (the eyes under the swatches toggle it)' });
                uiTree._symMaskRow = symFolder.contain(colorRows.mask);
                uiTree.symClassMask = symFolder.contain(colorRows.mask.contain(pp.coloring.classMask));
            }
            // the inks (the picture only): each class paints with its colour on the paper
            if (pp.coloring && pp.coloring.classInks) {
                colorRows.inks = ParamUiRow({ name: 'inks', labelWidth: COLOR_LABEL_WIDTH,
                    tooltip: 'off: the density sets the lightness and the colors tint it; mix: each class paints with its color as an ink on the paper, inks that meet mix; print: inks that meet darken, as printing inks; light: they add, as lights' });
                uiTree._symInksRow = symFolder.contain(colorRows.inks);
                uiTree.symClassInks = symFolder.contain(colorRows.inks.contain(pp.coloring.classInks));
                if (pp.coloring.paperColor) {
                    colorRows.paper = colorRows.inks.contain(pp.coloring.paperColor, { width: '6.2em',
                        tooltip: 'the paper under the inks: opaque paints the plane, transparent lets the background show' });
                    uiTree.symPaperColor = symFolder.contain(colorRows.paper);
                }
            }
            if (sym.colorStatus) {
                colorRows.status = ParamUiRow({ name: 'status', labelWidth: COLOR_LABEL_WIDTH,
                    tooltip: 'the subgroup drawn and its layers, or why there is none' });
                uiTree._symStatusRow = symFolder.contain(colorRows.status);
                uiTree.symColorStatus = symFolder.contain(colorRows.status.contain(sym.colorStatus));
            }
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

        // Inject live Auto-Fit Box status line inside 'pattern box' folder
        let autoBoxTelemetryLi = null;
        const patBoxFolderGui = gui.__folders && gui.__folders['pattern box'];
        if (patBoxFolderGui && patBoxFolderGui.__ul) {
            autoBoxTelemetryLi = document.createElement('li');
            autoBoxTelemetryLi.className = 'symchaos-perf-telemetry';
            const uiRows = patBoxFolderGui.__ul.querySelectorAll('li.param-ui-row');
            const refNode = uiRows[1] || null; // right after 'fit' row
            patBoxFolderGui.__ul.insertBefore(autoBoxTelemetryLi, refNode);
        }

        function syncAutoBoxUI() {
            const info = pattern && pattern.getAutoBoxInfo ? pattern.getAutoBoxInfo() : null;
            const autoFit = info ? !!info.enabled : true;

            // Hide legacy absolute (world) checkbox inside 'attractor transform' when auto-fit is on
            const atFolderGui = gui.__folders && gui.__folders['attractor transform'];
            if (atFolderGui && atFolderGui.__ul) {
                const absCheck = atFolderGui.__ul.querySelector('.param-ui-row__check');
                if (absCheck) absCheck.style.display = autoFit ? 'none' : '';
            }

            // Show live auto-fit readout vs manual pattern box controllers
            if (autoBoxTelemetryLi) {
                autoBoxTelemetryLi.style.display = autoFit ? '' : 'none';
                if (autoFit && info) {
                    const modeLabels = {
                        'bounded-fd':       'Auto \u00B7 bounded FD',
                        'unbounded-fd':     'Auto \u00B7 unbounded FD',
                        'attractor-bounds': 'Auto \u00B7 attractor bounds',
                    };
                    const tag = modeLabels[info.mode] || 'Auto \u00B7 FD';
                    const b = info.localBox;
                    if (b) {
                        const angStr = Math.abs(b.angle) >= 0.05 ? ` \u00B7 ${b.angle.toFixed(1)}\u00B0` : '';
                        autoBoxTelemetryLi.textContent = `${tag} \u00B7 s=${b.scale.toFixed(3)}${angStr}`;
                        autoBoxTelemetryLi.title = `Group-local box: center (${b.centerX.toFixed(3)}, ${b.centerY.toFixed(3)}), scale ${b.scale.toFixed(4)}, angle ${b.angle.toFixed(1)}\u00B0`;
                    } else {
                        autoBoxTelemetryLi.textContent = tag;
                    }
                }
            }
            for (const row of patternBoxManualRows) {
                if (row && row.setVisible) row.setVisible(!autoFit);
            }
            if (patBoxFolderGui && patBoxFolderGui.__controllers) {
                const manualKeys = new Set(['centerX', 'centerY', 'scale', 'angle', 'bendX', 'bendY']);
                for (const c of patBoxFolderGui.__controllers) {
                    if (c && manualKeys.has(c.property) && c.__li) {
                        c.__li.style.display = autoFit ? 'none' : '';
                    }
                }
            }
        }
        win._syncAutoBoxUI = syncAutoBoxUI;

        // Inject live Auto telemetry line inside 'iterations & GPU' folder (right after quality row)
        const iterFolderGui = gui.__folders && gui.__folders['iterations & GPU'];
        if (iterFolderGui && iterFolderGui.__ul) {
            perfTelemetryLi = document.createElement('li');
            perfTelemetryLi.className = 'symchaos-perf-telemetry';
            const uiRows = iterFolderGui.__ul.querySelectorAll('li.param-ui-row');
            const refNode = uiRows[2] || null; // [0]=mode, [1]=quality, [2]=engine
            iterFolderGui.__ul.insertBefore(perfTelemetryLi, refNode);
        }

        // Helper to show/hide manual-only iteration knobs vs auto-only quality/telemetry
        function syncIterFolderVisibility(perfMode) {
            const auto = isAutoPerfMode(perfMode);
            if (iterQualityRow) iterQualityRow.setVisible(auto);
            if (perfTelemetryLi) perfTelemetryLi.style.display = auto ? '' : 'none';
            if (iterFolderGui && iterFolderGui.__controllers) {
                const manualKeys = new Set(['batchSize', 'maxBatchCount', 'iterPerFrame']);
                for (const c of iterFolderGui.__controllers) {
                    if (c && manualKeys.has(c.property) && c.__li) {
                        c.__li.style.display = auto ? 'none' : '';
                    }
                }
            }
            // In auto mode, hide only the GPU checkbox inside the engine row (keep accumulate visible)
            if (iterManualRows.length && iterFolderGui && iterFolderGui.__ul) {
                const gpuCheck = iterFolderGui.__ul.querySelector('.param-ui-row__check');
                if (gpuCheck && gpuCheck.textContent && gpuCheck.textContent.trim() === 'GPU') {
                    gpuCheck.style.display = auto ? 'none' : '';
                }
            }
        }
        win._syncIterFolderVisibility = syncIterFolderVisibility;
    } else if (patParam && patParam.createUI) {
        patParam.createUI(gui);
    }

    // ── 4. Live Sync Helpers ─────────────────────────────────────────────────

    function formatBatchSizeShort(n) {
        if (!Number.isFinite(n) || n <= 0) return '0';
        if (n >= 1000) return `${Math.round(n / 1000)}k`;
        return String(n);
    }

    function formatRate(ptsPerSec) {
        if (!Number.isFinite(ptsPerSec) || ptsPerSec <= 0) return '';
        if (ptsPerSec >= 1e6) return `${(ptsPerSec / 1e6).toFixed(1)}M/s`;
        if (ptsPerSec >= 1e3) return `${Math.round(ptsPerSec / 1e3)}k/s`;
        return `${Math.round(ptsPerSec)}/s`;
    }

    function syncPerfUI(perf) {
        if (!perf) return;
        const auto = isAutoPerfMode(perf.mode);
        const cpu64 = isCpuOnlyAutoMode(perf.mode);

        if (win._syncIterFolderVisibility) {
            win._syncIterFolderVisibility(perf.mode);
        }

        if (cpu64) {
            perfPill.textContent = 'Auto \u00B7 CPU64 \u25BE';
        } else if (auto) {
            perfPill.textContent = (perf.useGPU ? 'Auto \u00B7 GPU' : 'Auto \u00B7 CPU') + ' \u25BE';
        } else {
            perfPill.textContent = (perf.useGPU ? 'Manual \u00B7 GPU' : 'Manual \u00B7 CPU') + ' \u25BE';
        }
        perfPill.classList.toggle('symchaos-perf-pill--cpu64', cpu64);

        const rateStr = formatRate(perf.ptsPerSec);
        const summary = [
            perf.engineLabel,
            `${formatBatchSizeShort(perf.batchSize)} \u00D7 ${perf.iterPerFrame}/f`,
            rateStr,
        ].filter(Boolean).join(' \u00B7 ');
        const detailParts = [];
        if (perf.engineReason) detailParts.push(perf.engineReason);
        if (perf.useGPU && perf.lastGpuMs > 0) {
            const rawStr = formatRate(perf.computePtsPerSec);
            detailParts.push(`GPU ${perf.lastGpuMs.toFixed(2)} ms/f${rawStr ? ` (${rawStr} compute)` : ''}`);
        } else if (!perf.useGPU && perf.lastCpuMs > 0) {
            const rawStr = formatRate(perf.computePtsPerSec);
            detailParts.push(`CPU ${perf.lastCpuMs.toFixed(1)} ms/f${rawStr ? ` (${rawStr} compute)` : ''}`);
        }
        const detailSuffix = detailParts.length ? ` (${detailParts.join(' · ')})` : '';
        perfPill.title = `${summary}${detailSuffix} — click to switch mode or quality`;

        const iterFolderGui = gui && gui.__folders && gui.__folders['iterations & GPU'];
        const telEl = iterFolderGui && iterFolderGui.__ul && iterFolderGui.__ul.querySelector('.symchaos-perf-telemetry');
        if (telEl) {
            telEl.textContent = summary;
            telEl.title = `${perf.engineLabel}${detailSuffix} | target ${formatPoints(perf.targetPoints)}`;
        }
    }

    function syncProgress() {
        if (!pattern || !pattern.getProgress) return;
        const { batchCount, maxBatchCount, totalCount, isRunning, isConverged, isAnimating, perf } = pattern.getProgress();
        const max = Math.max(1, maxBatchCount || 1);
        const cur = Math.max(0, batchCount || 0);
        const pct = Math.min(100, Math.round((cur / max) * 100));

        if (isAnimating && isRunning) {
            progressLabel.textContent = 'Anim';
        } else if (isConverged) {
            progressLabel.textContent = 'Converged';
        } else if (isRunning) {
            progressLabel.textContent = 'Running';
        } else {
            progressLabel.textContent = 'Paused';
        }

        const pts = formatPoints(totalCount);
        progressVal.textContent = `${cur}/${max} (${pct}%) \u00B7 ${pts}`;
        fill.style.width = pct + '%';
        fill.classList.toggle('studio-progress__fill--done', !!isConverged && !isAnimating);

        if (perf) syncPerfUI(perf);
        if (win._syncAutoBoxUI) win._syncAutoBoxUI();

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

    // the rows of the colour symmetry: those after the rule while colour is on, the max
    // index and the cosets when the subgroup's menu shows them, the last folds with the rule
    // 'last fold', the swatches with a palette of more than one class
    function syncColorRows() {
        const info = pattern && pattern.getColorClasses ? pattern.getColorClasses() : null;
        const on = !!(info && info.on);
        const visLayers = host.getVisualization?.()?.getLayers?.() || [];
        const fieldOwnsStyle = visLayers.some(l => l && l.getClassName?.() === 'VisualizationField' && l.enabled);
        const showStyleHere = on && !fieldOwnsStyle;
        colorRows.subgroup?.setVisible(on);
        colorRows.maxIndex?.setVisible(on && colorRows.textShown);
        colorRows.cosets?.setVisible(on && colorRows.textShown);
        colorRows.placement?.setVisible(on);
        colorRows.lastFolds?.setVisible(on && info.rule === COLOR_RULE_LAST_FOLD);
        colorRows.colours?.setVisible(showStyleHere);
        const showPalette = showStyleHere && info.coloring === 'palette' && info.n > 1;
        colorRows.palette?.setVisible(showPalette);
        colorRows.paletteFolder?.setVisible(showPalette);
        colorRows.mask?.setVisible(showStyleHere && (colorRows.textShown || !!info.mask));
        colorRows.inks?.setVisible(showStyleHere);
        colorRows.paper?.setVisible(showStyleHere && info.inks !== DENSITY_INKS_OFF);
        colorRows.status?.setVisible(on);
        if (colorRows.strip) {
            colorRows.strip.setVisible(showPalette);
            colorRows.strip.updateDisplay();
        }
    }

    function refreshAll() {
        hideDuplicateRandomRow(gui);
        rebuildFormulaAndLocks();
        syncExploreState();
        syncProgress();
        syncColorRows();
        if (win._syncAutoBoxUI) win._syncAutoBoxUI();
    }

    if (pattern && pattern.addListener) {
        pattern.addListener((info) => {
            if (info?.reason === 'attType' || info?.reason === 'load' || info?.reason === 'undoApply') {
                hideDuplicateRandomRow(gui);
                rebuildFormulaAndLocks();
            } else if (info?.reason === 'locks') {
                rebuildFormulaAndLocks();
            } else if (info?.reason === 'attGroup' || info?.reason === 'attractor') {
                syncFormula();
            } else if (info?.reason === 'autoBox') {
                if (host.refreshToolUI) host.refreshToolUI();
            }
            syncExploreState();
            syncProgress();
            syncColorRows();
            if (win._syncAutoBoxUI) win._syncAutoBoxUI();
        });
    }

    if (host.addEventListener) {
        host.addEventListener('frameRendered', syncProgress);
        host.addEventListener('runChanged', syncProgress);
        host.addEventListener('documentLoaded', refreshAll);
    }

    // ── 5. SymChaos Exploration Keyboard Shortcuts ───────────────────────────

    let onKeyDown = null;
    if (typeof window !== 'undefined' && window.addEventListener) {
        onKeyDown = (e) => {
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
        };
        window.addEventListener('keydown', onKeyDown);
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
        dispose: () => {
            if (onKeyDown && typeof window !== 'undefined' && window.removeEventListener) {
                window.removeEventListener('keydown', onKeyDown);
                onKeyDown = null;
            }
        },
    };
}
