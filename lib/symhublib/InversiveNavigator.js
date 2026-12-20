//import {CanvasTransform} from './CanvasTransform.js';

import {
    iPackTransforms,
    iTransformU4,
    iInverseTransformU4,
    iReflectU4,
   // iGetFactorizationU4,
    iSphere,
    iPoint,
    iPlane,
    iDrawSplane,
    SPLANE_SPHERE,

    PI,
    abs,
    sqrt,
    sin,
    cos,
    isDefined,

    add,
    mul,
    sub, 
    eLength,

    eDistanceSquared,

    cExp,
    cDiv,
    cLog,
    cDisk2Band,
    cBand2Disk,
    GroupUtils,
    CanvasTransform,

    ParamFloat,
    ParamFunc,
    ParamChoice,
    ParamBool,
    ParamObj,
    ParamString,
    ParamCustom,
    ParamGroup,
    createParamUI,
    setParamValues,
    getParamValues,
    iFactorizeU4,
    ProjectionTransform,
    
    AnimatedPointer,
    fa2s,
    viewChainToWorld,
    viewChainToScreen,
    viewChainHasSheets,
    viewChainScale,
    inversiveDrag,
    inversiveDilation,
    inversiveTurn,
    similarityMirrors,
    frameToModel,
    frameToModelTangent,
    frameMirrors,
    frameReverses,
    frameImageOfInfinity,
    frameImage,
    CrownCalculator,
    groupGeometry,
    getCurrentDocument,
    VIEW_PARTS,
    PLACE_PARTS,
    LEGACY_ASPECT,
    cloneViewValue,
    sameViewValue,
    pickView,
    filePartValue,
    fileAspect,
    validAspect,
    fitViewZoom,
    createDocumentFrame,
    ParamColor,
    sphereLightingFilled,
    sphereLightingState,
}
from './modules.js';

const DEBUG = false;


export const PROJECTION_NAMES = [
    'circle',
    'log',
    'band',
    'uhp',
    'exp',
    'sphere',
];

// the navigation modes (see the class comment): the screen's, then the
// geometries the Moebius transform moves in
export const NAVIGATION_MODES = [
    'screen',
    'euclidean',
    'hyperbolic',
    'spherical',
    'inversive',
];

// the inversive mode's pole O, a point of the tiling's plane (P, the plane the
// Moebius transform maps from; docs/navigation_modes_plan.md 3.4): its infinity,
// a placed point (poleX, poleY), or the antipode of the pointer in the view plane
export const POLE_KINDS = [
    'infinity',
    'point',
    'antipode',
];

// the meaning of the saved modes: before 2 (2026-12-07) 'euclidean' was the
// screen mode (the canvas alone); the param modesVersion says it in a file
const MODES_VERSION = 2;

const DEFAULT_INCREMENT = (1.e-10);
const MYNAME = 'InversiveNavigator_v1';
const MS = 0.001;
const MIN_DRAG = 0.01;
// the wheel, its deltas in CSS pixels (a notch is about 100)
const WHEEL_ZOOM = 0.002;           // zoom by exp(-delta*WHEEL_ZOOM): 1.22 a notch
const WHEEL_ROTATION = PI/1200;     // radians a pixel: 15 degrees a notch, as in Inkscape

// params for AnimatedPointer
const AP_PARAMS_EUC_DRAG = {springForce: 200, freeFrictionFactor: 0.05,dragFrictionFactor: 2.};
const AP_PARAMS_HYP_DRAG = {springForce: 200, freeFrictionFactor: 0.05,dragFrictionFactor: 2.};
const AP_PARAMS_ELL_DRAG = {springForce: 50, freeFrictionFactor: 0.01,dragFrictionFactor: 2.};
const AP_PARAMS_ELL_WHEEL = {springForce: 200, freeFrictionFactor: 0.05,dragFrictionFactor: 2.};
const AP_PARAMS_HYP_WHEEL = {springForce: 200, freeFrictionFactor: 0.05,dragFrictionFactor: 2.};
const AP_PARAMS_EUC_WHEEL = {springForce: 200, freeFrictionFactor: 0.05,dragFrictionFactor: 2.};

//
//  navigation of the view: the canvas transform (pan, zoom, turn: the camera,
//  the only temporary view) and the Moebius transform (config.inversive.itrans,
//  M, the document's) the canvas shows the world through
//  (docs/navigation_modes_plan.md). The mode (config.mode) says what the
//  gestures move:
//
//    screen      the camera alone: the picture pans, zooms and turns on the
//                screen, as in Inkscape; the document stays
//    euclidean   the tiling: translations, zooms and turns keeping its
//                infinity (the group's, carried by M, for a Euclidean group;
//                the view plane's for the others): the inversive moves with
//                the pole that infinity (euclideanPole)
//    hyperbolic  the motions of the hyperbolic plane (the group's absolute
//                through M for a hyperbolic group, else the unit disk)
//    spherical   the turns of the sphere (the group's for a spherical group,
//                else the one whose equator is the unit circle)
//    inversive   Moebius maps about a pole O (config.inversive.pole, poleX,
//                poleY), which plays the part of infinity (InversiveMoves.js):
//                "move" by a drag is the parabolic map fixing O taking the
//                point along; the wheel's "move" is the hyperbolic map with the
//                fixed points the pointer and O (wheel up: towards the pointer;
//                Shift: the elliptic turn about both). O is a point of the
//                tiling's plane, carried by M like the tiling (POLE_KINDS): its
//                infinity (the default: the tiling's Euclidean moves, in both
//                displays), a placed point, or the antipode of the pointer in
//                the view plane (the globe's conformal zoom into the pointer).
//                The orientation tool shows O and drags a placed one by its mark.
//
//  The sphere view is a display: it decides only which point of the view
//  plane is under the pointer (planePnt), never which motion a gesture makes.
//
//  The mode's gestures are the plain ones in the orientation tool (events
//  marked evt.navigatorTool), the Alt ones in the other tools; the others are
//  the screen mode's (movesGeometry). Space+drag and the middle drag are the
//  screen's in every tool. The mode's gestures:
//
//    gesture             euclidean           hyperbolic, spherical      inversive
//    drag                the point follows   the point follows          parabolic, fixing O
//    wheel               scroll the tiling   move (Shift: sideways)     towards the pointer (Shift: turn)
//    Ctrl+wheel, pinch   zoom at the pointer the camera's zoom          as the wheel
//    Ctrl+Shift+wheel    turn about the pointer, (inversive: about the pointer and O)
//    Ctrl+Alt+wheel      (the screen's)      the point under the pointer to the centre (up) or away
//
//  The screen's: drag pans, the wheel scrolls (Shift: sideways), Ctrl+wheel
//  zooms at the pointer, Ctrl+Shift+wheel turns the canvas about the pointer.
//  Picking a mode other than screen turns the Moebius transform on.
//
export class InversiveNavigator {

    //
    //
    //
    constructor(options) {

        this.isInitialized = false;
        this.mAnimatedPointer = null;
        this.mWheelTimeout = 0;
        this.mLastContinuousWheelAt = -Infinity;
        this.mPointerDown = false;
        this.mAltGesture = false;   // a gesture with Alt since Alt went down
        if(DEBUG){
            this.pointerData = null;
            this.timeoutId = 0;
        }

        this.config = {
            // navigation
            //projection: PROJECTION_NAMES[0],
            mode: NAVIGATION_MODES[0],
            options: {
                animation: true,
                // infinite pan (the view anchor, docs/infinite_navigation_plan.md): the
                // folding starts at the view; enabled by default for presets & new views
                infinite: true,
            },
            euclidean: {
                enabled: true,
                centerX: 0.1,
                centerY: 0.2,
                zoom: 1.,                
                angle: 0.,      // the turn of the canvas, degrees counterclockwise
                offsetZ: 0.,            
            },
            inversive:  {
                enabled: true,
                itrans: [],
                // the pole O of the inversive mode (POLE_KINDS); a placed one is the
                // point (poleX, poleY) of the tiling's plane, the plane the Moebius
                // transform maps from
                pole: 'infinity',
                poleX: 0,
                poleY: 0,
            },
            spherical: {
                enabled: false,
                // the inside of the sphere seen through the picture's holes, drawn
                // darker by interiorDarkness (SphereInterior.js, docs/sphere_interior_plan.md)
                interior: true,
                interiorDarkness: 0.3,
                // the light sources (SphereLighting.js, the plan's phase 2): off, the
                // picture as without them; on, both sides lit by the sphere's normal
                lighting: sphereLightingFilled(),
            }
        }
        
        // phase 2 of the view anchor (anchorFrame): the anchored transform and the
        // anchor's word while the view is anchored, null else; a saved one to start from
        this.mAnch = null;
        this.mAnchPending = null;

        // the document view {view, aspect} (DocumentView.js, docs/document_view_plan.md):
        // the canvas part saved with the document, apart from the working pan and zoom
        // the params show; mLoaded: a document's values came in, {aspect} (null: saved before it)
        this.mDocView = null;
        this.mLoaded = null;
        this.mPrevView = null;      // the place (getPlace) before home or a reset (goToPreviousView)
        // the document view's frame on the canvas (DocumentFrame.js), shown by its toggle
        this.mFrame = createDocumentFrame(this);

        this.prevPointerPos = [0,0];
        // array of inversive transforms
        //if (options) this.init(options);

        this.mProjection = ProjectionTransform({ onChange:this.onProjectionChanged.bind(this), groupMaker: this});
        
    }

    getGroup(){
        if(this.mGroupMaker)
            return this.mGroupMaker.getGroup();
        else
            return null;
    }

    //
    //  the renderer's group changed: the conformal transformations that depend on
    //  it (the fixed points of a word) are told
    //
    onGroupChanged(group){
        if (this.mProjection.onGroupChanged) this.mProjection.onGroupChanged(group);
    }

    //
    //  the list of conformal transformations (ProjectionTransform.js; the param
    //  `projection`), for the window that edits it (TransformsWindow.js)
    //
    getProjection(){
        return this.mProjection;
    }

    //
    // this should be called for proper initialization
    //
    //
    init(options) {
        
        if(DEBUG)console.log(`${MYNAME}.init() options: `, options);                      
        
        if(options.groupMaker) {
            this.mGroupMaker = options.groupMaker;
        };
        if(isDefined(options.useAnimatedPointer)){
            this.config.options.animation = options.useAnimatedPointer;
            if(DEBUG)console.log(`${MYNAME} setting this.config.options.animation to `,options.useAnimatedPointer);
        }
        //if(DEBUG)console.log(`${MYNAME}.init() config.options : `, this.config.options);
        //if(DEBUG)console.log(`${MYNAME}.init() config: `, this.config);
        if(options.canvas)    this.setCanvas(options.canvas);
        if(options.onChanged) this.onChanged = options.onChanged;
        // told when Set document view changes the document view: (before, after), for an undo step
        if(options.onDocumentViewSet) this.onDocumentViewSet = options.onDocumentViewSet;
        // the user's switch of the sphere view, its undo step (switchSphereView)
        if(options.onViewSwitched) this.onViewSwitched = options.onViewSwitched;
        if(options.onFrameShownChanged) this.onFrameShownChanged = options.onFrameShownChanged;

        if (options.canvasTransform)
            this.canvasTransform = options.canvasTransform;
        else
            this.canvasTransform = new CanvasTransform({canvas:this.canvas});
               
        if(!this.mParams)
            this.mParams = this.makeParams();
        // the euclidean params show the view the canvas transform has, not the
        // config's defaults: a document saved before any pan or zoom keeps the
        // view (no updateDisplay here, the params have no UI yet)
        const center = this.canvasTransform.getCenter();
        this.config.euclidean.centerX = center[0];
        this.config.euclidean.centerY = center[1];
        // getZoom() returns [zoom]; the zoom control is made from a number
        this.config.euclidean.zoom = this.canvasTransform.getZoom()[0];
        this.config.euclidean.angle = this.canvasTransform.getAngle ? toDegrees(this.canvasTransform.getAngle()) : 0;

    }

    getClassName(){
        return MYNAME;
    }



    //
    //
    //
    getParams() {

        return this.mParams;

    }


    onProjectionChanged(){
        if(DEBUG)console.log(`${MYNAME}.onProjectionChanged()`);
        this.informListener();
    }
    
    onChanged() {
        
        //console.log(`${MYNAME}.onChanged()`);
    }

    onZoomChanged(){
        let euc = this.config.euclidean;
        // files saved before 2026-11-02 may have the zoom as [zoom], [[zoom]], ...
        euc.zoom = Number(euc.zoom);
        this.canvasTransform.setZoom(euc.zoom);
        this.informListener();
    }

    onAngleChanged(){
        let euc = this.config.euclidean;
        euc.angle = Number(euc.angle) || 0;
        if (this.canvasTransform.setAngle) this.canvasTransform.setAngle(euc.angle*PI/180);
        this.informListener();
    }

    onCenterChanged(){
        let euc = this.config.euclidean;
        this.canvasTransform.setCenter([euc.centerX, euc.centerY]);
        this.informListener();
    }

    makeParams() {
        
        let p = {
            mode:       ParamChoice({obj: this.config, key: 'mode', choice: NAVIGATION_MODES, onChange: this.onModeChanged.bind(this)}),
            // what the saved mode means (MODES_VERSION, setParamsMap); no control
            modesVersion: ParamCustom({ getValue: () => MODES_VERSION, setValue: () => {} }),
            projection: ParamObj({obj: this.mProjection, name: 'transforms'}),
            inversive:  this.makeInversiveParams(),
            spherical:  this.makeSphericalParams(), 
            euclidean:  this.makeEuclideanParams(),
            options:    this.makeOptionsParams(),
            documentView: this.makeDocumentViewParams(),

        };
        this.wrapViewParams(p);

        return p;

    }

    // ── the document view (DocumentView.js, docs/document_view_plan.md) ──────────
    //
    //  A view is the canvas part alone, the pan and zoom with the canvas's turn
    //  (VIEW_PARTS: the euclidean params). The document view is the view saved
    //  with the document, with the frame's aspect. The params show the working
    //  view; the file holds the document view (wrapViewParams). A document loaded
    //  sets both (documentLoaded); home goes to the document view, Set document
    //  view makes the working view the document's.
    //
    //  The transforms, the Moebius part, the sphere view and the conformal maps
    //  (the inversive, spherical and projection params), are no part of a view:
    //  they are the document's content, saved as they are, and home, Set document
    //  view and the working view kept in the browser leave them alone
    //  (2026-11-19, docs/conformal_transforms_plan.md section 10).

    //
    //  while a document is written (getCurrentDocument() set: document.js), the
    //  view's params give the document view's values, in the same fields, the
    //  frame's aspect added to euclidean; else (the gui, scripts, undo) the
    //  working view's
    //
    wrapViewParams(p){
        this.mLiveValue = {};
        for (const part of Object.keys(VIEW_PARTS)) {
            const param = p[part];
            const live = param.getValue;
            this.mLiveValue[part] = live;
            param.getValue = () => {
                const v = live();
                const dv = this.mDocView;
                return (dv && getCurrentDocument()) ? filePartValue(part, v, dv.view, dv.aspect) : v;
            };
        }
    }

    makeDocumentViewParams(){
        const f = this.mFrameState || (this.mFrameState = { show: false, x: 0, y: 0, width: 2, height: 2, angle: 0 });
        const setField = (key) => () => {
            this.setFrameValue(key, f[key]);
            this.syncDocumentFrameParams();
        };
        return ParamGroup({
            name: 'document view',
            serializable: false,
            params: {
                home:      ParamFunc({func: () => this.goHome(), name: 'home (document view)'}),
                back:      ParamFunc({func: () => this.goToPreviousView(), name: 'back (the view before home, ` key)'}),
                set:       ParamFunc({func: () => this.setDocumentViewFromCurrent(), name: 'set from the view'}),
                showFrame: ParamBool({obj: f, key: 'show', name: 'show frame', serializable: false,
                    onChange: () => {
                        this.setFrameShown(f.show);
                        if (this.onFrameShownChanged) this.onFrameShownChanged(f.show);
                    },
                    tooltip: 'show the document\'s frame on the canvas (drag its sides, corners, or turn handle in the Orientation tool)'}),
                frameX:    ParamFloat({obj: f, key: 'x',      name: 'frame x',      serializable: false, onChange: setField('x')}),
                frameY:    ParamFloat({obj: f, key: 'y',      name: 'frame y',      serializable: false, onChange: setField('y')}),
                frameW:    ParamFloat({obj: f, key: 'width',  name: 'frame w',      serializable: false, onChange: setField('width')}),
                frameH:    ParamFloat({obj: f, key: 'height', name: 'frame h',      serializable: false, onChange: setField('height')}),
                frameAng:  ParamFloat({obj: f, key: 'angle',  name: 'frame angle°', serializable: false, onChange: setField('angle')}),
            }
        });
    }

