import {
    AttPrograms,
    qrand2,
    iPoint,
    FAST_MODE_NONE,
    buildFastFoldPlan,
    fastFoldPoint,
    PointShapes,
    ColoringTypes,
    layerUniforms,
    crownReach,
    foldWordPerm,
    makeSmoothBuffer,
    smoothPoint,
    smoothCellPoint,
    copyWord,
} from './modules.js';

const MYNAME = 'IteratorCPU';
const DEBUG = false;

function computePointColorValue(coloringTypeIdx, x0, y0, x1, y1) {
    switch (coloringTypeIdx) {
        case 1:  return Math.atan2(y1 - y0, x1 - x0) / Math.PI + 1.0;
        case 2:  return Math.atan2(y1 - x0, x1 - y0) / Math.PI + 1.0;
        case 3:  return Math.hypot(x1 - x0, y1 - y0);
        default: return Math.atan2(y0, x0) / Math.PI + 1.0;
    }
}

/**
 * One step of the CPU iterator over a batch of points: the map, then, with the fold on, the
 * fold into the fundamental domain F of the group.
 *
 *   arg = {
 *     attractor        cpuIteratePoint(p0, p1)
 *     group            the simulation's group (the box's coordinates), null without symmetry
 *     symmetry         { enabled, maxIter }
 *     colorSym         AttractorColorSym's state, null for the plain fold
 *     bufTrans         { transScale, transCenter }: attractor -> group coordinates
 *     coloringTypeIdx
 *     array            Float64Array, 4 numbers a point: x, y, the colour value, w
 *     classes          Uint8Array, the class of each point (with colour on)
 *     perms            Uint8Array, n a point: the class the fold walks to from each class
 *                      (by orbits, plan 17: the rows of the cells), or null
 *     counters         Uint8Array, k a point: the classes the last folds walked (the last
 *                      k folds, plan 18, colorSym.lastFolds = k > 1), or null
 *     step             the steps since the restart, t (the counters' slots)
 *     activeLen        the numbers of array to step (default all)
 *     plan             the fold plan (default buildFastFoldPlan(group))
 *     smooth           the smoothing's plan (grouplib makeSmoothPlan), null for the plain map
 *     smoothBuf        its buffer (makeSmoothBuffer; default a new one)
 *     random           () -> [0, 1) for the smoothing 'random' (default Math.random)
 *   }
 *
 * With colour on (docs/symchaos_color_symmetry_plan.md) the fold is on, it reads the class of
 * the tile of the subgroup the point came from (fastFoldPoint with the class table), and w and
 * classes hold it; without colour w is the point's number. With the rule 'subgroup domain' a
 * point of class c is first moved into the c-th tile of the subgroup's domain, z = T_c(x),
 * and the map applies to z. With the last k folds the counter t mod k starts from F (class
 * 0), every counter walks the fold, and the class is the counter (t+1) mod k, which has
 * walked the folds of the last k steps (the GPU's foldCounters).
 *
 * With the smoothing on (docs/symchaos_smooth_attractor_plan.md), while the points are folded,
 * a point of F near a paired side is mapped by the mix of the map at its copies near F
 * (grouplib SmoothCopies.js), in the group's coordinates. With 'random' the step first moves
 * the point to the copy it draws: the classes walk the sides crossed to it before the fold's.
 * By the rule 'subgroup domain' the copies are the subgroup's, near its domain
 * (smoothCellPoint): the point of class c at T_c x, its copies at T_{c_k} y_k; random moves
 * to the copy drawn, and the class is the fold's alone. Returns the mean colour value.
 */
