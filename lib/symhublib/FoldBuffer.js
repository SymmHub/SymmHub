/*
  FoldBuffer.js — Decoupled Fold G-Buffer manager & mode-specialized fold pass
  programs (Option A).

  Separates projection + view anchor + fundamental-domain folding from
  downstream visualization, overlay, and transition composite shaders:
    - foldPassPlain_<group>   -> Attachment 0: RGBA32F (wpnt.x, wpnt.y, scale, status)
    - foldPassPerm24_<group>  -> Attachment 0: RGBA32F (wpnt.x, wpnt.y, scale, status)
                                 Attachment 1: RGBA32UI currentPerm (24 x 5-bit)
    - foldPassSub_<group>     -> Attachment 0: RGBA32F (wpnt.x, wpnt.y, scale, status)
                                 Attachment 1: RGBA32UI (cls, 0, 0, 0)

  Mode groups (<group> in FAST_FOLD_GROUPS):
    none (0), euc (1), sph (2), hyp (3), hyb (4).

  Per-frame deduplication shares a single fold pass across multiple layers
  (e.g. Color Tiles + Color Images + Overlay Tiling) and across both passes of
  a 2-layer curtain/domain transition.
*/

import {
    ShaderFragments as SF,
    programBuilder,
    FAST_FOLD_GROUPS,
    FAST_FOLD_GROUP_ID,
    fastFoldModeGroup,
    createFastPermTexture,
} from './modules.js';

const fragBaseVertex       = { obj: SF, id: 'canvasVertexShader' };
const fragViewOffset       = { obj: SF, id: 'viewOffset' };
const fragIsplane          = { obj: SF, id: 'isplane' };
const fragInversiveSampler = { obj: SF, id: 'inversiveSampler' };
const fragComplex          = { obj: SF, id: 'complex' };
const fragProjection       = { obj: SF, id: 'projection' };
const fragPermutations24   = { obj: SF, id: 'permutations24' };
const fragOverlaySub       = { obj: SF, id: 'overlay_subgroup' };
const fragFoldPassPlain    = { obj: SF, id: 'foldPassPlain' };
const fragFoldPassPerm24   = { obj: SF, id: 'foldPassPerm24' };
const fragFoldPassSub      = { obj: SF, id: 'foldPassSub' };

const foldPrograms = {};
for (const grp of FAST_FOLD_GROUPS) {
    const id = FAST_FOLD_GROUP_ID[grp];
    foldPrograms[`foldPassPlain_${grp}`] = {
        name: `FoldPassPlain_${grp}`,
        defines: `#define FF_MODE_GROUP ${id}\n`,
        vs: { frags: [fragBaseVertex] },
        fs: { frags: [fragViewOffset, fragIsplane, fragInversiveSampler, fragComplex, fragProjection, fragFoldPassPlain] },
    };
    foldPrograms[`foldPassPerm24_${grp}`] = {
        name: `FoldPassPerm24_${grp}`,
        defines: `#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP ${id}\n`,
        vs: { frags: [fragBaseVertex] },
        fs: { frags: [fragViewOffset, fragIsplane, fragInversiveSampler, fragComplex, fragProjection, fragPermutations24, fragFoldPassPerm24] },
    };
    foldPrograms[`foldPassSub_${grp}`] = {
        name: `FoldPassSub_${grp}`,
        defines: `#define NO_PLAIN_FOLD 1\n#define FOLD_PASS_SUB 1\n#define FF_MODE_GROUP ${id}\n`,
        vs: { frags: [fragBaseVertex] },
        fs: { frags: [fragViewOffset, fragIsplane, fragInversiveSampler, fragComplex, fragProjection, fragOverlaySub, fragFoldPassSub] },
    };
}

export const FoldPrograms = programBuilder(foldPrograms, false);

