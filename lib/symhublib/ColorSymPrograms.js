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
const fragCopy           = {obj: SF, id: 'copyShader'};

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

const blitLayerProgram = {
    name: 'BlitLayer',
    vs: {frags: [fragBaseVertex]},
    fs: {frags: [fragCopy]},
};

const programs = {
    'colorImageArray':        colorImageArrayProgram,
    'colorImageArrayTrans':   colorImageArrayTransProgram,
    'colorImageSprites':      colorImageSpritesProgram,
    'colorImageSpritesTrans': colorImageSpritesTransProgram,
    'colorTiles':             colorTilesProgram,
    'colorTilesTrans':        colorTilesTransProgram,
    'blitLayer':              blitLayerProgram,
};

export const DEFAULT_SPRITE_SORT_SIZE = 4;
export const MIN_SPRITE_SORT_SIZE = 1;
export const MAX_SPRITE_SORT_SIZE = 32;

export function clampSpriteSortSize(n) {
    const v = Math.round(Number(n));
    if (!Number.isFinite(v)) return DEFAULT_SPRITE_SORT_SIZE;
    return Math.max(MIN_SPRITE_SORT_SIZE, Math.min(MAX_SPRITE_SORT_SIZE, v));
}

export function spriteProgramName(useTrans, sortSize = DEFAULT_SPRITE_SORT_SIZE) {
    const s = clampSpriteSortSize(sortSize);
    const base = useTrans ? 'colorImageSpritesTrans' : 'colorImageSprites';
    return (s === DEFAULT_SPRITE_SORT_SIZE) ? base : `${base}_sort${s}`;
}

function ensureSpriteVariant(progName) {
    if (programs[progName]) return;
    const m = /^(colorImageSprites(?:Trans)?)_sort(\d+)$/.exec(progName);
    if (!m) return;
    const baseDef = programs[m[1]];
    if (!baseDef) return;
    const sortSize = clampSpriteSortSize(Number(m[2]));
    programs[progName] = {
        name: `${baseDef.name}_sort${sortSize}`,
        defines: `${baseDef.defines || ''}#define MAX_HITS ${sortSize}\n`,
        vs: { frags: baseDef.vs.frags.map(f => ({ ...f })) },
        fs: { frags: baseDef.fs.frags.map(f => ({ ...f })) },
    };
}

const baseBuilder = programBuilder(programs);

export const ColorSymPrograms = {
    getProgram(gl, progName) {
        ensureSpriteVariant(progName);
        return baseBuilder.getProgram(gl, progName);
    },
    isCompiled(gl, progName) {
        ensureSpriteVariant(progName);
        return baseBuilder.isCompiled(gl, progName);
    },
    startCompile(gl, progName) {
        ensureSpriteVariant(progName);
        return baseBuilder.startCompile(gl, progName);
    },
    getProgramNames: baseBuilder.getProgramNames,
    spriteProgramName,
    clampSpriteSortSize,
    DEFAULT_SPRITE_SORT_SIZE,
    MIN_SPRITE_SORT_SIZE,
    MAX_SPRITE_SORT_SIZE,
};
