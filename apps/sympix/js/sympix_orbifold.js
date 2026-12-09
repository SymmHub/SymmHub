import { startSympix, buildOrbifoldMenu } from './modules.js';
import { presets } from './presets_orbifold.js';

startSympix({
    groupType:     'Orbifold',
    imageArray:    true,
    presetsFolder: 'presets/orbifold/',
    presets,
    // the page opens on a pattern of two images in 2*34 rather than the bare defaults
    preset:        'presets/orbifold/basic_default.json',
    uiOptions:     { menuBuilder: buildOrbifoldMenu },
});
