/**
 * inkComposite.glsl.mjs
 *
 * Single shared commutative N-class ink compositor used by FluidColorLayers,
 * ComplexColorLayers, complexPhaseTwist, DensityLayers, nsPreviewComposite,
 * and unified VisualizationField shaders.
 *
 * Ink mode IDs preserve backward compatibility with FluidColorLayers / ComplexColorLayers:
 *   0 = INK_MODE_LIGHT (additive glow)
 *   1 = INK_MODE_MIX   (weighted smooth blend over paper)
 *   2 = INK_MODE_PRINT (subtractive multiplicative pigment over paper)
 *   3 = INK_MODE_TONE  (density-driven YUV lightness + color tint; requires densityTone)
 */

export const inkComposite =
/*glsl*/`
#define INK_MODE_LIGHT 0
#define INK_MODE_MIX   1
#define INK_MODE_PRINT 2
#define INK_MODE_TONE  3

#define INK_SPACE_SRGB  0
#define INK_SPACE_GAMMA 1

#define INK_COV_UNION   0
#define INK_COV_DENSITY 1

#define INK_LIGHT_SHOULDER 0
#define INK_LIGHT_LINEAR   1

#define INK_PAPER_ALPHA_COV       0
#define INK_PAPER_EXTRACT_OVERLAY 1

struct InkAccum {
    vec3  lightSum;
    vec3  mixSum;
    float weightSum;
    float oneMinusA;
    vec3  printFilt;
    float totalWeight;
    vec3  toneSum;
    vec3  densInks;
};

InkAccum inkInit() {
    InkAccum acc;
    acc.lightSum    = vec3(0.0);
    acc.mixSum      = vec3(0.0);
    acc.weightSum   = 0.0;
    acc.oneMinusA   = 1.0;
    acc.printFilt   = vec3(1.0);
    acc.totalWeight = 0.0;
    acc.toneSum     = vec3(0.0);
    acc.densInks    = vec3(0.0);
    return acc;
}

// Accumulate one normalized density/coverage sample a in [0, 1] (display/sRGB space).
void inkAccumScalar(inout InkAccum acc, float dens, vec3 ink, float alphaC, int inkMode) {
    float a = clamp(dens, 0.0, 1.0) * alphaC;
    if (a <= 1e-5) return;
    acc.oneMinusA *= (1.0 - a);
    acc.totalWeight += a;
    if (inkMode == INK_MODE_LIGHT) {
        acc.lightSum += a * ink;
    } else if (inkMode == INK_MODE_MIX) {
        acc.mixSum += a * ink;
        acc.weightSum += a;
    } else {
        acc.printFilt *= (vec3(1.0) - a * (vec3(1.0) - ink));
    }
}

// Accumulate one phase-shaded complex wave contribution (matches ComplexColorLayers mode 3).
void inkAccumPhaseShaded(
    inout InkAccum acc,
    float amp,
    float amp2,
    float shade,
    float gain,
    vec3 ink,
    float alphaC,
    int inkMode
) {
    float a = clamp(amp * gain, 0.0, 1.0) * alphaC;
    if (a <= 1e-5) return;
    acc.oneMinusA *= (1.0 - a);
    if (inkMode == INK_MODE_LIGHT) {
        acc.lightSum += a * (ink * shade);
    } else if (inkMode == INK_MODE_MIX) {
        float w = amp2 * alphaC;
        acc.mixSum += w * (ink * shade);
        acc.weightSum += w;
    } else {
        float pStrength = clamp(a * (0.35 + 0.65 * shade), 0.0, 1.0);
        acc.printFilt *= (vec3(1.0) - pStrength * (vec3(1.0) - ink));
    }
}

// Resolve standard sRGB union-coverage ink composition (Fluid / Complex / phase-twist).
vec4 inkResolveStandard(InkAccum acc, int inkMode, vec4 paperColor, int lightToneMap) {
    float cov = clamp(1.0 - acc.oneMinusA, 0.0, 1.0);
    if (inkMode == INK_MODE_LIGHT) {
        vec3 rgb = (lightToneMap == INK_LIGHT_LINEAR)
            ? clamp(acc.lightSum, 0.0, 1.0)
            : clamp(acc.lightSum / (vec3(1.0) + 0.25 * acc.lightSum), 0.0, 1.0);
        return vec4(rgb, cov);
    }
    if (inkMode == INK_MODE_MIX) {
        vec3 avg = (acc.weightSum > 1e-6) ? (acc.mixSum / acc.weightSum) : vec3(0.0);
        if (paperColor.a > 0.001) {
            vec3 over = mix(paperColor.rgb, avg, cov);
            return vec4(over * paperColor.a, paperColor.a);
        }
        return vec4(avg * cov, cov);
    }
    // INK_MODE_PRINT
    vec3 paperRgb = (paperColor.a > 0.001) ? paperColor.rgb : vec3(1.0);
    vec3 printed  = paperRgb * acc.printFilt;
    if (paperColor.a > 0.001) {
        return vec4(printed * paperColor.a, paperColor.a);
    }
    return vec4(printed * cov, cov);
}

#ifdef INK_WITH_DENSITY_TONE
// Accumulate one density histogram hit cell (requires densityTone fragment before inkComposite).
void inkAccumDensity(
    inout InkAccum acc,
    float hits,
    vec3 colorSum,
    vec3 inkDisplayRgb,
    vec3 inkLinearRgb,
    float alphaC,
    int inkMode,
    bool hueShift,
    float hueAngle
) {
    float w = hits * alphaC;
    acc.totalWeight += w;
    if (inkMode == INK_MODE_TONE) {
        if (hueShift) acc.toneSum += fieldHueTurn(colorSum, hueAngle) * alphaC;
        else          acc.toneSum += w * inkDisplayRgb;
    } else if (w > 0.0) {
        vec3 ink = hueShift ? toneLin(fieldHueTurn(colorSum, hueAngle) / hits) : inkLinearRgb;
        if (inkMode == INK_MODE_MIX) {
            acc.densInks += w * ink;
        } else {
            float a = densityCoverage(hits) * alphaC;
            if (inkMode == INK_MODE_PRINT) acc.printFilt *= vec3(1.0) - a * (vec3(1.0) - ink);
            else                           acc.lightSum  += a * ink;
        }
    }
}

// Resolve density-curve / gamma-space ink composition (exact parity with DensityLayers).
vec4 inkResolveDensity(InkAccum acc, int inkMode, vec4 paperColor) {
    if (inkMode == INK_MODE_TONE) return densityTone(acc.totalWeight, acc.toneSum);
    vec3 paper = toneLin(paperColor.rgb);
    vec3 color = paper;
    if (acc.totalWeight > 0.0) {
        if (inkMode == INK_MODE_MIX)        color = mix(paper, acc.densInks / acc.totalWeight, densityCoverage(acc.totalWeight));
        else if (inkMode == INK_MODE_PRINT) color = paper * acc.printFilt;
        else                                color = paper + acc.lightSum;
    }
    return inkOnPaper(color, paperColor);
}
#endif
`;
