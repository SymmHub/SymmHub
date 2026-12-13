import { runAttractorApp } from './modules.js';
import { presets } from './presets_color.js';

// colour symmetry (docs/symchaos_color_symmetry_plan.md): the presets carry the colour
// keys (rule, cosets, class colours); the group maker can make every group, its default
// is the wallpaper groups of the presets so far
runAttractorApp({ presets, presetsFolder: 'presets/color/', groupName: 'Wallpaper' });
