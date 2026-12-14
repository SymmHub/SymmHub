//
//  colour symmetry (docs/symchaos_color_symmetry_plan.md, AttractorColorSym.js): the fold of
//  the points with the class of the tile of a subgroup H they land in, and the move of the
//  second rule into the domain of H. Both use the library's subgroupFold chunk (the overlay's
//  subgroup symmetry runs the same code) and the subgroup's domain in uSubData.
//
//  A point of the points texture: x, y, the colour value, and in w the class. The six
//  iterator shaders write 1 there; with colour on the fold writes the class, read back by
//  the move of the next step (the second rule) and, from phase B on, by the accumulator.
//  With the smoothing's random (iterator_main.glsl.mjs) the iterator writes -1 - code
//  there instead, the sides crossed to the copy it mapped, which the walk crosses first.
//

// the smoothing's random (docs/symchaos_smooth_attractor_plan.md): a step from a copy of the
// point; w < 0 holds -1 - code, the code of the sides crossed to the copy (the CPU's
// SmoothCopies.smoothWordCode: digits side + 1 base m + 1, m the sides of G, the last crossed
// the lowest). After the subgroupFold chunk
export const smooth_word =
/*glsl*/`
// the code in a point's w, 0 for none
int smoothWordCode(float w){
    return (w < -0.5) ? int(-w - 0.5) : 0;
}

// the largest power of base not above code (1 for code 0)
int smoothWordTop(int code, int base){
    int p = 1;
    for(int s = 0; s < 8; s++){
        if(p > code / base) break;
        p *= base;
    }
    return p;
}

// the class after the sides of the code, the first crossed first
int smoothWordClass(int cls, int code){
    if(code <= 0) return cls;
    int base = getDomainSize(uGroupData, 0) + 1;
    for(int p = smoothWordTop(code, base); p > 0; p /= base){
        int digit = code / p;
        digit -= (digit / base) * base;
        cls = subNextClass(cls, digit - 1);
    }
    return cls;
}
`;


// the samplers of the subgroupFold chunk, declared before it
export const symmetrization_class_pre =
/*glsl*/`
uniform sampler2D uGroupData;   // the group G (DataPacking.packGroupToSampler)
uniform sampler2D uSubData;     // the domain of H (SubgroupDomain.packSubgroupDomain)
`;

//  the fold into F by G as symmetrization_frag does it (the same sides in the same order,
//  no fast fold: SymChaos packs none), the class from uClassStart, written in w plus
//  uCellBase. The fold of the points: from 0, base 0, w is the class. By orbits (plan 17)
//  the same fold of the points before it, row r of the n x n cells: from τ(r), base r n,
//  w is the cell of the hit in that row. With CLASS_FROM_COUNTERS (the last k folds, plan
//  18, last_folds.glsl.mjs) w is the counter uReadSlot of the counters after the step
export const symmetrization_class_frag =
/*glsl*/`
uniform sampler2D uPointsData;
uniform vec2 uTransScale;
uniform vec2 uTransCenter;
uniform int uMaxIter;
uniform int uClassStart;   // the class the walk starts from (0: F's own)
uniform int uCellBase;     // added to the class in w (by orbits: the row's first cell)
#ifdef CLASS_FROM_COUNTERS
uniform highp usampler2D uCounters;   // the counters after the step's fold (foldCounters)
uniform int uReadSlot;                // (t+1) mod k: the counter which walked the last k folds
#endif

out vec4 outPnt;

void main(){

    vec4 p0 = texelFetch(uPointsData, ivec2(gl_FragCoord.xy), 0);

    // the point in the group's coordinates
    vec3 p = vec3(cMul(uTransScale, p0.xy) + uTransCenter, 0.);
    float scale = 1.;
    // after a step from a copy (the smoothing's random) the walk crosses the sides to it first
    int cls = smoothWordClass(uClassStart, smoothWordCode(p0.w));
    int inDomain = 0;
    subFoldSteps(p, scale, cls, inDomain, uMaxIter);
#ifdef CLASS_FROM_COUNTERS
    cls = int(cntGet(texelFetch(uCounters, ivec2(gl_FragCoord.xy), 0), uReadSlot));
#endif

    // back into the attractor's coordinates
    outPnt = vec4(cDiv(p.xy - uTransCenter, uTransScale), p0.z, float(uCellBase + cls));
}
`;

//  the second rule, before the map: the folded point x' of class c moves into the c-th tile
//  of the domain of H, z = T_c(x'). Class 0 is F itself (T_0 is the identity)
export const subgroup_cell_frag =
/*glsl*/`
uniform sampler2D uPointsData;
uniform vec2 uTransScale;
uniform vec2 uTransCenter;

out vec4 outPnt;

void main(){

    vec4 p0 = texelFetch(uPointsData, ivec2(gl_FragCoord.xy), 0);
    int cls = int(p0.w + 0.5);
    if(cls <= 0 || cls >= subCellCount()){
        outPnt = p0;
        return;
    }
    vec3 p = vec3(cMul(uTransScale, p0.xy) + uTransCenter, 0.);
    float scale = 1.;
    subCellTransform(cls, false, p, scale);
    outPnt = vec4(cDiv(p.xy - uTransCenter, uTransScale), p0.zw);
}
`;
