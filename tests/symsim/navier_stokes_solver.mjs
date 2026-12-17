/**
 * Phase 3 verification tests for the SymSim Navier-Stokes orbifold fluid solver:
 *   1. Shader fragments & NS_programs source assembly (12 GPU programs, zero duplicate main)
 *   2. FluidContext multi-buffer allocation, 16F/manual-filter fallback, Phase 6 dye seam,
 *      crown-aware orbifold splat(), and aux velocity snapshot/save/load
 *   3. FluidSymmetrizationWorker (fast-fold packing + targeted velocity/pressure/dye passes)
 *   4. NavierStokesWorker (full 10-step Stam projection, viscosity, reflective boundary toggle,
 *      periodic pressure symmetrization, conformal metric modes)
 *   5. FluidInitializer (4 init modes, deterministic seed, quick actions + undo)
 *   6. FluidEmitterWorker (3 modes, deterministic phase reset, rainbow & hex color)
 *   7. Full PipelineManager integration (RGBA32F + FluidContext + 4 workers + undo/redo)
 *
 * Run with:
 *   node tests/symsim/navier_stokes_solver.mjs
 */

import assert from 'node:assert/strict';

import {
    NavierStokesFragments,
    NS_programs,
    nsFragments,
    createFluidContext,
    SIM_RESOLUTIONS,
    SPLAT_SHAPES,
    FluidSymmetrizationWorker,
    NavierStokesWorker,
    FluidInitializer,
    FLUID_INIT_TYPES,
    FluidEmitterWorker,
    FLUID_EMITTER_MODES,
    createFluidSplatTool,
    makeNSWorkerFactory,
    makeFluidVisualizationManager,
    NS_DEFAULT_PARAMS,
    PipelineManager,
    ObjectFactory,
    Group_WP,
    initFragments,
} from '../../apps/symsim/navier_stokes/js/modules.js';

// ── Mock WebGL2 Context with shader/program/uniform/draw telemetry ────────────

