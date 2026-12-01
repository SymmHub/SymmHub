/*
  FastFoldPacking.js — GPU texture packing for FastFoldPlan geometry and
  O(1) cycle-decomposition color/subgroup permutations.

  Geometry layout (Float32Array of vec4 texels appended to uGroupData at
  fastOffset = texel(groupOffset + 1).z):
    +0: header   (mode, maxResidualSteps, axisCount, auxOffset)

    FAST_MODE_EUCLIDEAN_2D (1): 5 texels total
      +1: (origin.x, origin.y, d1.x,    d1.y)
      +2: (d2.x,     d2.y,     t1_hi.x, t1_hi.y)
      +3: (t1_lo.x,  t1_lo.y,  t2_hi.x, t2_hi.y)
      +4: (t2_lo.x,  t2_lo.y,  0,       0)

    FAST_MODE_EUCLIDEAN_1D (2): 3 texels total
      +1: (origin.x, origin.y, d1.x,    d1.y)
      +2: (t1_hi.x,  t1_hi.y,  t1_lo.x, t1_lo.y)

    FAST_MODE_SPHERICAL_ELLIPTIC (3) / FAST_MODE_KLEINIAN_CYCLIC (4): 1 + 3*axisCount texels
      for axis i (base = fastOffset + 1 + 3*i):
      +0: (kind,   z2Inf, z1.x, z1.y)
      +1: (z2.x,   z2.y,  ell,  phi)
      +2: (refVal, order, permPowerIdx, 0)

  Permutation layout (Uint32Array uploaded to RGBA32UI usampler2D uFastPermData):
    texel 0: header (validFlag, powerCount, macroOffset, permSize)
    for each power generator p in 0..powerCount-1 (cycOffset = 1 + 4*p):
      +0:    uvec4 elemPack  (cycle elements packed 5 bits each, 6 per uint)
      +1..3: 3 uvec4 meta    (2 slots per uint32, 15 bits each:
                              bits 0..4:   start (0..23)
                              bits 5..9:   pos   (0..23)
                              bits 10..14: len-1 (0..23))
    for each macro transform m (macroOffset + m):
      +m:    uvec4 packed permutation (Phase 2/3)
*/

import {
    FAST_MODE_NONE,
    FAST_MODE_EUCLIDEAN_2D,
    FAST_MODE_EUCLIDEAN_1D,
    FAST_MODE_SPHERICAL_ELLIPTIC,
    FAST_MODE_KLEINIAN_CYCLIC,
    FAST_MODE_HYPERBOLIC_RING,
    FAST_MODE_KLEINIAN_HYBRID,
    AXIS_ELLIPTIC,
    AXIS_LOXODROMIC,
    AXIS_PARABOLIC,
    AXIS_TRANSLATION,
    composePerms,
    foldWordPerm,
    permPower,
    packPerm,
    MAX_COLORS_COUNT,
} from './modules.js';

function splitHiLo(x) {
    const hi = Math.fround(x);
    const lo = Math.fround(x - hi);
    return [hi, lo];
}

/**
 * Pack FastFoldPlan geometry into a Float32Array (multiple of 4 floats) suitable
 * for appending into DataPacking.packGroupToArray(group, fastData).
 * Returns null if plan has FAST_MODE_NONE.
 */
