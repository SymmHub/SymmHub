import {
    runGrayScott,
} from './modules.js';
import { presets } from './presets_color.js';

// Color-symmetry presets span Wallpaper, KLM, and KLMN/KLx groups;
// GroupMakerFactory switches automatically when a preset loads.
runGrayScott({
    presets,
    presetsPath: 'presets/color/',
    groupName: 'Wallpaper',
});
