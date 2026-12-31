

const INTERP_LINEAR = 'linear';
const INTERP_QUADRATIC = 'biquadratic';
const INTERP_BOX = 'box';
const INTERP_BICUBIC = 'bicubic';

const InterpolationNames = [
    INTERP_LINEAR,
    INTERP_QUADRATIC,
    INTERP_BOX,
    INTERP_BICUBIC,
];


function getInterpolationId(name){
    return InterpolationNames.indexOf(name);
}

export {
    InterpolationNames,
    getInterpolationId
};
