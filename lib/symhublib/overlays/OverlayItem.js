/*
  OverlayItem.js — the boilerplate shared by the overlay item kinds.

  An overlay item has the interface of a visualization layer:

    getClassName(), getParams(), getId()/setId()/setOnIdChange()
    init(par)         par as the layers receive it: {glCtx, onChange, groupTables}
    render(par)       one full screen pass with the item's program; par.layerOpacity
                      (the opacity of the overlay layer holding the item) multiplies
                      the item's own opacity, absent at the top level
    enabled           getter

  so an item can live inside the overlay layer's list or as a top level layer.

  A kind is described by a spec:

    className    serialization key, e.g. 'OverlayIsolines'
    program      name of the program in SymRendererPrograms, null for an inert item
    defaults     the kind's own config defaults (plain object)
    makeParams   (cfg, onChange, ctx) => { key: Param, ... } the kind's own params,
                 placed after id, enabled and opacity
    getUniforms  (cfg, renderPar, ctx) => uniforms of the program
    init         optional (initPar, ctx) hook
    onGroupChanged optional (group, ctx) hook, makes the item react to group changes
    symmetry     true for the kinds drawn from group data: the item gets a
                 `symmetry` folder (the renderer's group or a subgroup of it,
                 see OverlaySymmetry.js) and its own subgroup data (OverlaySymmetry.getUniforms) when a subgroup is used
    screen       true for the kinds drawn in screen space (OVERLAY_ITEM_SCREEN): they
                 stay out of the sphere's back pass (SphereInterior.js)

  ctx gives the hooks access to the item: ctx.config, ctx.params, ctx.glCtx, ctx.initPar,
  and ctx.symmetry, the OverlaySymmetry of a group using kind (null otherwise).
*/

import {
    ParamBool,
    ParamFloat,
    ParamString,
    SymRendererPrograms,
    enableBlending,
    setViewport,
    makeOverlaySymmetry,
    makeSymmetryConfig,
    createFastPermTexture,
    getFoldBuffer,
    foldProgramSpec,
    groupGeometry,
    groupModelAbsolute,
    groupDomainBase,
    SPLANE_SPHERE,
} from '../modules.js';

const NO_HYP_CLIP = [0, 0, 0, 0];
const mHypClipCache = new WeakMap();

/**
 * Compute Poincare-disk clip uniform [cx, cy, r, side] for a pure H^2 group:
 *   side =  0: disabled (Euclidean, spherical, upper half-plane, or bent/Kleinian)
 *   side = +1: keep interior |p - c| <= r
 *   side = -1: keep exterior |p - c| >= r (e.g. Dirichlet base outside the disk)
 */
export function hyperbolicClipUniform(group) {
    if (!group || typeof group.getFundDomain !== 'function') return NO_HYP_CLIP;
    let cached = mHypClipCache.get(group);
    if (cached) return cached;
    const g = groupGeometry(group);
    if (!g || g.kind !== 'hyperbolic' || !(g.r > 0)) {
        cached = NO_HYP_CLIP;
    } else {
        const [cx, cy] = g.c;
        const r = g.r;
        let side = 1;
        const base = groupDomainBase(group);
        if (base) {
            const d = Math.hypot(base[0] - cx, base[1] - cy);
            if (Math.abs(d - r) > 1e-9 * r) side = d < r ? 1 : -1;
        } else {
            const abs = groupModelAbsolute(group);
            if (abs && abs.type === SPLANE_SPHERE && abs.v && Number.isFinite(abs.v[3]) && abs.v[3] < 0) {
                side = -1;
            }
        }
        cached = [cx, cy, r, side];
    }
    mHypClipCache.set(group, cached);
    return cached;
}

const mFallbackSubPermTex = new WeakMap();
function getFallbackSubPermTex(gl) {
    let tex = mFallbackSubPermTex.get(gl);
    if (!tex) {
        tex = createFastPermTexture(gl);
        mFallbackSubPermTex.set(gl, tex);
    }
    return tex;
}

