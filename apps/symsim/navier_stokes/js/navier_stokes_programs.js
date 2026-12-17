/**
 * navier_stokes_programs.js
 *
 * GPU shader program registry for the orbifold Navier-Stokes fluid simulation.
 *
 * Exports:
 *   NS_programs  — programBuilder result; call NS_programs.getProgram(gl, name)
 *   nsFragments  — fragment list passed to initFragments() before compilation
 */

import {
    NavierStokesFragments as NSF,
    ShaderFragments       as SF,
    programBuilder,
} from './modules.js';

// ── Fragment references ───────────────────────────────────────────────────────

const fragBaseVertex       = { obj: SF,  id: 'canvasVertexShader' };
const fragSimplexNoise     = { obj: SF,  id: 'simplexNoise' };
const fragIsplane          = { obj: SF,  id: 'isplane' };
const fragInversiveSampler = { obj: SF,  id: 'inversiveSampler' };
const fragInversiveFrame   = { obj: SF,  id: 'inversiveFrame' };

const fragNsCommon           = { obj: NSF, id: 'nsCommon' };
const fragNsCurl             = { obj: NSF, id: 'nsCurl' };
const fragNsVorticity        = { obj: NSF, id: 'nsVorticity' };
const fragNsDivergence       = { obj: NSF, id: 'nsDivergence' };
const fragNsPressureClear    = { obj: NSF, id: 'nsPressureClear' };
const fragNsPressureJacobi   = { obj: NSF, id: 'nsPressureJacobi' };
const fragNsGradientSubtract = { obj: NSF, id: 'nsGradientSubtract' };
const fragNsViscosity        = { obj: NSF, id: 'nsViscosity' };
const fragNsAdvection        = { obj: NSF, id: 'nsAdvection' };
const fragNsSplat            = { obj: NSF, id: 'nsSplat' };
const fragNsSymVelocity      = { obj: NSF, id: 'nsSymVelocity' };
const fragNsSymScalar        = { obj: NSF, id: 'nsSymScalar' };
const fragNsInitNoise        = { obj: NSF, id: 'nsInitNoise' };

// ── All fragments — passed to initFragments() before first use ────────────────

export const nsFragments = [
    fragBaseVertex,
    fragSimplexNoise,
    fragIsplane,
    fragInversiveSampler,
    fragInversiveFrame,
    fragNsCommon,
    fragNsCurl,
    fragNsVorticity,
    fragNsDivergence,
    fragNsPressureClear,
    fragNsPressureJacobi,
    fragNsGradientSubtract,
    fragNsViscosity,
    fragNsAdvection,
    fragNsSplat,
    fragNsSymVelocity,
    fragNsSymScalar,
    fragNsInitNoise,
];

// ── Shared vertex stage ───────────────────────────────────────────────────────

const baseVertexShader = { frags: [fragBaseVertex] };

// ── Program compositions ──────────────────────────────────────────────────────

const nsPrograms = {
    nsCurl: {
        name: 'NSCurl',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsCommon, fragNsCurl] },
    },
    nsVorticity: {
        name: 'NSVorticity',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsCommon, fragNsVorticity] },
    },
    nsDivergence: {
        name: 'NSDivergence',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsCommon, fragNsDivergence] },
    },
    nsPressureClear: {
        name: 'NSPressureClear',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsPressureClear] },
    },
    nsPressureJacobi: {
        name: 'NSPressureJacobi',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsPressureJacobi] },
    },
    nsGradientSubtract: {
        name: 'NSGradientSubtract',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsCommon, fragNsGradientSubtract] },
    },
    nsViscosity: {
        name: 'NSViscosity',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsCommon, fragNsViscosity] },
    },
    nsAdvection: {
        name: 'NSAdvection',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsCommon, fragNsAdvection] },
    },
    nsSplat: {
        name: 'NSSplat',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsSplat] },
    },
    nsSymVelocity: {
        name:    'NSSymVelocity',
        defines: '#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragInversiveFrame, fragNsCommon, fragNsSymVelocity] },
    },
    nsSymScalar: {
        name: 'NSSymScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragIsplane, fragInversiveSampler, fragNsCommon, fragNsSymScalar] },
    },
    nsInitNoise: {
        name: 'NSInitNoise',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragNsInitNoise] },
    },
};

export const NS_programs = programBuilder(nsPrograms, /* compileAll = */ false);
