import {
    runCahnHillard,
} from './modules.js';
import { presets } from './presets_wp.js';

runCahnHillard({
    presets,
    presetsPath: 'presets/wp/',
    groupName:   'Wallpaper',
});
