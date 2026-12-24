/**
 * FieldSpec.js
 *
 * Typed descriptor contract for multidimensional / multi-component simulation
 * buffers across SymChaos, SymSim (Gray-Scott, Ginzburg-Landau, Navier-Stokes),
 * and future PDEs or image patterns.
 *
 * A FieldSpec separates:
 *   1. Data representation (kind, count, texture, packing, channels, atlas)
 *   2. Symmetry action on values (none | tangent | permute | permute_tangent | phase_twist)
 *   3. Optional styleHint (legacy/default visual mapping carried by simulation presets)
 */

import {
    MAX_COLORS_COUNT,
    INK_LIGHT,
    INK_TONE,
    INK_SPACE_SRGB,
    INK_SPACE_GAMMA,
    INK_COV_UNION,
    INK_COV_DENSITY,
    INK_LIGHT_SHOULDER,
    INK_LIGHT_LINEAR,
    placementOfIndex,
    normalizePaperRGBA,
    normalizeColorMask,
} from './modules.js';

export const FIELD_KINDS = ['scalar', 'complex', 'vec2', 'vec3', 'rgba', 'density'];
export const FIELD_PACKINGS = ['tex2d', 'array_4scalar', 'array_2complex', 'array_1vec2', 'array_1rgba', 'atlas_grid'];
export const FIELD_ACTION_TYPES = ['none', 'tangent', 'permute', 'permute_tangent', 'phase_twist'];

/**
 * Extended scalar extraction modes aligned with lib/shaders/fieldExtract.glsl.mjs.
 * IDs 0..5 match legacy VisualizationOptions.dataSourceValues exactly.
 */
export const FIELD_SOURCE_NAMES = [
    'u', 'v', 'mod(uv)', 'arg(uv)', 'abs(u)', 'abs(v)',
    'z', 'w', 'abs(z)', 'mod(yz)', 'arg(yz)', 'mod(xyz)', 'luma', 'angle(world)', 'u+v',
];

export const FIELD_SOURCE_VALUES = Object.freeze({
    'u':            0,
    'v':            1,
    'mod(uv)':      2,
    'arg(uv)':      3,
    'abs(u)':       4,
    'abs(v)':       5,
    'z':            6,
    'w':            7,
    'abs(z)':       8,
    'mod(yz)':      9,
    'arg(yz)':      10,
    'mod(xyz)':     11,
    'luma':         12,
    'angle(world)': 13,
    'u+v':          14,
});

export function fieldSourceId(name) {
    if (Number.isInteger(name)) return name;
    return Object.prototype.hasOwnProperty.call(FIELD_SOURCE_VALUES, name)
        ? FIELD_SOURCE_VALUES[name]
        : 0;
}

/** Return the most relevant scalar extraction choices for a given field kind/channels. */
export function fieldSourceOptionsForKind(kind, channels = [0, 1]) {
    const off = (Array.isArray(channels) && channels.length > 0) ? channels[0] : 0;
    if (kind === 'vec2') {
        return ['mod(uv)', 'angle(world)', 'arg(uv)', 'u', 'v', 'abs(u)', 'abs(v)'];
    }
    if (kind === 'complex') {
        return off === 1
            ? ['mod(yz)', 'arg(yz)', 'v', 'z', 'abs(z)', 'u']
            : ['mod(uv)', 'arg(uv)', 'u', 'v', 'abs(u)', 'abs(v)'];
    }
    if (kind === 'vec3') {
        return ['mod(xyz)', 'luma', 'u', 'v', 'z', 'abs(u)', 'abs(v)', 'abs(z)'];
    }
    if (kind === 'rgba') {
        return ['luma', 'u', 'v', 'z', 'w', 'mod(xyz)', 'mod(uv)'];
    }
    if (kind === 'density') {
        return ['u', 'luma', 'v', 'z', 'w'];
    }
    return ['u', 'v', 'mod(uv)', 'arg(uv)', 'abs(u)', 'abs(v)', 'z', 'w', 'u+v'];
}

/** Unwrap a DoubleFBO / FBO / WebGLTexture wrapper to a WebGLTexture (or null). */
export function resolveFieldTexture(src) {
    if (!src) return null;
    if (src.read && src.read.texture) return src.read.texture;
    if (src.texture) return src.texture;
    return src;
}