export function packFastFoldFloatData(plan) {
    if (!plan || plan.mode === FAST_MODE_NONE) return null;

    const maxRes = plan.maxResidualSteps || 64;

    if (plan.mode === FAST_MODE_EUCLIDEAN_2D) {
        const { origin, t1, t2, d1, d2 } = plan.lattice;
        const [t1xHi, t1xLo] = splitHiLo(t1[0]);
        const [t1yHi, t1yLo] = splitHiLo(t1[1]);
        const [t2xHi, t2xLo] = splitHiLo(t2[0]);
        const [t2yHi, t2yLo] = splitHiLo(t2[1]);
        return new Float32Array([
            FAST_MODE_EUCLIDEAN_2D, maxRes, 0, 0,
            origin[0], origin[1], d1[0], d1[1],
            d2[0],     d2[1],     t1xHi, t1yHi,
            t1xLo,     t1yLo,     t2xHi, t2yHi,
            t2xLo,     t2yLo,     0,     0,
        ]);
    }

    if (plan.mode === FAST_MODE_EUCLIDEAN_1D) {
        const { origin, t1, d1 } = plan.lattice;
        const [t1xHi, t1xLo] = splitHiLo(t1[0]);
        const [t1yHi, t1yLo] = splitHiLo(t1[1]);
        return new Float32Array([
            FAST_MODE_EUCLIDEAN_1D, maxRes, 0, 0,
            origin[0], origin[1], d1[0], d1[1],
            t1xHi,     t1yHi,     t1xLo, t1yLo,
        ]);
    }

    if (plan.mode === FAST_MODE_SPHERICAL_ELLIPTIC || plan.mode === FAST_MODE_KLEINIAN_CYCLIC) {
        const axes = plan.axes || [];
        if (axes.length === 0) return null;
        const out = new Float32Array(4 * (1 + 3 * axes.length));
        out[0] = plan.mode;
        out[1] = maxRes;
        out[2] = axes.length;
        out[3] = 0;
        for (let i = 0; i < axes.length; i++) {
            const a = axes[i];
            const base = 4 * (1 + 3 * i);
            out[base + 0] = a.kind;
            out[base + 1] = a.z2Inf ? 1 : 0;
            out[base + 2] = a.z1[0];
            out[base + 3] = a.z1[1];
            out[base + 4] = a.z2[0];
            out[base + 5] = a.z2[1];
            out[base + 6] = a.ell;
            out[base + 7] = a.phi;
            out[base + 8] = a.refVal;
            out[base + 9] = a.order || 0;
            out[base + 10] = i; // permPowerIdx
            out[base + 11] = 0;
        }
        return out;
    }

    if (plan.mode === FAST_MODE_HYPERBOLIC_RING) {
        const hyp = plan.hyperbolic;
        if (!hyp) return null;
        const axes = plan.axes || [];
        const K0 = hyp.K0 || 0;
        const K1 = hyp.K1 || 0;
        const relRingOffset = 5 + 3 * axes.length;
        const totalTexels = relRingOffset + 2 * (K0 + K1);
        const out = new Float32Array(4 * totalTexels);

        // +0: header
        out[0] = FAST_MODE_HYPERBOLIC_RING;
        out[1] = maxRes;
        out[2] = axes.length;
        out[3] = relRingOffset;

        // +1, +2: normalizing Mobius N = [[Na, Nb], [Nc, Nd]]
        const M = hyp.N.m;
        out[4]  = M[0][0]; out[5]  = M[0][1]; out[6]  = M[1][0]; out[7]  = M[1][1];
        out[8]  = M[2][0]; out[9]  = M[2][1]; out[10] = M[3][0]; out[11] = M[3][1];

        // +3, +4: ring & disk parameters
        out[12] = K0;
        out[13] = K1;
        out[14] = hyp.rMin2;
        out[15] = hyp.rSwitch2;
        out[16] = hyp.hasRSideIdx;
        out[17] = hyp.isIdentityN ? 1 : 0;
        out[18] = hyp.hasRMacroPermIdx >= 0 ? hyp.hasRMacroPermIdx : 0;
        out[19] = 0;

        // Axes block (3 texels per axis at 5 + 3*i)
        for (let i = 0; i < axes.length; i++) {
            const a = axes[i];
            const base = 4 * (5 + 3 * i);
            if (a.kind === AXIS_TRANSLATION) {
                const [txHi, txLo] = splitHiLo(a.tau[0]);
                const [tyHi, tyLo] = splitHiLo(a.tau[1]);
                out[base + 0]  = AXIS_TRANSLATION;
                out[base + 1]  = 0;
                out[base + 2]  = a.origin[0];
                out[base + 3]  = a.origin[1];
                out[base + 4]  = txHi;
                out[base + 5]  = tyHi;
                out[base + 6]  = txLo;
                out[base + 7]  = tyLo;
                out[base + 8]  = a.d1[0];
                out[base + 9]  = a.d1[1];
                out[base + 10] = i;
                out[base + 11] = 0;
            } else if (a.kind === AXIS_PARABOLIC) {
                out[base + 0]  = AXIS_PARABOLIC;
                out[base + 1]  = 0;
                out[base + 2]  = a.z0[0];
                out[base + 3]  = a.z0[1];
                out[base + 4]  = a.tau[0];
                out[base + 5]  = a.tau[1];
                out[base + 6]  = a.refProj;
                out[base + 7]  = a.invTau2;
                out[base + 8]  = 0;
                out[base + 9]  = 0;
                out[base + 10] = i;
                out[base + 11] = 0;
            } else {
                // AXIS_ELLIPTIC
                out[base + 0]  = a.kind;
                out[base + 1]  = a.z2Inf ? 1 : 0;
                out[base + 2]  = a.z1[0];
                out[base + 3]  = a.z1[1];
                out[base + 4]  = a.z2[0];
                out[base + 5]  = a.z2[1];
                out[base + 6]  = a.ell || 0;
                out[base + 7]  = a.phi;
                out[base + 8]  = a.refVal;
                out[base + 9]  = a.order || 0;
                out[base + 10] = i;
                out[base + 11] = 0;
            }
        }

        // Ring bins (2 texels per bin: ring0 then ring1)
        const writeRing = (bins, startTexel) => {
            for (let j = 0; j < bins.length; j++) {
                const b = bins[j];
                const off = 4 * (startTexel + 2 * j);
                if (b && b.valid) {
                    out[off + 0] = b.q[0];
                    out[off + 1] = b.q[1];
                    out[off + 2] = b.cosPsi;
                    out[off + 3] = b.sinPsi;
                    out[off + 4] = b.oneMinusQ2;
                    out[off + 5] = b.anti ? 1 : 0;
                    out[off + 6] = b.macroPermIdx;
                    out[off + 7] = 0;
                }
            }
        };
        writeRing(hyp.ring0, relRingOffset);
        writeRing(hyp.ring1, relRingOffset + 2 * K0);
        return out;
    }

    if (plan.mode === FAST_MODE_KLEINIAN_HYBRID) {
        const hyb = plan.hybrid;
        if (!hyb) return null;
        const sideCount = hyb.sideMaps.length;
        const triggers = hyb.triggers || [];
        const trigCount = triggers.length;
        const S = hyb.atlasSize;
        const gridTexels = (2 * S * S) >> 2;
        const palCount = hyb.palette.length;

        const sideMobiusRelOff = 4;
        const sideTrigRelOff   = sideMobiusRelOff + 2 * sideCount;
        const trigIdxTexels    = Math.ceil(sideCount / 4);
        const trigDescRelOff   = sideTrigRelOff + trigIdxTexels;
        const atlasGridRelOff  = trigDescRelOff + 3 * trigCount;
        const paletteRelOff    = atlasGridRelOff + gridTexels;
        const totalTexels      = paletteRelOff + 2 * palCount;

        const out = new Float32Array(4 * totalTexels);

        // Bitmask of orientation-reversing (anti) side maps split into two exact 16-bit ints
        let antiLo = 0, antiHi = 0;
        for (let g = 0; g < sideCount; g++) {
            if (hyb.sideMaps[g].anti) {
                if (g < 16) antiLo |= (1 << g);
                else antiHi |= (1 << (g - 16));
            }
        }

        // +0: header
        out[0]  = FAST_MODE_KLEINIAN_HYBRID;
        out[1]  = maxRes;
        out[2]  = sideCount;
        out[3]  = sideMobiusRelOff;
        // +1: atlasParams0
        out[4]  = hyb.c0[0];
        out[5]  = hyb.c0[1];
        out[6]  = hyb.R0;
        out[7]  = atlasGridRelOff;
        // +2: atlasParams1
        out[8]  = S;
        out[9]  = palCount;
        out[10] = paletteRelOff;
        out[11] = sideTrigRelOff;
        // +3: atlasParams2
        out[12] = antiLo;
        out[13] = antiHi;
        out[14] = trigCount;
        out[15] = trigDescRelOff;

        // 1. Direct 2x2 Mobius side pairings (2 texels per side)
        for (let g = 0; g < sideCount; g++) {
            const M = hyb.sideMaps[g].m;
            const o = 4 * (sideMobiusRelOff + 2 * g);
            out[o + 0] = M[0][0]; out[o + 1] = M[0][1];
            out[o + 2] = M[1][0]; out[o + 3] = M[1][1];
            out[o + 4] = M[2][0]; out[o + 5] = M[2][1];
            out[o + 6] = M[3][0]; out[o + 7] = M[3][1];
        }

        // 2. Side trigger index table (-1 or 0..trigCount-1), 4 sides per vec4
        for (let g = 0; g < sideCount; g++) {
            out[4 * sideTrigRelOff + g] = hyb.sideTrigIdx[g];
        }
        // Pad remaining slots of last vec4 with -1
        for (let g = sideCount; g < trigIdxTexels * 4; g++) {
            out[4 * sideTrigRelOff + g] = -1;
        }

        // 3. Trigger descriptors (3 texels per trigger)
        for (let t = 0; t < trigCount; t++) {
            const tr = triggers[t];
            const o = 4 * (trigDescRelOff + 3 * t);
            if (tr.kind === AXIS_TRANSLATION) {
                const [txHi, txLo] = splitHiLo(tr.tau[0]);
                const [tyHi, tyLo] = splitHiLo(tr.tau[1]);
                out[o + 0]  = AXIS_TRANSLATION;
                out[o + 1]  = 0;
                out[o + 2]  = tr.d1[0];
                out[o + 3]  = tr.d1[1];
                out[o + 4]  = txHi;
                out[o + 5]  = tyHi;
                out[o + 6]  = txLo;
                out[o + 7]  = tyLo;
                out[o + 8]  = tr.projMin;
                out[o + 9]  = 0;
                out[o + 10] = t;
                out[o + 11] = 0;
            } else if (tr.kind === AXIS_PARABOLIC) {
                out[o + 0]  = AXIS_PARABOLIC;
                out[o + 1]  = 0;
                out[o + 2]  = tr.z0[0];
                out[o + 3]  = tr.z0[1];
                out[o + 4]  = tr.tau[0];
                out[o + 5]  = tr.tau[1];
                out[o + 6]  = tr.mScaled[0];
                out[o + 7]  = tr.mScaled[1];
                out[o + 8]  = tr.cScaled;
                out[o + 9]  = 0;
                out[o + 10] = t;
                out[o + 11] = 0;
            } else if (tr.kind === AXIS_LOXODROMIC) {
                out[o + 0]  = AXIS_LOXODROMIC;
                out[o + 1]  = tr.z2Inf ? 1 : 0;
                out[o + 2]  = tr.z1[0];
                out[o + 3]  = tr.z1[1];
                out[o + 4]  = tr.z2[0];
                out[o + 5]  = tr.z2[1];
                out[o + 6]  = tr.ell;
                out[o + 7]  = tr.phi;
                out[o + 8]  = tr.Lmin;
                out[o + 9]  = 0;
                out[o + 10] = t;
                out[o + 11] = 0;
            }
        }

        // 4. 32x32x2 Atlas Grid (4 cell values per vec4)
        const gridBase = 4 * atlasGridRelOff;
        for (let i = 0; i < hyb.grid.length; i++) {
            out[gridBase + i] = hyb.grid[i];
        }

        // 5. Atlas Palette (2 texels per entry)
        for (let p = 0; p < palCount; p++) {
            const M = hyb.palette[p].M.m;
            const o = 4 * (paletteRelOff + 2 * p);
            out[o + 0] = M[0][0]; out[o + 1] = M[0][1];
            out[o + 2] = M[1][0]; out[o + 3] = M[1][1];
            out[o + 4] = M[2][0]; out[o + 5] = M[2][1];
            out[o + 6] = M[3][0]; out[o + 7] = M[3][1];
        }

        return out;
    }

    return null;
}