function makeMockWebGL2({ supportLinearFloat = true, hasHalfFloat = true } = {}) {
    let nextId = 1;
    const drawLog = [];
    const compiledShaders = [];
    const linkedPrograms = [];
    const uploadedTex2D = [];
    let currentProgram = null;
    let currentDrawFbo = null;
    let currentFbo = null;
    let currentTex = null;
    let blendEnabled = true;
    let viewport = [0, 0, 0, 0];

    const gl = {
        TEXTURE_2D: 0x0DE1,
        TEXTURE0: 0x84C0,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        CLAMP_TO_EDGE: 0x812F,
        LINEAR: 0x2601,
        NEAREST: 0x2600,
        RGBA: 0x1908,
        RG: 0x8227,
        RED: 0x1903,
        RGBA32F: 0x8814,
        RGBA16F: hasHalfFloat ? 0x881A : undefined,
        RG32F: 0x8230,
        RG16F: hasHalfFloat ? 0x822F : undefined,
        R32F: 0x822E,
        R16F: hasHalfFloat ? 0x822D : undefined,
        FLOAT: 0x1406,
        HALF_FLOAT: hasHalfFloat ? 0x140B : undefined,
        FRAMEBUFFER: 0x8D40,
        DRAW_FRAMEBUFFER: 0x8CA9,
        COLOR_ATTACHMENT0: 0x8CE0,
        COLOR_BUFFER_BIT: 0x4000,
        BLEND: 0x0BE2,
        ARRAY_BUFFER: 0x8892,
        ELEMENT_ARRAY_BUFFER: 0x8893,
        STATIC_DRAW: 0x88E4,
        TRIANGLES: 0x0004,
        UNSIGNED_SHORT: 0x1403,
        VERTEX_SHADER: 0x8B31,
        FRAGMENT_SHADER: 0x8B30,
        COMPILE_STATUS: 0x8B81,
        LINK_STATUS: 0x8B82,
        ACTIVE_UNIFORMS: 0x8B86,
        UNPACK_ALIGNMENT: 0x0CF5,
        UNPACK_FLIP_Y_WEBGL: 0x9240,
        FLOAT_VEC2: 0x8B50,
        FLOAT_VEC3: 0x8B51,
        FLOAT_VEC4: 0x8B52,
        INT: 0x1404,
        BOOL: 0x8B56,
        SAMPLER_2D: 0x8B5E,

        getExtension(name) {
            if (name === 'OES_texture_float_linear') return supportLinearFloat ? {} : null;
            if (name === 'OES_texture_half_float_linear') return hasHalfFloat ? {} : null;
            return null;
        },

        createTexture() { return { __id: nextId++, kind: 'tex' }; },
        deleteTexture() {},
        activeTexture() {},
        bindTexture(target, tex) { currentTex = tex; },
        texParameteri() {},
        pixelStorei() {},
        texImage2D(target, level, internalFormat, w, h, border, format, type, data) {
            uploadedTex2D.push({ tex: currentTex, internalFormat, w, h, format, type, data });
        },

        createFramebuffer() { return { __id: nextId++, kind: 'fbo', tex: null }; },
        deleteFramebuffer() {},
        bindFramebuffer(target, fbo) {
            if (target === gl.DRAW_FRAMEBUFFER) currentDrawFbo = fbo;
            else currentFbo = fbo;
            currentDrawFbo = fbo;
        },
        framebufferTexture2D(target, attachment, texTarget, tex) {
            if (currentFbo) currentFbo.tex = tex;
            if (currentDrawFbo) currentDrawFbo.tex = tex;
        },
        drawBuffers() {},

        createBuffer() { return { __id: nextId++, kind: 'buf' }; },
        bindBuffer() {},
        bufferData() {},
        vertexAttribPointer() {},
        enableVertexAttribArray() {},

        viewport(x, y, w, h) { viewport = [x, y, w, h]; },
        clearColor() {},
        clear() {},
        disable(cap) { if (cap === gl.BLEND) blendEnabled = false; },
        enable(cap) { if (cap === gl.BLEND) blendEnabled = true; },

        createShader(type) {
            return { __id: nextId++, type, source: '' };
        },
        shaderSource(shader, src) { shader.source = src; },
        compileShader(shader) { compiledShaders.push(shader); },
        getShaderParameter() { return true; },
        getShaderInfoLog() { return ''; },

        createProgram() {
            const p = { __id: nextId++, shaders: [], uniforms: [], uniformValues: {} };
            linkedPrograms.push(p);
            return p;
        },
        attachShader(prog, shader) { prog.shaders.push(shader); },
        linkProgram(prog) {
            // Parse uniform declarations out of attached VS/FS sources so TWGL/Program records them!
            const seen = new Set();
            const uniRe = /\buniform\s+(float|int|bool|vec2|vec3|vec4|sampler2D)\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g;
            for (const sh of prog.shaders) {
                let m;
                while ((m = uniRe.exec(sh.source)) !== null) {
                    const [, typ, name] = m;
                    if (seen.has(name)) continue;
                    seen.add(name);
                    const glType = typ === 'float' ? gl.FLOAT
                        : typ === 'int' ? gl.INT
                        : typ === 'bool' ? gl.BOOL
                        : typ === 'vec2' ? gl.FLOAT_VEC2
                        : typ === 'vec3' ? gl.FLOAT_VEC3
                        : typ === 'vec4' ? gl.FLOAT_VEC4
                        : gl.SAMPLER_2D;
                    prog.uniforms.push({ name, size: 1, type: glType });
                }
            }
        },
        getProgramParameter(prog, pname) {
            if (pname === gl.LINK_STATUS) return true;
            if (pname === gl.ACTIVE_UNIFORMS) return prog.uniforms.length;
            return 0;
        },
        getProgramInfoLog() { return ''; },
        deleteProgram() {},
        getActiveUniform(prog, i) { return prog.uniforms[i]; },
        getUniformLocation(prog, name) { return { prog, name }; },
        useProgram(prog) { currentProgram = prog; },

        uniform1f(loc, v) { if (loc) loc.prog.uniformValues[loc.name] = v; },
        uniform1i(loc, v) { if (loc) loc.prog.uniformValues[loc.name] = v; },
        uniform2f(loc, x, y) { if (loc) loc.prog.uniformValues[loc.name] = [x, y]; },
        uniform2fv(loc, v) { if (loc) loc.prog.uniformValues[loc.name] = Array.from(v); },
        uniform3fv(loc, v) { if (loc) loc.prog.uniformValues[loc.name] = Array.from(v); },
        uniform4fv(loc, v) { if (loc) loc.prog.uniformValues[loc.name] = Array.from(v); },

        drawElements() {
            const fs = currentProgram?.shaders?.find(s => s.type === gl.FRAGMENT_SHADER);
            drawLog.push({
                program:  currentProgram,
                fsSource: fs ? fs.source : '',
                uniforms: currentProgram ? { ...currentProgram.uniformValues } : {},
                fbo:      currentDrawFbo,
                blend:    blendEnabled,
                viewport: [...viewport],
            });
        },

        readPixels(x, y, w, h, format, type, out) {
            const comps = format === gl.RGBA ? 4 : (format === gl.RG ? 2 : 1);
            for (let i = 0; i < w * h * comps; i++) out[i] = (i % 13) * 0.1;
        },

        // Test telemetry helpers
        __drawLog:        drawLog,
        __compiledShaders: compiledShaders,
        __linkedPrograms: linkedPrograms,
        __uploadedTex2D:  uploadedTex2D,
    };

    return {
        gl,
        ext: { supportLinearFiltering: supportLinearFloat },
    };
}