export function iterateCpuBatch(arg) {
    const { attractor, group, symmetry, bufTrans, coloringTypeIdx, array } = arg;
    const classes = arg.classes || null;
    const activeLen = Number.isFinite(arg.activeLen) ? arg.activeLen : array.length;
    let avgDist = 0;
    const pnt0 = { x: 0, y: 0 };
    const pnt1 = { x: 0, y: 0 };
    const len = Math.min(array.length, activeLen);

    // colour on folds, whatever the fold switch says
    const cs = (arg.colorSym && group && classes) ? arg.colorSym : null;
    // by orbits the fold carries the permutation of the classes too: perm[c], the walk from c
    const perms = (cs && cs.orbits && cs.sidePerms && arg.perms) ? arg.perms : null;
    const permN = perms ? cs.n : 0;
    // the last k folds: the walk of the fold moves the k counters of a point
    const counters = (cs && !perms && cs.lastFolds > 1 && cs.sidePerms && arg.counters) ? arg.counters : null;
    const lastFolds = counters ? cs.lastFolds : 0;
    const step = Number.isFinite(arg.step) ? Math.max(0, Math.floor(arg.step)) : 0;
    const resetSlot = counters ? step % lastFolds : 0;
    const readSlot = counters ? (step + 1) % lastFolds : 0;

    // Hoist symmetry fold plan & complex affine coefficients outside the hot per-point loop
    const doFold = !!((symmetry.enabled || cs) && group);
    let foldPlan = null;
    let useFastFold = false;
    let foldOpt = null;
    let maxIter = symmetry.maxIter;
    let sr = 1, si = 0, cr = 0, ci = 0, invScaleSq = 1;
    const pb = [0, 0];
    if (doFold) {
        const { transScale, transCenter } = bufTrans;
        sr = transScale[0];
        si = transScale[1];
        cr = transCenter[0];
        ci = transCenter[1];
        const denom = sr * sr + si * si;
        invScaleSq = denom > 0 ? (1.0 / denom) : 1.0;
        foldPlan = arg.plan || buildFastFoldPlan(group);
        useFastFold = !!(foldPlan && foldPlan.mode !== FAST_MODE_NONE);
        if (cs) {
            // the fold with the class: fastFoldPoint folds with or without a fast plan
            foldOpt = { plan: foldPlan, subNext: cs.next, maxResidualSteps: maxIter };
            if (perms || counters) {
                foldOpt.sidePerms = cs.sidePerms;
                foldOpt.useOrbit  = true;
            }
        } else if (useFastFold) {
            foldOpt = { plan: foldPlan, maxResidualSteps: maxIter };
        }
    }
    const cells = (cs && cs.moveToCell) ? cs.cells : null;

    // the smoothing: a plan with paired sides, the points folded; by the second colour rule
    // over the subgroup's copies (the class and the moved point of each point in cellArg)
    const sp = arg.smooth;
    const smooth = (doFold && sp && !sp.problem && sp.paired > 0) ? sp : null;
    const sbuf = smooth ? (arg.smoothBuf || makeSmoothBuffer()) : null;
    const cellArg = (smooth && cells) ? { cls: 0, next: cs.next, cells, zx: 0, zy: 0 } : null;
    let sx = 0, sy = 0;   // the point before the second rule's move, in the group's coordinates
    const random = arg.random || Math.random;
    const sOut = [0, 0];
    const q0 = { x: 0, y: 0 };
    const q1 = { x: 0, y: 0 };
    // the point's own place in the group's coordinates: its map is the map of pnt0 into pnt1,
    // so that a step that mixes nothing is today's step, number for number
    let gx0 = NaN, gy0 = NaN;
    // the map in the group's coordinates, z -> A f(A^-1 z)
    const mapG = smooth ? (gx, gy, res) => {
        let q = q1;
        if (gx === gx0 && gy === gy0) {
            attractor.cpuIteratePoint(pnt0, pnt1);
            q = pnt1;
        } else {
            const dx = gx - cr;
            const dy = gy - ci;
            q0.x = (dx * sr + dy * si) * invScaleSq;
            q0.y = (dy * sr - dx * si) * invScaleSq;
            attractor.cpuIteratePoint(q0, q1);
        }
        res[0] = sr * q.x - si * q.y + cr;
        res[1] = sr * q.y + si * q.x + ci;
    } : null;

    for (let i = 0; i < len; i += 4) {
        pnt0.x = array[i];
        pnt0.y = array[i + 1];
        if (cells) {
            const c = classes[i >> 2];
            if (cellArg) {
                cellArg.cls = c;
                sx = sr * pnt0.x - si * pnt0.y + cr;
                sy = sr * pnt0.y + si * pnt0.x + ci;
            }
            if (c > 0) {
                // the second rule: z = T_c(x), in the group's coordinates (T_0 is the identity)
                const bx = sr * pnt0.x - si * pnt0.y + cr;
                const by = sr * pnt0.y + si * pnt0.x + ci;
                const z = cells[c].transform(iPoint([bx, by, 0, 0])).v;
                const dx = z[0] - cr;
                const dy = z[1] - ci;
                pnt0.x = (dx * sr + dy * si) * invScaleSq;
                pnt0.y = (dy * sr - dx * si) * invScaleSq;
            }
        }
        let x1, y1;
        // random: the sides crossed to the copy the step was taken from (none: the point)
        let copied = null;
        if (smooth) {
            gx0 = sr * pnt0.x - si * pnt0.y + cr;
            gy0 = sr * pnt0.y + si * pnt0.x + ci;
            let n;
            if (cellArg) {
                // the subgroup's copies: x before the move, the map's own z = pnt0
                cellArg.zx = gx0;
                cellArg.zy = gy0;
                n = smoothCellPoint(smooth, sbuf, sx, sy, cellArg, mapG, sOut, random);
            } else {
                n = smoothPoint(smooth, sbuf, gx0, gy0, mapG, sOut, random);
            }
            if (n <= 1 || sbuf.chosen === 0) {
                // nothing mixed, or random took the point itself: the map of pnt0
                x1 = pnt1.x;
                y1 = pnt1.y;
            } else {
                // random from a copy walks its sides (by the second rule the class is the fold's alone)
                if (sbuf.chosen > 0 && !cellArg) copied = copyWord(sbuf, sbuf.chosen);
                const dx = sOut[0] - cr;
                const dy = sOut[1] - ci;
                x1 = (dx * sr + dy * si) * invScaleSq;
                y1 = (dy * sr - dx * si) * invScaleSq;
            }
        } else {
            attractor.cpuIteratePoint(pnt0, pnt1);
            x1 = pnt1.x;
            y1 = pnt1.y;
        }
        let cls = 0;
        if (doFold) {
            pb[0] = sr * x1 - si * y1 + cr;
            pb[1] = sr * y1 + si * x1 + ci;
            let folded;
            if (cs) {
                // after a step from a copy the walk starts with the sides crossed to it (D5)
                const opt = copied ? {
                    ...foldOpt,
                    initClass: walkClasses(cs.next, copied),
                    initPerm:  foldOpt.sidePerms ? foldWordPerm(copied, foldOpt.sidePerms, foldOpt.useOrbit) : null,
                } : foldOpt;
                const res = fastFoldPoint(group, pb, opt);
                folded = res.p;
                cls = res.cls;
                if (perms && res.perm) perms.set(res.perm, (i >> 2) * permN);
                if (counters && res.perm) {
                    const o = (i >> 2) * lastFolds;
                    counters[o + resetSlot] = 0;
                    for (let j = 0; j < lastFolds; j++) counters[o + j] = res.perm[counters[o + j]];
                    cls = counters[o + readSlot];
                }
            } else if (useFastFold) {
                folded = fastFoldPoint(group, pb, foldOpt).p;
            } else {
                folded = group.toFundDomain({ pnt: iPoint(pb), maxIterations: maxIter }).pnt.v;
            }
            const dx = folded[0] - cr;
            const dy = folded[1] - ci;
            x1 = (dx * sr + dy * si) * invScaleSq;
            y1 = (dy * sr - dx * si) * invScaleSq;
        }
        const val = computePointColorValue(coloringTypeIdx, pnt0.x, pnt0.y, x1, y1);
        avgDist += val;
        array[i]     = x1;
        array[i + 1] = y1;
        array[i + 2] = val;
        if (cs) {
            classes[i >> 2] = cls;
            array[i + 3] = cls;
        } else {
            array[i + 3] = i >> 2;
        }
    }
    return avgDist / Math.max(1, len / 4);
}

