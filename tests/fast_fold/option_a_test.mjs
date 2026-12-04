/*
  option_a_test.mjs — Unit tests for Option A decoupled Fold G-Buffer,
  mode-specialized fold shaders, 2-layer transition routing, and lean
  shape-only SDF variant selection.
*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    FAST_FOLD_GROUPS,
    FAST_FOLD_GROUP_ID,
    fastFoldModeGroup,
    foldProgramName,
    foldProgramSpec,
    resolveFoldModeGroup,
    isFoldBufferSupported,
    getFoldBuffer,
    isFastFoldModeDisabled,
    getFastFoldDiagnostics,
    resetFastFoldDiagnostics,
    ColorSymPrograms,
    VisualizationColorTiles,
    VisualizationColorSym,
} from '../../lib/symhublib/symhublib.js';
import { ColorTransition } from '../../lib/symhublib/ColorTransition.js';
import {
    FAST_MODE_NONE,
    FAST_MODE_EUCLIDEAN_2D,
    FAST_MODE_EUCLIDEAN_1D,
    FAST_MODE_SPHERICAL_ELLIPTIC,
    FAST_MODE_KLEINIAN_CYCLIC,
    FAST_MODE_HYPERBOLIC_RING,
    FAST_MODE_KLEINIAN_HYBRID,
    Group_WP,
    buildFastFoldPlan,
} from '../../lib/grouplib/grouplib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let passed = 0;
function check(cond, msg) {
    assert.ok(cond, msg);
    passed++;
}

// 1. Mode-group mapping
check(FAST_FOLD_GROUPS.length === 5, '5 fast-fold specialization groups');
check(fastFoldModeGroup({ mode: FAST_MODE_NONE }) === 'none', 'NONE -> none');
check(fastFoldModeGroup({ mode: FAST_MODE_EUCLIDEAN_2D }) === 'euc', 'EUCLIDEAN_2D -> euc');
check(fastFoldModeGroup({ mode: FAST_MODE_EUCLIDEAN_1D }) === 'euc', 'EUCLIDEAN_1D -> euc');
check(fastFoldModeGroup({ mode: FAST_MODE_SPHERICAL_ELLIPTIC }) === 'sph', 'SPHERICAL_ELLIPTIC -> sph');
check(fastFoldModeGroup({ mode: FAST_MODE_KLEINIAN_CYCLIC }) === 'sph', 'KLEINIAN_CYCLIC -> sph');
check(fastFoldModeGroup({ mode: FAST_MODE_HYPERBOLIC_RING }) === 'hyp', 'HYPERBOLIC_RING -> hyp');
check(fastFoldModeGroup({ mode: FAST_MODE_KLEINIAN_HYBRID }) === 'hyb', 'KLEINIAN_HYBRID -> hyb');
check(fastFoldModeGroup(null) === 'none', 'null plan -> none');

check(resolveFoldModeGroup({ mode: FAST_MODE_HYPERBOLIC_RING }, false, true) === 'hyp', 'resolveFoldModeGroup fast ON');
check(resolveFoldModeGroup({ mode: FAST_MODE_HYPERBOLIC_RING }, true, true) === 'none', 'resolveFoldModeGroup fast OFF -> none');
check(resolveFoldModeGroup({ mode: FAST_MODE_HYPERBOLIC_RING }, false, false) === 'none', 'resolveFoldModeGroup symmetry OFF -> none');

// 2. Fold program naming & specs
for (const g of FAST_FOLD_GROUPS) {
    check(typeof FAST_FOLD_GROUP_ID[g] === 'number', `FAST_FOLD_GROUP_ID[${g}] is numeric`);
    check(foldProgramName('plain', g) === `foldPassPlain_${g}`, `plain name for ${g}`);
    check(foldProgramName('perm24', g) === `foldPassPerm24_${g}`, `perm24 name for ${g}`);
    check(foldProgramName('sub', g) === `foldPassSub_${g}`, `sub name for ${g}`);
    const sp = foldProgramSpec('perm24', g);
    check(sp.name === `foldPassPerm24_${g}` && sp.builder, `foldProgramSpec perm24 ${g}`);
}

// 3. ColorSymPrograms spriteProgramName routing (base, lean shape, inline trans)
check(ColorSymPrograms.spriteProgramName(false, 4) === 'colorImageSprites', 'base sprite default sort');
check(ColorSymPrograms.spriteProgramName(false, 8) === 'colorImageSprites_sort8', 'base sprite sort8');
check(ColorSymPrograms.spriteProgramName('shape', 4) === 'colorImageSpritesShape', 'shape sprite default sort');
check(ColorSymPrograms.spriteProgramName('shape', 12) === 'colorImageSpritesShape_sort12', 'shape sprite sort12');
check(ColorSymPrograms.spriteProgramName(true, 4) === 'colorImageSpritesTrans', 'inline trans sprite default sort');

// 4. ColorTransition.usesShapeShader() routing across all (mode, splane) pairs
{
    const ct = ColorTransition({ allowShape: true });
    const p = ct.getParams();

    p.mode.setValue('none');
    p.splane.setValue('box');
    check(ct.usesShapeShader() === false, 'none -> no shape shader');

    for (const mode of ['clip', 'curtain']) {
        for (const sp of ['line', 'circle', 'geodesic', 'box', 'ellipse', 'polygon', 'domain', 'doc shape']) {
            p.mode.setValue(mode);
            p.splane.setValue(sp);
            check(ct.usesShapeShader() === false, `${mode}/${sp} -> 2-layer transitionComposite`);
        }
    }

    // On Color Images (allowShape=true), domain-mode non-FD fields evaluate per-tile world position (tv/v) in *Shape shader
    for (const sp of ['line', 'circle', 'box', 'ellipse', 'polygon', 'doc shape']) {
        p.mode.setValue('domain');
        p.splane.setValue(sp);
        check(ct.usesShapeShader() === true, `domain/${sp} (allowShape) -> lean *Shape shader (tile-world coords)`);
    }
    p.mode.setValue('domain');
    p.splane.setValue('domain');
    check(ct.usesShapeShader() === false, 'domain/domain -> 2-layer transitionComposite (FD SDF)');

    // On Color Tiles (allowShape=false), all domain transitions stay on 2-layer transitionComposite
    const ctTiles = ColorTransition({ allowShape: false });
    const pt = ctTiles.getParams();
    for (const sp of ['line', 'circle', 'box', 'ellipse', 'polygon', 'domain', 'doc shape']) {
        pt.mode.setValue('domain');
        pt.splane.setValue(sp);
        check(ctTiles.usesShapeShader() === false, `tiles domain/${sp} -> 2-layer transitionComposite`);
    }

    for (const sp of ['line', 'circle', 'box', 'ellipse', 'polygon', 'doc shape', 'self']) {
        p.mode.setValue('shape');
        p.splane.setValue(sp);
        check(ct.usesShapeShader() === true, `shape/${sp} -> lean *Shape shader`);
    }

    p.mode.setValue('shape');
    p.splane.setValue('domain');
    check(ct.usesShapeShader() === false, 'shape/domain -> 2-layer transitionComposite (FD SDF)');

    p.mode.setValue('curtain');
    p.splane.setValue('self');
    check(ct.usesShapeShader() === true, 'curtain/self -> lean *Shape shader (sprite EDT)');

    p.mode.setValue('clip');
    p.splane.setValue('self');
    check(ct.usesShapeShader() === false, 'clip/self -> clip composite');
}

// 5. getRequiredPrograms routing for ColorTiles & ColorSym with useFoldGBuffer=true vs false
{
    const tiles = VisualizationColorTiles();
    const gbufBase = tiles.getRequiredPrograms({ useFoldGBuffer: true, foldModeGroup: 'euc' });
    check(gbufBase.map(s => s.name).join(',') === 'colorTiles,foldPassPerm24_euc', 'ColorTiles base G-Buffer programs');

    tiles.getParams().transition.setValue({ mode: 'curtain', splane: 'line' });
    const gbufCur = tiles.getRequiredPrograms({ useFoldGBuffer: true, foldModeGroup: 'hyp' });
    check(gbufCur.map(s => s.name).join(',') === 'colorTiles,foldPassPerm24_hyp,transitionComposite', 'ColorTiles curtain G-Buffer programs');

    const inlineCur = tiles.getRequiredPrograms({ useFoldGBuffer: false });
    check(inlineCur.map(s => s.name).join(',') === 'colorTilesTrans', 'ColorTiles curtain inline fallback');

    const sym = VisualizationColorSym();
    const symBase = sym.getRequiredPrograms({ useFoldGBuffer: true, hasSprites: true, foldModeGroup: 'euc' });
    check(symBase.map(s => s.name).join(',') === 'colorImageSprites,foldPassPerm24_euc', 'ColorSym sprites base G-Buffer programs');

    sym.getParams().transition.setValue({ mode: 'curtain', splane: 'line' });
    const symCur = sym.getRequiredPrograms({ useFoldGBuffer: true, hasSprites: true, foldModeGroup: 'hyb' });
    check(symCur.map(s => s.name).join(',') === 'colorImageSprites,foldPassPerm24_hyb,transitionComposite', 'ColorSym sprites curtain uses 2-layer composite');

    sym.getParams().transition.setValue({ mode: 'shape', splane: 'self' });
    const symSelf = sym.getRequiredPrograms({ useFoldGBuffer: true, hasSprites: true, foldModeGroup: 'euc' });
    check(symSelf.map(s => s.name).join(',') === 'colorImageSpritesShape,foldPassPerm24_euc', 'ColorSym shape/self uses lean colorImageSpritesShape');

    const symArrSelf = sym.getRequiredPrograms({ useFoldGBuffer: true, hasSprites: false, foldModeGroup: 'euc' });
    check(symArrSelf.map(s => s.name).join(',') === 'colorImageArrayShape,foldPassPerm24_euc', 'ColorSym array shape uses lean colorImageArrayShape');
}

// 6. FoldBuffer per-frame deduplication & perm24 -> plain zero-cost sharing on mock MRT WebGL2
{
    let nextId = 1;
    let drawCalls = 0;
    const mockMrtGl = {
        TEXTURE_2D: 0x0DE1, RGBA: 0x1908, RGBA8: 0x8058, RGBA32F: 0x8814, RGBA32UI: 0x8D70,
        RGBA_INTEGER: 0x8D99, FLOAT: 0x1406, UNSIGNED_BYTE: 0x1401, UNSIGNED_INT: 0x1405,
        UNSIGNED_SHORT: 0x1403, NEAREST: 0x2600, CLAMP_TO_EDGE: 0x812F,
        TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, UNPACK_ALIGNMENT: 0x0CF5,
        VERTEX_SHADER: 0x8B31, FRAGMENT_SHADER: 0x8B30, COMPILE_STATUS: 0x8B81, LINK_STATUS: 0x8B82,
        ACTIVE_UNIFORMS: 0x8B86, ACTIVE_ATTRIBUTES: 0x8B89,
        ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, STATIC_DRAW: 0x88E4, TRIANGLES: 0x0004,
        FRAMEBUFFER: 0x8D40, FRAMEBUFFER_BINDING: 0x8CA6, FRAMEBUFFER_COMPLETE: 0x8CD5,
        COLOR_ATTACHMENT0: 0x8CE0, COLOR_ATTACHMENT1: 0x8CE1, BLEND: 0x0BE2,
        getExtension(name) { return name === 'EXT_color_buffer_float' ? {} : null; },
        getParameter(p) { return p === this.FRAMEBUFFER_BINDING ? null : 0; },
        createTexture() { return { id: nextId++ }; },
        deleteTexture() {},
        bindTexture() {},
        texParameteri() {},
        pixelStorei() {},
        texImage2D() {},
        createFramebuffer() { return { id: nextId++ }; },
        deleteFramebuffer() {},
        bindFramebuffer() {},
        framebufferTexture2D() {},
        drawBuffers() {},
        checkFramebufferStatus() { return this.FRAMEBUFFER_COMPLETE; },
        createShader() { return { id: nextId++ }; },
        shaderSource() {},
        compileShader() {},
        getShaderParameter() { return true; },
        getShaderInfoLog() { return ''; },
        createProgram() { return { id: nextId++ }; },
        attachShader() {},
        linkProgram() {},
        getProgramParameter(p, pname) { return pname === this.LINK_STATUS ? true : 0; },
        getProgramInfoLog() { return ''; },
        useProgram() {},
        createBuffer() { return { id: nextId++ }; },
        bindBuffer() {},
        bufferData() {},
        vertexAttribPointer() {},
        enableVertexAttribArray() {},
        disable() {},
        viewport() {},
        drawElements() { drawCalls++; },
    };

    check(isFoldBufferSupported(mockMrtGl) === true, 'mock MRT WebGL2 supports FoldBuffer');
    const fb = getFoldBuffer(mockMrtGl);
    const grp = new Group_WP({ type: '*632' }).getGroup();
    const plan = buildFastFoldPlan(grp);
    const navUni = { u_center: [0, 0], u_scale: 1.5, u_aspect: 1, u_rotation: 0, u_sphericalProjectionEnabled: false, u_hasMoebiusTransform: false, uViewChainCount: 0 };
    const renUni = { uGroupData: { id: 10 }, uIterations: 40, uNoFastFold: false, uSymmetry: true, uAnchorEnabled: false };
    const permUni = { uPermData: new Uint32Array(128), uPermSize: 3, uUseOrbit: false, uAnchorPerm: new Uint32Array(4), uFastPermEnabled: true, uFastPermData: { id: 11 } };

    fb.beginFrame();
    const r1 = fb.ensurePerm24({ width: 512, height: 512, navigatorUni: navUni, renderUni: renUni, group: grp, fastFoldPlan: plan, permUni });
    check(drawCalls === 1 && !!r1.geomTex && !!r1.permTex, 'first ensurePerm24 runs 1 fold pass');

    // Second layer with identical perm bytes (new Uint32Array instance) hits cache!
    const permUniCopy = { ...permUni, uPermData: new Uint32Array(permUni.uPermData), uAnchorPerm: new Uint32Array(permUni.uAnchorPerm) };
    const r2 = fb.ensurePerm24({ width: 512, height: 512, navigatorUni: navUni, renderUni: renUni, group: grp, fastFoldPlan: plan, permUni: permUniCopy });
    check(drawCalls === 1 && r2.geomTex === r1.geomTex && r2.permTex === r1.permTex, 'second layer with equal perms reuses FoldBuffer with 0 extra draws');

    // Plain layer / OverlayTiling in same frame reuses perm24 Attachment 0 with 0 extra draws!
    const rPlain = fb.ensurePlain({ width: 512, height: 512, navigatorUni: navUni, renderUni: renUni, group: grp, fastFoldPlan: plan });
    check(drawCalls === 1 && rPlain.geomTex === r1.geomTex, 'ensurePlain reuses perm24 geomTex with 0 extra draws');

    // Next frame invalidates cache and re-runs fold pass
    fb.beginFrame();
    fb.ensurePerm24({ width: 512, height: 512, navigatorUni: navUni, renderUni: renUni, group: grp, fastFoldPlan: plan, permUni });
    check(drawCalls === 2, 'beginFrame() triggers fresh fold pass on new frame');
}

// 7. Static shader cleanliness & GLSL ES 3.00 portability checks
{
    const ffSrc = fs.readFileSync(path.join(ROOT, 'lib/shaders/fastFold.glsl.mjs'), 'utf8');
    check(ffSrc.includes('FF_MODE_GROUP'), 'fastFold.glsl.mjs supports FF_MODE_GROUP specialization');
    check(!ffSrc.includes('if (permSize <= 6u)'), 'ffApplyPermPow24 unified to single loop');
    check(!ffSrc.includes('k % len'), 'no GLSL ES 3.00 undefined negative integer % in fastFold');
    check(!ffSrc.includes('1e-38'), 'no subnormal 1e-38 clamps in fastFold');
    check(ffSrc.includes('uvec4 ffApplyPermPow24(uvec4 cur'), 'ffApplyPermPow24 is value-returning (no nested inout aliasing)');

    const p24Src = fs.readFileSync(path.join(ROOT, 'lib/shaders/permutations24.glsl.mjs'), 'utf8');
    check(!p24Src.includes('perm[comp]'), 'perm_identity avoids dynamic vector l-value indexing');

    const sprSrc = fs.readFileSync(path.join(ROOT, 'lib/shaders/colorImageSprites.glsl.mjs'), 'utf8');
    check(sprSrc.includes('log2(max('), 'colorImageSprites clamps log2 argument >= 1.0');

    const cspSrc = fs.readFileSync(path.join(ROOT, 'lib/symhublib/ColorSymPrograms.js'), 'utf8');
    check(cspSrc.includes('NO_PLAIN_FOLD 1'), 'inline ColorSymPrograms defines NO_PLAIN_FOLD 1');

    const ptSrc = fs.readFileSync(path.join(ROOT, 'lib/shaders/placementTransition.glsl.mjs'), 'utf8');
    check(ptSrc.includes('#ifndef HAS_SHAPE_TRANSITION'), 'placementTransition gates clip/domain code out of shape-only shader');
}

// 8. Runtime GPU fast-fold self-test & automatic fallback on broken driver
{
    const makeMockGlWithReadPixels = ({ failCompileEuc = false, brokenStatus = false } = {}) => {
        let nextId = 1;
        let lastUniforms = {};
        let compiledSources = new Map();
        let activeFbo = null;
        return {
            TEXTURE_2D: 0x0DE1, RGBA: 0x1908, RGBA8: 0x8058, RGBA32F: 0x8814, RGBA32UI: 0x8D70,
            RGBA_INTEGER: 0x8D99, FLOAT: 0x1406, UNSIGNED_BYTE: 0x1401, UNSIGNED_INT: 0x1405,
            UNSIGNED_SHORT: 0x1403, NEAREST: 0x2600, CLAMP_TO_EDGE: 0x812F,
            TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
            TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, UNPACK_ALIGNMENT: 0x0CF5,
            VERTEX_SHADER: 0x8B31, FRAGMENT_SHADER: 0x8B30, COMPILE_STATUS: 0x8B81, LINK_STATUS: 0x8B82,
            ACTIVE_UNIFORMS: 0x8B86, ACTIVE_ATTRIBUTES: 0x8B89,
            ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, STATIC_DRAW: 0x88E4, TRIANGLES: 0x0004,
            FRAMEBUFFER: 0x8D40, FRAMEBUFFER_BINDING: 0x8CA6, FRAMEBUFFER_COMPLETE: 0x8CD5,
            VIEWPORT: 0x0BA2, COLOR_ATTACHMENT0: 0x8CE0, COLOR_ATTACHMENT1: 0x8CE1, BLEND: 0x0BE2,
            getExtension(name) { return name === 'EXT_color_buffer_float' ? {} : null; },
            getParameter(p) {
                if (p === this.FRAMEBUFFER_BINDING) return activeFbo;
                if (p === this.VIEWPORT) return new Int32Array([0, 0, 512, 512]);
                return 0;
            },
            getError() { return 0; },
            createTexture() { return { id: nextId++ }; },
            deleteTexture() {},
            bindTexture() {},
            texParameteri() {},
            pixelStorei() {},
            texImage2D() {},
            createFramebuffer() { return { id: nextId++ }; },
            deleteFramebuffer() {},
            bindFramebuffer(_, fbo) { activeFbo = fbo; },
            framebufferTexture2D() {},
            drawBuffers() {},
            readBuffer() {},
            checkFramebufferStatus() { return this.FRAMEBUFFER_COMPLETE; },
            createShader() { return { id: nextId++ }; },
            shaderSource(sh, src) { compiledSources.set(sh, src); },
            compileShader() {},
            getShaderParameter(sh) {
                if (failCompileEuc && String(compiledSources.get(sh) || '').includes('FF_MODE_GROUP 1')) return false;
                return true;
            },
            getShaderInfoLog() { return failCompileEuc ? 'mock euc compile error' : ''; },
            createProgram() { return { id: nextId++, shaders: [] }; },
            attachShader(p, sh) { p.shaders.push(sh); },
            linkProgram() {},
            getProgramParameter(p, pname) {
                if (pname === this.LINK_STATUS) {
                    if (failCompileEuc && p.shaders.some(s => String(compiledSources.get(s) || '').includes('FF_MODE_GROUP 1'))) return false;
                    return true;
                }
                return 0;
            },
            getProgramInfoLog() { return ''; },
            deleteProgram() {},
            useProgram() {},
            createBuffer() { return { id: nextId++ }; },
            bindBuffer() {},
            bufferData() {},
            vertexAttribPointer() {},
            enableVertexAttribArray() {},
            disable() {},
            viewport() {},
            drawElements() {},
            readPixels(x, y, w, h, fmt, type, dst) {
                if (brokenStatus && dst instanceof Float32Array) {
                    dst.fill(0); // Simulates broken driver returning inDomain = 0 everywhere
                }
            },
            _lastUniforms: lastUniforms,
        };
    };

    const grp = new Group_WP({ type: '632' }).getGroup();
    const plan = buildFastFoldPlan(grp);
    const navUni = { u_center: [0, 0], u_scale: 1.5, u_aspect: 1, u_rotation: 0, u_sphericalProjectionEnabled: false, u_hasMoebiusTransform: false, uViewChainCount: 0 };
    const renUni = { uGroupData: { id: 10 }, uIterations: 40, uNoFastFold: false, uSymmetry: true, uAnchorEnabled: false };
    const permUni = { uPermData: new Uint32Array(128), uPermSize: 0, uUseOrbit: false, uAnchorPerm: new Uint32Array(4), uFastPermEnabled: true, uFastPermData: { id: 11 } };

    // Case A: Driver miscompiles 'euc' shader and returns status=0 -> self-test catches it and falls back to 'none'
    const brokenGl = makeMockGlWithReadPixels({ brokenStatus: true });
    const fbBroken = getFoldBuffer(brokenGl);
    fbBroken.beginFrame();
    const resBroken = fbBroken.ensurePerm24({ width: 64, height: 64, navigatorUni: navUni, renderUni: renUni, group: grp, fastFoldPlan: plan, permUni });
    check(!!resBroken && !!resBroken.geomTex, 'broken driver falls back to standard fold instead of returning null');
    check(isFastFoldModeDisabled(brokenGl, 'euc') === true, 'self-test disables broken euc mode');
    const diagBroken = getFastFoldDiagnostics(brokenGl);
    check(diagBroken.euc && diagBroken.euc.ok === false && diagBroken.euc.reason.includes('inDomain='), 'diagnostics records self-test failure reason');
    resetFastFoldDiagnostics(brokenGl);
    check(isFastFoldModeDisabled(brokenGl, 'euc') === false, 'resetFastFoldDiagnostics clears cached status');

    // Case B: Driver fails to compile/link 'euc' -> immediately disables 'euc' and renders via 'none'
    const compileFailGl = makeMockGlWithReadPixels({ failCompileEuc: true });
    const fbCF = getFoldBuffer(compileFailGl);
    fbCF.beginFrame();
    const resCF = fbCF.ensurePerm24({ width: 64, height: 64, navigatorUni: navUni, renderUni: renUni, group: grp, fastFoldPlan: plan, permUni });
    check(!!resCF && !!resCF.geomTex, 'compile-failed euc falls back cleanly to foldPassPerm24_none');
    check(isFastFoldModeDisabled(compileFailGl, 'euc') === true, 'compile failure marks euc mode disabled');
}

console.log(`Option A unit tests: ${passed} passed, 0 failed`);