// ── Cycle-decomposition permutation packing (RGBA32UI) ───────────────────────

function isValidBijection(perm, n) {
    if (!Array.isArray(perm) || perm.length !== n) return false;
    const seen = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        const v = perm[i];
        if (!Number.isInteger(v) || v < 0 || v >= n || seen[v]) return false;
        seen[v] = 1;
    }
    return true;
}

function permsEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

function isIdentityPerm(p) {
    for (let i = 0; i < p.length; i++) if (p[i] !== i) return false;
    return true;
}

/**
 * Pack one permutation (length <= MAX_COLORS_COUNT = 24) into 4 uvec4s (16 uint32s)
 * representing its disjoint cycle decomposition for O(1) P^k evaluation on GPU.
 */
export function packPermCycle(perm) {
    const n = Math.min(perm.length, MAX_COLORS_COUNT);
    const elem = new Array(MAX_COLORS_COUNT);
    for (let i = 0; i < MAX_COLORS_COUNT; i++) elem[i] = i;

    const start = new Uint8Array(MAX_COLORS_COUNT);
    const pos   = new Uint8Array(MAX_COLORS_COUNT);
    const len   = new Uint8Array(MAX_COLORS_COUNT);
    for (let i = 0; i < MAX_COLORS_COUNT; i++) {
        start[i] = i;
        pos[i] = 0;
        len[i] = 1;
    }

    const visited = new Uint8Array(n);
    let cursor = 0;
    for (let i = 0; i < n; i++) {
        if (visited[i]) continue;
        const cycStart = cursor;
        let cur = i;
        let cycLen = 0;
        while (!visited[cur]) {
            visited[cur] = 1;
            elem[cursor] = cur;
            start[cur] = cycStart;
            pos[cur] = cycLen;
            cursor++;
            cycLen++;
            cur = perm[cur];
        }
        for (let k = 0; k < cycLen; k++) {
            len[elem[cycStart + k]] = cycLen;
        }
    }

    const out = new Uint32Array(16);
    out.set(packPerm(elem), 0);

    // Pack (start, pos, len - 1) as 15 bits per slot, 2 slots per uint32
    for (let i = 0; i < MAX_COLORS_COUNT; i++) {
        const p15 = ((start[i] & 31) | ((pos[i] & 31) << 5) | (((len[i] - 1) & 31) << 10)) >>> 0;
        const wordIdx = i >> 1;      // 0..11
        const shift   = (i & 1) * 15;
        out[4 + wordIdx] = (out[4 + wordIdx] | (p15 << shift)) >>> 0;
    }
    return out;
}

