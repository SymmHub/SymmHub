import assert from 'node:assert/strict';
import { createLoadingProgress } from '../../lib/symhublib/LoadingProgress.js';
import {
    programBuilder,
    compileProgramsAsync,
    isProgramCached,
} from '../../lib/symhublib/program_loader.js';

// ── Fake timer harness ────────────────────────────────────────────────────────
function createFakeClock(initialMs = 0) {
    let current = initialMs;
    let nextId = 1;
    const timers = new Map(); // id -> { at, fn }

    const now = () => current;
    const setTimer = (fn, ms) => {
        const id = nextId++;
        timers.set(id, { at: current + Math.max(0, ms), fn });
        return id;
    };
    const clearTimer = (id) => { timers.delete(id); };

    function advance(ms) {
        const target = current + ms;
        while (true) {
            let earliestId = null;
            let earliestAt = Infinity;
            for (const [id, t] of timers) {
                if (t.at <= target && t.at < earliestAt) {
                    earliestAt = t.at;
                    earliestId = id;
                }
            }
            if (earliestId === null) break;
            const t = timers.get(earliestId);
            timers.delete(earliestId);
            current = t.at;
            t.fn();
        }
        current = target;
    }

    return { now, setTimer, clearTimer, advance, pendingCount: () => timers.size };
}

// ── 1. Boot completes in < 1000 ms: progress bar never appears ────────────────
{
    const clock = createFakeClock(100);
    const lp = createLoadingProgress({
        delayMs: 1000,
        doc: null,
        now: clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
    });
    lp.beginBoot('Initializing…');
    assert.equal(lp.getState().visible, false);
    clock.advance(400); // t=500ms
    lp.setBootProgress(0.6, 'Compiling shaders…');
    assert.equal(lp.getState().visible, false);
    clock.advance(300); // t=800ms
    lp.dismissBoot();
    assert.equal(lp.getState().visible, false);
    assert.equal(lp.getState().bootDismissed, true);
    clock.advance(2000);
    assert.equal(lp.getState().visible, false, 'dismissed boot must stay hidden after delay');
}

// ── 2. Boot takes > 1000 ms: appears at 1000 ms with monotonic progress ───────
{
    const clock = createFakeClock(250); // 250ms already spent loading modules
    const lp = createLoadingProgress({
        delayMs: 1000,
        doc: null,
        now: clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
    });
    lp.beginBoot('Initializing…');
    clock.advance(749); // t=999ms
    assert.equal(lp.getState().visible, false, 'must stay hidden before 1000ms');
    clock.advance(1);   // t=1000ms
    assert.equal(lp.getState().visible, true, 'must reveal at 1000ms');

    lp.setBootProgress(0.5, 'Compiling shaders (1/2)…');
    assert.equal(lp.getState().fraction, 0.5);
    assert.equal(lp.getState().status, 'Compiling shaders (1/2)…');

    // Monotonic guard: lower value does not jump bar backwards
    lp.setBootProgress(0.3, 'Still compiling…');
    assert.equal(lp.getState().fraction, 0.5);
    assert.equal(lp.getState().status, 'Still compiling…');

    lp.dismissBoot();
    assert.equal(lp.getState().visible, false);
    assert.equal(lp.getState().bootDismissed, true);
}

// ── 3. Boot error appears immediately (bypasses 1s delay) ─────────────────────
{
    const clock = createFakeClock(0);
    const lp = createLoadingProgress({
        delayMs: 1000,
        doc: null,
        now: clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
    });
    lp.beginBoot('Initializing…');
    assert.equal(lp.getState().visible, false);
    lp.showBootError('WebGL unavailable');
    assert.equal(lp.getState().visible, true);
    assert.equal(lp.getState().phase, 'error');
    assert.equal(lp.getState().error, 'WebGL unavailable');
}

