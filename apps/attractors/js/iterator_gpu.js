import {
    AttPrograms,
    createDoubleFBO,
    createFBO,
    qrand2,
    getRandomPoints2D,
    PointShapes,
    ColoringTypes,
    layerUniforms,
    crownReach,
    CROWN_GROUP,
    smoothUniforms,
} from './modules.js';

const MYNAME = 'IteratorGPU';
const DEBUG = false;

export function IteratorGPU() {

    const mGpuConfig = {
        needRestart:        true,
        accLoc:             -1,
        indexBuffer:        null,
        pointsPerIteration: 0,
        pointDataWidth:     0,
        pointsData:         null,
        initialData:        null,
        oldData:            {},
        classValid:         false,   // w of the points holds their class (colour on, after a fold)
        scratch:            null,    // by orbits: the points of a step folded for one row of the cells
        counters:           null,    // the last k folds: k classes a point (RGBA32UI pair), for k > 1
        step:               0,       // the steps since the restart (the counter a step starts)
        crownSeed:          0,       // the crown's random pick, a number a draw
        smoothSeed:         0,       // the smoothing's random draw, a number a step
    };
    let mGL = null;
    let mIterParams = null;

    function init(gl) {
        if (DEBUG) console.log(`${MYNAME}.init()`);
        mGL = gl;
        mGpuConfig.accLoc = -1;
    }

    function restart(iterParams) {
        if (DEBUG) console.log(`${MYNAME}.restart() `, iterParams);
        mIterParams = iterParams;
        mGpuConfig.needRestart = true;
    }

    function disposeFBO(gl, target) {
        if (!gl || !target) return;
        if (target.textures && gl.deleteTexture) {
            for (const t of target.textures) {
                if (t) gl.deleteTexture(t);
            }
        } else if (target.texture && gl.deleteTexture) {
            gl.deleteTexture(target.texture);
        }
        if (target.fbo && gl.deleteFramebuffer) {
            gl.deleteFramebuffer(target.fbo);
        }
    }

    function disposeDoubleFBO(gl, dbl) {
        if (!dbl) return;
        disposeFBO(gl, dbl.read);
        disposeFBO(gl, dbl.write);
    }

    function initBuffers(gl) {
        const { oldData } = mGpuConfig;
        const { iterations } = mIterParams;
        const newWidth = Math.max(1, Math.ceil(Math.sqrt(iterations.batchSize)) | 0);
        if (DEBUG) console.log(`${MYNAME}.initBuffers() batchSize:`, iterations.batchSize, 'newWidth:', newWidth);

        if (newWidth !== mGpuConfig.pointDataWidth) {
            disposeDoubleFBO(gl, mGpuConfig.pointsData);
            disposeFBO(gl, mGpuConfig.initialData);
            disposeFBO(gl, mGpuConfig.scratch);
            mGpuConfig.scratch = null;
            mGpuConfig.pointsData = createDoubleFBO(gl, newWidth, newWidth, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST);
            mGpuConfig.initialData = createFBO(gl, newWidth, newWidth, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST);
            mGpuConfig.pointDataWidth = newWidth;
        }

        if (oldData.batchSize    !== iterations.batchSize ||
            oldData.seed         !== iterations.seed ||
            oldData.cloudSizeX   !== iterations.cloudSizeX ||
            oldData.cloudSizeY   !== iterations.cloudSizeY ||
            oldData.cloudCenterX !== iterations.cloudCenterX ||
            oldData.cloudCenterY !== iterations.cloudCenterY) {
            const indexArray = makeIndexArray(newWidth, iterations.batchSize);
            if (mGpuConfig.indexBuffer && gl.deleteBuffer) gl.deleteBuffer(mGpuConfig.indexBuffer);
            mGpuConfig.indexBuffer = makeIndexBuffer(gl, indexArray);
            uploadInitialPoints(mGpuConfig.initialData);
            oldData.seed         = iterations.seed;
            oldData.cloudCenterX = iterations.cloudCenterX;
            oldData.cloudCenterY = iterations.cloudCenterY;
            oldData.cloudSizeX   = iterations.cloudSizeX;
            oldData.cloudSizeY   = iterations.cloudSizeY;
            oldData.batchSize    = iterations.batchSize;
        }
    }

    function uploadInitialPoints(pData) {
        const gl = mGL;
        const { pointDataWidth } = mGpuConfig;
        const { seed, cloudSizeX, cloudSizeY, cloudCenterX, cloudCenterY } = mIterParams.iterations;
        const pointsDataCount = pointDataWidth * pointDataWidth;
        const pointMaker = qrand2(seed);
        const options = { cloudSizeX, cloudSizeY, cloudCenterX, cloudCenterY };
        const coord = getRandomPoints2D(new Float32Array(4 * pointsDataCount), pointMaker, pointsDataCount, options);
        // the fourth number is the class of the point (colour symmetry): a fresh point is of class 0
        for (let j = 3; j < coord.length; j += 4) coord[j] = 0;

        gl.bindTexture(gl.TEXTURE_2D, pData.texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, pointDataWidth, pointDataWidth, 0, gl.RGBA, gl.FLOAT, coord);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.bindTexture(gl.TEXTURE_2D, null);
    }

    function resetPointsData(initialData, pointsData) {
        const gl = mGL;
        const copyProg = AttPrograms.getProgram(gl, 'gpuCopy');
        copyProg.bind();
        copyProg.setUniforms({ uSrc: initialData });
        gl.viewport(0, 0, pointsData.width, pointsData.height);
        gl.disable(gl.BLEND);
        copyProg.blit(pointsData.write);
        pointsData.swap();
        mGpuConfig.classValid = false;
        resetCounters(gl, pointsData);
    }

    // ── the last k folds (AttractorColorSym.js, plan 18) ────────────────────────

    /** k, the folds the class of a hit walks: 1 is the last fold, and no counters */
    function lastFolds() {
        const cs = (mIterParams.colorSym && mIterParams.group) ? mIterParams.colorSym : null;
        return (cs && cs.lastFolds > 1) ? cs.lastFolds : 1;
    }

    // one texture of the counters, 5 bits a class, 6 to a component (shaders/last_folds); not
    // createFBO's, which clears its buffer with clear(), wrong for an integer one
    function createCountersTarget(gl, w, h) {
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, w, h, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
        gl.bindTexture(gl.TEXTURE_2D, null);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return { texture, fbo, width: w, height: h };
    }

    // the pair of the counters, of the points' size (a new pair: every counter 0)
    function ensureCounters(gl, w, h) {
        const c = mGpuConfig.counters;
        if (c && c.width === w && c.height === h) return c;
        disposeDoubleFBO(gl, c);
        let read = createCountersTarget(gl, w, h);
        let write = createCountersTarget(gl, w, h);
        mGpuConfig.counters = {
            width: w,
            height: h,
            get read() { return read; },
            get write() { return write; },
            swap() { const t = read; read = write; write = t; },
        };
        return mGpuConfig.counters;
    }

    // at a restart: every counter from F (class 0), the steps from 0; no counters for k = 1
    function resetCounters(gl, pointsData) {
        mGpuConfig.step = 0;
        if (lastFolds() > 1) {
            const c = ensureCounters(gl, pointsData.width, pointsData.height);
            const zero = new Uint32Array(4);
            for (const t of [c.read, c.write]) {
                gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
                gl.clearBufferuiv(gl.COLOR, 0, zero);
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        } else if (mGpuConfig.counters) {
            disposeDoubleFBO(gl, mGpuConfig.counters);
            mGpuConfig.counters = null;
        }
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
        const gl = mGL;
        const config = mGpuConfig;
        const { histogram, attractor, groupSampler, coloring, iterations, bufTrans, symmetry } = mIterParams;
        const { pointSize, coloringType, colorSpeed, colorPhase, colorSign, jitter, pointsAA, pointShape } = coloring;
        const { accumulate, startCount, iterPerFrame, accumThreshold, batchSize } = iterations;
        const { transScale, transCenter } = bufTrans;

        let iterUni = attractor.getUniforms();

        if (config.needRestart) {
            initBuffers(gl);
        }

        const { initialData, pointsData, indexBuffer } = mGpuConfig;

        const accUni = {
            uUseGpu:          true,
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
        const symUni = {
            uGroupData:   groupSampler,
            uTransScale:  transScale,
            uTransCenter: transCenter,
            uMaxIter:     symmetry.maxIter,
        };
        // colour on (AttractorColorSym.js): the fold reads the class, the subgroup's domain in uSubData
        const colorSym = mIterParams.colorSym || null;
        if (colorSym) symUni.uSubData = colorSym.sampler;
        // the smoothing (docs/symchaos_smooth_attractor_plan.md): the iterator's smooth variant
        // mixes the map at the copies of a point near the paired sides of F
        const smoothUni = smoothIteratorUniforms(transScale, transCenter);
        if (smoothUni) iterUni = { ...iterUni, ...smoothUni };
        const coloringUni = {
            u_coloringType: ColoringTypes.getIndex(coloringType),
        };

        let batchesDone = 0;
        let dirty = false;

        if (config.needRestart) {
            config.needRestart = false;
            config.pointsPerIteration = 0;
            resetPointsData(initialData, pointsData);
            for (let k = 0; k < startCount; k++) {
                iterate(pointsData, iterUni, symUni, coloringUni);
            }
            appendPointsToHistogram(histogram, pointsData, accumulate, accUni, indexBuffer, batchSize, symUni);
            dirty = true;
        }

        const requestedSteps = opt.singleStep
            ? 1
            : (Number.isFinite(opt.stepsOverride) ? Math.max(1, opt.stepsOverride | 0) : Math.max(1, iterPerFrame | 0));

        for (let k = 0; k < requestedSteps; k++) {
            if (!opt.singleStep && iterations.batchCount >= iterations.maxBatchCount) {
                break;
            }
            iterate(pointsData, iterUni, symUni, coloringUni);
            appendPointsToHistogram(histogram, pointsData, accumulate, accUni, indexBuffer, batchSize, symUni);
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

    /**
     * the uniforms of the iterator's smooth variant, null when the step is not smoothed: the
     * plan of the smoothing (iterParams.smooth, made by IteratedAttractors.js as the CPU's,
     * with the group's sides and pairings for the shader), the points folded (the CPU's
     * iterateCpuBatch). With colour and random the iterator writes the code of the copy drawn
     * into w, for the colour passes to walk; by the rule 'subgroup domain' the 'H' variant
     * takes the subgroup's domain (uSubData) and walks no word (the class is the fold's)
     */
    function smoothIteratorUniforms(transScale, transCenter) {
        const plan = mIterParams.smooth || null;
        const colorSym = (mIterParams.colorSym && mIterParams.group) ? mIterParams.colorSym : null;
        const folded = !!colorSym || !!(mIterParams.symmetry && mIterParams.symmetry.enabled);
        if (!plan || !folded) return null;
        const uni = smoothUniforms(plan);
        if (!(uni.uSmoothMode > 0)) return null;
        const cells = !!(colorSym && colorSym.moveToCell);
        return {
            ...uni,
            uTransScale:  transScale,
            uTransCenter: transCenter,
            uSmoothWord:  !!colorSym && !cells && uni.uSmoothMode === 1,
            ...(cells ? { uSubData: colorSym.sampler } : {}),
        };
    }

    /** the iterator's smooth variant takes the subgroup's domain (the rule 'subgroup domain') */
    function smoothCells() {
        const colorSym = (mIterParams.colorSym && mIterParams.group) ? mIterParams.colorSym : null;
        return !!(colorSym && colorSym.moveToCell);
    }

    function iterate(pointsData, iterUni, symUni, coloringUni) {
        if (DEBUG) console.log(`${MYNAME}.iterate()`);
        const gl = mGL;
        const { attractor } = mIterParams;
        const colorSym = (mIterParams.colorSym && mIterParams.group) ? mIterParams.colorSym : null;
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, pointsData.width, pointsData.height);

        // the class in w (the points folded once since the restart): the second rule moves them
        const classValid = mGpuConfig.classValid;
        if (colorSym && colorSym.moveToCell && classValid) {
            // the second rule: a point of class c moves into the c-th tile of the subgroup's domain
            const cellProg = AttPrograms.getProgram(gl, 'subgroupCell');
            cellProg.bind();
            cellProg.setUniforms(symUni);
            cellProg.setUniforms({ uPointsData: pointsData.read });
            cellProg.blit(pointsData.write);
            pointsData.swap();
        }

        // the smooth variant with the array of copies the group's plan asks for
        // (by the rule 'subgroup domain' its 'H' variant, the class in w once the points are folded)
        const smoothing = iterUni.uSmoothMode > 0;
        const cells = smoothing && smoothCells();
        const iterProg = attractor.getIteratorProgram(gl, smoothing ? mIterParams.smooth.gpu.copies + (cells ? 'H' : '') : 0);
        iterProg.bind();
        iterProg.setUniforms(iterUni);
        iterProg.setUniforms({ uPointsData: pointsData.read });
        if (smoothing) {
            iterProg.setUniforms({ uSmoothSeed: (mGpuConfig.smoothSeed = (mGpuConfig.smoothSeed + 1) >>> 0) });
            if (cells) iterProg.setUniforms({ uSmoothCellW: classValid });
        }
        iterProg.setUniforms(coloringUni);
        iterProg.blit(pointsData.write);
        pointsData.swap();

        if (colorSym) {
            // colour on folds, whatever the fold switch says, and writes the class in w (from
            // F's class 0: the placement is in the subgroup's cosets). The points before the
            // fold stay in pointsData.write, for the rows of the orbits (appendPointsToHistogram)
            const k = lastFolds();
            if (k > 1) {
                // the last k folds: the step's fold walks the counters of the points (the
                // counter t mod k starts from F), and the points take the class of the
                // counter (t+1) mod k, which has walked the folds of the last k steps
                const t = mGpuConfig.step;
                const counters = ensureCounters(gl, pointsData.width, pointsData.height);
                const cntProg = AttPrograms.getProgram(gl, 'foldCounters');
                cntProg.bind();
                cntProg.setUniforms(symUni);
                cntProg.setUniforms({ uPointsData: pointsData.read, uCounters: counters.read,
                                      uCounterCount: k, uResetSlot: t % k });
                cntProg.blit(counters.write);
                counters.swap();
                const classProg = AttPrograms.getProgram(gl, 'symmetrizationClassK');
                classProg.bind();
                classProg.setUniforms(symUni);
                classProg.setUniforms({ uPointsData: pointsData.read, uClassStart: 0, uCellBase: 0,
                                        uCounters: counters.read, uReadSlot: (t + 1) % k });
                classProg.blit(pointsData.write);
            } else {
                const classProg = AttPrograms.getProgram(gl, 'symmetrizationClass');
                classProg.bind();
                classProg.setUniforms(symUni);
                classProg.setUniforms({ uPointsData: pointsData.read, uClassStart: 0, uCellBase: 0 });
                classProg.blit(pointsData.write);
            }
            pointsData.swap();
            mGpuConfig.step++;
            mGpuConfig.classValid = true;
        } else if (mIterParams.symmetry.enabled) {
            const symProg = AttPrograms.getProgram(gl, 'symmetrization');
            symProg.bind();
            symProg.setUniforms(symUni);
            symProg.setUniforms({ uPointsData: pointsData.read });
            symProg.blit(pointsData.write);
            pointsData.swap();
        }
    }

    function appendPointsToHistogram(histogram, pointsData, accumulate, accUni, indexBuffer, batchSize, symUni) {
        if (DEBUG) console.log(`${MYNAME}.appendPointsToHistogram()`);
        const gl = mGL;
        // the points of the step, counted once (by orbits each is drawn once a row)
        if (accumulate) {
            mGpuConfig.pointsPerIteration += batchSize;
        } else {
            mGpuConfig.pointsPerIteration = batchSize;
        }

        const colorSym = (mIterParams.colorSym && mIterParams.group) ? mIterParams.colorSym : null;
        if (colorSym && colorSym.orbits) {
            // by orbits (plan 17): the points before the fold (pointsData.write after a step,
            // the points themselves before any) folded again for each row r of the n x n cells,
            // the walk from τ(r), and drawn into that row; the fold is the step's own
            const n = colorSym.n;
            const src = mGpuConfig.classValid ? pointsData.write : pointsData.read;
            const scratch = ensureScratch(gl, pointsData.width, pointsData.height);
            const classProg = AttPrograms.getProgram(gl, 'symmetrizationClass');
            for (let r = 0; r < n; r++) {
                gl.disable(gl.BLEND);
                gl.viewport(0, 0, pointsData.width, pointsData.height);
                classProg.bind();
                classProg.setUniforms(symUni);
                classProg.setUniforms({ uPointsData: src, uClassStart: colorSym.swap[r], uCellBase: r * n });
                classProg.blit(scratch);
                drawPoints(histogram, scratch, accUni, indexBuffer, batchSize, !accumulate && r === 0);
                appendCrownPoints(histogram, scratch, accUni, indexBuffer, batchSize);
            }
        } else {
            drawPoints(histogram, pointsData.read, accUni, indexBuffer, batchSize, !accumulate);
            appendCrownPoints(histogram, pointsData.read, accUni, indexBuffer, batchSize);
        }

        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    // the points (an FBO of the points' size) drawn into the histogram's cells, added;
    // clear: the histogram cleared first
    function drawPoints(histogram, points, accUni, indexBuffer, batchSize, clear) {
        const gl = mGL;
        gl.viewport(0, 0, histogram.width, histogram.height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, histogram.write.fbo);
        if (clear) {
            gl.disable(gl.BLEND);
            gl.clearColor(0.0, 0.0, 0.0, 0.0);
            gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.blendEquation(gl.FUNC_ADD);

        const accProg = AttPrograms.getProgram(gl, 'accumulator');
        accProg.bind();
        accProg.setUniforms({ uPointsData: points, uHistogram: histogram.read });
        accProg.setUniforms(accUni);

        if (mGpuConfig.accLoc < 0) {
            mGpuConfig.accLoc = gl.getAttribLocation(accProg.program, 'a_position');
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, indexBuffer);
        gl.enableVertexAttribArray(mGpuConfig.accLoc);
        gl.vertexAttribPointer(mGpuConfig.accLoc, 4, gl.UNSIGNED_SHORT, false, 0, 0);

        gl.drawArrays(gl.POINTS, 0, batchSize);
    }

    // the scratch points of the orbits' rows, of the points' size
    function ensureScratch(gl, w, h) {
        const s = mGpuConfig.scratch;
        if (s && s.width === w && s.height === h) return s;
        disposeFBO(gl, s);
        mGpuConfig.scratch = createFBO(gl, w, h, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST);
        return mGpuConfig.scratch;
    }

    // the crown of copies (AttractorCrown.js): after the points' draw (its viewport, target and
    // blending), one draw adds copies of the points near F's boundary in the tiles round F, a
    // vertex for CROWN_GROUP points (they are read by gl_VertexID: no attribute); with the
    // points folded only (the fold on, or colour)
    function appendCrownPoints(histogram, points, accUni, indexBuffer, batchSize) {
        const crown = mIterParams.crown;
        const folded = !!(mIterParams.symmetry.enabled || (mIterParams.colorSym && mIterParams.group));
        if (!crown || !folded || !mIterParams.group) return;
        const reach = crownReach(mIterParams);
        if (!(reach > 0)) return;
        const gl = mGL;
        const prog = AttPrograms.getProgram(gl, 'accumulator_crown');
        prog.bind();
        prog.setUniforms(accUni);
        prog.setUniforms(crown.uniforms(reach));
        prog.setUniforms({
            uPointsData:  points,
            uHistogram:   histogram.read,
            uCrownPoints: batchSize,
            uCrownSeed:   (mGpuConfig.crownSeed = (mGpuConfig.crownSeed + 1) | 0),
        });
        gl.bindFramebuffer(gl.FRAMEBUFFER, histogram.write.fbo);
        gl.drawArrays(gl.POINTS, 0, Math.ceil(batchSize / CROWN_GROUP));
    }

    function dispose(glOverride = null) {
        const gl = glOverride || mGL;
        if (gl) {
            disposeDoubleFBO(gl, mGpuConfig.pointsData);
            disposeFBO(gl, mGpuConfig.initialData);
            disposeFBO(gl, mGpuConfig.scratch);
            disposeDoubleFBO(gl, mGpuConfig.counters);
            if (mGpuConfig.indexBuffer && gl.deleteBuffer) {
                try { gl.deleteBuffer(mGpuConfig.indexBuffer); } catch (_) { /* ignore */ }
            }
        }
        mGpuConfig.pointsData = null;
        mGpuConfig.initialData = null;
        mGpuConfig.scratch = null;
        mGpuConfig.counters = null;
        mGpuConfig.indexBuffer = null;
        mGpuConfig.pointDataWidth = 0;
        mGpuConfig.oldData = {};
        mGL = null;
    }

    return {
        init,
        dispose,
        restart,
        updateHistogram,
        getPointsCount: () => mGpuConfig.pointsPerIteration,
    };
}

// the grid of the plain histogram, when the engine gives none
const ONE_CELL = { n: 1, cols: 1, rows: 1, cell: 1, pitch: 1 };

function makeIndexBuffer(gl, array) {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, array, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return buffer;
}

function makeIndexArray(width, elemCount) {
    const array = new Uint16Array(4 * elemCount);
    for (let i = 0, j = 0; i < elemCount; i++, j += 4) {
        array[j]     = i % width;
        array[j + 1] = Math.trunc(i / width);
    }
    return array;
}
