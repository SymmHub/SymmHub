import { startSympix } from './modules.js';
import { presets } from './presets_cyclic.js';

startSympix({ groupType: 'Cyclic', presetsFolder: 'presets/cyclic/', presets });