    syncDocumentFrameParams(){
        if (!this.mFrameState) return;
        this.mFrameState.show = this.getFrameShown();
        if (this.mDocView && this.mFrame) {
            const v = this.mFrame.values();
            this.mFrameState.x = v.x;
            this.mFrameState.y = v.y;
            this.mFrameState.width = v.width;
            this.mFrameState.height = v.height;
            this.mFrameState.angle = v.angle;
        }
        const dvp = this.mParams && this.mParams.documentView;
        if (dvp) {
            if (dvp.showFrame) dvp.showFrame.updateDisplay();
            if (dvp.frameX) dvp.frameX.updateDisplay();
            if (dvp.frameY) dvp.frameY.updateDisplay();
            if (dvp.frameW) dvp.frameW.updateDisplay();
            if (dvp.frameH) dvp.frameH.updateDisplay();
            if (dvp.frameAng) dvp.frameAng.updateDisplay();
        }
    }

    // the canvas in pixels, [width, height]
    canvasSize(){
        const c = this.canvas;
        return (c && c.width > 0 && c.height > 0) ? [c.width, c.height] : [1, 1];
    }

    //
    //  the working view: the view's values the params hold now (copies)
    //
    getWorkingView(){
        const values = {};
        for (const [part, get] of Object.entries(this.mLiveValue || {})) values[part] = get();
        return pickView(values);
    }

    //
    //  the place of the view (PLACE_PARTS): its canvas part and the Moebius
    //  transform, as they are now (copies). What a jump of the view changes and
    //  back returns
    //
    getPlace(){
        if (!this.mParams || !this.mLiveValue) return {};
        return pickView({ euclidean: this.mLiveValue.euclidean(), inversive: this.mParams.inversive.getValue() }, PLACE_PARTS);
    }

    //
    //  go to a place (getPlace): the Moebius transform where it differs, so an
    //  unchanged one keeps the anchored view, then the canvas part as it is
    //
    applyPlace(place, size = this.canvasSize()){
        if (!place || !this.mParams) return;
        if (this.mAnimatedPointer) this.mAnimatedPointer.stop();
        const vi = place.inversive, ni = this.getPlace().inversive || {};
        if (vi && (!sameViewValue(vi.itrans || [], ni.itrans || []) || !sameViewValue(vi.anchored || null, ni.anchored || null))) {
            const p = this.mParams.inversive;
            p.itrans.setValue(cloneViewValue(vi.itrans || []));
            p.anchored.setValue(cloneViewValue(vi.anchored || null));
        }
        this.applyView(place, null, 'exact', size);
    }

    //
    //  the document view {view, aspect} (a copy); before any document, the view
    //  of the start with a square frame
    //
    getDocumentView(){
        if (!this.mDocView) this.mDocView = { view: this.getWorkingView(), aspect: LEGACY_ASPECT };
        return cloneViewValue(this.mDocView);
    }

    // (a view's parts alone are kept, whatever else the value carries)
    setDocumentView(dv){
        this.mDocView = (dv && dv.view) ? { view: pickView(dv.view), aspect: dv.aspect } : null;
        this.syncDocumentFrameParams();
    }

    //
    //  Set document view: the document view becomes what the canvas shows, its
    //  aspect the canvas's; onDocumentViewSet(before, after) makes the undo step
    //
    setDocumentViewFromCurrent(size = this.canvasSize()){
        const before = this.getDocumentView();
        const after = { view: this.getWorkingView(), aspect: size[1]/size[0] };
        this.mDocView = cloneViewValue(after);
        this.syncDocumentFrameParams();
        if (this.onDocumentViewSet) this.onDocumentViewSet(before, after);
        return after;
    }

    // home: the document view, the whole frame on the canvas
    goToDocumentView(size = this.canvasSize()){
        const dv = this.getDocumentView();
        this.applyView(dv.view, dv.aspect, 'contain', size);
    }

    //
    //  the previous view (docs/document_view_plan.md phase 5, Inkscape's backquote):
    //  a jump of the view by the user (home, the resets, zoom 1, upright: jumpView)
    //  keeps the place before it (getPlace: the canvas part and the Moebius
    //  transform, which the resets change too); back swaps that place with the one
    //  on the canvas, so home and back toggle between the frame and the detail being
    //  edited, and back after a reset of the Moebius transform returns it. A jump
    //  that leaves the place as it was keeps the previous one (home pressed twice).
    //  Kept for the session, dropped when a document is loaded
    //
    jumpView(jump){
        const before = this.getPlace();
        jump();
        if (!sameViewValue(this.getPlace(), before)) this.mPrevView = before;
    }

    // home by the user: the document view, the view before it kept for back
    goHome(size = this.canvasSize()){
        this.jumpView(() => this.goToDocumentView(size));
    }

    hasPreviousView(){
        return !!this.mPrevView;
    }

    goToPreviousView(size = this.canvasSize()){
        const prev = this.mPrevView;
        if (!prev) return false;
        this.mPrevView = this.getPlace();
        this.applyPlace(prev, size);
        return true;
    }

    //
    //  a document was loaded (SymRenderer, after its values; also at the start):
    //  its canvas part is the document view, with the frame's aspect it was saved
    //  with. A document with an aspect opens at its frame, whole on the canvas;
    //  one saved before (no aspect) opens as it was saved, its frame square. Its
    //  transforms are the params' values, the document's content
    //
    documentLoaded(size = this.canvasSize()){
        const loaded = this.mLoaded;
        this.mLoaded = null;
        const aspect = (loaded && loaded.aspect) || LEGACY_ASPECT;
        this.mDocView = { view: this.getWorkingView(), aspect };
        // the previous view was another document's
        this.mPrevView = null;
        const hasAspect = !!(loaded && loaded.aspect);
        if (hasAspect && size) this.goToDocumentView(size);
        this.syncDocumentFrameParams();
        return hasAspect;
    }

    //
    //  the document view's frame on the canvas (DocumentFrame.js,
    //  docs/document_view_plan.md 3.7): shown by its toggle; a rectangle on the 2D
    //  overlay, edited in the orientation tool (it lies in the canvas's plane, before
    //  the transforms, so it is a rectangle on the canvas under any of them)
    //
    getFrameShown(){
        return this.mFrame.isShown();
    }

    setFrameShown(v, inform = true){
        this.mFrame.setShown(v);
        this.syncDocumentFrameParams();
        if (inform) this.informListener();
    }

    renderDocumentFrame(ctx, editable){
        this.mFrame.render(ctx, editable);
    }

    // {x, y, width, height, angle} of the frame; a field set is one undo step
    getFrameValues(){
        return this.mFrame.values();
    }

    setFrameValue(key, value){
        this.mFrame.setValue(key, value);
    }

    //
    //  draw(): its value, drawn with the document view dv = {view, aspect} on the
    //  canvas as it is now (fit: 'contain', 'cover', 'exact'); the working view
    //  back after it. Only the canvas moves: the transforms are the document's
    //
    withView(dv, fit, draw, size = this.canvasSize()){
        const saved = this.getWorkingView();
        this.applyView(dv.view, dv.aspect, fit, size);
        try {
            return draw();
        } finally {
            this.applyView(saved, null, 'exact', size);
        }
    }

    //
    //  set the canvas to a view: its centre and turn, its zoom fitted to the frame
    //  (fitViewZoom). A view is the canvas part alone: the transforms stay as they
    //  are, whatever else the value carries (a view kept before 2026-11-19)
    //
    applyView(view, aspect, fit, size){
        if (!view || !this.mParams) return;
        if (this.mAnimatedPointer) this.mAnimatedPointer.stop();
        const e = view.euclidean || {};
        const ct = this.canvasTransform;
        if (Number.isFinite(e.centerX) && Number.isFinite(e.centerY)) ct.setCenter([e.centerX, e.centerY]);
        if (ct.setAngle && Number.isFinite(e.angle)) ct.setAngle(e.angle*PI/180);
        if (e.zoom > 0) ct.setZoom(fitViewZoom(e.zoom, aspect, size[0], size[1], fit));
        this.updateCanvasParams();
        this.informListener();
    }

    //
    //  the mode chosen (the gui, the tool bar): the motions of a geometry
    //  are made by the Moebius transform, which is turned on for them
    //
    onModeChanged(){
        if (this.config.mode !== 'screen' && !this.config.inversive.enabled) {
            this.config.inversive.enabled = true;
            if (this.mParams) this.mParams.inversive.enabled.updateDisplay();
        }
        this.informListener();
    }

    getMode(){
        return this.config.mode;
    }

    setMode(mode){
        if (!NAVIGATION_MODES.includes(mode) || mode === this.config.mode)
            return;
        // the param shows it in the gui and calls onModeChanged
        this.mParams.mode.setValue(mode);
    }

    //
    //  the sphere view (the spherical projection): the moves turn the sphere,
    //  which the Moebius transform does
    //
    getSphereView(){
        return !!this.config.spherical.enabled;
    }

    //
    //  infinite pan: the view anchor (SymRenderer.updateViewAnchor) and the anchored
    //  view (anchorable); off, everything as before them
    //
    getInfinitePan(){
        return !!this.config.options.infinite;
    }

    setInfinitePan(on){
        // the param shows it in the gui and tells the listener
        this.mParams.options.infinite.setValue(!!on);
    }

    //  the sphere view's switch as it is: the camera and the Moebius transform stay
    //  (scripts, documents); the user's switch keeps the view (switchSphereView)
    setSphereView(on){
        this.config.spherical.enabled = !!on;
        this.mParams.spherical.enabled.updateDisplay();
        if (on && !this.config.inversive.enabled) {
            this.config.inversive.enabled = true;
            this.mParams.inversive.enabled.updateDisplay();
        }
        this.informListener();
    }

    //
    //  the sphere view switched by the user (the bar, the menu, Explore), the view
    //  kept (docs/navigation_modes_plan.md 3.5, phase 3):
    //
    //    on   the camera's pan and zoom go into M: the tiling point at the canvas
    //         centre becomes the globe's front centre with the same scale there (the
    //         globe's map has scale 1/2 at its centre), by the similarity
    //         S(v) = k (v - c) of the view plane after M, k = zoom / (2 zoom'); the
    //         camera shows the whole globe (centre 0, zoom' fitted), its turn kept.
    //         Anchored, S goes after the anchored transform and the view stays
    //         anchored (its word kept); else far out the centre's tiling point is
    //         folded home by the group first (foldedHome)
    //    off  M stays: the camera goes to the view plane point the canvas centre
    //         showed on the globe, with the scale it had there (the mean of the
    //         globe's map's two scales; the globe's centre when the canvas centre
    //         is off it), its turn kept
    //
    //  The document view (home) and the place back returns go along, by the same
    //  rules (moveViewsWithSwitch): home after the switch shows the frame's part of
    //  the tiling as before. On, off and on again gives back the first on. One undo
    //  step (onViewSwitched(before, after), switchState)
    //
    switchSphereView(on){
        on = !!on;
        if (on === this.getSphereView() || !this.mParams) return false;
        if (this.mAnimatedPointer) { this.mAnimatedPointer.stop(); this.mAnimatedPointer = null; }
        const before = this.switchState();
        const placeBefore = this.getPlace();
        const ct = this.canvasTransform;
        const size = this.canvasSize();
        const zoom = ct.getZoom()[0];
        let move;
        if (on) {
            const c = ct.getCenter();
            const fit = SPHERE_FIT*Math.min(1, size[1]/size[0]);
            const k = zoom/(2*fit);
            move = (v, aspect) => viewOntoGlobe(v.center, v.zoom, c, k, SPHERE_FIT*Math.min(1, aspect));
            const itc = this.config.inversive;
            const S = similarityMirrors([-k*c[0], -k*c[1]], k);
            const A = itc.enabled ? this.mAnch : null;
            if (A) {
                // anchored (the sphere view is anchorable, phase 5 of
                // docs/navigation_modes_plan.md): S after the anchored transform as a move
                // is (appendMotion), the word kept, the true transform derived
                A.trans = shorten([...A.trans, ...S]);
                this.deriveTrueTransform();
            } else {
                const T = this.foldedHome(!itc.enabled ? [] : itc.itrans.slice(), c);
                this.leaveAnchoredNow();
                itc.enabled = true;
                this.mParams.inversive.enabled.updateDisplay();
                this.mParams.inversive.anchored.setValue(null);
                this.mParams.inversive.itrans.setValue(shorten([...T, ...S]));
            }
            this.config.spherical.enabled = true;
            this.mParams.spherical.enabled.updateDisplay();
            ct.setCenter([0, 0]);
            ct.setZoom(fit);
        } else {
            move = (v) => viewOffGlobe(v.center, v.zoom);
            // the camera's centre on the globe's disk, its front point and the scale there
            const m = move({ center: ct.getCenter(), zoom });
            this.config.spherical.enabled = false;
            this.mParams.spherical.enabled.updateDisplay();
            ct.setCenter(m.center);
            ct.setZoom(m.zoom);
        }
        this.updateCanvasParams();
        this.moveViewsWithSwitch(on, move, placeBefore, size);
        const after = this.switchState();
        if (this.onViewSwitched) this.onViewSwitched(before, after);
        this.informListener();
        return true;
    }

    //
    //  M's mirrors T with the tiling point w = T^-1(c) at the view plane point c
    //  folded home when it is far out (beyond FOLD_FAR): T k^-1 with k the group's
    //  element taking w into its domain (the tiling the same; a colour symmetry's
    //  colours may change, so only far out, where M would lose its precision);
    //  T as it is with conformal maps on or no group
    //
    foldedHome(T, c){
        if (this.hasProjectionMaps()) return T;
        const grp = this.getGroup();
        if (!grp) return T;
        const w = T.length ? frameToModel(T, c) : [c[0], c[1]];
        if (!(Math.hypot(w[0], w[1]) > FOLD_FAR)) return T;
        let f = null;
        try { f = CrownCalculator.foldHome(grp, iPoint([w[0], w[1]])); } catch (e) { f = null; }
        if (!f || !f.inDomain || !f.transform || !f.transform.getLength()) return T;
        return [...f.transform.getRef().slice().reverse(), ...T];
    }

    //  the anchored view left at once: M is set by the caller
    leaveAnchoredNow(){
        const A = this.mAnch;
        this.mAnch = null;
        this.mAnchPending = null;
        if (A && A.anchor && A.anchor.setAnchored) A.anchor.setAnchored(false);
    }

    //
    //  the document view and the place back returns moved by the switch of the
    //  sphere view (switchSphereView's move({center, zoom}, aspect), their turns
    //  kept): the frame with its aspect, the place as a camera (the canvas's
    //  aspect). Off leaves M, so any place goes along; on maps the view plane by
    //  S, so a place goes along when it has the M the switch started from (it
    //  gets the new one), and is dropped when it has another
    //
    moveViewsWithSwitch(on, move, placeBefore, size){
        const moved = (e, aspect) => {
            if (!e || !Number.isFinite(e.centerX) || !Number.isFinite(e.centerY) || !(e.zoom > 0)) return e;
            const m = move({ center: [e.centerX, e.centerY], zoom: e.zoom }, aspect);
            return { ...e, centerX: m.center[0], centerY: m.center[1], zoom: m.zoom };
        };
        const dv = this.mDocView;
        if (dv && dv.view && dv.view.euclidean) {
            const aspect = validAspect(dv.aspect) || LEGACY_ASPECT;
            this.mDocView = { view: { ...dv.view, euclidean: moved(dv.view.euclidean, aspect) }, aspect: dv.aspect };
            this.syncDocumentFrameParams();
        }
        const prev = this.mPrevView;
        if (prev) {
            const aspect = size[1]/size[0];
            if (!on) {
                this.mPrevView = { ...prev, euclidean: moved(prev.euclidean, aspect) };
            } else if (sameViewValue(prev.inversive || null, placeBefore.inversive || null)) {
                this.mPrevView = { ...prev, euclidean: moved(prev.euclidean, aspect), inversive: this.getPlace().inversive };
            } else {
                this.mPrevView = null;
            }
        }
    }

    //
    //  what a switch of the sphere view changes (its undo step): the switch, M
    //  and the anchored view, the camera, the document view and the place back
    //  returns (copies)
    //
    switchState(){
        const ct = this.canvasTransform;
        const inv = this.mParams.inversive;
        return cloneViewValue({
            sphere:   this.getSphereView(),
            enabled:  !!this.config.inversive.enabled,
            itrans:   inv.itrans.getValue(),
            anchored: inv.anchored.getValue(),
            center:   ct.getCenter().slice(),
            zoom:     ct.getZoom()[0],
            angle:    ct.getAngle ? ct.getAngle() : 0,
            docView:  this.mDocView || null,
            prevView: this.mPrevView || null,
        });
    }

    applySwitchState(s){
        if (!s || !this.mParams) return;
        if (this.mAnimatedPointer) { this.mAnimatedPointer.stop(); this.mAnimatedPointer = null; }
        const ct = this.canvasTransform;
        const inv = this.mParams.inversive;
        this.leaveAnchoredNow();
        this.config.inversive.enabled = !!s.enabled;
        inv.enabled.updateDisplay();
        inv.itrans.setValue(cloneViewValue(s.itrans || []));
        inv.anchored.setValue(cloneViewValue(s.anchored || null));
        this.config.spherical.enabled = !!s.sphere;
        this.mParams.spherical.enabled.updateDisplay();
        ct.setCenter(s.center.slice());
        ct.setZoom(s.zoom);
        if (ct.setAngle && Number.isFinite(s.angle)) ct.setAngle(s.angle);
        if (s.docView !== undefined) {
            this.mDocView = cloneViewValue(s.docView);
            this.syncDocumentFrameParams();
        }
        if (s.prevView !== undefined) this.mPrevView = cloneViewValue(s.prevView);
        this.updateCanvasParams();
        this.informListener();
    }