export function foldProgramName(kind, modeGroup = 'none') {
    const grp = (modeGroup in FAST_FOLD_GROUP_ID) ? modeGroup : 'none';
    if (kind === 'perm24') return `foldPassPerm24_${grp}`;
    if (kind === 'sub')    return `foldPassSub_${grp}`;
    return `foldPassPlain_${grp}`;
}

export function foldProgramSpec(kind, modeGroup = 'none') {
    const grp = (modeGroup in FAST_FOLD_GROUP_ID) ? modeGroup : 'none';
    const name = foldProgramName(kind, grp);
    const label = (kind === 'perm24')
        ? 'Color Symmetry Fold'
        : ((kind === 'sub') ? 'Subgroup Fold' : 'Symmetry Fold');
    const expectedMs = (grp === 'hyp' || grp === 'hyb') ? 650 : 320;
    return { builder: FoldPrograms, name, label, weight: 1, expectedMs };
}

export function resolveFoldModeGroup(fastFoldPlan, noFastFold, symmetry = true) {
    if (!symmetry || noFastFold) return 'none';
    return fastFoldModeGroup(fastFoldPlan);
}

// ── Feature probe (EXT_color_buffer_float + mixed RGBA32F/RGBA32UI MRT) ──────

const sSupportCache = new WeakMap();

export function isFoldBufferSupported(gl) {
    if (!gl) return false;
    if (sSupportCache.has(gl)) return sSupportCache.get(gl);

    let ok = false;
    try {
        const ext = gl.getExtension('EXT_color_buffer_float');
        if (ext && typeof gl.drawBuffers === 'function') {
            const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
            const t0 = gl.createTexture();
            const t1 = gl.createTexture();
            const fbo = gl.createFramebuffer();

            gl.bindTexture(gl.TEXTURE_2D, t0);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 4, 4, 0, gl.RGBA, gl.FLOAT, null);

            gl.bindTexture(gl.TEXTURE_2D, t1);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, 4, 4, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);

            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t0, 0);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, t1, 0);
            gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
            ok = (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE);

            gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
            gl.bindTexture(gl.TEXTURE_2D, null);
            gl.deleteFramebuffer(fbo);
            gl.deleteTexture(t0);
            gl.deleteTexture(t1);
        }
    } catch (_) {
        ok = false;
    }

    sSupportCache.set(gl, ok);
    return ok;
}

// ── Lightweight object / content hashing for exact per-frame deduplication ───

const sObjIds = new WeakMap();
let sNextObjId = 1;
function getObjId(obj) {
    if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return 0;
    let id = sObjIds.get(obj);
    if (!id) {
        id = sNextObjId++;
        sObjIds.set(obj, id);
    }
    return id;
}

function hashUintArray(arr, len) {
    if (!arr) return 0;
    const n = (len !== undefined) ? Math.min(arr.length, len) : arr.length;
    let h = 2166136261 >>> 0;
    for (let i = 0; i < n; i++) {
        h ^= (arr[i] >>> 0);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
}

function fmtArr(a, maxLen) {
    if (!a) return '';
    const n = (maxLen !== undefined) ? Math.min(a.length, maxLen) : a.length;
    let s = '';
    for (let i = 0; i < n; i++) {
        if (i > 0) s += ',';
        s += a[i];
    }
    return s;
}

function makeViewKey(nav, ren) {
    const n = nav || {};
    const r = ren || {};
    let k = `${fmtArr(n.u_center, 2)}|${n.u_scale ?? ''}|${n.u_aspect ?? ''}|${n.u_rotation ?? ''}|${n.u_sphericalProjectionEnabled ? 1 : 0}`;
    if (n.u_hasMoebiusTransform) {
        k += `|M:${fmtArr(n.u_moebiusTransformData)}`;
    }
    const vc = n.uViewChainCount | 0;
    if (vc > 0) {
        k += `|C:${vc}:${fmtArr(n.uViewChainStep, vc * 2)}:${fmtArr(n.uViewChainData)}`;
    }
    if (r.uAnchorEnabled) {
        k += `|A:${fmtArr(r.uAnchorCQ, 4)}:${fmtArr(r.uAnchorAB, 4)}:${r.uAnchorAnti ? 1 : 0}`;
        if (r.uAnchorView) {
            k += `:V:${fmtArr(r.uAnchorViewQ, 2)}:${fmtArr(r.uAnchorViewAB, 4)}:${r.uAnchorViewAnti ? 1 : 0}`;
        }
        if (r.uAnchorBand) {
            k += `:B:${fmtArr(r.uAnchorBandQ, 2)}:${fmtArr(r.uAnchorBandAB, 4)}:${r.uAnchorBandAnti ? 1 : 0}`;
        }
    }
    return k;
}

// ── Texture & FBO allocation helpers ─────────────────────────────────────────

const MAX_POOL_SIZES = 2;

function createNearestTex(gl, internalFormat, format, type, w, h) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
}

