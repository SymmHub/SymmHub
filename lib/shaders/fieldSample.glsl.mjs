/**
 * fieldSample.glsl.mjs
 *
 * Shared sampling, packing, permutation-swap, phase-twist, and finite-difference
 * tangent-frame Jacobian helpers for multidimensional field buffers:
 *   - 2D textures (linear / biquadratic / box / bicubic)
 *   - sampler2DArray slices (4-scalar, 2-complex, 1-vec2, 1-rgba)
 *   - Packed 2D atlas grids (SymChaos density layers)
 *
 * Expected prior fragments: texUtils (and permutations24 when using perm helpers).
 */

export const fieldSample =
/*glsl*/`
#ifndef INTERP_LINEAR
#define INTERP_LINEAR 0
#define INTERP_BIQUADRATIC 1
#define INTERP_BOX 2
#define INTERP_BICUBIC 3
#endif

float fieldCatmullWeight(float x) {
    float ax = abs(x);
    if (ax <= 1.0) return (1.5 * ax - 2.5) * ax * ax + 1.0;
    if (ax < 2.0)  return ((-0.5 * ax + 2.5) * ax - 4.0) * ax + 2.0;
    return 0.0;
}

vec4 fieldSampleBicubic2D(sampler2D tex, vec2 uv) {
    ivec2 sz = textureSize(tex, 0);
    vec2 pos = clamp(uv, vec2(0.0), vec2(1.0)) * vec2(sz) - vec2(0.5);
    ivec2 base = ivec2(floor(pos));
    vec2 f = pos - floor(pos);
    float wx[4];
    float wy[4];
    for (int i = 0; i < 4; i++) {
        wx[i] = fieldCatmullWeight(float(i - 1) - f.x);
        wy[i] = fieldCatmullWeight(float(i - 1) - f.y);
    }
    ivec2 maxPx = sz - ivec2(1);
    vec4 sum = vec4(0.0);
    vec4 lo = vec4(1e30);
    vec4 hi = vec4(-1e30);
    for (int j = 0; j < 4; j++) {
        int cy = clamp(base.y + j - 1, 0, maxPx.y);
        for (int i = 0; i < 4; i++) {
            int cx = clamp(base.x + i - 1, 0, maxPx.x);
            vec4 s = texelFetch(tex, ivec2(cx, cy), 0);
            sum += s * (wx[i] * wy[j]);
            if ((i == 1 || i == 2) && (j == 1 || j == 2)) {
                lo = min(lo, s);
                hi = max(hi, s);
            }
        }
    }
    return clamp(sum, lo, hi);
}

vec4 fieldSampleBicubicArray(highp sampler2DArray arr, vec2 uv, int slice) {
    ivec2 sz = textureSize(arr, 0).xy;
    vec2 pos = clamp(uv, vec2(0.0), vec2(1.0)) * vec2(sz) - vec2(0.5);
    ivec2 base = ivec2(floor(pos));
    vec2 f = pos - floor(pos);
    float wx[4];
    float wy[4];
    for (int i = 0; i < 4; i++) {
        wx[i] = fieldCatmullWeight(float(i - 1) - f.x);
        wy[i] = fieldCatmullWeight(float(i - 1) - f.y);
    }
    ivec2 maxPx = sz - ivec2(1);
    vec4 sum = vec4(0.0);
    vec4 lo = vec4(1e30);
    vec4 hi = vec4(-1e30);
    for (int j = 0; j < 4; j++) {
        int cy = clamp(base.y + j - 1, 0, maxPx.y);
        for (int i = 0; i < 4; i++) {
            int cx = clamp(base.x + i - 1, 0, maxPx.x);
            vec4 s = texelFetch(arr, ivec3(cx, cy, slice), 0);
            sum += s * (wx[i] * wy[j]);
            if ((i == 1 || i == 2) && (j == 1 || j == 2)) {
                lo = min(lo, s);
                hi = max(hi, s);
            }
        }
    }
    return clamp(sum, lo, hi);
}

// Involution swapping class 0 and placement s.
int fieldSwapHome(int c, int placement) {
    return (c == 0) ? placement : ((c == placement) ? 0 : c);
}

float fieldPickCh4(vec4 v, int ch) {
    return (ch == 0) ? v.x : ((ch == 1) ? v.y : ((ch == 2) ? v.z : v.w));
}

vec2 fieldPickPair(vec4 v, int offset) {
    return (offset == 1) ? v.yz : ((offset == 2) ? v.zw : v.xy);
}

// Clamped biquadratic sampling for 2D textures.
vec4 fieldSampleTex2D(sampler2D tex, vec2 uv, int interp) {
    if (interp == INTERP_BOX) {
        ivec2 sz = textureSize(tex, 0);
        ivec2 iq = clamp(ivec2(uv * vec2(sz)), ivec2(0), sz - ivec2(1));
        return texelFetch(tex, iq, 0);
    }
    if (interp == INTERP_BIQUADRATIC) {
        vec2 res = vec2(textureSize(tex, 0));
        vec2 q = fract(uv * res);
        vec2 c = (q * (q - 1.0) + 0.5) / res;
        vec2 w0 = clamp(uv - c, vec2(0.0), vec2(1.0));
        vec2 w1 = clamp(uv + c, vec2(0.0), vec2(1.0));
        vec4 s = texture(tex, vec2(w0.x, w0.y))
               + texture(tex, vec2(w0.x, w1.y))
               + texture(tex, vec2(w1.x, w1.y))
               + texture(tex, vec2(w1.x, w0.y));
        return s * 0.25;
    }
    if (interp == INTERP_BICUBIC) {
        return fieldSampleBicubic2D(tex, uv);
    }
    return texture(tex, uv);
}

// Clamped linear / biquadratic / box sampling for a sampler2DArray slice.
vec4 fieldSampleArraySlice(highp sampler2DArray arr, vec2 uv, int slice, int interp) {
    float z = float(slice);
    if (interp == INTERP_BOX) {
        ivec2 sz = textureSize(arr, 0).xy;
        ivec2 iq = clamp(ivec2(uv * vec2(sz)), ivec2(0), sz - ivec2(1));
        return texelFetch(arr, ivec3(iq, slice), 0);
    }
    if (interp == INTERP_BIQUADRATIC) {
        vec2 res = vec2(textureSize(arr, 0).xy);
        vec2 q = fract(uv * res);
        vec2 c = (q * (q - 1.0) + 0.5) / res;
        vec2 w0 = clamp(uv - c, vec2(0.0), vec2(1.0));
        vec2 w1 = clamp(uv + c, vec2(0.0), vec2(1.0));
        vec4 s = texture(arr, vec3(w0.x, w0.y, z))
               + texture(arr, vec3(w0.x, w1.y, z))
               + texture(arr, vec3(w1.x, w1.y, z))
               + texture(arr, vec3(w1.x, w0.y, z));
        return s * 0.25;
    }
    if (interp == INTERP_BICUBIC) {
        return fieldSampleBicubicArray(arr, uv, slice);
    }
    return texture(arr, vec3(uv, z));
}

// Option A tangent pullback frame from Fold G-Buffer (zero extra VRAM).
// Computes orthonormal Q ~= norm(d(fg.xy)/d(screen)) so transpose(Q) * v_local
// rotates/reflects a fundamental-domain vec2 into screen/world orientation.
mat2 fieldEstimateJacobianQ(highp sampler2D foldGeomBuf, ivec2 pix, out float detSign, out bool valid) {
    ivec2 sz = textureSize(foldGeomBuf, 0);
    ivec2 maxPx = sz - ivec2(1);
    vec4 c  = texelFetch(foldGeomBuf, clamp(pix, ivec2(0), maxPx), 0);
    vec4 px1 = texelFetch(foldGeomBuf, clamp(pix + ivec2(1, 0), ivec2(0), maxPx), 0);
    vec4 mx1 = texelFetch(foldGeomBuf, clamp(pix - ivec2(1, 0), ivec2(0), maxPx), 0);
    vec4 py1 = texelFetch(foldGeomBuf, clamp(pix + ivec2(0, 1), ivec2(0), maxPx), 0);
    vec4 my1 = texelFetch(foldGeomBuf, clamp(pix - ivec2(0, 1), ivec2(0), maxPx), 0);

    valid = false;
    detSign = 1.0;
    if (c.w < 0.5) return mat2(1.0);

    // Estimate expected per-pixel FD step from the minimum valid neighbor jump
    float bestLen = 1e9;
    if (px1.w > 0.5) bestLen = min(bestLen, length(px1.xy - c.xy));
    if (mx1.w > 0.5) bestLen = min(bestLen, length(c.xy - mx1.xy));
    if (py1.w > 0.5) bestLen = min(bestLen, length(py1.xy - c.xy));
    if (my1.w > 0.5) bestLen = min(bestLen, length(c.xy - my1.xy));
    if (!(bestLen > 1e-9 && bestLen < 1e8)) return mat2(1.0);
    float jumpCap = bestLen * 3.5;

    bool okPx = (px1.w > 0.5) && (length(px1.xy - c.xy) < jumpCap);
    bool okMx = (mx1.w > 0.5) && (length(c.xy - mx1.xy) < jumpCap);
    bool okPy = (py1.w > 0.5) && (length(py1.xy - c.xy) < jumpCap);
    bool okMy = (my1.w > 0.5) && (length(c.xy - my1.xy) < jumpCap);

    vec2 dx = vec2(0.0);
    if (okPx && okMx) dx = 0.5 * (px1.xy - mx1.xy);
    else if (okPx)    dx = px1.xy - c.xy;
    else if (okMx)    dx = c.xy - mx1.xy;

    vec2 dy = vec2(0.0);
    if (okPy && okMy) dy = 0.5 * (py1.xy - my1.xy);
    else if (okPy)    dy = py1.xy - c.xy;
    else if (okMy)    dy = c.xy - my1.xy;

    float lx = length(dx);
    float ly = length(dy);
    if (lx < 1e-9 && ly < 1e-9) return mat2(1.0);

    if (lx >= 1e-9 && ly >= 1e-9) {
        vec2 ex = dx / lx;
        vec2 ey = dy / ly;
        detSign = (ex.x * ey.y - ex.y * ey.x) < 0.0 ? -1.0 : 1.0;
        // Re-orthogonalize ey against ex preserving orientation sign
        ey = normalize(vec2(-ex.y, ex.x) * detSign);
        valid = true;
        return mat2(ex, ey);
    }
    if (lx >= 1e-9) {
        vec2 ex = dx / lx;
        vec2 ey = vec2(-ex.y, ex.x);
        valid = true;
        return mat2(ex, ey);
    }
    vec2 ey = dy / ly;
    vec2 ex = vec2(ey.y, -ey.x);
    valid = true;
    return mat2(ex, ey);
}

#if defined(USE_GLOBAL_UPERM) || defined(FIELD_WITH_PERM)
// Inverse of a 24-element 5-bit packed permutation (requires permutations24).
uvec4 fieldPermInverse(uvec4 perm, int count) {
    uvec4 inv = uvec4(0u);
    for (int c = 0; c < count; c++) {
        uint j = get_perm_val(perm, uint(c));
        uint comp = j / 6u;
        uint bits = uint(c) << ((j - comp * 6u) * 5u);
        if (comp == 0u)      inv.x |= bits;
        else if (comp == 1u) inv.y |= bits;
        else if (comp == 2u) inv.z |= bits;
        else                 inv.w |= bits;
    }
    return inv;
}

// Forward Z_N / D_N character twist: A(q) = exp(+i*2*pi*perm[0]/N) * A(q0)^(+-1).
vec2 fieldApplyPhaseTwist(vec2 z, uvec4 perm, int order, bool allowDihedral) {
    int n = max(2, order);
    uint shiftIdx = get_perm_val(perm, 0u);
    if (allowDihedral && n >= 3) {
        uint p1 = get_perm_val(perm, 1u);
        uint diff = (p1 + uint(n) - shiftIdx) % uint(n);
        if (diff == uint(n - 1)) {
            z.y = -z.y;
        }
    }
    float ang = 6.283185307179586 * float(shiftIdx) / float(n);
    float cs = cos(ang);
    float sn = sin(ang);
    return vec2(z.x * cs - z.y * sn, z.x * sn + z.y * cs);
}
#endif
`;
