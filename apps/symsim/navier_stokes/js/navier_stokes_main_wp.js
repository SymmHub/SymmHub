import {
    runNavierStokes,
} from './modules.js';
import { presets } from './presets_wp.js';

runNavierStokes({
    presets,
    presetsPath: 'presets/wp/',
    groupName:   'Wallpaper',
});
