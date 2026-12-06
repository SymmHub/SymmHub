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
    SPLANE_SPHERE,
    SPLANE_PLANE,
    FAST_MODE_EUCLIDEAN_2D,
    FAST_MODE_EUCLIDEAN_1D,
    FAST_MODE_SPHERICAL_ELLIPTIC,
    FAST_MODE_KLEINIAN_CYCLIC,
    FAST_MODE_HYPERBOLIC_RING,
    FAST_MODE_KLEINIAN_HYBRID,
    AXIS_TRANSLATION,
    standardFoldPoint,
    composePerms,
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

// ── Runtime GPU Fast-Fold Self-Test & Automatic Driver Fallback ──────────────
//
// Some mobile WebGL2 drivers (e.g. Imagination PowerVR D-Series DXT-48-1536)
// miscompile or fail to execute specific fast-fold mode shaders while standard
// step-by-step folding (FF_MODE_GROUP = 0 / foldPass*_none) works accurately.
//
// On first use of each non-'none' mode group on a WebGL2 context, we run a
// single 5x5-pixel GPU verification pass (< 2 ms) against CPU standardFoldPoint
// ground truth. If compilation/linking fails OR any strictly-interior probe
// point fails convergence, domain-membership, or permutation checks, that mode
// group is permanently bypassed to 'none' on this context and recorded for
// About -> Copy Info diagnostics.

const sFastFoldState = new WeakMap();

function getFastFoldState(gl) {
    let st = sFastFoldState.get(gl);
    if (!st) {
        st = {
            disabledGroups: new Set(),
            probedKeys: new Set(),
            results: {},
        };
        sFastFoldState.set(gl, st);
    }
    return st;
}

export function isFastFoldModeDisabled(gl, modeGroup) {
    if (!gl || !modeGroup || modeGroup === 'none') return false;
    const st = sFastFoldState.get(gl);
    return !!(st && st.disabledGroups.has(modeGroup));
}

export function getFastFoldDiagnostics(gl) {
    if (!gl) return {};
    const st = sFastFoldState.get(gl);
    if (!st) return {};
    const out = {};
    for (const [k, v] of Object.entries(st.results)) {
        out[k] = { ...v };
    }
    return out;
}

export function resetFastFoldDiagnostics(gl) {
    if (gl) sFastFoldState.delete(gl);
}

function markFastFoldFailed(gl, modeGrp, reason, stats = {}) {
    const st = getFastFoldState(gl);
    st.disabledGroups.add(modeGrp);
    st.results[modeGrp] = {
        ok: false,
        reason,
        tested: stats.tested || 0,
        passed: stats.passed || 0,
        ms: stats.ms || 0,
    };
    console.warn(`[SymmHub] GPU fast-fold mode '${modeGrp}' disabled (falling back to standard fold): ${reason}`);
}

function sideDist2D(sp, p) {
    const v = sp.v;
    if (sp.type === SPLANE_SPHERE) {
        const d = Math.hypot(p[0] - v[0], p[1] - v[1]) - Math.abs(v[3]);
        return v[3] > 0 ? d : -d;
    }
    if (sp.type === SPLANE_PLANE) {
        return p[0] * v[0] + p[1] * v[1] - v[3];
    }
    return 1;
}

function maxDomainSideDist(group, p) {
    const fd = (typeof group?.getFundDomain === 'function') ? group.getFundDomain() : group?.s;
    if (!fd || !fd.length) return 1;
    const walls = (typeof group?.getFundDomainWalls === 'function') ? group.getFundDomainWalls() : group?.walls;
    const hasWalls = Array.isArray(walls) && walls.length === fd.length;
    let maxD = -1e9;
    for (let g = 0; g < fd.length; g++) {
        if (hasWalls && walls[g] && walls[g].length > 1) {
            let inBounds = true;
            for (let j = 1; j < walls[g].length; j++) {
                if (sideDist2D(walls[g][j], p) <= 0) { inBounds = false; break; }
            }
            if (!inBounds) continue;
        }
        const d = sideDist2D(fd[g], p);
        if (d > maxD) maxD = d;
    }
    return maxD;
}

function unpackPermU32(arr, wordOffset, permSize) {
    const out = new Array(permSize);
    for (let i = 0; i < permSize; i++) {
        const comp = Math.floor(i / 6);
        const shift = (i - comp * 6) * 5;
        out[i] = (arr[wordOffset + comp] >>> shift) & 0x1F;
    }
    return out;
}

function isBijection(perm, n) {
    if (!perm || perm.length !== n) return false;
    const seen = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        const v = perm[i];
        if (v < 0 || v >= n || seen[v]) return false;
        seen[v] = 1;
    }
    return true;
}

