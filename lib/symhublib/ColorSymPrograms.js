import {
    ShaderFragments as SF,
    programBuilder,
} from './modules.js';

//
//  programs of the color symmetry layers: Color Images (VisualizationColorSym)
//  and Color Tiles (VisualizationColorTiles)
//

const fragBaseVertex     = {obj: SF, id: 'canvasVertexShader'};
const fragViewOffset     = {obj: SF, id: 'viewOffset'};   // the pixel's offset from the view's centre (view anchor, step 1b)
const fragIsplane        = {obj: SF, id: 'isplane'};
const fragSdf2d          = {obj: SF, id: 'sdf2d'};
const fragInversive      = {obj: SF, id: 'inversiveSampler'};
const fragComplex        = {obj: SF, id: 'complex'};
const fragUtils          = {obj: SF, id: 'utils'};
const fragTexUtils       = {obj: SF, id: 'texUtils'};
const fragBufferPose     = {obj: SF, id: 'bufferPose'};   // the placement of the pattern box as a Möbius map
const fragProjection     = {obj: SF, id: 'projection'};
const fragPermutations24 = {obj: SF, id: 'permutations24'};
const fragPlacementTrans = {obj: SF, id: 'placementTransition'};
const fragColorUtils     = {obj: SF, id: 'colorUtils'};
const fragColorImageArray = {obj: SF, id: 'colorImageArray'};
const fragColorImageSprites = {obj: SF, id: 'colorImageSprites'};
const fragColorTiles     = {obj: SF, id: 'colorTiles'};

const BASE_DEFINES = '#define USE_GLOBAL_UPERM 1\n';
const TRANS_DEFINES = '#define USE_GLOBAL_UPERM 1\n#define HAS_TRANSITION 1\n';

// Fast base variants (no transition/SDF code): used whenever transition mode is 'none'.
// Compiles 2.5x–8x faster on D3D11/ANGLE than the full transition shaders.
const colorImageArrayProgram = {
    name: 'ColorImageArray',
    defines: BASE_DEFINES,
    vs: {frags: [fragBaseVertex]},
    fs: {
        frags: [fragViewOffset, fragIsplane, fragInversive, fragComplex, fragBufferPose, fragUtils, fragTexUtils, fragProjection, fragPermutations24, fragColorUtils, fragColorImageArray]
    }
};

// Full transition variant (curtain clip + placement mixing + SDF fields): compiled lazily on first use.
const colorImageArrayTransProgram = {
    name: 'ColorImageArrayTrans',
    defines: TRANS_DEFINES,
    vs: {frags: [fragBaseVertex]},
    fs: {
        frags: [fragViewOffset, fragIsplane, fragSdf2d, fragInversive, fragComplex, fragBufferPose, fragUtils, fragTexUtils, fragProjection, fragPermutations24, fragPlacementTrans, fragColorUtils, fragColorImageArray]
    }
};

// Color Images of sprites (a drawing's items in buffers of their own)
const colorImageSpritesProgram = {
    name: 'ColorImageSprites',
    defines: BASE_DEFINES,
    vs: {frags: [fragBaseVertex]},
    fs: {
        frags: [fragViewOffset, fragIsplane, fragInversive, fragComplex, fragUtils, fragTexUtils, fragProjection, fragPermutations24, fragColorUtils, fragColorImageSprites]
    }
};

const colorImageSpritesTransProgram = {
    name: 'ColorImageSpritesTrans',
    defines: TRANS_DEFINES,
    vs: {frags: [fragBaseVertex]},
    fs: {
        frags: [fragViewOffset, fragIsplane, fragSdf2d, fragInversive, fragComplex, fragUtils, fragTexUtils, fragProjection, fragPermutations24, fragPlacementTrans, fragColorUtils, fragColorImageSprites]
    }
};

const colorTilesProgram = {
    name: 'ColorTiles',
    defines: BASE_DEFINES,
    vs: {frags: [fragBaseVertex]},
    fs: {
        frags: [fragViewOffset, fragIsplane, fragInversive, fragComplex, fragUtils, fragProjection, fragPermutations24, fragColorTiles]
    }
};

const colorTilesTransProgram = {
    name: 'ColorTilesTrans',
    defines: TRANS_DEFINES,
    vs: {frags: [fragBaseVertex]},
    fs: {
        frags: [fragViewOffset, fragIsplane, fragSdf2d, fragInversive, fragComplex, fragUtils, fragProjection, fragPermutations24, fragPlacementTrans, fragColorTiles]
    }
};

const programs = {
    'colorImageArray':        colorImageArrayProgram,
    'colorImageArrayTrans':   colorImageArrayTransProgram,
    'colorImageSprites':      colorImageSpritesProgram,
    'colorImageSpritesTrans': colorImageSpritesTransProgram,
    'colorTiles':             colorTilesProgram,
    'colorTilesTrans':        colorTilesTransProgram,
};

export const ColorSymPrograms = programBuilder(programs);
