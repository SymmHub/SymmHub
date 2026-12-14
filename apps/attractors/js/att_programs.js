import {
    Shaders as AttShaders,    
} from './shaders/modules.js';

import {
    programBuilder,
    LibShaders,
    CROWN_GROUP,
    SMOOTH_GPU_COPIES,
} from './modules.js';


const MYNAME = 'att_programs';

const complexFrag = {obj:LibShaders, id:'complex'};
const isplaneFrag = {obj:LibShaders, id: 'isplane'};
const inversiveSamplerFrag = {obj:LibShaders, id: 'inversiveSampler'};
const subgroupFoldFrag = {obj:LibShaders, id: 'subgroupFold'};
// the copies of a point near the paired sides of F (the smoothing, SmoothCopies.js on the CPU)
const smoothCopiesFrag = {obj:LibShaders, id: 'smoothCopies'};
// the map of a wallpaper group's, a frieze's or a rosette's orbifold made of an equivariant field (OrbifoldField.js on the CPU)
const orbifoldFieldFrag = {obj:LibShaders, id: 'orbifoldField'};
// the map of any group's orbifold made of a field of bumps (BumpField.js on the CPU)
const orbifoldBumpsFrag = {obj:LibShaders, id: 'orbifoldBumps'};
// the tone mapping of the histogram, the library's (the colour picture of DensityLayers.js takes it too)
const densityToneFrag = {obj:LibShaders, id: 'densityTone'};


const attUtils              = {obj:AttShaders, id:'utils'};
const drawHistVert          = {obj:AttShaders, id:'draw_hist_vert'};
const drawHistFrag          = {obj:AttShaders, id:'draw_hist_frag'};
const blitVert              = {obj:AttShaders, id:'blit_vert'};
const initQrand2Frag        = {obj:AttShaders, id:'init_qrand2_frag'};
const accumulatorCrownVert  = {obj:AttShaders, id:'accumulator_crown_vert'};
const accumulatorVert       = {obj:AttShaders, id:'accumulator_vert'};
const accumulatorFrag       = {obj:AttShaders, id:'accumulator_frag' };
const iteratorVert          = {obj:AttShaders, id:'iterator_vert' };
const iteratorCliffordFrag  = {obj:AttShaders, id:'iterator_clifford_frag' };
const iteratorDeJongFrag    = {obj:AttShaders, id:'iterator_dejong_frag' };
const iteratorConradiFrag   = {obj:AttShaders, id:'iterator_conradi_frag' };
const iteratorTinkerbellFrag   = {obj:AttShaders, id:'iterator_tinkerbell_frag' };
const iteratorMandelbrotFrag   = {obj:AttShaders, id:'iterator_mandelbrot_frag' };
const iteratorFieldIconsFrag   = {obj:AttShaders, id:'iterator_field_icons_frag' };
const iteratorOrbifoldFieldFrag = {obj:AttShaders, id:'iterator_orbifold_field_frag' };
const iteratorOrbifoldBumpsFrag = {obj:AttShaders, id:'iterator_orbifold_bumps_frag' };
const iteratorMainFrag      = {obj:AttShaders, id:'iterator_main_frag' };

const colorizeFrag          = {obj:AttShaders, id:'colorize_frag' };

const copyVert              = {obj:AttShaders, id:'copy_vert' };
const copyFrag              = {obj:AttShaders, id:'copy_frag' };
const symmetrizationVert    = {obj:AttShaders, id:'symmetrization_vert' };
const symmetrizationFrag    = {obj:AttShaders, id:'symmetrization_frag' };
const symClassPre           = {obj:AttShaders, id:'symmetrization_class_pre' };
const symClassFrag          = {obj:AttShaders, id:'symmetrization_class_frag' };
const smoothWordFrag        = {obj:AttShaders, id:'smooth_word' };
const subgroupCellFrag      = {obj:AttShaders, id:'subgroup_cell_frag' };
const lastFoldsCommon       = {obj:AttShaders, id:'last_folds_common' };
const foldCountersPre       = {obj:AttShaders, id:'fold_counters_pre' };
const foldCountersFrag      = {obj:AttShaders, id:'fold_counters_frag' };
const coloring_hue          = {obj:AttShaders, id:'coloring_hue' };


const accumulator = {
    name: 'accumulator', 
    vs: {frags:[complexFrag, attUtils, coloring_hue, accumulatorVert]}, 
    fs: {frags: [accumulatorFrag]},
};

// the crown of copies (AttractorCrown.js): a vertex reads CROWN_GROUP points and draws one of
// their copies, the accumulator's sprite times the copies it stands for
const accumulator_crown = {
    name: 'accumulator_crown',
    defines: `#define CROWN_WEIGHT 1\n#define CROWN_GROUP ${CROWN_GROUP}\n`,
    vs: {frags:[complexFrag, attUtils, coloring_hue, isplaneFrag, accumulatorCrownVert]},
    fs: {frags: [accumulatorFrag]},
};

const histogramRenderer = {
    name: 'histogramRenderer', 
    vs: {frags: [drawHistVert]}, 
    fs: {frags: [densityToneFrag, drawHistFrag]},
};


const gpuInitializer = {
    name: 'gpuInitializer',
    vs: {frags:[blitVert]},
    fs: {frags:[attUtils,initQrand2Frag]},
}

