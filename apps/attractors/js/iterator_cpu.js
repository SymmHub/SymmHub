import {
    AttPrograms,
    qrand2,
    cAdd,
    cSub,
    cDiv,
    cMul,
    iPoint,
    FAST_MODE_NONE,
    buildFastFoldPlan,
    fastFoldPoint,
    PointShapes,
    ColoringTypes,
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

export function IteratorCPU() {

    let mGL = null;
    let mIterParams = null;
    const iterArrayType = Float64Array;

    const mCpuConfig = {
        accumulator:        'accumulator',
        iterationsArray:    null,
        float32Array:       null,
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
    }

    function restart(iterParams) {
        if (DEBUG) console.log(`${MYNAME}.restart() `, iterParams);
        mIterParams = iterParams;
        cpuInitArrays();
        initRandomPoints(mCpuConfig.iterationsArray);
        mCpuConfig.needRestart = true;
    }

    function iterate(attractor, group, symmetry, coloringTypeIdx, array) {
        let avgDist = 0;
        const pnt0 = { x: 0, y: 0 };
        const pnt1 = { x: 0, y: 0 };
        for (let i = 0; i < array.length; i += 4) {
            pnt0.x = array[i];
            pnt0.y = array[i + 1];
            attractor.cpuIteratePoint(pnt0, pnt1);
            if (symmetry.enabled && group) cpuPnt2fd(group, pnt1);
            const x1 = pnt1.x;
            const y1 = pnt1.y;
            const val = computePointColorValue(coloringTypeIdx, pnt0.x, pnt0.y, x1, y1);
            avgDist += val;
            array[i]     = x1;
            array[i + 1] = y1;
            array[i + 2] = val;
            array[i + 3] = i >> 2;
        }
        avgDist /= Math.max(1, array.length / 4);
        mIterParams.iterations.avgDist = avgDist;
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
        };

        let batchesDone = 0;
        let dirty = false;

        if (config.needRestart) {
            config.needRestart = false;
            config.pointsPerIteration = 0;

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
        prepareFloat32Array();
        const cpuAcc = AttPrograms.getProgram(gl, mCpuConfig.accumulator);
        cpuAcc.bind();
        cpuAcc.setUniforms(accUni);
        gl.bindBuffer(gl.ARRAY_BUFFER, mCpuConfig.posBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, mCpuConfig.float32Array, gl.DYNAMIC_DRAW);

        gl.enableVertexAttribArray(mCpuConfig.posLoc);
        gl.vertexAttribPointer(mCpuConfig.posLoc, 4, gl.FLOAT, false, 0, 0);

        gl.viewport(0, 0, histogram.width, histogram.height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, histogram.write.fbo);

        if (accumulate) {
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE);
            gl.blendEquation(gl.FUNC_ADD);
            cpuAcc.setUniforms({ uHistogram: histogram.read });
            mCpuConfig.pointsPerIteration += batchSize;
        } else {
            gl.disable(gl.BLEND);
            gl.clearColor(0.0, 0.0, 0.0, 0.0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE);
            gl.blendEquation(gl.FUNC_ADD);
            cpuAcc.setUniforms({ uHistogram: histogram.read });
            mCpuConfig.pointsPerIteration = batchSize;
        }
        gl.drawArrays(gl.POINTS, 0, batchSize);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    function cpuPnt2fd(group, pnt) {
        const { transScale, transCenter } = mIterParams.bufTrans;
        const pb = cAdd(cMul(transScale, [pnt.x, pnt.y]), transCenter);

        const plan = buildFastFoldPlan(group);
        let folded;
        if (plan && plan.mode !== FAST_MODE_NONE) {
            const res = fastFoldPoint(group, pb, { plan, maxResidualSteps: mIterParams.symmetry.maxIter });
            folded = res.p;
        } else {
            const ipnt = iPoint(pb);
            const res = group.toFundDomain({ pnt: ipnt, maxIterations: mIterParams.symmetry.maxIter });
            folded = res.pnt.v;
        }
        const v = cDiv(cSub(folded, transCenter), transScale);
        pnt.x = v[0];
        pnt.y = v[1];
    }

    function prepareFloat32Array() {
        mCpuConfig.float32Array.set(mCpuConfig.iterationsArray);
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

    return {
        init,
        restart,
        updateHistogram,
        getPointsCount: () => mCpuConfig.pointsPerIteration,
    };
}
