/*
  Tests for rigid trackpad/pinch navigation and register-safe sprite shaders:

    node tests/symhublib/rigid_pinch_and_sprites.mjs
*/

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

globalThis.window = globalThis.window || { addEventListener(){}, localStorage: { getItem: () => null, setItem(){} } };

const { InversiveNavigator } = await import('../../lib/symhublib/InversiveNavigator.js');
const { ColorSymPrograms } = await import('../../lib/symhublib/ColorSymPrograms.js');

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

function makeNav(more = {}) {
    const canvas = { width: 800, height: 500, clientWidth: 800, clientHeight: 500 };
    let changes = 0;
    const nav = new InversiveNavigator({});
    nav.init({ canvas, onChanged() { changes++; } });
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
        deltaMode: 0,
        canvasX: opts.canvasX ?? 400,
        canvasY: opts.canvasY ?? 250,
        ctrlKey: !!opts.ctrlKey,
        shiftKey: !!opts.shiftKey,
        altKey: !!opts.altKey,
        metaKey: !!opts.metaKey,
        preventDefault() {},
    };
}

// 1. Default animation option is disabled
{
    const nav = new InversiveNavigator({});
    check(nav.config.options.animation === false, 'default options.animation is false');
}

// 2. Synchronous rigid wheel scroll even if preset overrides options.animation = true
{
    const { nav, getChanges } = makeNav({ options: { animation: true } });
    const startWorld = nav.canvasTransform.screen2world([250, 180]);
    nav.onWheel(wheelEvt(48, -32));
    check(nav.mAnimatedPointer === null || nav.mAnimatedPointer === undefined, 'onWheel creates no AnimatedPointer');
    check(getChanges() === 1, 'onWheel triggers synchronous change notification');
    const afterWorld = nav.canvasTransform.screen2world([250 - 48, 180 + 32]);
    check(
        near(afterWorld[0], startWorld[0], 1e-9) && near(afterWorld[1], startWorld[1], 1e-9),
        'Euclidean scroll moves world 1:1 with delta'
    );
    // Reverse restores original transform exactly
    nav.onWheel(wheelEvt(-48, 32));
    const backWorld = nav.canvasTransform.screen2world([250, 180]);
    check(
        near(backWorld[0], startWorld[0], 1e-9) && near(backWorld[1], startWorld[1], 1e-9),
        'Euclidean reverse scroll returns cleanly with zero elastic tail'
    );
}

// 3. Hyperbolic wheel move is anchored at origin (zero off-center holonomy rotation)
{
    const { nav } = makeNav({
        mode: 'hyperbolic',
        inversive: { enabled: true, itrans: [], poleSet: false, poleX: 0, poleY: 0, anchored: null },
        options: { animation: true },
    });
    const probe = nav.canvasTransform.screen2world([580, 390]);
    // Wheel at an off-center cursor point vertically forward and back
    nav.onWheel(wheelEvt(0, -120, { canvasX: 640, canvasY: 410 }));
    nav.onWheel(wheelEvt(0, 120, { canvasX: 640, canvasY: 410 }));
    const uni = nav.getUniforms({}, 0);
    check(!!uni, 'hyperbolic wheel move roundtrip runs cleanly');
    const itrans = nav.config.inversive.itrans || [];
    const worldBack = nav.canvasTransform.screen2world([580, 390]);
    check(near(worldBack[0], probe[0], 1e-9) && near(worldBack[1], probe[1], 1e-9), 'canvas unchanged by geometry move');
    const centerWorld = nav.screenToWorld([400, 250]).pnt;
    // Wait: screenToWorld returns [x, -y] or world coords; initial Euclidean center [0.1, 0.2] gives world [0.1, -0.2]
    nav.onWheel(wheelEvt(0, -120, { canvasX: 640, canvasY: 410 }));
    const movedWorld = nav.screenToWorld([400, 250]).pnt;
    nav.onWheel(wheelEvt(0, 120, { canvasX: 640, canvasY: 410 }));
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
    check(/BASE_DEFINES\s*=\s*'#define USE_GLOBAL_UPERM 1\\n'/.test(progSrc),
        'ColorSymPrograms defines USE_GLOBAL_UPERM in BASE_DEFINES');
    check(/TRANS_DEFINES\s*=\s*'#define USE_GLOBAL_UPERM 1\\n#define HAS_TRANSITION 1\\n'/.test(progSrc),
        'ColorSymPrograms defines USE_GLOBAL_UPERM + HAS_TRANSITION in TRANS_DEFINES');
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

console.log(`rigid_pinch_and_sprites: ${checks} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);