function chooseProbeBox(plan) {
    if (!plan) return { cx: 0.05, cy: 0.03, half: 1.5 };
    if (plan.mode === FAST_MODE_EUCLIDEAN_2D && plan.lattice) {
        const { origin = [0, 0], t1 = [1, 0], t2 = [0, 1] } = plan.lattice;
        const L = Math.max(Math.hypot(t1[0], t1[1]), Math.hypot(t2[0], t2[1]), 0.25);
        return { cx: origin[0] + 0.13 * L, cy: origin[1] + 0.17 * L, half: 2.6 * L };
    }
    if (plan.mode === FAST_MODE_EUCLIDEAN_1D && plan.lattice) {
        const { origin = [0, 0], t1 = [1, 0] } = plan.lattice;
        const L = Math.max(Math.hypot(t1[0], t1[1]), 0.25);
        return { cx: origin[0] + 0.13 * L, cy: origin[1] + 0.17 * L, half: 2.6 * L };
    }
    if (plan.mode === FAST_MODE_HYPERBOLIC_RING) {
        const o = plan.origin || [0, 0];
        const hasTrans = (plan.axes || []).some(a => a && a.kind === AXIS_TRANSLATION);
        if (!hasTrans && Math.hypot(o[0], o[1]) < 0.85) {
            return { cx: 0.03, cy: 0.02, half: 0.88 };
        }
        const h = Math.max(0.25, Math.min(2.0, Math.abs(o[1]) * 0.75 || 0.75));
        return { cx: o[0] + 0.1 * h, cy: o[1], half: h };
    }
    if (plan.mode === FAST_MODE_KLEINIAN_HYBRID && plan.hybrid) {
        const c0 = plan.hybrid.c0 || [0, 0];
        const R0 = Math.max(plan.hybrid.R0 || 1, 0.25);
        return { cx: c0[0] + 0.05 * R0, cy: c0[1] + 0.03 * R0, half: 1.5 * R0 };
    }
    if (plan.mode === FAST_MODE_SPHERICAL_ELLIPTIC || plan.mode === FAST_MODE_KLEINIAN_CYCLIC) {
        return { cx: 0.07, cy: 0.05, half: 1.6 };
    }
    return { cx: 0.05, cy: 0.03, half: 1.5 };
}

function nowPerfMs() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

