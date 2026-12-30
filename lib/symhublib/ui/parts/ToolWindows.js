//
//  ToolWindows.js: the panels a page may ask to have in windows of their own, out of
//  the settings panel: the visualization layers (a visualization that tells its
//  changes), the symmetry (the Symmetry tool's panel; it opens when the tool is taken
//  up, unless the user closed it) and the navigator's conformal transformations
//  (closed until asked for: the windows menu, the Orientation tool's bar). A part of
//  the UI builders (docs/symrenderer_refactor_plan.md phase 4)
//
//  opt.visualization, opt.symmetry, opt.transforms   which windows to make
//
//  Their edits are steps of the pattern's undo when it has one (symdraw's drawing).
//  The selected transformation's handles on the canvas are the renderer's: it is told
//  which row they are of (host.setTransformHandlesRow)
//
import {
    createVisualizationLayersWindow,
    createSymmetryWindow,
    createTransformsWindow,
    downloadExportSnippet,
    copyExportSnippet,
} from '../../modules.js';

export function createToolWindows(host, opt = {}) {

    const pattern = host.getPattern();
    const pm = host.getPatternManager ? host.getPatternManager() : null;
    const undoHost = pm || pattern;
    const pushUndo = undoHost && undoHost.pushUndo ? (entry) => undoHost.pushUndo(entry) : null;
    let vis = null;
    let sym = null;
    let transforms = null;

    // Scoped per app so two apps open side by side keep independent window layouts.
    if (opt.visualization && host.getVisualization().addListener) {
        vis = createVisualizationLayersWindow({
            manager:        host.getVisualization(),
            patternManager: pm,
            storageId:      host.storageKey('vis_layers'),
            left:           'calc(100% - 600px)',
            top:            '120px',
            pushUndo,
            onImport:       host.openImportDialog
                ? (impOpt = {}) => host.openImportDialog({ initialFocus: 'visualizers', ...impOpt })
                : null,
            onExportLayer:  host.buildExportSnippet
                ? (id) => downloadExportSnippet(host.buildExportSnippet({ name: id || 'layer', layerIds: [id] }))
                : null,
            onCopyLayer:    host.buildExportSnippet
                ? (id) => copyExportSnippet(host.buildExportSnippet({ name: id || 'layer', layerIds: [id], withBinary: false }))
                : null,
            onPasteSnippet: host.openImportDialog
                ? () => host.openImportDialog({ initialFocus: 'visualizers', showPaste: true })
                : null,
        });
    }
    // left of the canvas, by the palette
    if (opt.symmetry) {
        sym = createSymmetryWindow({
            params:      host.getSymmetryParams(),
            storageId:   host.storageKey('symmetry_window'),
            left:        '52px',
            top:         '120px',
            openFolders: ['group params'],
        });
    }
    // left of the visualization window, for a navigator that has the list
    const nav = host.getNavigator();
    if (opt.transforms && nav.getProjection && nav.getProjection() && nav.getProjection().getMaps) {
        transforms = createTransformsWindow({
            list:      nav.getProjection(),
            storageId: host.storageKey('transforms_window'),
            left:      'calc(100% - 900px)',
            top:       '120px',
            pushUndo,
            // the row whose handles are on the canvas changed, or the window was opened or closed
            onChange:  () => host.scheduleRepaint(),
        });
        host.setTransformHandlesRow(() => transforms.getHandlesRow());
    }

    return {
        // the windows menu's entries
        entries: () => [
            { label: 'Visualization', title: 'the visualization layers and their settings', window: vis?.window },
            { label: 'Symmetry', title: 'the symmetry: the group, its transform, the Dirichlet domain', window: sym?.window },
            { label: 'Transformations', title: 'the conformal transformations the picture is seen through: the list and their settings',
              window: transforms?.window },
        ],
        hasTransforms: () => !!transforms,
        showTransforms: () => {
            if (!transforms) return;
            const win = transforms.window;
            if (win.isVisible()) win.raise();
            else win.setVisible(true);
        },
        // the Symmetry tool was taken up
        openSymmetry: () => { if (sym) sym.openForTool(); },
    };
}
