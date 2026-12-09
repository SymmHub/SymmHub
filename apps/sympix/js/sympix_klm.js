import { startSympix } from './modules.js';
import { presets } from './presets_klm.js';

startSympix({ groupType: 'KLM', presetsFolder: 'presets/klm/', presets });