    //
    //  the inside of the sphere seen through the picture's holes (SymRenderer draws it
    //  by SphereInterior.js): its switch and how much darker it is (0 to 1)
    //
    getSphereInterior(){
        return this.config.spherical.interior !== false;
    }

    setSphereInterior(on){
        // the param shows it in the gui and tells the listener
        this.mParams.spherical.interior.setValue(!!on);
    }

    getSphereDarkness(){
        const d = Number(this.config.spherical.interiorDarkness);
        return Number.isFinite(d) ? Math.min(1, Math.max(0, d)) : 0.3;
    }

    setSphereDarkness(d){
        d = Number(d);
        if (!Number.isFinite(d)) return;
        this.mParams.spherical.interiorDarkness.setValue(Math.min(1, Math.max(0, d)));
    }

    //
    //  the interior to draw this frame: null without the sphere view or with the
    //  interior off, else {darkness}
    //
    sphereInterior(){
        const sph = this.config.spherical;
        return (sph.enabled && this.getSphereInterior()) ? { darkness: this.getSphereDarkness() } : null;
    }

    //
    //  the sphere view's lights (SphereLighting.js): their switch, and the lighting to
    //  draw this frame: null without the sphere view or with the lights off, else
    //  {ambient, specular, shininess, lights: [{dir, color}]}
    //
    getSphereLighting(){
        const l = this.config.spherical.lighting;
        return !!(l && l.enabled);
    }

    setSphereLighting(on){
        // the param shows it in the gui and tells the listener
        this.mParams.spherical.lighting.enabled.setValue(!!on);
    }

    sphereLighting(){
        const sph = this.config.spherical;
        return (sph.enabled && this.getSphereLighting()) ? sphereLightingState(sph.lighting) : null;
    }

    //
    //  the canvas transform's centre and zoom, from the tool bar
    //
    getCenter(){
        return this.canvasTransform.getCenter();
    }

    setCenter(x, y){
        this.canvasTransform.setCenter([x, y]);
        this.updateCanvasParams();
        this.informListener();
    }

    getZoom(){
        return this.canvasTransform.getZoom()[0];
    }

    //  the turn of the canvas, degrees counterclockwise
    getAngle(){
        return this.canvasTransform.getAngle ? toDegrees(this.canvasTransform.getAngle()) : 0;
    }

    setAngle(degrees){
        if (!this.canvasTransform.setAngle || !Number.isFinite(degrees)) return;
        this.canvasTransform.setAngle(degrees*PI/180);
        this.updateCanvasParams();
        this.informListener();
    }

    //
    //  the geometry of the group in the world (GroupGeometry.js): the group the
    //  renderer folds by, its absolute fitted once per group
    //
    groupAbsolute(){
        const grp = this.getGroup();
        if (!grp) return null;
        if (grp !== this.mAbsoluteGroup) {
            this.mAbsoluteGroup = grp;
            try { this.mAbsolute = groupGeometry(grp); } catch (e) { this.mAbsolute = null; }
        }
        return this.mAbsolute;
    }

    //
    //  the frame of the moves of the geometry geo ('hyperbolic', 'spherical'):
    //  the mirrors taking the unit circle, the model of the moves, onto the
    //  group's absolute in the view plane (the similarity to the absolute in
    //  the world, then the Moebius transform); null for the unit circle of the
    //  view plane itself: the group of another geometry, the group's absolute
    //  the unit circle and no Moebius transform, a projection map on (the
    //  world is no Moebius image of the view plane then)
    //
    modelFrame(geo){
        if (geo !== 'hyperbolic' && geo !== 'spherical') return null;
        if (this.hasProjectionMaps()) return null;
        const g = this.groupAbsolute();
        if (!g || g.kind !== geo) return null;
        const T = similarityMirrors(g.c, geo === 'hyperbolic' ? g.r : g.R);
        // anchored: the anchor, an element of the group, keeps the absolute
        if (this.config.inversive.enabled) T.push(...this.motionTransform());
        return T.length ? T : null;
    }

    //
    //  the mode of the group's geometry, for a document saved without a mode:
    //  screen for a Euclidean group (its pan and zoom stay the camera's, D10),
    //  hyperbolic, spherical, inversive for a Kleinian group; with the sphere
    //  view on, spherical for the first two, as such a document navigated
    //  before the modes were free of the display (D8). Left pending until the
    //  renderer has the document's group (getUniforms)
    //
    modeFromGroup(){
        if (!this.getGroup()) return;
        this.mModeFromGroup = false;
        const g = this.groupAbsolute();
        const kind = g ? g.kind : 'euclidean';
        let mode = (kind === 'euclidean') ? 'screen'
                 : (kind === 'hyperbolic' || kind === 'spherical') ? kind : 'inversive';
        if (this.config.spherical.enabled && (mode === 'screen' || mode === 'hyperbolic')) mode = 'spherical';
        if (mode !== this.config.mode) this.setMode(mode);
    }

    //
    //  the point the euclidean mode's moves keep, in the view plane: the tiling's
    //  infinity carried by M for a Euclidean group (null when M keeps it at
    //  infinity), else the view plane's infinity (null); with conformal maps on
    //  the view plane's (the world is no Moebius image of it then)
    //
    euclideanPole(){
        if (!this.config.inversive.enabled || this.hasProjectionMaps()) return null;
        const g = this.groupAbsolute();
        if (!g || g.kind !== 'euclidean') return null;
        // anchored: the anchor, a Euclidean motion, keeps infinity
        return frameImageOfInfinity(this.motionTransform());
    }

    //
    //  the pole of the moves at the view plane point p: the euclidean mode's
    //  infinity, else the inversive mode's (movePole)
    //
    motionPole(p){
        return (this.getGeometry() === 'euclidean') ? this.euclideanPole() : this.movePole(p);
    }

    //
    //  the pole O of the inversive mode (docs/navigation_modes_plan.md 3.4): its
    //  kind (POLE_KINDS), and a placed one's point of the tiling's plane
    //
    getPoleKind(){
        const k = this.config.inversive.pole;
        return POLE_KINDS.includes(k) ? k : 'infinity';
    }

    setPoleKind(kind){
        if (!POLE_KINDS.includes(kind)) return;
        if (kind === 'point' && this.getPoleKind() !== 'point') {
            // placed where the canvas centre shows
            this.placePoleAtCentre();
            return;
        }
        this.config.inversive.pole = kind;
        this.updatePoleParams();
    }

    //  the placed pole, [x, y] in the tiling's plane; null for the other kinds
    getPole(){
        const c = this.config.inversive;
        return (this.getPoleKind() === 'point') ? [c.poleX, c.poleY] : null;
    }

    //  the pole placed at the tiling's point pnt; null: at the tiling's infinity
    setPole(pnt){
        const c = this.config.inversive;
        if (pnt && Number.isFinite(pnt[0]) && Number.isFinite(pnt[1])) {
            c.pole = 'point';
            c.poleX = pnt[0];
            c.poleY = pnt[1];
        } else {
            c.pole = 'infinity';
        }
        this.updatePoleParams();
    }

    updatePoleParams(){
        if (this.mParams) {
            const p = this.mParams.inversive;
            p.pole.updateDisplay(); p.poleX.updateDisplay(); p.poleY.updateDisplay();
        }
        this.informListener();
    }

    //
    //  the mirrors of the Moebius transform M, the tiling's plane to the view
    //  plane: anchored, the anchor's word and the anchored transform one by
    //  one (the true transform is inexact far out); null when it is off
    //
    tilingMirrors(){
        if (!this.config.inversive.enabled) return null;
        const A = this.mAnch;
        if (!A) return this.config.inversive.itrans;
        const list = [];
        for (const g of A.word) list.push(...A.anchor.sideReflections(g));
        list.push(...A.trans);
        return list;
    }

    //  the view plane point of the tiling's point w (null: its infinity); null for infinity
    tilingToView(w){
        const T = this.tilingMirrors();
        if (!T) return w ? [w[0], w[1]] : null;
        return frameImage(T, w);
    }

    //  the tiling's point of the view plane point v
    viewToTiling(v){
        const T = this.tilingMirrors();
        return T ? frameToModel(T, v) : [v[0], v[1]];
    }

    //  O in the view plane for the kinds fixed in the tiling (infinity, point):
    //  {q} with q null for the view plane's infinity; null for the antipode
    poleInView(){
        const kind = this.getPoleKind();
        if (kind === 'antipode') return null;
        return { q: this.tilingToView(kind === 'point' ? this.getPole() : null) };
    }

    //  the pole placed at the tiling's point the canvas centre shows
    placePoleAtCentre(){
        const cnv = this.canvas;
        const spnt = cnv ? [cnv.width/2, cnv.height/2] : null;
        const v = spnt ? this.planePnt(spnt) : this.canvasTransform.getCenter();
        this.setPole(this.viewToTiling(v));
    }

    //  the pole the moves at the view plane point p use, in the view plane: the
    //  tiling's infinity or placed point carried by M, or the antipode of p;
    //  null for infinity
    movePole(p){
        const o = this.poleInView();
        if (o) return o.q;
        const pp = p[0]*p[0] + p[1]*p[1];
        return (pp > 1.e-12) ? [-p[0]/pp, -p[1]/pp] : null;
    }

    //
    //  where O shows: {s, back} with s its canvas pixel, back true on the back
    //  of the sphere (seen through the globe); null for the antipode, for
    //  infinity in the plane, a point far off the canvas
    //
    poleMark(){
        const o = this.poleInView();
        if (!o) return null;
        let q = o.q, back = false;
        if (this.config.spherical.enabled) {
            // the globe's disk point: the front for |q| <= 1, else the back (infinity at its centre)
            if (!q) {
                q = [0, 0];
                back = true;
            } else {
                const qq = q[0]*q[0] + q[1]*q[1];
                back = qq > 1;
                const f = 2/(1 + qq);
                q = [q[0]*f, q[1]*f];
            }
        } else if (!q) {
            return null;
        }
        const s = this.canvasTransform.world2screen(q);
        if (!s || !Number.isFinite(s[0]) || !Number.isFinite(s[1])) return null;
        const cnv = this.canvas;
        const far = cnv ? 4*Math.max(cnv.width, cnv.height) : 1e5;
        if (Math.abs(s[0]) > far || Math.abs(s[1]) > far) return null;
        return { s, back };
    }

    //  the canvas pixel of a placed pole's mark where it can be dragged: in the
    //  plane, on the front of the sphere; else null
    poleScreen(){
        if (this.getPoleKind() !== 'point') return null;
        const m = this.poleMark();
        return (m && !m.back) ? m.s : null;
    }

    // the pole's mark is shown in the orientation tool, in the inversive mode
    showsPole(){
        return this.getGeometry() === 'inversive' && this.getPoleKind() !== 'antipode';
    }

    //
    //  the pole's mark on the 2D overlay: a ring with a cross for a placed pole,
    //  a ring with "inf" for the tiling's infinity; on the back of the sphere
    //  dashed and without the cross. Its inside is opaque and every line and the
    //  label have a white edge, so that it stands out of any picture
    //
    renderPole(ctx){
        if (!this.showsPole()) return;
        const m = this.poleMark();
        if (!m) return;
        const s = m.s;
        const placed = this.getPoleKind() === 'point';
        const k = (this.canvas && this.canvas.clientWidth) ? this.canvas.width/this.canvas.clientWidth : 1;
        const r = POLE_RADIUS*k;
        const path = () => {
            ctx.beginPath(); ctx.arc(s[0], s[1], r, 0, 2*PI);
            if (placed && !m.back) {
                ctx.moveTo(s[0] - 1.6*r, s[1]); ctx.lineTo(s[0] + 1.6*r, s[1]);
                ctx.moveTo(s[0], s[1] - 1.6*r); ctx.lineTo(s[0], s[1] + 1.6*r);
            }
        };
        ctx.save();
        ctx.fillStyle = POLE_FILL;
        ctx.beginPath(); ctx.arc(s[0], s[1], r, 0, 2*PI); ctx.fill();
        if (m.back) ctx.setLineDash([3*k, 2.5*k]);
        ctx.lineWidth = 3.5*k;
        ctx.strokeStyle = POLE_EDGE;
        path(); ctx.stroke();
        ctx.lineWidth = 1.5*k;
        ctx.strokeStyle = POLE_COLOR;
        path(); ctx.stroke();
        ctx.setLineDash([]);
        const label = placed ? 'O' : 'O ∞', x = s[0] + 1.3*r, y = s[1] - 1.3*r;
        ctx.font = `bold ${Math.round(12*k)}px sans-serif`;
        ctx.lineJoin = 'round';
        ctx.lineWidth = 3*k;
        ctx.strokeStyle = POLE_EDGE;
        ctx.strokeText(label, x, y);
        ctx.fillStyle = POLE_COLOR;
        ctx.fillText(label, x, y);
        ctx.restore();
    }

    // true when the canvas pixel spnt is on a placed pole's mark
    hitsPole(spnt, evt){
        const s = this.poleScreen();
        if (!s) return false;
        const k = cssScale(evt, this.canvas);
        return Math.hypot(spnt[0] - s[0], spnt[1] - s[1]) <= (POLE_RADIUS + 4)*k;
    }

    setZoom(zoom){
        if (!(zoom > 0)) return;
        this.canvasTransform.setZoom(zoom);
        this.updateCanvasParams();
        this.informListener();
    }

    //
    //  the gestures of the current mode, for the tool's help line; primary:
    //  the orientation tool, where plain gestures make the mode's motions
    //
    gestureHint(primary){
        const geo = this.getGeometry();
        const view = 'Space+drag or middle drag moves the canvas in every tool; ` goes back to the view before home or a reset';
        const screen = 'drag moves the canvas, the wheel scrolls it (Shift: sideways), Ctrl+wheel zooms it at the pointer, ' +
                       'Ctrl+Shift+wheel turns it about the pointer';
        if (!geo)
            return `screen pan and zoom: ${screen}; ${view}`;
        // the mode's gestures: plain in the orientation tool, with Alt in the others
        const m = primary ? '' : 'Alt+';
        const other = primary ? 'with Alt the canvas instead (screen pan and zoom)' : 'without Alt they move the canvas (screen pan and zoom)';
        if (geo === 'euclidean') {
            const inf = this.euclideanPole() ? ' (its infinity stays where the Moebius transform puts it)' : '';
            return `Euclidean moves of the tiling${inf}: ${m}drag pans it, the point follows the pointer; ${m}wheel scrolls it ` +
                   `(Shift: sideways); ${m}Ctrl+wheel zooms it at the pointer; ${m}Ctrl+Shift+wheel turns it about the pointer; ${other}; ${view}`;
        }
        if (geo === 'inversive') {
            const kind = this.getPoleKind();
            const pole = (kind === 'point') ? 'the pole O, a point of the tiling (drag its mark)'
                       : (kind === 'antipode') ? 'the antipode of the pointer'
                       : "the tiling's infinity (its Euclidean moves; the pole O in the bar)";
            return `Moebius moves about ${pole}: ${m}drag takes the point along fixing O; ${m}wheel draws towards the pointer ` +
                   `(fixed points the pointer and O), ${m}Shift+wheel turns about both, ${m}Ctrl+wheel draws too; ` +
                   `${m}Ctrl+Shift+wheel turns about the pointer and O; ${other}; ${view}`;
        }
        const own = this.modelFrame(geo) ? ' of the group' : '';
        const what = (geo === 'spherical') ? `turns the sphere${own}` : `moves the hyperbolic plane${own}`;
        return `${m}drag ${what}, the point follows the pointer; ${m}wheel too (Shift: sideways); ` +
               `${m}Ctrl+Shift+wheel turns about the pointer; Ctrl+wheel zooms the canvas at the pointer, ` +
               `Ctrl+Alt+wheel brings the point under the pointer to the centre; ${other}; ${view}`;
    }

    onResetInversiveTrans(){
        if(DEBUG)console.log(`${MYNAME}.onResetInversiveTrans()`);

        this.jumpView(() => {
            this.config.inversive.itrans = [];
            this.mParams.inversive.itrans.updateDisplay();
        });
        this.informListener();
    }

    onResetEuclideanTrans(){

        if(DEBUG)console.log(`${MYNAME}.onResetEuclideanTrans()`);
        this.jumpView(() => {
            this.canvasTransform.reset();
            this.updateCanvasParams();
        });

        this.informListener();

    }

    onResetSphericalTrans(){
        
        console.log(`${MYNAME}.onResetSphericalTrans()`);
        // the turns of the sphere are in the Moebius transform
        this.onResetInversiveTrans();

    }

