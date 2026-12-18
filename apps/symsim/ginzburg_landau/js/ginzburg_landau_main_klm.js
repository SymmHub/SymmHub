import {
    runGinzburgLandau,
} from './modules.js';
import { presets }           from './presets_klm.js';

runGinzburgLandau({
    presets,
    presetsPath: 'presets/klm/',
    groupName: 'KLM',
    defaultParams: {
        pattern:  { patternTransform: { centerX: 0, centerY: 0, scale: 1.4, angle: 0 } },
        symmetry: { options: { iterations: 48 } },
    },
});