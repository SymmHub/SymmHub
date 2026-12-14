//
//  the last k folds of the rule 'last fold' (docs/symchaos_color_symmetry_plan.md section 18,
//  AttractorColorSym.js): every point keeps k counters, classes of the subgroup's cosets
//  which the folds walk. At step t the counter t mod k starts from F (class 0), the step's
//  fold walks every counter across the sides it crosses, and the point takes the class of
//  the counter (t+1) mod k, which has walked the folds of the last k steps. The counters are
//  an RGBA32UI texture of the points' size, 5 bits a counter, 6 to a component (as perm24
//  packs the permutations).
//
//  foldCounters (fold_counters_frag): the points after the map, the counters before the step
//  -> the counters after it; the fold is the library's subFoldSteps, which calls
//  countersCross at every side it crosses (SUB_FOLD_CROSSED, defined by the program).
//  symmetrizationClassK: symmetrization_class_frag with CLASS_FROM_COUNTERS, the fold of the
//  points writing the class of the counter (t+1) mod k after the step.
//

// counter i of the packed counters, and the counters with counter i set to v
export const last_folds_common =
/*glsl*/`
uint cntGet(uvec4 cnt, int i){
    uint ui = uint(i);
    uint comp = ui / 6u;
    uint shift = (ui - comp * 6u) * 5u;
    // a branchless select (no dynamic index of a uvec4: ANGLE/FXC spills those)
    uint word = (comp == 0u) ? cnt.x : ((comp == 1u) ? cnt.y : ((comp == 2u) ? cnt.z : cnt.w));
    return (word >> shift) & 0x1Fu;
}

uvec4 cntSet(uvec4 cnt, int i, uint v){
    uint ui = uint(i);
    uint comp = ui / 6u;
    uint shift = (ui - comp * 6u) * 5u;
    uint keep = ~(0x1Fu << shift);
    uint bits = (v & 0x1Fu) << shift;
    if (comp == 0u)      cnt.x = (cnt.x & keep) | bits;
    else if (comp == 1u) cnt.y = (cnt.y & keep) | bits;
    else if (comp == 2u) cnt.z = (cnt.z & keep) | bits;
    else                 cnt.w = (cnt.w & keep) | bits;
    return cnt;
}
`;

// before the subgroupFold chunk: the counters the fold walks, and the call it makes
export const fold_counters_pre =
/*glsl*/`
uvec4 gCounters;               // the counters of the point while its fold walks them
void countersCross(int side);  // the fold crossed a side (SUB_FOLD_CROSSED)
`;

export const fold_counters_frag =
/*glsl*/`
uniform sampler2D uPointsData;          // the points after the map, before the fold
uniform highp usampler2D uCounters;     // the counters before the step
uniform vec2 uTransScale;
uniform vec2 uTransCenter;
uniform int uMaxIter;
uniform int uCounterCount;              // k
uniform int uResetSlot;                 // t mod k: the counter which starts from F

out uvec4 outCounters;

// every counter steps across the side, as the class of the fold does
void countersCross(int side){
    for(int i = 0; i < uCounterCount; i++){
        gCounters = cntSet(gCounters, i, uint(subNextClass(int(cntGet(gCounters, i)), side)));
    }
}

void main(){

    ivec2 pix = ivec2(gl_FragCoord.xy);
    vec4 p0 = texelFetch(uPointsData, pix, 0);
    gCounters = cntSet(texelFetch(uCounters, pix, 0), uResetSlot, 0u);
    // after a step from a copy (the smoothing's random, smooth_word) every counter crosses
    // the sides to it first
    int code = smoothWordCode(p0.w);
    if(code > 0){
        int base = getDomainSize(uGroupData, 0) + 1;
        for(int q = smoothWordTop(code, base); q > 0; q /= base){
            int digit = code / q;
            digit -= (digit / base) * base;
            countersCross(digit - 1);
        }
    }

    // the fold of the point as the class pass folds it, in the group's coordinates
    vec3 p = vec3(cMul(uTransScale, p0.xy) + uTransCenter, 0.);
    float scale = 1.;
    int cls = 0;
    int inDomain = 0;
    subFoldSteps(p, scale, cls, inDomain, uMaxIter);

    outCounters = gCounters;
}
`;