function createFoldSlot(gl, w, h, withUintAttachment) {
    const fbo = gl.createFramebuffer();
    const geomTex = createNearestTex(gl, gl.RGBA32F, gl.RGBA, gl.FLOAT, w, h);
    const textures = [geomTex];
    let auxTex = null;

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, geomTex, 0);
    if (withUintAttachment) {
        auxTex = createNearestTex(gl, gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, w, h);
        textures.push(auxTex);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, auxTex, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    return {
        fbo,
        geomTex,
        auxTex,
        textures,
        width: w,
        height: h,
        lastKey: null,
        plainKey: null,
    };
}

function destroyFoldSlot(gl, slot) {
    if (!slot) return;
    if (slot.fbo) gl.deleteFramebuffer(slot.fbo);
    if (slot.geomTex) gl.deleteTexture(slot.geomTex);
    if (slot.auxTex) gl.deleteTexture(slot.auxTex);
}

function createScratchFBO(gl, w, h) {
    const fbo = gl.createFramebuffer();
    const tex = createNearestTex(gl, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, tex, textures: [tex], width: w, height: h };
}

function destroyScratchPair(gl, pair) {
    if (!pair) return;
    if (pair.fboA) { gl.deleteFramebuffer(pair.fboA.fbo); gl.deleteTexture(pair.fboA.tex); }
    if (pair.fboB) { gl.deleteFramebuffer(pair.fboB.fbo); gl.deleteTexture(pair.fboB.tex); }
}

function getOrAllocPoolEntry(gl, pool, w, h, allocFn, destroyFn) {
    const key = `${w}x${h}`;
    let entry = pool.get(key);
    if (entry) {
        // Refresh LRU order
        pool.delete(key);
        pool.set(key, entry);
        return entry;
    }
    if (pool.size >= MAX_POOL_SIZES) {
        const oldestKey = pool.keys().next().value;
        destroyFn(gl, pool.get(oldestKey));
        pool.delete(oldestKey);
    }
    entry = allocFn(gl, w, h);
    pool.set(key, entry);
    return entry;
}

// ── Per-WebGL-context FoldBuffer instance ────────────────────────────────────

const sInstances = new WeakMap();

