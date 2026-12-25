import {
    runCHNavierStokes,
} from './modules.js';
import { presets } from './presets_wp.js';

runCHNavierStokes({
    presets,
    presetsPath: 'presets/wp/',
    groupName:   'Wallpaper',
});