const DEBUG = false;

function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** deep copy of plain config data */
export function cloneConfig(v) {
    return JSON.parse(JSON.stringify(v));
}

/** assign src into dst, recursing into nested plain objects (fill, outline, shadow) */
export function mergeConfig(dst, src) {
    if (!isPlainObject(src)) return dst;
    for (const key of Object.keys(src)) {
        const s = src[key];
        if (isPlainObject(s) && isPlainObject(dst[key])) mergeConfig(dst[key], s);
        else dst[key] = (isPlainObject(s)) ? cloneConfig(s) : s;
    }
    return dst;
}

/**
 * @param {object} spec  the kind, see above
 * @param {object} par   {id, config}: config overrides {enabled, opacity, ...defaults}
 */
export function makeOverlayItem(spec, par = {}) {

    const MYNAME = spec.className;

    const mConfig = { enabled: true, opacity: 1, ...cloneConfig(spec.defaults || {}) };
    if (spec.symmetry) mConfig.symmetry = makeSymmetryConfig();
    mergeConfig(mConfig, par.config);

    const mIdRef = { id: par.id ?? '' };
    let mOnIdChange = null;
    let mOnChange   = null;
    let mInitPar    = null;
    let mGLCtx      = null;
    let mPrograms   = null;
    let mParams     = null;

    function onChange(p) {
        if (DEBUG) console.log(`${MYNAME}.onChange()`, p);
        if (mOnChange) mOnChange(p);
    }

    // what the kind's hooks may reach
    const ctx = {
        get config()  { return mConfig; },
        get params()  { return mParams; },
        get glCtx()   { return mGLCtx; },
        get initPar() { return mInitPar; },
        get symmetry() { return mSymmetry; },
        onChange,
    };

    // the symmetry the item is drawn with (the renderer's group or a subgroup), group using kinds only
    const mSymmetry = spec.symmetry
        ? makeOverlaySymmetry({ config: mConfig.symmetry, onChange, getInitPar: () => mInitPar, getGLCtx: () => mGLCtx })
        : null;

    function getParams() {
        if (!mParams) {
            mParams = {
                id:      ParamString({ obj: mIdRef, key: 'id', name: 'id', onChange: () => { if (mOnIdChange) mOnIdChange(); } }),
                enabled: ParamBool({ obj: mConfig, key: 'enabled', onChange }),
                opacity: ParamFloat({ obj: mConfig, key: 'opacity', min: 0, max: 1, step: 0.001, onChange }),
                ...(spec.makeParams ? spec.makeParams(mConfig, onChange, ctx) : {}),
                ...(mSymmetry ? { symmetry: mSymmetry.makeParams() } : {}),
            };
        }
        return mParams;
    }

    function init(par) {
        if (DEBUG) console.log(`${MYNAME}.init()`, par);
        mInitPar  = par;
        mGLCtx    = par.glCtx;
        mOnChange = par.onChange;
        mPrograms = SymRendererPrograms();
        if (mSymmetry) mSymmetry.init(par);
        if (spec.init) spec.init(par, ctx);
    }

    function render(par) {
        if (!spec.program || !mGLCtx) return;
        // an item drawn in screen space (spec.screen) has no back of the sphere: drawn
        // in both passes it would show twice (SphereInterior.js)
        if (par.sphereBack && spec.screen) return;
        const gl = mGLCtx.gl;
        const opacity = mConfig.opacity * (par.layerOpacity ?? 1);

        // the symmetry may build its data and upload it into its sampler here: that
        // binds a texture, so it comes before the textures of the pass are bound
        const symUni = mSymmetry ? mSymmetry.getUniforms(par) : null;
        const uni = spec.getUniforms ? spec.getUniforms(mConfig, par, ctx) : {};
        uni.uTransparency = 1. - opacity;
        uni.uHypClip = spec.clipHyperbolic ? hyperbolicClipUniform(par.group) : NO_HYP_CLIP;

        const prog = mPrograms.getProgram(spec.program);
        if (!prog) return;

        let foldUni = null;
        if (mPrograms.usesFoldGBuffer && mPrograms.usesFoldGBuffer() && mPrograms.isFoldingOverlay && mPrograms.isFoldingOverlay(spec.program)) {
            const fb = getFoldBuffer(gl);
            const effSym = (symUni && symUni.uSymmetry !== undefined)
                ? symUni.uSymmetry
                : (par.renderUni.uSymmetry !== false);
            const useSub = !!(effSym && symUni && symUni.uSubEnabled);
            const foldRes = useSub
                ? fb.ensureSub({
                    width: par.canvas.width,
                    height: par.canvas.height,
                    navigatorUni: par.navigatorUni,
                    renderUni: par.renderUni,
                    group: par.group,
                    fastFoldPlan: par.fastFoldPlan,
                    subUni: symUni,
                    sphereResetScale: true,
                })
                : fb.ensurePlain({
                    width: par.canvas.width,
                    height: par.canvas.height,
                    navigatorUni: par.navigatorUni,
                    renderUni: par.renderUni,
                    group: par.group,
                    fastFoldPlan: par.fastFoldPlan,
                    overrides: symUni,
                    sphereResetScale: true,
                });
            if (!foldRes) return;
            foldUni = { uFoldGeomBuf: foldRes.geomTex, uFoldSubBuf: foldRes.subTex };
        }

        enableBlending(gl);
        prog.bind();
        prog.setUniforms(par.navigatorUni);
        prog.setUniforms(par.renderUni);
        if (!foldUni && (!par.renderUni || !par.renderUni.uFastSubPermData)) {
            prog.setUniforms({ uFastSubEnabled: false, uFastSubPermData: getFallbackSubPermTex(gl) });
        }
        if (symUni) prog.setUniforms(symUni);   // the subgroup data of the item
        if (foldUni) prog.setUniforms(foldUni);
        prog.setUniforms(uni);
        setViewport(gl, par.canvas);
        prog.blit(par.renderTarget ?? null);
    }

    const item = {
        getClassName:  () => MYNAME,
        getParams:     getParams,
        getId:         ()   => mIdRef.id,
        setId:         (id) => { mIdRef.id = id; },
        setOnIdChange: (fn) => { mOnIdChange = fn; },
        init:          init,
        render:        render,
        getRequiredPrograms: (ctx = {}) => {
            if (!spec.program || !mPrograms) return [];
            const isFoldOverlay = !!(mPrograms.isFoldingOverlay && mPrograms.isFoldingOverlay(spec.program));
            const list = [{ builder: mPrograms, name: spec.program, label: MYNAME, weight: 1, expectedMs: (ctx.useFoldGBuffer && isFoldOverlay) ? 160 : 450 }];
            if (ctx.useFoldGBuffer && isFoldOverlay) {
                const symCfg = mConfig.symmetry;
                const symOff = symCfg && symCfg.type === 'none';
                const iterOverride = symCfg && symCfg.iterations > 0;
                const grp = (symOff || iterOverride) ? 'none' : (ctx.foldModeGroup || 'none');
                const usesSub = !!(mSymmetry && mSymmetry.usesSubgroup);
                list.push(foldProgramSpec(usesSub ? 'sub' : 'plain', grp));
            }
            return list;
        },
        getConfig:     () => mConfig,
        get enabled() { return mConfig.enabled; },
    };
    if (mSymmetry || spec.onGroupChanged) {
        item.onGroupChanged = (group) => {
            if (mSymmetry) mSymmetry.onGroupChanged(group);
            if (spec.onGroupChanged) spec.onGroupChanged(group, ctx);
        };
    }
    if (mSymmetry) {
        item.onPresentationChanged = (info) => mSymmetry.onPresentationChanged(info);
        item.getSymmetry = () => mSymmetry;
    }

    return item;
}