/**
 * JS mirror of the GLSL cycle-decomposition evaluator (for exact unit tests).
 */
export function evalPackedPermCycle(packed16, i, k) {
    const wordIdx = i >> 1;
    const shift   = (i & 1) * 15;
    const p15     = (packed16[4 + wordIdx] >>> shift) & 0x7FFF;
    const start   = p15 & 31;
    const pos     = (p15 >>> 5) & 31;
    const len     = ((p15 >>> 10) & 31) + 1;
    if (len <= 1) return i;
    let rem = k % len;
    if (rem < 0) rem += len;
    let np = pos + rem;
    if (np >= len) np -= len;
    const elemIdx = start + np;
    const comp = Math.floor(elemIdx / 6);
    const esh  = (elemIdx % 6) * 5;
    return (packed16[comp] >>> esh) & 0x1F;
}

/**
 * Validate and pack color permutations for a FastFoldPlan into a Uint32Array
 * for upload to an RGBA32UI usampler2D (uFastPermData).
 *
 * Returns { valid: boolean, data: Uint32Array, width: number }.
 */
export function packFastFoldPerms(plan, sidePerms, useOrbit) {
    const empty = { valid: false, data: new Uint32Array(4), width: 1 };
    if (!plan || plan.mode === FAST_MODE_NONE) return empty;

    const permSize = (sidePerms && sidePerms.length > 0 && sidePerms[0]) ? sidePerms[0].length : 0;
    if (permSize <= 1) {
        // No nontrivial color permutation needed; geometry fast-fold still valid
        const data = new Uint32Array(4);
        data[0] = 1;
        data[3] = permSize;
        return { valid: true, data, width: 1 };
    }
    if (permSize > MAX_COLORS_COUNT) return empty;

    const powerWords = plan.powerWords || [];
    const powerPerms = [];
    for (const word of powerWords) {
        const P = foldWordPerm(word, sidePerms, useOrbit);
        if (!isValidBijection(P, permSize)) return empty;
        powerPerms.push(P);
    }

    // Verify commutativity pairs (protects against hand-typed non-homomorphic permutations)
    for (const [a, b] of (plan.commutePairs || [])) {
        const ab = composePerms(powerPerms[a], powerPerms[b]);
        const ba = composePerms(powerPerms[b], powerPerms[a]);
        if (!permsEqual(ab, ba)) return empty;
    }

    // Verify elliptic order consistency: E^n = id geometrically => P_E^n must be identity
    for (let i = 0; i < (plan.axes || []).length; i++) {
        const ax = plan.axes[i];
        if (ax && ax.kind === AXIS_ELLIPTIC && ax.order >= 3) {
            if (!isIdentityPerm(permPower(powerPerms[i], ax.order))) return empty;
        }
    }

    // Verify geometric relators & equivalent path pairs (guards hand-typed non-homomorphic perms)
    for (const rw of (plan.relatorWords || [])) {
        if (!isIdentityPerm(foldWordPerm(rw, sidePerms, useOrbit))) return empty;
    }
    for (const [wA, wB] of (plan.equivWordPairs || [])) {
        if (!permsEqual(foldWordPerm(wA, sidePerms, useOrbit), foldWordPerm(wB, sidePerms, useOrbit))) {
            return empty;
        }
    }

    const macroWords = plan.macroWords || [];
    const macroPerms = new Array(macroWords.length);
    for (let i = 0; i < macroWords.length; i++) {
        const P = foldWordPerm(macroWords[i], sidePerms, useOrbit);
        if (!isValidBijection(P, permSize)) return empty;
        macroPerms[i] = P;
    }

    const macroOffset = 1 + 4 * powerPerms.length;
    const width = macroOffset + macroPerms.length;
    const data = new Uint32Array(width * 4);
    data[0] = 1; // validFlag
    data[1] = powerPerms.length;
    data[2] = macroOffset;
    data[3] = permSize;

    for (let i = 0; i < powerPerms.length; i++) {
        data.set(packPermCycle(powerPerms[i]), 4 * (1 + 4 * i));
    }
    for (let i = 0; i < macroPerms.length; i++) {
        data.set(packPerm(macroPerms[i]), 4 * (macroOffset + i));
    }
    return { valid: true, data, width };
}

