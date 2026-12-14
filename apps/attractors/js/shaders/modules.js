import {draw_hist_vert }        from './draw_hist_vert.glsl.mjs';
import {draw_hist_frag }        from './draw_hist_frag.glsl.mjs';
import {utils}                  from './utils.glsl.mjs';
import {blit_vert}              from './blit_vert.glsl.mjs';
import {init_qrand2_frag}       from './init_qrand2_frag.glsl.mjs';
import {coloring_hue}           from './coloring.glsl.mjs';

import {
    accumulator_vert,
    accumulator_frag,
} from './accumulator.glsl.mjs';

import {
    accumulator_crown_vert,
} from './accumulator_crown.glsl.mjs';

import {
    iterator_vert,
} from './iterator.glsl.mjs';

import {
    iterator_clifford_frag,
} from './iterator_clifford.glsl.mjs';

import {
    iterator_dejong_frag,
} from './iterator_dejong.glsl.mjs';

import {
    iterator_tinkerbell_frag,
} from './iterator_tinkerbell.glsl.mjs';

import {
    iterator_conradi_frag,
} from './iterator_conradi.glsl.mjs';

import {
    iterator_mandelbrot_frag,
} from './iterator_mandelbrot.glsl.mjs';

import {
    iterator_field_icons_frag,
} from './iterator_field_icons.glsl.mjs';

import {
    iterator_orbifold_field_frag,
} from './iterator_orbifold_field.glsl.mjs';

import {
    iterator_orbifold_bumps_frag,
} from './iterator_orbifold_bumps.glsl.mjs';

import {
    iterator_main_frag,
} from './iterator_main.glsl.mjs';

import {
    copy_vert,
    copy_frag,
} from './copy.glsl.mjs';

import {
    symmetrization_vert,
    symmetrization_frag,
} from './symmetrization.glsl.mjs';

import {
    symmetrization_class_pre,
    symmetrization_class_frag,
    subgroup_cell_frag,
    smooth_word,
} from './symmetrization_class.glsl.mjs';

import {
    last_folds_common,
    fold_counters_pre,
    fold_counters_frag,
} from './last_folds.glsl.mjs';

import {
    colorize_frag,
} from './colorize.glsl.mjs';

const MYNAME = import.meta.url;

export const Shaders = {
    getName: () => MYNAME,

    utils,
    blit_vert,
    init_qrand2_frag,
    draw_hist_vert,
    draw_hist_frag,
    accumulator_vert,
    accumulator_frag,
    accumulator_crown_vert,

    iterator_vert,
    iterator_dejong_frag,
    iterator_clifford_frag,
    iterator_conradi_frag,
    iterator_tinkerbell_frag,
    iterator_mandelbrot_frag,
    iterator_field_icons_frag,
    iterator_orbifold_field_frag,
    iterator_orbifold_bumps_frag,
    iterator_main_frag,

    colorize_frag,

    copy_vert,
    copy_frag,
    symmetrization_vert,
    symmetrization_frag,
    symmetrization_class_pre,
    symmetrization_class_frag,
    subgroup_cell_frag,
    smooth_word,
    last_folds_common,
    fold_counters_pre,
    fold_counters_frag,
    coloring_hue,
};
