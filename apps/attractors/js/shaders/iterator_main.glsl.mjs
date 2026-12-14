//
//  the main of the iterator programs (att_programs.js), after the attractor's frag, which
//  gives vec2 iterate(vec2 p) in the attractor's coordinates: a point of the points texture
//  -> its image, the colour value, and in w 1 (the fold with colour writes the class there).
//
//  With SMOOTH_COPIES (the program's smooth variant, docs/symchaos_smooth_attractor_plan.md)
//  a point of F near a paired side is mapped by the mix of the map at its copies near F, in
//  the group's coordinates (the library's smoothCopies chunk, the CPU's SmoothCopies.js):
//  random draws a copy by the weights and maps it, mean takes the weighted mean of the
//  images, equivariant carries each image back by its copy's element first. A step that
//  mixes nothing (or draws the point itself) is the plain step, number for number. With
//  uSmoothWord (colour on, random) w holds -1 - code, the code of the sides crossed to the
//  copy drawn (SmoothCopies.smoothWordCode), which the colour passes walk before the fold's
//  sides (symmetrization_class.glsl.mjs smooth_word).
//
//  With SMOOTH_CELLS (the rule 'subgroup domain'; the program's 'H' variant, with the
//  subgroup's chunk) the point comes moved into its cell, T_c x, its class c in w when
//  uSmoothCellW (after the first fold), and the copies are the subgroup's: the chunk's cell
//  hooks read the subgroup's class table and cells (uSubData).
//
export const iterator_main_frag =
/*glsl*/`
uniform sampler2D uPointsData;

out vec4 outPnt;  // result of iteration

#ifdef SMOOTH_COPIES
uniform vec2 uTransScale;    // attractor -> group coordinates: z = uTransScale p + uTransCenter
uniform vec2 uTransCenter;
uniform uint uSmoothSeed;    // the step's seed of the random draw
uniform bool uSmoothWord;    // write the code of the copy drawn into w

vec2 smToGroup(vec2 p){ return cMul(uTransScale, p) + uTransCenter; }
vec2 smToAttractor(vec2 z){ return cDiv(z - uTransCenter, uTransScale); }

// the map in the group's coordinates (the smoothCopies chunk's smoothMap)
vec2 smoothMap(vec2 z){
    return smToGroup(iterate(smToAttractor(z)));
}

#ifdef SMOOTH_CELLS
uniform bool uSmoothCellW;   // w holds the point's class (the points have been folded)

int smoothCellNext(int cls, int side){
    return subNextClass(cls, side);
}

vec2 smoothCellMove(int cls, vec2 p, bool inverse){
    if(cls <= 0) return p;
    vec3 q = vec3(p, 0.);
    float scale = 1.;
    subCellTransform(cls, inverse, q, scale);
    return q.xy;
}
#endif

// the seed of the point's random draw at this step
uint smSeed(){
    uvec2 q = uvec2(gl_FragCoord.xy);
    return scHash(q.x ^ scHash(q.y * 0x9e3779b9u ^ scHash(uSmoothSeed)));
}
#endif

void main () {

    vec4 p0 = texelFetch(uPointsData, ivec2(gl_FragCoord.xy), 0);
    vec2 p1 = iterate(p0.xy);
    float w = 1.;

#ifdef SMOOTH_COPIES
    int code = 0;
    if(uSmoothMode != 0){
#ifdef SMOOTH_CELLS
        // the class of the point, as the cell pass read it (none: F itself)
        scCell0 = uSmoothCellW ? int(p0.w + 0.5) : 0;
        if(scCell0 <= 0 || scCell0 >= subCellCount()) scCell0 = 0;
#endif
        vec2 fx;
        int n = smoothStep(smToGroup(p0.xy), smToGroup(p1), smSeed(), fx, code);
        // random from the point itself keeps its plain image
        if(n > 1 && (uSmoothMode != 1 || code != 0)) p1 = smToAttractor(fx);
    }
    if(uSmoothWord) w = -1. - float(code);
#endif

    float dist = colorize(p0.xy, p1);
    outPnt = vec4(p1, dist, w);

}
`;