    // 
    //  animation param changed
    //    
    onAnimationChanged(){
        
        if(this.config.options.animation){
            
           this.informListener(); // start animation callback  
           
        } else {
            
            if (this.mWheelTimeout) {
                clearTimeout(this.mWheelTimeout);
                this.mWheelTimeout = 0;
            }
            this.mAnimatedPointer = null; // stop animation callback 
            
        }
    }

    makeOptionsParams(){
        let opt = this.config.options;
        let onc = this.onAnimationChanged.bind(this);
        return ParamGroup({
            name: 'options',
            params: {
                animation: ParamBool({obj:opt, key: 'animation', onChange: onc}),
                infinite:  ParamBool({obj: opt, key: 'infinite', name: 'infinite pan',
                    onChange: () => this.informListener(),
                    tooltip: 'automatically reposition the view anchor when panning (infinite pan); off: keep folding anchored at the fundamental domain (no jumps with finite iterations)'}),
            }
        });
    }
    
    makeEuclideanParams(){
        
        let obj = this.config.euclidean;
        let ret = this.onResetEuclideanTrans.bind(this);
        let occ = this.onCenterChanged.bind(this);
        let ozc = this.onZoomChanged.bind(this);
        let oac = this.onAngleChanged.bind(this);
        
        return ParamGroup({
            name: 'euclidean',
            params: {
            //enabled: ParamBool({obj: obj, key: 'enabled', onChange:opc}),
            reset:      ParamFunc({func:ret,  name: 'reset'}),
            centerX:    ParamFloat({obj:obj,  key:'centerX', name: 'x-center', onChange:occ}),
            centerY:    ParamFloat({obj:obj,  key:'centerY', name: 'y-center', onChange:occ}),
            zoom:       ParamFloat({obj:obj,  key:'zoom',                      onChange:ozc}),
            angle:      ParamFloat({obj:obj,  key:'angle', name: 'angle°',      onChange:oac}),
        }
        });
    }
    
    makeInversiveParams(){
        
        let obj = this.config.inversive;
        let otc = this.onTransStringChanged.bind(this);
        let opc = this.onChanged.bind(this);
        let ort = this.onResetInversiveTrans.bind(this);
        
        return ParamGroup({
            name: 'inversive',
            params: {
                enabled: ParamBool({obj: obj, key: 'enabled', onChange:opc}),
                itrans:  ParamInvTrans({obj: obj, key: 'itrans', name: 'inv trans', onChange:otc}),
                reset:  ParamFunc({func: ort, name: 'reset'}),
                // the pole O (POLE_KINDS), a placed one a point of the tiling's plane
                pole:    ParamChoice({obj: obj, key: 'pole', name: 'pole O', choice: POLE_KINDS, onChange: () => this.informListener()}),
                poleX:   ParamFloat({obj: obj, key: 'poleX', name: 'pole x', onChange: () => this.informListener()}),
                poleY:   ParamFloat({obj: obj, key: 'poleY', name: 'pole y', onChange: () => this.informListener()}),
                // phase 2: the anchored view (anchorFrame), null when not anchored;
                // documents saved before it have none. One set and still waiting for
                // its frame (a document just loaded, back) is the value
                anchored: ParamCustom({
                    getValue: () => this.mAnchPending ? cloneViewValue(this.mAnchPending)
                                  : this.mAnch ? { trans: this.mAnch.trans, word: this.mAnch.word.slice() } : null,
                    setValue: (v) => { this.mAnchPending = (v && Array.isArray(v.trans) && Array.isArray(v.word)) ? v : null; },
                }),
            }
        });
    }

    makeSphericalParams(){
        
        let obj = this.config.spherical;
        let opc = this.onChanged.bind(this);
        return ParamGroup({
            name: 'spherical',
            params: {
                enabled: ParamBool({obj: obj, key: 'enabled', onChange:opc}),
                interior: ParamBool({obj: obj, key: 'interior', onChange: () => this.informListener()}),
                interiorDarkness: ParamFloat({obj: obj, key: 'interiorDarkness', name: 'darkness', min: 0, max: 1, step: 0.01,
                                              onChange: () => this.informListener()}),
                reset:  ParamFunc({func: this.onResetSphericalTrans.bind(this), name: 'reset'}),
                lighting: this.makeSphereLightingParams(),
            }
        });
    }

    //
    //  the lights of the sphere view (SphereLighting.js): ambient, the highlight, and two
    //  lights fixed to the viewer, each by its azimuth (degrees counterclockwise from the
    //  right) and elevation (degrees from the canvas toward the viewer)
    //
    makeSphereLightingParams(){

        if (!this.config.spherical.lighting) this.config.spherical.lighting = sphereLightingFilled();
        const obj = this.config.spherical.lighting;
        const inf = () => this.informListener();
        const light = (key, name) => {
            if (!obj[key]) obj[key] = sphereLightingFilled()[key];
            const o = obj[key];
            return ParamGroup({
                name,
                params: {
                    enabled:   ParamBool({obj: o, key: 'enabled', name: 'on', onChange: inf}),
                    azimuth:   ParamFloat({obj: o, key: 'azimuth', min: -180, max: 180, step: 1, onChange: inf}),
                    elevation: ParamFloat({obj: o, key: 'elevation', min: -90, max: 90, step: 1, onChange: inf}),
                    color:     ParamColor({obj: o, key: 'color', name: 'colour', onChange: inf}),
                    intensity: ParamFloat({obj: o, key: 'intensity', min: 0, max: 2, step: 0.01, onChange: inf}),
                }
            });
        };
        return ParamGroup({
            name: 'lighting',
            params: {
                enabled:   ParamBool({obj, key: 'enabled', name: 'on', onChange: inf}),
                ambient:   ParamFloat({obj, key: 'ambient', min: 0, max: 2, step: 0.01, onChange: inf}),
                specular:  ParamFloat({obj, key: 'specular', min: 0, max: 2, step: 0.01, onChange: inf}),
                shininess: ParamFloat({obj, key: 'shininess', min: 1, max: 200, step: 1, onChange: inf}),
                light1:    light('light1', 'light 1'),
                light2:    light('light2', 'light 2'),
            }
        });
    }


    onTransStringChanged(){
        if(DEBUG)console.log(`${MYNAME}.onTransChanged()`);
    }

    
    getParamsMap() {
        
        return getParamValues(this.mParams);

    }
    
    //
    // set parameters value from the map  
    //
    setParamsMap(pmap, initialize=false) {
        // legacy compatibility 
        if(DEBUG) console.log(`${MYNAME}.setParamsMap()`, pmap);
        if(this.mAnimatedPointer) this.mAnimatedPointer.stop();
        
        if(isDefined(pmap.centerX)){
            // legacy files 
            pmap.euclidean = {centerX: pmap.centerX, centerY: pmap.centerY, zoom:pmap.zoom };
            if(DEBUG)console.log(`${MYNAME}.  euclidean`, pmap);        
        }
        // documents saved before the canvas could turn are upright
        if (pmap.euclidean && !isDefined(pmap.euclidean.angle))
            pmap = {...pmap, euclidean: {...pmap.euclidean, angle: 0}};
        // the pole O before it was a point of the tiling (2026-12-07): poleSet, a
        // point of the view plane, at infinity while not placed (with the sphere
        // view the pointer's antipode); none before the inversive mode
        if (pmap.inversive && !isDefined(pmap.inversive.pole) && (initialize || isDefined(pmap.inversive.poleSet)))
            pmap = {...pmap, inversive: this.upgradePole(pmap)};
        // documents saved before the sphere's interior show it (docs/sphere_interior_plan.md, D1)
        if (initialize && pmap.spherical && !isDefined(pmap.spherical.interior))
            pmap = {...pmap, spherical: {interiorDarkness: 0.3, ...pmap.spherical, interior: true}};
        // the lights: what a document has not saved (all of it before them) takes the
        // defaults, the lights off
        if (initialize && pmap.spherical)
            pmap = {...pmap, spherical: {...pmap.spherical, lighting: sphereLightingFilled(pmap.spherical.lighting)}};
        // documents saved without an explicit infinite-pan flag default to infinite pan on
        if (initialize && !(pmap.options && isDefined(pmap.options.infinite)))
            pmap = {...pmap, options: {...(pmap.options || {}), infinite: true}};
        // saved before the screen mode (2026-12-07): its 'euclidean' moved the canvas alone,
        // the screen mode now (docs/navigation_modes_plan.md 8.3)
        if (pmap.mode === 'euclidean' && !(pmap.modesVersion >= MODES_VERSION))
            pmap = {...pmap, mode: 'screen'};
        // a document saved without a mode starts in its group's (modeFromGroup)
        this.mModeFromGroup = !isDefined(pmap.mode);
        // a document's values: its view becomes the document view once it is all
        // loaded (documentLoaded), with the frame's aspect (none before 2026-11-16)
        if (initialize) this.mLoaded = { aspect: fileAspect(pmap.euclidean) };
        setParamValues(this.mParams, pmap, initialize);
        
        
        //return;
        
        /*
        //setParamValues(this.mParams, paramsMap);        
        if(pmap.transforms) {
            
        //    pmap = upgradeParamMap_v0(pmap);
       // }
        
            // legacy names 
            this.config.inversive.itrans = (pmap.transforms) ? pmap.transforms : [];
            this.mParams.inversive.itrans.updateDisplay();
        }
        if(pmap.position){
            this.canvasTransform.setCenter(pmap.position);
            //this.mParams.centerX.setValue(pmap.position[0]);
            //this.mParams.centerY.setValue(pmap.position[1]);
        }
        //if(pmap.zoom)this.canvasTransform.setZoom(pmap.zoom);
        if(pmap.zoom){
            this.mParams.euclidean.zoom.setValue(pmap.zoom);
            this.canvasTransform.setZoom(pmap.zoom);
        }
        //if(pmap.projection)this.mParams.projection.setValue(pmap.projection);
        */
    }

    //
    //  the inversive values of a document saved with the pole O in the view
    //  plane (poleSet, poleX, poleY): a placed pole taken back to the tiling's
    //  plane by M^-1; none placed, the tiling's infinity, or with the sphere
    //  view the pointer's antipode (how such a document navigated)
    //
    upgradePole(pmap){
        const inv = pmap.inversive;
        const sphere = (pmap.spherical && isDefined(pmap.spherical.enabled)) ? !!pmap.spherical.enabled : !!this.config.spherical.enabled;
        const out = {...inv, pole: sphere ? 'antipode' : 'infinity'};
        delete out.poleSet;
        if (inv.poleSet && Number.isFinite(inv.poleX) && Number.isFinite(inv.poleY)) {
            const on = isDefined(inv.enabled) ? !!inv.enabled : !!this.config.inversive.enabled;
            const T = (on && Array.isArray(inv.itrans)) ? inv.itrans : [];
            const q = T.length ? frameToModel(T, [inv.poleX, inv.poleY]) : [inv.poleX, inv.poleY];
            if (Number.isFinite(q[0]) && Number.isFinite(q[1])) {
                out.pole = 'point';
                out.poleX = q[0];
                out.poleY = q[1];
            }
        }
        return out;
    }

    upgradeParams_v0(pmap){
        return {
            
        }
    }

    //
    // convert projection form string into numerical id used in GPU
    // 
    getProjectionID() {

        return PROJECTION_NAMES.indexOf(this.config.projection);

    }

    //
    //  init GUI controls
    //
    initGUI(options) {
        if(DEBUG) console.log(`${MYNAME}.initGUI()`, this.config);
        if(options.folder)
            createParamUI(options.folder, this.mParams);
        if(options.onChanged) this.onChanged = options.onChanged;

    }

    //
    //  called form UI on resetView button click
    //
    onResetView() {

        this.jumpView(() => this.reset());

    }

    //
    // set navigation params to default
    //
    reset() {

        this.canvasTransform.reset();
        
        this.config.inversive.itrans = [];
        this.mParams.inversive.itrans.updateDisplay();
        this.updateCanvasParams();

        this.informListener();

    }

    updateCanvasParams(){
        
        let cfg = this.config.euclidean;
        let par = this.mParams.euclidean;
        
        let ct = this.canvasTransform;
        let center = ct.getCenter();
        
        cfg.centerX = center[0];
        cfg.centerY = center[1];
        // getZoom() returns [zoom]
        cfg.zoom = ct.getZoom()[0];
        if (ct.getAngle) cfg.angle = toDegrees(ct.getAngle());
        
        par.centerX.updateDisplay();
        par.centerY.updateDisplay();
        par.zoom.updateDisplay();
        par.angle.updateDisplay();
                        
    }
    
    //
    // render UI onto canvas
    //
    render(context, transform) {

        if (!this.config.hasGrid)
            return;

        var thickLine = {
            lineStyle: "#2222FF",
            lineWidth: 3,
            shadowWidth: 0
        };
        var thinLine = {
            lineStyle: "#2222FF",
            lineWidth: 1,
            shadowWidth: 0
        };
        var superThinLine = {
            lineStyle: "#2222FF",
            lineWidth: 0.2,
            shadowWidth: 0
        };

        var ctrans = transform.getCanvasTransform();

        switch (this.config.projection) {

        case 'circle':
        case 'uhp':
            iDrawSplane(iSphere([0, 0, 0, 1]), context, ctrans, thickLine);
            //iDrawSplane(iPlane([1,0,0,0]), context, ctrans,thickLine);
            //iDrawSplane(iPlane([0,1,0,0]), context, ctrans,thickLine);
            break;
        }

        var lt = ctrans.screen2world([0, 0]);
        var cw = context.canvas.width;
        var ch = context.canvas.height;
        var br = ctrans.screen2world([cw, ch]);
        var gridMinX = abs(lt[0]);

        var srad = 20;
        context.beginPath();

        var gridIncrement = this.getGridIncrement(br[0] - lt[0]);
        // remember the increment
        this.gridIncrement = gridIncrement;

        var nx = (br[0] - lt[0]) / gridIncrement;
        var gridX0 = Math.ceil(lt[0] / gridIncrement) * gridIncrement;
        var ny = (lt[1] - br[1]) / gridIncrement;
        var gridY0 = Math.ceil(br[1] / gridIncrement) * gridIncrement;

        context.strokeStyle = thinLine.lineStyle;
        context.lineWidth = thinLine.lineWidth;
        this.drawGrid(context, ctrans, [gridX0, br[1]], [gridX0, lt[1]], [gridIncrement, 0], nx);
        this.drawGrid(context, ctrans, [lt[0], gridY0], [br[0], gridY0], [0, gridIncrement], ny);

        // draw another fine grid
        gridIncrement /= 10;
        nx = (br[0] - lt[0]) / gridIncrement;
        gridX0 = Math.ceil(lt[0] / gridIncrement) * gridIncrement;
        ny = (lt[1] - br[1]) / gridIncrement;
        gridY0 = Math.ceil(br[1] / gridIncrement) * gridIncrement;

        context.strokeStyle = superThinLine.lineStyle;
        context.lineWidth = superThinLine.lineWidth;
        this.drawGrid(context, ctrans, [gridX0, br[1]], [gridX0, lt[1]], [gridIncrement, 0], nx);
        this.drawGrid(context, ctrans, [lt[0], gridY0], [br[0], gridY0], [0, gridIncrement], ny);

        //this.drawGridCaptions(context, ctrans, [gridX0,br[1]], nx);

    } // render

    //
    //  draw set of parallel segments with given ends and increment
    //
    drawGrid(context, transform, p0, p1, increment, count) {

        for (var c = 0; c < count; c++) {

            var x0 = p0[0] + c * increment[0];
            var y0 = p0[1] + c * increment[1];

            var x1 = p1[0] + c * increment[0];
            var y1 = p1[1] + c * increment[1];

            var s0 = transform.world2screen([x0, y0]);
            var s1 = transform.world2screen([x1, y1]);

            context.moveTo(s0[0], s0[1]);
            context.lineTo(s1[0], s1[1]);
        }
        context.stroke();
    }

    //
    //  return appropriate grid increment for given region size
    //
    getGridIncrement(size) {

        // log of smallest size with rounded ends
        var logsize = Math.log(size) * Math.LOG10E;
        var fl = Math.floor(logsize - 0.3);
        return 1 * Math.pow(10, fl);

        //var fract = logsize-fl;
        //if(fract < 0.1)
        //  return 0.1 * Math.pow(10, fl);
        //else if(fract < 0.5)
        //  return 0.5 * Math.pow(10, fl);
        //else
        //  return 1 * Math.pow(10, fl);

    }

    setListener(listener) {
        this.listener = listener;
    }

    //
    //  inform listener that navigation param was changed
    //
    informListener() {
        
        if(this.pointerData)this.pointerData.log.push({log: `${MYNAME}.informListener()`, timeStamp: this.timeStamp});
        if (this.onChanged) {
            this.onChanged();
        }
    }
    //
    //
    //
    setCanvas(canvas) {

        this.canvas = canvas;

    }

    //
    //  return transformation which maps pixels into world coordinates
    //
    getCanvasTransform() {

        return this.canvasTransform;

    }

    release() {

        if (isDefined(this.canvas)) {
            this.canvas = undefined;
        }
    }

    getPixelSize() {
        return this.canvasTransform.getPixelSize();
    }

    //
    // apply only canvas transform
    //
    world2screen(pnt) {
        return this.canvasTransform.world2screen(pnt);
    }

