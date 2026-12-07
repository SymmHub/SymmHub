//
//  SimpleUI.js: a UI builder of SymRenderer (docs/symrenderer_refactor_plan.md
//  section 4.2 and phase 4) for a page that is mostly its picture: the canvas on the
//  page, the toolbox over it, the settings hidden at the start (the toolbox's first
//  button shows them) and the samples window made only when asked for. Put together
//  from the parts in ui/parts/, as ClassicUI.
//
//  uiOptions:
//    skin          entries laid over DEFAULT_SKIN (ui/SymRendererSkin.js)
//    panels        the page's panels, e.g. [DataPlotPanel] (the timing panel is always there)
//    menuBuilder   (gui, params) => void: the app's own layout of the settings panel
//
import {
    DEFAULT_SKIN,
    RELEASE_ID,
    mergeSkin,
    getHashParams,
    initTheme,
    createSettingsWindow,
    createGlobalOptionsWindow,
    createToolboxPart,
    createDocumentWindows,
    addOwnTools,
    addPanels,
    windowsMenuItems,
    listenContextMenu,
    showAboutDialog,
    ensureAboutStyles,
    resolveAppInfo,
} from '../modules.js';

const EUCLIDEAN_GROUP_TYPES = new Set(['Wallpaper', 'Frieze', 'Rosette']);

// the user's switch of the sphere view, the view kept (InversiveNavigator.switchSphereView)
function switchSphere(nav, on) {
    if (!nav.setSphereView || !nav.getSphereView || !!nav.getSphereView() === !!on) return;
    if (nav.switchSphereView) nav.switchSphereView(on);
    else nav.setSphereView(on);
}

