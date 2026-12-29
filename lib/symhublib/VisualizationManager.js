import {    
    ParamObjArray,
    ObjArray,
    setParamValues,

    VisualizationLayerFactory,
    makeDefaultLayers,
    upgradeData as upgradeDataFn,
    checkLayerNames as checkLayerNamesFn,
    defaultUpgradeMapping,
    renameInImageList,
    resolveLayerSource,
    inferLayerProducerId,
    renameProducerInRef,
    renameProducerInImageList,
    renameComponentInRef,
    renameComponentInImageList,
} from './modules.js';

const DEBUG = false;
const MYNAME = 'VisualizationManager';


// ── VisualizationManager ──────────────────────────────────────────────────────

function VisualizationManager(options = {}) {

    let mGLCtx    = null;
    let mOnChange = null;
    let mPatternManager = null;

    // Build the initial layer list from options.visLayers or defaults.
    // The entry name becomes the layer's editable id.
    const rawLayers = options.visLayers || makeDefaultLayers();
    rawLayers.forEach(({ name, visLayer }) => visLayer.setId(name));

    // Caller-supplied upgrade mapping for old flat-key JSON files.
    // Each entry: { key: string, cls: string }.
    // Falls back to the standard set defined in VisualizationManagerUpgradeData.
    const mUpgradeMapping = options.upgradeMapping || defaultUpgradeMapping;

    // Factory creator — caller may supply a custom one via options.layerFactory.
    // Signature: (getGLCtx, getOnChange, getChildren, getInitPar) => ObjectFactory
    // getInitPar returns the arguments init() received, so that a layer made
    // later can be initialized like the initial ones.
    const layerFactoryFn = options.layerFactory || VisualizationLayerFactory;
    const mFactory = layerFactoryFn(
        () => mGLCtx,
        () => mOnChange,
        () => mLayerArray.getChildren(),
        () => mInitPar,
    );
    let mInitPar = null;

    // ObjArray wrapping all layers.
    const mLayerArray = ObjArray({
        id:       'layers',
        children: rawLayers.map(({ visLayer }) => visLayer),
        factory:  mFactory,
    });

    // ParamObjArray holder — ParamObjArray needs obj[key] access.
    const mLayerHolder = { layers: mLayerArray };

    let mParams = null;

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        return {
            layers: ParamObjArray({
                obj:      mLayerHolder,
                key:      'layers',
                name:     'visualization layers',
                factory:  mFactory,
                onChange: () => { if (mOnChange) mOnChange(); },
            }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    // a change of a layer or of the list: the renderer draws again, and the
    // listeners (the layers window) hear of it. par.components (optional): the
    // pattern's names for the images lists ({getTree, getSelectedIds,
    // addListener}, SymRenderer); the layers get it with the rest, and
    // onComponentsChanged() when the names changed
    function init(par) {
        const outer = par.onChange;
        mOnChange = (p) => { if (outer) outer(p); notify(); };
        mInitPar  = { ...par, onChange: mOnChange };
        mGLCtx    = par.glCtx;
        mPatternManager = par.patternManager || null;
        own(() => {
            for (const layer of mLayerArray.getChildren()) {
                layer.init(mInitPar);
            }
        });
        if (par.components) {
            par.components.addListener(() => own(() => {
                for (const layer of mLayerArray.getChildren()) layer.onComponentsChanged?.();
            }));
        }
        mParams = makeParams();
    }

    // ── listeners ─────────────────────────────────────────────────────────────

    const mListeners = new Set();

    // inside a change the manager makes itself, and inside a load
    let mOwn = 0;
    let mLoading = 0;
    function own(fn) { mOwn++; try { return fn(); } finally { mOwn--; } }

    /**
     * fn(info) is called after any change of the layers: one of their values,
     * the list (add, remove, move, rename), a document loaded. info.system:
     * the manager's own change (a document loaded, the group changed, a name
     * of the pattern changed), not an edit of the user (the layers window's
     * undo records those); info.load: a document loaded.
     */
    function addListener(fn) { mListeners.add(fn); }
    function removeListener(fn) { mListeners.delete(fn); }
    function notify() {
        const info = { system: mOwn > 0, load: mLoading > 0 };
        for (const fn of mListeners) fn(info);
    }

    /**
     * The kinds a new layer can be: [{name, label}], name the class name.
     */
    function getLayerKinds() {
        return mFactory.getNames().map(name => ({ name, label: mFactory.getLabel ? mFactory.getLabel(name) : name }));
    }

    // par.timing (a FrameTiming, optional) gets one section per enabled layer, named by the layer id.
    // The symmetry is the layer's own (useSymmetry, on for a layer without it): its
    // uSymmetry goes over the common uniforms (par.renderUni).
    // When par.patternManager is present, each layer resolves its own source producer,
    // patternData, dataBuffer, and pose uniforms independently.
    function render(par) {
        const timing = par.timing;
        const pm = par.patternManager || mPatternManager;
        for (const layer of mLayerArray.getChildren()) {
            if (!layer.enabled) continue;
            const sym = layer.useSymmetry !== false;
            const srcCfg = layer.getSourceConfig ? layer.getSourceConfig() : {};
            const isOverlay = /^(VisualizationOverlay|Overlay)/.test(layer.getClassName?.() || '');
            let lp;
            if (pm && !isOverlay) {
                const src = resolveLayerSource({ ...par, patternManager: pm }, srcCfg);
                if (src.missingProducer || src.disabledProducer || (!src.patternData && layer.requiresSourceData !== false)) {
                    continue;
                }
                lp = {
                    ...par,
                    patternData:    src.patternData,
                    dataBuffer:     src.dataBuffer,
                    producerId:     src.producerId,
                    localFieldId:   src.localFieldId,
                    localBufferSrc: src.localBufferSrc,
                    localImageId:   src.localImageId,
                    useSymmetry:    sym,
                    renderUni: {
                        ...par.renderUni,
                        ...(src.poseUni || {}),
                        uSymmetry: sym,
                    },
                };
            } else {
                lp = { ...par, useSymmetry: sym, renderUni: { ...par.renderUni, uSymmetry: sym } };
            }
            if (timing) timing.section(layer.getId() || layer.getClassName(), () => layer.render(lp));
            else layer.render(lp);
        }
    }

    /**
     * The renderer's group changed.  Layers which keep group dependent data
     * (the subgroup tables of the colour layers) get told, enabled or not.
     * @param {object} group  the new group
     */
    function onGroupChanged(group) {
        own(() => {
            for (const layer of mLayerArray.getChildren()) {
                if (layer.onGroupChanged) layer.onGroupChanged(group);
            }
        });
    }

    /**
     * The table of subgroups of the group is ready (SubgroupTables.js): the message
     * 'Group Presentation Changed'. Layers get it enabled or not, like onGroupChanged.
     * @param {object} info  the table info
     */
    function onPresentationChanged(info) {
        own(() => {
            for (const layer of mLayerArray.getChildren()) {
                if (layer.onPresentationChanged) layer.onPresentationChanged(info);
            }
        });
    }

    /**
     * A producer slot was renamed. Update every layer's sourceProducer and any
     * qualified '<from>:' references inside fieldId, bufferSource, or imageId.
     */
    function renameProducer(from, to) {
        if (!from || !to || from === to) return;
        own(() => {
            for (const layer of mLayerArray.getChildren()) {
                layer.onProducerRenamed?.(from, to);
                const params = layer.getParams?.() || {};
                if (params.sourceProducer?.getValue?.() === from) {
                    params.sourceProducer.setValue(to);
                }
                if (params.fieldId) {
                    const cur = params.fieldId.getValue?.() || '';
                    const nxt = renameProducerInRef(cur, from, to);
                    if (nxt !== cur) params.fieldId.setValue(nxt);
                }
                if (params.bufferSource) {
                    const cur = params.bufferSource.getValue?.() || '';
                    const nxt = renameProducerInRef(cur, from, to);
                    if (nxt !== cur) params.bufferSource.setValue(nxt);
                }
                if (params.imageId) {
                    const cur = params.imageId.getValue?.() || '';
                    const nxt = renameProducerInImageList(cur, from, to);
                    if (nxt !== cur) params.imageId.setValue(nxt);
                }
            }
        });
    }

    /**
     * A component of a pattern producer was renamed. Updates both qualified
     * '<producerId>:<from>' refs and unqualified refs bound to `producerId`.
     */
    function renameComponent(from, to, producerId = null) {
        own(() => {
            for (const layer of mLayerArray.getChildren()) {
                layer.onComponentRenamed?.(from, to, producerId);
                const params = layer.getParams?.() || {};
                const srcCfg = layer.getSourceConfig ? layer.getSourceConfig() : {};
                const layerPid = inferLayerProducerId(srcCfg);
                const opts = {
                    layerSourceProducer: layerPid,
                    matchUnqualified:    !producerId || !layerPid || layerPid === producerId,
                };
                if (params.fieldId) {
                    const cur = params.fieldId.getValue?.() || '';
                    const nxt = producerId
                        ? renameComponentInRef(cur, producerId, from, to, opts)
                        : (cur === from ? to : cur);
                    if (nxt !== cur) params.fieldId.setValue(nxt);
                }
                if (params.bufferSource) {
                    const cur = params.bufferSource.getValue?.() || '';
                    const nxt = producerId
                        ? renameComponentInRef(cur, producerId, from, to, opts)
                        : (cur === from ? to : cur);
                    if (nxt !== cur) params.bufferSource.setValue(nxt);
                }
                const param = params.imageId;
                if (!param) continue;
                const value = param.getValue() || '';
                const renamed = producerId
                    ? renameComponentInImageList(value, producerId, from, to, opts)
                    : renameInImageList(value, from, to);
                if (renamed !== value) param.setValue(renamed);
            }
        });
    }

    /**
     * Add a new layer of `className` with optional initial config & id baseName.
     * Used when adding a producer with "Add default visualization layer" checked.
     */
    function addLayer(className, opt = {}) {
        const params = getParams();
        const layersParam = params.layers;
        if (!layersParam || !mFactory.getNames().includes(className)) return null;
        const idx = typeof opt.index === 'number' ? opt.index : mLayerArray.getChildren().length;
        const layer = layersParam.addChild(className, idx);
        if (!layer) return null;
        if (opt.baseName) {
            const existing = mLayerArray.getChildren().filter(l => l !== layer).map(l => l.getId()).filter(Boolean);
            const clean = String(opt.baseName).replace(/\s+/g, '_');
            let id = clean;
            let n = 2;
            while (existing.includes(id)) id = `${clean}${n++}`;
            layer.setId?.(id);
            layersParam.renameAll?.();
        }
        if (opt.config) {
            own(() => {
                if (typeof layer.setParamsMap === 'function') layer.setParamsMap(opt.config, false);
                else setParamValues(layer.getParams(), opt.config, false);
            });
        }
        own(notify);
        return layer;
    }

    // ── serialization ─────────────────────────────────────────────────────────

    function setParamsMap(par, initialize) {
        if (DEBUG) console.log(`${MYNAME}.setParamsMap() input:`, JSON.parse(JSON.stringify(par)));
        if (DEBUG) checkLayerNames('BEFORE setParamsMap');
        par = upgradeData(par);
        if(DEBUG)console.log(`${MYNAME}.setParamsMap() after upgradeData():`, JSON.parse(JSON.stringify(par)));
        mLoading++;
        try {
            own(() => setParamValues(mParams, par, initialize));
            if (DEBUG) checkLayerNames('AFTER setParamsMap');
            own(notify);
        } finally {
            mLoading--;
        }
    }

    function checkLayerNames(tag) {
        return checkLayerNamesFn(tag, mParams, mLayerArray);
    }

    function upgradeData(par) {
        return upgradeDataFn(par, mUpgradeMapping);
    }



    // ── layer accessors (for scripting) ──────────────────────────────────────

    /**
     * Return a visualization layer by its id (the name set in the entry point).
     * @param {string} name  e.g. 'imageColorSym', 'colorTiles', 'overlay'
     * @returns {object|undefined}
     */
    function getLayer(name) {
        return mLayerArray.getChildren().find(l => l.getId() === name);
    }

    /**
     * Return all visualization layers.
     * @returns {object[]}
     */
    function getLayers() {
        return mLayerArray.getChildren();
    }

    // ── public API ────────────────────────────────────────────────────────────

    return {
        getParams:       getParams,
        getClassName:    () => MYNAME,
        setParamsMap:    setParamsMap,
        init:            init,
        render:          render,
        getRequiredPrograms: (ctx = {}, patternManager = null) => {
            const out = [];
            const pm = patternManager || ctx.patternManager || mPatternManager;
            for (const layer of mLayerArray.getChildren()) {
                if (!layer.enabled || !layer.getRequiredPrograms) continue;
                let layerCtx = ctx;
                if (pm && typeof pm.buildShaderCtxForSlot === 'function') {
                    const srcCfg = layer.getSourceConfig ? layer.getSourceConfig() : {};
                    const pid = inferLayerProducerId(srcCfg);
                    const slot = pid ? pm.getSlot(pid) : pm.getActiveSlot();
                    if (slot) layerCtx = pm.buildShaderCtxForSlot(slot, ctx);
                }
                out.push(...layer.getRequiredPrograms(layerCtx));
            }
            return out;
        },
        onGroupChanged:  onGroupChanged,
        onPresentationChanged: onPresentationChanged,
        renameProducer:  renameProducer,
        renameComponent: renameComponent,
        addLayer:        addLayer,
        checkLayerNames: checkLayerNames,  // debug — call anytime to inspect layer ids
        getLayer:        getLayer,
        getLayers:       getLayers,
        getLayerKinds:   getLayerKinds,
        addListener:     addListener,
        removeListener:  removeListener,
    };

} // VisualizationManager

export { VisualizationManager };
