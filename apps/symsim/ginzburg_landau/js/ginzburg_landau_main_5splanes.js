import {
    runGinzburgLandau,
} from './modules.js';
import { presets }           from './presets_5splanes.js';

runGinzburgLandau({
    presets,
    presetsPath: 'presets/5splanes/',
    groupName: '5 Splanes',
    defaultParams: {
        pattern:  { patternTransform: { centerX: 0, centerY: 0, scale: 2.3, angle: 0 } },
        symmetry: { options: { iterations: 48 } },
    },
});