    //
    // apply only canvas transform
    //
    screen2world(pnt) {
        return this.canvasTransform.screen2world(pnt);
    }

    //
    //  apply complete composite transformation World2Screen(ITransform(pnt))
    //
    transform2screen(w) {
        // apply ITransform (the tools' one: getToolTransform)
        var iw = iTransformU4(this.getToolTransform(), iPoint([w[0], w[1], 0, 0]));

        if(false)console.log(`${MYNAME}.transform2screen(%7.5f,%7.5f,)`,w[0],w[1]);
        // apply projection
        switch (this.config.projection) {
        default:
            this.inversiveTransformQ = true;
            break;
        case 'log': // log
            this.inversiveTransformQ = false;
            var vw = cLog(iw.v);
            iw.v[0] = vw[0];
            iw.v[1] = vw[1];
            break;
        case 'band': // band
            this.inversiveTransformQ = false;
            var vw = cDisk2Band(iw.v);
            iw.v[0] = vw[0];
            iw.v[1] = vw[1];
            break;
            // TO DO ADD UHP, and in frag
        }
        //console.log('vw:(%7.5f,%7.5f,)',iw.v[0],iw.v[1]);
        let sp = this.canvasTransform.world2screen([iw.v[0], iw.v[1]]);
        if(false)console.log('wp-> sp:[', fa2s(w, 4), ',', fa2s(iw.v,4), sp[0].toFixed(1), sp[1].toFixed(1));
        return sp;
    }

    //
    //  apply complete inverse transformation (iT^(-1) o Screen2World) (s))
    //
    transform2world(sPnt) {

        // apply inverse canvas transform
        var v = this.canvasTransform.screen2world(sPnt);
        //console.log("transform2world[%d, %d] -> [%f, %f] ", s[0], s[1],v[1], v[1]);
        // apply inverse transform
        var pw = iInverseTransformU4(this.getToolTransform(), iPoint([v[0], v[1], 0, 0]));
        var w = pw.v;
        // apply projection
        switch (this.config.projection) {
        default:
            break;
        case 'band': //Band
            var ww = cBand2Disk(w);
            w[0] = ww[0];
            w[1] = ww[1];
        case 'log': // Log
            var ww = cExp(w);
            w[0] = ww[0];
            w[1] = ww[1];
            break;
        }
        return [w[0], w[1]];

    }

    //
    //
    //
    getInversiveTransform() {
        //note: not the inverse transform, but the transform in inversive form!
        return this.config.inversive.itrans;
    }

    setInversiveTransform(trans) {
        //note: not the inverse transform, but the transform in inversive form!
        this.config.inversive.itrans = trans;
        this.mParams.inversive.itrans.updateDisplay();
    }

    //
    //  the maps the shaders apply to a canvas point after the canvas transform, as a
    //  view chain descriptor (ViewChain.js), from the same data the uniforms carry:
    //  the sphere, the Moebius transform as the GPU gets it and the steps of the
    //  list of conformal transformations at the last frame's time
    //
    //  exact: the Moebius transform's own mirrors, without the lines the GPU gets
    //  for giant circles (the view anchor composes them in double)
    //
    viewChain(exact = false) {
        const itc = this.config.inversive;
        const inv = itc.enabled ? GroupUtils.getInverseTransform(this.getToolTransform()) : null;
        return {
            sphere:  !!this.config.spherical.enabled,
            moebius: inv ? (exact ? inv : gpuTransform(inv, this.viewReach())) : null,
            // the list of conformal transformations, its steps in the shaders' order
            steps:   this.mProjection.getChain ? this.mProjection.getChain() : [],
        };
    }

    //
    //  the view chain in the true world (config.inversive.itrans rather than the anchored
    //  copy A.trans), for items that belong to the un-folded world (the pattern box)
    //
    trueViewChain(exact = false) {
        const itc = this.config.inversive;
        const inv = itc.enabled ? GroupUtils.getInverseTransform(itc.itrans) : null;
        return {
            sphere:  !!this.config.spherical.enabled,
            moebius: inv ? (exact ? inv : gpuTransform(inv, this.viewReach())) : null,
            steps:   this.mProjection.getChain ? this.mProjection.getChain() : [],
        };
    }

    //
    //  the view's chain cut at a row of the list of conformal transformations: the
    //  sphere, the Moebius transform and the steps of the rows after it, those
    //  nearer the screen (with withRow its own too). The pixels then show the plane
    //  on that side of the row, where its own handles and marks live
    //  (TransformHandles.js); screenToWorld, screenScale, worldToScreenPlace and
    //  whereShown take such a chain in place of the whole one
    //
    viewChainAt(row, withRow = false) {
        const chain = this.viewChain(true);
        chain.steps = this.mProjection.getChainAt ? this.mProjection.getChainAt(row, withRow) : chain.steps;
        return chain;
    }

    //
    //  the world point the screen shows at the canvas pixel spnt, as the shaders
    //  compute it (makeSphericalProjection, makeProjection): the canvas transform
    //  and the whole view chain. exact is false off the sphere, where nothing is
    //  drawn, and where a map sends the point to infinity.
    //  chain: another chain than the view's whole one (viewChainAt)
    //  returns {pnt: [x, y], exact}
    //
    screenToWorld(spnt, chain = null) {
        // the exact chain: the layers and the editing overlay compose the view in double
        return viewChainToWorld(chain || this.viewChain(true), this.canvasTransform.screen2world(spnt));
    }

    //
    //  off the sphere view's disk the canvas shows no world point (screenToWorld
    //  gives exact false): the world point of the sphere's rim nearest the canvas
    //  pixel spnt, on the front, for the tools' pointer there (a drag that leaves the
    //  sphere slides along its rim). null without the sphere view and on the disk
    //
    sphereRimPoint(spnt, chain = null) {
        if (!this.config.spherical.enabled) return null;
        const p = this.canvasTransform.screen2world(spnt);
        const r = Math.hypot(p[0], p[1]);
        if (!(r >= 1)) return null;
        const k = (1 - 1e-9)/r;
        const w = viewChainToWorld(chain || this.viewChain(true), [p[0]*k, p[1]*k]);
        return w.exact ? w.pnt : null;
    }

    //
    //  world units per canvas pixel at the canvas pixel spnt: the canvas
    //  transform's pixel size times the chain's local magnification there
    //
    screenScale(spnt, chain = null) {
        return this.canvasTransform.getPixelSize()*viewChainScale(chain || this.viewChain(true), this.canvasTransform.screen2world(spnt));
    }

    //
    //  the canvas pixel showing the world point wpnt: the whole view chain taken
    //  backwards (ViewChain.js viewChainToScreen). Under the list of conformal
    //  transformations a world point can show at many places: the answer is the
    //  one on the sheet of the seed, a canvas pixel near where it is wanted (the
    //  pointer; the canvas centre without one).
    //  returns {pnt: [x, y], shown}: shown is false where the pixel there shows
    //  another world point (the exponent's other sheets, a point outside the
    //  periodic wrap's cell); null where there is no place (the back of the
    //  sphere, a map's infinity)
    //
    worldToScreenPlace(wpnt, seed, chain = null) {
        const ct = this.canvasTransform;
        const sp = seed ? ct.screen2world(seed) : ct.getCenter();
        const r = viewChainToScreen(chain || this.viewChain(true), wpnt, sp);
        return r ? { pnt: ct.world2screen(r.pnt), shown: r.shown } : null;
    }

    //
    //  the canvas pixel where the picture shows the world point wpnt, null when it
    //  shows it nowhere: on the sheet of the seed (a canvas pixel) when that place
    //  is on the canvas, else on the sheet of the canvas centre. For what is put
    //  next to a world point on the 2D canvas (a label)
    //
    whereShown(wpnt, seed, chain = null) {
        const cnv = this.canvas;
        const onCanvas = (p) => !cnv || (p[0] >= 0 && p[1] >= 0 && p[0] <= cnv.width && p[1] <= cnv.height);
        chain = chain || this.viewChain(true);
        const r = this.worldToScreenPlace(wpnt, seed, chain);
        if (r && r.shown && onCanvas(r.pnt)) return r.pnt;
        if (seed && viewChainHasSheets(chain)) {
            const c = this.worldToScreenPlace(wpnt, null, chain);
            if (c && c.shown && onCanvas(c.pnt)) return c.pnt;
        }
        return (r && r.shown) ? r.pnt : null;
    }

    //
    //  a canvas pixel for the world point wpnt, always one: under the list of
    //  conformal transformations the place on the seed's sheet (worldToScreenPlace,
    //  shown or not); without them, and where the chain has no place, the sphere
    //  and the Moebius transform backwards (a point on the back of the sphere at
    //  its place seen through it). For a pixel's step from a point (the nudge) and
    //  the scale at a point; a label asks whereShown
    //
    worldToScreen(wpnt, seed) {
        if (this.hasProjectionMaps()) {
            const r = this.worldToScreenPlace(wpnt, seed);
            if (r && Number.isFinite(r.pnt[0]) && Number.isFinite(r.pnt[1])) return r.pnt;
        }
        let p = [wpnt[0], wpnt[1]];
        const itc = this.config.inversive;
        if (itc.enabled) {
            const tr = this.getToolTransform();
            let ip = iPoint([p[0], p[1], 0, 0]);
            for (let i = 0; i < tr.length; i++) ip = iReflectU4(tr[i], ip);
            p = [ip.v[0], ip.v[1]];
        }
        if (this.config.spherical.enabled) {
            const f = 2/(1 + p[0]*p[0] + p[1]*p[1]);
            p = [p[0]*f, p[1]*f];
        }
        return this.canvasTransform.world2screen(p);
    }

    //
    //  the farthest distance from 0 of the points the GPU moves by the
    //  inversive transform: those of the canvas, of the front hemisphere
    //  with the spherical projection
    //
    viewReach() {
        const ct = this.canvasTransform;
        const c = ct.getCenter();
        const s = ct.getWorldSize();
        let x = Math.hypot(c[0], c[1]) + 0.5*Math.hypot(s[0], s[1]);
        if (this.config.spherical.enabled) {
            x = Math.min(x, 1);
            x = x/(1 + sqrt(1 - x*x));
        }
        return x;
    }

    //
    //  true when world to screen is a similarity (lines stay lines)
    //
    isLinearView() {
        return !this.config.inversive.enabled && !this.config.spherical.enabled
            && (!this.mProjection.isIdentity || this.mProjection.isIdentity());
    }

    //
    //  true when one of the conformal transformations is on: a world point can
    //  then show at many places of the canvas (worldToScreen takes a seed), and
    //  the world is no Moebius image of the view plane
    //
    hasProjectionMaps() {
        return !!(this.mProjection.isIdentity && !this.mProjection.isIdentity());
    }

    //
    //  true when a world point shows at more than one place: one of the conformal
    //  transformations that are on has many values the other way (the band, the
    //  periodic wrap, the rational map). What is placed by worldToScreen then
    //  depends on its seed
    //
    viewHasSheets() {
        if (!this.hasProjectionMaps() || !this.mProjection.getChain) return false;
        return viewChainHasSheets({ steps: this.mProjection.getChain() });
    }

    //
    //
    //
    getUniforms(un, timestamp) {
        
        this.timeStamp = timestamp;
        if (this.mModeFromGroup) this.modeFromGroup();
            
        if(this.mAnimatedPointer){
            
            let ap = this.mAnimatedPointer;
            
            if(ap.isMoving(timestamp)) {
                switch(ap.eventData.type){
                    case 'pointermove': {
                        ap.calculate(timestamp); 
                        let pnt  = ap.getPnt();
                        this.onPointerDrag(pnt, ap.eventData);
                        if(DEBUG && this.pointerData) {
                            this.pointerData.log.push({log: 'pointer moving', timestamp: timestamp});
                            this.pointerData.pointerX.push({x: timestamp, y: pnt[0]});
                        }                        
                    }                    
                    break;
                    
                    case 'wheel':{
                        let w0 = ap.getPnt();  // wheel position before motion
                        ap.calculate(timestamp);
                        let w1  = ap.getPnt(); // position after motion
                        //if(DEBUG) console.log('w0: w1: ', w0, w1);
                        this.onPointerWheel([w1[0]-w0[0], w1[1]-w0[1]], ap.eventData);
                        if(DEBUG && this.pointerData) {
                            let pd = this.pointerData;
                            pd.log.push({log: 'wheel', timestamp: timestamp});
                            pd.pointerX.push({x: timestamp, y: w1[1]});
                        }
                    }
                    break;
                }
                this.informListener();
            } else {
                //if(DEBUG && this.pointerData) this.pointerData.log.push({log: 'pointer stopped', timestamp: timestamp});
                if(true) console.log('   pointer stopped ',timestamp);
                ap.stop();
                this.mAnimatedPointer = null;
            }
            
        }
        //console.log(`${MYNAME}.getUniforms()`);
        var ct = this.canvasTransform;

        if (ct.getUniforms) un = ct.getUniforms(un, timestamp);
        if(false)console.log(`${MYNAME}.getUniforms() un: `, un);
        if(false) console.log(`${MYNAME} invtras: `, );
        if (this.config.inversive.enabled) this.normalizeTransforms();
        this.moebiusUniforms(un);

        un.u_sphericalProjectionEnabled = this.config.spherical.enabled;
        // the front of the sphere: a program keeps the last value it was given, so the
        // back pass's true is undone every time (SymRenderer.renderGLCanvas)
        un.u_sphereBack = false;

        un = this.mProjection.getUniforms(un, timestamp);
        
        return un;

    }

    //
    // handler of all registered events
    //
    handleEvent(evt) {

        evt.preventDefault();
        //console.log(`${MYNAME}.handleEvent()`, evt);
        switch (evt.type) {
        case 'click':
            this.onButtonClicked(evt);
            break;
        case 'pointerenter':
            this.onPointerEnter(evt);
            break;
        case 'pointerleave':
            this.onPointerLeave(evt);
            break;
        case 'pointermove':
            this.onPointerMove(evt);
            break;
        case 'pointerdown':
            this.onPointerDown(evt);
            break;
        case 'pointerup':
            this.onPointerUp(evt);
            break;
        case 'pointercancel':
            this.onPointerCancel(evt);
            break;
        case 'wheel':
            this.onWheel(evt);
            break;

        default:
            return;
        }
    }

    //
    //  Alt let go after an Alt gesture is not the browser's menu key
    //
    handleKey(evt) {

        if (evt.key !== 'Alt')
            return;
        if (evt.type === 'keydown') {
            if (!evt.repeat) this.mAltGesture = false;
        } else if (this.mAltGesture) {
            this.mAltGesture = false;
            evt.preventDefault();
        }
    }

    onButtonClicked(evt) {

        if(DEBUG)console.log(`${MYNAME}.onButtonClicked()`, evt);

    }

    onPointerEnter(evt){
        if(DEBUG)console.log('onPointerEnter', evt);
        this.prevPointerPos = canvasPnt(evt);
    }

    onPointerLeave(evt){

        if(DEBUG) console.log('onPointerLeave', evt);
        // equivalent to
        this.onPointerUp(evt);
        //this.mPointerDown = false;

    }

    //
    //
    //
    onPointerDown(evt) {

        // Only primary (left), middle-pan, or touch pointers initiate navigation gestures
        if (evt.pointerType !== 'touch' && evt.button !== 0 && evt.button !== 1) {
            return;
        }
        const spnt = canvasPnt(evt);
        this.prevPointerPos = spnt;
        if(DEBUG)console.log(`${MYNAME}.onPointerDown()`, evt);
        // the pole's mark: a drag moves the pole
        this.mPoleDrag = false;
        if (evt.navigatorTool && evt.button === 0 && this.showsPole() && this.hitsPole(spnt, evt)) {
            if (this.mAnimatedPointer) { this.mAnimatedPointer.stop(); this.mAnimatedPointer = null; }
            this.mPoleDrag = true;
            this.mPointerDown = false;
            evt.frameCursor = POLE_CURSOR;
            evt.isConsumed = true;
            return;
        }
        // the document frame's handles (the orientation tool, the frame shown on the canvas)
        if (this.mFrame.pointerDown(evt)) {
            if (this.mAnimatedPointer) { this.mAnimatedPointer.stop(); this.mAnimatedPointer = null; }
            this.mPointerDown = false;
            evt.isConsumed = true;
            return;
        }
        this.mPointerDown = true;
        this.mCoast = null;     // the last geometry step of the drag, for the motion after it

        if(this.config.options.animation){

            // a new pointer: a press stops the motion going on
            let ap = new AnimatedPointer();
            this.mAnimatedPointer = ap;
            ap.setMouse(spnt[0], spnt[1]);
            ap.synchronize();
            ap.setDragState(true, this.timeStamp);
            ap.eventData = evt; // remember the mouse state
            ap.setParams(this.getPointerDragParams(evt));
            if(DEBUG) {
                this.pointerData = this.getEmptyPointerData();
                this.pointerData.log.push({log:'onPointerDown()', evt: evt});
            }

            // to initiate rendering call
            this.informListener();

        } else {

            var pw = this.canvasTransform.screen2world(spnt);
            var pr = Math.max(0, Math.floor(-Math.log(this.gridIncrement) * Math.LOG10E)) + 2;
            this.config.position = '[' + pw[0].toFixed(pr) + ',' + pw[1].toFixed(pr) + ']';
            //console.log("down [%s %s]:%s",pw[0].toFixed(8),pw[1].toFixed(8), this.config.fs[0]);
            this.mouseDown = true;
        }
    }

