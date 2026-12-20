import {
    runGinzburgLandau,
} from './modules.js';
import { presets }           from './presets_color.js';

// Color-symmetry presets span Wallpaper, KLM, KLMN/KLx, and 5-generator Kleinian groups;
// GroupMakerFactory switches automatically when a preset loads.
runGinzburgLandau({
    presets,
    presetsPath: 'presets/color/',
    groupName: 'Wallpaper',
});