/**
 * Validate and pack subgroup coset-class transitions (`next[cls][side]`) for
 * overlay_subgroup (`subFold`) using the exact same RGBA32UI cycle layout.
 */
export function packSubgroupFastPerms(plan, subNext) {
    const empty = { valid: false, data: new Uint32Array(4), width: 1 };
    if (!plan || plan.mode === FAST_MODE_NONE || !subNext || subNext.length === 0) return empty;
    const n = subNext.length;
    if (n > MAX_COLORS_COUNT) return empty;

    const evalSubWord = (word) => {
        const P = new Array(n);
        for (let c = 0; c < n; c++) {
            let x = c;
            for (const g of word) {
                if (subNext[x] && subNext[x][g] !== undefined) x = subNext[x][g];
            }
            P[c] = x;
        }
        return P;
    };

    const powerWords = plan.powerWords || [];
    const powerPerms = [];
    for (const word of powerWords) {
        const P = evalSubWord(word);
        if (!isValidBijection(P, n)) return empty;
        powerPerms.push(P);
    }

    for (const [a, b] of (plan.commutePairs || [])) {
        if (!permsEqual(composePerms(powerPerms[a], powerPerms[b]), composePerms(powerPerms[b], powerPerms[a]))) {
            return empty;
        }
    }
    for (let i = 0; i < (plan.axes || []).length; i++) {
        const ax = plan.axes[i];
        if (ax && ax.kind === AXIS_ELLIPTIC && ax.order >= 3) {
            if (!isIdentityPerm(permPower(powerPerms[i], ax.order))) return empty;
        }
    }
    for (const rw of (plan.relatorWords || [])) {
        if (!isIdentityPerm(evalSubWord(rw))) return empty;
    }
    for (const [wA, wB] of (plan.equivWordPairs || [])) {
        if (!permsEqual(evalSubWord(wA), evalSubWord(wB))) return empty;
    }

    const macroWords = plan.macroWords || [];
    const macroPerms = new Array(macroWords.length);
    for (let i = 0; i < macroWords.length; i++) {
        const P = evalSubWord(macroWords[i]);
        if (!isValidBijection(P, n)) return empty;
        macroPerms[i] = P;
    }

    const macroOffset = 1 + 4 * powerPerms.length;
    const width = macroOffset + macroPerms.length;
    const data = new Uint32Array(width * 4);
    data[0] = 1;
    data[1] = powerPerms.length;
    data[2] = macroOffset;
    data[3] = n;
    for (let i = 0; i < powerPerms.length; i++) {
        data.set(packPermCycle(powerPerms[i]), 4 * (1 + 4 * i));
    }
    for (let i = 0; i < macroPerms.length; i++) {
        data.set(packPerm(macroPerms[i]), 4 * (macroOffset + i));
    }
    return { valid: true, data, width };
}