    //
    //
    //
    onPointerUp(evt) {
        if (this.mPoleDrag) {
            this.mPoleDrag = false;
            evt.isConsumed = true;
            return;
        }
        if (this.mFrame.pointerUp(evt)) {
            evt.isConsumed = true;
            return;
        }

        if(DEBUG)console.log(`${MYNAME}.onPointerUp()`, evt);
        this.mPointerDown = false;
        if(this.mAnimatedPointer){

            this.mAnimatedPointer.setDragState(false, this.timeStamp);

            //if(DEBUG)this.timeoutId = setTimeout(this.printPointerData.bind(this), 3000);

        } else {
            //console.log("up [%s %s]:%s",pw[0].toFixed(8),pw[1].toFixed(8), this.config.fs[0]);
            this.mouseDown = false;
        }
    }

    //
    //  aborted pointer gesture (touch cancel, transition to pinch, etc.):
    //  release drag state immediately without coasting
    //
    onPointerCancel(evt) {
        if (this.mPoleDrag) {
            this.mPoleDrag = false;
            evt.isConsumed = true;
        }
        if (this.mFrame && this.mFrame.pointerUp) {
            this.mFrame.pointerUp(evt);
        }
        this.mPointerDown = false;
        this.mouseDown = false;
        this.mCoast = null;
        if (this.mWheelTimeout) {
            clearTimeout(this.mWheelTimeout);
            this.mWheelTimeout = 0;
        }
        if (this.mAnimatedPointer) {
            this.mAnimatedPointer.stop();
            this.mAnimatedPointer = null;
        }
    }

    //
    //  2-finger pinch-to-zoom (zoom only, anchored at midpoint in canvas pixels)
    //
    onPinchStart() {
        this.mPointerDown = false;
        this.mouseDown = false;
        this.mPoleDrag = false;
        this.mCoast = null;
        if (this.mWheelTimeout) {
            clearTimeout(this.mWheelTimeout);
            this.mWheelTimeout = 0;
        }
        if (this.mAnimatedPointer) {
            this.mAnimatedPointer.stop();
            this.mAnimatedPointer = null;
        }
    }

    //
    //  the pinch is a gesture as a wheel's and a drag's (movesGeometry): in the
    //  orientation tool (navigatorTool) the mode's, the zoom of the euclidean and
    //  inversive modes about the fingers' middle (the hyperbolic and spherical
    //  geometries have none: the camera's), the pan the mode's drag of the
    //  middle; in the other tools the screen's
    //
    onPinchZoom(factor, midX, midY, navigatorTool = false) {
        if (!Number.isFinite(factor) || factor <= 0) return;
        const geo = this.getGeometry();
        if (navigatorTool && (geo === 'euclidean' || geo === 'inversive') && Number.isFinite(midX) && Number.isFinite(midY)) {
            const p = this.planePnt([midX, midY]);
            this.appendMotion(inversiveDilation(p, factor, this.motionPole(p)));
            this.informListener();
            return;
        }
        this.canvasTransform.appendZoom(factor, midX, midY);
        this.updateCanvasParams();
        this.informListener();
    }

    onPinchPan(dx, dy, prevMidX, prevMidY, midX, midY, navigatorTool = false) {
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
        if (dx === 0 && dy === 0) return;
        const geo = this.getGeometry();
        if (navigatorTool && geo &&
            Number.isFinite(prevMidX) && Number.isFinite(prevMidY) &&
            Number.isFinite(midX) && Number.isFinite(midY)) {
            const p0 = this.planePnt([prevMidX, prevMidY]), p1 = this.planePnt([midX, midY]);
            if (geo === 'euclidean' || geo === 'inversive') {
                this.appendMotion(inversiveDrag(p0, p1, this.motionPole(p0)));
                this.informListener();
                return;
            }
            const k = curvature(geo);
            const T = this.modelFrame(geo);
            const model = (p) => T ? frameToModel(T, p) : p;
            const step = gStep(model(p0), model(p1), k);
            if (step) {
                this.appendFramed(T, gTranslationAlong(step.X, step.V, step.d, k));
                this.informListener();
            }
            return;
        }
        this.canvasTransform.appendPan(dx, dy);
        this.updateCanvasParams();
        this.informListener();
    }

    onPinchEnd() {
        this.mPointerDown = false;
        this.mouseDown = false;
    }

    //
    //  simulate wheel release event
    //
    onWheelTimeout(){
        // simulate mouse wheel release
        if(this.mAnimatedPointer)
            this.mAnimatedPointer.setDragState(false, this.timeStamp);
        this.mWheelTimeout = null;
    }

    //
    //  Continuous trackpad/pinch wheel events apply synchronously so pan and zoom
    //  track finger motion rigidly without AnimatedPointer lag; discrete notched
    //  mouse wheels use AnimatedPointer smoothing when options.animation is enabled.
    //
    onWheel(evt) {

        if(DEBUG) console.log(`${MYNAME}.onWheel()`, evt);
        evt.preventDefault();
        const delta = wheelDelta(evt);
        if (!delta[0] && !delta[1])
            return;
        if (evt.altKey) this.mAltGesture = true;

        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const discrete = isDiscreteWheel(evt) && (now - this.mLastContinuousWheelAt > 250);
        if (!discrete) {
            this.mLastContinuousWheelAt = now;
        }

        // Synchronous path: animation off, drag going on, or continuous trackpad/pinch scroll
        if (!this.config.options.animation || this.mPointerDown || !discrete) {
            if (this.mWheelTimeout) {
                clearTimeout(this.mWheelTimeout);
                this.mWheelTimeout = 0;
            }
            const ap = this.mAnimatedPointer;
            if (ap && ap.eventData && ap.eventData.type === 'wheel') {
                const m = ap.getMouse();
                const w = ap.getPnt();
                this.onPointerWheel([m[0] - w[0], m[1] - w[1]], ap.eventData);
                ap.stop();
                this.mAnimatedPointer = null;
            }
            this.onPointerWheel(delta, evt);
            this.informListener();
            return;
        }

        if (this.mWheelTimeout) {
            clearTimeout(this.mWheelTimeout);
        }
        // to simulate wheel release event
        this.mWheelTimeout = setTimeout(this.onWheelTimeout.bind(this), 1000);
        if (this.mWheelTimeout && this.mWheelTimeout.unref) this.mWheelTimeout.unref();

        const action = this.getWheelAction(evt);
        let ap = this.mAnimatedPointer;
        if (ap && ap.wheelAction !== action) {
            // the rest of another motion is made at once
            const type = ap.eventData && ap.eventData.type;
            if (type === 'wheel') {
                const m = ap.getMouse();
                const w = ap.getPnt();
                this.onPointerWheel([m[0] - w[0], m[1] - w[1]], ap.eventData);
            } else if (type === 'pointermove') {
                this.onPointerDrag(ap.getMouse(), ap.eventData);
            }
            ap = null;
        }
        if (!ap) {
            // create new animated pointer
            ap = new AnimatedPointer();
            ap.setMouse(0, 0);
            ap.synchronize();
            ap.wheelAction = action;
            this.mAnimatedPointer = ap;
            if (DEBUG) {
                this.pointerData = this.getEmptyPointerData();
            }
        }
        ap.setParams(this.getPointerWheelParams(evt));
        ap.incrementMouse(delta[0], delta[1]);
        ap.setDragState(true, this.timeStamp);
        ap.eventData = evt;
        if (DEBUG) {
            this.pointerData.log.push({log: 'onWheel()', evt: evt, timestamp: this.timeStamp});
            this.pointerData.mouseX.push({x: this.timeStamp, y: ap.getMouse()[1]});
        }

        this.informListener();

    }

    //
    //
    //
    onPointerMove(evt) {

        if (this.mPoleDrag) {
            if (evt.pointerType === 'touch' || (evt.buttons & 1)) {
                this.setPole(this.viewToTiling(this.planePnt(canvasPnt(evt))));
                evt.frameCursor = POLE_CURSOR;
                evt.isConsumed = true;
            } else {
                this.mPoleDrag = false;
            }
            return;
        }
        // the frame's gesture, or the cursor over its handles (evt.frameCursor)
        if (this.mFrame.pointerMove(evt)) {
            evt.isConsumed = true;
            return;
        }
        // over the pole's mark where a press drags it: the finger, ahead of the frame's
        // (the pole takes the press first, onPointerDown); SymRenderer applies it
        if (!evt.buttons && evt.navigatorTool && this.showsPole() && this.hitsPole(canvasPnt(evt), evt)) {
            evt.frameCursor = POLE_CURSOR;
        }
        if(!isDragEvent(evt))
            return;
        if(!this.mPointerDown)
            return;
        if (evt.altKey) this.mAltGesture = true;

        const spnt = canvasPnt(evt);

        //if(DEBUG) console.log('onPointerMove()',fa2s(spnt,2));

        if(this.mAnimatedPointer) {

            let ap = this.mAnimatedPointer;
            ap.setMouse(spnt[0], spnt[1]);
            ap.eventData = evt;
            if(DEBUG && this.pointerData) this.pointerData.mouseX.push({x: this.timeStamp, y: spnt[0]});
            this.informListener(); // initialize the repaint

        } else {

            this.onPointerDrag(spnt, evt);
            this.informListener(spnt);

        }
        //console.log(`${MYNAME}.onPointerMove()`, evt);
    }


    //
    //  react on wheel event (real or animated): delta is the [horizontal,
    //  vertical] scroll in CSS pixels
    //
    onPointerWheel(delta, evt){

        const action = this.getWheelAction(evt);
        if(DEBUG) console.log(`${MYNAME}.onPointerWheel(): `, action, delta, evt);
        if (!action)
            return;
        const spnt = canvasPnt(evt);
        const ct = this.canvasTransform;
        const scale = cssScale(evt, this.canvas);   // canvas pixels a CSS pixel
        const ps = ct.getPixelSize()*scale;         // world units a CSS pixel
        const geo = this.getGeometry();
        const k = curvature(geo);
        // one amount for the zoom and the rotations
        const w = delta[1] || delta[0];

        if ((geo === 'inversive' || geo === 'euclidean') &&
            (action === 'move' || action === 'rotate' || action === 'zoomGeometry' || action === 'focus')) {
            const p = this.planePnt(spnt);
            const pole = this.motionPole(p);
            if (geo === 'euclidean' && action === 'move') {
                // the tiling scrolls: the point at the canvas centre goes the step the
                // canvas would scroll by (the pointer's point when the centre is off the sphere)
                const c = ct.getCenter();
                const off = this.config.spherical.enabled && (c[0]*c[0] + c[1]*c[1] >= 1);
                const s0 = off ? spnt : ct.world2screen(c);
                const s1 = [s0[0] - delta[0]*scale, s0[1] - delta[1]*scale];
                const p0 = this.planePnt(s0);
                this.appendMotion(inversiveDrag(p0, this.planePnt(s1), this.motionPole(p0)));
            } else if (action === 'rotate' || (action === 'move' && !delta[1])) {
                // the elliptic turn about the pointer and the pole, wheel up counterclockwise
                this.appendMotion(inversiveTurn(p, -w*WHEEL_ROTATION, pole));
            } else {
                // the hyperbolic map with the fixed points the pointer and the pole (the
                // euclidean mode: the zoom at the pointer), wheel up towards the pointer
                this.appendMotion(inversiveDilation(p, Math.exp(-w*WHEEL_ZOOM), pole));
            }
            return;
        }

        switch (action) {
        case 'scroll':
            // the view scrolls down: the content goes up
            ct.appendPan(-delta[0]*scale, -delta[1]*scale);
            this.updateCanvasParams();
            break;
        case 'zoom':
            ct.appendZoom(Math.exp(-w*WHEEL_ZOOM), spnt[0], spnt[1]);
            this.updateCanvasParams();
            break;
        case 'turnCanvas':
            // the canvas turns about the pointer, wheel up counterclockwise
            ct.appendRotation(-w*WHEEL_ROTATION, spnt[0], spnt[1]);
            this.updateCanvasParams();
            break;
        case 'move': {
            // the step the content would scroll by, along the screen (y up), in the world
            const sstep = [-delta[0]*ps, delta[1]*ps];
            const step = ct.screenVectorToWorld ? ct.screenVectorToWorld(sstep) : sstep;
            const len = Math.hypot(step[0], step[1]);
            if (len === 0)
                break;
            const dir = [step[0]/len, step[1]/len];
            const T = this.modelFrame(geo);
            // The step of a point of the canvas taken into the view plane (viewTangent, the
            // display's part) and into the model, a translation that far there: at the canvas
            // centre when it shows a point of the model (an off-centre pointer brings no
            // holonomy, zoomed in near the rim the speed stays 1:1), else at the absolute's
            // centre in the view, else at the pointer
            const validModelPoint = (q) => (k > 0) || ((q[0]*q[0] + q[1]*q[1]) < 1 - RIM_EPS);
            const moveAt = (d) => {
                const vt = this.viewTangent(d, step);
                if (!vt) return false;
                const mt = T ? frameToModelTangent(T, vt.q, vt.dir) : { q: vt.q, dir: vt.dir, scale: 1 };
                if (!mt || !validModelPoint(mt.q)) return false;
                this.appendFramed(T, gTranslation(mt.q, mt.dir, gDistance(mt.q, vt.len*mt.scale, k), k));
                return true;
            };
            if (moveAt(ct.getCenter()))
                break;
            if (T) {
                const absInView = iTransformU4(T, iSphere([0, 0, 0, 1]));
                if (absInView && absInView.type === SPLANE_SPHERE &&
                    moveAt(this.planeToCanvas([absInView.v[0], absInView.v[1]])))
                    break;
            }
            if (moveAt(ct.screen2world(spnt)))
                break;
            this.appendFramed(T, gTranslation([0, 0], dir, gDistance([0, 0], len, k), k));
        }
        break;
        case 'rotate': {
            // about the point under the pointer; off the sphere about the screen's axis
            const p = ct.screen2world(spnt);
            const off = this.config.spherical.enabled && (p[0]*p[0] + p[1]*p[1] >= 1);
            const u = off ? [0, 0] : this.planePnt(spnt);
            const T = this.modelFrame(this.getGeometry());
            if (T) {
                const a = -w*WHEEL_ROTATION;
                this.appendFramed(T, gRotation(frameToModel(T, u), frameReverses(T) ? -a : a, k));
            } else {
                this.appendMotion(gRotation(u, -w*WHEEL_ROTATION, k));
            }
        }
        break;
        case 'focus': {
            // the point under the pointer goes the step to the centre (wheel up) or away
            const u = this.planePnt(spnt);
            const r = Math.hypot(u[0], u[1]);
            if (r < MIN_FOCUS)
                break;
            const len = -w*ps;
            const T = this.modelFrame(this.getGeometry());
            if (T) {
                // the point goes towards the view's centre: the arc len on the sphere, the length len in the plane
                const t = this.config.spherical.enabled ? Math.tan(Math.atan(r) - len/2) : r - len;
                const p1 = [u[0]*t/r, u[1]*t/r];
                this.appendFramed(T, gMotionTo(frameToModel(T, u), frameToModel(T, p1), k));
            } else {
                const d = this.config.spherical.enabled ? len : gDistance(u, len, k);
                this.appendMotion(gTranslation(u, [-u[0]/r, -u[1]/r], d, k));
            }
        }
        break;
        }

    }

    //
    //
    //
    getPointerDragParams(evt){

        if (!this.movesGeometry(evt))
            return AP_PARAMS_EUC_DRAG;
        const geo = this.getGeometry();
        return (geo === 'spherical') ? AP_PARAMS_ELL_DRAG : (geo === 'euclidean') ? AP_PARAMS_EUC_DRAG : AP_PARAMS_HYP_DRAG;

    }

    //
    //
    //
    getPointerWheelParams(evt){

        switch (this.getWheelAction(evt)) {
        case 'scroll':
        case 'zoom':
        case 'turnCanvas':
            return AP_PARAMS_EUC_WHEEL;
        default: {
            const geo = this.getGeometry();
            return (geo === 'spherical') ? AP_PARAMS_ELL_WHEEL : (geo === 'euclidean') ? AP_PARAMS_EUC_WHEEL : AP_PARAMS_HYP_WHEEL;
        }
        }

    }


    //
    //  for debugging
    //
    printPointerData(){

        console.log('pointerData: ', this.pointerData);
        this.pointerData = null;
        this.mAnimatedPointer = null;
        this.timeoutId = 0;

    }

