/**
 * sph_splat_layers.glsl.mjs
 *
 * Reconstructs the 5x5 smoothstep particle splat into:
 *   1. SPH_splatLayers (TEXTURE_2D_ARRAY, S = ceil(N/4) slices): per-species density
 *      evaluated over BOTH F and the symmetrized halo across dF, so VisualizationField
 *      + FluidColorLayers + FoldBuffer.ensurePerm24 samples seamlessly at any zoom level
 *      and composites with light / mix / print symmetric inks!
 *   2. SPH_previewComposite (RG32F): (.x = totalRho, .y = speed |v|) for Colormap,
 *      Bumpmap, Isolines, single-species 'off' mode ('red blue'), and DataPlotPanel.
 *   3. SPH_velocityPreview (RG32F): (.x = vx, .y = vy) tangent-frame flow wheel.
 *
 * Requires prior fragment: SPH_common.
 */

export const SPH_splatLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp usampler2D uParticles;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform float uSplatRadius;
uniform float uRestDensity;
uniform float uSplatGain;

void sphAccumSliceSplat(inout vec4 acc, vec2 pos, Particle p, int baseIdx, int layerCount, float prad, float norm) {
    if (!sphHasMass(p)) return;
    int sp = int(p.species);
    if (sp < baseIdx || sp >= baseIdx + 4 || sp >= layerCount) return;
    float d = length(p.pos - pos);
    if (d >= prad) return;
    float g = smoothstep(prad, 0.0, d) / (prad * prad);
    float m = norm * g * float(p.mass) * SPH_SPECIES_MASS;
    int ch = sp - baseIdx;
    if (ch == 0)      acc.x += m;
    else if (ch == 1) acc.y += m;
    else if (ch == 2) acc.z += m;
    else              acc.w += m;
}

void main() {
    ivec2 ic = ivec2(gl_FragCoord.xy);
    vec2 pos = vec2(ic) + vec2(0.5);
    ivec2 texSz = textureSize(uParticles, 0);

    float prad = clamp(uSplatRadius, 0.5, 3.0);
    float norm = (0.85 * max(uSplatGain, 0.05)) / max(uRestDensity, 0.15);
    int baseIdx = uSliceIndex * 4;
    vec4 acc = vec4(0.0);

    sphRange(i, -SPH_RENDER_RAD, SPH_RENDER_RAD)
    sphRange(j, -SPH_RENDER_RAD, SPH_RENDER_RAD) {
        ivec2 nc = ic + ivec2(i, j);
        if (nc.x < 0 || nc.y < 0 || nc.x >= texSz.x || nc.y >= texSz.y) continue;
        uvec4 packed = texelFetch(uParticles, nc, 0);
        if ((packed.x | packed.z) == 0u) continue;
        Particle p0, p1;
        sphUnpackParticles(packed, vec2(nc), p0, p1);
        sphAccumSliceSplat(acc, pos, p0, baseIdx, uLayerCount, prad, norm);
        sphAccumSliceSplat(acc, pos, p1, baseIdx, uLayerCount, prad, norm);
    }

    outColor = clamp(acc, vec4(0.0), vec4(4.0));
}
`;

export const SPH_previewComposite =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp usampler2D uParticles;
uniform float uSplatRadius;
uniform float uRestDensity;
uniform float uSplatGain;

void sphAccumScalar(inout float rho, inout vec2 vel, vec2 pos, Particle p, float prad, float norm) {
    if (!sphHasMass(p)) return;
    float d = length(p.pos - pos);
    if (d >= prad) return;
    float g = smoothstep(prad, 0.0, d) / (prad * prad);
    float m = norm * g * float(p.mass) * SPH_SPECIES_MASS;
    if (m <= 0.0) return;
    float oldRho = rho;
    float denom = max(oldRho + m, 1e-5);
    vel = (oldRho * vel + p.vel * m) / denom;
    rho += m;
}

void main() {
    ivec2 ic = ivec2(gl_FragCoord.xy);
    vec2 pos = vec2(ic) + vec2(0.5);
    ivec2 texSz = textureSize(uParticles, 0);

    float prad = clamp(uSplatRadius, 0.5, 3.0);
    float norm = (0.85 * max(uSplatGain, 0.05)) / max(uRestDensity, 0.15);
    float rho = 0.0;
    vec2 vel = vec2(0.0);

    sphRange(i, -SPH_RENDER_RAD, SPH_RENDER_RAD)
    sphRange(j, -SPH_RENDER_RAD, SPH_RENDER_RAD) {
        ivec2 nc = ic + ivec2(i, j);
        if (nc.x < 0 || nc.y < 0 || nc.x >= texSz.x || nc.y >= texSz.y) continue;
        uvec4 packed = texelFetch(uParticles, nc, 0);
        if ((packed.x | packed.z) == 0u) continue;
        Particle p0, p1;
        sphUnpackParticles(packed, vec2(nc), p0, p1);
        sphAccumScalar(rho, vel, pos, p0, prad, norm);
        sphAccumScalar(rho, vel, pos, p1, prad, norm);
    }

    outColor = vec4(clamp(rho, 0.0, 4.0), length(vel), 0.0, 1.0);
}
`;

export const SPH_velocityPreview =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp usampler2D uParticles;
uniform float uSplatRadius;
uniform float uRestDensity;

void sphAccumVel(inout float rho, inout vec2 vel, vec2 pos, Particle p, float prad, float norm) {
    if (!sphHasMass(p)) return;
    float d = length(p.pos - pos);
    if (d >= prad) return;
    float g = smoothstep(prad, 0.0, d) / (prad * prad);
    float m = norm * g * float(p.mass) * SPH_SPECIES_MASS;
    if (m <= 0.0) return;
    float oldRho = rho;
    float denom = max(oldRho + m, 1e-5);
    vel = (oldRho * vel + p.vel * m) / denom;
    rho += m;
}

void main() {
    ivec2 ic = ivec2(gl_FragCoord.xy);
    vec2 pos = vec2(ic) + vec2(0.5);
    ivec2 texSz = textureSize(uParticles, 0);

    float prad = clamp(uSplatRadius, 0.5, 3.0);
    float norm = 0.85 / max(uRestDensity, 0.15);
    float rho = 0.0;
    vec2 vel = vec2(0.0);

    sphRange(i, -SPH_RENDER_RAD, SPH_RENDER_RAD)
    sphRange(j, -SPH_RENDER_RAD, SPH_RENDER_RAD) {
        ivec2 nc = ic + ivec2(i, j);
        if (nc.x < 0 || nc.y < 0 || nc.x >= texSz.x || nc.y >= texSz.y) continue;
        uvec4 packed = texelFetch(uParticles, nc, 0);
        if ((packed.x | packed.z) == 0u) continue;
        Particle p0, p1;
        sphUnpackParticles(packed, vec2(nc), p0, p1);
        sphAccumVel(rho, vel, pos, p0, prad, norm);
        sphAccumVel(rho, vel, pos, p1, prad, norm);
    }

    outColor = vec4(vel, 0.0, 1.0);
}
`;