/** Normalize a raw FieldSpec object into a validated descriptor. */
export function normalizeFieldSpec(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id || '').trim();
    if (!id) return null;
    const kind = FIELD_KINDS.includes(raw.kind) ? raw.kind : 'scalar';
    const packing = FIELD_PACKINGS.includes(raw.packing) ? raw.packing : 'tex2d';
    const count = Math.max(1, (raw.count | 0) || 1);
    const ga = (raw.groupAction && typeof raw.groupAction === 'object') ? raw.groupAction : { type: 'none' };
    const actionType = FIELD_ACTION_TYPES.includes(ga.type) ? ga.type : 'none';
    const needsPerm24 = (raw.needsPerm24 !== undefined)
        ? !!raw.needsPerm24
        : (actionType === 'permute' || actionType === 'permute_tangent' || actionType === 'phase_twist');

    return {
        id,
        label:         String(raw.label || id),
        kind,
        count,
        texture:       raw.texture || null,
        buffer:        raw.buffer || null,
        width:         raw.width | 0,
        height:        raw.height | 0,
        packing,
        channels:      Array.isArray(raw.channels) ? raw.channels.slice() : [0],
        channelLabels: Array.isArray(raw.channelLabels) ? raw.channelLabels.slice() : null,
        atlas:         raw.atlas || null,
        domain:        raw.domain || (kind === 'density' ? 'density' : (kind === 'complex' ? 'complex' : 'unbounded')),
        defaultRange:  Array.isArray(raw.defaultRange) && raw.defaultRange.length === 2 ? raw.defaultRange.slice() : [0, 1],
        groupAction: {
            type:           actionType,
            order:          ga.order | 0,
            permDir:        ga.permDir || 'forward',
            mode:           ga.mode || (actionType === 'phase_twist' ? 'cyclic' : 'cosets'),
            sidePerms:      Array.isArray(ga.sidePerms) ? ga.sidePerms : null,
            generatorPerms: Array.isArray(ga.generatorPerms) ? ga.generatorPerms : null,
            next:           Array.isArray(ga.next) ? ga.next : null,
            placement:      placementOfIndex(ga.placement, ga.order || count),
            allowDihedral:  !!ga.allowDihedral,
        },
        styleHint:   raw.styleHint ? { ...raw.styleHint } : null,
        needsPerm24,
        // Retain legacy payload when present so thin adapters stay zero-overhead
        legacyPayload: raw.legacyPayload || null,
    };
}

/** Build a FieldSpec from a legacy DensityLayers descriptor (SymChaos). */
export function fieldSpecFromDensityLayers(layers, id = 'density_layers') {
    if (!layers || !layers.texture) return null;
    const n = Math.min(MAX_COLORS_COUNT, Math.max(2, layers.n | 0));
    const orbits = !!layers.orbits;
    const placement = placementOfIndex(layers.placement, n);
    return normalizeFieldSpec({
        id,
        label:         orbits ? `Density (${n}×${n} orbits)` : `Density (${n} colors)`,
        kind:          'density',
        count:         orbits ? n * n : n,
        texture:       layers.texture,
        width:         layers.cell | 0,
        height:        layers.cell | 0,
        packing:       'atlas_grid',
        channels:      [0, 1, 2, 3],
        channelLabels: ['count', 'sumR', 'sumG', 'sumB'],
        atlas: {
            cols:  layers.cols | 0,
            rows:  layers.rows | 0,
            cell:  layers.cell | 0,
            pitch: layers.pitch | 0,
            orbits,
        },
        domain:      'density',
        needsPerm24: true,
        groupAction: {
            type:      'permute',
            order:     n,
            permDir:   orbits ? 'orbits' : 'inverse',
            mode:      orbits ? 'orbits' : 'cosets',
            next:      layers.next || null,
            placement,
        },
        styleHint: {
            mapper:       'ink',
            inks:         layers.inks === 'off' ? INK_TONE : (layers.inks || INK_TONE),
            colorSpace:   INK_SPACE_GAMMA,
            coverage:     INK_COV_DENSITY,
            lightToneMap: INK_LIGHT_LINEAR,
            coloring:     layers.coloring || 'palette',
            colors:       layers.colors || null,
            alphas:       layers.alphas || null,
            mask:         normalizeColorMask(layers.mask),
            paper:        normalizePaperRGBA(layers.paper, [1, 1, 1, 0]),
            tone:         layers.tone || null,
        },
        legacyPayload: { kind: 'density', data: layers },
    });
}