    //
    //  process pointer dragging event: a pan of the canvas or a motion of the
    //  geometry taking the point under the pointer along
    //
    onPointerDrag(spnt, eventData){

        if(this.pointerData) this.pointerData.log.push({log:'onPointerDrag():', spnt: fa2s(spnt, 2)});

        let evt = eventData;

        if(!isDragEvent(evt))
            return;

        const oldPos = this.prevPointerPos;
        const len = eLength(sub(spnt, oldPos));
        if(len < MIN_DRAG)
            return;
        this.prevPointerPos = spnt;

        const geo = this.getGeometry();
        if (this.movesGeometry(evt) && (geo === 'inversive' || geo === 'euclidean')) {
            // the parabolic map fixing the pole taking the point along (the euclidean
            // mode: the translation keeping the tiling's infinity); after the pointer
            // is let go the animated pointer's coast goes on the same way
            const p0 = this.planePnt(oldPos), p1 = this.planePnt(spnt);
            this.appendMotion(inversiveDrag(p0, p1, this.motionPole(p0)));
        } else if (this.movesGeometry(evt)) {
            const k = curvature(this.getGeometry());
            // in the group's model when its absolute is not the unit circle
            const T = this.modelFrame(this.getGeometry());
            const model = (p) => T ? frameToModel(T, p) : p;
            if (this.mPointerDown) {
                // the point under the pointer follows it
                const step = gStep(model(this.planePnt(oldPos)), model(this.planePnt(spnt)), k);
                if (step) {
                    this.appendFramed(T, gTranslationAlong(step.X, step.V, step.d, k));
                    this.mCoast = {X: step.X, V: step.V, perPixel: step.d/len, k, frame: T};
                }
            } else if (this.mCoast && this.mCoast.k === k && !!this.mCoast.frame === !!T) {
                // let go: the motion goes on along the geodesic of the last step,
                // as fast as the animated pointer (it would leave the sphere, the disk).
                // The step's own frame: its motions keep the geodesic of the step in the
                // view. Not the frame now: an anchor step changes the anchored transform
                // in it by an element of the group, which moves the model's geodesic
                // (the coast turned at a tile edge, the anchor stepped back and forth)
                const c = this.mCoast;
                this.appendFramed(c.frame, gTranslationAlong(c.X, c.V, c.perPixel*len, k));
            }
        } else {
            this.canvasTransform.appendPan(spnt[0] - oldPos[0], spnt[1] - oldPos[1]);
            this.updateCanvasParams();
        }

    }

    //
    //  makes empty pointerData and clears timeout if exists (for debugging)
    //
    getEmptyPointerData(){
        if(this.timeoutId){
            clearTimeout(this.timeoutId);
        }
        return {log: [], pointerX: [], mouseX:[]};
    }

    //
    //  the geometry whose motions the mode's gestures make, the mode itself:
    //  'euclidean', 'hyperbolic', 'spherical', 'inversive'; null for the screen
    //  mode (and with the Moebius transform off). The display does not enter:
    //  the sphere view only says which point is under the pointer (planePnt)
    //
    getGeometry() {

        const mode = this.config.mode;
        if (mode === 'screen' || !this.config.inversive.enabled)
            return null;
        return NAVIGATION_MODES.includes(mode) ? mode : null;

    }

    //
    //  true when a gesture (drag, wheel, pinch) is the mode's, false when it is
    //  the screen mode's (the canvas): in the orientation tool (the renderer
    //  marks its events evt.navigatorTool) the plain gestures are the mode's,
    //  in the other tools the Alt ones (Space+drag and the middle drag come
    //  unmarked: the screen's in every tool). The same in either display (D1 b)
    //
    movesGeometry(evt) {

        return !!this.getGeometry() && (!!evt.navigatorTool !== !!evt.altKey);

    }

    //
    //  what a wheel event does: 'scroll', 'zoom' or 'turnCanvas' the canvas
    //  (the screen mode's), 'move', 'rotate', 'zoomGeometry' or 'focus' the
    //  geometry, null nothing. Ctrl+wheel: the hyperbolic and spherical
    //  geometries have no zoom, so it is the camera's there and Ctrl+Alt+wheel
    //  the focus in every tool; the euclidean and inversive modes zoom about the
    //  pointer by their gestures (movesGeometry)
    //
    getWheelAction(evt) {

        const ctrl = evt.ctrlKey || evt.metaKey;
        const geo = this.getGeometry();
        const own = this.movesGeometry(evt);
        if (ctrl && evt.shiftKey)
            return own ? 'rotate' : (this.canvasTransform.appendRotation ? 'turnCanvas' : null);
        if (ctrl) {
            if (geo === 'hyperbolic' || geo === 'spherical')
                return evt.altKey ? 'focus' : 'zoom';
            return own ? 'zoomGeometry' : 'zoom';
        }
        return own ? 'move' : 'scroll';

    }

    //
    //  the point the Moebius transform maps to the canvas pixel spnt: on the
    //  sphere the stereographic image of the point of its front half there
    //  (off the sphere the point of its rim), as screenToWorld() has it
    //
    planePnt(spnt) {

        const p = this.canvasTransform.screen2world(spnt);
        if (!this.config.spherical.enabled)
            return p;
        const pp = p[0]*p[0] + p[1]*p[1];
        if (pp >= 1) {
            const r = sqrt(pp);
            return [p[0]/r, p[1]/r];
        }
        const f = 1/(1 + sqrt(1 - pp));
        return [p[0]*f, p[1]*f];

    }

    //
    //  the view plane's tangent of a step of the canvas: at the canvas point d
    //  (the camera's world, the disk's picture with the sphere view) the step
    //  wstep there gives {q, dir, len}: the view plane point under d, the unit
    //  direction and the length of the step's image there (planePnt's
    //  derivative). null off the sphere's disk (no point under d)
    //
    viewTangent(d, wstep){

        const len0 = Math.hypot(wstep[0], wstep[1]);
        if (!d || !(len0 > 0)) return null;
        if (!this.config.spherical.enabled)
            return { q: [d[0], d[1]], dir: [wstep[0]/len0, wstep[1]/len0], len: len0 };
        const rho = d[0]*d[0] + d[1]*d[1];
        if (!(rho < 1 - RIM_EPS)) return null;
        // v(d) = g(rho) d, g = 1/(1 + sqrt(1 - rho)): dv = g dd + 2 g'(rho) (d.dd) d
        const s = sqrt(1 - rho);
        const g = 1/(1 + s), gp = 1/(2*s*(1 + s)*(1 + s));
        const dd = d[0]*wstep[0] + d[1]*wstep[1];
        const v = [g*wstep[0] + 2*gp*dd*d[0], g*wstep[1] + 2*gp*dd*d[1]];
        const len = Math.hypot(v[0], v[1]);
        if (!(len > 0)) return null;
        return { q: [d[0]*g, d[1]*g], dir: [v[0]/len, v[1]/len], len };

    }

    //
    //  the canvas point (the camera's world) the view plane point q shows at:
    //  q itself in the plane, its front point on the sphere's disk (null on the
    //  back)
    //
    planeToCanvas(q){

        if (!q) return null;
        if (!this.config.spherical.enabled)
            return q;
        const qq = q[0]*q[0] + q[1]*q[1];
        if (qq > 1) return null;
        const f = 2/(1 + qq);
        return [q[0]*f, q[1]*f];

    }

    //
    //  a motion (two mirrors) after the Moebius transform; null does nothing
    //
    appendMotion(mirrors) {

        if (!mirrors || !mirrors[0] || !mirrors[1])
            return;
        const A = this.mAnch;
        if (A) {
            // anchored: the move after the anchored transform, the true one derived
            A.trans = shorten([...A.trans, mirrors[0], mirrors[1]]);
            if (A.tool) A.tool = shorten([...A.tool, mirrors[0], mirrors[1]]);
            this.deriveTrueTransform();
            return;
        }
        this.config.inversive.itrans.push(mirrors[0], mirrors[1]);
        this.normalizeTransforms();

    }

    //
    //  a motion of the model carried into the view by the frame T (modelFrame);
    //  T null: the motion as it is
    //
    appendFramed(T, mirrors) {

        this.appendMotion(T ? frameMirrors(T, mirrors) : mirrors);

    }

    //
    //
    //
    normalizeTransforms() {
        let itr = this.config.inversive.itrans;
        if (itr.length > 5) {
            this.config.inversive.itrans = iFactorizeU4(itr);
            if (this.mAnch) this.mAnch.set = this.config.inversive.itrans;
            this.mParams.inversive.itrans.updateDisplay();
        }
    }

    // --- phase 2 of the view anchor (docs/infinite_navigation_plan.md 3.4) ---
    //
    //  Far out in a hyperbolic or Kleinian group the Moebius transform's
    //  mirrors (and any representation of the true view) grow without bound
    //  and break down near distance 20. Anchored, the navigator keeps the view
    //  of the anchored world instead: trans = itrans o a^-1, a the view anchor
    //  (the group element folding the view's centre into F, its word of side
    //  indices). trans stays near the identity however far the view goes:
    //
    //    a move M          trans := M o trans (appendMotion)
    //    an anchor step S  trans := trans o S^-1, word += S (absorbAnchorSteps)
    //
    //  config.inversive.itrans stays the true transform, trans o a, derived on
    //  every change for the tools, the non-symmetric layers and the fields:
    //  inexact far out (its circles are below the rounding of their centres),
    //  but the symmetric layers draw the anchored view (getViewUniforms of the
    //  anchor, from anchoredChain). A change of itrans from outside (a document,
    //  reset, setInversiveTransform, the string field) starts again from it.
    //  Saved with the document (the parameter 'anchored'): trans and the word.
    //

    //  the view can be anchored: the Moebius transform on and moved by the
    //  gestures (not the screen mode, whose moves are the camera's), no projection
    //  map, a group of another geometry than the sphere's. With the sphere view
    //  and in the euclidean mode too since phase 5 of docs/navigation_modes_plan.md
    //  (SymRenderer.updateViewAnchor: step 1b after the sphere step), but not the
    //  euclidean mode of a Euclidean group: unanchored, its far pans are folded at
    //  once (ViewAnchor's fast fold) and exact (3e10 measured); anchored, a jump far
    //  out (a document, back) folds a tile a step, the word as long as the way
    anchorable(){
        const itc = this.config.inversive;
        const mode = this.config.mode;
        if (!this.config.options.infinite) return false;
        if (!itc.enabled || mode === 'screen') return false;
        if (this.hasProjectionMaps()) return false;
        const g = this.groupAbsolute();
        if (g && g.kind === 'spherical') return false;
        return !(mode === 'euclidean' && g && g.kind === 'euclidean');
    }

    //  the transform the moves change: the anchored one when anchored
    motionTransform(){
        return this.mAnch ? this.mAnch.trans : this.config.inversive.itrans;
    }

    //
    //  every frame the view is anchorable, before the anchor's update (SymRenderer):
    //  starts or restarts the anchored view, from a saved one (the document's),
    //  else from the true transform with an empty word, when it is new, the group
    //  changed or itrans was set from outside. On a change of the group far out
    //  (the anchor's map not exact, ViewAnchor isMapExact) the true transform is
    //  out of reach: the view stays where it is, the anchored transform made the true
    //  one (the same tiles, near home; colours of a colour symmetry may change)
    //
    anchorFrame(anchor, group){
        const itc = this.config.inversive;
        const A = this.mAnch;
        const pending = this.mAnchPending;
        this.mAnchPending = null;
        if (A && A.anchor === anchor && A.group === group && itc.itrans === A.set && !pending && anchor.isAnchored()) return;
        let trans = itc.itrans.slice(), word = [];
        if (pending) {
            trans = pending.trans.slice();
            word = pending.word.slice();
        } else if (A && A.group !== group && itc.itrans === A.set && !anchor.isMapExact()) {
            trans = A.trans.slice();
        }
        anchor.setAnchored(true);
        if (!anchor.setWord(group, word)) {
            // a word of another group: the document's true transform
            trans = itc.itrans.slice();
            word = [];
        }
        this.mAnch = { anchor, group, trans: shorten(trans), word, set: null };
        this.deriveTrueTransform();
    }

    //
    //  the steps the anchor took this frame, absorbed into the anchored transform:
    //  trans o S_1^-1 o ... o S_k^-1 (the mirrors of S_k^-1 applied first)
    //
    absorbAnchorSteps(anchor){
        const A = this.mAnch;
        if (!A) return false;
        const steps = anchor.takeSteps();
        // a shorter word of the same element (ViewAnchor refoldAnchored): trans stays
        const swapped = anchor.takeWordSwap();
        if (!steps.length && !swapped) return false;
        const pre = [];
        for (const g of steps) pre.unshift(...anchor.sideReflections(g).slice().reverse());
        if (pre.length) A.trans = shorten([...pre, ...A.trans]);
        // the word as the anchor keeps it, freely reduced
        A.word = anchor.getWord();
        this.deriveTrueTransform();
        return true;
    }

    //
    //  not anchorable this frame: the true transform stays; far out (where it
    //  is out of reach) the anchored one is made the true one, as on a change
    //  of the group
    //
    leaveAnchored(anchor){
        this.mAnchPending = null;
        const A = this.mAnch;
        if (!A) return;
        this.mAnch = null;
        if (this.config.inversive.itrans === A.set && !anchor.isMapExact()) {
            this.config.inversive.itrans = A.trans.slice();
            this.mParams.inversive.itrans.updateDisplay();
        }
        anchor.setAnchored(false);
    }

    //
    //  the true transform trans o a, the mirrors of the word's sides first. Far
    //  out (the anchor's map not exact: past hyperbolic distance about 18, or
    //  back from a loop beyond it) it is beyond double precision: the last one in reach stays, which
    //  keeps what is at home (non-symmetric layers) off the view, smaller than a
    //  pixel at the absolute
    //
    deriveTrueTransform(){
        const A = this.mAnch;
        const itc = this.config.inversive;
        if (A.word.length && !A.anchor.isMapExact()) {
            A.set = itc.itrans;
            return;
        }
        const list = [];
        for (const g of A.word) list.push(...A.anchor.sideReflections(g));
        list.push(...A.trans);
        const t = shorten(list);
        if (t.every(s => s.v.every(Number.isFinite))) itc.itrans = t;
        A.set = itc.itrans;
        this.mParams.inversive.itrans.updateDisplay();
    }

    //
    //  the view chain (viewChain) with the anchored transform in place of the
    //  true one: the anchored world point of a canvas point
    //
    anchoredChain(exact = false){
        const c = this.viewChain(exact);
        if (!this.mAnch) return c;
        const inv = GroupUtils.getInverseTransform(this.mAnch.trans);
        return { ...c, moebius: exact ? inv : gpuTransform(inv, this.viewReach()) };
    }

    //
    //  the transform the tools see the world through (the view chain, screenToWorld,
    //  worldToScreen, transform2screen/world, the editing overlay's uniforms
    //  toolUniforms, iViewSplane). Not anchored, or home (an empty word): the true one.
    //  Off home the anchored one: the tools work on the copy of the world under the
    //  view, which for symmetric items is the same pattern (they fold home by their own
    //  element), a new item lands near F, a selected one shows on its copy near the view.
    //  While a tool's gesture holds the frame (holdToolFrame) it is the frame of the
    //  press, moved by the view's moves: an anchor step under a drag changes nothing for
    //  the tool. A change of the tools' world (an anchor step, home left or reached, a
    //  gesture's end) is told by takeToolWorldChange, for what the tools hold in it
    //
    getToolTransform(){
        const A = this.mAnch;
        if (!A) return this.config.inversive.itrans;
        if (A.tool) return A.tool;
        return this.toolsInTrueWorld() ? this.config.inversive.itrans : A.trans;
    }

    //  the true transform is exact: not anchored, home (an empty word) or the anchor's map exact
    trueInReach(){
        const A = this.mAnch;
        return !A || !A.word.length || A.anchor.isMapExact();
    }

    //  the tools work in the true world: not anchored, or home (an empty word). Off home
    //  the true world is no frame for them: a Euclidean box round a copy far from home
    //  (the select tool's, along the world's axes) is bent by the view's map, the more
    //  the nearer the copy is to the absolute there, and the true transform loses the
    //  pointer (3e-6 px at map size 26 of 237, 0.6 px at 280, 700 px at a word of 38).
    //  The anchored world shows the copies under the view as they are at home
    toolsInTrueWorld(){
        const A = this.mAnch;
        return !A || !A.word.length;
    }

    //  the word of the element e of the tools' world (a point x of the true world is
    //  e(x) there; e = a, the anchor, in the anchored world): the word of the press
    //  while a gesture holds the frame, [] in the true world
    toolWord(){
        const A = this.mAnch;
        if (!A) return [];
        if (A.tool) return A.toolWord || [];
        return this.toolsInTrueWorld() ? [] : A.word;
    }