// ── 4. Post-boot floating tasks respect 1s threshold and concurrency ──────────
{
    const clock = createFakeClock(0);
    const lp = createLoadingProgress({
        delayMs: 1000,
        doc: null,
        now: clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
    });
    lp.beginBoot();
    lp.dismissBoot();

    // Fast task (< 1s): never shown
    const fast = lp.beginTask({ title: 'Loading…', status: 'Fast shader…', fraction: 0.2 });
    clock.advance(500);
    assert.equal(lp.getState().visible, false);
    fast.end();
    clock.advance(1000);
    assert.equal(lp.getState().visible, false);

    // Slow overlapping tasks (> 1s): appears at 1000ms, stays up until both finish
    const t1 = lp.beginTask({ title: 'Preparing shaders…', status: 'Transition shader…', fraction: 0.2 });
    clock.advance(600);
    const t2 = lp.beginTask({ title: 'Loading pattern…', status: 'Binary data…', fraction: 0.6 });
    assert.equal(lp.getState().visible, false);
    clock.advance(400); // 1000ms since t1 started
    assert.equal(lp.getState().visible, true);
    assert.equal(lp.getState().phase, 'overlay');
    assert.ok(Math.abs(lp.getState().fraction - 0.4) < 1e-6);

    t1.setProgress(0.8);
    assert.ok(Math.abs(lp.getState().fraction - 0.7) < 1e-6);

    t1.end();
    assert.equal(lp.getState().visible, true, 'must stay visible while t2 is active');
    assert.equal(lp.getState().activeTasks, 1);

    t2.end();
    assert.equal(lp.getState().visible, false, 'must hide once last task ends');
    assert.equal(lp.getState().activeTasks, 0);
}

// ── 5. Mock WebGL2 async parallel & sequential shader compilation ─────────────
function createMockGL({ parallel = true, pollsUntilReady = 2 } = {}) {
    const COMPLETION_STATUS_KHR = 0x91B1;
    let nextObj = 1;
    let linkCalls = 0;
    let compileCalls = 0;
    const shaderSources = new Map();
    const progPolls = new Map();

    const gl = {
        VERTEX_SHADER: 0x8B31,
        FRAGMENT_SHADER: 0x8B30,
        COMPILE_STATUS: 0x8B81,
        LINK_STATUS: 0x8B82,
        ACTIVE_UNIFORMS: 0x8B86,
        ACTIVE_ATTRIBUTES: 0x8B89,
        getExtension(name) {
            if (name === 'KHR_parallel_shader_compile' && parallel) {
                return { COMPLETION_STATUS_KHR };
            }
            return null;
        },
        createShader(type) { return { id: nextObj++, type }; },
        shaderSource(s, src) { shaderSources.set(s, src); },
        compileShader(s) { compileCalls++; s._compiled = true; },
        getShaderParameter(s, p) { return p === gl.COMPILE_STATUS ? true : null; },
        getShaderInfoLog() { return ''; },
        createProgram() { return { id: nextObj++ }; },
        attachShader(p, s) {
            if (!p._shaders) p._shaders = [];
            p._shaders.push(s);
        },
        linkProgram(p) {
            linkCalls++;
            progPolls.set(p, 0);
        },
        getProgramParameter(p, param) {
            if (param === COMPLETION_STATUS_KHR) {
                const count = (progPolls.get(p) || 0) + 1;
                progPolls.set(p, count);
                return count >= pollsUntilReady;
            }
            if (param === gl.LINK_STATUS) return true;
            if (param === gl.ACTIVE_UNIFORMS) return 0;
            if (param === gl.ACTIVE_ATTRIBUTES) return 0;
            return null;
        },
        getProgramInfoLog() { return ''; },
        deleteProgram() {},
        getActiveUniform() { return { name: '' }; },
        getUniformLocation() { return null; },
        getActiveAttrib() { return { name: '' }; },
        getAttribLocation() { return 0; },
        useProgram() {},
    };
    return {
        gl,
        getStats: () => ({ linkCalls, compileCalls, shaderSources }),
    };
}

