/**
 * SymFieldRenderer.js
 *
 * Unified stateful renderer for multidimensional & color-group FieldSpecs.
 * Consolidates dispatch across:
 *   - Density atlas grids (SymChaos -> DensityLayers)
 *   - Packed 4-scalar arrays (Gray-Scott / Navier-Stokes -> FluidColorLayers)
 *   - Packed 2-complex arrays & Z_N/D_N phase-twist (Ginzburg-Landau / GS -> ComplexColorLayers)
 *   - Extended 2D scalar / complex / vec2 (with Option A FoldBuffer Jacobian Q^T) /
 *     vec3 / rgba fields via compact specialized shaders.
 */

import {
    ShaderFragments as SF,
    ColormapFragments,
    programBuilder,
    setViewport,
    enableBlending,
    getInterpolationId,
    isFoldBufferSupported,
    getFoldBuffer,
    foldProgramSpec,
    createDensityLayers,
    createFluidColorLayers,
    createComplexColorLayers,
    fieldSpecFromDensityLayers,
    fieldSpecFromFluidLayers,
    fieldSpecFromComplexLayers,
    resolveFieldTexture,
    fieldSourceId,
    normalizeFieldSpec,
    Colormaps,
} from './modules.js';

export const FIELD_SCALAR_MAP_PROGRAM = 'fieldScalarMap';
export const FIELD_VEC2_FLOW_PROGRAM  = 'fieldVec2Flow';

/** Shared lazy 1x1 dummy FoldBuffer textures (geom + perm) for unfolded passes. */
export function createDummyFoldTexHelper() {
    let geomTex = null;
    let permTex = null;
    return {
        ensure(gl) {
            if (!geomTex) {
                gl.activeTexture(gl.TEXTURE0);
                const t = gl.createTexture();
                gl.bindTexture(gl.TEXTURE_2D, t);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array([0, 0, 1, 1]));
                gl.bindTexture(gl.TEXTURE_2D, null);
                geomTex = t;
            }
            if (!permTex) {
                gl.activeTexture(gl.TEXTURE0);
                const t = gl.createTexture();
                gl.bindTexture(gl.TEXTURE_2D, t);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, 1, 1, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, new Uint32Array([0, 0, 0, 0]));
                gl.bindTexture(gl.TEXTURE_2D, null);
                permTex = t;
            }
            return { geomTex, permTex };
        },
    };
}

// Specialized lean shaders for extended multi-channel scalar/complex/vec2/vec3 fields
const fragFieldVec2Flow =
/*glsl*/`
in vec2 vUv;
layout(location = 0) out vec4 outColor;

uniform float u_pixelSize;
uniform vec2  uBufCenter;
uniform vec2  uBufScale;
uniform float uTransparency;
uniform int   uInterpolation;
uniform int   uDataSource;
uniform bool  uUseFoldBuf;
uniform highp sampler2D uFoldGeomBuf;
uniform sampler2D uFieldTex;
uniform int   uChanOffset;
uniform float uFlowGain;
uniform bool  uPullbackVec2;

void main() {
    vec2 wp;
    float foldScale;
    ivec2 pix;
    if (!fieldReadFoldGeom(uUseFoldBuf, uFoldGeomBuf, vUv, wp, foldScale, pix)) {
        outColor = vec4(0.0);
        return;
    }
    float bendScale, mask;
    vec2 uv = fieldWorldToUV(wp, uBufScale, uBufCenter, u_pixelSize, bendScale, mask);
    if (mask <= 0.0) {
        outColor = vec4(0.0);
        return;
    }
    vec4 raw = fieldSampleTex2D(uFieldTex, uv, uInterpolation);
    vec2 vLocal = fieldPickPair(raw, uChanOffset);
    vec2 vWorld = vLocal;
    if (uUseFoldBuf && uPullbackVec2) {
        float detSign;
        bool valid;
        mat2 Q = fieldEstimateJacobianQ(uFoldGeomBuf, pix, detSign, valid);
        if (valid) vWorld = transpose(Q) * vLocal;
    }
    vec4 color = fieldFlowWheelRGBA(vWorld, uFlowGain);
    outColor = fieldFinishOutput(color, vec4(0.0), mask, uDataSource, uTransparency);
}
`;

