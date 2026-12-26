import {
    runSPHFluid,
} from './modules.js';
import { presets } from './presets_wp.js';

runSPHFluid({
    presets,
    presetsPath: 'presets/wp/',
    groupName:   'Wallpaper',
});