/** Build a FieldSpec from a legacy FluidColorLayers descriptor (Gray-Scott / Navier-Stokes). */
export function fieldSpecFromFluidLayers(layers, id = 'fluid_layers') {
    if (!layers || !layers.texture) return null;
    const n = Math.min(MAX_COLORS_COUNT, Math.max(2, layers.n | 0));
    const placement = placementOfIndex(layers.placement, n);
    return normalizeFieldSpec({
        id,
        label:       `Color Layers (${n})`,
        kind:        'scalar',
        count:       n,
        texture:     layers.texture,
        packing:     'array_4scalar',
        channels:    [0],
        domain:      'unit_01',
        needsPerm24: true,
        groupAction: {
            type:           'permute',
            order:          n,
            permDir:        'forward',
            mode:           'cosets',
            generatorPerms: layers.generatorPerms || null,
            sidePerms:      layers.sidePerms || null,
            placement,
        },
        styleHint: {
            mapper:       'ink',
            inks:         layers.inks || INK_LIGHT,
            colorSpace:   INK_SPACE_SRGB,
            coverage:     INK_COV_UNION,
            lightToneMap: INK_LIGHT_SHOULDER,
            gain:         Number.isFinite(Number(layers.valueGain)) && Number(layers.valueGain) > 0 ? Number(layers.valueGain) : 1.0,
            colors:       layers.colors || null,
            alphas:       layers.alphas || null,
            mask:         normalizeColorMask(layers.mask),
            paper:        normalizePaperRGBA(layers.paper, [0, 0, 0, 0]),
        },
        legacyPayload: { kind: 'fluid', data: layers },
    });
}

/** Build a FieldSpec from a legacy ComplexColorLayers descriptor (GL / GS phase-twist). */
export function fieldSpecFromComplexLayers(layers, id = 'complex_layers') {
    if (!layers || !layers.texture) return null;
    const n = Math.min(MAX_COLORS_COUNT, Math.max(2, layers.n | 0));
    const isPhaseTwist = layers.mode === 'phase-twist';
    const chOff = isPhaseTwist && (layers.channelOffset | 0) === 1 ? 1 : 0;
    return normalizeFieldSpec({
        id,
        label:         isPhaseTwist ? `Phase Twist (${n})` : `Complex Layers (${n})`,
        kind:          'complex',
        count:         isPhaseTwist ? 1 : n,
        texture:       layers.texture,
        packing:       isPhaseTwist ? 'tex2d' : 'array_2complex',
        channels:      chOff === 1 ? [1, 2] : [0, 1],
        channelLabels: ['Re', 'Im'],
        domain:        'complex',
        needsPerm24:   true,
        groupAction: {
            type:           isPhaseTwist ? 'phase_twist' : 'permute',
            order:          n,
            permDir:        'forward',
            mode:           isPhaseTwist ? (layers.allowDihedral ? 'dihedral' : 'cyclic') : 'cosets',
            generatorPerms: layers.generatorPerms || null,
            sidePerms:      layers.sidePerms || null,
            placement:      isPhaseTwist ? 0 : placementOfIndex(layers.placement, n),
            allowDihedral:  !!layers.allowDihedral,
        },
        styleHint: {
            mapper:       'ink',
            inks:         layers.inks || INK_LIGHT,
            colorSpace:   INK_SPACE_SRGB,
            coverage:     INK_COV_UNION,
            lightToneMap: INK_LIGHT_SHOULDER,
            waveMode:     layers.waveMode || 'wave crest',
            waveFreq:     Number.isFinite(layers.waveFreq) ? layers.waveFreq : 1.0,
            phaseOffset:  Number.isFinite(layers.phaseOffset) ? layers.phaseOffset : 0.0,
            gain:         Number.isFinite(layers.waveGain) ? layers.waveGain : 1.0,
            colors:       layers.colors || null,
            alphas:       layers.alphas || null,
            mask:         normalizeColorMask(layers.mask),
            paper:        normalizePaperRGBA(layers.paper, [0, 0, 0, 0]),
        },
        legacyPayload: { kind: 'complex', mode: isPhaseTwist ? 'phase-twist' : 'subgroup', data: layers },
    });
}

