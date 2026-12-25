/**
 * chns_fluid.glsl.mjs
 *
 * Self-contained shared G-symmetric incompressible Navier-Stokes shaders
 * (conformal Stam projection + semi-Lagrangian advection) aligned with
 * apps/symsim/navier_stokes/ conventions:
 *   - Physical orthonormal velocity v in [-1, 1]^2 world units/sec
 *   - Exact conformal curl, divergence, gradient subtract, viscosity, and
 *     length-preserving geodesic parallel-transport rotation on H^2/S^2
 *   - NO zero-clamp on advected Cahn-Hilliard phase concentrations (uses wide
 *     [-1.5, 2.5] safety clamp matching CHNS_stepLayers for mass conservation)
 *   - Exact tangent-frame Q^T pullback in CHNS_symVelocity via inversiveFrame
 */

export const CHNS_curl =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uVelocity;

void main() {
    vec2 texel = 1.0 / vec2(textureSize(uVelocity, 0));
    vec2 uvL = clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvR = clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvB = clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0));
    vec2 uvT = clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0));

    float muC = chnsEvalMu(vUv);
    float L = texture(uVelocity, uvL).y / max(chnsEvalMu(uvL), 1e-4);
    float R = texture(uVelocity, uvR).y / max(chnsEvalMu(uvR), 1e-4);
    float T = texture(uVelocity, uvT).x / max(chnsEvalMu(uvT), 1e-4);
    float B = texture(uVelocity, uvB).x / max(chnsEvalMu(uvB), 1e-4);

    float vorticity = 0.5 * (muC * muC) * (R - L - T + B);
    outColor = vec4(vorticity, 0.0, 0.0, 1.0);
}
`;

export const CHNS_vorticity =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uVelocity;
uniform sampler2D uCurl;
uniform float uCurlStrength;
uniform float uDt;

void main() {
    vec2 texel = 1.0 / vec2(textureSize(uVelocity, 0));
    vec2 uvL = clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvR = clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvB = clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0));
    vec2 uvT = clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0));

    float L = texture(uCurl, uvL).x;
    float R = texture(uCurl, uvR).x;
    float T = texture(uCurl, uvT).x;
    float B = texture(uCurl, uvB).x;
    float C = texture(uCurl, vUv).x;

    vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
    float len = length(force);
    force = (len > 1e-5) ? (force / len) : vec2(0.0);
    force *= uCurlStrength * C;
    force.y *= -1.0;

    vec2 vel = texture(uVelocity, vUv).xy;
    vel = clamp(vel + force * uDt, vec2(-25.0), vec2(25.0));
    outColor = vec4(vel, 0.0, 1.0);
}
`;

export const CHNS_divergence =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uVelocity;
uniform bool uReflectiveBoundary;

void main() {
    vec2 texel = 1.0 / vec2(textureSize(uVelocity, 0));
    vec2 uvL = vUv - vec2(texel.x, 0.0);
    vec2 uvR = vUv + vec2(texel.x, 0.0);
    vec2 uvB = vUv - vec2(0.0, texel.y);
    vec2 uvT = vUv + vec2(0.0, texel.y);

    vec2 C = texture(uVelocity, vUv).xy;
    float muC = max(chnsEvalMu(vUv), 1e-4);

    vec2 cL = clamp(uvL, vec2(0.0), vec2(1.0));
    vec2 cR = clamp(uvR, vec2(0.0), vec2(1.0));
    vec2 cT = clamp(uvT, vec2(0.0), vec2(1.0));
    vec2 cB = clamp(uvB, vec2(0.0), vec2(1.0));

    float L = texture(uVelocity, cL).x / max(chnsEvalMu(cL), 1e-4);
    float R = texture(uVelocity, cR).x / max(chnsEvalMu(cR), 1e-4);
    float T = texture(uVelocity, cT).y / max(chnsEvalMu(cT), 1e-4);
    float B = texture(uVelocity, cB).y / max(chnsEvalMu(cB), 1e-4);

    if (uReflectiveBoundary) {
        if (uvL.x < 0.0) L = -C.x / muC;
        if (uvR.x > 1.0) R = -C.x / muC;
        if (uvT.y > 1.0) T = -C.y / muC;
        if (uvB.y < 0.0) B = -C.y / muC;
    }

    float div = 0.5 * (R - L + T - B);
    outColor = vec4(div, 0.0, 0.0, 1.0);
}
`;

export const CHNS_pressureClear =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uTexture;
uniform float uValue;

void main() {
    outColor = uValue * texture(uTexture, vUv);
}
`;

