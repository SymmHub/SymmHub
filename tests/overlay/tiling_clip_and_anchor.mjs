/*
  Unit checks for:
  1. OverlayTiling & OverlayIsolines clipping to reached region (inDomain != 0),
     and OverlayLimitset keeping unconverged pixels.
  2. OrientationTool auto-anchor (infinite pan) toggle in toolbar & context menu
     synced with InversiveNavigator.getInfinitePan / setInfinitePan.
  3. ParamBool tooltip wiring.

    node tests/overlay/tiling_clip_and_anchor.mjs
*/

const storage = { getItem: () => null, setItem(){}, removeItem(){} };
globalThis.localStorage = globalThis.localStorage || storage;
globalThis.window = globalThis.window || { addEventListener(){}, localStorage: storage };

const { OVERLAY_PRE }      = await import('../../lib/shaders/overlay_pre.glsl.mjs');
const { OVERLAY_MAIN }     = await import('../../lib/shaders/overlay_main.glsl.mjs');
const { OVERLAY_TILING }   = await import('../../lib/shaders/overlay_tiling.glsl.mjs');
const { OVERLAY_ISOLINES } = await import('../../lib/shaders/overlay_isolines.glsl.mjs');
const { OVERLAY_LIMITSET } = await import('../../lib/shaders/overlay_limitset.glsl.mjs');
const { ISO_MAIN }         = await import('../../lib/shaders/iso_main.glsl.mjs');
const { InversiveNavigator } = await import('../../lib/symhublib/InversiveNavigator.js');
const { OrientationTool }    = await import('../../lib/symhublib/tools/OrientationTool.js');
const { DEFAULT_SKIN }       = await import('../../lib/symhublib/ui/SymRendererSkin.js');
const { ParamBool }          = await import('../../lib/uilib/param.js');
const { Group_WP }           = await import('../../lib/grouplib/grouplib.js');

let failed = 0, checks = 0;
function check(ok, msg) {
    checks++;
    if (!ok) { failed++; console.log('  FAIL:', msg); }
}

