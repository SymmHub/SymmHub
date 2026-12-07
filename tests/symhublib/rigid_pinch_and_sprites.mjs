/*
  Tests for rigid trackpad/pinch navigation and register-safe sprite shaders:

    node tests/symhublib/rigid_pinch_and_sprites.mjs
*/

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const storage = { getItem: () => null, setItem(){}, removeItem(){} };
globalThis.localStorage = globalThis.localStorage || storage;
globalThis.window = globalThis.window || { addEventListener(){}, localStorage: storage };

const { InversiveNavigator } = await import('../../lib/symhublib/InversiveNavigator.js');
const { ColorSymPrograms } = await import('../../lib/symhublib/ColorSymPrograms.js');
const { VisualizationColorSym } = await import('../../lib/symhublib/VisualizationColorSym.js');
const { transformGroup } = await import('../../lib/symhublib/sym_utils.js');
const { Group_WP, Group_KLM, Group_Spherical } = await import('../../lib/grouplib/grouplib.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

let failed = 0, checks = 0;
function check(ok, what) {
    checks++;
    if (!ok) {
        failed++;
        console.log('FAILED: ' + what);
    }
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

function makeNav(more = {}, initMore = {}) {
    const canvas = { width: 800, height: 500, clientWidth: 800, clientHeight: 500 };
    let changes = 0;
    const nav = new InversiveNavigator({});
    nav.init({ canvas, onChanged() { changes++; }, ...initMore });
    nav.setParamsMap({
        mode: 'euclidean',
        euclidean: { centerX: 0.1, centerY: 0.2, zoom: 1.5, angle: 0, aspect: 500 / 800 },
        inversive: { enabled: false, itrans: [], poleSet: false, poleX: 0, poleY: 0, anchored: null },
        spherical: { enabled: false },
        ...more,
    }, true);
    nav.documentLoaded();
    changes = 0;
    return { nav, canvas, getChanges: () => changes };
}

function wheelEvt(dx, dy, opts = {}) {
    return {
        type: 'wheel',
        deltaX: dx,
        deltaY: dy,
        deltaMode: opts.deltaMode ?? 0,
        canvasX: opts.canvasX ?? 400,
        canvasY: opts.canvasY ?? 250,
        ctrlKey: !!opts.ctrlKey,
        shiftKey: !!opts.shiftKey,
        altKey: !!opts.altKey,
        metaKey: !!opts.metaKey,
        // the Orientation tool's event: plain gestures make the mode's motions (D1 b, docs/navigation_modes_plan.md)
        navigatorTool: !!opts.navigatorTool,
        preventDefault() {},
    };
}

// 1. Default animation option stays enabled (matches SymRenderer & upstream presets)
{
    const nav = new InversiveNavigator({});
    check(nav.config.options.animation === true, 'default options.animation is true');
}

// 2. Continuous trackpad/pinch wheel is rigid even with animation=true;
//    discrete notched mouse wheel respects options.animation
{
    const { nav, getChanges } = makeNav({ options: { animation: true } });
    const startWorld = nav.canvasTransform.screen2world([250, 180]);
    nav.onWheel(wheelEvt(48, -32));
    check(nav.mAnimatedPointer === null || nav.mAnimatedPointer === undefined,
        'continuous 2D trackpad scroll creates no AnimatedPointer');
    check(getChanges() === 1, 'trackpad scroll triggers synchronous change notification');
    const afterWorld = nav.canvasTransform.screen2world([250 - 48, 180 + 32]);
    check(
        near(afterWorld[0], startWorld[0], 1e-9) && near(afterWorld[1], startWorld[1], 1e-9),
        'Euclidean trackpad scroll moves world 1:1 with delta'
    );
    // Reverse restores original transform exactly
    nav.onWheel(wheelEvt(-48, 32));
    const backWorld = nav.canvasTransform.screen2world([250, 180]);
    check(
        near(backWorld[0], startWorld[0], 1e-9) && near(backWorld[1], startWorld[1], 1e-9),
        'Euclidean reverse trackpad scroll returns cleanly with zero elastic tail'
    );
    // Mid-gesture vertical flick hitting -100 px stays rigid (continuous latch)
    nav.onWheel(wheelEvt(0, -100));
    check(nav.mAnimatedPointer === null, 'mid-gesture trackpad flick hitting -100px stays synchronous');
    nav.onWheel(wheelEvt(0, 100));
    const backWorld2 = nav.canvasTransform.screen2world([250, 180]);
    check(
        near(backWorld2[0], startWorld[0], 1e-9) && near(backWorld2[1], startWorld[1], 1e-9),
        'latched trackpad vertical flick reverses cleanly'
    );
    // Trackpad pinch-zoom (ctrlKey + small delta) is also synchronous
    const zoom0 = nav.config.euclidean.zoom;
    nav.onWheel(wheelEvt(0, -4.5, { ctrlKey: true }));
    check(nav.mAnimatedPointer === null && nav.config.euclidean.zoom !== zoom0,
        'trackpad pinch-zoom (ctrlKey + fractional delta) is synchronous');
}

// 2b. Discrete notched mouse wheel uses AnimatedPointer when animation=true, synchronous when false
{
    const { nav } = makeNav({ options: { animation: true } });
    const startWorld = nav.canvasTransform.screen2world([250, 180]);
    nav.getUniforms({}, 0);
    nav.onWheel(wheelEvt(0, -120, { deltaMode: 0 }));
    check(!!nav.mAnimatedPointer, 'discrete mouse wheel notch (deltaY=-120) uses AnimatedPointer when animation=true');
    // Smoothly advances across frames
    nav.getUniforms({}, 16);
    nav.getUniforms({}, 120);
    const midWorld = nav.canvasTransform.screen2world([250, 180]);
    check(!near(midWorld[1], startWorld[1], 1e-6), 'discrete mouse wheel animates smoothly across frames');
    // Switching to a continuous trackpad event flushes pending wheel animation and goes synchronous
    nav.onWheel(wheelEvt(12, -8));
    check(nav.mAnimatedPointer === null, 'continuous trackpad scroll flushes and clears prior mouse-wheel AnimatedPointer');
    // Line-mode wheel (Firefox mouse wheel) also uses AnimatedPointer when animation=true
    const { nav: navLine } = makeNav({ options: { animation: true } });
    navLine.onWheel(wheelEvt(0, -3, { deltaMode: 1 }));
    check(!!navLine.mAnimatedPointer, 'line-mode mouse wheel (deltaMode=1) uses AnimatedPointer when animation=true');
    navLine.onPointerCancel({});
    // Disabling animation makes discrete mouse wheel synchronous
    const { nav: navOff } = makeNav({ options: { animation: false } });
    const w0 = navOff.canvasTransform.screen2world([250, 180]);
    navOff.onWheel(wheelEvt(0, -120, { deltaMode: 0 }));
    const w1 = navOff.canvasTransform.screen2world([250, 180 + 120]);
    check(navOff.mAnimatedPointer === null && near(w1[0], w0[0], 1e-9) && near(w1[1], w0[1], 1e-9),
        'discrete mouse wheel is synchronous when options.animation=false');
}

// 3. Hyperbolic wheel move is anchored at canvas/disk center (zero off-center cursor holonomy)
{
    const { nav } = makeNav({
        mode: 'hyperbolic',
        inversive: { enabled: true, itrans: [], poleSet: false, poleX: 0, poleY: 0, anchored: null },
        options: { animation: true },
    });
    const probe = nav.canvasTransform.screen2world([580, 390]);
    // Continuous vertical trackpad scroll at an off-center cursor point forward and back
    nav.onWheel(wheelEvt(0, -36, { navigatorTool: true, canvasX: 640, canvasY: 410 }));
    nav.onWheel(wheelEvt(0, 36, { navigatorTool: true, canvasX: 640, canvasY: 410 }));
    const uni = nav.getUniforms({}, 0);
    check(!!uni, 'hyperbolic wheel move roundtrip runs cleanly');
    const itrans = nav.config.inversive.itrans || [];
    const worldBack = nav.canvasTransform.screen2world([580, 390]);
    check(near(worldBack[0], probe[0], 1e-9) && near(worldBack[1], probe[1], 1e-9), 'canvas unchanged by geometry move');
    const centerWorld = nav.screenToWorld([400, 250]).pnt;
    nav.onWheel(wheelEvt(0, -36, { navigatorTool: true, canvasX: 640, canvasY: 410 }));
    const movedWorld = nav.screenToWorld([400, 250]).pnt;
    nav.onWheel(wheelEvt(0, 36, { navigatorTool: true, canvasX: 640, canvasY: 410 }));
    const backWorld2 = nav.screenToWorld([400, 250]).pnt;
    check(
        near(backWorld2[0], centerWorld[0], 1e-6) && near(backWorld2[1], centerWorld[1], 1e-6),
        `hyperbolic vertical wheel forward+back restores center (${backWorld2} vs ${centerWorld})`
    );
    check(
        !near(movedWorld[0], centerWorld[0], 1e-6) || !near(movedWorld[1], centerWorld[1], 1e-6),
        'hyperbolic vertical wheel actually moved view before reversal'
    );
    check(Array.isArray(itrans), 'itrans array remains valid');
}

// 3b. Framed hyperbolic wheel move (shifted/scaled absolute where [0,0] is outside or on the rim)
//     and zoomed-in rim view keep 1:1 scroll speed and exact forward+reverse cancellation
{
    const baseHyp = new Group_KLM({ K: 2, L: 3, M: 7 }).getGroup();

    // Case 1: Shifted & scaled hyperbolic disk centered at (2.5, -1.0), r = 0.8 (world [0,0] is completely outside)
    const shiftedHyp = transformGroup(baseHyp, { translationX: 2.5, translationY: -1.0, rotation: 0, scale: 0.8 });
    {
        const { nav } = makeNav({
            mode: 'hyperbolic',
            options: { animation: false },
            euclidean: { centerX: 2.5, centerY: -1.0, zoom: 1.0, angle: 0, aspect: 500 / 800 },
            inversive: { enabled: true, itrans: [], poleSet: false, poleX: 0, poleY: 0, anchored: null },
        }, { groupMaker: { getGroup: () => shiftedHyp } });
        check(!!nav.modelFrame('hyperbolic'), 'shifted hyperbolic group has non-null modelFrame T');
        const pCenter0 = nav.screenToWorld([400, 250]).pnt;
        const pProbe0  = nav.screenToWorld([460, 210]).pnt;
        nav.onWheel(wheelEvt(0, -120, { navigatorTool: true, canvasX: 640, canvasY: 410 }));
        const pCenter1 = nav.screenToWorld([400, 250]).pnt;
        check(Math.hypot(pCenter1[0] - pCenter0[0], pCenter1[1] - pCenter0[1]) > 0.05,
            `shifted hyperbolic wheel actually moves view (${pCenter0} -> ${pCenter1})`);
        nav.onWheel(wheelEvt(0, 120, { navigatorTool: true, canvasX: 640, canvasY: 410 }));
        const pCenter2 = nav.screenToWorld([400, 250]).pnt;
        const pProbe2  = nav.screenToWorld([460, 210]).pnt;
        check(near(pCenter2[0], pCenter0[0], 1e-8) && near(pCenter2[1], pCenter0[1], 1e-8),
            `shifted hyperbolic wheel roundtrip restores center (${pCenter2} vs ${pCenter0})`);
        check(near(pProbe2[0], pProbe0[0], 1e-8) && near(pProbe2[1], pProbe0[1], 1e-8),
            `shifted hyperbolic wheel roundtrip has zero holonomy rotation (${pProbe2} vs ${pProbe0})`);
    }

    // Case 2: Canvas centered at [0, 0] (outside shifted disk) falls back to the disk's view center
    {
        const { nav } = makeNav({
            mode: 'hyperbolic',
            options: { animation: false },
            euclidean: { centerX: 0, centerY: 0, zoom: 0.25, angle: 0, aspect: 500 / 800 },
            inversive: { enabled: true, itrans: [], poleSet: false, poleX: 0, poleY: 0, anchored: null },
        }, { groupMaker: { getGroup: () => shiftedHyp } });
        const diskScreen = nav.canvasTransform.world2screen([2.5, -1.0]);
        const before = nav.screenToWorld(diskScreen).pnt;
        nav.onWheel(wheelEvt(0, -100, { navigatorTool: true, canvasX: 400, canvasY: 250 }));
        const mid = nav.screenToWorld(diskScreen).pnt;
        check(Math.hypot(mid[0] - before[0], mid[1] - before[1]) > 0.05,
            'shifted hyperbolic wheel still moves disk when canvas center [0,0] is outside disk');
        nav.onWheel(wheelEvt(0, 100, { navigatorTool: true, canvasX: 400, canvasY: 250 }));
        const after = nav.screenToWorld(diskScreen).pnt;
        check(near(after[0], before[0], 1e-8) && near(after[1], before[1], 1e-8),
            'shifted hyperbolic wheel reverses cleanly when canvas center is outside disk');
    }

    // Case 3: Absolute circle rim passes right through [0, 0] (center (1, 0), r = 1)
    const rimHyp = transformGroup(baseHyp, { translationX: 1.0, translationY: 0, rotation: 0, scale: 1.0 });
    {
        const { nav } = makeNav({
            mode: 'hyperbolic',
            options: { animation: false },
            euclidean: { centerX: 1.0, centerY: 0, zoom: 1.0, angle: 0, aspect: 500 / 800 },
            inversive: { enabled: true, itrans: [], poleSet: false, poleX: 0, poleY: 0, anchored: null },
        }, { groupMaker: { getGroup: () => rimHyp } });
        const before = nav.screenToWorld([400, 250]).pnt;
        nav.onWheel(wheelEvt(0, -120, { navigatorTool: true, canvasX: 600, canvasY: 380 }));
        const mid = nav.screenToWorld([400, 250]).pnt;
        check(Math.hypot(mid[0] - before[0], mid[1] - before[1]) > 0.05,
            'hyperbolic wheel works when absolute rim passes through world [0,0]');
        nav.onWheel(wheelEvt(0, 120, { navigatorTool: true, canvasX: 600, canvasY: 380 }));
        const after = nav.screenToWorld([400, 250]).pnt;
        check(near(after[0], before[0], 1e-8) && near(after[1], before[1], 1e-8),
            'rim-through-origin hyperbolic wheel reverses cleanly');
    }

    // Case 4: Zoomed in near the rim of the unit disk keeps ~1:1 screen step speed and exact reversal
    {
        const { nav } = makeNav({
            mode: 'hyperbolic',
            euclidean: { centerX: 0.92, centerY: 0, zoom: 15, angle: 0, aspect: 500 / 800 },
            inversive: { enabled: true, itrans: [], poleSet: false, poleX: 0, poleY: 0, anchored: null },
        }, { groupMaker: { getGroup: () => baseHyp } });
        const wCenter0 = nav.screenToWorld([400, 250]).pnt;
        const expectedWorldStep = 40 * nav.canvasTransform.getPixelSize();
        nav.onWheel(wheelEvt(0, -40, { navigatorTool: true, canvasX: 550, canvasY: 350 }));
        const wCenter1 = nav.screenToWorld([400, 250]).pnt;
        const moved = Math.hypot(wCenter1[0] - wCenter0[0], wCenter1[1] - wCenter0[1]);
        // At r = 0.92, origin-anchored would move ~0.15x of expectedWorldStep; canvas-centered moves ~1.0x
        check(moved > 0.7 * expectedWorldStep && moved < 1.3 * expectedWorldStep,
            `zoomed-in rim hyperbolic wheel tracks ~1:1 screen speed (moved ${moved.toExponential(3)} vs expected ${expectedWorldStep.toExponential(3)})`);
        nav.onWheel(wheelEvt(0, 40, { navigatorTool: true, canvasX: 550, canvasY: 350 }));
        const wCenter2 = nav.screenToWorld([400, 250]).pnt;
        check(near(wCenter2[0], wCenter0[0], 1e-8) && near(wCenter2[1], wCenter0[1], 1e-8),
            `zoomed-in rim hyperbolic wheel roundtrip restores center (${wCenter2} vs ${wCenter0})`);
    }

    // Case 5: Framed spherical wheel move reverses cleanly
    const sphGroup = new Group_Spherical({ type: '532' }).getGroup();
    {
        const { nav } = makeNav({
            mode: 'spherical',
            options: { animation: false },
            euclidean: { centerX: 0, centerY: 0, zoom: 1.0, angle: 0, aspect: 500 / 800 },
            inversive: { enabled: true, itrans: [], poleSet: false, poleX: 0, poleY: 0, anchored: null },
            spherical: { enabled: true },
        }, { groupMaker: { getGroup: () => sphGroup } });
        // First move creates non-empty itrans so subsequent moves have T != null
        nav.onWheel(wheelEvt(80, -60, { navigatorTool: true, canvasX: 500, canvasY: 300 }));
        check(!!nav.modelFrame('spherical'), 'spherical group after first move has non-null modelFrame T');
        const p0 = nav.screenToWorld([400, 250]).pnt;
        const q0 = nav.screenToWorld([470, 210]).pnt;
        nav.onWheel(wheelEvt(0, -120, { navigatorTool: true, canvasX: 600, canvasY: 380 }));
        nav.onWheel(wheelEvt(0, 120, { navigatorTool: true, canvasX: 600, canvasY: 380 }));
        const p1 = nav.screenToWorld([400, 250]).pnt;
        const q1 = nav.screenToWorld([470, 210]).pnt;
        check(near(p1[0], p0[0], 1e-8) && near(p1[1], p0[1], 1e-8) &&
              near(q1[0], q0[0], 1e-8) && near(q1[1], q0[1], 1e-8),
            'framed spherical wheel forward+reverse restores sphere exactly');
    }
}

// 4. Two-finger touch pan + pinch zoom tracks both finger points rigidly
{
    const { nav } = makeNav();
    const f1a = [200, 180], f2a = [500, 280];
    const midA = [0.5 * (f1a[0] + f2a[0]), 0.5 * (f1a[1] + f2a[1])];
    const distA = Math.hypot(f2a[0] - f1a[0], f2a[1] - f1a[1]);
    const w1Before = nav.canvasTransform.screen2world(f1a);
    const w2Before = nav.canvasTransform.screen2world(f2a);

    // Move midpoint by (+65, -40) while scaling distance by 1.35x
    const f1b = [f1a[0] + 65 - 0.175 * (f2a[0] - f1a[0]), f1a[1] - 40 - 0.175 * (f2a[1] - f1a[1])];
    const f2b = [f2a[0] + 65 + 0.175 * (f2a[0] - f1a[0]), f2a[1] - 40 + 0.175 * (f2a[1] - f1a[1])];
    const midB = [0.5 * (f1b[0] + f2b[0]), 0.5 * (f1b[1] + f2b[1])];
    const distB = Math.hypot(f2b[0] - f1b[0], f2b[1] - f1b[1]);

    nav.onPinchStart();
    nav.onPinchPan(midB[0] - midA[0], midB[1] - midA[1], midA[0], midA[1], midB[0], midB[1]);
    nav.onPinchZoom(distB / distA, midB[0], midB[1]);
    nav.onPinchEnd();

    const w1After = nav.canvasTransform.screen2world(f1b);
    const w2After = nav.canvasTransform.screen2world(f2b);
    check(
        near(w1After[0], w1Before[0], 1e-9) && near(w1After[1], w1Before[1], 1e-9),
        `finger 1 tracks 1:1 through simultaneous pan+zoom (${w1After} vs ${w1Before})`
    );
    check(
        near(w2After[0], w2Before[0], 1e-9) && near(w2After[1], w2Before[1], 1e-9),
        `finger 2 tracks 1:1 through simultaneous pan+zoom (${w2After} vs ${w2Before})`
    );
}

// 5. Spherical two-finger pan stays finite and reversible
{
    const { nav } = makeNav({
        mode: 'spherical',
        inversive: { enabled: true, itrans: [], poleSet: false, poleX: 0, poleY: 0, anchored: null },
        spherical: { enabled: true },
    });
    nav.onPinchStart();
    nav.onPinchPan(30, -20, 400, 250, 430, 230);
    nav.onPinchPan(-30, 20, 430, 230, 400, 250);
    nav.onPinchEnd();
    const center = nav.canvasTransform.screen2world([400, 250]);
    check(Number.isFinite(center[0]) && Number.isFinite(center[1]), 'spherical onPinchPan stays finite');
}

// 6. ColorSymPrograms & GLSL shader optimization invariants
{
    check(typeof ColorSymPrograms.getProgram === 'function', 'ColorSymPrograms exports programBuilder');
    const progSrc = fs.readFileSync(path.join(ROOT, 'lib/symhublib/ColorSymPrograms.js'), 'utf8');
    // NO_PLAIN_FOLD (e259c653): the inline programs fold through permutations24 only,
    // the plain iToFundamentalDomainSampler is left out of them (mobile GLSL compilers)
    check(/BASE_DEFINES\s*=\s*'#define USE_GLOBAL_UPERM 1\\n#define NO_PLAIN_FOLD 1\\n'/.test(progSrc),
        'ColorSymPrograms defines USE_GLOBAL_UPERM + NO_PLAIN_FOLD in BASE_DEFINES');
    check(/TRANS_DEFINES\s*=\s*'#define USE_GLOBAL_UPERM 1\\n#define NO_PLAIN_FOLD 1\\n#define HAS_TRANSITION 1\\n'/.test(progSrc),
        'ColorSymPrograms defines USE_GLOBAL_UPERM + NO_PLAIN_FOLD + HAS_TRANSITION in TRANS_DEFINES');
    check(progSrc.includes('defines: BASE_DEFINES') && progSrc.includes('defines: TRANS_DEFINES'),
        'ColorSymPrograms wires BASE_DEFINES and TRANS_DEFINES to programs');

    const spritesSrc = fs.readFileSync(path.join(ROOT, 'lib/shaders/colorImageSprites.glsl.mjs'), 'utf8');
    check(!/\btpos\b|\btscale\b|\btperm\b|\bcolorBuf\b|\bzBuf\b|\bsortHits\b/.test(spritesSrc),
        'colorImageSprites shader has no local spill arrays or sortHits');
    check(/TRANS_FIELD_SPRITE_SELF/.test(spritesSrc) && /HAS_TRANSITION/.test(spritesSrc),
        'colorImageSprites shader preserves HAS_TRANSITION morph paths');

    const permSrc = fs.readFileSync(path.join(ROOT, 'lib/shaders/permutations24.glsl.mjs'), 'utf8');
    check(/#ifdef USE_GLOBAL_UPERM/.test(permSrc) && /permSize <= 6u/.test(permSrc),
        'permutations24 shader has USE_GLOBAL_UPERM zero-copy path and 6-elem bit-shift fast path');
}

// 7. Sprite packing cache invalidation on imageId coset swaps + interactive FBO draw target
{
    let nextId = 1;
    let boundTex2D = null;
    let readFbo = null;
    let drawFbo = null;
    let blendEnabled = false;
    let lastViewport = [0, 0, 0, 0];
    let lastClearColor = [0, 0, 0, 0];
    const texUploads = [];
    const glOps = [];
    const compiledShaders = [];

    const mockGl = {
        TEXTURE_2D: 0x0DE1,
        TEXTURE_2D_ARRAY: 0x8C1A,
        RGBA: 0x1908,
        RGBA8: 0x8058,
        RGBA32F: 0x8814,
        RGBA32UI: 0x8D70,
        RGBA_INTEGER: 0x8D99,
        FLOAT: 0x1406,
        UNSIGNED_BYTE: 0x1401,
        UNSIGNED_INT: 0x1405,
        UNSIGNED_SHORT: 0x1403,
        NEAREST: 0x2600,
        LINEAR: 0x2601,
        LINEAR_MIPMAP_LINEAR: 0x2703,
        CLAMP_TO_EDGE: 0x812F,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        UNPACK_ALIGNMENT: 0x0CF5,
        VERTEX_SHADER: 0x8B31,
        FRAGMENT_SHADER: 0x8B30,
        COMPILE_STATUS: 0x8B81,
        LINK_STATUS: 0x8B82,
        ACTIVE_UNIFORMS: 0x8B86,
        ACTIVE_ATTRIBUTES: 0x8B89,
        ARRAY_BUFFER: 0x8892,
        ELEMENT_ARRAY_BUFFER: 0x8893,
        STATIC_DRAW: 0x88E4,
        TRIANGLES: 0x0004,
        FRAMEBUFFER: 0x8D40,
        READ_FRAMEBUFFER: 0x8CA8,
        DRAW_FRAMEBUFFER: 0x8CA9,
        COLOR_ATTACHMENT0: 0x8CE0,
        COLOR_BUFFER_BIT: 0x4000,
        BLEND: 0x0BE2,
        ONE: 1,
        ONE_MINUS_SRC_ALPHA: 0x0303,
        getExtension() { return null; },
        createTexture() { return { id: nextId++, kind: 'tex' }; },
        bindTexture(target, tex) { if (target === this.TEXTURE_2D) boundTex2D = tex; },
        texParameteri() {},
        pixelStorei() {},
        texImage2D(target, level, internalFormat, width, height, border, format, type, data) {
            texUploads.push({
                tex: boundTex2D,
                internalFormat,
                width,
                height,
                data: data ? new data.constructor(data) : null,
            });
        },
        createShader(type) { return { id: nextId++, kind: 'shader', type, src: '' }; },
        shaderSource(shader, src) { shader.src = src; },
        compileShader(shader) { compiledShaders.push({ type: shader.type, src: shader.src }); },
        getShaderParameter() { return true; },
        getShaderInfoLog() { return ''; },
        createProgram() { return { id: nextId++, kind: 'prog' }; },
        attachShader() {},
        linkProgram() {},
        getProgramParameter(p, pname) {
            if (pname === this.LINK_STATUS) return true;
            return 0;
        },
        getProgramInfoLog() { return ''; },
        getUniformLocation() { return null; },
        useProgram() {},
        createBuffer() { return { id: nextId++, kind: 'buf' }; },
        bindBuffer() {},
        bufferData() {},
        vertexAttribPointer() {},
        enableVertexAttribArray() {},
        createFramebuffer() { return { id: nextId++, kind: 'fbo' }; },
        bindFramebuffer(target, fbo) {
            if (target === this.FRAMEBUFFER) { readFbo = fbo; drawFbo = fbo; }
            else if (target === this.READ_FRAMEBUFFER) { readFbo = fbo; }
            else if (target === this.DRAW_FRAMEBUFFER) { drawFbo = fbo; }
        },
        framebufferTexture2D() {},
        blitFramebuffer(sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1) {
            glOps.push({ op: 'blit', readFbo, drawFbo, src: [sx1, sy1], dst: [dx1, dy1] });
        },
        clearColor(r, g, b, a) { lastClearColor = [r, g, b, a]; },
        clear(mask) {
            glOps.push({ op: 'clear', drawFbo, mask, color: lastClearColor.slice() });
        },
        drawElements() {
            glOps.push({ op: 'draw', drawFbo, blend: blendEnabled, viewport: lastViewport.slice() });
        },
        viewport(x, y, w, h) { lastViewport = [x, y, w, h]; },
        blendFunc() {},
        enable(cap) { if (cap === this.BLEND) blendEnabled = true; },
        disable(cap) { if (cap === this.BLEND) blendEnabled = false; },
    };

    const group = new Group_WP({ type: '632' }).getGroup();
    const vis = VisualizationColorSym({
        config: {
            imageId: 'layer1 layer2',
            permutations: 'bac cba',
            useCrown: false,
        },
    });
    vis.init({ glCtx: { gl: mockGl }, onChange() {} });

    const spriteData = {
        texture: { id: 9001 },
        heightTexture: { id: 9002 },
        sdfTexture: { id: 9003 },
        size: 256,
        ensureMipmaps() {},
        sprites: [
            { id: 's1', index: 0, layerId: 'layer1', names: ['layer1', 's1'], opacity: 1, box: { cx: 0.1, cy: 0.1, half: 0.2 }, slot: 0, word: '', depth: 0, heightScale: 0 },
            { id: 's2', index: 1, layerId: 'layer2', names: ['layer2', 's2'], opacity: 1, box: { cx: 0.2, cy: 0.2, half: 0.2 }, slot: 0, word: '', depth: 0, heightScale: 0 },
        ],
    };
    const patternData = { getSprites: () => spriteData, getMainBuffer: () => null };
    const renderOnce = ({ canvas = { width: 800, height: 600 }, interactive = false, centerX = 0 } = {}) => {
        texUploads.length = 0;
        glOps.length = 0;
        vis.render({
            patternData,
            dataBuffer: null,
            group,
            canvas,
            interactive,
            useSymmetry: true,
            navigatorUni: { u_center: [centerX, 0], u_scale: 1, u_aspect: canvas.height / canvas.width, u_pixelSize: 2 / canvas.width },
            renderUni: { uSymmetry: true, uGroupData: { id: 9004 }, uIterations: 40 },
        });
    };
    const latestIntBuf = () => texUploads.find(u => u.internalFormat === mockGl.RGBA32UI && u.width >= 64)?.data || null;
    const spriteUploads = () => texUploads.filter(u => u.internalFormat === mockGl.RGBA32F || (u.internalFormat === mockGl.RGBA32UI && u.width >= 64));

    // 7a. Initial render packs and uploads tile/float/int textures
    renderOnce();
    check(spriteUploads().length === 3, `initial sprite render uploads 3 packed textures (got ${spriteUploads().length})`);
    const int1 = latestIntBuf();
    check(!!int1 && (int1[2] >>> 8) === 0b1 && (int1[6] >>> 8) === 0xFFFFFE,
        `layer1/layer2 coset masks match 'layer1 layer2' (${int1 ? [int1[2] >>> 8, int1[6] >>> 8] : null})`);

    // 7b. Pan frame with identical sprite/imageId state hits cache (0 uploads)
    renderOnce({ centerX: 0.5 });
    check(spriteUploads().length === 0, `pan frame reuses cached sprite textures (got ${spriteUploads().length} uploads)`);

    // 7c. Swapping 'layer1 layer2' -> 'layer2 layer1' (same count, same sprites) invalidates cache and updates coset masks
    vis.getParams().imageId.setValue('layer2 layer1');
    renderOnce({ centerX: 0.5 });
    check(spriteUploads().length === 3, `swapping imageId cosets invalidates sprite cache (got ${spriteUploads().length} uploads)`);
    const int2 = latestIntBuf();
    check(!!int2 && (int2[2] >>> 8) === 0xFFFFFE && (int2[6] >>> 8) === 0b1,
        `swapped coset masks match 'layer2 layer1' (${int2 ? [int2[2] >>> 8, int2[6] >>> 8] : null})`);

    // 7d. Swapping '- layer1+layer2' -> 'layer1+layer2 -' also invalidates cache
    vis.getParams().imageId.setValue('- layer1+layer2');
    renderOnce();
    const int3 = latestIntBuf();
    check(!!int3 && (int3[2] >>> 8) === 0xFFFFFE && (int3[6] >>> 8) === 0xFFFFFE,
        `'- layer1+layer2' masks both sprites to cosets 1..23`);
    vis.getParams().imageId.setValue('layer1+layer2 -');
    renderOnce();
    check(spriteUploads().length === 3, `swapping '- layer1+layer2' -> 'layer1+layer2 -' invalidates cache`);
    const int4 = latestIntBuf();
    check(!!int4 && (int4[2] >>> 8) === 0b1 && (int4[6] >>> 8) === 0b1,
        `'layer1+layer2 -' masks both sprites to coset 0`);

    // 7e. Large interactive canvas renders sprites into a cleared transparent FBO, then alpha-blends
    //     over the full-resolution default framebuffer (no blitFramebuffer readback / blurring of lower layers)
    renderOnce({ canvas: { width: 2560, height: 1600 }, interactive: true });
    check(spriteUploads().length === 0, 'interactive FBO pan reuses cached sprite textures');
    const clears = glOps.filter(o => o.op === 'clear');
    const draws  = glOps.filter(o => o.op === 'draw');
    const blits  = glOps.filter(o => o.op === 'blit');
    check(blits.length === 0, 'interactive FBO uses alpha-blended composite with zero blitFramebuffer readback');
    check(draws.length === 2, `interactive FBO executes sprite pass + composite pass (got ${draws.length})`);
    check(clears.length === 1 && clears[0].drawFbo === draws[0].drawFbo &&
          clears[0].color.every(v => v === 0),
        'interactive FBO clears offscreen FBO to transparent (0,0,0,0) before sprite pass');
    check(draws[0].drawFbo !== null && draws[0].blend === false &&
          draws[0].viewport[2] < 2560 && draws[0].viewport[3] < 1600,
        'pass 1 renders sprites into reduced-res offscreen FBO without blending');
    check(draws[1].drawFbo === null && draws[1].blend === true &&
          draws[1].viewport[2] === 2560 && draws[1].viewport[3] === 1600,
        'pass 2 alpha-blends offscreen FBO over full-res default framebuffer');

    // 7f. Configurable sorting size (default 4; changing recompiles shader with #define MAX_HITS N and caches variants)
    check(vis.getParams().sortSize.getValue() === 4, 'default sortSize parameter is 4');
    check(!!vis.getPanelParams().sortSize, 'sortSize is exposed in rendering panel params');
    check(vis.getRequiredPrograms({ hasSprites: true })[0].name === 'colorImageSprites',
        'default sortSize=4 uses base colorImageSprites program');

    compiledShaders.length = 0;
    vis.getParams().sortSize.setValue(12);
    check(vis.getRequiredPrograms({ hasSprites: true })[0].name === 'colorImageSprites_sort12',
        'sortSize=12 selects colorImageSprites_sort12 variant');
    check(!ColorSymPrograms.isCompiled(mockGl, 'colorImageSprites_sort12'),
        'colorImageSprites_sort12 is uncompiled before first render');
    renderOnce();
    const fs12 = compiledShaders.find(s => s.type === mockGl.FRAGMENT_SHADER);
    check(!!fs12 && /#define MAX_HITS 12\b/.test(fs12.src),
        'changing sortSize to 12 compiles fragment shader with #define MAX_HITS 12');
    check(spriteUploads().length === 0, 'changing sortSize reuses cached sprite data textures');
    check(ColorSymPrograms.isCompiled(mockGl, 'colorImageSprites_sort12'),
        'colorImageSprites_sort12 is cached after compilation');

    // Switching back to 4 and back to 12 reuses cached programs with zero recompilation
    compiledShaders.length = 0;
    vis.getParams().sortSize.setValue(4);
    renderOnce();
    vis.getParams().sortSize.setValue(12);
    renderOnce();
    check(compiledShaders.length === 0, 'switching between cached sortSize 4 and 12 triggers 0 shader compiles');

    // Out-of-range values clamp cleanly into [1, 32]
    vis.getParams().sortSize.setValue(0);
    check(vis.getParams().sortSize.getValue() === 1, 'sortSize clamps lower bound to 1');
    vis.getParams().sortSize.setValue(99);
    check(vis.getParams().sortSize.getValue() === 32, 'sortSize clamps upper bound to 32');
}

console.log(`rigid_pinch_and_sprites: ${checks} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);
