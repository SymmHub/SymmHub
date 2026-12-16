export const densityLayers =
/*glsl*/`
//
//  the colour picture of a density histogram with a cell for each class of a subgroup H of
//  the group (lib/symhublib/DensityLayers.js; docs/symchaos_color_symmetry_plan.md 5.5).
//
//  The Fold G-Buffer (foldPassPerm24, the permutations of the sides from the class table,
//  read as orbits) gives the fold of the pixel into F and its permutation perm: perm[c] is
//  the class a fold started in class c ends in. Colour c reads the cell perm[c] at the
//  folded point. The counts of the cells add up to the plain histogram, so the tone mapping
//  (densityTone) takes the lightness of the plain picture from them, and the colour from the
//  mix: a colour per class (the palette), or the colours of the points with the hue of
//  class c turned by c/n of the circle. The tone is taken at the texels and filtered after,
//  as the plain picture's texture is, so that the lightness is the plain picture's at any
//  zoom; the cells are summed in their order, as the plain picture sums them.
//
//  The placement s (plan section 17): colour c is the class τ(c) of the table, τ the exchange
//  of 0 and s, and reads the cell perm[τ(c)]. By orbits the cells are n x n, row r the hits
//  as the walk from the class τ(r) of the table sees them, and colour c reads the cell
//  (c, perm[0]): a column, whose sum is the plain histogram as a row's is.
//
//  The inks (docs/symchaos_inks_plan.md): each colour paints with its own ink on a paper,
//  instead of tinting the lightness of the total density. n_c the hits colour c reads, N their
//  sum, s() the coverage (densityCoverage), I_c the ink in the gamma's space, P the paper's:
//    mix    the plain picture's coverage, the inks mixed by the shares of the hits:
//           C = mix(P, sum n_c I_c / N, s(N))
//    print  a coverage per colour, inks that meet darken: C = P prod (1 - s(n_c) (1 - I_c))
//    light  a coverage per colour, inks that meet add:    C = P + sum s(n_c) I_c
//  A texel without hits is the paper. Sums and products over the colours, so the picture's
//  colour symmetry stays. The paper is drawn wherever the fold reaches, the inks inside the
//  pattern box. Saturation and invert are of the tone (off) only.
//
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform float u_pixelSize;     // for the anti-aliased edge of the pattern box
uniform vec2  uBufCenter;      // the pose of the pattern box (as bufferToScreenImage)
uniform vec2  uBufScale;
uniform float uTransparency;
uniform int   uInterpolation;  // INTERP_LINEAR, INTERP_BIQUADRATIC, INTERP_BOX (texUtils)
uniform int   uDataSource;     // IMAGE_CHANNEL_RGBA..IMAGE_CHANNEL_A (texUtils)
uniform bool  uUseMipmap;      // sample per-cell RGBA16F mipmap array when zoomed out

uniform highp sampler2D      uFoldGeomBuf;
uniform highp usampler2D     uFoldPermBuf;
uniform highp sampler2DArray uLayersMip;   // unpacked per-cell density mip chain (RGBA16F)

uniform highp sampler2D uLayers;   // the cells: r the count, gba the sums of the hits' colours
uniform int  uLayerCount;          // n, the classes
uniform int  uLayerCols;           // the columns of the grid of the cells
uniform int  uLayerCell;           // the side of a cell, texels
uniform int  uLayerPitch;          // from a cell to the next, texels
uniform bool uLayerHueShift;       // the points' colours turned (true), or the palette
uniform vec3 uLayerColors[MAX_COLORS_COUNT];   // the palette: the colour of class c
uniform bool uLayerOrbits;         // by orbits: n x n cells, colour c reads the row c
uniform int  uLayerHome;           // the placement s: colour c is the class τ(c) of the table
uniform int  uLayerInks;           // INKS_OFF (densityTone), INKS_MIX, INKS_PRINT, INKS_LIGHT
uniform vec4 uLayerPaper;          // the paper under the inks: its colour and alpha
uniform vec3 uLayerInkLin[MAX_COLORS_COUNT];   // the palette in the gamma's space: the inks
uniform float uLayerAlpha[MAX_COLORS_COUNT];   // per-colour mask/opacity (0 = hidden, 1 = full)

// the inks (DensityLayers.DENSITY_INKS, in its order)
#define INKS_OFF   0
#define INKS_MIX   1
#define INKS_PRINT 2
#define INKS_LIGHT 3

// τ, the exchange of the classes 0 and s
int layersSwap(int c){
    return (c == 0) ? uLayerHome : ((c == uLayerHome) ? 0 : c);
}

// the hue of rgb turned by the angle a about the grey axis: the cosine palette of the
// points' colours (SymChaos's coloring_hue) moves along its hue so
vec3 hueTurn(vec3 rgb, float a){
    const vec3 k = vec3(0.5773502691896258);
    float cs = cos(a);
    float sn = sin(a);
    return rgb * cs + cross(k, rgb) * sn + k * (dot(k, rgb) * (1. - cs));
}

// the inverse of the permutation of the classes: the colour that reads each cell
uvec4 layersInverse(uvec4 perm){
    uvec4 inv = uvec4(0u);
    for (int c = 0; c < uLayerCount; c++){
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

// the picture at the texel t of the cells (0 <= t < cell): the n cells read here, in their
// order, each in the colour that reads it. inv: the colour that reads each cell (by cosets);
// col: the column of the pixel's class (by orbits)
vec4 layersToneAt(ivec2 t, uvec4 inv, int col){
    float total = 0.;
    vec3 sum = vec3(0.);       // the tone: the colours of the hits
    vec3 inks = vec3(0.);      // mix: the inks times the hits; light: times the coverages
    vec3 filt = vec3(1.);      // print: the inks' filters
    float turn = 6.283185307179586 / float(uLayerCount);
    for (int j = 0; j < uLayerCount; j++){
        // the cell, and its colour
        int k = uLayerOrbits ? j * uLayerCount + col : j;
        int c = uLayerOrbits ? j : layersSwap(int(get_perm_val(inv, uint(j))));
        float alpha = uLayerAlpha[c];
        if (alpha <= 0.) continue;
        ivec2 org = ivec2(k % uLayerCols, k / uLayerCols) * uLayerPitch;
        vec4 h = texelFetch(uLayers, org + t, 0);
        float w = h.r * alpha;
        total += w;
        if (uLayerInks == INKS_OFF) {
            if (uLayerHueShift) sum += hueTurn(h.gba, turn * float(c)) * alpha;
            else                sum += w * uLayerColors[c];
        } else if (w > 0.) {
            // the ink of colour c: its swatch, or the mean colour of its hits turned by c/n
            vec3 ink = uLayerHueShift ? toneLin(hueTurn(h.gba, turn * float(c)) / h.r) : uLayerInkLin[c];
            if (uLayerInks == INKS_MIX) {
                inks += w * ink;
            } else {
                float a = densityCoverage(h.r) * alpha;
                if (uLayerInks == INKS_PRINT) filt *= vec3(1.) - a * (vec3(1.) - ink);
                else                          inks += a * ink;
            }
        }
    }
    if (uLayerInks == INKS_OFF) return densityTone(total, sum);
    vec3 paper = toneLin(uLayerPaper.rgb);
    vec3 color = paper;
    if (total > 0.) {
        if (uLayerInks == INKS_MIX)        color = mix(paper, inks / total, densityCoverage(total));
        else if (uLayerInks == INKS_PRINT) color = paper * filt;
        else                               color = paper + inks;
    }
    return inkOnPaper(color, uLayerPaper);
}

// the nearest texel of uv (the texture box [0, 1]^2)
vec4 layersBox(vec2 uv, uvec4 inv, int col){
    ivec2 t = clamp(ivec2(uv * float(uLayerCell)), ivec2(0), ivec2(uLayerCell - 1));
    return layersToneAt(t, inv, col);
}

// the four texels round uv, mixed as a linear filter mixes them; the texels wrap round the
// cell as the plain picture's texture repeats
vec4 layersLinear(vec2 uv, uvec4 inv, int col){
    float cell = float(uLayerCell);
    vec2 p = uv * cell - 0.5;
    vec2 i0 = floor(p);
    vec2 f = p - i0;
    ivec2 a = ivec2(mod(i0, cell));
    ivec2 b = ivec2(mod(i0 + 1., cell));
    vec4 c00 = layersToneAt(a, inv, col);
    vec4 c10 = layersToneAt(ivec2(b.x, a.y), inv, col);
    vec4 c01 = layersToneAt(ivec2(a.x, b.y), inv, col);
    vec4 c11 = layersToneAt(b, inv, col);
    return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}

// four linear samples, as texture_biquad (texUtils) takes them
vec4 layersBiquad(vec2 uv, uvec4 inv, int col){
    float res = float(uLayerCell);
    vec2 q = fract(uv * res);
    vec2 c = (q*(q - 1.0) + 0.5) / res;
    vec2 w0 = uv - c;
    vec2 w1 = uv + c;
    vec4 s = layersLinear(vec2(w0.x, w0.y), inv, col) + layersLinear(vec2(w0.x, w1.y), inv, col)
           + layersLinear(vec2(w1.x, w1.y), inv, col) + layersLinear(vec2(w1.x, w0.y), inv, col);
    return s / 4.0;
}

// mipmapped sample across the unpacked per-cell array (uLayersMip stores counts and
// colorSums normalized by uToneScale in RGBA16F; multiply back by uToneScale here)
vec4 layersMipAt(vec2 uv, float lod, uvec4 inv, int col){
    float total = 0.;
    vec3 sum = vec3(0.);
    vec3 inks = vec3(0.);
    vec3 filt = vec3(1.);
    float turn = 6.283185307179586 / float(uLayerCount);
    for (int j = 0; j < uLayerCount; j++){
        int k = uLayerOrbits ? j * uLayerCount + col : j;
        int c = uLayerOrbits ? j : layersSwap(int(get_perm_val(inv, uint(j))));
        float alpha = uLayerAlpha[c];
        if (alpha <= 0.) continue;
        vec4 h = textureLod(uLayersMip, vec3(uv, float(k)), lod) * uToneScale;
        float w = h.r * alpha;
        total += w;
        if (uLayerInks == INKS_OFF) {
            if (uLayerHueShift) sum += hueTurn(h.gba, turn * float(c)) * alpha;
            else                sum += w * uLayerColors[c];
        } else if (w > 0.) {
            vec3 ink = uLayerHueShift ? toneLin(hueTurn(h.gba, turn * float(c)) / h.r) : uLayerInkLin[c];
            if (uLayerInks == INKS_MIX) {
                inks += w * ink;
            } else {
                float a = densityCoverage(h.r) * alpha;
                if (uLayerInks == INKS_PRINT) filt *= vec3(1.) - a * (vec3(1.) - ink);
                else                          inks += a * ink;
            }
        }
    }
    if (uLayerInks == INKS_OFF) {
        if (total > 0. && total < 1.) sum /= total;
        return densityTone(total, sum);
    }
    vec3 paper = toneLin(uLayerPaper.rgb);
    vec3 color = paper;
    if (total > 0.) {
        if (uLayerInks == INKS_MIX)        color = mix(paper, inks / total, densityCoverage(total));
        else if (uLayerInks == INKS_PRINT) color = paper * filt;
        else                               color = paper + inks;
    }
    return inkOnPaper(color, uLayerPaper);
}

void main() {
    ivec2 pix = ivec2(gl_FragCoord.xy);
    vec4 fg = texelFetch(uFoldGeomBuf, pix, 0);
    if (fg.w < 0.5) {
        outColor = vec4(0,0,0,0);
        return;
    }
    // the paper under the inks (premultiplied), wherever the fold reaches; none without inks
    vec4 paper = (uLayerInks == INKS_OFF) ? vec4(0.) : vec4(uLayerPaper.rgb * uLayerPaper.a, uLayerPaper.a);
    // the folded point in the texture box (the pose of the pattern box, bufferPose)
    float bendScale;
    vec2 tc = bufBentCoord(cMul(uBufScale, (fg.xy - uBufCenter)), bendScale);
    vec2 uv = tc + vec2(0.5, 0.5);
    tc = abs(tc);
    float sdb = max(tc.x, tc.y) - 0.5;  // signed distance to the texture box
    float blurWidth = u_pixelSize*0.5;
    float mask = 1. - smoothstep(-blurWidth, blurWidth, sdb);
    if (mask <= 0.) {
        outColor = applyImageChannel(paper, uDataSource) * (1. - uTransparency);
        return;
    }
    uvec4 perm = texelFetch(uFoldPermBuf, pix, 0);
    uvec4 inv = uLayerOrbits ? uvec4(0u) : layersInverse(perm);
    int col = uLayerOrbits ? int(get_perm_val(perm, 0u)) : 0;
    float lod = uUseMipmap ? max(0.0, log2(float(uLayerCell) * u_pixelSize * fg.z * length(uBufScale) * bendScale)) : 0.0;
    vec4 color;
    if (uUseMipmap && lod >= 0.5) {
        color = layersMipAt(uv, lod, inv, col);
    } else {
        if (uInterpolation == INTERP_BOX)              color = layersBox(uv, inv, col);
        else if (uInterpolation == INTERP_BIQUADRATIC) color = layersBiquad(uv, inv, col);
        else                                           color = layersLinear(uv, inv, col);
        if (uUseMipmap && lod > 0.0) {
            color = mix(color, layersMipAt(uv, lod, inv, col), lod * 2.0);
        }
    }
    outColor = applyImageChannel(color * mask + paper * (1. - mask), uDataSource) * (1. - uTransparency);
}
`;

export const densityLayersUnpack =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform highp sampler2D uLayers;
uniform int   uLayerCols;
uniform int   uLayerCell;
uniform int   uLayerPitch;
uniform int   uCellIndex;
uniform float uInvToneScale;

void main() {
    ivec2 t = clamp(ivec2(vUv * float(uLayerCell)), ivec2(0), ivec2(uLayerCell - 1));
    ivec2 org = ivec2(uCellIndex % uLayerCols, uCellIndex / uLayerCols) * uLayerPitch;
    vec4 h = texelFetch(uLayers, org + t, 0);
    // Normalize by uToneScale so values stay well inside RGBA16F finite range
    float d = min(h.r * uInvToneScale, 60000.0);
    vec3 c = (h.r > 0.0) ? (h.gba / h.r) * d : vec3(0.0);
    outColor = vec4(d, c);
}
`;
