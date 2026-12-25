import {
    runSwiftHohenberg,
} from './modules.js';
import { presets } from './presets_wp.js';

runSwiftHohenberg({
    presets,
    presetsPath: 'presets/wp/',
    groupName:   'Wallpaper',
});
