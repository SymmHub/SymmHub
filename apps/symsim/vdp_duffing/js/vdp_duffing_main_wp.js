import {
    runVdPDuffing,
} from './modules.js';
import { presets } from './presets_wp.js';

runVdPDuffing({
    presets,
    presetsPath: 'presets/wp/',
    groupName:   'Wallpaper',
});
