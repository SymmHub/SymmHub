import {
    ShaderFragments as SF,
    programBuilder,
    isFoldBufferSupported,
} from './modules.js';

//
//  programs of the color symmetry layers: Color Images (VisualizationColorSym)
//  and Color Tiles (VisualizationColorTiles)
//
//  Option A architecture:
//    When EXT_color_buffer_float + MRT is supported (gbufBuilder, ~97%+ of WebGL2 devices),
//    base shaders read folded (wpnt, scale, status) and currentPerm directly from the
//    shared Fold G-Buffer (zero folding or projection code inside visualization shaders).
//    Curtain / clip / domain transitions run as 1- or 2-layer sequential passes composited
//    by the lightweight 'transitionComposite' shader; per-motif/per-sprite 'shape' & 'self'
//    SDF transitions use lean lazily-compiled *Shape variants (no clip/domain/projection/fold).
//
//    When float MRT is unavailable (inlineBuilder), falls back cleanly to the classic
//    inline shaders with BASE_DEFINES / TRANS_DEFINES.
//

const fragBaseVertex          = { obj: SF, id: 'canvasVertexShader' };
const fragViewOffset          = { obj: SF, id: 'viewOffset' };
const fragIsplane             = { obj: SF, id: 'isplane' };
const fragSdf2d               = { obj: SF, id: 'sdf2d' };
const fragInversive           = { obj: SF, id: 'inversiveSampler' };
const fragComplex             = { obj: SF, id: 'complex' };
const fragUtils               = { obj: SF, id: 'utils' };
const fragTexUtils            = { obj: SF, id: 'texUtils' };
const fragBufferPose          = { obj: SF, id: 'bufferPose' };
const fragProjection          = { obj: SF, id: 'projection' };
const fragPermutations24      = { obj: SF, id: 'permutations24' };
const fragPlacementTrans      = { obj: SF, id: 'placementTransition' };
const fragTransitionComposite = { obj: SF, id: 'transitionComposite' };
const fragColorUtils          = { obj: SF, id: 'colorUtils' };
const fragColorImageArray     = { obj: SF, id: 'colorImageArray' };
const fragColorImageSprites   = { obj: SF, id: 'colorImageSprites' };
const fragColorTiles          = { obj: SF, id: 'colorTiles' };
const fragCopy                = { obj: SF, id: 'copyShader' };

// Defines for inline fallback programs
const BASE_DEFINES  = '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n';
const TRANS_DEFINES = '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define HAS_TRANSITION 1\n';

// Defines for decoupled Fold G-Buffer programs
const GBUF_BASE_DEFINES      = '#define USE_GLOBAL_UPERM 1\n#define USE_FOLD_GBUFFER 1\n';
const GBUF_SHAPE_DEFINES     = '#define USE_GLOBAL_UPERM 1\n#define USE_FOLD_GBUFFER 1\n#define HAS_SHAPE_TRANSITION 1\n';
const COMPOSITE_DEFINES      = '#define NO_FOLD_CODE 1\n';

const blitLayerProgram = {
    name: 'BlitLayer',
    vs: { frags: [fragBaseVertex] },
    fs: { frags: [fragCopy] },
};

// ── Decoupled Fold G-Buffer programs (primary path) ──────────────────────────

const gbufColorTilesProgram = {
    name: 'ColorTiles_GBuf',
    defines: GBUF_BASE_DEFINES,
    vs: { frags: [fragBaseVertex] },
    fs: {
        frags: [fragPermutations24, fragColorTiles]
    }
};

const gbufColorImageArrayProgram = {
    name: 'ColorImageArray_GBuf',
    defines: GBUF_BASE_DEFINES,
    vs: { frags: [fragBaseVertex] },
    fs: {
        frags: [fragIsplane, fragInversive, fragComplex, fragBufferPose, fragUtils, fragPermutations24, fragColorUtils, fragColorImageArray]
    }
};