const fragFieldScalarMap =
/*glsl*/`
in vec2 vUv;
layout(location = 0) out vec4 outColor;

uniform float u_pixelSize;
uniform vec2  uBufCenter;
uniform vec2  uBufScale;
uniform float uTransparency;
uniform int   uInterpolation;
uniform int   uExtractMode;
uniform bool  uUseFoldBuf;
uniform highp sampler2D uFoldGeomBuf;
uniform sampler2D uFieldTex;
uniform sampler2D uColormap;
uniform float uMinValue;
uniform float uMaxValue;
uniform float uCmBanding;
uniform int   uCmWrap;
uniform bool  uPullbackVec2;

void main() {
    vec2 wp;
    float foldScale;
    ivec2 pix;
    if (!fieldReadFoldGeom(uUseFoldBuf, uFoldGeomBuf, vUv, wp, foldScale, pix)) {
        outColor = vec4(0.0);
        return;
    }
    float bendScale, mask;
    vec2 uv = fieldWorldToUV(wp, uBufScale, uBufCenter, u_pixelSize, bendScale, mask);
    if (mask <= 0.0) {
        outColor = vec4(0.0);
        return;
    }
    vec4 raw = fieldSampleTex2D(uFieldTex, uv, uInterpolation);
    vec2 vWorld = raw.xy;
    if (uUseFoldBuf && uPullbackVec2 && uExtractMode == FIELD_SRC_WORLD_ANGLE) {
        float detSign;
        bool valid;
        mat2 Q = fieldEstimateJacobianQ(uFoldGeomBuf, pix, detSign, valid);
        if (valid) vWorld = transpose(Q) * raw.xy;
    }
    float visVal = fieldExtractScalar(raw, uExtractMode, vWorld);
    float denom = max(1e-7, uMaxValue - uMinValue);
    float t = (visVal - uMinValue) / denom;
    vec4 color = getColormapColor(t, uColormap, uCmWrap, uCmBanding);
    outColor = fieldFinishOutput(color, vec4(0.0), mask, IMAGE_CHANNEL_RGBA, uTransparency);
}
`;

const ColormapShaderObj = {
    name: 'ColormapsFragments',
    getName: () => 'ColormapsFragments',
    colormap: ColormapFragments.cm_fragment,
};

const SymFieldShaderObj = {
    name: 'SymFieldRenderer',
    getName: () => 'SymFieldRenderer',
    fragFieldVec2Flow,
    fragFieldScalarMap,
};

let sFieldPrograms = null;

export function SymFieldPrograms() {
    if (!sFieldPrograms) {
        sFieldPrograms = programBuilder({
            [FIELD_VEC2_FLOW_PROGRAM]: {
                name: 'SymField_Vec2Flow',
                vs:   { frags: [{ obj: SF, id: 'canvasVertexShader' }] },
                fs:   { frags: [
                    { obj: SF, id: 'complex' },
                    { obj: SF, id: 'bufferPose' },
                    { obj: SF, id: 'texUtils' },
                    { obj: SF, id: 'fieldFrame' },
                    { obj: SF, id: 'fieldSample' },
                    { obj: SF, id: 'fieldExtract' },
                    { obj: SymFieldShaderObj, id: 'fragFieldVec2Flow' },
                ] },
            },
            [FIELD_SCALAR_MAP_PROGRAM]: {
                name: 'SymField_ScalarMap',
                vs:   { frags: [{ obj: SF, id: 'canvasVertexShader' }] },
                fs:   { frags: [
                    { obj: SF, id: 'complex' },
                    { obj: SF, id: 'bufferPose' },
                    { obj: SF, id: 'texUtils' },
                    { obj: ColormapShaderObj, id: 'colormap' },
                    { obj: SF, id: 'fieldFrame' },
                    { obj: SF, id: 'fieldSample' },
                    { obj: SF, id: 'fieldExtract' },
                    { obj: SymFieldShaderObj, id: 'fragFieldScalarMap' },
                ] },
            },
        }, false);
    }
    return sFieldPrograms;
}

/**
 * Shared stateful renderer for any FieldSpec (color-group layers, phase-twist,
 * density atlas, vec2 flow wheel, or extended multi-channel scalar colormap).
 */