export const CHNS_pressureJacobi =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uPressure;
uniform sampler2D uDivergence;

void main() {
    vec2 texel = 1.0 / vec2(textureSize(uPressure, 0));
    float L = texture(uPressure, clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).x;
    float R = texture(uPressure, clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).x;
    float B = texture(uPressure, clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).x;
    float T = texture(uPressure, clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).x;
    float div = texture(uDivergence, vUv).x;

    outColor = vec4(0.25 * (L + R + B + T - div), 0.0, 0.0, 1.0);
}
`;

export const CHNS_gradientSubtract =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uPressure;
uniform sampler2D uVelocity;

void main() {
    vec2 texel = 1.0 / vec2(textureSize(uPressure, 0));
    float L = texture(uPressure, clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).x;
    float R = texture(uPressure, clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).x;
    float B = texture(uPressure, clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).x;
    float T = texture(uPressure, clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).x;

    float muC = chnsEvalMu(vUv);
    vec2 vel = texture(uVelocity, vUv).xy;
    vel -= 0.5 * muC * vec2(R - L, T - B);
    outColor = vec4(vel, 0.0, 1.0);
}
`;

export const CHNS_viscosity =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uVelocity;
uniform sampler2D uVelocityInit;
uniform float uAlpha;

void main() {
    vec2 texel = 1.0 / vec2(textureSize(uVelocity, 0));
    vec2 vL = texture(uVelocity, clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).xy;
    vec2 vR = texture(uVelocity, clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).xy;
    vec2 vB = texture(uVelocity, clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).xy;
    vec2 vT = texture(uVelocity, clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).xy;
    vec2 v0 = texture(uVelocityInit, vUv).xy;

    float mu = chnsEvalMu(vUv);
    float alpha = uAlpha / max(mu * mu, 1e-4);
    vec2 vel = (vL + vR + vB + vT + alpha * v0) / (4.0 + alpha);
    outColor = vec4(vel, 0.0, 1.0);
}
`;

export const CHNS_advection =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uVelocity;
uniform sampler2D uSource;
uniform float uDt;
uniform float uDissipation;
uniform bool uIsVelocity;

void main() {
    vec2 vel = chnsSample(uVelocity, vUv).xy;
    float mu = chnsEvalMu(vUv);
    vec2 coord = clamp(vUv - 0.5 * uDt * mu * vel, vec2(0.0), vec2(1.0));
    vec4 result = chnsSample(uSource, coord);

    if (uIsVelocity && uMetricKind != CHNS_METRIC_EUCLIDEAN) {
        vec2 gradMu = chnsEvalGradMu(vUv);
        float theta = uDt * (result.y * gradMu.x - result.x * gradMu.y);
        float c = cos(theta);
        float s = sin(theta);
        result.xy = vec2(c * result.x - s * result.y, s * result.x + c * result.y);
    }

    float decay = 1.0 + max(0.0, uDissipation) * uDt;
    outColor = result / decay;
}
`;

export const CHNS_advectLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D            uVelocity;
uniform highp sampler2DArray uPhaseLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform float uDt;

void main() {
    float mu = chnsEvalMu(vUv);
    vec2 vel = chnsSample(uVelocity, vUv).xy;
    vec2 coord = clamp(vUv - 0.5 * uDt * mu * vel, vec2(0.0), vec2(1.0));
    vec4 sampled = chnsSampleArray(uPhaseLayers, coord, uSliceIndex);

    int baseIdx = uSliceIndex * 4;
    // Preserve slight chi undershoots/overshoots (NO zero-clamp!) for mass conservation.
    outColor = vec4(
        (baseIdx + 0 < uLayerCount) ? clamp(sampled.x, -1.5, 2.5) : 0.0,
        (baseIdx + 1 < uLayerCount) ? clamp(sampled.y, -1.5, 2.5) : 0.0,
        (baseIdx + 2 < uLayerCount) ? clamp(sampled.z, -1.5, 2.5) : 0.0,
        (baseIdx + 3 < uLayerCount) ? clamp(sampled.w, -1.5, 2.5) : 0.0
    );
}
`;

export const CHNS_advectScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uVelocity;
uniform sampler2D uSource; // RG32F: (.r = c, .g = mu)
uniform float uDt;

void main() {
    float mu = chnsEvalMu(vUv);
    vec2 vel = chnsSample(uVelocity, vUv).xy;
    vec2 coord = clamp(vUv - 0.5 * uDt * mu * vel, vec2(0.0), vec2(1.0));
    vec2 sampled = chnsSample(uSource, coord).rg;
    outColor = vec4(clamp(sampled.x, -1.5, 2.5), sampled.y, 0.0, 1.0);
}
`;