// Lean shape-only SDF transition variant (no clip, no domain SDF, no projection, no folding)
const gbufColorImageArrayShapeProgram = {
    name: 'ColorImageArrayShape_GBuf',
    defines: GBUF_SHAPE_DEFINES,
    vs: { frags: [fragBaseVertex] },
    fs: {
        frags: [fragIsplane, fragSdf2d, fragInversive, fragComplex, fragBufferPose, fragUtils, fragPermutations24, fragPlacementTrans, fragColorUtils, fragColorImageArray]
    }
};

const gbufColorImageSpritesProgram = {
    name: 'ColorImageSprites_GBuf',
    defines: GBUF_BASE_DEFINES,
    vs: { frags: [fragBaseVertex] },
    fs: {
        frags: [fragIsplane, fragInversive, fragUtils, fragPermutations24, fragColorUtils, fragColorImageSprites]
    }
};

// Lean shape-only SDF sprite variant (supports per-sprite 'self' EDT & sprite-local SDFs)
const gbufColorImageSpritesShapeProgram = {
    name: 'ColorImageSpritesShape_GBuf',
    defines: GBUF_SHAPE_DEFINES,
    vs: { frags: [fragBaseVertex] },
    fs: {
        frags: [fragIsplane, fragSdf2d, fragInversive, fragUtils, fragPermutations24, fragPlacementTrans, fragColorUtils, fragColorImageSprites]
    }
};

// Lightweight 2-layer transition composite (clip, curtain, domain — zero folding / sprites)
const transitionCompositeProgram = {
    name: 'TransitionComposite',
    defines: COMPOSITE_DEFINES,
    vs: { frags: [fragBaseVertex] },
    fs: {
        frags: [fragViewOffset, fragIsplane, fragSdf2d, fragInversive, fragComplex, fragProjection, fragPlacementTrans, fragTransitionComposite]
    }
};

const gbufPrograms = {
    'colorImageArray':        gbufColorImageArrayProgram,
    'colorImageArrayShape':   gbufColorImageArrayShapeProgram,
    'colorImageSprites':      gbufColorImageSpritesProgram,
    'colorImageSpritesShape': gbufColorImageSpritesShapeProgram,
    'colorTiles':             gbufColorTilesProgram,
    'transitionComposite':    transitionCompositeProgram,
    'blitLayer':              blitLayerProgram,
};

// ── Inline fallback programs (when EXT_color_buffer_float MRT is unavailable) ─

const inlineColorImageArrayProgram = {
    name: 'ColorImageArray',
    defines: BASE_DEFINES,
    vs: { frags: [fragBaseVertex] },
    fs: {
        frags: [fragViewOffset, fragIsplane, fragInversive, fragComplex, fragBufferPose, fragUtils, fragTexUtils, fragProjection, fragPermutations24, fragColorUtils, fragColorImageArray]
    }
};

const inlineColorImageArrayTransProgram = {
    name: 'ColorImageArrayTrans',
    defines: TRANS_DEFINES,
    vs: { frags: [fragBaseVertex] },
    fs: {
        frags: [fragViewOffset, fragIsplane, fragSdf2d, fragInversive, fragComplex, fragBufferPose, fragUtils, fragTexUtils, fragProjection, fragPermutations24, fragPlacementTrans, fragColorUtils, fragColorImageArray]
    }
};

const inlineColorImageSpritesProgram = {
    name: 'ColorImageSprites',
    defines: BASE_DEFINES,
    vs: { frags: [fragBaseVertex] },
    fs: {
        frags: [fragViewOffset, fragIsplane, fragInversive, fragComplex, fragUtils, fragTexUtils, fragProjection, fragPermutations24, fragColorUtils, fragColorImageSprites]
    }
};

const inlineColorImageSpritesTransProgram = {
    name: 'ColorImageSpritesTrans',
    defines: TRANS_DEFINES,
    vs: { frags: [fragBaseVertex] },
    fs: {
        frags: [fragViewOffset, fragIsplane, fragSdf2d, fragInversive, fragComplex, fragUtils, fragTexUtils, fragProjection, fragPermutations24, fragPlacementTrans, fragColorUtils, fragColorImageSprites]
    }
};