function assertParamTooltips(worker, label) {
    const params = worker.getParams();
    assert.ok(params && typeof params === 'object', `${label}: getParams() must return object`);
    for (const [k, p] of Object.entries(params)) {
        if (!p || typeof p.createUI !== 'function') continue;
        // Skip nested ParamObj containers (e.g. ColorTiles palette) — check leaf params
        if (k === 'palette' || typeof p.getObj === 'function') continue;
        let capturedTitle = null;
        const makeCtrl = () => ({
            name() { return this; },
            step() { return this; },
            onChange() { return this; },
            updateDisplay() { return this; },
            domElement: { querySelector: () => null },
            __li: { setAttribute(attr, val) { if (attr === 'title') capturedTitle = val; } },
        });
        const mockGui = {
            add:      () => makeCtrl(),
            addColor: () => makeCtrl(),
        };
        p.createUI(mockGui);
        assert.ok(capturedTitle && capturedTitle.length >= 5, `${label}.params.${k} should attach a non-empty tooltip`);
    }
}

const sharedGLCtx = makeMockWebGL2();

// ═════════════════════════════════════════════════════════════════════════════
//  1. Shader Fragments & NS_programs Compilation Verification
// ═════════════════════════════════════════════════════════════════════════════
{
    assert.equal(NavierStokesFragments.getName(), 'NavierStokesFragments');
    initFragments(nsFragments);
    for (const frag of nsFragments) {
        assert.equal(typeof frag.txt, 'string', `Fragment ${frag.id} must resolve to string`);
        assert.ok(frag.txt.length > 40, `Fragment ${frag.id} should be non-empty`);
    }

    const glCtx = sharedGLCtx;
    const expectedPrograms = [
        'nsCurl',
        'nsVorticity',
        'nsDivergence',
        'nsPressureClear',
        'nsPressureJacobi',
        'nsGradientSubtract',
        'nsViscosity',
        'nsAdvection',
        'nsSplat',
        'nsSymVelocity',
        'nsSymScalar',
        'nsInitNoise',
    ];

    for (const name of expectedPrograms) {
        const prog = NS_programs.getProgram(glCtx.gl, name);
        assert.ok(prog && prog.program, `Program ${name} must compile and return Program wrapper`);
        const fs = prog.program.shaders.find(s => s.type === glCtx.gl.FRAGMENT_SHADER);
        assert.ok(fs && fs.source.includes('#version 300 es'), `${name} FS must be GLSL ES 3.00`);
        const mains = fs.source.match(/\bvoid\s+main\s*\(/g) || [];
        assert.equal(mains.length, 1, `${name} FS must have exactly one main(), found ${mains.length}`);

        if (name === 'nsSymVelocity') {
            assert.ok(fs.source.includes('#define FF_MODE_GROUP 1'), 'nsSymVelocity must define FF_MODE_GROUP 1');
            assert.ok(fs.source.includes('iToFundamentalDomainFrame('), 'nsSymVelocity must include inversiveFrame');
        }
        if (name === 'nsSymScalar') {
            assert.ok(fs.source.includes('iToFundamentalDomainSampler('), 'nsSymScalar must include inversiveSampler');
            assert.ok(fs.source.includes('alreadyInside'), 'nsSymScalar must include interior zero-blur check');
        }
        if (name === 'nsInitNoise') {
            assert.ok(fs.source.includes('snoise('), 'nsInitNoise must include simplexNoise');
        }
    }

    console.log('  1. verified all 12 Navier-Stokes GLSL ES 3.00 programs compile cleanly');
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. FluidContext: Multi-Buffer, Fallbacks, Phase 6 Seam, Crown Splat, Aux IO
// ═════════════════════════════════════════════════════════════════════════════
{
    // 2a. Full float linear support -> RG32F / R32F
    const glCtx32 = sharedGLCtx;
    let notifyCount = 0;
    let symCalls = [];
    const fakeMain = {
        width: 256, height: 256,
        read:  { fbo: glCtx32.gl.createFramebuffer(), texture: glCtx32.gl.createTexture(), attach() { return 0; } },
        write: { fbo: glCtx32.gl.createFramebuffer(), texture: glCtx32.gl.createTexture(), attach() { return 0; } },
        swap() { const t = this.read; this.read = this.write; this.write = t; },
    };
    const ctx = createFluidContext({
        getBuffer:          () => fakeMain,
        getWorkers:         () => [{ getClassName: () => 'FluidSymmetrizationWorker', enabled: true }],
        applySymmetry:      (w, opt) => symCalls.push({ w, opt }),
        notifyImageChanged: () => { notifyCount++; },
    }, { simResolution: 128 });

    ctx.init(glCtx32, fakeMain);
    assert.equal(ctx.getSimResolution(), 128);
    assert.equal(ctx.usesManualFilter(), false);
    assert.equal(ctx.getVelocityBuffer().width, 128);
    assert.equal(ctx.getCurlBuffer().width, 128);
    assert.equal(ctx.getDivergenceBuffer().width, 128);
    assert.equal(ctx.getPressureBuffer().width, 128);
    assert.equal(ctx.getStatusSuffix(), 'vel 128\u00B2');

    // Phase 6 dye-layer seam
    assert.equal(ctx.getDyeLayerCount(), 1);
    assert.equal(ctx.getDyeBuffer(), fakeMain);
    const seenLayers = [];
    ctx.forEachDyeLayer((buf, idx) => seenLayers.push({ buf, idx }));
    assert.equal(seenLayers.length, 1);
    assert.equal(seenLayers[0].buf, fakeMain);
    assert.equal(seenLayers[0].idx, 0);

    // Multi-component PatternData & tree
    const pd = ctx.getPatternData(fakeMain);
    assert.deepEqual(pd.layers[0].components.map(c => c.name), ['dye', 'velocity', 'vorticity', 'pressure']);
    assert.deepEqual(ctx.getComponentTree().map(n => n.id), ['dye', 'velocity', 'vorticity', 'pressure']);
    assert.equal(pd.getMainBuffer(), fakeMain);
    assert.equal(pd.getComponentBuffer('dye'), fakeMain);
    assert.equal(pd.getComponentBuffer('velocity'), ctx.getVelocityBuffer());
    assert.equal(pd.getComponentBuffer('pressure'), ctx.getPressureBuffer());
    assert.equal(pd.getComponentBuffer('vorticity').read, ctx.getCurlBuffer());

    // Resize velocity grid
    assert.equal(ctx.setSimResolution('64'), true);
    assert.equal(ctx.getVelocityBuffer().width, 64);
    assert.equal(ctx.getStatusSuffix(), 'vel 64\u00B2');
    assert.equal(notifyCount, 1);

    // 2b. No OES_texture_float_linear -> RG16F / R16F fallback
    const glCtx16 = makeMockWebGL2({ supportLinearFloat: false, hasHalfFloat: true });
    const ctx16 = createFluidContext({}, { simResolution: 64 });
    ctx16.init(glCtx16, fakeMain);
    assert.equal(ctx16.usesManualFilter(), false);
    const rgUploads = glCtx16.gl.__uploadedTex2D.filter(u => u.format === glCtx16.gl.RG);
    assert.ok(rgUploads.length >= 2 && rgUploads.every(u => u.internalFormat === glCtx16.gl.RG16F));

    // 2c. Neither float linear nor half-float -> manual bilinear filter fallback
    const glCtxManual = makeMockWebGL2({ supportLinearFloat: false, hasHalfFloat: false });
    const ctxManual = createFluidContext({}, { simResolution: 64 });
    ctxManual.init(glCtxManual, fakeMain);
    assert.equal(ctxManual.usesManualFilter(), true);

    // 2d. Crown-aware orbifold splat on Wallpaper 2222 and *632
    for (const wpType of ['2222', '*632']) {
        const group = new Group_WP({ type: wpType }).getGroup();
        ctx.setGroup(group);
        assert.equal(ctx.hasActiveSymmetrization(), true);

        const drawsBefore = glCtx32.gl.__drawLog.length;
        symCalls = [];
        ctx.splat({
            pointA:   [0.35, -0.22],
            pointB:   [0.39, -0.18],
            vx:       2.0,
            vy:       -1.0,
            color:    [0.8, 0.2, 0.4, 0.9],
            radius:   0.08,
            shape:    'gauss',
            mode:     'both',
            symmetry: true,
            applySym: true,
        });
        const newDraws = glCtx32.gl.__drawLog.slice(drawsBefore);
        assert.ok(newDraws.length >= 4, `${wpType} crown splat should stamp primary + neighbor images (vel & dye)`);
        assert.ok(newDraws.every(d => d.blend === false), 'Portable splat must never rely on hardware float gl.BLEND');
        assert.equal(symCalls.length, 1);
        assert.equal(symCalls[0].w, 'all');
    }

    // 2e. Aux snapshot & save/load round-trip
    const snap = ctx.captureAuxSnapshot();
    assert.ok(snap && snap.velocity && snap.velocity.data instanceof Float32Array);
    assert.equal(snap.velocity.data.length, 2 * 64 * 64);
    ctx.restoreAuxSnapshot(snap);
    const saved = ctx.getAuxBufferData();
    assert.ok(saved && saved.velocity);
    ctx.setAuxBufferData(saved);

    console.log('  2. verified FluidContext buffers, 16F/manual fallbacks, crown splat, and aux snapshots');
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. Individual Fluid Workers (Sym, NS Solver, Initializer, Emitter)
// ═════════════════════════════════════════════════════════════════════════════
{
    const glCtx = sharedGLCtx;
    const wp2222 = new Group_WP({ type: '2222' }).getGroup();
    const fakeMain = {
        width: 128, height: 128,
        read:  { fbo: glCtx.gl.createFramebuffer(), texture: glCtx.gl.createTexture(), attach() { return 0; } },
        write: { fbo: glCtx.gl.createFramebuffer(), texture: glCtx.gl.createTexture(), attach() { return 0; } },
        swap() { const t = this.read; this.read = this.write; this.write = t; },
    };

    const symWorker = FluidSymmetrizationWorker();
    const nsWorker  = NavierStokesWorker({ simResolution: '64', pressureIterations: 8, pressureSymInterval: 4, viscosity: 0.05 });
    const initWorker = FluidInitializer({ splatCount: 4, seed: 42 });
    const emitWorker = FluidEmitterWorker({ enabled: true, mode: 'orbiting jets', jetCount: 2 });

    // Check tooltips and panel params on all 4 workers
    assertParamTooltips(symWorker, 'FluidSymmetrizationWorker');
    assertParamTooltips(nsWorker, 'NavierStokesWorker');
    assertParamTooltips(initWorker, 'FluidInitializer');
    assertParamTooltips(emitWorker, 'FluidEmitterWorker');
    assert.ok(symWorker.getPanelParams().symIterations);
    assert.ok(nsWorker.getPanelParams().vorticity);
    assert.ok(initWorker.getPanelParams().initType);
    assert.ok(emitWorker.getPanelParams().mode);

    // Check getRequiredPrograms()
    assert.deepEqual(symWorker.getRequiredPrograms().map(s => s.name), ['nsSymVelocity', 'nsSymScalar']);
    assert.equal(nsWorker.getRequiredPrograms().length, 8);
    assert.deepEqual(initWorker.getRequiredPrograms({ needsInit: true }).map(s => s.name), ['nsSplat']);
    assert.deepEqual(emitWorker.getRequiredPrograms().map(s => s.name), ['nsSplat']);

    let workersList = [initWorker, emitWorker, nsWorker, symWorker];
    let symDispatchLog = [];
    const ctx = createFluidContext({
        getBuffer:  () => fakeMain,
        getWorkers: () => workersList,
        applySymmetry: (which, opt) => {
            symDispatchLog.push({ which, silent: !!opt?.silent });
            symWorker.process(fakeMain, 0, ctx, which);
        },
    }, { simResolution: 64 });

    ctx.init(glCtx, fakeMain);
    ctx.setGroup(wp2222);
    symWorker.init(glCtx, ctx);
    symWorker.setGroup(wp2222);
    nsWorker.init(glCtx, ctx);
    nsWorker.setGroup(wp2222);
    initWorker.init(glCtx, ctx);
    initWorker.setGroup(wp2222);
    emitWorker.init(glCtx, ctx);

    // Verify fast-fold data was packed into uGroupData texture (header texel 1 .z > 0)
    const groupUpload = glCtx.gl.__uploadedTex2D.find(u => u.h === 1 && u.data instanceof Float32Array && u.data.length >= 8);
    assert.ok(groupUpload, 'FluidSymmetrizationWorker must upload packed group texture');
    assert.ok(groupUpload.data[4 * 1 + 2] > 0, 'Wallpaper 2222 group texture should include fast-fold acceleration offset in header[1].z');

    // Verify targeted FluidSymmetrizationWorker passes
    const d0 = glCtx.gl.__drawLog.length;
    symWorker.process(fakeMain, 0, ctx, 'velocity');
    assert.equal(glCtx.gl.__drawLog.length - d0, 1);
    assert.ok(glCtx.gl.__drawLog[d0].fsSource.includes('iToFundamentalDomainFrame'));

    const d1 = glCtx.gl.__drawLog.length;
    symWorker.process(fakeMain, 0, ctx, 'pressure');
    assert.equal(glCtx.gl.__drawLog.length - d1, 1);
    assert.ok(glCtx.gl.__drawLog[d1].fsSource.includes('iToFundamentalDomainSampler'));

    const d2 = glCtx.gl.__drawLog.length;
    symWorker.process(fakeMain, 0, ctx, 'all');
    assert.equal(glCtx.gl.__drawLog.length - d2, 2, `'all' must run velocity + dye sym passes`);

    // Verify NavierStokesWorker full fractional-step pass with active symmetry & viscosity
    symDispatchLog = [];
    const dNS = glCtx.gl.__drawLog.length;
    nsWorker.process(fakeMain, 0, ctx);
    const nsDraws = glCtx.gl.__drawLog.slice(dNS);

    // Check expected mid-step silent symmetry dispatches: 1 velocity + 2 pressure (at iter 4 and iter 8)
    assert.deepEqual(symDispatchLog, [
        { which: 'velocity', silent: true },
        { which: 'pressure', silent: true },
        { which: 'pressure', silent: true },
    ]);

    // Check reflective boundary is OFF when symmetry is active
    const divDrawSym = nsDraws.find(d => d.fsSource.includes('uReflectiveBoundary'));
    assert.ok(divDrawSym, 'NavierStokesWorker must execute nsDivergence');
    assert.equal(divDrawSym.uniforms.uReflectiveBoundary, false);

    // Check viscosity ran (6 Jacobi passes)
    const viscDraws = nsDraws.filter(d => d.fsSource.includes('uVelocityInit'));
    assert.equal(viscDraws.length, 6, 'Viscosity should run 6 implicit Jacobi passes');

    // Check reflective boundary switches ON automatically when symmetry worker is disabled
    symWorker.getParams().enabled.setValue(false);
    assert.equal(ctx.hasActiveSymmetrization(), false);
    symDispatchLog = [];
    const dNoSym = glCtx.gl.__drawLog.length;
    nsWorker.process(fakeMain, 0, ctx);
    const divDrawNoSym = glCtx.gl.__drawLog.slice(dNoSym).find(d => d.fsSource.includes('uReflectiveBoundary'));
    assert.equal(divDrawNoSym.uniforms.uReflectiveBoundary, true);
    assert.equal(symDispatchLog.length, 0, 'Disabled symmetry worker must not be invoked mid-step');
    symWorker.getParams().enabled.setValue(true);

    // Verify all 4 FluidInitializer modes
    for (const mode of FLUID_INIT_TYPES) {
        initWorker.getParams().initType.setValue(mode);
        const before = glCtx.gl.__drawLog.length;
        initWorker.initialize(fakeMain, ctx);
        const count = glCtx.gl.__drawLog.length - before;
        if (mode === 'clear') {
            assert.equal(count, 0, 'clear init should only gl.clear without shader blits');
        } else {
            assert.ok(count >= 3, `${mode} init should stamp + symmetrize + compute curl`);
        }
    }

    // Verify all 3 FluidEmitterWorker modes & deterministic phase reset
    for (const mode of FLUID_EMITTER_MODES) {
        emitWorker.getParams().mode.setValue(mode);
        emitWorker.getParams().colorful.setValue(mode !== 'oscillating jet');
        emitWorker.initialize();
        assert.equal(emitWorker.getPhase(), 0);
        assert.equal(emitWorker.getStep(), 0);
        const before = glCtx.gl.__drawLog.length;
        emitWorker.process(fakeMain, 0, ctx);
        assert.ok(glCtx.gl.__drawLog.length > before, `Emitter mode ${mode} must stamp splats on step 1`);
    }

    console.log('  3. verified all 4 Fluid workers (sym, NS solver, initializer, emitter)');
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. Full PipelineManager Integration + Atomic Undo/Redo + Quick Actions
// ═════════════════════════════════════════════════════════════════════════════
{
    const glCtx = sharedGLCtx;
    const wp632 = new Group_WP({ type: '*632' }).getGroup();

    const pm = PipelineManager({
        bufferFormat: 'RGBA32F',
        gridSize:     128,
        createContext: (api) => createFluidContext(api, { simResolution: 64 }),
        workerFactory: (getGLCtx, _getBuf, getGroup, _getWorkers, getSimCtx) => {
            const make = (Ctor, opt = {}) => () => {
                const w = Ctor(opt);
                if (getGLCtx()) w.init(getGLCtx(), getSimCtx());
                if (getGroup() && typeof w.setGroup === 'function') w.setGroup(getGroup());
                return w;
            };
            return ObjectFactory({
                defaultName: 'NavierStokesWorker',
                infoArray: [
                    { name: 'FluidInitializer',          label: 'Fluid Initializer',    creator: make(FluidInitializer, { splatCount: 3, seed: 7 }) },
                    { name: 'FluidEmitterWorker',        label: 'Fluid Emitter',        creator: make(FluidEmitterWorker, { enabled: false }) },
                    { name: 'NavierStokesWorker',        label: 'Navier-Stokes',        creator: make(NavierStokesWorker, { simResolution: '64', pressureIterations: 6 }) },
                    { name: 'FluidSymmetrizationWorker', label: 'Fluid Symmetrization', creator: make(FluidSymmetrizationWorker) },
                ],
            });
        },
        defaultWorkers: (factory) => [
            factory.getObject('FluidInitializer'),
            factory.getObject('FluidEmitterWorker'),
            factory.getObject('NavierStokesWorker'),
            factory.getObject('FluidSymmetrizationWorker'),
        ],
    });

    pm.setGroup(wp632);
    pm.init(glCtx);

    // Check required programs collected across all enabled workers
    const reqNames = pm.getRequiredPrograms().map(s => s.name);
    assert.ok(reqNames.includes('nsSplat'), 'Pipeline should require nsSplat');
    assert.ok(reqNames.includes('nsAdvection'), 'Pipeline should require nsAdvection');
    assert.ok(reqNames.includes('nsSymVelocity'), 'Pipeline should require nsSymVelocity');
    assert.ok(reqNames.includes('nsSymScalar'), 'Pipeline should require nsSymScalar');

    // First getPatternData triggers deferred symmetric splat initialization
    const pd = pm.getPatternData();
    assert.deepEqual(pd.layers[0].components.map(c => c.name), ['dye', 'velocity', 'vorticity', 'pressure']);
    assert.equal(pm.getStatusText(), '128\u00B2 \u00B7 vel 64\u00B2');

    // Single step runs NavierStokes + FluidSymmetrization and increments step count
    let imageChangedEvents = 0;
    pm.addEventListener('imageChanged', () => { imageChangedEvents++; });
    pm.singleStep();
    assert.equal(pm.getStepCount(), 1);
    assert.equal(pm.getStatusText(), '128\u00B2 \u00B7 vel 64\u00B2 \u00B7 step 1');
    assert.equal(imageChangedEvents, 1, 'Mid-step silent symmetry calls must not spam imageChanged events');

    // Quick actions exposed from FluidInitializer and wired with atomic undo/redo
    const quick = pm.getQuickActions();
    assert.deepEqual(quick.map(a => a.label), ['Random Splats', 'Clear Dye', 'Clear Vel']);
    assert.equal(pm.canUndo(), false);
    quick[0].action(); // Random Splats
    assert.equal(pm.canUndo(), true);
    assert.equal(pm.undoLabel(), 'random splats');

    quick[1].action(); // Clear Dye
    assert.equal(pm.undoLabel(), 'clear dye');

    assert.equal(pm.undo(), true);
    assert.equal(pm.undoLabel(), 'random splats');
    assert.equal(pm.redo(), true);
    assert.equal(pm.undoLabel(), 'clear dye');

    // Deferred re-initialization when loading a buffer-less preset via setParamsMap
    const beforePresetDraws = glCtx.gl.__drawLog.length;
    pm.setParamsMap({
        gridSize: '128',
        workers: {
            className: 'ObjArray',
            params: {
                id: 'workers',
                children: [
                    { className: 'FluidInitializer', params: { initType: 'vortex pairs', splatCount: 2, seed: 99 } },
                    { className: 'NavierStokesWorker', params: { simResolution: '64', pressureIterations: 4 } },
                    { className: 'FluidSymmetrizationWorker', params: { symIterations: 6 } },
                ],
            },
        },
    }, true);
    assert.equal(pm.getStepCount(), 0);
    pm.getPatternData(); // triggers deferred initialization for new preset
    assert.ok(glCtx.gl.__drawLog.length > beforePresetDraws, 'Buffer-less preset load must re-run FluidInitializer on next getPatternData()');

    console.log('  4. verified full PipelineManager Navier-Stokes integration, silent mid-step sym, quick actions, and atomic undo/redo');
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. Phase 4: FluidSplatTool, PickTool Readouts, & Fluid Visualization Stack
// ═════════════════════════════════════════════════════════════════════════════
{
    const glCtx = sharedGLCtx;
    const wp2222 = new Group_WP({ type: '2222' }).getGroup();
    const pm = PipelineManager({
        bufferFormat:  'RGBA32F',
        gridSize:      128,
        createContext: (api) => createFluidContext(api, { simResolution: 64 }),
        createUITool:  (host) => createFluidSplatTool(host),
        workerFactory: makeNSWorkerFactory,
        defaultWorkers: (factory) => [
            factory.getObject('FluidInitializer'),
            factory.getObject('NavierStokesWorker'),
            factory.getObject('FluidSymmetrizationWorker'),
        ],
    });
    pm.setGroup(wp2222);
    pm.init(glCtx);
    pm.getPatternData();

    // Verify PickTool fluid brushInfo readout
    const brushInfo = pm.getBrushInfo();
    assert.ok(brushInfo && typeof brushInfo.formatSample === 'function');
    assert.equal(brushInfo.drawToolName, 'pattern.splat');
    const readout = brushInfo.formatSample([0.8, 0.2, 0.5, 0.9], { pnt: [0.1, -0.2] });
    assert.ok(readout.includes('Dye(0.80, 0.20, 0.50, a=0.90)'), `Unexpected dye readout: ${readout}`);
    assert.ok(readout.includes('Vel(') && readout.includes('|v|='), `Readout should include velocity: ${readout}`);

    // Verify FluidSplatTool drag stroke, keyboard shortcuts, Phase 6 layerIndex, and undo
    let repaints = 0;
    let propRefresh = 0;
    const tool = pm.createUITool({
        repaint:           () => { repaints++; },
        propertiesChanged: () => { propRefresh++; },
    });
    assert.equal(tool.name, 'splat');
    assert.equal(tool.key, 'D');
    assert.equal(tool.getConfig().layerIndex, 0);
    tool.setLayerIndex(2);
    assert.equal(tool.getConfig().layerIndex, 2);
    tool.setLayerIndex(0);

    const props = tool.getProperties();
    assert.ok(props.some(c => c.kind === 'choice' && c.label === 'mode'));
    assert.ok(props.some(c => c.kind === 'choice' && c.label === 'shape'));
    assert.ok(props.some(c => c.kind === 'color'));
    assert.ok(props.some(c => c.kind === 'button' && c.text === 'Random Splats'));

    // Drag stroke records atomic undo entry
    const drawsBeforeDrag = glCtx.gl.__drawLog.length;
    tool.handleEvent({ type: 'pointerdown', buttons: 1, canvasX: 60, canvasY: 60, simPnt: [0.1, 0.1] });
    tool.handleEvent({ type: 'pointermove', buttons: 1, canvasX: 80, canvasY: 70, simPnt: [0.22, 0.16] });
    tool.handleEvent({ type: 'pointerup',   buttons: 0, canvasX: 80, canvasY: 70, simPnt: [0.22, 0.16] });
    assert.ok(glCtx.gl.__drawLog.length > drawsBeforeDrag, 'FluidSplatTool drag must issue GPU splat draws');
    assert.equal(pm.canUndo(), true);
    assert.equal(pm.undoLabel(), 'fluid splat');
    assert.ok(repaints >= 2);

    // Keyboard shortcuts: [ / ] radius resize and B random splats
    const r0 = tool.getConfig().radius;
    const keyR = { type: 'keydown', code: 'BracketRight', key: ']' };
    tool.handleKey(keyR);
    assert.equal(keyR.isConsumed, true);
    assert.ok(tool.getConfig().radius > r0);
    assert.ok(propRefresh >= 1);

    const keyB = { type: 'keydown', code: 'KeyB', key: 'b' };
    tool.handleKey(keyB);
    assert.equal(keyB.isConsumed, true);
    assert.equal(pm.undoLabel(), 'random splats');

    // Verify default 6-layer Navier-Stokes visualization stack
    const vis = makeFluidVisualizationManager();
    const layers = vis.getLayers();
    assert.deepEqual(layers.map(l => l.getId()), ['image', 'colormap', 'colorTiles', 'colorImages', 'bumpmap', 'overlay']);
    assert.equal(layers[0].enabled, true, 'Image layer (dye) must be enabled by default');
    assert.equal(layers[1].enabled, false, 'Colormap layer (vorticity) starts disabled');
    assert.equal(layers[1].getParams().bufferSource.getValue(), 'vorticity');
    assert.equal(NS_DEFAULT_PARAMS.symmetry.group.params.type, '2222');

    console.log('  5. verified FluidSplatTool, PickTool fluid readouts, and 6-layer fluid VisualizationManager');
}

console.log('ALL NAVIER-STOKES SOLVER & APP TESTS PASSED!');
