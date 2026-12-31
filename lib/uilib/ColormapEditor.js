import {
    createInternalWindow,
    createPromptDialog,
    showPopupMenu,
    ColorInput,
    Colormaps,
    DatGUI,
    convertPointsToIntervals,
    convertIntervalsToPoints,
    drawHorizontalRuler,
    getResolvedTheme,
    onThemeChange,
} from './modules.js';

/**
 * Reverse a list of colormap intervals horizontally ([x0, x1] -> [1 - x1, 1 - x0])
 * and swap each interval's start/end colors.
 */
export function reverseColormapIntervals(intervals) {
    if (!Array.isArray(intervals)) return [];
    return intervals
        .map(iv => ({
            x0:     Number(Math.max(0, Math.min(1, 1 - iv.x1)).toFixed(4)),
            x1:     Number(Math.max(0, Math.min(1, 1 - iv.x0)).toFixed(4)),
            color0: [...iv.color1],
            color1: [...iv.color0],
        }))
        .sort((a, b) => a.x0 - b.x0);
}

/**
 * Converts RGBA array [0..1] to hex string #rrggbbaa
 */
function rgbaToHex(rgba) {
    if (!rgba) return '#000000ff';
    const r = Math.round(Math.max(0, Math.min(1, rgba[0] ?? 0)) * 255).toString(16).padStart(2, '0');
    const g = Math.round(Math.max(0, Math.min(1, rgba[1] ?? 0)) * 255).toString(16).padStart(2, '0');
    const b = Math.round(Math.max(0, Math.min(1, rgba[2] ?? 0)) * 255).toString(16).padStart(2, '0');
    const a = Math.round(Math.max(0, Math.min(1, rgba[3] ?? 1)) * 255).toString(16).padStart(2, '0');
    return `#${r}${g}${b}${a}`;
}

/**
 * Converts hex string #rrggbb or #rrggbbaa to RGBA array [0..1]
 */
function hexToRgba(hex) {
    if (!hex) return [0, 0, 0, 1];
    if (hex.charAt(0) !== '#') hex = '#' + hex;
    const r = parseInt(hex.substring(1, 3), 16) / 255;
    const g = parseInt(hex.substring(3, 5), 16) / 255;
    const b = parseInt(hex.substring(5, 7), 16) / 255;
    const a = hex.length >= 9 ? parseInt(hex.substring(7, 9), 16) / 255 : 1.0;
    return [r, g, b, a];
}

/**
 * Rebuild colormap.data from intervals array
 */
function rebuildData(intervals, colormap) {
    // Ensure intervals are sorted by x0 and x0 < x1
    intervals.sort((a, b) => a.x0 - b.x0);
    intervals.forEach(iv => {
        if (iv.x1 <= iv.x0) iv.x1 = parseFloat(Math.min(1.0, iv.x0 + 0.001).toFixed(4));
    });

    const data = convertIntervalsToPoints(intervals);
    const existingTex = (colormap.data && colormap.data.tex) ? colormap.data.tex : (colormap.tex || null);
    colormap.data = data;
    colormap.intervals = intervals;
    if (existingTex) {
        colormap.data.tex = existingTex;
        colormap.tex = existingTex;
    }
    colormap.dirty = true; // Mark colormap dirty for GPU texture re-upload
    return colormap;
}

/**
 * Color blending helper matching GLSL shader logic (linear -> gamma -> premult)
 */
function toLinear(c) {
    return [
        Math.pow(Math.max(0, c[0]), 2.2),
        Math.pow(Math.max(0, c[1]), 2.2),
        Math.pow(Math.max(0, c[2]), 2.2),
        c[3] ?? 1.0
    ];
}

function toGamma(c) {
    return [
        Math.pow(Math.max(0, c[0]), 1 / 2.2),
        Math.pow(Math.max(0, c[1]), 1 / 2.2),
        Math.pow(Math.max(0, c[2]), 1 / 2.2),
        c[3] ?? 1.0
    ];
}

function sampleColormapAt(intervals, x) {
    if (!intervals || intervals.length === 0) return [0, 0, 0, 0];

    x = Math.max(0, Math.min(1, x));

    for (const iv of intervals) {
        if (x >= iv.x0 && x <= iv.x1) {
            const span = iv.x1 - iv.x0;
            if (span <= 1e-6) return [...iv.color0];
            const factor = (x - iv.x0) / span;

            const c0 = toLinear(iv.color0);
            const c1 = toLinear(iv.color1);

            const blendedLinear = [
                c0[0] + (c1[0] - c0[0]) * factor,
                c0[1] + (c1[1] - c0[1]) * factor,
                c0[2] + (c1[2] - c0[2]) * factor,
                c0[3] + (c1[3] - c0[3]) * factor
            ];

            return toGamma(blendedLinear);
        }
    }

    // Gap area -> transparent
    return [0, 0, 0, 0];
}

/**
 * Copies colormap JSON data directly to system clipboard
 */
async function copyColormapToClipboard(colormap, intervals, btn, showStatus) {
    const exportObj = {
        name: colormap.name || 'Custom',
        intervals: intervals.map(iv => ({
            x0: Number(iv.x0.toFixed(4)),
            x1: Number(iv.x1.toFixed(4)),
            color0: iv.color0.map(v => Number(v.toFixed(4))),
            color1: iv.color1.map(v => Number(v.toFixed(4)))
        }))
    };
    const jsonText = JSON.stringify(exportObj, null, 2);

    let success = false;
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(jsonText);
            success = true;
        }
    } catch (err) {
        // Fallback if clipboard API blocked
    }

    if (!success) {
        fallbackCopyText(jsonText);
    }

    if (showStatus) showStatus('Copied colormap JSON to clipboard.');
    if (btn) {
        const oldTitle = btn.title;
        btn.title = 'Copied!';
        setTimeout(() => { btn.title = oldTitle; }, 1500);
    }
}

function fallbackCopyText(text) {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
        document.execCommand('copy');
    } catch (e) {}
    document.body.removeChild(textarea);
}

/**
 * Validates whether parsed object is a valid colormap format ({ intervals: [...] } or { points: [...] })
 */
function isValidColormapData(parsed) {
    if (!parsed || typeof parsed !== 'object') return false;

    // Check intervals format
    if (Array.isArray(parsed.intervals) && parsed.intervals.length > 0) {
        return parsed.intervals.every(iv => {
            if (!iv || typeof iv !== 'object') return false;
            const x0Valid = typeof iv.x0 === 'number' && !isNaN(iv.x0);
            const x1Valid = typeof iv.x1 === 'number' && !isNaN(iv.x1);
            const c0Valid = Array.isArray(iv.color0) && iv.color0.length >= 3 && iv.color0.every(v => typeof v === 'number' && !isNaN(v));
            const c1Valid = Array.isArray(iv.color1) && iv.color1.length >= 3 && iv.color1.every(v => typeof v === 'number' && !isNaN(v));
            return x0Valid && x1Valid && c0Valid && c1Valid;
        });
    }

    // Check points format
    if (Array.isArray(parsed.points) && parsed.points.length >= 2) {
        return parsed.points.every(pt => {
            if (!pt || typeof pt !== 'object') return false;
            const xValid = typeof pt.x === 'number' && !isNaN(pt.x);
            const colorValid = Array.isArray(pt.color) && pt.color.length >= 3 && pt.color.every(v => typeof v === 'number' && !isNaN(v));
            return xValid && colorValid;
        });
    }

    return false;
}

