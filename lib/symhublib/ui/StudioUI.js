//
//  StudioUI.js: docked full-viewport workspace UI builder for SymRenderer.
//
//  Layout (via uilib DockShell):
//   - Row 1: TopBarPart (SymmHub switcher, document title, Files/Windows, playback, Record, Export, Theme, Fullscreen, Inspector toggle)
//   - Row 2: Full-width contextual PropertyBar (no hint line — hints move to StatusBarPart)
//   - Row 3: Left vertical ToolPalette rail | Full-bleed unobstructed Canvas stage | Resizable Right Inspector Dock (tabs, Top/Bottom Split, Undock-to-float)
//   - Row 4: Smart collapsible Bottom Samples Drawer (open on bare app pages, collapsed when opened with #preset/#params)
//   - Row 5: Bottom StatusBarPart (full-width tool hint, symmetry symbol, view width w, world (x, y), FPS, Samples toggle)
//
//  uiOptions:
//    skin                  entries laid over DEFAULT_SKIN
//    tools                 renderer tool names shown in left rail (after pattern tools)
//    startTool             initial active tool name
//    visualizationWindow   dock Visualization Layers as its own inspector tab
//    symmetryWindow        dock Symmetry as its own inspector tab
//    transformsWindow      dock Conformal Transformations as its own inspector tab
//    patternPanel          optional (host) => { id, label, title?, window } for app-specific tab
//    defaultTab            initial primary right-dock tab id (e.g. 'layers', 'symmetry', 'settings')
//    defaultSplitTab       optional initial secondary split tab id (e.g. 'style')
//    panels                extra floating panels (e.g. [DataPlotPanel]); TimingPanel is always added
//    menuBuilder           (gui, params) => void for Settings tab
//    leaveOut              extra top-level param keys to omit from Settings tab
//

import {
    DEFAULT_SKIN,
    mergeSkin,
    getHashParams,
    scaleByPixelRatio,
    initTheme,
    createDockShell,
    createToolPalette,
    createPropertyBar,
    createSettingsWindow,
    createGlobalOptionsWindow,
    createDocumentWindows,
    createToolWindows,
    createTopBarPart,
    createStatusBarPart,
    addOwnTools,
    addPanels,
    listenContextMenu,
    createProducersPanel,
} from '../modules.js';

const DEFAULT_STUDIO_TOOLS = ['move', 'patternTransform', 'symmetry'];

const TAB_ICONS = {
    producers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="1.8"/><rect x="13" y="3" width="8" height="8" rx="1.8"/><rect x="3" y="13" width="8" height="8" rx="1.8"/><path d="M17 13v8M13 17h8"/></svg>',
    visualization: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
    symmetry: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="2.2"/><path d="M12 2.5v5.2M12 16.3v5.2M3.8 7.2l4.5 2.6M15.7 14.2l4.5 2.6M20.2 7.2l-4.5 2.6M8.3 14.2l-4.5 2.6"/><circle cx="12" cy="12" r="9.2" stroke-opacity="0.45"/></svg>',
    transforms: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6,4.5 18,4.5 21,19.5 3,19.5"/><path d="M4.5 12h15M12 4.5v15"/><circle cx="6" cy="4.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="18" cy="4.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="21" cy="19.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="3" cy="19.5" r="1.4" fill="currentColor" stroke="none"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.1M12 19.1v2.1M4.9 4.9l1.5 1.5M17.6 17.6l1.5 1.5M2.8 12h2.1M19.1 12h2.1M4.9 19.1l1.5-1.5M17.6 6.4l1.5-1.5"/><circle cx="12" cy="12" r="7.1" stroke-opacity="0.65"/></svg>',
    layers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 3 8l9 5 9-5-9-5Z"/><path d="m3 12.5 9 5 9-5"/><path d="m3 17 9 5 9-5"/></svg>',
    style: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18h1.5a2.3 2.3 0 0 0 0-4.6H12a1.8 1.8 0 0 1 0-3.6h4.5A4.5 4.5 0 0 0 21 8.3C21 5.3 16.9 3 12 3Z"/><circle cx="8" cy="10" r="1.1" fill="currentColor" stroke="none"/><circle cx="11.5" cy="7.2" r="1.1" fill="currentColor" stroke="none"/><circle cx="15.5" cy="8.4" r="1.1" fill="currentColor" stroke="none"/></svg>',
    simulation: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12c2.5-5 5-5 7.5 0s5 5 7.5 0 3.5-4 5-2"/></svg>',
    pattern: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="9.5" r="1.6"/><path d="m21 16-5-5-8 9"/></svg>',
    attractor: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 12c0-3 2.2-5 4.8-5 2.7 0 4.2 2.2 5.4 5 1.2 2.8 2.7 5 4.8 5"/><path d="M17 12c0 3-2.2 5-4.8 5-2.7 0-4.2-2.2-5.4-5C5.6 9.2 4.1 7 2 7"/></svg>',
};