export function createSymFieldRenderer() {
    let mDensity = null;
    let mFluid   = null;
    let mComplex = null;
    let mDummyGeomTex = null;
    let mProblem = '';

    function ensureDummyGeomTex(gl) {
        if (mDummyGeomTex) return mDummyGeomTex;
        gl.activeTexture(gl.TEXTURE0);
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array([0, 0, 1, 1]));
        gl.bindTexture(gl.TEXTURE_2D, null);
        mDummyGeomTex = t;
        return t;
    }

    /**
     * Resolve the active color-group FieldSpec from a PatternData object
     * (used by VisualizationImage to replace its 3-way ad-hoc dispatch chain).
     */
    function pickColorGroupField(par, ids) {
        const pd = par.patternData;
        if (!pd) return null;
        const allowsColorId = (ids.length === 0 || (ids.length === 1 && (ids[0] === 'dye' || ids[0] === 'gs' || ids[0] === 'gl')));
        if (par.useSymmetry !== false && pd.getDensityLayers) {
            const dens = pd.getDensityLayers();
            if (dens) return fieldSpecFromDensityLayers(dens, 'density_layers');
        }
        if (allowsColorId && pd.getFluidColorLayers) {
            const fluid = pd.getFluidColorLayers();
            if (fluid) return fieldSpecFromFluidLayers(fluid, 'fluid_layers');
        }
        if (allowsColorId && pd.getComplexColorLayers) {
            const cpx = pd.getComplexColorLayers();
            if (cpx) return fieldSpecFromComplexLayers(cpx, cpx.mode === 'phase-twist' ? 'phase_twist' : 'complex_layers');
        }
        if (typeof pd.getFields === 'function') {
            const fields = pd.getFields();
            if (Array.isArray(fields)) {
                const match = fields.find(f => f && f.legacyPayload && (
                    (f.legacyPayload.kind === 'density' && par.useSymmetry !== false)
                    || (allowsColorId && (f.legacyPayload.kind === 'fluid' || f.legacyPayload.kind === 'complex'))
                ));
                if (match) return normalizeFieldSpec(match);
            }
        }
        return null;
    }

    /** Render a color-group FieldSpec via its matching specialized sub-renderer. */
    function renderColorGroup(gl, par, field, opt = {}) {
        mProblem = '';
        if (!field) return { rendered: false, kind: null };
        const lp = field.legacyPayload;
        if (lp?.kind === 'density' || (field.kind === 'density' && field.packing === 'atlas_grid')) {
            if (!mDensity) mDensity = createDensityLayers();
            const ok = mDensity.render(gl, par, lp?.data || field, opt);
            mProblem = mDensity.problem?.() || '';
            return { rendered: ok, kind: 'density' };
        }
        if (lp?.kind === 'fluid' || field.packing === 'array_4scalar') {
            if (!mFluid) mFluid = createFluidColorLayers();
            const ok = mFluid.render(gl, par, lp?.data || field, opt);
            mProblem = mFluid.problem?.() || '';
            return { rendered: ok, kind: 'fluid' };
        }
        if (lp?.kind === 'complex' || field.packing === 'array_2complex' || field.groupAction?.type === 'phase_twist') {
            if (!mComplex) mComplex = createComplexColorLayers();
            const ok = mComplex.render(gl, par, lp?.data || field, opt);
            mProblem = mComplex.problem?.() || '';
            return { rendered: ok, kind: 'complex' };
        }
        return { rendered: false, kind: null };
    }

    /** Render a 2D vec2 field as a world-space HSV direction+speed flow wheel. */
    function renderVec2Flow(gl, par, field, opt = {}) {
        mProblem = '';
        if (field.packing === 'array_4scalar' || field.packing === 'array_2complex') {
            mProblem = `packing '${field.packing}' is a 2D array texture; use ink mapper`;
            return false;
        }
        const tex = resolveFieldTexture(field.texture || field.buffer);
        if (!gl || !tex) { mProblem = 'no texture'; return false; }
        const prog = SymFieldPrograms().getProgram(gl, FIELD_VEC2_FLOW_PROGRAM);
        if (!prog) { mProblem = 'no program'; return false; }

        const useSym = (par.useSymmetry !== false) && !!par.group;
        let geomTex = ensureDummyGeomTex(gl);
        if (useSym) {
            if (!isFoldBufferSupported(gl)) { mProblem = 'no fold buffer'; return false; }
            const foldRes = getFoldBuffer(gl).ensurePlain({
                width:        par.canvas.width,
                height:       par.canvas.height,
                navigatorUni: par.navigatorUni,
                renderUni:    par.renderUni,
                group:        par.group,
                fastFoldPlan: par.fastFoldPlan,
            });
            if (!foldRes) { mProblem = 'no fold'; return false; }
            geomTex = foldRes.geomTex;
        }

        const opacity = Number.isFinite(opt.opacity) ? opt.opacity : 1;
        enableBlending(gl);
        setViewport(gl, par.canvas);
        prog.bind();
        prog.setUniforms(par.navigatorUni);
        prog.setUniforms(par.renderUni);
        prog.setUniforms({
            uUseFoldBuf:    useSym,
            uFoldGeomBuf:   geomTex,
            uFieldTex:      tex,
            uChanOffset:    (field.channels?.[0] | 0) || 0,
            uFlowGain:      Number.isFinite(opt.gain) && opt.gain > 0 ? opt.gain : 1.0,
            uPullbackVec2:  field.groupAction?.type === 'tangent' || field.groupAction?.type === 'permute_tangent',
            uInterpolation: getInterpolationId(opt.interpolation),
            uDataSource:    Number.isInteger(opt.dataSource) ? opt.dataSource : 0,
            uTransparency:  1 - opacity,
        });
        prog.blit(null);
        return true;
    }

    /** Render an extended 2D scalar/complex/vec2/vec3 extraction through a 1D colormap. */
    function renderScalarColormap(gl, par, field, opt = {}) {
        mProblem = '';
        if (field.packing === 'array_4scalar' || field.packing === 'array_2complex') {
            mProblem = `packing '${field.packing}' is a 2D array texture; use ink mapper`;
            return false;
        }
        const tex = resolveFieldTexture(field.texture || field.buffer);
        if (!gl || !tex) { mProblem = 'no texture'; return false; }
        const prog = SymFieldPrograms().getProgram(gl, FIELD_SCALAR_MAP_PROGRAM);
        if (!prog) { mProblem = 'no program'; return false; }

        const useSym = (par.useSymmetry !== false) && !!par.group;
        let geomTex = ensureDummyGeomTex(gl);
        if (useSym) {
            if (!isFoldBufferSupported(gl)) { mProblem = 'no fold buffer'; return false; }
            const foldRes = getFoldBuffer(gl).ensurePlain({
                width:        par.canvas.width,
                height:       par.canvas.height,
                navigatorUni: par.navigatorUni,
                renderUni:    par.renderUni,
                group:        par.group,
                fastFoldPlan: par.fastFoldPlan,
            });
            if (!foldRes) { mProblem = 'no fold'; return false; }
            geomTex = foldRes.geomTex;
        }

        const opacity = Number.isFinite(opt.opacity) ? opt.opacity : 1;
        enableBlending(gl);
        setViewport(gl, par.canvas);
        prog.bind();
        prog.setUniforms(par.navigatorUni);
        prog.setUniforms(par.renderUni);
        prog.setUniforms({
            uUseFoldBuf:    useSym,
            uFoldGeomBuf:   geomTex,
            uFieldTex:      tex,
            uColormap:      opt.colormapTex || Colormaps.getColormapTexture(
                gl,
                typeof opt.colormap === 'string' ? { name: opt.colormap } : { colormap: opt.colormap },
            ),
            uMinValue:      Number.isFinite(opt.minValue) ? opt.minValue : 0,
            uMaxValue:      Number.isFinite(opt.maxValue) ? opt.maxValue : 1,
            uCmBanding:     Number.isFinite(opt.cmBanding) ? opt.cmBanding : 0.5,
            uCmWrap:        Colormaps.getWrapValue(opt.cmWrap),
            uExtractMode:   fieldSourceId(opt.extractMode ?? opt.dataSource ?? 0),
            uPullbackVec2:  field.groupAction?.type === 'tangent' || field.groupAction?.type === 'permute_tangent',
            uInterpolation: getInterpolationId(opt.interpolation),
            uTransparency:  1 - opacity,
        });
        prog.blit(null);
        return true;
    }

    /** Program specs required for a given color-group or generic field configuration. */
    function getRequiredProgramsForKind(kind, ctx = {}) {
        if (kind === 'density') {
            if (!mDensity) mDensity = createDensityLayers();
            return mDensity.getRequiredPrograms(ctx);
        }
        if (kind === 'fluid') {
            if (!mFluid) mFluid = createFluidColorLayers();
            return mFluid.getRequiredPrograms(ctx);
        }
        if (kind === 'complex') {
            if (!mComplex) mComplex = createComplexColorLayers();
            return mComplex.getRequiredPrograms(ctx);
        }
        if (kind === 'vec2_flow') {
            const list = [{ builder: SymFieldPrograms(), name: FIELD_VEC2_FLOW_PROGRAM, label: 'Field Vec2 Flow', weight: 1, expectedMs: 90 }];
            if (ctx.useFoldGBuffer) list.push(foldProgramSpec('plain', ctx.foldModeGroup || 'none'));
            return list;
        }
        if (kind === 'scalar_map') {
            const list = [{ builder: SymFieldPrograms(), name: FIELD_SCALAR_MAP_PROGRAM, label: 'Field Scalar Map', weight: 1, expectedMs: 90 }];
            if (ctx.useFoldGBuffer) list.push(foldProgramSpec('plain', ctx.foldModeGroup || 'none'));
            return list;
        }
        return [];
    }

    return {
        pickColorGroupField,
        renderColorGroup,
        renderVec2Flow,
        renderScalarColormap,
        getRequiredProgramsForKind,
        problem: () => mProblem,
    };
}