/**
 * Pastes colormap JSON data directly from system clipboard (or PromptDialog fallback)
 */
async function pasteColormapFromClipboard(colormap, intervals, notifyUpdate, btn, showStatus, getPrompt) {
    let jsonText = '';
    try {
        if (navigator.clipboard && navigator.clipboard.readText) {
            jsonText = await navigator.clipboard.readText();
        }
    } catch (err) {
        // Permissions blocked or unsupported
    }

    if (!jsonText && getPrompt) {
        const dlg = getPrompt();
        jsonText = await dlg.prompt({
            title:   'Paste Colormap JSON',
            label:   'Colormap JSON:',
            value:   '',
            okLabel: 'Paste',
        });
    }

    if (!jsonText) return;

    try {
        const parsed = JSON.parse(jsonText.trim());
        if (!isValidColormapData(parsed)) {
            if (showStatus) showStatus('Clipboard content is not a valid colormap JSON format.', true);
            return;
        }

        let newIntervals = null;
        if (Array.isArray(parsed.intervals)) {
            newIntervals = parsed.intervals.map(iv => ({
                x0: iv.x0,
                x1: iv.x1,
                color0: [iv.color0[0], iv.color0[1], iv.color0[2], iv.color0[3] ?? 1.0],
                color1: [iv.color1[0], iv.color1[1], iv.color1[2], iv.color1[3] ?? 1.0]
            }));
        } else if (Array.isArray(parsed.points)) {
            newIntervals = convertPointsToIntervals(parsed.points);
        }

        if (newIntervals && newIntervals.length > 0) {
            intervals.length = 0;
            newIntervals.forEach(iv => intervals.push(iv));
            if (parsed.name) colormap.name = parsed.name;
            notifyUpdate();
            if (showStatus) showStatus('Pasted colormap from clipboard.');
            if (btn) {
                const oldTitle = btn.title;
                btn.title = 'Pasted!';
                setTimeout(() => { btn.title = oldTitle; }, 1500);
            }
        } else {
            if (showStatus) showStatus('Clipboard content is not a valid colormap JSON format.', true);
        }
    } catch (err) {
        if (showStatus) showStatus('Invalid JSON syntax: ' + err.message, true);
    }
}