const NOT_TYPED_INPUTS = /^(button|image|submit|reset|checkbox|radio|color|file)$/;

function isTypingTarget(t) {
    if (!t) return false;
    if (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return true;
    return t.tagName === 'INPUT' && !NOT_TYPED_INPUTS.test(t.type);
}

function panelIdFromLabel(label) {
    return String(label || 'panel').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
}

function create(host, uiOptions = {}) {
    initTheme();
    const hash = getHashParams() || {};
    const skin = mergeSkin(DEFAULT_SKIN, uiOptions.skin, hash.skin);
    const hasInitialDoc = !!(hash.preset || hash.params);

    host.configure({ startTool: uiOptions.startTool, toolBar: true, spacePan: true });

    let topBar = null;
    let statusBar = null;
    let settings = null;
    let windows = null;
    let symPanelAdded = false;
    let started = false;

    function formatCanvasSize(cssW, cssH) {
        const display = started ? host.getParams?.()?.display : null;
        const mode = display?.canvasSize?.getValue ? display.canvasSize.getValue() : null;
        if (mode && mode !== 'Fit To Window') {
            const [cw, ch] = host.view.canvasSize();
            if (cw > 0 && ch > 0) {
                return {
                    text:  `${cw} \u00D7 ${ch}`,
                    title: `Canvas size: ${cw} \u00D7 ${ch} px (window ${cssW} \u00D7 ${cssH} CSS px)`,
                };
            }
        }
        const mult = display?.sizeMultiplier?.getValue ? (display.sizeMultiplier.getValue() || 1) : 1;
        const pxW = Math.max(1, mult * scaleByPixelRatio(cssW));
        const pxH = Math.max(1, mult * scaleByPixelRatio(cssH));
        const same = pxW === cssW && pxH === cssH;
        return {
            text:  `${pxW} \u00D7 ${pxH}`,
            title: same
                ? `Canvas size: ${pxW} \u00D7 ${pxH} px`
                : `Canvas render size: ${pxW} \u00D7 ${pxH} px (${cssW} \u00D7 ${cssH} CSS px)`,
        };
    }

    const shell = createDockShell({
        storagePrefix:     host.storageKey('studio'),
        defaultTab:        uiOptions.defaultTab || null,
        defaultSplitTab:   uiOptions.defaultSplitTab || null,
        defaultDrawerOpen: !hasInitialDoc,
        formatCanvasSize,
        onStageResize:     () => host.canvasResized(),
        onLayoutChange:    () => {
            if (topBar) topBar.refresh();
            if (statusBar) statusBar.refresh();
        },
    });

    addOwnTools(host, {
        skin,
        canShowTransforms:  () => !!(windows && windows.hasTransforms()),
        showTransforms:     () => { if (windows && windows.hasTransforms()) shell.activateTab('transforms'); },
        openSymmetryWindow: () => {
            if (symPanelAdded) shell.activateTab('symmetry', { open: false });
            else if (windows) windows.openSymmetry();
        },
    });

    addPanels(host, uiOptions);
    createGlobalOptionsWindow(host);
    // StudioUI mounts samples into the collapsible bottom drawer on 'ready'
    const documents = createDocumentWindows(host, { samples: false });
    listenContextMenu(host);
    host.addEventListener('settingsToggleRequested', () => {
        if (!settings) return;
        const p = shell.getPanels().find(x => x.id === 'settings');
        if (p && p.docked) {
            if (shell.isRightOpen() && shell.getState().activeTab === 'settings') {
                shell.setRightOpen(false);
            } else {
                shell.activateTab('settings');
            }
        } else {
            settings.toggle();
        }
    });

    const nav = host.getNavigator();
    const transformsWindow = !!(uiOptions.transformsWindow && nav.getProjection && nav.getProjection()
                                && nav.getProjection().getMaps);
    if (transformsWindow) nav.getParams().projection.createUI = () => {};

    host.addEventListener('start', () => {
        started = true;
        const pattern = host.getPattern();
        const visWindow = !!(uiOptions.visualizationWindow && host.getVisualization().addListener);
        const symWindow = !!uiOptions.symmetryWindow;

        // ── Left vertical ToolPalette rail ───────────────────────────────────
        const wantedTools = uiOptions.tools || DEFAULT_STUDIO_TOOLS;
        function buildToolList() {
            const allTools = host.getTools();
            const out = [];
            const patternTools = allTools.filter(t => t.owner === 'pattern').map(({ name, tool }) => ({
                name,
                label: tool.label || tool.name,
                key:   tool.key,
                icon:  tool.icon || skin.images.draw,
                group: tool.group || 'pattern',
            }));
            out.push(...patternTools);
            for (const name of wantedTools) {
                const entry = allTools.find(t => t.name === name && t.owner === 'renderer');
                if (!entry) continue;
                const t = entry.tool;
                out.push({ name, label: t.label, key: t.key, icon: t.icon, group: t.group || 'view' });
            }
            return out;
        }
        const tools = buildToolList();

        const palette = tools.length
            ? createToolPalette({
                container: shell.leftRail,
                tools,
                onSelect:  (name) => host.setTool(name, true),
            })
            : null;

        // ── Full-width contextual PropertyBar (Row 2) ────────────────────────
        const toolBadge = document.createElement('span');
        toolBadge.className = 'studio-propbar__tool';
        shell.propertyBar.appendChild(toolBadge);

        const bar = createPropertyBar({
            container: shell.propertyBar,
            hint:      false,
            singleRow: true,
        });

        // Pattern's own tool UI (e.g. SymDraw left-rail SwatchPair, or legacy Style & Layers windows)
        const onlyPalette = uiOptions.toolUIWindows === false;
        let toolUI = pattern.createToolUI
            ? pattern.createToolUI({ paletteBottom: palette ? palette.bottom : null, onlyPalette })
            : null;
        let toolUIPattern = toolUI ? pattern : null;

        function syncPaletteBottom() {
            const activePattern = host.getPattern();
            if (activePattern === toolUIPattern) return;
            try { toolUI?.dispose?.(); } catch (_) { /* ignore */ }
            if (palette && palette.bottom) palette.bottom.replaceChildren();
            toolUI = activePattern?.createToolUI
                ? activePattern.createToolUI({ paletteBottom: palette ? palette.bottom : null, onlyPalette: true })
                : null;
            toolUIPattern = toolUI ? activePattern : null;
        }

        // Tool windows (Visualization, Symmetry, Transformations)
        windows = createToolWindows(host, {
            visualization: visWindow,
            symmetry:      symWindow,
            transforms:    transformsWindow,
        });

        // Optional app-specific pattern panel (e.g. Simulation / Attractor tab)
        const patternPanel = typeof uiOptions.patternPanel === 'function'
            ? uiOptions.patternPanel(host)
            : uiOptions.patternPanel || null;

        // Dynamic multi-producer panel (exposed on StudioUI pages by default)
        const producersPanel = (uiOptions.producersPanel !== false && host.getPatternManager && host.getProducerRegistry)
            ? createProducersPanel(host)
            : null;

        // Settings window (always available as the 'Settings' tab)
        const leaveOut = [
            ...(uiOptions.leaveOut || []),
            ...(visWindow ? ['visualization'] : []),
            ...(symWindow ? ['symmetry'] : []),
        ];
        settings = createSettingsWindow(host, {
            storageId:   host.storageKey('settings_window'),
            startHidden: false,
            menuBuilder: uiOptions.menuBuilder,
            leaveOut,
        });

        // ── Dock inspector panels into the right sidebar ─────────────────────
        // Pattern windows first (put Layers before Style when both exist)
        const patternWins = [...(toolUI?.windows || [])];
        patternWins.sort((a, b) => {
            const rank = (x) => (panelIdFromLabel(x.label) === 'layers' ? 0 : 1);
            return rank(a) - rank(b);
        });
        for (const entry of patternWins) {
            if (!entry.window) continue;
            const id = panelIdFromLabel(entry.label);
            shell.addPanel({
                id,
                label:   entry.label,
                title:   entry.title || entry.label,
                tooltip: entry.tooltip || entry.label,
                icon:    entry.icon || TAB_ICONS[id] || '',
                window:  entry.window,
            });
        }

        if (patternPanel && patternPanel.window) {
            const id = patternPanel.id || panelIdFromLabel(patternPanel.label);
            shell.addPanel({
                id,
                label:   patternPanel.label,
                title:   patternPanel.title || patternPanel.label,
                tooltip: patternPanel.tooltip || patternPanel.label,
                icon:    patternPanel.icon || TAB_ICONS[id] || '',
                window:  patternPanel.window,
            });
        }

        if (producersPanel && producersPanel.window) {
            const id = producersPanel.id || 'producers';
            const label = producersPanel.label || 'Producers';
            shell.addPanel({
                id,
                label,
                title:   producersPanel.title || 'Dynamic pattern producers',
                tooltip: label,
                icon:    producersPanel.icon || TAB_ICONS[id] || '',
                window:  producersPanel.window,
            });
        }

        const toolEntries = windows.entries();
        const visEntry = toolEntries.find(e => e.label === 'Visualization' && e.window);
        const symEntry = toolEntries.find(e => e.label === 'Symmetry' && e.window);
        const xfmEntry = toolEntries.find(e => e.label === 'Transformations' && e.window);

        if (visEntry) {
            shell.addPanel({
                id:      'visualization',
                label:   'Visual',
                title:   visEntry.title,
                tooltip: 'Visual',
                icon:    TAB_ICONS.visualization,
                window:  visEntry.window,
            });
        }
        if (symEntry) {
            symPanelAdded = true;
            shell.addPanel({
                id:      'symmetry',
                label:   'Symmetry',
                title:   symEntry.title,
                tooltip: 'Symmetry',
                icon:    TAB_ICONS.symmetry,
                window:  symEntry.window,
            });
        }
        if (xfmEntry) {
            shell.addPanel({
                id:      'transforms',
                label:   'Transforms',
                title:   xfmEntry.title,
                tooltip: 'Transforms',
                icon:    TAB_ICONS.transforms,
                window:  xfmEntry.window,
            });
        }

        shell.addPanel({
            id:      'settings',
            label:   'Settings',
            title:   'All renderer and pattern parameters',
            tooltip: 'Settings',
            icon:    TAB_ICONS.settings,
            window:  settings.window,
        });
        shell.reconcileSavedTabs?.();

        // ── Wire Tool Events & Single-Key Shortcuts ──────────────────────────
        host.addEventListener('activeProducerChanged', () => {
            if (palette) {
                palette.setTools(buildToolList());
                palette.setActive(host.getToolName());
            }
            syncPaletteBottom();
            const curTool = host.getTool(host.getToolName());
            toolBadge.textContent = curTool ? (curTool.label || curTool.name) : host.getToolName();
            bar.setControls(curTool && curTool.getProperties ? curTool.getProperties() : []);
            if (producersPanel) producersPanel.refresh?.();
        });
        host.addEventListener('toolChanged', (e) => {
            if (palette) palette.setActive(e.name);
            const tool = host.getTool(e.name);
            toolBadge.textContent = tool ? (tool.label || tool.name) : e.name;
            bar.setControls(tool && tool.getProperties ? tool.getProperties() : []);
        });
        host.addEventListener('toolBarRefresh', () => bar.refresh());
        host.addEventListener('toolStateChanged', () => {
            bar.refresh();
            if (toolUI && toolUI.refresh) toolUI.refresh();
            if (producersPanel) producersPanel.refresh?.();
        });

        window.addEventListener('keydown', (e) => {
            if (isTypingTarget(e.target) || e.isConsumed || e.repeat) return;
            if (e.code === 'Space' && !e.ctrlKey && !e.altKey && !e.metaKey) return;
            if (palette) {
                const name = palette.toolForKey(e);
                if (name) {
                    if (name !== host.getToolName()) host.setTool(name, true);
                    e.isConsumed = true;
                    e.preventDefault();
                    host.refreshToolUI();
                    return;
                }
            }
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            // Simulation / animation playback shortcuts (only when no palette tool claimed the key)
            if (host.canAnimate()) {
                if (e.code === 'KeyP' && !e.shiftKey) {
                    host.toggleRun();
                    e.isConsumed = true;
                    e.preventDefault();
                    return;
                }
                if (e.code === 'Period' && !e.shiftKey && pattern && typeof pattern.singleStep === 'function') {
                    pattern.singleStep();
                    host.scheduleRepaint();
                    e.isConsumed = true;
                    e.preventDefault();
                    return;
                }
                if (e.code === 'KeyR' && e.shiftKey) {
                    host.restart();
                    e.isConsumed = true;
                    e.preventDefault();
                    return;
                }
            }
            if (e.code === 'KeyI' && e.shiftKey && pattern && typeof pattern.initSimulation === 'function') {
                host.initSimulation();
                e.isConsumed = true;
                e.preventDefault();
            }
        });

        // ── Top Bar & Bottom Status Bar ──────────────────────────────────────
        topBar = createTopBarPart(host, {
            shell,
            skin,
            documents,
            recording:     uiOptions.recording,
            onResetLayout: () => shell.resetLayout(),
        });

        statusBar = createStatusBarPart(host, { shell });
        host.refreshToolUI();
    });

    host.addEventListener('titleChanged', (e) => {
        shell.setCanvasTitle(e?.title || 'Canvas');
    });

    let lastBadgeW = 0;
    let lastBadgeH = 0;
    let lastBadgeCssW = 0;
    let lastBadgeCssH = 0;
    host.addEventListener('frameRendered', () => {
        if (!shell.isCanvasFloating()) {
            lastBadgeW = 0;
            return;
        }
        const [cw, ch] = host.view.canvasSize();
        const cssW = Math.round(shell.canvasHost.clientWidth || 0);
        const cssH = Math.round(shell.canvasHost.clientHeight || 0);
        if (cw === lastBadgeW && ch === lastBadgeH && cssW === lastBadgeCssW && cssH === lastBadgeCssH) return;
        lastBadgeW = cw;
        lastBadgeH = ch;
        lastBadgeCssW = cssW;
        lastBadgeCssH = cssH;
        const same = cw === cssW && ch === cssH;
        shell.setCanvasSizeLabel(
            `${cw} \u00D7 ${ch}`,
            same
                ? `Canvas size: ${cw} \u00D7 ${ch} px`
                : `Canvas render size: ${cw} \u00D7 ${ch} px (${cssW} \u00D7 ${cssH} CSS px)`
        );
    });

    host.addEventListener('ready', () => {
        const samplesWin = documents.ensureSamplesWindow();
        if (samplesWin) {
            shell.setBottomDrawer(samplesWin, {
                title:     'Samples',
                startOpen: !hasInitialDoc,
            });
        }
        if (topBar) topBar.refresh();
        if (statusBar) statusBar.refresh();
        host.canvasResized();
    });

    return {
        canvasHost: () => shell.canvasHost,
    };
}

export const StudioUI = { create };