export const CHNS_splat =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSource;
uniform vec2  uPointA;
uniform vec2  uPointB;
uniform vec4  uValue;
uniform float uRadius;
uniform float uRingAspect;
uniform int   uShape;
uniform int   uBlendMode;

void main() {
    vec4 orig = texture(uSource, vUv);
    vec2 pnt = vUv * 2.0 - vec2(1.0);

    vec2 pa = pnt - uPointA;
    vec2 ba = uPointB - uPointA;
    float ba2 = dot(ba, ba);
    float h = (ba2 > 1e-10) ? clamp(dot(pa, ba) / ba2, 0.0, 1.0) : 0.0;
    vec2 p = pa - ba * h;

    float r = max(uRadius, 1e-4);
    float d2 = dot(p, p);
    float splat = 0.0;
    if (uShape == 1) {
        float d = sqrt(d2);
        splat = 1.0 - smoothstep(r * 0.92, r * 1.04, d);
    } else if (uShape == 2) {
        float d = sqrt(d2);
        float innerR = clamp(uRingAspect, 0.01, 0.98) * r;
        splat = (1.0 - smoothstep(r * 0.95, r * 1.05, d))
              * smoothstep(innerR * 0.95, innerR * 1.05, d);
    } else {
        splat = exp(-d2 / (r * r));
    }

    if (uBlendMode == 0) {
        vec2 vel = clamp(orig.xy + splat * uValue.xy, vec2(-25.0), vec2(25.0));
        outColor = vec4(vel, orig.z, orig.w);
    } else if (uBlendMode == 2) {
        outColor = orig + splat * uValue;
    } else {
        vec4 src = splat * uValue;
        float a = clamp(src.a, 0.0, 1.0);
        outColor = src + orig * (1.0 - a);
    }
}
`;

export const CHNS_symVelocity =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSource;
uniform sampler2D uGroupData;
uniform int   uIterations;
uniform float uSymMix;
uniform bool  uUseConformalScale;

void main() {
    vec3 pnt = vec3(vUv, 0.0);
    vec2 origUv = 0.5 * pnt.xy + vec2(0.5);
    vec4 origVal = texture(uSource, origUv);

    mat2 Q = mat2(1.0);
    int inDomain = 0;
    int refcount = 0;
    float scale = 1.0;

    iToFundamentalDomainFrame(pnt, Q, uGroupData, 0, inDomain, refcount, scale, uIterations);

    if (inDomain == 1 && refcount == 0) {
        outColor = origVal;
        return;
    }
    if (inDomain == 0) {
        outColor = vec4(mix(origVal.xy, vec2(0.0), uSymMix), 0.0, 1.0);
        return;
    }
    vec2 uv0 = 0.5 * pnt.xy + vec2(0.5);
    if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
        outColor = vec4(mix(origVal.xy, vec2(0.0), uSymMix), 0.0, 1.0);
        return;
    }
    vec2 v0 = chnsSample(uSource, uv0).xy;
    vec2 vSym = transpose(Q) * v0;
    if (uUseConformalScale) {
        vSym /= clamp(scale, 0.05, 20.0);
    }
    outColor = vec4(mix(origVal.xy, vSym, uSymMix), 0.0, 1.0);
}
`;

export const CHNS_symScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSource;
uniform sampler2D uGroupData;
uniform int   uIterations;
uniform float uSymMix;

void main() {
    vec3 pnt = vec3(vUv, 0.0);
    vec2 origUv = 0.5 * pnt.xy + vec2(0.5);
    vec4 origVal = texture(uSource, origUv);

    int inDomain = 0;
    int refcount = 0;
    float scale = 1.0;
    iToFundamentalDomainSampler(pnt, uGroupData, 0, inDomain, refcount, scale, uIterations);

    if (inDomain == 1 && refcount == 0) {
        outColor = origVal;
        return;
    }
    if (inDomain == 0) {
        outColor = mix(origVal, vec4(0.0), uSymMix);
        return;
    }
    vec2 uv0 = 0.5 * pnt.xy + vec2(0.5);
    if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
        outColor = mix(origVal, vec4(0.0), uSymMix);
        return;
    }
    vec4 symVal = chnsSample(uSource, uv0);
    outColor = mix(origVal, symVal, uSymMix);
}
`;
