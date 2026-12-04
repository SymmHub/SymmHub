// Implementation for Permutations of up to  24 elements, 
// 
import { fastFoldCommon, fastFoldCycleHelpers, makeFastFoldPrefixGLSL } from './fastFold.glsl.mjs';

export const permutations24 = 
/*glsl*/`

// the permutations held, one per side of the domain (PermutationPacking.js)
#define MAX_PERM_COUNT 32

#define MAX_COLORS_COUNT 24

#if !defined(NO_FOLD_CODE) && !defined(USE_FOLD_GBUFFER)
// the colour permutation of the view anchor (applyAnchor), set by each colour layer
uniform uvec4 uAnchorPerm;
#endif

uvec4 perm_identity(uint permSize){
  uvec4 perm = uvec4(0u);
  for(uint i = 0u; i < permSize; i++){
    uint comp = i / 6u;
    uint shift = (i - comp * 6u) * 5u;
    uint bits = i << shift;
    if (comp == 0u)      perm.x |= bits;
    else if (comp == 1u) perm.y |= bits;
    else if (comp == 2u) perm.z |= bits;
    else                 perm.w |= bits;
  }
  return perm;
}

// Extract a 5-bit value (0-23) from the permutation state (branchless select avoids ANGLE/FXC dynamic uvec4 spills)
uint get_perm_val(uvec4 perm, uint i) {
    uint comp = i / 6u;
    uint shift = (i - comp * 6u) * 5u;
    uint word = (comp == 0u) ? perm.x : ((comp == 1u) ? perm.y : ((comp == 2u) ? perm.z : perm.w));
    return (word >> shift) & 0x1Fu; // 0x1F is 31 (5 bits)
}

// Composes two full permutation states: P_new = P_outer(P_inner)
// pLength - length of the permutations (1-24)
uvec4 compose_perms(uvec4 outer_perm, uvec4 inner_perm, uint permSize){
    if (permSize <= 6u) {
        uint ox = outer_perm.x, ix = inner_perm.x, rx = 0u;
        for (uint i = 0u; i < permSize; i++) {
            uint sh = i * 5u;
            uint iv = (ix >> sh) & 0x1Fu;
            uint ov = (iv < 6u) ? ((ox >> (iv * 5u)) & 0x1Fu) : get_perm_val(outer_perm, iv);
            rx |= (ov << sh);
        }
        return uvec4(rx, 0u, 0u, 0u);
    }
    uvec4 result = uvec4(0u);
    for(uint i = 0u; i < permSize; i++) {
        uint inner_val = get_perm_val(inner_perm, i);
        uint outer_val = get_perm_val(outer_perm, inner_val);

        uint comp = i / 6u;
        uint shift = (i - comp * 6u) * 5u;
        uint bits = outer_val << shift;
        if (comp == 0u)      result.x |= bits;
        else if (comp == 1u) result.y |= bits;
        else if (comp == 2u) result.z |= bits;
        else                 result.w |= bits;
    }
    return result;
}
#if !defined(NO_FOLD_CODE) && !defined(USE_FOLD_GBUFFER)
#ifdef USE_GLOBAL_UPERM
uniform uvec4 uPermData[MAX_PERM_COUNT];
#endif

// Fast-folding permutation cycle-decomposition table (FastFoldPacking.js)
uniform bool uFastPermEnabled;
uniform highp usampler2D uFastPermData;

${fastFoldCommon}
${fastFoldCycleHelpers}
${makeFastFoldPrefixGLSL('perm24')}
//
//  transform point into fundamental domain of the group
//  group data is stored in sampler2D  
//
#ifdef USE_GLOBAL_UPERM
void iToFundamentalDomainSamplerPerm24(inout vec3 pnt, 
                                      sampler2D groupData, 
                                      int groupOffset, 
                                      uint permSize, 
                                      inout uvec4 currentPerm, 
                                      bool useOrbit,

                                      inout int inDomain, 
                                      inout int refcount, 
                                      inout float scale, 
                                      int maxIterations){
#else
void iToFundamentalDomainSamplerPerm24(inout vec3 pnt, 
                                      sampler2D groupData, 
                                      int groupOffset, 
                                      uvec4 permData[MAX_PERM_COUNT], 
                                      uint permSize, 
                                      inout uvec4 currentPerm, 
                                      bool useOrbit,

                                      inout int inDomain, 
                                      inout int refcount, 
                                      inout float scale, 
                                      int maxIterations){
#endif

    float EPS = 1.e-7;
    vec2 texScale = getTexScale(groupData);

    int domainOffset = fetchInt(groupData, groupOffset);
    int transformsOffset = fetchInt(groupData, groupOffset+1);

    int domainSize = fetchInt(groupData, domainOffset);
    // the bounds of the walls (inversiveSampler.glsl.mjs: inWallBounds)
    int wallsOffset = getWallsOffset(groupData, groupOffset);

    // location of splanes array 
    int domainSplanesOffset = domainOffset+1;
  
    refcount = 0;
    inDomain = 0;

    int maxSteps = maxIterations;
    bool doneFold = false;
    if (!uNoFastFold && (permSize <= 1u || uFastPermEnabled)) {
        int fastOffset = ffGetFastOffset(groupData, groupOffset);
        if (fastOffset > 0) {
            int fastMaxRes = ffFastFoldPrefixPerm24(pnt, groupData, groupOffset, fastOffset, uFastPermData, permSize, currentPerm, useOrbit, scale, refcount);
            if (fastMaxRes == -1) { inDomain = 1; doneFold = true; }
            else if (fastMaxRes == -2) { inDomain = 0; doneFold = true; }
            else if (fastMaxRes > 0) maxSteps = fastMaxRes;
        }
    }

    if (!doneFold) {
    for(int count = 0; count < maxSteps; count++){
    
        int found = 0;
        // we try to move the point into the interior of the fundamental domain, 
        // where all distance should be negative 
        // cycle over all pairing transforms 
        for(int g = 0; g < domainSize; g++){
            // side of the FD       
            iSPlane sp = fetchSplane(groupData,domainSplanesOffset + g*2);
            float ip = iDistance(sp, pnt);
            //if(abs(ip) < EPS) ip = 0.0;
            // outside the side, within the stretch of its wall it runs on
            if(ip > EPS && inWallBounds(groupData, wallsOffset, g, pnt)){
                // point is outside => transform the point 
                // get the transform data 
                int transformOffset = fetchInt(groupData, transformsOffset + g + 1);
                // location of transforms splanes 
                int transformSplanesOffset = transformOffset+1;
                //
                // count of reflections in the transformation 
                // 
                int refCount = fetchInt(groupData, transformOffset);
                // perform the transformation
                for(int r = 0; r  < refCount; r++){
                  
                    iSPlane rsp = fetchSplane(groupData,transformSplanesOffset + r*2); 
                    iReflect(rsp, pnt, scale);
                }
                // accumulate the permutation
                // the permutation composition is done in reverse order.
                // We work from point on screen toward the fundamental domain composing the
                // sequence of transformations in the process.
                // To get the final color permutation we need to find the permutation which corresponds 
                // to the sequence of _inverse_ transformations applied in _opposite_ order. 
                // The reverse composition of permutations does exactly that
                if (permSize > 1u) {
                    #ifdef USE_GLOBAL_UPERM
                    if(useOrbit) 
                        currentPerm = compose_perms(uPermData[g], currentPerm, permSize);
                    else 
                        currentPerm = compose_perms(currentPerm, uPermData[g], permSize);
                    #else
                    if(useOrbit) 
                        currentPerm = compose_perms(permData[g], currentPerm, permSize);
                    else 
                        currentPerm = compose_perms(currentPerm, permData[g], permSize);
                    #endif
                }

                refcount++;
                found = 1;
                break;        
            }
        }
        if(found == 0){
          // no new reflections found - we are in the fundamental domain
          inDomain = 1;			
          break;
        }		
	}    
    }
}
#endif // !NO_FOLD_CODE && !USE_FOLD_GBUFFER

`;