const inlineColorTilesProgram = {
    name: 'ColorTiles',
    defines: BASE_DEFINES,
    vs: { frags: [fragBaseVertex] },
    fs: {
        frags: [fragViewOffset, fragIsplane, fragInversive, fragComplex, fragUtils, fragProjection, fragPermutations24, fragColorTiles]
    }
};

const inlineColorTilesTransProgram = {
    name: 'ColorTilesTrans',
    defines: TRANS_DEFINES,
    vs: { frags: [fragBaseVertex] },
    fs: {
        frags: [fragViewOffset, fragIsplane, fragSdf2d, fragInversive, fragComplex, fragUtils, fragProjection, fragPermutations24, fragPlacementTrans, fragColorTiles]
    }
};

const inlinePrograms = {
    'colorImageArray':        inlineColorImageArrayProgram,
    'colorImageArrayTrans':   inlineColorImageArrayTransProgram,
    'colorImageSprites':      inlineColorImageSpritesProgram,
    'colorImageSpritesTrans': inlineColorImageSpritesTransProgram,
    'colorTiles':             inlineColorTilesProgram,
    'colorTilesTrans':        inlineColorTilesTransProgram,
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

/**
 * Resolve sprite program name for a given transition mode and depth-sort buffer size.
 * @param {boolean|'shape'|'trans'} transKind  false/'none' = base, 'shape' = lean SDF variant, true/'trans' = inline transition variant
 * @param {number} [sortSize=DEFAULT_SPRITE_SORT_SIZE]
 */
export function spriteProgramName(transKind, sortSize = DEFAULT_SPRITE_SORT_SIZE) {
    const s = clampSpriteSortSize(sortSize);
    let base = 'colorImageSprites';
    if (transKind === 'shape') base = 'colorImageSpritesShape';
    else if (transKind) base = 'colorImageSpritesTrans';
    return (s === DEFAULT_SPRITE_SORT_SIZE) ? base : `${base}_sort${s}`;
}

function ensureSpriteVariant(map, progName) {
    if (map[progName]) return;
    const m = /^(colorImageSprites(?:Trans|Shape)?)_sort(\d+)$/.exec(progName);
    if (!m) return;
    const baseDef = map[m[1]];
    if (!baseDef) return;
    const sortSize = clampSpriteSortSize(Number(m[2]));
    map[progName] = {
        name: `${baseDef.name}_sort${sortSize}`,
        defines: `${baseDef.defines || ''}#define MAX_HITS ${sortSize}\n`,
        vs: { frags: baseDef.vs.frags.map(f => ({ ...f })) },
        fs: { frags: baseDef.fs.frags.map(f => ({ ...f })) },
    };
}

const gbufBuilder   = programBuilder(gbufPrograms);
const inlineBuilder = programBuilder(inlinePrograms);

function selectRegistry(gl) {
    return isFoldBufferSupported(gl)
        ? { map: gbufPrograms, builder: gbufBuilder }
        : { map: inlinePrograms, builder: inlineBuilder };
}

export const ColorSymPrograms = {
    getProgram(gl, progName) {
        const { map, builder } = selectRegistry(gl);
        ensureSpriteVariant(map, progName);
        return builder.getProgram(gl, progName);
    },
    isCompiled(gl, progName) {
        const { map, builder } = selectRegistry(gl);
        ensureSpriteVariant(map, progName);
        return builder.isCompiled(gl, progName);
    },
    startCompile(gl, progName) {
        const { map, builder } = selectRegistry(gl);
        ensureSpriteVariant(map, progName);
        return builder.startCompile(gl, progName);
    },
    getProgramNames: gbufBuilder.getProgramNames,
    spriteProgramName,
    clampSpriteSortSize,
    DEFAULT_SPRITE_SORT_SIZE,
    MIN_SPRITE_SORT_SIZE,
    MAX_SPRITE_SORT_SIZE,
};
