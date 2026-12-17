/**
 * MaskWorker.js
 *
 * ProcessingWorker: applies a geometric mask to the shared DoubleFBO each frame.
 *
 * For every texel:
 *   — inside the mask shape  → value is unchanged
 *   — outside the mask shape → value is replaced with uMaskValue (a configurable vec2)
 */

import {
    ParamBool,
    ParamFloat,
    ParamChoice,
    ParamObj,
    ParamString,
    ParamUiRow,
    ShaderFragments as SF,
    initFragments,
    programBuilder,
    MaskRectangle,
    MaskCircle,
    MaskTruchet,
    MaskHexagon,
    MaskTriangle,
} from './modules.js';

const MYNAME = 'MaskWorker';

// ── Shader program ────────────────────────────────────────────────────────────

const fragBaseVertex = { obj: SF, id: 'canvasVertexShader' };
const fragMask       = { obj: SF, id: 'maskShader' };
const fragSplane     = { obj: SF, id: 'isplane' };
const fragUtils      = { obj: SF, id: 'utils' };

const maskFragments = [
    fragBaseVertex,
    fragSplane,
    fragUtils,
    fragMask,
];

const Mask_programs = programBuilder({
    mask: {
        name: 'Mask',
        vs:   { frags: [fragBaseVertex] },
        fs:   { frags: [fragSplane, fragUtils, fragMask] },
    },
}, /* compileAll = */ false);

// ── Shape registry ────────────────────────────────────────────────────────────

const MASK_TYPE_RECTANGLE = 'rectangle';
const MASK_TYPE_CIRCLE    = 'circle';
const MASK_TYPE_TRUCHET   = 'truchet';
const MASK_TYPE_HEXAGON   = 'hexagon';
const MASK_TYPE_TRIANGLE  = 'triangle';

const maskTypeNames = [MASK_TYPE_RECTANGLE, MASK_TYPE_CIRCLE, MASK_TYPE_TRUCHET, MASK_TYPE_HEXAGON, MASK_TYPE_TRIANGLE];

function createShape(typeName, options = {}) {
    switch (typeName) {
        case MASK_TYPE_CIRCLE:   return MaskCircle(options);
        case MASK_TYPE_TRUCHET:  return MaskTruchet(options);
        case MASK_TYPE_HEXAGON:  return MaskHexagon(options);
        case MASK_TYPE_TRIANGLE: return MaskTriangle(options);
        case MASK_TYPE_RECTANGLE:
        default:                 return MaskRectangle(options);
    }
}

// ── Worker ────────────────────────────────────────────────────────────────────

export function MaskWorker(options = {}) {

    let mGLCtx      = null;
    let mParams     = null;
    let mOnChange   = options.onChange || null;
    let mOnIdChange = null;
    const mIdRef    = { id: options.id ?? 'Mask' };

    const mConfig = {
        enabled:    options.enabled    ?? false,
        maskType:   options.maskType   ?? MASK_TYPE_RECTANGLE,
        maskValueR: options.maskValueR ?? 1.0,
        maskValueG: options.maskValueG ?? 0.0,
    };

    let mShape = createShape(mConfig.maskType, options);
    let mShapeParamObj = null;

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx) {
        mGLCtx = glCtx;
        initFragments(maskFragments);
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        return [{
            builder:    Mask_programs,
            name:       'mask',
            label:      'Mask Worker',
            weight:     1,
            expectedMs: 120,
        }];
    }

    // ── processing ────────────────────────────────────────────────────────────

    function process(buffer, time) {
        if (!mConfig.enabled) return;
        if (!mGLCtx) return;

        const gl      = mGLCtx.gl;
        const program = Mask_programs.getProgram(gl, 'mask');

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, buffer.width, buffer.height);
        program.bind();

        program.setUniforms({
            u_aspect: 1,
            u_scale:  1,
            u_rotation: 0, u_center: [0, 0],
        });

        program.setUniforms({
            uSource:    buffer.read,
            uMaskType:  mShape.getMaskType(),
            uMaskValue: [mConfig.maskValueR, mConfig.maskValueG],
        });

        program.setUniforms(mShape.getShapeUniforms());

        program.blit(buffer.write);
        buffer.swap();
    }

    // ── mask type change ──────────────────────────────────────────────────────

    function onMaskTypeChanged() {
        mShape = createShape(mConfig.maskType);
        if (mShapeParamObj) mShapeParamObj.replaceObj(mShape);
        notifyChange();
    }

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        const c = mConfig;
        const oc = notifyChange;
        return {
            id:         ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:    ParamBool({   obj: c, key: 'enabled', name: 'enabled', tooltip: 'Toggle mask pass', onChange: oc }),
            maskType:   ParamChoice({
                obj:      c,
                key:      'maskType',
                choice:   maskTypeNames,
                name:     'mask type',
                tooltip:  'Mask boundary shape',
                onChange: onMaskTypeChanged,
            }),
            maskValueR: ParamFloat({ obj: c, key: 'maskValueR', min: -2, max: 2, step: 0.01, name: 'mask U / R', tooltip: 'Outside fill channel 0', onChange: oc }),
            maskValueG: ParamFloat({ obj: c, key: 'maskValueG', min: -2, max: 2, step: 0.01, name: 'mask V / G', tooltip: 'Outside fill channel 1', onChange: oc }),
            shape:      (mShapeParamObj = ParamObj({ name: 'shape', obj: mShape, tooltip: 'Mask shape geometry' })),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const valRow = ParamUiRow({ name: 'fill', tooltip: 'Outside-mask fill value (U/R, V/G)' });
        return {
            maskType:   p.maskType,
            _valRow:    valRow,
            maskValueR: valRow.contain(p.maskValueR, { tooltip: 'Channel 0 (U / Re)' }),
            maskValueG: valRow.contain(p.maskValueG, { tooltip: 'Channel 1 (V / Im)' }),
            shape:      p.shape,
        };
    }

    // ── public API ────────────────────────────────────────────────────────────

    return {
        init,
        getRequiredPrograms,
        getId:         () => mIdRef.id,
        setId:         (id) => { mIdRef.id = id; },
        setOnIdChange: (fn) => { mOnIdChange = fn; },
        setOnChange:   (fn) => { mOnChange = fn; },
        getName:       () => mIdRef.id || 'Mask',
        getClassName:  () => MYNAME,
        getParams,
        getPanelParams,
        get enabled()  { return !!mConfig.enabled; },
        process,
    };

} // MaskWorker
