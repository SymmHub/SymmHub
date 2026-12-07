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
 * Classify the active group's geometry for Explore-mode navigation buttons
 * (exploreNavButtons): its own navigation mode, 'euclidean', 'spherical' or
 * 'hyperbolic'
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

// Explore's navigation buttons: the screen mode, the mode of the group's own geometry
// and the sphere view's toggle (EXPLORE_GLOBE)
export const EXPLORE_MODE_BUTTONS = {
    screen:     'nav_screen',
    euclidean:  'nav_euclidean',
    spherical:  'nav_spherical',
    hyperbolic: 'nav_hyperbolic',
};
export const EXPLORE_GLOBE = 'nav_globe';

/**
 * Explore's navigation buttons (docs/navigation_modes_plan.md D7, phase 4), the
 * modes free of the display: the screen mode (the picture pans and zooms, the
 * document stays) and the mode of the group's own geometry (geo, exploreGeometryFor),
 * each pressed when it is the navigator's mode; the sphere view's toggle beside
 * them, pressed when the globe shows. Neither sets the other.
 *   canMode    the navigator has modes (setMode, getMode)
 *   canSphere  it has the sphere view
 * Returns { shown: {name: bool}, pressed: {name: bool} } over the buttons' names
 */
export function exploreNavButtons({ geo, mode, sphere, canMode = true, canSphere = true } = {}) {
    const shown = {}, pressed = {};
    for (const [m, name] of Object.entries(EXPLORE_MODE_BUTTONS)) {
        shown[name] = canMode && (m === 'screen' || m === geo);
        pressed[name] = shown[name] && mode === m;
    }
    shown[EXPLORE_GLOBE] = !!canSphere;
    pressed[EXPLORE_GLOBE] = !!canSphere && !!sphere;
    return { shown, pressed };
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
        const canMode = !!(nav && nav.setMode && nav.getMode);
        const { shown, pressed } = exploreNavButtons({
            geo:       readExploreGeometry(host, nav),
            mode:      canMode ? nav.getMode() : 'screen',
            sphere:    !!(nav && nav.getSphereView && nav.getSphereView()),
            canMode,
            canSphere: !!(nav && nav.getSphereView && nav.setSphereView),
        });
        for (const name of Object.keys(shown)) {
            const b = toolbox.buttons[name];
            if (b) b.style.display = shown[name] ? '' : 'none';
            toolbox.setPressed(name, pressed[name]);
        }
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
            // the modes and the display free of each other (exploreNavButtons): the screen
            // mode and the group's own, shown by its geometry, then the sphere view's toggle
            const refresh = () => { syncExploreButtons(); host.scheduleRepaint(); };
            if (nav.setMode) {
                leadingButtons.push({ separator: true });
                const MODE_BUTTONS = [
                    ['screen', 'Screen pan and zoom', skin.icons.navScreen,
                     'Screen pan and zoom: drags pan the picture, pinch and Ctrl+wheel zoom it, on the plane and on the globe; the document stays as it is'],
                    ['euclidean', 'Euclidean navigation', skin.icons.navEuclidean,
                     'Euclidean navigation: drags move the tiling, pinch and Ctrl+wheel zoom it, its infinity kept (on the globe the tiling slides and zooms over the sphere)'],
                    ['spherical', 'Spherical navigation', skin.icons.navSpherical,
                     'Spherical navigation: drags turn the sphere (on the globe the globe turns, on the plane its stereographic picture)'],
                    ['hyperbolic', 'Hyperbolic navigation', skin.icons.navHyperbolic,
                     'Hyperbolic navigation: drags move the hyperbolic plane (on the plane its disk, on the globe its hemisphere)'],
                ];
                for (const [mode, label, icon, title] of MODE_BUTTONS) {
                    leadingButtons.push({ name: EXPLORE_MODE_BUTTONS[mode], label, title, icon,
                                          action: () => { nav.setMode(mode); refresh(); } });
                }
            }
            if (nav.getSphereView && nav.setSphereView) {
                leadingButtons.push({ separator: true });
                leadingButtons.push({
                    name:   EXPLORE_GLOBE,
                    label:  'Sphere view',
                    title:  'Sphere view: the picture shown on a globe (stereographic projection), what the canvas centre shows kept at the same scale; the navigation stays as it is',
                    icon:   skin.icons.sphereView,
                    action: () => { switchSphere(nav, !nav.getSphereView()); refresh(); },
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

export const SimpleUI = { create, exploreGeometryFor, exploreNavButtons };