function cloneJson(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

/**
 * Classify the active group's geometry for Explore-mode navigation buttons:
 *   'spherical'  -> home, sphere navigation, euclidean navigation
 *   'hyperbolic' -> home, hyperbolic navigation, euclidean navigation
 *   'euclidean'  -> home
 */
export function exploreGeometryFor({ groupType, groupKind, navMode } = {}) {
    if (groupType === 'Spherical') return 'spherical';
    if (EUCLIDEAN_GROUP_TYPES.has(groupType)) return 'euclidean';
    if (groupKind === 'spherical' || groupKind === 'hyperbolic' || groupKind === 'euclidean') {
        return groupKind;
    }
    if (navMode === 'spherical' || navMode === 'hyperbolic') return navMode;
    return 'euclidean';
}

function readExploreGeometry(host, nav) {
    const sym = host.getSymmetryParams ? host.getSymmetryParams() : null;
    const groupType = sym?.groupType?.getValue ? sym.groupType.getValue() : '';
    const groupKind = nav?.groupAbsolute ? nav.groupAbsolute()?.kind : undefined;
    const navMode = nav?.getMode ? nav.getMode() : undefined;
    return exploreGeometryFor({ groupType, groupKind, navMode });
}

function create(host, uiOptions = {}) {
    initTheme();
    // the skin: the page's entries (its address, #{"skin":{...}}) over the app's
    const skin = mergeSkin(DEFAULT_SKIN, uiOptions.skin, getHashParams().skin);
    let noToolbar = uiOptions.toolbar === false;
    try {
        if (new URLSearchParams(globalThis.location?.search || '').get('toolbar') === '0') noToolbar = true;
    } catch (e) { /* no location */ }

    addOwnTools(host, { skin });
    if (noToolbar) {
        return { canvasHost: () => null };
    }

    let settings = null;
    let toolbox = null;
    let initialInversive = null;
    const minimal = !!uiOptions.simpleMinimal;

    function captureInitialInversive() {
        const nav = host.getNavigator ? host.getNavigator() : null;
        const inv = nav?.getPlace ? nav.getPlace()?.inversive : null;
        initialInversive = inv
            ? { itrans: cloneJson(inv.itrans || []), anchored: cloneJson(inv.anchored ?? null) }
            : null;
    }

    function goExploreHome() {
        const nav = host.getNavigator ? host.getNavigator() : null;
        if (!nav) return;
        const restore = () => {
            const invParams = nav.getParams ? nav.getParams()?.inversive : null;
            if (invParams && initialInversive) {
                const cur = nav.getPlace ? (nav.getPlace()?.inversive || {}) : {};
                const wantItrans = initialInversive.itrans || [];
                const wantAnch = initialInversive.anchored ?? null;
                if (JSON.stringify(wantItrans) !== JSON.stringify(cur.itrans || [])
                    || JSON.stringify(wantAnch) !== JSON.stringify(cur.anchored ?? null)) {
                    invParams.itrans.setValue(cloneJson(wantItrans));
                    if (invParams.anchored) invParams.anchored.setValue(cloneJson(wantAnch));
                }
            }
            if (nav.goToDocumentView) nav.goToDocumentView();
            else if (nav.onResetView) nav.onResetView();
        };
        if (nav.goToDocumentView && nav.jumpView) nav.jumpView(restore);
        else restore();
        host.scheduleRepaint();
    }

    function applyExploreDefaultMode() {
        if (!minimal) return;
        const nav = host.getNavigator ? host.getNavigator() : null;
        if (!nav || !nav.setMode || !nav.getMode) return;
        const geo = readExploreGeometry(host, nav);
        if (geo !== 'spherical') return;
        if (nav.getSphereView && nav.getSphereView()) return;
        const curHash = getHashParams() || {};
        const explicitMode = curHash?.params?.tools?.transform?.params?.mode;
        // the screen mode: the canvas pans and zooms (docs/navigation_modes_plan.md)
        if (!explicitMode && nav.getMode() !== 'screen') {
            nav.setMode('screen');
        }
    }

    function syncExploreButtons() {
        if (!minimal || !toolbox) return;
        const nav = host.getNavigator ? host.getNavigator() : null;
        const geo = readExploreGeometry(host, nav);
        const canMode = !!(nav && nav.setMode && nav.getMode);
        const mode = canMode ? nav.getMode() : 'screen';
        const showSph = canMode && geo === 'spherical';
        const showHyp = canMode && geo === 'hyperbolic';
        const showEuc = showSph || showHyp;
        const bSph = toolbox.buttons.nav_spherical;
        const bSte = toolbox.buttons.nav_stereographic;
        const bHyp = toolbox.buttons.nav_hyperbolic;
        const bEuc = toolbox.buttons.nav_euclidean;
        if (bSph) bSph.style.display = showSph ? '' : 'none';
        if (bSte) bSte.style.display = showSph ? '' : 'none';
        if (bHyp) bHyp.style.display = showHyp ? '' : 'none';
        if (bEuc) bEuc.style.display = showEuc ? '' : 'none';
        const sphereOn = !!(nav && nav.getSphereView && nav.getSphereView());
        toolbox.setPressed('nav_spherical', showSph && sphereOn && mode === 'spherical');
        toolbox.setPressed('nav_stereographic', showSph && !sphereOn && mode === 'spherical');
        toolbox.setPressed('nav_hyperbolic', showHyp && mode === 'hyperbolic');
        toolbox.setPressed('nav_euclidean', showEuc && !sphereOn && mode === 'screen');
    }

    // the timing window, and the panels the page asks for (uiOptions.panels)
    addPanels(host, uiOptions);
    createGlobalOptionsWindow(host);
    // the samples window only when asked for (the param 'Samples...', the windows menu)
    const documents = createDocumentWindows(host, { samples: false });
    listenContextMenu(host);
    host.addEventListener('settingsToggleRequested', () => { if (settings) settings.toggle(); });

    host.addEventListener('start', () => {
        if (!minimal) {
            settings = createSettingsWindow(host, {
                storageId:   'symrenderer_settings_window',
                menuBuilder: uiOptions.menuBuilder,
            });
        }
        const nav = host.getNavigator ? host.getNavigator() : null;
        const leadingButtons = [];
        if (minimal && nav && (nav.goToDocumentView || nav.onResetView)) {
            leadingButtons.push({
                name:   'home',
                label:  'Home',
                title:  'Home: reset view to the starting position',
                icon:   skin.icons.resetView,
                action: goExploreHome,
            });
            if (nav.setMode) {
                leadingButtons.push({
                    name:   'nav_spherical',
                    label:  'Sphere navigation',
                    title:  'Sphere navigation: spherical projection and navigation (drags turn the globe)',
                    icon:   skin.icons.sphereGlobe,
                    action: () => {
                        switchSphere(nav, true);
                        nav.setMode('spherical');
                        syncExploreButtons();
                        host.scheduleRepaint();
                    },
                });
                leadingButtons.push({
                    name:   'nav_stereographic',
                    label:  'Stereographic navigation',
                    title:  'Stereographic navigation: drags turn the sphere in stereographic projection (whose equator is the unit circle)',
                    icon:   skin.icons.navSpherical,
                    action: () => {
                        switchSphere(nav, false);
                        nav.setMode('spherical');
                        syncExploreButtons();
                        host.scheduleRepaint();
                    },
                });
                leadingButtons.push({
                    name:   'nav_hyperbolic',
                    label:  'Hyperbolic navigation',
                    title:  'Hyperbolic navigation: drags move the hyperbolic plane of the unit disk',
                    icon:   skin.icons.navHyperbolic,
                    action: () => { nav.setMode('hyperbolic'); syncExploreButtons(); host.scheduleRepaint(); },
                });
                leadingButtons.push({
                    name:   'nav_euclidean',
                    label:  'Euclidean navigation',
                    title:  'Euclidean navigation: flat projection; drags pan and zoom the canvas',
                    icon:   skin.icons.navEuclidean,
                    action: () => {
                        // the flat view and the screen mode (the canvas pans and zooms); Explore's
                        // buttons are redone in phase 4 of docs/navigation_modes_plan.md
                        switchSphere(nav, false);
                        nav.setMode('screen');
                        syncExploreButtons();
                        host.scheduleRepaint();
                    },
                });
            }
            leadingButtons.push({ separator: true });
        }

        // the toolbox's row over the canvas, in no window;
        // minimal (Explore / desktop Live preview) shows Home + geometry nav buttons, Export, Fullscreen, and '?' About
        toolbox = createToolboxPart(host, {
            skin,
            settings,
            leadingButtons,
            settingsButton: !minimal,
            inWindow:       false,
            toolButtons:    !minimal,
            recording:      uiOptions.recording,
            windowsMenu:    minimal ? null : () => windowsMenuItems(host, [], { documents, omit: [settings.window] }),
        });
        host.canvas.container.appendChild(toolbox.container);
        syncExploreButtons();

        // Top-right '?' About / diagnostics button (Explore mode ?ui=simple; omitted in ?ui=bare)
        ensureAboutStyles();
        const aboutBtn = document.createElement('button');
        aboutBtn.type = 'button';
        aboutBtn.className = 'simple-about-btn';
        aboutBtn.title = `About (${RELEASE_ID})`;
        aboutBtn.setAttribute('aria-label', 'About');
        aboutBtn.textContent = '?';
        aboutBtn.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
            if (e.pointerType === 'mouse') e.preventDefault();
        });
        aboutBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            showAboutDialog(host, { ...resolveAppInfo(), uiMode: 'simple' });
        });
        host.canvas.container.appendChild(aboutBtn);
    });

    host.addEventListener('ready', () => {
        if (settings) settings.setVisible(false);
        captureInitialInversive();
        applyExploreDefaultMode();
        syncExploreButtons();
    });
    host.addEventListener('documentLoaded', () => {
        captureInitialInversive();
        applyExploreDefaultMode();
        syncExploreButtons();
    });
    host.addEventListener('viewChanged', syncExploreButtons);
    host.addEventListener('toolBarRefresh', syncExploreButtons);

    return {
        // the canvas on the page
        canvasHost: () => null,
    };
}

export const SimpleUI = { create, exploreGeometryFor };
