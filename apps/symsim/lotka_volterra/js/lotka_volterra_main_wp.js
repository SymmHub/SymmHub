import {
    runLotkaVolterra,
} from './modules.js';
import { presets } from './presets_wp.js';

runLotkaVolterra({
    presets,
    presetsPath: 'presets/wp/',
    groupName:   'Wallpaper',
});