// the iterator programs: the attractor's frag (its iterate()) and the shared main
// (shaders/iterator_main.glsl.mjs). The smooth variants (name + 'Smooth' + k, the attractor's
// getIteratorProgram(gl, k)) map a point near the paired sides of F by the mix of the map at
// its copies (docs/symchaos_smooth_attractor_plan.md), at most k of them (SMOOTH_GPU_COPIES:
// the group's plan picks the smallest that holds its copies); the library's chunks come
// before the attractor's frag, whose names (mandelbrot's scale) then hide none of theirs.
// Their 'H' variants (name + 'Smooth' + k + 'H', getIteratorProgram(gl, k + 'H')) smooth on
// the subgroup's orbifold of the rule 'subgroup domain', with its class table and cells
function iteratorPrograms(name, frag, extra = []) {
    // the extra chunks the smooth variants do not have already
    const more = extra.filter(f => f !== complexFrag);
    const programs = {
        [name]: {
            name,
            vs: {frags:[iteratorVert]},
            fs: {frags:[colorizeFrag, ...extra, frag, iteratorMainFrag]},
        },
    };
    for (const k of SMOOTH_GPU_COPIES) {
        programs[name + 'Smooth' + k] = {
            name: name + 'Smooth' + k,
            defines: `#define SMOOTH_COPIES 1\n#define SMOOTH_K ${k}\n`,
            vs: {frags:[iteratorVert]},
            fs: {frags:[complexFrag, smoothCopiesFrag, colorizeFrag, ...more, frag, iteratorMainFrag]},
        };
        programs[name + 'Smooth' + k + 'H'] = {
            name: name + 'Smooth' + k + 'H',
            defines: `#define SMOOTH_COPIES 1\n#define SMOOTH_K ${k}\n#define SMOOTH_CELLS 1\n#define NO_FOLD_CODE 1\n`,
            vs: {frags:[iteratorVert]},
            fs: {frags:[isplaneFrag, inversiveSamplerFrag, complexFrag, symClassPre, subgroupFoldFrag,
                        smoothCopiesFrag, colorizeFrag, ...more, frag, iteratorMainFrag]},
        };
    }
    return programs;
}

const gpuCopy = {
    name: 'gpuCopy',
    vs: {frags:[copyVert]},
    fs: {frags:[copyFrag]},
}


const symmetrization = {
    name: 'symmetrization',
    vs: {frags:[symmetrizationVert]},
    //vs: {frags:[blitVert]},
    fs: {frags:[isplaneFrag, inversiveSamplerFrag, complexFrag, symmetrizationFrag]},
}

// colour symmetry (AttractorColorSym.js): the fold with the class of the point's tile, and the
// move of the second rule into the domain of the subgroup; the plain fold is not compiled
const symmetrizationClass = {
    name: 'symmetrizationClass',
    defines: '#define NO_PLAIN_FOLD 1\n',
    vs: {frags:[symmetrizationVert]},
    fs: {frags:[isplaneFrag, inversiveSamplerFrag, complexFrag, symClassPre, subgroupFoldFrag, smoothWordFrag, symClassFrag]},
}

const subgroupCell = {
    name: 'subgroupCell',
    defines: '#define NO_PLAIN_FOLD 1\n',
    vs: {frags:[symmetrizationVert]},
    fs: {frags:[isplaneFrag, inversiveSamplerFrag, complexFrag, symClassPre, subgroupFoldFrag, subgroupCellFrag]},
}

// the last k folds (shaders/last_folds.glsl.mjs): the counters of the points walked by the
// step's fold (the library's subFoldSteps calls countersCross at every side it crosses), and
// the fold of the points writing the class of the counter which has walked the last k folds
const foldCounters = {
    name: 'foldCounters',
    defines: '#define NO_PLAIN_FOLD 1\n#define SUB_FOLD_CROSSED(side) countersCross(side)\n',
    vs: {frags:[symmetrizationVert]},
    fs: {frags:[isplaneFrag, inversiveSamplerFrag, complexFrag, symClassPre, lastFoldsCommon, foldCountersPre, subgroupFoldFrag, smoothWordFrag, foldCountersFrag]},
}

const symmetrizationClassK = {
    name: 'symmetrizationClassK',
    defines: '#define NO_PLAIN_FOLD 1\n#define CLASS_FROM_COUNTERS 1\n',
    vs: {frags:[symmetrizationVert]},
    fs: {frags:[isplaneFrag, inversiveSamplerFrag, complexFrag, symClassPre, lastFoldsCommon, subgroupFoldFrag, smoothWordFrag, symClassFrag]},
}


export const AttPrograms = programBuilder({
    accumulator_crown,
    accumulator,
    histogramRenderer,
    gpuInitializer,
    ...iteratorPrograms('iteratorClifford',   iteratorCliffordFrag),
    ...iteratorPrograms('iteratorDeJong',     iteratorDeJongFrag),
    ...iteratorPrograms('iteratorConradi',    iteratorConradiFrag),
    ...iteratorPrograms('iteratorTinkerbell', iteratorTinkerbellFrag),
    ...iteratorPrograms('iteratorMandelbrot', iteratorMandelbrotFrag),
    ...iteratorPrograms('iteratorFieldIcons', iteratorFieldIconsFrag, [complexFrag]),
    ...iteratorPrograms('iteratorOrbifoldField', iteratorOrbifoldFieldFrag, [complexFrag, orbifoldFieldFrag]),
    ...iteratorPrograms('iteratorOrbifoldBumps', iteratorOrbifoldBumpsFrag, [complexFrag, orbifoldBumpsFrag]),
    gpuCopy,
    symmetrization,
    symmetrizationClass,
    subgroupCell,
    foldCounters,
    symmetrizationClassK,
}, false);