// 5a. Defines cache separation + parallel async compile
{
    const { gl, getStats } = createMockGL({ parallel: true, pollsUntilReady: 2 });
    const fragObj = {
        getName: () => 'TestFrags',
        vs: 'void main(){ gl_Position = vec4(0.0); }',
        fs: 'void main(){ /* body */ }',
    };
    const baseProg = {
        name: 'Base',
        vs: { frags: [{ obj: fragObj, id: 'vs' }] },
        fs: { frags: [{ obj: fragObj, id: 'fs' }] },
    };
    const transProg = {
        name: 'Trans',
        defines: '#define HAS_TRANSITION 1\n',
        vs: { frags: [{ obj: fragObj, id: 'vs' }] },
        fs: { frags: [{ obj: fragObj, id: 'fs' }] },
    };
    const pb = programBuilder({ base: baseProg, trans: transProg });

    assert.equal(pb.isCompiled(gl, 'base'), false);
    assert.equal(pb.isCompiled(gl, 'trans'), false);

    const progressEvents = [];
    const res = await compileProgramsAsync(gl, [
        { builder: pb, name: 'base', label: 'Base', weight: 1 },
        { builder: pb, name: 'trans', label: 'Trans', weight: 2 },
    ], {
        onProgress: (ev) => progressEvents.push(ev),
    });

    assert.equal(res.compiled, 2);
    assert.equal(res.total, 2);
    assert.equal(pb.isCompiled(gl, 'base'), true);
    assert.equal(pb.isCompiled(gl, 'trans'), true);
    assert.ok(progressEvents.length >= 2, 'must emit progress updates');
    assert.equal(progressEvents[progressEvents.length - 1].done, true);
    assert.equal(progressEvents[progressEvents.length - 1].fraction, 1);

    // Must have linked TWO distinct programs (defines must not collide in cache!)
    assert.equal(getStats().linkCalls, 2);
    const pBase = pb.getProgram(gl, 'base');
    const pTrans = pb.getProgram(gl, 'trans');
    assert.ok(pBase && pTrans);
    assert.notEqual(pBase.program, pTrans.program, 'different defines must produce distinct WebGLPrograms');

    // Second compileProgramsAsync call is an immediate 0-work no-op
    const res2 = await compileProgramsAsync(gl, [
        { builder: pb, name: 'base' },
        { builder: pb, name: 'trans' },
    ]);
    assert.equal(res2.compiled, 0);
    assert.equal(getStats().linkCalls, 2);
}

// 5b. Synchronous getProgram() reuses in-flight async compile job
{
    const { gl, getStats } = createMockGL({ parallel: true, pollsUntilReady: 10 });
    const fragObj = {
        getName: () => 'ReuseFrags',
        vs: 'void main(){ gl_Position = vec4(0.0); }',
        fs: 'void main(){ /* reuse */ }',
    };
    const pb = programBuilder({
        p1: {
            name: 'P1',
            vs: { frags: [{ obj: fragObj, id: 'vs' }] },
            fs: { frags: [{ obj: fragObj, id: 'fs' }] },
        },
    });

    const job = pb.startCompile(gl, 'p1');
    assert.equal(job.done, false);
    assert.equal(getStats().linkCalls, 1);

    // Synchronous call while async job is in flight must finalize & reuse it (no second link!)
    const prog = pb.getProgram(gl, 'p1');
    assert.ok(prog);
    assert.equal(job.done, true);
    assert.equal(getStats().linkCalls, 1);
    assert.equal(isProgramCached(gl, { vs: { frags: [{ obj: fragObj, id: 'vs' }] }, fs: { frags: [{ obj: fragObj, id: 'fs' }] } }), true);
}

// 5c. Sequential fallback without KHR_parallel_shader_compile
{
    const { gl, getStats } = createMockGL({ parallel: false });
    const fragObj = {
        getName: () => 'SeqFrags',
        vs: 'void main(){ gl_Position = vec4(0.0); }',
        fs1: 'void main(){ /* 1 */ }',
        fs2: 'void main(){ /* 2 */ }',
    };
    const pb = programBuilder({
        a: { name: 'A', vs: { frags: [{ obj: fragObj, id: 'vs' }] }, fs: { frags: [{ obj: fragObj, id: 'fs1' }] } },
        b: { name: 'B', vs: { frags: [{ obj: fragObj, id: 'vs' }] }, fs: { frags: [{ obj: fragObj, id: 'fs2' }] } },
    });

    const events = [];
    const res = await compileProgramsAsync(gl, [
        { builder: pb, name: 'a', label: 'Shader A' },
        { builder: pb, name: 'b', label: 'Shader B' },
    ], { onProgress: (ev) => events.push(ev) });

    assert.equal(res.compiled, 2);
    assert.equal(getStats().linkCalls, 2);
    assert.equal(events[events.length - 1].done, true);
    assert.equal(pb.isCompiled(gl, 'a'), true);
    assert.equal(pb.isCompiled(gl, 'b'), true);
}

console.log('loading_progress.mjs: all assertions passed');
