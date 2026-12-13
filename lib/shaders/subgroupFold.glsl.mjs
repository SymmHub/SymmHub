export const SUBGROUP_FOLD =
/*glsl*/`
//
//  the fold into the fundamental domain of a subgroup H of the group G, by words of
//  G's generators only (lib/grouplib/SubgroupDomain.js is its CPU twin)
//
//  H is given by the cells of its domain D = T_0(F) u ... u T_{n-1}(F) and the class
//  table, packed by SubgroupDomain.packSubgroupDomain() into uSubData; G is the group of
//  uGroupData. A point folded into F by the pairing transforms of G carries the class of
//  its cell along: 0 for F itself, next[class][s] whenever the fold crosses side s; T_class
//  then maps the folded point into the cell of D it belongs to.
//
//  The includer declares uGroupData and uSubData: the overlay items (overlay_pre, or the
//  FOLD_PASS_SUB block of overlay_subgroup) and SymChaos's fold of the points
//  (apps/attractors, docs/symchaos_color_symmetry_plan.md). Needs isplane and
//  inversiveSampler (fetchInt, fetchSplane, inWallBounds).
//
//  An includer may define SUB_FOLD_CROSSED(side): subFoldSteps calls it at every side it
//  crosses, after the class has stepped across it (SymChaos's counters of the last folds,
//  apps/attractors/js/shaders/last_folds.glsl.mjs; the function declared before this chunk).
//

// header texel: x = domain offset (group layout), y = count of cells, z = count of sides of F, w = table offset
int subCellCount(){
    return int(texelFetch(uSubData, ivec2(0, 0), 0).y);
}

// table entry of (class, side): x = class of the cell across the wall, y = 1 for a wall between two H-tiles
vec4 subTableEntry(int cls, int side){
    vec4 h = texelFetch(uSubData, ivec2(0, 0), 0);
    return texelFetch(uSubData, ivec2(int(h.w) + cls*int(h.z) + side, 0), 0);
}

int subNextClass(int cls, int side){
    return int(subTableEntry(cls, side).x);
}

bool subIsBoundary(int cls, int side){
    return subTableEntry(cls, side).y > 0.5;
}

// apply the cell transform T_cell (F -> cell) to the point, or its inverse (the reflections in reverse order)
void subCellTransform(int cell, bool inverse, inout vec3 pnt, inout float scale){

    int transformsOffset = fetchInt(uSubData, 1);
    int transformOffset  = fetchInt(uSubData, transformsOffset + cell + 1);
    int refCount         = fetchInt(uSubData, transformOffset);
    int refsOffset       = transformOffset + 1;
    for(int k = 0; k < refCount; k++){
        int r = inverse ? (refCount - 1 - k) : k;
        iSPlane sp = fetchSplane(uSubData, refsOffset + 2*r);
        iReflect(sp, pnt, scale);
    }
}

#if !defined(NO_FOLD_CODE) && !defined(USE_FOLD_GBUFFER)
// the fold into F side by side, at most maxSteps sides, the class of the point's cell
// carried along from cls: the loop of iToFundamentalDomainSampler (inversiveSampler) with
// the class, the same sides in the same order. inDomain becomes 1 when the point is in F
void subFoldSteps(inout vec3 pnt, inout float scale, inout int cls, inout int inDomain, int maxSteps){

    float EPS = 1.e-7;
    int domainOffset        = fetchInt(uGroupData, 0);
    int transformsOffset    = fetchInt(uGroupData, 1);
    int domainSize          = fetchInt(uGroupData, domainOffset);
    int domainSplanesOffset = domainOffset + 1;
    int wallsOffset         = getWallsOffset(uGroupData, 0);

    for(int count = 0; count < maxSteps; count++){
        int found = 0;
        for(int g = 0; g < domainSize; g++){
            iSPlane sp = fetchSplane(uGroupData, domainSplanesOffset + g*2);
            // a side with bounds is crossed only within its stretch (inWallBounds)
            if(iDistance(sp, pnt) > EPS && inWallBounds(uGroupData, wallsOffset, g, pnt)){
                // outside across side g: the pairing transform of the side, and the class of the cell across it
                int transformOffset = fetchInt(uGroupData, transformsOffset + g + 1);
                int refCount = fetchInt(uGroupData, transformOffset);
                for(int r = 0; r < refCount; r++){
                    iSPlane rsp = fetchSplane(uGroupData, transformOffset + 1 + r*2);
                    iReflect(rsp, pnt, scale);
                }
                cls = subNextClass(cls, g);
                #ifdef SUB_FOLD_CROSSED
                SUB_FOLD_CROSSED(g);
                #endif
                found = 1;
                break;
            }
        }
        if(found == 0){
            inDomain = 1;
            break;
        }
    }
}
#endif // !NO_FOLD_CODE && !USE_FOLD_GBUFFER
/*glsl*/`;
