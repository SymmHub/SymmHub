/**
 * fieldFrame.glsl.mjs
 *
 * Shared Fold G-Buffer / unfolded world-point lookup, bent pattern-box UV
 * mapping, anti-aliased box mask, channel inspection, and transparency finish
 * for all unified field visualization shaders.
 *
 * Expected prior fragments: complex, bufferPose, texUtils.
 */

export const fieldFrame =
/*glsl*/`
// Compute bent pattern-box UV in [0, 1]^2 and anti-aliased edge mask.
vec2 fieldWorldToUV(vec2 wp, vec2 bufScale, vec2 bufCenter, float pixelSize, out float bendScale, out float mask) {
    vec2 tc = bufBentCoord(cMul(bufScale, (wp - bufCenter)), bendScale);
    vec2 uv = tc + vec2(0.5, 0.5);
    tc = abs(tc);
    float sdb = max(tc.x, tc.y) - 0.5;
    float blurWidth = max(pixelSize * 0.5, 1e-5);
    mask = 1.0 - smoothstep(-blurWidth, blurWidth, sdb);
    return uv;
}

// Blend masked color over paper, apply display channel extraction, and opacity.
vec4 fieldFinishOutput(vec4 color, vec4 paper, float mask, int dataSource, float transparency) {
    return applyImageChannel(color * mask + paper * (1.0 - mask), dataSource) * (1.0 - transparency);
}

// Premultiplied paper color (transparent when in additive light mode or alpha <= 0.001).
vec4 fieldPremultPaper(vec4 paperColor, bool isLightMode) {
    if (isLightMode || paperColor.a <= 0.001) return vec4(0.0);
    return vec4(paperColor.rgb * paperColor.a, paperColor.a);
}

// Read (wp, scale) from FoldBuffer when enabled, otherwise identity vUv.
bool fieldReadFoldGeom(
    bool useFoldBuf,
    highp sampler2D foldGeomBuf,
    vec2 fallbackUv,
    out vec2 wp,
    out float scale,
    out ivec2 pix
) {
    pix = ivec2(gl_FragCoord.xy);
    if (useFoldBuf) {
        vec4 fg = texelFetch(foldGeomBuf, pix, 0);
        if (fg.w < 0.5) {
            wp = vec2(0.0);
            scale = 1.0;
            return false;
        }
        wp = fg.xy;
        scale = fg.z;
        return true;
    }
    wp = fallbackUv;
    scale = 1.0;
    return true;
}
`;