/**
 * Create a 1D RGBA32UI texture for uFastPermData / uFastSubPermData.
 */
export function createFastPermTexture(gl) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, 1, 1, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, new Uint32Array(4));
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
}

/**
 * Upload packed permutation data ({ data, width }) to an RGBA32UI texture.
 */
export function uploadFastPermTexture(gl, tex, packed) {
    const width = (packed && packed.width > 0) ? packed.width : 1;
    const data  = (packed && packed.data) ? packed.data : new Uint32Array(4);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, width, 1, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, data);
    gl.bindTexture(gl.TEXTURE_2D, null);
}

// Compile-time shader specialization groups matching FF_MODE_GROUP in fastFold.glsl.mjs
export const FAST_FOLD_GROUPS = ['none', 'euc', 'sph', 'hyp', 'hyb'];

export const FAST_FOLD_GROUP_ID = {
    none: 0,
    euc:  1,
    sph:  2,
    hyp:  3,
    hyb:  4,
};

/**
 * Map a FastFoldPlan (or numeric FAST_MODE_*) to its shader specialization group name.
 */
export function fastFoldModeGroup(plan) {
    const mode = (plan && typeof plan === 'object') ? plan.mode : (plan | 0);
    if (mode === FAST_MODE_EUCLIDEAN_2D || mode === FAST_MODE_EUCLIDEAN_1D) return 'euc';
    if (mode === FAST_MODE_SPHERICAL_ELLIPTIC || mode === FAST_MODE_KLEINIAN_CYCLIC) return 'sph';
    if (mode === FAST_MODE_HYPERBOLIC_RING) return 'hyp';
    if (mode === FAST_MODE_KLEINIAN_HYBRID) return 'hyb';
    return 'none';
}