/** Build a basic FieldSpec for a plain 2D buffer component. */
export function fieldSpecFromBufferComponent(name, buffer, meta = {}) {
    if (!buffer) return null;
    return normalizeFieldSpec({
        id:            name,
        label:         meta.label || name,
        kind:          meta.kind || 'scalar',
        count:         meta.count || 1,
        buffer,
        texture:       buffer.read || buffer,
        width:         buffer.width | 0,
        height:        buffer.height | 0,
        packing:       meta.packing || 'tex2d',
        channels:      meta.channels || [0, 1],
        channelLabels: meta.channelLabels || null,
        domain:        meta.domain || 'unbounded',
        defaultRange:  meta.defaultRange || [0, 1],
        groupAction:   meta.groupAction || { type: 'none' },
        styleHint:     meta.styleHint || null,
        needsPerm24:   !!meta.needsPerm24,
    });
}

/**
 * Resolve an ordered FieldSpec[] list from any PatternData object, synthesizing
 * descriptors automatically for legacy PatternData producers that only expose
 * components / getDensityLayers / getFluidColorLayers / getComplexColorLayers.
 */
export function resolveFieldSpecsFromPatternData(patternData) {
    if (!patternData) return [];
    if (typeof patternData.getFields === 'function') {
        const list = patternData.getFields();
        if (Array.isArray(list) && list.length > 0) {
            return list.map(normalizeFieldSpec).filter(Boolean);
        }
    }
    const out = [];
    const seen = new Set();
    const push = (spec) => {
        if (!spec || seen.has(spec.id)) return;
        seen.add(spec.id);
        out.push(spec);
    };
    const dens = patternData.getDensityLayers?.();
    if (dens) push(fieldSpecFromDensityLayers(dens, 'density_layers'));
    const fluid = patternData.getFluidColorLayers?.();
    if (fluid) push(fieldSpecFromFluidLayers(fluid, 'fluid_layers'));
    const cpx = patternData.getComplexColorLayers?.();
    if (cpx) push(fieldSpecFromComplexLayers(cpx, cpx.mode === 'phase-twist' ? 'phase_twist' : 'complex_layers'));

    const comps = patternData.layers?.[0]?.components;
    if (Array.isArray(comps)) {
        for (const c of comps) {
            if (!c || !c.name || !c.buffer) continue;
            push(fieldSpecFromBufferComponent(c.name, c.buffer));
        }
    } else if (typeof patternData.getMainBuffer === 'function') {
        const main = patternData.getMainBuffer();
        if (main) push(fieldSpecFromBufferComponent('main', main));
    }
    return out;
}

/**
 * Compute [min, max] over a float buffer for any extended FieldSpec source mode
 * (0..14). Backwards compatible with VisualizationColormap.computeDataSourceRange.
 */
export function computeFieldRange(fa, dataSource = 'u', stride = 4) {
    if (!fa || fa.length < stride) return null;
    const count = Math.floor(fa.length / stride);
    const step = count > 65536 ? Math.max(1, Math.floor(count / 32768)) : 1;
    const mode = fieldSourceId(dataSource);

    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < count; i += step) {
        const off = i * stride;
        const x = fa[off] ?? 0;
        const y = stride > 1 ? (fa[off + 1] ?? 0) : 0;
        const z = stride > 2 ? (fa[off + 2] ?? 0) : 0;
        const w = stride > 3 ? (fa[off + 3] ?? 0) : 0;
        let val;
        switch (mode) {
        case 1:  val = y; break;
        case 2:  val = Math.hypot(x, y); break;
        case 3:  val = Math.atan2(y, x) / Math.PI; break;
        case 4:  val = Math.abs(x); break;
        case 5:  val = Math.abs(y); break;
        case 6:  val = z; break;
        case 7:  val = w; break;
        case 8:  val = Math.abs(z); break;
        case 9:  val = Math.hypot(y, z); break;
        case 10: val = Math.atan2(z, y) / Math.PI; break;
        case 11: val = Math.hypot(x, y, z); break;
        case 12: val = 0.299 * x + 0.587 * y + 0.114 * z; break;
        case 13: val = Math.atan2(y, x) / Math.PI; break;
        case 14: val = x + y; break;
        case 0:
        default: val = x; break;
        }
        if (!Number.isFinite(val)) continue;
        if (val < min) min = val;
        if (val > max) max = val;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
    if (max - min < 1e-6) {
        min -= 0.01;
        max += 0.01;
    }
    return {
        min: Number(min.toFixed(5)),
        max: Number(max.toFixed(5)),
    };
}