export function createColormapEditor(options = {}) {
    const colormap = options.colormap || {
        name: 'Custom Colormap',
        tex: null,
        data: [
            [0, 0, 0, 0], [0, 0, 0, 1], [0, 0, 0, 1],
            [1, 0, 0, 0], [1, 1, 1, 1], [1, 1, 1, 1]
        ]
    };

    if (!colormap.intervals) {
        colormap.intervals = convertPointsToIntervals(colormap.data);
    }

    const onChangeCallback = options.onChange || null;
    const onCloseCallback = options.onClose || null;

    let minValue = (options.minValue !== undefined) ? options.minValue : 0.0;
    let maxValue = (options.maxValue !== undefined) ? options.maxValue : 1.0;

    function normToData(normX) {
        return minValue + normX * (maxValue - minValue);
    }

    function dataToNorm(dataVal) {
        const range = maxValue - minValue;
        if (Math.abs(range) < 1e-9) return 0.0;
        return (dataVal - minValue) / range;
    }

    let intervals = colormap.intervals;
    let selectedIndex = 0;
    let selectedHandle = 'bar'; // 'bar', 'x0', 'x1'
    let linkColors = false; // Link Start & End colors of selected interval
    let linkedIntervals = false; // Link touching intervals together
    let bgMode = 'checker'; // 'checker', 'white', 'black'
    let showRuler = true;   // boolean

    const SETTINGS_KEY = 'colormap_editor_settings';
    try {
        const savedSettings = localStorage.getItem(SETTINGS_KEY);
        if (savedSettings) {
            const parsed = JSON.parse(savedSettings);
            if (parsed.bgMode !== undefined) bgMode = parsed.bgMode;
            if (parsed.showRuler !== undefined) showRuler = parsed.showRuler;
            if (parsed.linkedIntervals !== undefined) linkedIntervals = parsed.linkedIntervals;
        }
    } catch (e) {
        // ignore localStorage read errors
    }

    function saveSettings() {
        try {
            localStorage.setItem(SETTINGS_KEY, JSON.stringify({ bgMode, showRuler, linkedIntervals }));
        } catch (e) {
            // ignore localStorage write errors
        }
    }

    function selectInterval(index, handle = 'bar') {
        selectedIndex = index;
        selectedHandle = handle;
        updateControls();
        renderPreview();
        renderTrackAndHandles();
    }

    function setupWindowDrag(onMove) {
        function onUp() {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
        }
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
    }

    // Create InternalWindow
    const win = createInternalWindow({
        title: options.title || `Colormap Editor - ${colormap.name || 'Custom'}`,
        width: options.width || '560px',
        height: options.height || '520px',
        left: options.left || '100px',
        top: options.top || '100px',
        canClose: true,
        canResize: true,
        storageId: options.storageId || 'colormap_editor'
    });

    const interior = win.interior;
    interior.classList.add('colormap-editor-interior');
    interior.tabIndex = -1;
    (win.wnd || interior).addEventListener('contextmenu', (e) => e.preventDefault());

    function focusEditor() {
        if (typeof interior.focus !== 'function') return;
        try { interior.focus({ preventScroll: true }); } catch (_) { interior.focus(); }
    }

    // Non-blocking inline status message bar & lazy PromptDialog for clipboard paste
    let mPromptDlg = null;
    const getPromptDlg = () => (mPromptDlg || (mPromptDlg = createPromptDialog()));
    let mStatusTimer = 0;
    const statusBar = document.createElement('div');
    statusBar.style.cssText = 'display:none;font-size:11px;padding:3px 7px;border-radius:3px;margin-top:2px;';
    function showStatus(msg, isError = false) {
        if (!msg) { statusBar.style.display = 'none'; return; }
        statusBar.textContent = msg;
        statusBar.style.display = 'block';
        statusBar.style.background = isError ? 'rgba(220, 38, 38, 0.14)' : 'var(--bg-active, #bae6fd)';
        statusBar.style.color = isError ? 'var(--danger, #b91c1c)' : 'var(--text-primary, #111)';
        statusBar.style.border = isError ? '1px solid var(--danger, #dc2626)' : '1px solid var(--accent-border, #0284c7)';
        if (mStatusTimer) clearTimeout(mStatusTimer);
        mStatusTimer = setTimeout(() => { statusBar.style.display = 'none'; }, 3200);
    }

    function reverseIntervals() {
        const rev = reverseColormapIntervals(intervals);
        intervals.length = 0;
        rev.forEach(iv => intervals.push(iv));
        selectedIndex = Math.max(0, Math.min(intervals.length - 1, intervals.length - 1 - selectedIndex));
        notifyUpdate();
        showStatus('Reversed colormap.');
    }

    function removeSelectedInterval() {
        if (intervals.length <= 1) {
            showStatus('A colormap must have at least 1 interval.', true);
            return;
        }
        intervals.splice(selectedIndex, 1);
        selectedIndex = Math.max(0, selectedIndex - 1);
        notifyUpdate();
    }

    // Top Controls Bar (Background mode & Preset/JSON buttons)
    const topBar = document.createElement('div');
    topBar.className = 'colormap-editor-topbar';

    const bgContainer = document.createElement('div');
    bgContainer.className = 'colormap-editor-flex-row';
    bgContainer.style.width = '100%';

    // Preview Background Mode Group (Checker, White, Black)
    const bgGroup = document.createElement('div');
    bgGroup.className = 'colormap-editor-flex-row';
    bgGroup.style.gap = '3px';

    const bgModes = [
        {
            id: 'checker',
            title: 'Checkerboard background',
            svg: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><rect x="0" y="0" width="8" height="8" fill="#888888"/><rect x="8" y="0" width="8" height="8" fill="#ffffff"/><rect x="0" y="8" width="8" height="8" fill="#ffffff"/><rect x="8" y="8" width="8" height="8" fill="#888888"/><rect x="0" y="0" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2" rx="2"/></svg>`
        },
        {
            id: 'white',
            title: 'Solid white background',
            svg: `<svg width="14" height="14" viewBox="0 0 16 16"><rect width="16" height="16" fill="#ffffff" rx="2" stroke="currentColor" stroke-width="1.2"/></svg>`
        },
        {
            id: 'black',
            title: 'Solid black background',
            svg: `<svg width="14" height="14" viewBox="0 0 16 16"><rect width="16" height="16" fill="#000000" rx="2" stroke="currentColor" stroke-width="1.2"/></svg>`
        }
    ];

    const bgButtonsMap = {};

    function updateBgBtnsUI() {
        bgModes.forEach(m => {
            const btn = bgButtonsMap[m.id];
            if (btn) {
                const isCurrent = (bgMode === m.id);
                btn.className = isCurrent ? 'colormap-icon-btn pressed' : 'colormap-icon-btn';
                btn.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
            }
        });
    }

    bgModes.forEach(m => {
        const btn = document.createElement('button');
        btn.innerHTML = m.svg;
        btn.title = m.title;
        btn.onclick = () => {
            bgMode = m.id;
            updateBgBtnsUI();
            saveSettings();
            renderPreview();
        };
        bgButtonsMap[m.id] = btn;
        bgGroup.appendChild(btn);
    });
    updateBgBtnsUI();

    bgContainer.appendChild(bgGroup);

    const rulerBtn = document.createElement('button');
    function updateRulerBtnUI() {
        rulerBtn.className = showRuler ? 'colormap-icon-btn pressed' : 'colormap-icon-btn';
        rulerBtn.title = showRuler ? 'Hide Ruler' : 'Show Ruler';
        rulerBtn.setAttribute('aria-pressed', showRuler ? 'true' : 'false');
        rulerBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"></path><path d="M6 5v5"></path><path d="M10 5v3"></path><path d="M14 5v5"></path><path d="M18 5v3"></path></svg>`;
    }
    rulerBtn.onclick = () => {
        showRuler = !showRuler;
        updateRulerBtnUI();
        saveSettings();
        renderPreview();
    };
    updateRulerBtnUI();
    bgContainer.appendChild(rulerBtn);

    const linkIntervalsBtn = document.createElement('button');
    function updateLinkIntervalsBtnUI() {
        linkIntervalsBtn.className = linkedIntervals ? 'colormap-icon-btn pressed' : 'colormap-icon-btn';
        linkIntervalsBtn.title = linkedIntervals ? 'Unlink Intervals' : 'Link Intervals';
        linkIntervalsBtn.setAttribute('aria-pressed', linkedIntervals ? 'true' : 'false');
        linkIntervalsBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>`;
    }
    linkIntervalsBtn.onclick = () => {
        linkedIntervals = !linkedIntervals;
        updateLinkIntervalsBtnUI();
        saveSettings();
    };
    updateLinkIntervalsBtnUI();
    bgContainer.appendChild(linkIntervalsBtn);

    // Preset picker dropdown
    const presetSelect = document.createElement('select');
    presetSelect.className = 'colormap-editor-select';
    presetSelect.title = 'Load a built-in colormap preset into the editor';
    presetSelect.style.maxWidth = '130px';
    const placeholderOpt = document.createElement('option');
    placeholderOpt.value = '';
    placeholderOpt.textContent = 'Load preset\u2026';
    presetSelect.appendChild(placeholderOpt);
    if (Colormaps && typeof Colormaps.getNames === 'function') {
        for (const name of Colormaps.getNames()) {
            const opt = document.createElement('option');
            opt.value = name;
            opt.textContent = name;
            presetSelect.appendChild(opt);
        }
    }
    presetSelect.addEventListener('change', () => {
        const name = presetSelect.value;
        presetSelect.value = '';
        if (!name || !Colormaps || !Colormaps.getColormap) return;
        const preset = Colormaps.getColormap(name);
        if (!preset) return;
        const nextIvs = preset.intervals
            ? JSON.parse(JSON.stringify(preset.intervals))
            : convertPointsToIntervals(preset.data);
        if (!nextIvs || !nextIvs.length) return;
        intervals.length = 0;
        nextIvs.forEach(iv => intervals.push(iv));
        selectedIndex = 0;
        notifyUpdate();
        showStatus(`Loaded preset "${name}".`);
    });
    bgContainer.appendChild(presetSelect);

    // Icon Action Buttons Group (Add, Remove, Split, Reverse, Copy, Paste)
    const iconActionsGroup = document.createElement('div');
    iconActionsGroup.className = 'colormap-editor-flex-row';
    iconActionsGroup.style.gap = '4px';
    iconActionsGroup.style.marginLeft = 'auto';

    function createIconBtn(iconSvg, title, onClick, isDanger = false) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.innerHTML = iconSvg;
        btn.className = isDanger ? 'colormap-icon-btn colormap-icon-btn-danger' : 'colormap-icon-btn';
        btn.title = title;
        btn.onclick = onClick;
        return btn;
    }

    const addBtn = createIconBtn(
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="3" x2="12" y2="11"></line><line x1="8" y1="7" x2="16" y2="7"></line><rect x="2.5" y="14.5" width="19" height="6" rx="1.5"></rect></svg>`,
        'Add interval after current interval',
        () => addNewIntervalAfterSelected()
    );

    const delBtn = createIconBtn(
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7 H20 M9 7 V4 H15 V7 M6 7 L7 21 H17 L18 7"></path></svg>`,
        'Remove active interval (Delete)',
        () => removeSelectedInterval(),
        true
    );

    const splitBtn = createIconBtn(
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3h5v5"></path><path d="M8 21H3v-5"></path><path d="M21 3l-7.5 7.5"></path><path d="M3 21l7.5-7.5"></path></svg>`,
        'Split active interval into two equal halves',
        () => splitCurrentInterval()
    );

    const reverseBtn = createIconBtn(
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 16l-4-4 4-4"></path><path d="M3 12h18"></path><path d="M17 8l4 4-4 4"></path></svg>`,
        'Reverse colormap direction',
        () => reverseIntervals()
    );

    const copyBtn = createIconBtn(
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`,
        'Copy colormap JSON data directly to clipboard',
        function() { copyColormapToClipboard(colormap, intervals, this, showStatus); }
    );

    const pasteBtn = createIconBtn(
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path><rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect></svg>`,
        'Paste colormap JSON data from clipboard',
        function() { pasteColormapFromClipboard(colormap, intervals, notifyUpdate, this, showStatus, getPromptDlg); }
    );

    iconActionsGroup.appendChild(addBtn);
    iconActionsGroup.appendChild(delBtn);
    iconActionsGroup.appendChild(splitBtn);
    iconActionsGroup.appendChild(reverseBtn);
    iconActionsGroup.appendChild(copyBtn);
    iconActionsGroup.appendChild(pasteBtn);

    bgContainer.appendChild(iconActionsGroup);
    topBar.appendChild(bgContainer);
    interior.appendChild(topBar);

    // Canvas Preview Strip Container
    const previewWrapper = document.createElement('div');
    previewWrapper.className = 'colormap-editor-preview-wrapper';

    const previewCanvas = document.createElement('canvas');
    previewCanvas.className = 'colormap-editor-preview-canvas';
    previewWrapper.appendChild(previewCanvas);

    const rulerCanvas = document.createElement('canvas');
    rulerCanvas.className = 'colormap-editor-ruler-canvas';
    previewWrapper.appendChild(rulerCanvas);

    interior.appendChild(previewWrapper);

    // Helper to style NumberControllerBox inputs consistently (theme-aware)
    function styleNumberInput(ctrl) {
        if (ctrl && ctrl.__input) {
            ctrl.__input.style.width = '85px';
            ctrl.__input.style.padding = '2px 4px';
            ctrl.__input.style.border = '1px solid var(--border-input, #ccc)';
            ctrl.__input.style.background = 'var(--bg-input, #fff)';
            ctrl.__input.style.color = 'var(--text-primary, #111)';
            ctrl.__input.style.borderRadius = '3px';
            ctrl.__input.style.textAlign = 'center';
            ctrl.__input.style.fontFamily = 'monospace, sans-serif';
        }
    }

    // Update x0 endpoint for interval `idx`
    function updateEndpointX0(idx, rawX, touchState, setTouchState, prevEnd) {
        const iv = intervals[idx];
        if (linkedIntervals && idx > 0) {
            const prevIv = intervals[idx - 1];
            if (!touchState && rawX <= prevIv.x1) {
                touchState = true;
                if (setTouchState) setTouchState(true);
            }
            if (touchState) {
                const minX = prevIv.x0 + 0.0001;
                const maxX = iv.x1 - 0.0001;
                const clampedX = parseFloat(Math.max(minX, Math.min(maxX, rawX)).toFixed(4));
                iv.x0 = clampedX;
                prevIv.x1 = clampedX;
            } else {
                const minX = prevIv.x1;
                const maxX = iv.x1 - 0.0001;
                iv.x0 = parseFloat(Math.max(minX, Math.min(maxX, rawX)).toFixed(4));
            }
        } else {
            iv.x0 = parseFloat(Math.max(prevEnd, Math.min(iv.x1 - 0.001, rawX)).toFixed(4));
        }
    }

    // Update x1 endpoint for interval `idx`
    function updateEndpointX1(idx, rawX, touchState, setTouchState, nextStart) {
        const iv = intervals[idx];
        if (linkedIntervals && idx < intervals.length - 1) {
            const nextIv = intervals[idx + 1];
            if (!touchState && rawX >= nextIv.x0) {
                touchState = true;
                if (setTouchState) setTouchState(true);
            }
            if (touchState) {
                const minX = iv.x0 + 0.0001;
                const maxX = nextIv.x1 - 0.0001;
                const clampedX = parseFloat(Math.max(minX, Math.min(maxX, rawX)).toFixed(4));
                iv.x1 = clampedX;
                nextIv.x0 = clampedX;
            } else {
                const minX = iv.x0 + 0.0001;
                const maxX = nextIv.x0;
                iv.x1 = parseFloat(Math.max(minX, Math.min(maxX, rawX)).toFixed(4));
            }
        } else {
            iv.x1 = parseFloat(Math.max(iv.x0 + 0.001, Math.min(nextStart, rawX)).toFixed(4));
        }
    }

    // Drag helper for x0 or x1 endpoint handle
    function handleEndpointDrag(idx, handle, rectLeft, rectWidth) {
        const iv = intervals[idx];
        const prevEnd = (idx > 0) ? intervals[idx - 1].x1 : 0.0;
        const nextStart = (idx < intervals.length - 1) ? intervals[idx + 1].x0 : 1.0;

        let xTouchState = null;
        if (handle === 'x0' && idx > 0) {
            xTouchState = (Math.abs(iv.x0 - intervals[idx - 1].x1) <= 0.0002);
        } else if (handle === 'x1' && idx < intervals.length - 1) {
            xTouchState = (Math.abs(iv.x1 - intervals[idx + 1].x0) <= 0.0002);
        }

        setupWindowDrag((me) => {
            const rawX = (me.clientX - rectLeft) / rectWidth;
            if (handle === 'x0') {
                updateEndpointX0(idx, rawX, xTouchState, (t) => { xTouchState = t; }, prevEnd);
            } else {
                updateEndpointX1(idx, rawX, xTouchState, (t) => { xTouchState = t; }, nextStart);
            }
            notifyUpdate();
        });
    }

    // Drag helper for whole interval bar
    function handleBarDrag(idx, startClientX, rectWidth) {
        const iv = intervals[idx];
        const startX0 = iv.x0, startX1 = iv.x1, len = startX1 - startX0;

        let leftGlued = (linkedIntervals && idx > 0 && Math.abs(startX0 - intervals[idx - 1].x1) <= 0.0002);
        let rightGlued = (linkedIntervals && idx < intervals.length - 1 && Math.abs(startX1 - intervals[idx + 1].x0) <= 0.0002);

        setupWindowDrag((me) => {
            const deltaX = (me.clientX - startClientX) / rectWidth;
            const targetX0 = startX0 + deltaX;
            const targetX1 = targetX0 + len;

            let minX0 = 0.0, maxX1 = 1.0;

            if (linkedIntervals && idx > 0) {
                const prevIv = intervals[idx - 1];
                if (!leftGlued && targetX0 <= prevIv.x1) leftGlued = true;
                minX0 = leftGlued ? (prevIv.x0 + 0.0001) : prevIv.x1;
            } else {
                minX0 = (idx > 0) ? intervals[idx - 1].x1 : 0.0;
            }

            if (linkedIntervals && idx < intervals.length - 1) {
                const nextIv = intervals[idx + 1];
                if (!rightGlued && targetX1 >= nextIv.x0) rightGlued = true;
                maxX1 = rightGlued ? (nextIv.x1 - 0.0001) : nextIv.x0;
            } else {
                maxX1 = (idx < intervals.length - 1) ? intervals[idx + 1].x0 : 1.0;
            }

            const clampedX0 = parseFloat(Math.max(minX0, Math.min(maxX1 - len, targetX0)).toFixed(4));
            const clampedX1 = parseFloat((clampedX0 + len).toFixed(4));

            iv.x0 = clampedX0;
            iv.x1 = clampedX1;

            if (linkedIntervals && idx > 0) {
                const prevIv = intervals[idx - 1];
                if (leftGlued || clampedX0 <= prevIv.x1 + 0.0001) prevIv.x1 = clampedX0;
            }

            if (linkedIntervals && idx < intervals.length - 1) {
                const nextIv = intervals[idx + 1];
                if (rightGlued || clampedX1 >= nextIv.x0 - 0.0001) nextIv.x0 = clampedX1;
            }

            notifyUpdate();
        });
    }

    // Pointer down on preview canvas to select and drag interval or endpoints
    previewCanvas.style.touchAction = 'none';
    previewCanvas.onpointerdown = (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        focusEditor();
        const rect = previewCanvas.getBoundingClientRect();
        const clickX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const hitPx = (e.pointerType === 'touch') ? 22 : 12;
        const handleThreshold = hitPx / rect.width;
        let hitIndex = -1, hitHandle = 'bar';

        if (intervals[selectedIndex]) {
            const iv = intervals[selectedIndex];
            if (Math.abs(clickX - iv.x0) <= handleThreshold) { hitIndex = selectedIndex; hitHandle = 'x0'; }
            else if (Math.abs(clickX - iv.x1) <= handleThreshold) { hitIndex = selectedIndex; hitHandle = 'x1'; }
        }

        if (hitIndex === -1) {
            for (let i = 0; i < intervals.length; i++) {
                const iv = intervals[i];
                if (Math.abs(clickX - iv.x0) <= handleThreshold) { hitIndex = i; hitHandle = 'x0'; break; }
                else if (Math.abs(clickX - iv.x1) <= handleThreshold) { hitIndex = i; hitHandle = 'x1'; break; }
            }
        }

        if (hitIndex === -1) {
            for (let i = 0; i < intervals.length; i++) {
                if (clickX >= intervals[i].x0 && clickX <= intervals[i].x1) { hitIndex = i; hitHandle = 'bar'; break; }
            }
        }

        if (hitIndex !== -1) {
            e.preventDefault();
            selectInterval(hitIndex, hitHandle);

            if (hitHandle === 'bar') {
                handleBarDrag(selectedIndex, e.clientX, rect.width);
            } else {
                handleEndpointDrag(selectedIndex, hitHandle, rect.left, rect.width);
            }
        }
    };

    previewCanvas.ondblclick = () => addNewIntervalAfterSelected();
    previewCanvas.addEventListener('contextmenu', (e) => openIntervalContextMenu(e, -1, previewCanvas));

    // Timeline Track & Handles Container
    const trackContainer = document.createElement('div');
    trackContainer.className = 'colormap-editor-track-container';
    trackContainer.addEventListener('pointerdown', (e) => {
        if (e.button === undefined || e.button === 0) focusEditor();
    });

    // Track baseline line
    const trackLine = document.createElement('div');
    trackLine.className = 'colormap-editor-track-line';
    trackContainer.appendChild(trackLine);

    // Double click track line or container to add interval
    trackContainer.ondblclick = (e) => {
        if (e.target !== trackContainer && e.target !== trackLine) return;
        addNewIntervalAfterSelected();
    };
    trackContainer.addEventListener('contextmenu', (e) => openIntervalContextMenu(e, -1, trackContainer));

    interior.appendChild(trackContainer);

    // Detail Editor Box (selected interval info, x0, x1, ColorInputs, actions)
    const detailBox = document.createElement('div');
    detailBox.className = 'colormap-editor-detail-box';
    interior.appendChild(detailBox);

    // 2-Column Grid Layout for Line 1 (Headers & Ends x0, x1)
    const gridContainer = document.createElement('div');
    gridContainer.className = 'colormap-editor-grid-2col';

    // Column Headers: Start (Col 1) and End (Col 2)
    const headerStart = document.createElement('div');
    headerStart.textContent = 'Start';
    headerStart.className = 'colormap-editor-col-header';
    gridContainer.appendChild(headerStart);

    const headerEnd = document.createElement('div');
    headerEnd.textContent = 'End';
    headerEnd.className = 'colormap-editor-col-header';
    gridContainer.appendChild(headerEnd);

    // Start Column (x0)
    const colStart = document.createElement('div');
    colStart.className = 'colormap-editor-col';

    const x0Proxy = {
        get position() {
            if (!intervals[selectedIndex]) return minValue;
            return normToData(intervals[selectedIndex].x0);
        },
        set position(val) {
            if (!intervals[selectedIndex]) return;
            const normVal = dataToNorm(val);
            const prevEnd = (selectedIndex > 0) ? intervals[selectedIndex - 1].x1 : 0.0;
            const isTouching = (selectedIndex > 0 && Math.abs(intervals[selectedIndex].x0 - prevEnd) <= 0.0002);
            updateEndpointX0(selectedIndex, normVal, isTouching, null, prevEnd);
            notifyUpdate();
        }
    };

    const x0Controller = new DatGUI.controllers.NumberControllerBox(x0Proxy, 'position', { min: minValue, max: maxValue });
    styleNumberInput(x0Controller);
    colStart.appendChild(x0Controller.domElement);
    gridContainer.appendChild(colStart);

    // End Column (x1)
    const colEnd = document.createElement('div');
    colEnd.className = 'colormap-editor-col';

    const x1Proxy = {
        get position() {
            if (!intervals[selectedIndex]) return maxValue;
            return normToData(intervals[selectedIndex].x1);
        },
        set position(val) {
            if (!intervals[selectedIndex]) return;
            const normVal = dataToNorm(val);
            const nextStart = (selectedIndex < intervals.length - 1) ? intervals[selectedIndex + 1].x0 : 1.0;
            const isTouching = (selectedIndex < intervals.length - 1 && Math.abs(intervals[selectedIndex].x1 - nextStart) <= 0.0002);
            updateEndpointX1(selectedIndex, normVal, isTouching, null, nextStart);
            notifyUpdate();
        }
    };

    const x1Controller = new DatGUI.controllers.NumberControllerBox(x1Proxy, 'position', { min: minValue, max: maxValue });
    styleNumberInput(x1Controller);
    colEnd.appendChild(x1Controller.domElement);
    gridContainer.appendChild(colEnd);

    detailBox.appendChild(gridContainer);

    // Line 2: Colors Row (Start Color Input, Center Link Button, End Color Input)
    const colorsRow = document.createElement('div');
    colorsRow.className = 'colormap-editor-colors-row';

    // Start Color Group
    const startGroup = document.createElement('div');
    startGroup.className = 'colormap-editor-color-group';

    const startColorDiv = document.createElement('div');
    startGroup.appendChild(startColorDiv);

    const startColorInput = new ColorInput(startColorDiv, true);
    startColorInput.setFontSize(12);
    startColorInput.setWidths(85, 30, 80);

    startColorInput.onChange = (hexColor) => {
        if (!intervals[selectedIndex]) return;
        const rgba = hexToRgba(hexColor);
        intervals[selectedIndex].color0 = rgba;
        if (linkColors) {
            intervals[selectedIndex].color1 = [...rgba];
            endColorInput.setValue(rgbaToHex(rgba));
        }
        notifyUpdate();
    };
    colorsRow.appendChild(startGroup);

    // Link / Unlink Button centered between color controls
    const linkBtn = document.createElement('button');
    
    function updateLinkBtnUI() {
        linkBtn.className = linkColors ? 'colormap-editor-link-btn pressed' : 'colormap-editor-link-btn';
        linkBtn.title = linkColors ? 'Unlink Start & End Colors' : 'Link Start & End Colors';
        linkBtn.setAttribute('aria-pressed', linkColors ? 'true' : 'false');
        linkBtn.innerHTML = linkColors
            ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>`
            : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18.36 6.64a5 5 0 0 0-7.07 0l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-1.65-1.16"></path><path d="M9.64 17.36a5 5 0 0 0 7.07 0l1.71-1.71"></path><path d="M10 13a5 5 0 0 0 1.65 1.16"></path><line x1="2" y1="2" x2="22" y2="22"></line></svg>`;
    }

    linkBtn.onclick = () => {
        linkColors = !linkColors;
        updateLinkBtnUI();
        if (linkColors && intervals[selectedIndex]) {
            intervals[selectedIndex].color1 = [...intervals[selectedIndex].color0];
            endColorInput.setValue(rgbaToHex(intervals[selectedIndex].color0));
            notifyUpdate();
        }
    };
    updateLinkBtnUI();
    colorsRow.appendChild(linkBtn);

    // End Color Group
    const endGroup = document.createElement('div');
    endGroup.className = 'colormap-editor-color-group';

    const endColorDiv = document.createElement('div');
    endGroup.appendChild(endColorDiv);

    const endColorInput = new ColorInput(endColorDiv, true);
    endColorInput.setFontSize(12);
    endColorInput.setWidths(85, 30, 80);

    endColorInput.onChange = (hexColor) => {
        if (!intervals[selectedIndex]) return;
        const rgba = hexToRgba(hexColor);
        intervals[selectedIndex].color1 = rgba;
        if (linkColors) {
            intervals[selectedIndex].color0 = [...rgba];
            startColorInput.setValue(rgbaToHex(rgba));
        }
        notifyUpdate();
    };
    colorsRow.appendChild(endGroup);

    detailBox.appendChild(colorsRow);
    interior.appendChild(statusBar);

    // Keyboard navigation when focus is inside the editor (not in a text/number input)
    interior.addEventListener('keydown', (e) => {
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        if (e.key === 'ArrowLeft') {
            if (selectedIndex > 0) {
                selectInterval(selectedIndex - 1, 'bar');
                e.preventDefault();
            }
        } else if (e.key === 'ArrowRight') {
            if (selectedIndex < intervals.length - 1) {
                selectInterval(selectedIndex + 1, 'bar');
                e.preventDefault();
            }
        } else if (e.key === 'Delete' || e.key === 'Backspace') {
            removeSelectedInterval();
            e.preventDefault();
        }
    });



    // Find interval index covering normalized position x, or -1 for empty space.
    function findIntervalAt(x) {
        for (let i = 0; i < intervals.length; i++) {
            const iv = intervals[i];
            if (x >= iv.x0 && x <= iv.x1) return i;
        }
        return -1;
    }

    // Split interval `idx` at normalized position `atX` (or its midpoint when null).
    function splitIntervalAt(idx, atX = null) {
        if (!intervals || intervals.length === 0) return;
        const targetIv = intervals[idx];
        if (!targetIv) return;
        intervals.sort((a, b) => a.x0 - b.x0);
        const sortedIdx = intervals.indexOf(targetIv);
        if (sortedIdx < 0) return;

        const curIv = intervals[sortedIdx];
        const len = curIv.x1 - curIv.x0;
        if (len <= 0.0002) return;

        const rawX = (atX !== null && Number.isFinite(atX)) ? atX : (curIv.x0 + curIv.x1) / 2;
        const splitX = parseFloat(rawX.toFixed(4));
        if (splitX <= curIv.x0 + 0.0001 || splitX >= curIv.x1 - 0.0001) return;

        const t = (splitX - curIv.x0) / len;
        const midColor = [
            curIv.color0[0] + (curIv.color1[0] - curIv.color0[0]) * t,
            curIv.color0[1] + (curIv.color1[1] - curIv.color0[1]) * t,
            curIv.color0[2] + (curIv.color1[2] - curIv.color0[2]) * t,
            curIv.color0[3] + (curIv.color1[3] - curIv.color0[3]) * t,
        ];

        const leftIv = {
            x0: curIv.x0,
            x1: splitX,
            color0: [...curIv.color0],
            color1: [...midColor],
        };

        const rightIv = {
            x0: splitX,
            x1: curIv.x1,
            color0: [...midColor],
            color1: [...curIv.color1],
        };

        intervals.splice(sortedIdx, 1, leftIv, rightIv);
        selectedIndex = sortedIdx + 1;
        notifyUpdate();
    }

    // Split current interval into 2 equal-length sub-intervals with linearly interpolated midpoint colors
    function splitCurrentInterval() {
        splitIntervalAt(selectedIndex, null);
    }

    // Compute the empty gap [gapStart, gapEnd] and its adjacent intervals around x.
    function gapBoundsAt(x) {
        let gapStart = 0.0;
        let gapEnd = 1.0;
        let leftIv = null;
        let rightIv = null;
        for (const iv of intervals) {
            if (iv.x1 <= x + 1e-6 && (!leftIv || iv.x1 > gapStart)) {
                gapStart = iv.x1;
                leftIv = iv;
            }
            if (iv.x0 >= x - 1e-6 && (!rightIv || iv.x0 < gapEnd)) {
                gapEnd = iv.x0;
                rightIv = iv;
            }
        }
        return { gapStart, gapEnd, leftIv, rightIv };
    }

    function copyRgba(c, fallback) {
        if (!c) return [...fallback];
        return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, c[3] ?? 1];
    }

    // Create a new interval spanning the full gap [gapStart, gapEnd], blending from
    // leftIv.color1 to rightIv.color0 (copying the single neighbor at outer edges).
    function fillGap(gapStart, gapEnd, leftIv, rightIv) {
        const newX0 = parseFloat(gapStart.toFixed(4));
        const newX1 = parseFloat(gapEnd.toFixed(4));
        if (newX1 <= newX0 + 0.0001) return false;

        const color0 = leftIv
            ? copyRgba(leftIv.color1, [0, 0, 0, 1])
            : copyRgba(rightIv?.color0, [0, 0, 0, 1]);
        const color1 = rightIv
            ? copyRgba(rightIv.color0, [1, 1, 1, 1])
            : copyRgba(leftIv?.color1, [1, 1, 1, 1]);

        const newIv = { x0: newX0, x1: newX1, color0, color1 };
        intervals.push(newIv);
        intervals.sort((a, b) => a.x0 - b.x0);
        selectedIndex = intervals.indexOf(newIv);
        notifyUpdate();
        return true;
    }

    // Add a new interval spanning the full empty gap containing clickX.
    function addIntervalAt(clickX) {
        if (!intervals || intervals.length === 0) {
            fillGap(0.0, 1.0, null, null);
            return;
        }
        intervals.sort((a, b) => a.x0 - b.x0);
        const { gapStart, gapEnd, leftIv, rightIv } = gapBoundsAt(clickX);
        fillGap(gapStart, gapEnd, leftIv, rightIv);
    }

    function openIntervalContextMenu(e, explicitIndex, rectEl) {
        e.preventDefault();
        e.stopPropagation();
        focusEditor();
        const rect = rectEl.getBoundingClientRect();
        const clickX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
        const hitIndex = explicitIndex >= 0 ? explicitIndex : findIntervalAt(clickX);

        if (hitIndex >= 0 && intervals[hitIndex]) {
            selectInterval(hitIndex, 'bar');
            const iv = intervals[hitIndex];
            const splitX = parseFloat(clickX.toFixed(4));
            const canSplitHere = splitX > iv.x0 + 0.0001 && splitX < iv.x1 - 0.0001;
            showPopupMenu({
                x: e.clientX,
                y: e.clientY,
                items: [
                    {
                        label: 'remove interval',
                        disabled: intervals.length <= 1,
                        action: () => removeSelectedInterval(),
                    },
                    {
                        label: 'split here',
                        disabled: !canSplitHere,
                        action: () => splitIntervalAt(selectedIndex, splitX),
                    },
                ],
            });
            return;
        }

        const { gapStart, gapEnd } = gapBoundsAt(clickX);
        showPopupMenu({
            x: e.clientX,
            y: e.clientY,
            items: [
                {
                    label: 'add interval',
                    disabled: (gapEnd - gapStart) <= 0.0001,
                    action: () => addIntervalAt(clickX),
                },
            ],
        });
    }

    // Add interval helper: fills the full empty gap immediately after the current active interval,
    // transitioning from the current interval's right color to the next interval's left color.
    // If available space after current interval is zero (<= 0.0001), the request is ignored.
    function addNewIntervalAfterSelected() {
        if (!intervals || intervals.length === 0) {
            fillGap(0.0, 1.0, null, null);
            return;
        }

        intervals.sort((a, b) => a.x0 - b.x0);
        if (!intervals[selectedIndex]) {
            selectedIndex = 0;
        }

        const curIv = intervals[selectedIndex];
        const nextIv = (selectedIndex < intervals.length - 1) ? intervals[selectedIndex + 1] : null;
        const nextStart = nextIv ? nextIv.x0 : 1.0;
        fillGap(curIv.x1, nextStart, curIv, nextIv);
    }

    // Render Canvas Preview Strip
    function renderPreview() {
        const pixelRatio = window.devicePixelRatio || 1;
        const widthCss = previewWrapper.clientWidth || 400;

        if (showRuler) {
            rulerCanvas.style.display = 'block';
            rulerCanvas.style.width = widthCss + 'px';
            rulerCanvas.style.height = '30px';
            previewCanvas.style.height = '48px';
        } else {
            rulerCanvas.style.display = 'none';
            previewCanvas.style.height = '78px';
        }
        previewCanvas.style.width = widthCss + 'px';

        const previewHeightCss = showRuler ? 48 : 78;
        const rulerHeightCss = 30;

        const widthReal = Math.round(widthCss * pixelRatio);
        const previewHeightReal = Math.round(previewHeightCss * pixelRatio);
        const rulerHeightReal = Math.round(rulerHeightCss * pixelRatio);

        previewCanvas.width = widthReal;
        previewCanvas.height = previewHeightReal;

        if (showRuler) {
            rulerCanvas.width = widthReal;
            rulerCanvas.height = rulerHeightReal;
        }

        const ctx = previewCanvas.getContext('2d');
        const imgData = ctx.createImageData(widthReal, previewHeightReal);
        const buf = imgData.data;

        const checkerSize = Math.round(8 * pixelRatio);

        for (let x = 0; x < widthReal; x++) {
            const t = (widthReal > 1) ? x / (widthReal - 1) : 0;
            const color = sampleColormapAt(intervals, t);

            const r = Math.round(color[0] * 255);
            const g = Math.round(color[1] * 255);
            const b = Math.round(color[2] * 255);
            const a = Math.max(0, Math.min(1, color[3] ?? 1.0));

            for (let y = 0; y < previewHeightReal; y++) {
                const off = (y * widthReal + x) * 4;

                let bgR = 255, bgG = 255, bgB = 255;
                if (bgMode === 'checker') {
                    const isEven = (Math.floor(x / checkerSize) + Math.floor(y / checkerSize)) % 2 === 0;
                    const val = isEven ? 210 : 255;
                    bgR = val; bgG = val; bgB = val;
                } else if (bgMode === 'black') {
                    bgR = 0; bgG = 0; bgB = 0;
                } else if (bgMode === 'white') {
                    bgR = 255; bgG = 255; bgB = 255;
                }

                buf[off]     = Math.round(r * a + bgR * (1 - a));
                buf[off + 1] = Math.round(g * a + bgG * (1 - a));
                buf[off + 2] = Math.round(b * a + bgB * (1 - a));
                buf[off + 3] = 255;
            }
        }

        ctx.putImageData(imgData, 0, 0);

        // Draw vertical lines at interval boundaries in real pixels
        ctx.lineWidth = Math.max(1, Math.round(pixelRatio));
        for (let i = 0; i < intervals.length; i++) {
            const iv = intervals[i];
            const px0 = Math.round(iv.x0 * widthReal);
            const px1 = Math.round(iv.x1 * widthReal);

            ctx.strokeStyle = (i === selectedIndex) ? '#ffff00' : 'rgba(0,0,0,0.5)';
            ctx.beginPath();
            ctx.moveTo(px0 + 0.5, 0);
            ctx.lineTo(px0 + 0.5, previewHeightReal);
            ctx.moveTo(px1 + 0.5, 0);
            ctx.lineTo(px1 + 0.5, previewHeightReal);
            ctx.stroke();
        }

        // Draw Ruler below preview in real device pixels (theme-aware)
        if (showRuler) {
            const rulerCtx = rulerCanvas.getContext('2d');
            let dark = false;
            try { dark = typeof getResolvedTheme === 'function' && getResolvedTheme() === 'dark'; } catch (_) {}
            let bgFill = dark ? '#222731' : '#e8e8e8';
            let txtFill = dark ? '#e2e8f0' : '#222222';
            let strokeCol = dark ? '#94a3b8' : '#555555';
            if (typeof window !== 'undefined' && window.getComputedStyle && document.documentElement) {
                try {
                    const cs = window.getComputedStyle(document.documentElement);
                    bgFill    = cs.getPropertyValue('--bg-input').trim()      || bgFill;
                    txtFill   = cs.getPropertyValue('--text-primary').trim()  || txtFill;
                    strokeCol = cs.getPropertyValue('--text-secondary').trim() || strokeCol;
                } catch (_) {}
            }
            drawHorizontalRuler(rulerCtx, rulerCanvas, {
                rulerXmin:      minValue,
                rulerXmax:      maxValue,
                hasRuler:       true,
                hasLeftRuler:   false,
                hasGrid:        false,
                pixelRatio:     pixelRatio,
                minInterval:    8,
                backgroundFill: bgFill,
                textFill:       txtFill,
                gridStroke:     strokeCol,
            });
        }
    }

    // Render Timeline Track & Handles
    function renderTrackAndHandles() {
        trackContainer.querySelectorAll('.colormap-interval-bar, .colormap-handle').forEach(el => el.remove());

        intervals.forEach((iv, i) => {
            const isSel = (i === selectedIndex);

            // Interval Bar
            const bar = document.createElement('div');
            bar.className = isSel ? 'colormap-interval-bar selected' : 'colormap-interval-bar';
            bar.style.left = `${iv.x0 * 100}%`;
            bar.style.width = `${(iv.x1 - iv.x0) * 100}%`;
            bar.style.background = `linear-gradient(to right, ${rgbaToHex(iv.color0)}, ${rgbaToHex(iv.color1)})`;

            bar.onclick = (e) => { e.stopPropagation(); selectInterval(i, 'bar'); };
            bar.onpointerdown = (e) => {
                if (e.button !== undefined && e.button !== 0) return;
                e.preventDefault(); e.stopPropagation();
                focusEditor();
                selectInterval(i, 'bar');
                const rect = trackContainer.getBoundingClientRect();
                handleBarDrag(i, e.clientX, rect.width);
            };
            bar.addEventListener('contextmenu', (e) => openIntervalContextMenu(e, i, trackContainer));
            trackContainer.appendChild(bar);

            // Handle x0
            const h0 = document.createElement('div');
            h0.className = (isSel && selectedHandle === 'x0') ? 'colormap-handle selected active' : (isSel ? 'colormap-handle selected' : 'colormap-handle');
            h0.style.left = `${iv.x0 * 100}%`;
            h0.onpointerdown = (e) => {
                if (e.button !== undefined && e.button !== 0) return;
                e.preventDefault(); e.stopPropagation();
                focusEditor();
                selectInterval(i, 'x0');
                const rect = trackContainer.getBoundingClientRect();
                handleEndpointDrag(i, 'x0', rect.left, rect.width);
            };
            h0.addEventListener('contextmenu', (e) => openIntervalContextMenu(e, i, trackContainer));
            trackContainer.appendChild(h0);

            // Handle x1
            const h1 = document.createElement('div');
            h1.className = (isSel && selectedHandle === 'x1') ? 'colormap-handle selected active' : (isSel ? 'colormap-handle selected' : 'colormap-handle');
            h1.style.left = `${iv.x1 * 100}%`;
            h1.onpointerdown = (e) => {
                if (e.button !== undefined && e.button !== 0) return;
                e.preventDefault(); e.stopPropagation();
                focusEditor();
                selectInterval(i, 'x1');
                const rect = trackContainer.getBoundingClientRect();
                handleEndpointDrag(i, 'x1', rect.left, rect.width);
            };
            h1.addEventListener('contextmenu', (e) => openIntervalContextMenu(e, i, trackContainer));
            trackContainer.appendChild(h1);
        });
    }

    // Update Controls Panel with selected interval values
    function updateControls() {
        if (!intervals[selectedIndex]) {
            selectedIndex = 0;
        }

        const iv = intervals[selectedIndex];
        if (!iv) return;

        x0Controller.updateDisplay();
        x1Controller.updateDisplay();

        startColorInput.setValue(rgbaToHex(iv.color0));
        endColorInput.setValue(rgbaToHex(iv.color1));

        delBtn.disabled = (intervals.length <= 1);
    }

    // Notify state changes
    function notifyUpdate(skipCallback = false) {
        rebuildData(intervals, colormap);
        updateControls();
        renderPreview();
        renderTrackAndHandles();
        if (!skipCallback && onChangeCallback) {
            onChangeCallback(colormap);
        }
    }

    // Re-render theme-aware ruler on Light/Dark theme switch
    if (typeof onThemeChange === 'function') {
        onThemeChange(() => {
            if (win.isVisible && win.isVisible()) renderPreview();
        });
    }

    // Handle Window Resize Observer to re-layout preview & handles
    const resizeObs = new ResizeObserver(() => {
        renderPreview();
        renderTrackAndHandles();
    });
    resizeObs.observe(previewWrapper);

    // Initial render
    updateControls();
    setTimeout(() => {
        renderPreview();
        renderTrackAndHandles();
        if (!win.isVisible || win.isVisible()) focusEditor();
    }, 50);

    return {
        window: win,
        getColormap: () => colormap,
        reverse: () => reverseIntervals(),
        setColormap: (newCm) => {
            if (!newCm) return;
            colormap.data = newCm.data ? [...newCm.data] : null;
            colormap.name = newCm.name;
            if (newCm.intervals) {
                intervals = JSON.parse(JSON.stringify(newCm.intervals));
            } else {
                intervals = convertPointsToIntervals(colormap.data);
            }
            colormap.intervals = intervals;
            selectedIndex = 0;
            notifyUpdate(true);
        },
        setRange: (minV, maxV) => {
            minValue = (minV !== undefined) ? minV : 0.0;
            maxValue = (maxV !== undefined) ? maxV : 1.0;
            if (x0Controller && x0Controller.min) x0Controller.min(minValue);
            if (x0Controller && x0Controller.max) x0Controller.max(maxValue);
            if (x1Controller && x1Controller.min) x1Controller.min(minValue);
            if (x1Controller && x1Controller.max) x1Controller.max(maxValue);
            updateControls();
            renderPreview();
        },
        setVisible: (visible) => {
            win.setVisible(visible);
            if (visible) focusEditor();
        },
        destroy: () => {
            resizeObs.disconnect();
            win.interior.innerHTML = '';
            if (onCloseCallback) onCloseCallback();
        }
    };
}
