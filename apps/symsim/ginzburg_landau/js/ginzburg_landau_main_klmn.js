import {
    runGinzburgLandau,
} from './modules.js';
import { presets }           from './presets_klmn.js';

runGinzburgLandau({
    presets,
    presetsPath: 'presets/klmn/',
    groupName: 'KLMN',
    defaultParams: {
        pattern:  { patternTransform: { centerX: 0, centerY: 0, scale: 1.5, angle: 0 } },
        symmetry: { options: { iterations: 48 } },
    },
});