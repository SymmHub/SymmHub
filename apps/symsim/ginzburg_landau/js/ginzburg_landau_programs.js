/**
 * ginzburg_landau_programs.js
 *
 * GPU shader program definitions for the Ginzburg-Landau simulation workers.
 *
 * Exports:
 *   GL_programs  — programBuilder result; call GL_programs.getProgram(gl, name)
 *   gsFragments  — fragment list for initFragments() in Ginzburg-Landau workers
 */

import {
    GinzburgLandauFragments as GLF,
    ShaderFragments         as SF,
    programBuilder,
} from './modules.js';

// ── Fragment references ───────────────────────────────────────────────────────

const fragGL_utils = { obj: GLF, id: 'GL_utils' };
const fragGL_reset = { obj: GLF, id: 'GL_reset' };
const fragGL_step  = { obj: GLF, id: 'GL_step' };

const fragBaseVertex       = { obj: SF, id: 'canvasVertexShader' };
const fragSimplexNoise     = { obj: SF, id: 'simplexNoise' };
const fragUtils            = { obj: SF, id: 'utils' };
const fragIsplane          = { obj: SF, id: 'isplane' };
const fragInversiveSampler = { obj: SF, id: 'inversiveSampler' };
const fragSymSampler       = { obj: SF, id: 'symSamplerShader' };
const fragAddNoise         = { obj: SF, id: 'addNoiseShader' };

// ── All fragments — passed to initFragments() before first use ────────────────

export const gsFragments = [
    fragGL_utils,
    fragGL_reset,
    fragGL_step,
    fragBaseVertex,
    fragSimplexNoise,
    fragUtils,
    fragIsplane,
    fragInversiveSampler,
    fragSymSampler,
    fragAddNoise,
];

// ── Shared vertex stage ───────────────────────────────────────────────────────

const baseVertexShader = { frags: [fragBaseVertex] };

// ── Program compositions ──────────────────────────────────────────────────────

const progGL_reset = {
    name: 'GL_reset',
    vs: baseVertexShader,
    fs: { frags: [fragGL_utils, fragGL_reset] },
};

const progGL_step = {
    name: 'GL_step',
    vs: baseVertexShader,
    fs: { frags: [fragGL_step] },
};

const progSymSampler = {
    name: 'SymSampler',
    vs: baseVertexShader,
    fs: { frags: [fragIsplane, fragInversiveSampler, fragSymSampler] },
};

const progSymNoise = {
    name: 'SymNoise',
    vs: baseVertexShader,
    fs: { frags: [fragUtils, fragIsplane, fragInversiveSampler, fragSimplexNoise, fragAddNoise] },
};

// ── Program registry ─────────────────────────────────────────────────────────

const glPrograms = {
    glReset:    progGL_reset,
    glStep:     progGL_step,
    symSampler: progSymSampler,
    symNoise:   progSymNoise,
};

export const GL_programs = programBuilder(glPrograms, /* compileAll = */ false);