function verifyFastFoldMode(gl, { kind, modeGrp, prog, renderUni, group, fastFoldPlan, permUni, dummyUintTex }) {
    if (!gl || !modeGrp || modeGrp === 'none') return true;
    const st = getFastFoldState(gl);
    if (st.disabledGroups.has(modeGrp)) return false;

    const permSize = (kind === 'perm24' && permUni) ? ((permUni.uPermSize || 0) >>> 0) : 0;
    const fastPermEn = (kind === 'perm24' && permUni) ? !!permUni.uFastPermEnabled : false;
    const checkPerms = (kind === 'perm24' && permSize > 1 && fastPermEn && permUni.uPermData);
    const probeKey = `${kind}:${modeGrp}:${checkPerms ? 'p' : 'g'}`;
    if (st.probedKeys.has(probeKey)) return true;

    // Skip functional probe on mock/headless GL stubs without readPixels
    if (typeof gl.readPixels !== 'function' || !group || !fastFoldPlan) {
        st.probedKeys.add(probeKey);
        return true;
    }

    const t0 = nowPerfMs();
    const N = 5;
    const { cx, cy, half } = chooseProbeBox(fastFoldPlan);

    // 1. Build CPU ground truth for 5x5 world-space grid points
    const samples = [];
    for (let iy = 0; iy < N; iy++) {
        const y = cy + half * (-1 + 2 * (iy + 0.5) / N);
        for (let ix = 0; ix < N; ix++) {
            const x = cx + half * (-1 + 2 * (ix + 0.5) / N);
            const cpu = standardFoldPoint(group, [x, y], 120);
            if (!cpu || !cpu.inDomain) continue;
            if (!Number.isFinite(cpu.p[0]) || !Number.isFinite(cpu.p[1])) continue;
            if (!Number.isFinite(cpu.scale) || cpu.scale <= 0 || cpu.scale > 1e5) continue;
            // Skip points right on an FD boundary wall so float32 tie-breaking never false-fails
            if (maxDomainSideDist(group, cpu.p) > -1e-3) continue;
            samples.push({ idx: iy * N + ix, x, y, cpu });
        }
    }

    if (samples.length < 3) {
        // Not enough interior sample points on this group; defer probing to a later group
        return true;
    }

    // 2. Render 5x5 probe pass into a temporary FBO and read back RGBA32F (+ RGBA32UI)
    const withUint = (kind === 'perm24');
    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    let prevVp = null;
    try { prevVp = gl.getParameter(gl.VIEWPORT); } catch (_) { prevVp = null; }

    let testSlot = null;
    let geomBuf = null;
    let permBuf = null;
    let readOk = false;

    try {
        testSlot = createFoldSlot(gl, N, N, withUint);
        gl.bindFramebuffer(gl.FRAMEBUFFER, testSlot.fbo);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
            return true;
        }

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, N, N);
        prog.bind();
        prog.setUniforms({
            u_center: [cx, cy],
            u_scale: half,
            u_aspect: 1.0,
            u_rotation: 0.0,
            u_sphericalProjectionEnabled: false,
            u_hasMoebiusTransform: false,
            uViewChainCount: 0,
        });
        prog.setUniforms({
            ...renderUni,
            uSymmetry: true,
            uNoFastFold: false,
            uIterations: 120,
            uAnchorEnabled: false,
            uAnchorView: false,
            uAnchorBand: false,
            uSphereResetScale: false,
        });
        if (withUint && permUni) {
            prog.setUniforms(permUni);
            if (!permUni.uFastPermData) {
                prog.setUniforms({ uFastPermEnabled: false, uFastPermData: dummyUintTex });
            }
        }
        prog.blit(testSlot);

        // Drain any pre-existing GL error so we only test readPixels errors
        if (typeof gl.getError === 'function') {
            while (gl.getError() !== 0) { /* drain */ }
        }

        gl.bindFramebuffer(gl.FRAMEBUFFER, testSlot.fbo);
        if (typeof gl.readBuffer === 'function') {
            gl.readBuffer(gl.COLOR_ATTACHMENT0);
        }
        geomBuf = new Float32Array(N * N * 4);
        gl.readPixels(0, 0, N, N, gl.RGBA, gl.FLOAT, geomBuf);
        const err0 = (typeof gl.getError === 'function') ? gl.getError() : 0;
        readOk = (err0 === 0);

        if (readOk && checkPerms && typeof gl.readBuffer === 'function') {
            gl.readBuffer(gl.COLOR_ATTACHMENT1);
            permBuf = new Uint32Array(N * N * 4);
            gl.readPixels(0, 0, N, N, gl.RGBA_INTEGER, gl.UNSIGNED_INT, permBuf);
            const err1 = (typeof gl.getError === 'function') ? gl.getError() : 0;
            if (err1 !== 0) permBuf = null;
            gl.readBuffer(gl.COLOR_ATTACHMENT0);
        }
    } catch (_) {
        readOk = false;
    } finally {
        try {
            gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo || null);
            if (prevVp && prevVp.length >= 4) {
                gl.viewport(prevVp[0], prevVp[1], prevVp[2], prevVp[3]);
            }
            if (testSlot) destroyFoldSlot(gl, testSlot);
        } catch (_) { /* ignore cleanup errors */ }
    }

    if (!readOk || !geomBuf) {
        // Driver refused float readPixels; do not falsely disable fast-fold
        st.probedKeys.add(probeKey);
        return true;
    }

    // 3. Compare GPU outputs against CPU ground truth
    let sidePerms = null;
    const useOrbit = !!(permUni && permUni.uUseOrbit);
    if (checkPerms && permBuf) {
        const fd = (typeof group.getFundDomain === 'function') ? group.getFundDomain() : group.s;
        const sideCount = fd ? fd.length : 0;
        sidePerms = new Array(sideCount);
        for (let g = 0; g < sideCount; g++) {
            sidePerms[g] = unpackPermU32(permUni.uPermData, g * 4, permSize);
        }
    }

    let statusFails = 0;
    let nanFails = 0;
    let fdFails = 0;
    let posFails = 0;
    let permFails = 0;
    let passed = 0;

    for (const s of samples) {
        const off = s.idx * 4;
        const gx = geomBuf[off];
        const gy = geomBuf[off + 1];
        const gs = geomBuf[off + 2];
        const status = geomBuf[off + 3];

        if (!(status > 0.5)) {
            statusFails++;
            continue;
        }
        if (!Number.isFinite(gx) || !Number.isFinite(gy) || !Number.isFinite(gs) || !(gs > 0)) {
            nanFails++;
            continue;
        }
        if (maxDomainSideDist(group, [gx, gy]) > 5e-3) {
            fdFails++;
            continue;
        }
        const dp = Math.hypot(gx - s.cpu.p[0], gy - s.cpu.p[1]);
        if (dp > 2e-2) {
            posFails++;
            continue;
        }
        if (permBuf && sidePerms) {
            const gpuPerm = unpackPermU32(permBuf, off, permSize);
            if (!isBijection(gpuPerm, permSize)) {
                permFails++;
                continue;
            }
            if (dp <= 5e-3) {
                let cpuPerm = Array.from({ length: permSize }, (_, i) => i);
                for (let wi = 0; wi < s.cpu.word.length; wi++) {
                    const sp = sidePerms[s.cpu.word[wi]];
                    if (sp) cpuPerm = useOrbit ? composePerms(sp, cpuPerm) : composePerms(cpuPerm, sp);
                }
                let match = true;
                for (let i = 0; i < permSize; i++) {
                    if (gpuPerm[i] !== cpuPerm[i]) { match = false; break; }
                }
                if (!match) {
                    permFails++;
                    continue;
                }
            }
        }
        passed++;
    }

    const ms = Math.round((nowPerfMs() - t0) * 10) / 10;
    const tested = samples.length;
    const maxPosAllowed = Math.floor(tested * 0.2);

    if (statusFails > 0 || nanFails > 0 || fdFails > 0 || permFails > 0 || posFails > maxPosAllowed) {
        const parts = [];
        if (statusFails) parts.push(`inDomain=${statusFails}`);
        if (nanFails) parts.push(`nan=${nanFails}`);
        if (fdFails) parts.push(`outsideFD=${fdFails}`);
        if (posFails) parts.push(`pos=${posFails}`);
        if (permFails) parts.push(`perm=${permFails}`);
        markFastFoldFailed(gl, modeGrp, `self-test failed (${passed}/${tested} ok: ${parts.join(', ')})`, { tested, passed, ms });
        return false;
    }

    st.probedKeys.add(probeKey);
    st.results[modeGrp] = { ok: true, reason: 'self-test passed', tested, passed, ms };
    return true;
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
    // the sphere's side too: a frame with the interior folds the back, then the front (SphereInterior.js)
    let k = `${fmtArr(n.u_center, 2)}|${n.u_scale ?? ''}|${n.u_aspect ?? ''}|${n.u_rotation ?? ''}|${n.u_sphericalProjectionEnabled ? (n.u_sphereBack ? 2 : 1) : 0}`;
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

    function acquireFoldProgram(kind, rawModeGrp, probeCtx) {
        let modeGrp = (rawModeGrp !== 'none' && isFastFoldModeDisabled(gl, rawModeGrp)) ? 'none' : rawModeGrp;
        let prog = FoldPrograms.getProgram(gl, foldProgramName(kind, modeGrp));
        if (!prog && modeGrp !== 'none') {
            markFastFoldFailed(gl, modeGrp, `${kind} shader compile/link failed`);
            modeGrp = 'none';
            prog = FoldPrograms.getProgram(gl, foldProgramName(kind, 'none'));
        }
        if (!prog) return null;

        if (modeGrp !== 'none' && probeCtx) {
            const ok = verifyFastFoldMode(gl, {
                kind,
                modeGrp,
                prog,
                renderUni: probeCtx.renderUni,
                group: probeCtx.group,
                fastFoldPlan: probeCtx.fastFoldPlan,
                permUni: probeCtx.permUni || null,
                dummyUintTex: getDummyUintTex(),
            });
            if (!ok) {
                modeGrp = 'none';
                prog = FoldPrograms.getProgram(gl, foldProgramName(kind, 'none'));
                if (!prog) return null;
            }
        }
        return { prog, modeGrp, fallback: (rawModeGrp !== 'none' && modeGrp === 'none') };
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

        const rawModeGrp = resolveFoldModeGroup(fastFoldPlan, noFast, sym);
        const acq = acquireFoldProgram('plain', rawModeGrp, {
            renderUni: effRenderUni,
            group,
            fastFoldPlan,
        });
        if (!acq) return null;
        const { prog, fallback } = acq;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, w, h);
        prog.bind();
        prog.setUniforms(navigatorUni);
        prog.setUniforms(effRenderUni);
        prog.setUniforms({ uSphereResetScale: sphReset, uNoFastFold: noFast || fallback });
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
        const rawModeGrp = resolveFoldModeGroup(fastFoldPlan, effNoFast, sym);
        const acq = acquireFoldProgram('perm24', rawModeGrp, {
            renderUni,
            group,
            fastFoldPlan,
            permUni,
        });
        if (!acq) return null;
        const { prog, fallback } = acq;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, w, h);
        prog.bind();
        prog.setUniforms(navigatorUni);
        prog.setUniforms(renderUni);
        prog.setUniforms(permUni);
        if (fallback) {
            prog.setUniforms({ uNoFastFold: true });
        }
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
        const rawModeGrp = resolveFoldModeGroup(fastFoldPlan, effNoFast, sym);
        const acq = acquireFoldProgram('sub', rawModeGrp, null);
        if (!acq) return null;
        const { prog, fallback } = acq;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, w, h);
        prog.bind();
        prog.setUniforms(navigatorUni);
        prog.setUniforms(effRenderUni);
        prog.setUniforms({ uSphereResetScale: sphReset, uNoFastFold: noFast || fallback });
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