/** the class a walk of the sides in word ends in from F (class 0), by the class table next[class][side] */
function walkClasses(next, word) {
    let c = 0;
    if (!next) return c;
    for (const side of word) c = next[c][side];
    return c;
}

// the grid of the plain histogram, when the engine gives none
const ONE_CELL = { n: 1, cols: 1, rows: 1, cell: 1, pitch: 1 };

export function IteratorCPU() {

    let mGL = null;
    let mIterParams = null;
    const iterArrayType = Float64Array;

    const mCpuConfig = {
        accumulator:        'accumulator',
        iterationsArray:    null,
        float32Array:       null,
        classArray:         null,    // the class of each point, with colour on (AttractorColorSym.js)
        permArray:          null,    // by orbits: n classes a point, the walk from each class
        counterArray:       null,    // the last k folds: k classes a point, for k > 1
        step:               0,       // the steps since the restart (the counter a step starts)
        crownArray:         null,    // the crown's copies (AttractorCrown.js), 4 numbers each
        crownSource:        null,    // the point each copy is of
        crownElement:       null,    // the element each copy is by
        smoothBuf:          makeSmoothBuffer(),   // the copies of a point (the smoothing)
        posBuffer:          null,
        posLoc:             null,
        pointsPerIteration: 0,
        needRestart:        true,
    };

    function init(gl) {
        if (DEBUG) console.log(`${MYNAME}.init()`);
        mGL = gl;
        mCpuConfig.posBuffer = gl.createBuffer();
        const prg = AttPrograms.getProgram(gl, mCpuConfig.accumulator);
        mCpuConfig.posLoc = gl.getAttribLocation(prg.program, 'a_position');
    }

    function cpuInitArrays() {
        if (mIterParams && mCpuConfig.iterationsArray) {
            if (mCpuConfig.iterationsArray.length !== mIterParams.iterations.batchSize * 4) {
                const asize = 4 * mIterParams.iterations.batchSize;
                mCpuConfig.iterationsArray = new iterArrayType(asize);
                mCpuConfig.float32Array = new Float32Array(asize);
            }
        } else {
            const asize = mIterParams ? 4 * mIterParams.iterations.batchSize : 4;
            mCpuConfig.iterationsArray = new iterArrayType(asize);
            mCpuConfig.float32Array = new Float32Array(asize);
        }
        const count = mCpuConfig.iterationsArray.length >> 2;
        if (!mCpuConfig.classArray || mCpuConfig.classArray.length !== count) {
            mCpuConfig.classArray = new Uint8Array(count);
        }
    }

    function restart(iterParams) {
        if (DEBUG) console.log(`${MYNAME}.restart() `, iterParams);
        mIterParams = iterParams;
        cpuInitArrays();
        initRandomPoints(mCpuConfig.iterationsArray);
        // a fresh point is in F, of class 0 (with colour on the fourth number is the class)
        mCpuConfig.classArray.fill(0);
        if (iterParams.colorSym) {
            const a = mCpuConfig.iterationsArray;
            for (let j = 3; j < a.length; j += 4) a[j] = 0;
        }
        // by orbits: a fresh point walks from each class to itself
        const cs = iterParams.colorSym;
        if (cs && cs.orbits) {
            const n = cs.n;
            const count = mCpuConfig.classArray.length;
            if (!mCpuConfig.permArray || mCpuConfig.permArray.length !== count * n) {
                mCpuConfig.permArray = new Uint8Array(count * n);
            }
            const p = mCpuConfig.permArray;
            for (let j = 0; j < count; j++) {
                for (let c = 0; c < n; c++) p[j * n + c] = c;
            }
        } else {
            mCpuConfig.permArray = null;
        }
        // the last k folds: every counter from F (class 0), the steps from 0
        const k = (cs && iterParams.group && cs.lastFolds > 1) ? cs.lastFolds : 0;
        if (k) {
            const size = mCpuConfig.classArray.length * k;
            if (!mCpuConfig.counterArray || mCpuConfig.counterArray.length !== size) {
                mCpuConfig.counterArray = new Uint8Array(size);
            } else {
                mCpuConfig.counterArray.fill(0);
            }
        } else {
            mCpuConfig.counterArray = null;
        }
        mCpuConfig.step = 0;
        mCpuConfig.needRestart = true;
    }

    function iterate(attractor, group, symmetry, coloringTypeIdx, array, activeLen = array.length) {
        mIterParams.iterations.avgDist = iterateCpuBatch({
            attractor,
            group,
            symmetry,
            colorSym:  mIterParams.colorSym || null,
            bufTrans:  mIterParams.bufTrans,
            coloringTypeIdx,
            array,
            classes:   mCpuConfig.classArray,
            perms:     mCpuConfig.permArray,
            counters:  mCpuConfig.counterArray,
            step:      mCpuConfig.step,
            activeLen,
            smooth:    mIterParams.smooth || null,
            smoothBuf: mCpuConfig.smoothBuf,
        });
        mCpuConfig.step++;
    }

    function syncHistogramBuffers(histogram) {
        const gl = mGL;
        histogram.swap();
        const copyProg = AttPrograms.getProgram(gl, 'gpuCopy');
        copyProg.bind();
        copyProg.setUniforms({ uSrc: histogram.read });
        gl.viewport(0, 0, histogram.width, histogram.height);
        gl.disable(gl.BLEND);
        copyProg.blit(histogram.write);
    }

    function updateHistogram(opt = {}) {
        const config = mCpuConfig;
        const { histogram, attractor, iterations, coloring, bufTrans, symmetry, group } = mIterParams;
        const { pointSize, coloringType, colorSpeed, colorPhase, colorSign, jitter, pointsAA, pointShape } = coloring;
        const { iterPerFrame, startCount, batchSize, accumulate, accumThreshold } = iterations;
        const { transScale, transCenter } = bufTrans;
        const coloringTypeIdx = ColoringTypes.getIndex(coloringType);

        const accUni = {
            uUseGpu:          false,
            uColorSpeed:      colorSpeed,
            uColorPhase:      colorPhase,
            uPointSize:       pointSize,
            uColorSign:       colorSign,
            uJitter:          jitter,
            uUsePointsAA:     !!pointsAA,
            uPointShape:      PointShapes.getIndex(pointShape),
            uTransScale:      transScale,
            uTransCenter:     transCenter,
            uHistThreshold:   accumThreshold,
            uPixelSizeFactor: (pointSize > 1.0) ? (1.0 / (pointSize * pointSize)) : 1.0,
            // the cells of the classes (colour symmetry); one cell is the plain histogram
            ...layerUniforms(mIterParams.layers || ONE_CELL),
        };

        let batchesDone = 0;
        let dirty = false;

        if (config.needRestart) {
            config.needRestart = false;
            config.pointsPerIteration = 0;

            // Fast interactive drag preview on CPU: iterate a compact Float64 subset with
            // lighter warmup so dragging stays 60 FPS and never triggers resolution drops.
            if (opt.preview) {
                const previewBatch = Math.min(batchSize, 4096);
                const previewLen = previewBatch * 4;
                const previewWarmup = Math.min(startCount, 6);
                for (let k = 0; k < previewWarmup; k++) {
                    iterate(attractor, group, symmetry, coloringTypeIdx, config.iterationsArray, previewLen);
                }
                appendPointToHistogram(histogram, false, previewBatch, accUni);
                config.pointsPerIteration = previewBatch;
                syncHistogramBuffers(histogram);
                return 0;
            }

            for (let k = 0; k < startCount; k++) {
                iterate(attractor, group, symmetry, coloringTypeIdx, config.iterationsArray);
            }

            appendPointToHistogram(histogram, accumulate, batchSize, accUni);
            config.pointsPerIteration = batchSize;
            dirty = true;
        }

        const requestedSteps = opt.singleStep
            ? 1
            : (Number.isFinite(opt.stepsOverride) ? Math.max(1, opt.stepsOverride | 0) : Math.max(1, iterPerFrame | 0));

        for (let k = 0; k < requestedSteps; k++) {
            if (!opt.singleStep && iterations.batchCount >= iterations.maxBatchCount) {
                break;
            }
            iterate(attractor, group, symmetry, coloringTypeIdx, config.iterationsArray);
            appendPointToHistogram(histogram, accumulate, batchSize, accUni);
            iterations.batchCount++;
            batchesDone++;
            dirty = true;
        }

        // Sync histogram.read <-> histogram.write once per frame instead of once per batch
        if (dirty) {
            syncHistogramBuffers(histogram);
        }

        return batchesDone;
    }

    function appendPointToHistogram(histogram, accumulate, batchSize, accUni) {
        const gl = mGL;
        prepareFloat32Array(batchSize);
        const cpuAcc = AttPrograms.getProgram(gl, mCpuConfig.accumulator);
        cpuAcc.bind();
        cpuAcc.setUniforms(accUni);
        gl.bindBuffer(gl.ARRAY_BUFFER, mCpuConfig.posBuffer);
        const view = (batchSize * 4 < mCpuConfig.float32Array.length)
            ? mCpuConfig.float32Array.subarray(0, batchSize * 4)
            : mCpuConfig.float32Array;
        // the points counted once (by orbits each is drawn once a row)
        if (accumulate) {
            mCpuConfig.pointsPerIteration += batchSize;
        } else {
            mCpuConfig.pointsPerIteration = batchSize;
        }
        // by orbits (plan 17): row r of the n x n cells takes the walk from τ(r), w its cell
        const cs = mIterParams.colorSym || null;
        const perms = (cs && cs.orbits) ? mCpuConfig.permArray : null;
        const rows = perms ? cs.n : 1;
        const count = Math.min(batchSize, view.length >> 2);
        // the crown's copies of the points near F's boundary, all of them (the GPU draws one)
        const crownCount = collectCrownCopies(view, count);
        const cells = (mIterParams.layers && mIterParams.layers.n > 1);

        for (let r = 0; r < rows; r++) {
            if (perms) {
                const n = cs.n;
                const from = cs.swap[r];
                for (let j = 0; j < count; j++) view[4 * j + 3] = r * n + perms[j * n + from];
            }
            gl.bufferData(gl.ARRAY_BUFFER, view, gl.DYNAMIC_DRAW);

            gl.enableVertexAttribArray(mCpuConfig.posLoc);
            gl.vertexAttribPointer(mCpuConfig.posLoc, 4, gl.FLOAT, false, 0, 0);

            gl.viewport(0, 0, histogram.width, histogram.height);
            gl.bindFramebuffer(gl.FRAMEBUFFER, histogram.write.fbo);

            if (!accumulate && r === 0) {
                gl.disable(gl.BLEND);
                gl.clearColor(0.0, 0.0, 0.0, 0.0);
                gl.clear(gl.COLOR_BUFFER_BIT);
            }
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE);
            gl.blendEquation(gl.FUNC_ADD);
            // uPointsData is read on the GPU path only, but WebGL checks the texture of every
            // sampler of the program: a float one on its unit (the density layers leave their
            // integer permutations there, and the draw would fail)
            cpuAcc.setUniforms({ uHistogram: histogram.read, uPointsData: histogram.read });
            gl.drawArrays(gl.POINTS, 0, batchSize);

            if (crownCount) {
                // a copy's cell: the class of its point carried across (AttractorCrown.copyCell)
                const a = mCpuConfig.crownArray, src = mCpuConfig.crownSource, el = mCpuConfig.crownElement;
                const crown = mIterParams.crown;
                for (let i = 0; i < crownCount; i++) {
                    const w = view[4 * src[i] + 3];
                    a[4 * i + 3] = cells ? crown.copyCell(el[i], w) : w;
                }
                gl.bufferData(gl.ARRAY_BUFFER, a.subarray(0, 4 * crownCount), gl.DYNAMIC_DRAW);
                gl.vertexAttribPointer(mCpuConfig.posLoc, 4, gl.FLOAT, false, 0, 0);
                gl.drawArrays(gl.POINTS, 0, crownCount);
            }
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    // the crown of copies (AttractorCrown.js): for the first count points of view (attractor
    // coordinates) the copies in the tiles round F, each within the reach of F, in the crown's
    // arrays (attractor coordinates, the point's colour value), with the point and the element
    // of each; the count of the copies. With the points folded only (the fold on, or colour).
    function collectCrownCopies(view, count) {
        const crown = mIterParams.crown;
        const folded = !!(mIterParams.symmetry.enabled || (mIterParams.colorSym && mIterParams.group));
        if (!crown || !folded || !mIterParams.group) return 0;
        const r = crownReach(mIterParams);
        if (!(r > 0)) return 0;
        const [sx, sy] = mIterParams.bufTrans.transScale;
        const [cx, cy] = mIterParams.bufTrans.transCenter;
        const s2 = sx * sx + sy * sy;
        if (!(s2 > 0)) return 0;
        let a = mCpuConfig.crownArray, src = mCpuConfig.crownSource, el = mCpuConfig.crownElement;
        if (!a) {
            const size = 1024;
            a = mCpuConfig.crownArray = new Float32Array(4 * size);
            src = mCpuConfig.crownSource = new Int32Array(size);
            el = mCpuConfig.crownElement = new Int32Array(size);
        }
        const images = [];
        let m = 0;
        for (let j = 0; j < count; j++) {
            const ax = view[4 * j], ay = view[4 * j + 1];
            // the point in the group's coordinates, s a + c (complex)
            const x = sx * ax - sy * ay + cx;
            const y = sx * ay + sy * ax + cy;
            crown.images(x, y, r, images);
            for (const im of images) {
                if (m >= src.length) {
                    const size = 2 * src.length;
                    const a2 = new Float32Array(4 * size); a2.set(a); a = mCpuConfig.crownArray = a2;
                    const s2a = new Int32Array(size); s2a.set(src); src = mCpuConfig.crownSource = s2a;
                    const e2 = new Int32Array(size); e2.set(el); el = mCpuConfig.crownElement = e2;
                }
                // back to the attractor's coordinates, (z - c) / s
                const zx = im.x - cx, zy = im.y - cy;
                a[4 * m]     = (zx * sx + zy * sy) / s2;
                a[4 * m + 1] = (zy * sx - zx * sy) / s2;
                a[4 * m + 2] = view[4 * j + 2];
                a[4 * m + 3] = view[4 * j + 3];
                src[m] = j;
                el[m] = im.element;
                m++;
            }
        }
        return m;
    }

    function prepareFloat32Array(batchSize) {
        const len = batchSize ? Math.min(mCpuConfig.iterationsArray.length, batchSize * 4) : mCpuConfig.iterationsArray.length;
        if (len < mCpuConfig.iterationsArray.length) {
            mCpuConfig.float32Array.set(mCpuConfig.iterationsArray.subarray(0, len));
        } else {
            mCpuConfig.float32Array.set(mCpuConfig.iterationsArray);
        }
    }

    function initRandomPoints(array) {
        if (DEBUG) console.log(`${MYNAME}.initRandomPoints(array)`);
        const { iterations } = mIterParams;
        const seed = iterations.seed ?? 12345;
        const cx = iterations.cloudCenterX ?? 0;
        const cy = iterations.cloudCenterY ?? 0;
        const sx = iterations.cloudSizeX ?? 2;
        const sy = iterations.cloudSizeY ?? 2;
        const rnd = qrand2(seed);

        const pnt = [0, 0];
        const count = array.length >> 2;
        for (let i = 0, j = 0; i < count; i++, j += 4) {
            rnd.nextPoint(pnt);
            const x = cx + sx * (pnt[0] - 0.5);
            const y = cy + sy * (pnt[1] - 0.5);
            array[j]     = x;
            array[j + 1] = y;
            array[j + 2] = Math.atan2(y, x) / Math.PI;
            array[j + 3] = i;
        }
    }

    function dispose(glOverride = null) {
        const gl = glOverride || mGL;
        if (gl && mCpuConfig.posBuffer && gl.deleteBuffer) {
            try { gl.deleteBuffer(mCpuConfig.posBuffer); } catch (_) { /* ignore */ }
        }
        mCpuConfig.posBuffer = null;
        mGL = null;
    }

    return {
        init,
        dispose,
        restart,
        updateHistogram,
        getPointsCount: () => mCpuConfig.pointsPerIteration,
    };
}
