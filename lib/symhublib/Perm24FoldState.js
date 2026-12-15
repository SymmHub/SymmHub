/*
  Perm24FoldState.js — shared CPU/GPU fold-permutation state for the colour symmetry
  renderers (VisualizationColorSym, VisualizationColorTiles, DensityLayers).

  From a group, a reading (useOrbit), and either:
    - generatorPerms: one fold permutation per generator of the maker's group
      (expanded to the sides of a Dirichlet domain via sidePermutations), or
    - sidePerms: already one fold permutation per side of `group`
      (e.g. DensityLayers' layerSidePerms(layers.next)),

  it caches and keeps in sync:
    - mSidePerms       per-side permutations of `group` (with optional lazy inverses)
    - mPermData        packed uPermData (Uint32Array) for permutations24.glsl.mjs
    - mFastPermTex     fast-fold permutation texture (FastFoldPacking.js)
    - mAnchorPerm      view anchor start permutation (ViewAnchor.foldPermutation)
    - mSideNames / mGeneratorNames  for word-based tile/sprite permutations

  prepare() returns the uniform bundle `permUni` passed to FoldBuffer.ensurePerm24()
  and the colour shaders:
    { uPermData, uPermSize, uUseOrbit, uAnchorPerm, uFastPermEnabled, uFastPermData }
*/
import {
    sidePermutations,
    invertPerm,
    buildFastFoldPlan,
    packSidePerms,
    packPerm,
    packFastFoldPerms,
    createFastPermTexture,
    uploadFastPermTexture,
} from './modules.js';

/**
 * Create a reusable perm24 fold-permutation state holder for one colour renderer.
 */
export function createPerm24FoldState() {
    let mSidePerms = [];
    let mInvSidePerms = null;        // computed lazily on getInvSidePerms()
    let mPermData = packSidePerms([]);
    let mSideNames;
    let mGeneratorNames;
    let mSideOf = null;              // { group, perms, isSidePerms, useOrbit }

    let mFastPermTex = null;
    let mFastPermGL = null;
    let mFastPermValid = false;
    let mFastPermOf = null;          // { gl, plan, sidePerms, useOrbit }

    const mAnchorCache = {};
    let mAnchorPerm = packPerm([]);

    /**
     * Eagerly allocate the fast-fold permutation texture for `gl` (optional: prepare()
     * also creates it lazily on first GL frame).
     */
    function init(gl) {
        if (!gl) return;
        if (!mFastPermTex || mFastPermGL !== gl) {
            mFastPermTex = createFastPermTexture(gl);
            mFastPermGL = gl;
            mFastPermOf = null;
            mFastPermValid = false;
        }
    }

    /**
     * Drop cached side-permutation mapping. When `fallbackPerms` is given, it is held
     * as the current sidePerms until the next prepare() (so CPU-only inspection such as
     * describeCopies() before the first render sees up-to-date permutations).
     */
    function invalidate(fallbackPerms) {
        mSideOf = null;
        if (Array.isArray(fallbackPerms)) {
            mSidePerms = fallbackPerms;
            mInvSidePerms = null;
        }
    }

    /**
     * Synchronize side permutations, packed perm data, fast-fold texture, and anchor
     * permutation for one frame, returning the perm24 shader uniform bundle.
     *
     * @param {object} arg
     * @param {WebGL2RenderingContext|null} [arg.gl]
     * @param {object|null} arg.group
     * @param {object|null} [arg.fastFoldPlan]
     * @param {object|null} [arg.anchor]
     * @param {Array<Array<number>>} [arg.generatorPerms]
     * @param {Array<Array<number>>} [arg.sidePerms]
     * @param {number} [arg.permSize]
     * @param {boolean} [arg.useOrbit=false]
     * @returns {{ uPermData: Uint32Array, uPermSize: number, uUseOrbit: boolean,
     *             uAnchorPerm: Uint32Array, uFastPermEnabled: boolean, uFastPermData: WebGLTexture|null }}
     */
    function prepare(arg) {
        const { gl, group, fastFoldPlan, anchor } = arg;
        const useOrbit = !!arg.useOrbit;
        const isSidePerms = Array.isArray(arg.sidePerms);
        const inputPerms = isSidePerms ? arg.sidePerms : (arg.generatorPerms || []);

        if (!mSideOf || mSideOf.group !== group || mSideOf.perms !== inputPerms
            || mSideOf.isSidePerms !== isSidePerms || mSideOf.useOrbit !== useOrbit) {
            mSideOf = { group, perms: inputPerms, isSidePerms, useOrbit };
            mSidePerms = isSidePerms ? inputPerms : sidePermutations(group, inputPerms, useOrbit);
            mInvSidePerms = null;
            mPermData = packSidePerms(mSidePerms);
            mSideNames = group ? group.getGenNames() : undefined;
            mGeneratorNames = (group && group.dirichletSideNames) || mSideNames;
        }

        if (gl) {
            const p = fastFoldPlan || (group ? buildFastFoldPlan(group) : null);
            if (!mFastPermOf || mFastPermOf.gl !== gl || mFastPermOf.plan !== p
                || mFastPermOf.sidePerms !== mSidePerms || mFastPermOf.useOrbit !== useOrbit) {
                mFastPermOf = { gl, plan: p, sidePerms: mSidePerms, useOrbit };
                if (!mFastPermTex || mFastPermGL !== gl) {
                    mFastPermTex = createFastPermTexture(gl);
                    mFastPermGL = gl;
                }
                const packed = packFastFoldPerms(p, mSidePerms, useOrbit);
                mFastPermValid = packed.valid;
                if (packed.valid) uploadFastPermTexture(gl, mFastPermTex, packed);
            }
        } else {
            mFastPermValid = false;
        }

        const ap = anchor ? anchor.foldPermutation(mAnchorCache, mSidePerms, useOrbit) : null;
        mAnchorPerm = packPerm(ap || []);

        const permSize = Number.isFinite(arg.permSize)
            ? arg.permSize
            : (mSidePerms.length ? mSidePerms[0].length : 0);

        return {
            uPermData:        mPermData,
            uPermSize:        permSize,
            uUseOrbit:        useOrbit,
            uAnchorPerm:      mAnchorPerm,
            uFastPermEnabled: mFastPermValid,
            uFastPermData:    mFastPermTex,
        };
    }

    function getInvSidePerms() {
        if (!mInvSidePerms) mInvSidePerms = mSidePerms.map(p => invertPerm(p));
        return mInvSidePerms;
    }

    return {
        init,
        invalidate,
        prepare,
        getSidePerms:      () => mSidePerms,
        getInvSidePerms,
        getPermData:       () => mPermData,
        getAnchorPerm:     () => mAnchorPerm,
        getSideNames:      () => mSideNames,
        getGeneratorNames: () => mGeneratorNames,
        getFastPermValid:  () => mFastPermValid,
        getFastPermTex:    () => mFastPermTex,
    };
}