export function getFoldBuffer(gl) {
    if (!gl) return null;
    let inst = sInstances.get(gl);
    if (inst) return inst;

    let mFrameId = 0;
    let mDummyUintTex = null;
    const mPlainPool   = new Map();
    const mPermPool    = new Map();
    const mSubPool     = new Map();
    const mScratchPool = new Map();

    function getDummyUintTex() {
        if (!mDummyUintTex) mDummyUintTex = createFastPermTexture(gl);
        return mDummyUintTex;
    }

    function beginFrame() {
        mFrameId++;
        for (const s of mPlainPool.values()) { s.lastKey = null; }
        for (const s of mPermPool.values())  { s.lastKey = null; s.plainKey = null; }
        for (const s of mSubPool.values())   { s.lastKey = null; }
    }

    function ensurePlain({ width, height, navigatorUni, renderUni, group, fastFoldPlan, overrides = null, sphereResetScale = false }) {
        const w = Math.max(1, width | 0);
        const h = Math.max(1, height | 0);
        const effRenderUni = overrides ? { ...renderUni, ...overrides } : renderUni;
        const sym = effRenderUni.uSymmetry !== false;
        const noFast = !!effRenderUni.uNoFastFold;
        const iters = effRenderUni.uIterations | 0;
        const sphReset = !!(sphereResetScale && navigatorUni && navigatorUni.u_sphericalProjectionEnabled);
        const gId = getObjId(group);
        const grpTexId = getObjId(effRenderUni.uGroupData);
        const vKey = makeViewKey(navigatorUni, effRenderUni);
        const pKey = `${mFrameId}|${gId}|${grpTexId}|${sym ? 1 : 0}|${iters}|${noFast ? 1 : 0}|${sphReset ? 1 : 0}|${vKey}`;
        const dummyUint = getDummyUintTex();

        // Zero-cost reuse: if foldPassPerm24 already computed the exact same geometry this frame, share Attachment 0!
        if (!sphReset) {
            const permSlot = mPermPool.get(`${w}x${h}`);
            if (permSlot && permSlot.plainKey === pKey) {
                return { geomTex: permSlot.geomTex, subTex: dummyUint };
            }
        }

        const slot = getOrAllocPoolEntry(
            gl, mPlainPool, w, h,
            (ctx, sw, sh) => createFoldSlot(ctx, sw, sh, false),
            destroyFoldSlot
        );
        if (slot.lastKey === pKey) {
            return { geomTex: slot.geomTex, subTex: dummyUint };
        }

        const modeGrp = resolveFoldModeGroup(fastFoldPlan, noFast, sym);
        const prog = FoldPrograms.getProgram(gl, foldProgramName('plain', modeGrp));
        if (!prog) return null;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, w, h);
        prog.bind();
        prog.setUniforms(navigatorUni);
        prog.setUniforms(effRenderUni);
        prog.setUniforms({ uSphereResetScale: sphReset });
        prog.blit(slot);

        slot.lastKey = pKey;
        return { geomTex: slot.geomTex, subTex: dummyUint };
    }

    function ensurePerm24({ width, height, navigatorUni, renderUni, group, fastFoldPlan, permUni }) {
        const w = Math.max(1, width | 0);
        const h = Math.max(1, height | 0);
        const sym = renderUni.uSymmetry !== false;
        const noFast = !!renderUni.uNoFastFold;
        const iters = renderUni.uIterations | 0;
        const permSize = (permUni.uPermSize || 0) >>> 0;
        const useOrbit = !!permUni.uUseOrbit;
        const fastPermEn = !!permUni.uFastPermEnabled;
        const gId = getObjId(group);
        const grpTexId = getObjId(renderUni.uGroupData);
        const vKey = makeViewKey(navigatorUni, renderUni);
        const permHash = permSize > 1
            ? `${hashUintArray(permUni.uPermData)}:${hashUintArray(permUni.uAnchorPerm, 4)}`
            : `0:${hashUintArray(permUni.uAnchorPerm, 4)}`;
        const key = `${mFrameId}|${gId}|${grpTexId}|${sym ? 1 : 0}|${iters}|${noFast ? 1 : 0}|${permSize}|${useOrbit ? 1 : 0}|${fastPermEn ? 1 : 0}|${permHash}|${vKey}`;

        const slot = getOrAllocPoolEntry(
            gl, mPermPool, w, h,
            (ctx, sw, sh) => createFoldSlot(ctx, sw, sh, true),
            destroyFoldSlot
        );
        if (slot.lastKey === key) {
            return { geomTex: slot.geomTex, permTex: slot.auxTex };
        }

        const effNoFast = noFast || (permSize > 1 && !fastPermEn);
        const modeGrp = resolveFoldModeGroup(fastFoldPlan, effNoFast, sym);
        const prog = FoldPrograms.getProgram(gl, foldProgramName('perm24', modeGrp));
        if (!prog) return null;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, w, h);
        prog.bind();
        prog.setUniforms(navigatorUni);
        prog.setUniforms(renderUni);
        prog.setUniforms(permUni);
        if (!permUni.uFastPermData) {
            prog.setUniforms({ uFastPermEnabled: false, uFastPermData: getDummyUintTex() });
        }
        prog.blit(slot);

        slot.lastKey = key;
        slot.plainKey = (effNoFast === noFast)
            ? `${mFrameId}|${gId}|${grpTexId}|${sym ? 1 : 0}|${iters}|${noFast ? 1 : 0}|0|${vKey}`
            : null;
        return { geomTex: slot.geomTex, permTex: slot.auxTex };
    }

    function ensureSub({ width, height, navigatorUni, renderUni, group, fastFoldPlan, subUni, sphereResetScale = false }) {
        const w = Math.max(1, width | 0);
        const h = Math.max(1, height | 0);
        const effRenderUni = { ...renderUni, ...subUni };
        const sym = effRenderUni.uSymmetry !== false;
        const noFast = !!effRenderUni.uNoFastFold;
        const iters = effRenderUni.uIterations | 0;
        const sphReset = !!(sphereResetScale && navigatorUni && navigatorUni.u_sphericalProjectionEnabled);
        const fastSubEn = !!effRenderUni.uFastSubEnabled;
        const anchorCls = effRenderUni.uAnchorClass | 0;
        const gId = getObjId(group);
        const grpTexId = getObjId(effRenderUni.uGroupData);
        const subTexId = getObjId(effRenderUni.uSubData);
        const vKey = makeViewKey(navigatorUni, effRenderUni);
        const key = `${mFrameId}|${gId}|${grpTexId}|${subTexId}|${sym ? 1 : 0}|${iters}|${noFast ? 1 : 0}|${sphReset ? 1 : 0}|${fastSubEn ? 1 : 0}|${anchorCls}|${vKey}`;

        const slot = getOrAllocPoolEntry(
            gl, mSubPool, w, h,
            (ctx, sw, sh) => createFoldSlot(ctx, sw, sh, true),
            destroyFoldSlot
        );
        if (slot.lastKey === key) {
            return { geomTex: slot.geomTex, subTex: slot.auxTex };
        }

        const effNoFast = noFast || !fastSubEn;
        const modeGrp = resolveFoldModeGroup(fastFoldPlan, effNoFast, sym);
        const prog = FoldPrograms.getProgram(gl, foldProgramName('sub', modeGrp));
        if (!prog) return null;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, w, h);
        prog.bind();
        prog.setUniforms(navigatorUni);
        prog.setUniforms(effRenderUni);
        prog.setUniforms({ uSphereResetScale: sphReset });
        if (!effRenderUni.uFastSubPermData) {
            prog.setUniforms({ uFastSubEnabled: false, uFastSubPermData: getDummyUintTex() });
        }
        prog.blit(slot);

        slot.lastKey = key;
        return { geomTex: slot.geomTex, subTex: slot.auxTex };
    }

    function getScratchFBOs(width, height, needB = false) {
        const w = Math.max(1, width | 0);
        const h = Math.max(1, height | 0);
        const pair = getOrAllocPoolEntry(
            gl, mScratchPool, w, h,
            (ctx, sw, sh) => ({ fboA: createScratchFBO(ctx, sw, sh), fboB: null }),
            destroyScratchPair
        );
        if (needB && !pair.fboB) {
            pair.fboB = createScratchFBO(gl, w, h);
        }
        return pair;
    }

    inst = {
        isSupported: () => isFoldBufferSupported(gl),
        beginFrame,
        getDummyUintTex,
        ensurePlain,
        ensurePerm24,
        ensureSub,
        getScratchFBOs,
    };
    sInstances.set(gl, inst);
    return inst;
}
