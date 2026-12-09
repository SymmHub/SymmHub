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

const SPHERE_EXPLORE_FIT = 0.9;

function fitExploreGlobe(nav) {
    const ct = nav?.canvasTransform;
    const size = nav?.canvasSize ? nav.canvasSize() : null;
    if (!ct || !size || !(size[0] > 0) || !(size[1] > 0)) return;
    const fit = SPHERE_EXPLORE_FIT * Math.min(1, size[1] / size[0]);
    ct.setCenter([0, 0]);
    if (ct.setAngle) ct.setAngle(0);
    ct.setZoom(fit);
    if (nav.updateCanvasParams) nav.updateCanvasParams();
    if (nav.informListener) nav.informListener();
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

// Explore / Live preview's geometry toggle button (shown only for spherical groups)
export const EXPLORE_GLOBE = 'nav_globe';

/**
 * Explore / Live preview navigation buttons:
 * - Euclidean and hyperbolic groups: Home, Download, Fullscreen only (no extra nav toggles).
 * - Spherical groups (axial and polyhedral): Home, Sphere view toggle (EXPLORE_GLOBE), Download, Fullscreen.
 * Returns { shown: {name: bool}, pressed: {name: bool} } over the toggle buttons' names.
 */
export function exploreNavButtons({ geo, sphere, canSphere = true } = {}) {
    const showGlobe = !!canSphere && geo === 'spherical';
    return {
        shown:   { [EXPLORE_GLOBE]: showGlobe },
        pressed: { [EXPLORE_GLOBE]: showGlobe && !!sphere },
    };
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
    let initialSphere = false;
    const minimal = !!uiOptions.simpleMinimal;

    function captureInitialInversive() {
        const nav = host.getNavigator ? host.getNavigator() : null;
        const inv = nav?.getPlace ? nav.getPlace()?.inversive : null;
        initialInversive = inv
            ? { itrans: cloneJson(inv.itrans || []), anchored: cloneJson(inv.anchored ?? null) }
            : null;
        initialSphere = !!(nav?.getSphereView && nav.getSphereView());
    }

    function toggleExploreSphere(nav) {
        if (!nav || !nav.getSphereView || !nav.setSphereView) return;
        const on = !nav.getSphereView();
        nav.setSphereView(on);
        if (nav.setMode) nav.setMode(on ? 'spherical' : 'screen');
        if (on && !initialSphere) {
            fitExploreGlobe(nav);
        } else if (nav.goToDocumentView) {
            nav.goToDocumentView();
        } else if (nav.onResetView) {
            nav.onResetView();
        }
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
            if (nav.getSphereView && nav.getSphereView() && !initialSphere) {
                fitExploreGlobe(nav);
            } else if (nav.goToDocumentView) {
                nav.goToDocumentView();
            } else if (nav.onResetView) {
                nav.onResetView();
            }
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
            if (nav.getSphereView && nav.setSphereView) {
                leadingButtons.push({
                    name:   EXPLORE_GLOBE,
                    label:  'Sphere view',
                    title:  'Sphere view: toggle 3D globe projection',
                    icon:   skin.icons.sphereView,
                    action: () => {
                        toggleExploreSphere(nav);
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

export const SimpleUI = { create, exploreGeometryFor, exploreNavButtons };