    //
    //  the change of the tools' world since the last call: the mirrors of h = e2 e1^-1
    //  (a point x1 of the old world is h(x1) in the new one, the same point of the
    //  view), the words' common start cancelled; null when it did not change, or when
    //  it cannot be told (the anchor's group changed: what the tools held went with it)
    //
    takeToolWorldChange(){
        const A = this.mAnch;
        const word = this.toolWord().slice();
        const anchor = A ? A.anchor : this.mToolWorld && this.mToolWorld.anchor;
        const group = A ? A.group : this.mToolWorld && this.mToolWorld.group;
        const last = this.mToolWorld;
        this.mToolWorld = { word, anchor, group };
        if (!last || last.anchor !== anchor || last.group !== group) return null;
        const w1 = last.word;
        let k = 0;
        while (k < w1.length && k < word.length && w1[k] === word[k]) k++;
        if (k === w1.length && k === word.length) return null;
        const mirrors = [];
        // e1^-1 first: the mirrors of its rest backwards, then e2's rest
        for (let i = w1.length - 1; i >= k; i--) mirrors.push(...anchor.sideReflections(w1[i]).slice().reverse());
        for (let i = k; i < word.length; i++) mirrors.push(...anchor.sideReflections(word[i]));
        return mirrors.length ? shorten(mirrors) : null;
    }

    //
    //  a tool's gesture (SymRenderer: a press a tool other than the navigator took, until
    //  the release) keeps the tools' frame: hold true at the press, false at the release
    //
    holdToolFrame(hold){
        const A = this.mAnch;
        if (!A) return;
        // a press starts from the frame of now (a release lost outside the canvas)
        A.tool = null;
        A.toolWord = null;
        if (hold) {
            A.toolWord = this.toolWord().slice();
            A.tool = this.getToolTransform().slice();
        }
    }

    //
    //  the uniforms of the tools' transform (getToolTransform) in place of the true one,
    //  for the editing overlay: un from getUniforms
    //
    toolUniforms(un){
        if (!this.mAnch || !this.config.inversive.enabled) return un;
        const inv = gpuTransform(GroupUtils.getInverseTransform(this.getToolTransform()), this.viewReach());
        un.u_moebiusTransformData = iPackTransforms([inv], 1, 5);
        return un;
    }

    //
    //  the uniforms of the Moebius transform (getUniforms), again after the
    //  anchor's steps changed the true transform this frame
    //
    moebiusUniforms(un){
        const itc = this.config.inversive;
        if (itc.enabled) {
            // the GPU works from the canvas: the inverse transform
            const inv = gpuTransform(GroupUtils.getInverseTransform(itc.itrans), this.viewReach());
            un.u_moebiusTransformData = iPackTransforms([inv], 1, 5);
            un.u_hasMoebiusTransform = true;
        } else {
            un.u_hasMoebiusTransform = false;
        }
        return un;
    }

} // class InversiveNavigator


//
//  custom parameter for sequence of inversive transformations 
//
function ParamInvTrans(options){
    
    let obj = options.obj;
    let key = options.key;
    let name = options.name;
    let onChange = options.onChange;
    const MYNAME = 'ParamInvTrans';
    
    if(!obj[key]) 
        throw Error(`obj[${key}] is not defined`, options);

    let initialValue = obj[key];
    
    let conf = {
        str: JSON.stringify(obj[key]),
    }
    
    let pStr = ParamString({obj:conf, key: 'str', name: name, onChange:onStringChange});
    
    function onStringChange(){
        let str = conf.str;
        let tr = JSON.parse(conf.str);
        console.log(`${MYNAME}.onStringChange()`, str, tr);
        obj[key] = tr;
    }
    
    function setValue(value){
        //if(DEBUG)console.log(`${MYNAME}.setValue()`, value);
        obj[key] = value;
        updateDisplay();
        if(onChange) onChange();
    }
    
    function getValue(){
        //console.log(`${MYNAME}.getValue()`, obj[key]);
        return obj[key];
    }
    
    function createUI(gui){

        //console.log(`${MYNAME}.createUI()`);
        return pStr.createUI(gui);
    }
    
    function updateDisplay(){
        
        //if(DEBUG)console.log(`${MYNAME}.updateDisplay()`);
        conf.str = JSON.stringify(obj[key]);
        pStr.updateDisplay();
    }
    
    function init(){
        obj[key] = initialValue;
        pStr.updateDisplay();
    }
    
    return {
        
       setValue: setValue,
       getValue: getValue,
       createUI: createUI,
       init:     init,
       updateDisplay: updateDisplay,
    }
} // function ParamInvTrans(options)

//
//  the event's canvas pixel (SymRenderer sets canvasX, canvasY); unlike
//  getCanvasPnt() a 0 coordinate is a pixel too
//
// radians to degrees in (-180, 180]
function toDegrees(a){
    let d = a*180/PI;
    d -= 360*Math.ceil((d - 180)/360);
    return Math.abs(d) < 1e-12 ? 0 : d;
}

function canvasPnt(evt){
    return [evt.canvasX, evt.canvasY];
}

//
//  drags with the left or the middle button (or touch pointer)
//
function isDragButtons(buttons){
    return buttons === 1 || buttons === 4;
}

function isDragEvent(evt){
    if (evt && evt.pointerType === 'touch') return true;
    return isDragButtons(evt && evt.buttons);
}

//
//  canvas pixels a CSS pixel
//
function cssScale(evt, canvas){
    if (evt.offsetX) return evt.canvasX/evt.offsetX;
    return (canvas && canvas.clientWidth) ? canvas.width/canvas.clientWidth : 1;
}

//
//  the wheel's [horizontal, vertical] scroll in CSS pixels; Shift scrolls
//  horizontally where the browser leaves it vertical
//
function wheelDelta(evt){
    const f = (evt.deltaMode === 1) ? 16 : (evt.deltaMode === 2) ? 800 : 1;
    let dx = evt.deltaX*f;
    let dy = evt.deltaY*f;
    if (evt.shiftKey && !dx) {
        dx = dy;
        dy = 0;
    }
    return [dx, dy];
}

//
//  true for discrete notched mouse wheels (DOM_DELTA_LINE/PAGE or single-axis
//  large integer detents such as 100/120 px), false for continuous trackpad
//  scrolling and trackpad pinch-zoom (which carry OS-level smoothness/momentum)
//
function isDiscreteWheel(evt){
    if (!evt) return false;
    if (evt.deltaMode !== 0) return true;
    const ax = Math.abs(evt.deltaX || 0);
    const ay = Math.abs(evt.deltaY || 0);
    if (ax > 0 && ay > 0) return false;
    const d = ay || ax;
    if (!Number.isInteger(d)) return false;
    return d >= 50 && (d % 50 === 0 || d % 40 === 0 || d % 120 === 0);
}

//
//  The motions of the hyperbolic plane (k = -1, the unit disk) and of the
//  sphere (k = 1, its stereographic image: the unit circle is the equator)
//  as two mirrors in the plane. The plane point q is the point
//  X = (2q, 1 - k|q|^2)/(1 + k|q|^2) of the model with the form
//  <a, b> = a0 b0 + a1 b1 + k a2 b2 (<X, X> = k): the hyperboloid, the unit
//  sphere. A mirror is a plane <N, X> = 0 through the model's centre, a circle
//  |q - c|^2 = |c|^2 + k (c = N_xy/N_t) or a line through 0 in the plane.
//  Outside the unit disk the hyperbolic points are those of the other sheet.
//
// the sphere view switched by the user (switchSphereView): the globe's diameter
// a part of the canvas's smaller side; the globe's map's radial scale kept finite
// at the rim; the tiling's points beyond this are folded home first
const SPHERE_FIT = 0.9;
const SPHERE_RIM_S = 0.05;
const FOLD_FAR = 1000;

//
//  a view {center, zoom} carried by the sphere view's switch (a camera, a frame;
//  its turn kept). On (S(v) = k (v - c) of the view plane): its centre's point
//  q = S(center) goes to the globe's disk at 2q/(1+|q|^2), its zoom over k times
//  the mean of the globe's map's two scales there ((1+s) sqrt(s), the inverse of
//  viewOffGlobe's); a centre on the globe's back (|q| >= 1), or a view holding
//  more than the whole globe (zoom below whole), gives the whole globe
//
function viewOntoGlobe(center, zoom, c, k, whole){
    const q = [k*(center[0] - c[0]), k*(center[1] - c[1])];
    const qq = q[0]*q[0] + q[1]*q[1];
    if (qq < 1 && zoom > 0) {
        const s = (1 - qq)/(1 + qq);
        const z = zoom/(k*(1 + s)*Math.sqrt(Math.max(s, SPHERE_RIM_S)));
        if (z >= whole) return { center: [2*q[0]/(1 + qq), 2*q[1]/(1 + qq)], zoom: z };
    }
    return { center: [0, 0], zoom: whole };
}

//
//  off: a view's centre d on the globe's disk goes to its front point
//  d/(1+s), s = sqrt(1-|d|^2), with the scale it had there (tangential 1/(1+s),
//  radial 1/(s(1+s)): their mean, the rim's kept finite); off the disk, the
//  globe's centre with the scale at it
//
function viewOffGlobe(d, zoom){
    const rho = Math.hypot(d[0], d[1]);
    if (!(rho < 1)) return { center: [0, 0], zoom: 2*zoom };
    const s = Math.sqrt(1 - rho*rho);
    return { center: [d[0]/(1 + s), d[1]/(1 + s)], zoom: zoom*(1 + s)*Math.sqrt(Math.max(s, SPHERE_RIM_S)) };
}

const RIM_EPS = 1.e-4;     // the hyperbolic plane's points this close to the unit circle are not moved
const GEO_EPS = 1.e-14;     // smaller squared mirror normals: no motion
const MAX_DISTANCE = 10;    // the longest hyperbolic step
const MIN_FOCUS = 1.e-6;    // nearer the centre the direction to it is not known
const POLE_RADIUS = 7;      // CSS pixels: the pole's mark, its handle a little more
const POLE_COLOR = '#d0208a';                   // the pole's ring, cross and label
const POLE_FILL = '#ffffff';                    // its inside, opaque
const POLE_EDGE = 'rgba(255, 255, 255, 0.95)';  // the white edge of its lines and label
const POLE_CURSOR = 'pointer';                  // the cursor over a pole that can be dragged

function curvature(geometry){
    return (geometry === 'spherical') ? 1 : -1;
}

function gPoint(q, k){
    const D = 1 + k*(q[0]*q[0] + q[1]*q[1]);
    return [2*q[0]/D, 2*q[1]/D, 2/D - 1];
}

function gDot(a, b, k){
    return a[0]*b[0] + a[1]*b[1] + k*a[2]*b[2];
}

//
//  the unit tangent at q along the plane direction e (|e| = 1), null next to
//  the unit circle of the hyperbolic plane
//
function gTangent(q, e, k){
    const D = 1 + k*(q[0]*q[0] + q[1]*q[1]);
    if (abs(D) < RIM_EPS) return null;
    const a = q[0]*e[0] + q[1]*e[1];
    const f = 1/abs(D);
    return [(e[0]*D - 2*k*a*q[0])*f, (e[1]*D - 2*k*a*q[1])*f, -2*k*a*f];
}

//
//  the plane splane of the mirror <n, X> = 0, null for none
//
function gMirror(n, k){
    if (!n) return null;
    const nn = Math.hypot(n[0], n[1]);
    if (abs(n[2]) <= 1.e-7*nn)
        return iPlane([n[0], n[1], 0, 0]);
    const c = [n[0]/n[2], n[1]/n[2]];
    const rr = c[0]*c[0] + c[1]*c[1] + k;
    if (!(rr > 0)) return null;
    return iSphere([c[0], c[1], 0, sqrt(rr)]);
}

//
//  the transform for the GPU: its circles of a giant radius R as their
//  lines nearest 0. float32 places such a circle only to about 1e-7 R, the
//  line is off it by x^2/2R at the distance x along it; the line is the
//  better one for R > 2000 x, x the reach of the view plus the distance
//  of the circle from 0
//
const GPU_LINE_RADIUS = 2000;

// a transform in at most 5 mirrors (iFactorizeU4: the images of 5 splanes in U4)
function shorten(trans){
    return trans.length > 5 ? iFactorizeU4(trans) : trans;
}

function gpuTransform(trans, reach){
    return trans.map(s => {
        if (s.type !== SPLANE_SPHERE) return s;
        const v = s.v;
        const r = abs(v[3]);
        const cl = Math.hypot(v[0], v[1], v[2]);
        const o = cl - r;
        if (!(cl > 0) || r <= GPU_LINE_RADIUS*(reach + abs(o))) return s;
        return iPlane([v[0]/cl, v[1]/cl, v[2]/cl, o]);
    });
}

//
//  the length in the geometry of a plane step of euclidean length len at q
//
function gDistance(q, len, k){
    const D = abs(1 + k*(q[0]*q[0] + q[1]*q[1]));
    if (D < RIM_EPS) return 0;
    const d = 2*len/D;
    return (k < 0) ? Math.max(-MAX_DISTANCE, Math.min(MAX_DISTANCE, d)) : d;
}

//
//  the step from the point u to v: the model point X of u, the unit tangent
//  V at X toward v and the distance d. null for the same points, points on
//  both sides of the hyperbolic plane's circle and antipodal points of the
//  sphere
//
function gStep(u, v, k){
    if (k < 0 && (abs(1 - (u[0]*u[0] + u[1]*u[1])) < RIM_EPS || abs(1 - (v[0]*v[0] + v[1]*v[1])) < RIM_EPS))
        return null;
    const X = gPoint(u, k);
    const Y = gPoint(v, k);
    const n = [X[0] - Y[0], X[1] - Y[1], X[2] - Y[2]];
    const nn = gDot(n, n, k);   // 4 sin^2(d/2), 4 sinh^2(d/2)
    if (!(nn > GEO_EPS)) return null;
    const h = sqrt(nn)/2;
    const d = (k > 0) ? 2*Math.asin(Math.min(1, h)) : 2*Math.asinh(h);
    // Y less its part along X (<X, X> = k)
    const xy = k*gDot(X, Y, k);
    const W = [Y[0] - xy*X[0], Y[1] - xy*X[1], Y[2] - xy*X[2]];
    const ww = gDot(W, W, k);
    if (!(ww > GEO_EPS)) return null;
    const f = 1/sqrt(ww);
    return {X, V: [W[0]*f, W[1]*f, W[2]*f], d};
}

//
//  a X + b Y
//
function gLin(a, X, b, Y){
    return [a*X[0] + b*Y[0], a*X[1] + b*Y[1], a*X[2] + b*Y[2]];
}

//
//  the translation by d along the geodesic through the model point X with
//  the unit tangent V: two mirrors across the geodesic, the second d/2
//  farther along it. Every such pair makes the same translation; the
//  mirror N at the length s along the geodesic is the circle of radius
//  1/|N_t|, and the pair is the one of the most ordinary circles. The
//  mirrors at X itself are lines and near lines when X is near 0: the GPU
//  keeps such a giant circle in float32 only roughly (par_s2223-4-a.json)
//
function gTranslationAlong(X, V, d, k){
    if (!d) return null;
    const h = d/2;
    let s;
    if (k > 0) {
        // N(s) = -sin(s) X + cos(s) V, N_t is the largest in the middle of the pair
        s = Math.atan2(-X[2], V[2]) - h/2;
    } else {
        // N(s) = sinh(s) X + cosh(s) V; the mirror at s0 is a line through 0,
        // N_t = +-mu sinh(s - s0) grows on both sides of it and the mirrors
        // past tau from s0 are circles of radius below 1, tiny far out
        const s0 = 0.5*Math.log((X[2] - V[2])/(X[2] + V[2]));
        const tau = Math.asinh(1/sqrt(Math.max(1, X[2]*X[2] - V[2]*V[2])));
        let t;
        if (abs(h)/2 >= tau) {
            t = -h/2;
        } else {
            // the pair from the radius 1 on the side of X
            const lo = (s0 <= 0) ? tau : -tau - abs(h);
            t = (h > 0) ? lo : lo + abs(h);
        }
        s = s0 + t;
    }
    const C = (k > 0) ? cos(s) : Math.cosh(s);
    const S = (k > 0) ? sin(s) : Math.sinh(s);
    const Y = gLin(C, X, S, V);       // the point of the first mirror
    const N = gLin(-k*S, X, C, V);    // the tangent there, the first mirror
    const Ch = (k > 0) ? cos(h) : Math.cosh(h);
    const Sh = (k > 0) ? sin(h) : Math.sinh(h);
    return [gMirror(N, k), gMirror(gLin(Ch, N, -k*Sh, Y), k)];
}

//
//  the translation taking the point u to v along the geodesic through them
//
function gMotionTo(u, v, k){
    const s = gStep(u, v, k);
    return s ? gTranslationAlong(s.X, s.V, s.d, k) : null;
}

//
//  the translation by d along the geodesic through u in the plane direction e
//
function gTranslation(u, e, d, k){
    const V = gTangent(u, e, k);
    return V ? gTranslationAlong(gPoint(u, k), V, d, k) : null;
}

//
//  the rotation by the angle a (counterclockwise) about u: two mirrors through
//  u at the angle a/2, on both sides of the one across the line from 0 to u
//  (the smallest circle through u; the one along that line is a line)
//
function gRotation(u, a, k){
    if (!a) return null;
    const b = Math.atan2(u[1], u[0]);
    const n1 = gTangent(u, [cos(b - a/4), sin(b - a/4)], k);
    const n2 = gTangent(u, [cos(b + a/4), sin(b + a/4)], k);
    if (!n1 || !n2) return null;
    return [gMirror(n1, k), gMirror(n2, k)];
}