// 1. Shader source checks (Fold G-Buffer + inline + legacy)
{
    check(/\bint\s+inDomain\s*;/.test(OVERLAY_PRE), 'OverlayPoint declares inDomain');
    check(/int\s+gFoldInDomain\s*=\s*1\s*;/.test(OVERLAY_PRE), 'USE_FOLD_GBUFFER declares gFoldInDomain');
    check(/op\.inDomain\s*=\s*gFoldInDomain\s*;/.test(OVERLAY_PRE), 'GBuffer overlayFoldedPoint propagates gFoldInDomain');
    check(/op\.inDomain\s*=\s*inDomain\s*;/.test(OVERLAY_PRE), 'Inline overlayFoldedPoint propagates inDomain');
    check(/gFoldInDomain\s*=\s*\(fg\.w\s*>\s*0\.5\)\s*\?\s*1\s*:\s*0\s*;/.test(OVERLAY_MAIN), 'overlay_main sets gFoldInDomain from fg.w');

    check(/if\s*\(\s*op\.inDomain\s*==\s*0\s*\)/.test(OVERLAY_TILING) && /if\s*\(\s*!outerRim\s*\)\s*return\s+vec4\s*\(\s*0\.?\s*\)\s*;/.test(OVERLAY_TILING),
        'overlay_tiling rejects unconverged pixels outside the reached boundary rim');
    check(/if\s*\(\s*\(outerRim\s*\|\|\s*!uSymmetry\)\s*&&\s*!\(maxDistPix\s*<=\s*halfW\)\s*\)\s*return\s+vec4\s*\(\s*0\.?\s*\)\s*;/.test(OVERLAY_TILING),
        'overlay_tiling clips outer rim and unfolded mode (!uSymmetry) to F + half line width');

    check(/if\s*\(\s*op\.inDomain\s*==\s*0\s*\)\s*return\s+vec4\s*\(\s*0\.?\s*\)\s*;/.test(OVERLAY_ISOLINES),
        'overlay_isolines returns transparent when op.inDomain == 0');
    check(!/op\.inDomain/.test(OVERLAY_LIMITSET),
        'overlay_limitset does not discard unconverged limit-set pixels');

    check(/int\s+applySymmetry\s*\(/.test(ISO_MAIN) && /uTilingEnabled\s*&&\s*inDomain\s*!=\s*0/.test(ISO_MAIN),
        'legacy iso_main checks inDomain for tiling');
    check(/uIsoEnabled\s*&&\s*inDomain\s*!=\s*0/.test(ISO_MAIN),
        'legacy iso_main checks inDomain for isolines');
}

// 2. OrientationTool auto-anchor toggle in toolbar & context menu
{
    const canvas = { width: 800, height: 500, clientWidth: 800, clientHeight: 500 };
    const wp = new Group_WP({ type: '632' }).getGroup();
    const nav = new InversiveNavigator({});
    let navChanges = 0;
    nav.init({ canvas, groupMaker: { getGroup: () => wp }, onChanged: () => { navChanges++; } });

    let barRefreshes = 0, repaints = 0;
    const host = {
        getNavigator: () => nav,
        addEventListener() {},
        refreshToolBar() { barRefreshes++; },
        refreshToolHint() {},
        scheduleRepaint() { repaints++; },
        goToPreviousView() {},
    };
    const tool = OrientationTool(host, { skin: DEFAULT_SKIN });

    // Auto-anchor stays out of the streamlined Orientation toolbar (lives in Symmetry > symmetry options, Settings, and context menu)
    const props = tool.getProperties();
    const flatControls = [];
    for (const item of props) {
        if (item.kind === 'group' && Array.isArray(item.controls)) flatControls.push(...item.controls);
        else flatControls.push(item);
    }
    const anchorBtn = flatControls.find(c => c.kind === 'toggle' && c.icon === DEFAULT_SKIN.icons.infinitePan);
    check(!anchorBtn, 'OrientationTool toolbar omits auto-anchor toggle');
    check(nav.getInfinitePan() === true, 'auto-anchor starts ON by default');

    // Toggle OFF via navigator (as Symmetry > symmetry options > auto anchor does)
    nav.setInfinitePan(false);
    check(nav.getInfinitePan() === false, 'setInfinitePan turns navigator infinite pan OFF');
    check(navChanges > 0, 'setInfinitePan notifies navigator listener');

    // Context menu reflects OFF state and toggles back ON
    const menuOff = tool.getContextMenu();
    const ctxOff = menuOff.find(m => /auto anchor|infinite pan/i.test(m.label || ''));
    check(!!ctxOff && ctxOff.checked === false, 'OrientationTool context menu shows unchecked when OFF');
    ctxOff.action();
    check(nav.getInfinitePan() === true && barRefreshes > 0 && repaints > 0, 'context menu toggles auto-anchor back ON and repaints');

    // Document load with infinite: false updates navigator cleanly
    nav.setParamsMap({ options: { infinite: false } }, true);
    check(nav.getInfinitePan() === false, 'loading document with options.infinite=false turns auto-anchor OFF');
    nav.setParamsMap({ options: {} }, true);
    check(nav.getInfinitePan() === true, 'loading document without options.infinite defaults to ON');
}

// 3. ParamBool applies tooltip onto control.__li
{
    const attrs = {};
    const fakeGui = {
        add(obj, key) {
            return {
                __li: { setAttribute(k, v) { attrs[k] = v; } },
                name() { return this; },
                onChange() { return this; },
                listen() { return this; },
                updateDisplay() {},
            };
        },
    };
    const obj = { flag: true };
    const p = ParamBool({ obj, key: 'flag', name: 'auto anchor', tooltip: 'test tooltip' });
    p.createUI(fakeGui);
    check(attrs.title === 'test tooltip', 'ParamBool sets title attribute from tooltip option');
}

console.log(`${checks - failed}/${checks} checks passed`);
if (failed) { console.log(`${failed} check(s) FAILED`); process.exit(1); }
