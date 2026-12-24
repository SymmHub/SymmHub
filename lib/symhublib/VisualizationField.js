/**
 * VisualizationField.js
 *
 * Unified multidimensional field visualization layer backed by FieldSpec and
 * SymFieldRenderer. Accepts any buffer exposed by PatternData.getFields()
 * (scalar, complex, vec2, vec3, rgba, density, N-class arrays, orbit atlases,
 * Z_N/D_N phase-twist fields) and converts it into premultiplied RGBA pixels.
 *
 * Visual styling ownership (Phase 5):
 *   - Migrated apps (starting with Gray-Scott) omit simulation-owned colors/inks
 *     from FieldSpec.styleHint (or set config.styleSource = 'layer'), so this
 *     layer owns `inks`, `valueGain`, `waveMode`, `waveFreq`, `phaseOffset`,
 *     `paperColor`, `colorMask`, and `palette` (ColorTiles).
 *   - Unmigrated apps whose FieldSpec.styleHint already supplies `colors` keep
 *     using that styleHint automatically when `styleSource === 'auto'`.
 *
 * Existing layer classes (VisualizationImage, VisualizationColormap,
 * VisualizationBumpmap, VisualizationTexmap) remain available for 100% preset
 * backward compatibility.
 */

import {
    Colormaps,
    ColorTiles,
    ParamBool,
    ParamColor,
    ParamFloat,
    ParamChoice,
    ParamObj,
    ParamString,
    ParamUiFolder,
    ParamUiRow,
    setViewport,
    enableBlending,
    VisualizationOptions,
    SymRendererPrograms,
    InterpolationNames,
    getInterpolationId,
    getFoldBuffer,
    foldProgramSpec,
    FIELD_SOURCE_NAMES,
    fieldSourceId,
    computeFieldRange,
    resolveFieldSpecsFromPatternData,
    createSymFieldRenderer,
    INK_ALL_MODES,
    INK_LIGHT,
    INK_TONE,
    COMPLEX_WAVE_MODES,
    COMPLEX_WAVE_AMPLITUDE,
    DENSITY_COLORINGS,
    DENSITY_COLORING_PALETTE,
    MAX_COLORS_COUNT,
    defaultLayerColors,
    parseHexRGBA,
    parsePaperColor,
    rgbFloatToHex,
    normalizeColorMask,
} from './modules.js';

const MYNAME = 'VisualizationField';
const MAPPER_NAMES = ['auto', 'ink', 'colormap', 'flow', 'direct'];
const ImageChannelNames  = VisualizationOptions.imageChannelNames;
const ImageChannelValues = VisualizationOptions.imageChannelValues;

function pickAutoMapper(field) {
    if (!field) return 'direct';
    if (field.legacyPayload || field.packing === 'atlas_grid'
        || field.packing === 'array_4scalar' || field.packing === 'array_2complex'
        || field.groupAction?.type === 'phase_twist') {
        return 'ink';
    }
    if (field.kind === 'vec2') return 'flow';
    if (field.kind === 'rgba' || field.kind === 'density') return 'direct';
    return 'colormap';
}

function defaultExtractForField(field) {
    if (!field) return 'u';
    if (field.kind === 'vec2') return 'mod(uv)';
    if (field.kind === 'complex') return field.channels?.[0] === 1 ? 'mod(yz)' : 'mod(uv)';
    if (field.kind === 'vec3') return 'mod(xyz)';
    if (field.kind === 'rgba') return 'luma';
    return 'u';
}

function colorCountOfField(field) {
    if (!field) return 0;
    const ord = field.groupAction?.order | 0;
    if (ord >= 2) return Math.min(MAX_COLORS_COUNT, ord);
    const cnt = field.count | 0;
    if (cnt >= 2) return Math.min(MAX_COLORS_COUNT, cnt);
    return 0;
}

function VisualizationField(par = {}) {
    const mConfig = {
        enabled:       true,
        useSymmetry:   true,
        opacity:       1,
        fieldId:       'auto',
        mapper:        'auto',
        // Ink & color-group styling (owned here for migrated apps)
        inks:          INK_LIGHT,
        classColoring: DENSITY_COLORING_PALETTE,
        valueGain:     2.8,
        waveMode:      COMPLEX_WAVE_AMPLITUDE,
        waveFreq:      1.0,
        phaseOffset:   0.0,
        paperColor:    '#f7f5ef',
        colorMask:     '',
        // Scalar colormap & direct/flow controls
        dataSource:    FIELD_SOURCE_NAMES[0],
        imageChannel:  ImageChannelNames[0],
        colormap:      Colormaps.getNames()[0],
        minValue:      0.0,
        maxValue:      1.0,
        cmWrap:        Colormaps.wrapNames[0],
        cmBanding:     0.5,
        flowGain:      1.0,
        useMipmap:     false,
        interpolation: InterpolationNames[0],
    };
    const mStyleSource = par.config?.styleSource || 'auto'; // 'auto' | 'layer' | 'field'
    if (par.config) {
        Object.assign(mConfig, par.config);
        delete mConfig.styleSource;
    }

    const mIdRef = { id: par.id ?? '' };
    let mOnIdChange = null;
    let mParams = null;
    let mGLCtx = null;
    let mOnChange = null;
    let mPrograms = null;
    let mComponents = null;
    let mFieldRenderer = null;
    let mLastField = null;
    let mLastMapper = 'direct';
    let mLastPatternData = null;
    let mLastFieldKey = '';
    let mLastVisState = '';
    let mUiFolders = null;

    function onChange(param) {
        updateSectionVisibility();
        if (mOnChange) mOnChange(param);
    }

    const mColorTiles = ColorTiles({
        saveCount: false,
        mask: {
            get: () => mConfig.colorMask,
            set: (v) => {
                mConfig.colorMask = normalizeColorMask(v);
                mParams?.colorMask?.updateDisplay?.();
                mColorTiles.updateStrip();
                onChange('colorMask');
            },
        },
        onChange: () => {
            onChange('palette');
        },
    });

    function usesOwnStyle(field) {
        if (mStyleSource === 'layer') return true;
        if (mStyleSource === 'field') return false;
        if (!field) return true;
        if (field.styleHint?.source === 'layer') return true;
        if (field.legacyPayload?.data?.hasExternalStyle) return true;
        // Unmigrated apps (GL, NS, SymChaos) provide explicit colors in styleHint.
        return !(Array.isArray(field.styleHint?.colors) && field.styleHint.colors.length > 0);
    }

    function setPaletteCount(n) {
        const count = Math.max(2, Math.min(MAX_COLORS_COUNT, n | 0));
        if (count >= 2) {
            mColorTiles.setCount(count);
            mColorTiles.updateStrip();
        }
    }

    function getColorStyle(countOpt = 0) {
        const n = Math.max(
            2,
            Math.min(MAX_COLORS_COUNT, (countOpt | 0) || colorCountOfField(mLastField) || 2),
        );
        mColorTiles.setCount(n);
        const raw = mColorTiles.getColors();
        const def = defaultLayerColors(n);
        const colors = Array.from({ length: n }, (_, c) => {
            const base = c * 4;
            const has = raw && raw.length >= base + 3;
            return has ? [raw[base], raw[base + 1], raw[base + 2]] : def[c];
        });
        const paletteHex = colors.map(([r, g, b]) => rgbFloatToHex(r, g, b));
        const alphas = mColorTiles.getAlphas ? mColorTiles.getAlphas(n) : new Array(n).fill(1);
        const inks = INK_ALL_MODES.includes(mConfig.inks) ? mConfig.inks : INK_LIGHT;
        const classColoring = DENSITY_COLORINGS.includes(mConfig.classColoring) ? mConfig.classColoring : DENSITY_COLORING_PALETTE;
        const waveMode = COMPLEX_WAVE_MODES.includes(mConfig.waveMode) ? mConfig.waveMode : COMPLEX_WAVE_AMPLITUDE;
        const waveFreq = Math.max(1.0, Number(mConfig.waveFreq) || 1.0);
        const phaseOffset = Number.isFinite(Number(mConfig.phaseOffset)) ? Number(mConfig.phaseOffset) : 0.0;
        const valueGain = Math.max(0.05, Number(mConfig.valueGain) || 1.0);
        const mask = normalizeColorMask(mConfig.colorMask);
        const isDensity = mLastField?.kind === 'density' || mLastField?.legacyPayload?.kind === 'density';
        const paper = isDensity
            ? parseHexRGBA(mConfig.paperColor, [1, 1, 1, 0])
            : parsePaperColor(mConfig.paperColor, inks === INK_TONE ? INK_LIGHT : inks);
        return {
            n,
            inks,
            classColoring,
            valueGain,
            waveGain: valueGain,
            waveMode,
            waveFreq,
            phaseOffset,
            paper,
            colors,
            paletteHex,
            alphas,
            mask,
        };
    }

    function getPaletteHex(countOpt = 0) {
        return getColorStyle(countOpt).paletteHex;
    }

    function applyLayerStyle(field) {
        if (!field || !usesOwnStyle(field)) return field;
        const lp = field.legacyPayload;
        if (!lp || (lp.kind !== 'fluid' && lp.kind !== 'complex' && lp.kind !== 'density')) return field;

        const n = colorCountOfField(field) || (lp.data?.n | 0) || 2;
        const st = getColorStyle(n);

        if (lp.kind === 'density') {
            const densityPaper = parseHexRGBA(mConfig.paperColor, [1, 1, 1, 0]);
            const densityInks = st.inks === INK_TONE ? 'off' : st.inks;
            const nextData = {
                ...lp.data,
                inks:     densityInks,
                coloring: st.classColoring,
                colors:   st.colors,
                alphas:   st.alphas,
                mask:     st.mask,
                paper:    densityPaper,
            };
            return {
                ...field,
                legacyPayload: { ...lp, data: nextData },
                styleHint: {
                    ...(field.styleHint || {}),
                    inks:     st.inks,
                    coloring: st.classColoring,
                    colors:   st.colors,
                    alphas:   st.alphas,
                    mask:     st.mask,
                    paper:    densityPaper,
                },
            };
        }

        const isDihedral = !!(field.groupAction?.allowDihedral || lp.data?.allowDihedral);
        const effPhaseOffset = isDihedral ? 0.0 : st.phaseOffset;
        const effInks = st.inks === INK_TONE ? INK_LIGHT : st.inks;
        const effPaper = parsePaperColor(mConfig.paperColor, effInks);

        const nextData = {
            ...lp.data,
            inks:        effInks,
            colors:      st.colors,
            alphas:      st.alphas,
            mask:        st.mask,
            paper:       effPaper,
            ...(lp.kind === 'fluid'
                ? { valueGain: st.valueGain }
                : {
                    waveGain:    st.waveGain,
                    waveMode:    st.waveMode,
                    waveFreq:    st.waveFreq,
                    phaseOffset: effPhaseOffset,
                }),
        };
        return {
            ...field,
            legacyPayload: { ...lp, data: nextData },
            styleHint: {
                ...(field.styleHint || {}),
                inks:        effInks,
                gain:        st.valueGain,
                waveMode:    st.waveMode,
                waveFreq:    st.waveFreq,
                phaseOffset: effPhaseOffset,
                colors:      st.colors,
                alphas:      st.alphas,
                mask:        st.mask,
                paper:       effPaper,
            },
        };
    }

    function getFieldChoices() {
        const tree = mComponents && typeof mComponents.getTree === 'function' ? mComponents.getTree() : null;
        const ids = Array.isArray(tree) ? tree.map(n => n && n.id).filter(Boolean) : [];
        const choices = ['auto', ...ids];
        if (mLastPatternData && typeof mLastPatternData.getFields === 'function') {
            for (const f of mLastPatternData.getFields()) {
                if (f && f.id && !choices.includes(f.id)) choices.push(f.id);
            }
        }
        if (mConfig.fieldId && !choices.includes(mConfig.fieldId)) choices.push(mConfig.fieldId);
        return choices;
    }

    function refreshFieldChoices() {
        const choices = getFieldChoices();
        mLastFieldKey = choices.join('\0');
        mParams?.fieldId?.updateChoices?.(choices);
    }

    function updateSectionVisibility() {
        if (!mUiFolders) return;
        const effMapper = (mConfig.mapper === 'auto') ? (mLastField ? pickAutoMapper(mLastField) : 'ink') : mConfig.mapper;
        const showInk = effMapper === 'ink' && (!mLastField || usesOwnStyle(mLastField));
        const showCm  = effMapper === 'colormap';
        const showFlw = effMapper === 'flow';
        const showDir = effMapper === 'direct';
        const isComplex = !!(mLastField && (
            mLastField.kind === 'complex'
            || mLastField.legacyPayload?.kind === 'complex'
            || mLastField.groupAction?.type === 'phase_twist'
        ));
        const isDensity = !!(mLastField && (
            mLastField.kind === 'density'
            || mLastField.legacyPayload?.kind === 'density'
        ));
        const showWave = showInk && isComplex;
        const showGain = showInk && !isDensity;
        const showClassCol = showInk && isDensity;
        const showPal = showInk && (!isDensity || mConfig.classColoring === DENSITY_COLORING_PALETTE);
        const key = `${showInk ? 1 : 0}${showCm ? 1 : 0}${showFlw ? 1 : 0}${showDir ? 1 : 0}${showWave ? 1 : 0}${showGain ? 1 : 0}${showClassCol ? 1 : 0}${showPal ? 1 : 0}`;
        if (key === mLastVisState) return;
        mLastVisState = key;
        mUiFolders.ink?.setVisible?.(showInk);
        mUiFolders.wave?.setVisible?.(showWave);
        mUiFolders.gainRow?.setVisible?.(showGain);
        mUiFolders.classColRow?.setVisible?.(showClassCol);
        mUiFolders.palette?.setVisible?.(showPal);
        mUiFolders.colormap?.setVisible?.(showCm);
        mUiFolders.flow?.setVisible?.(showFlw);
        mUiFolders.direct?.setVisible?.(showDir);
    }

    function resolveActiveField(par) {
        const pd = par.patternData;
        const fields = resolveFieldSpecsFromPatternData(pd);
        if (mConfig.fieldId && mConfig.fieldId !== 'auto') {
            const exact = fields.find(f => f.id === mConfig.fieldId);
            if (exact) return exact;
        }
        // Prefer an active color-group field when present, else first field / main buffer
        const colorGroup = fields.find(f => f.legacyPayload && (
            f.legacyPayload.kind !== 'density' || par.useSymmetry !== false
        ));
        if (colorGroup) return colorGroup;
        if (fields.length > 0) return fields[0];
        if (par.dataBuffer) {
            return {
                id: 'main',
                kind: 'rgba',
                packing: 'tex2d',
                buffer: par.dataBuffer,
                texture: par.dataBuffer.read || par.dataBuffer,
                channels: [0, 1, 2, 3],
                groupAction: { type: 'none' },
            };
        }
        return null;
    }

    function autoRange() {
        if (!mGLCtx || !mLastField) return false;
        const buf = mLastField.buffer;
        if (!buf || !buf.read || !buf.width || !buf.height) return false;
        const gl = mGLCtx.gl;
        const fa = new Float32Array(4 * buf.width * buf.height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, buf.read.fbo);
        gl.readPixels(0, 0, buf.width, buf.height, gl.RGBA, gl.FLOAT, fa);
        const src = mConfig.dataSource || defaultExtractForField(mLastField);
        const range = computeFieldRange(fa, src, 4);
        if (!range) return false;
        const p = getParams();
        p.minValue.setValue(range.min);
        p.maxValue.setValue(range.max);
        return true;
    }

    function makeParams(cf) {
        const oc = onChange;
        return {
            id:            ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Layer identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); } }),
            enabled:       ParamBool({ obj: cf, key: 'enabled', tooltip: 'Toggle layer visibility', onChange: oc }),
            useSymmetry:   ParamBool({ obj: cf, key: 'useSymmetry', name: 'symmetry', tooltip: 'Fold layer by group', onChange: oc }),
            opacity:       ParamFloat({ obj: cf, key: 'opacity', min: 0, max: 1, step: 0.001, tooltip: 'Layer overall opacity', onChange: oc }),
            fieldId:       ParamChoice({ obj: cf, key: 'fieldId', name: 'field', choice: getFieldChoices(), tooltip: 'Simulation field buffer', onChange: oc }),
            mapper:        ParamChoice({ obj: cf, key: 'mapper', name: 'mapper', choice: MAPPER_NAMES, tooltip: 'Conversion mode from field data to RGBA', onChange: oc }),
            // Ink & palette styling
            inks:          ParamChoice({ obj: cf, key: 'inks', choice: INK_ALL_MODES, name: 'ink blend', tooltip: 'Commutative multi-layer ink blending mode (tone is density-driven YUV)', onChange: oc }),
            classColoring: ParamChoice({ obj: cf, key: 'classColoring', choice: DENSITY_COLORINGS, name: 'colors', tooltip: 'palette: a color per class; hue shift: rotate point colors by class', onChange: oc }),
            valueGain:     ParamFloat({ obj: cf, key: 'valueGain', min: 0.1, max: 8.0, step: 0.05, name: 'intensity', tooltip: 'Activator/field display gain', onChange: oc }),
            waveMode:      ParamChoice({ obj: cf, key: 'waveMode', choice: COMPLEX_WAVE_MODES, name: 'wave render', tooltip: 'Wave extractor for complex/phase-twist fields', onChange: oc }),
            waveFreq:      ParamFloat({ obj: cf, key: 'waveFreq', min: 1.0, max: 8.0, step: 1.0, name: 'wave bands', tooltip: 'Harmonic multiplier for wave bands', onChange: oc }),
            phaseOffset:   ParamFloat({ obj: cf, key: 'phaseOffset', min: -180, max: 180, step: 1, name: 'phase shift', tooltip: 'Global phase rotation in degrees (cyclic Z_N)', onChange: oc }),
            paperColor:    ParamColor({ obj: cf, key: 'paperColor', name: 'paper color', tooltip: 'Paper backdrop for print/mix inks', onChange: oc }),
            colorMask:     ParamString({ obj: cf, key: 'colorMask', name: 'color mask', tooltip: 'Per-class visibility mask string', onChange: () => { mColorTiles.updateStrip(); oc('colorMask'); } }),
            palette:       ParamObj({ name: 'palette', obj: mColorTiles }),
            // Colormap / direct / flow controls
            dataSource:    ParamChoice({ obj: cf, key: 'dataSource', name: 'feature', choice: FIELD_SOURCE_NAMES, tooltip: 'Scalar/channel extraction mode', onChange: oc }),
            imageChannel:  ParamChoice({ obj: cf, key: 'imageChannel', name: 'channel', choice: ImageChannelNames, tooltip: 'Display RGBA channel', onChange: oc }),
            colormap:      ParamChoice({ obj: cf, key: 'colormap', choice: Colormaps.getNames(), tooltip: 'Color gradient palette', onChange: oc }),
            minValue:      ParamFloat({ obj: cf, key: 'minValue', name: 'min', min: -10, max: 10, step: 0.00001, tooltip: 'Minimum mapped value', onChange: oc }),
            maxValue:      ParamFloat({ obj: cf, key: 'maxValue', name: 'max', min: -10, max: 10, step: 0.00001, tooltip: 'Maximum mapped value', onChange: oc }),
            cmBanding:     ParamFloat({ obj: cf, key: 'cmBanding', name: 'banding', min: -1, max: 1, step: 0.00001, tooltip: 'Color band sharpness', onChange: oc }),
            cmWrap:        ParamChoice({ obj: cf, key: 'cmWrap', name: 'wrap', choice: Colormaps.wrapNames, tooltip: 'Out-of-range wrap mode', onChange: oc }),
            flowGain:      ParamFloat({ obj: cf, key: 'flowGain', name: 'flow gain', min: 0.05, max: 20, step: 0.05, tooltip: 'Speed gain for vec2 flow wheel', onChange: oc }),
            useMipmap:     ParamBool({ obj: cf, key: 'useMipmap', name: 'mipmap', tooltip: 'Enable mipmap filtering', onChange: oc }),
            interpolation: ParamChoice({ obj: cf, key: 'interpolation', choice: InterpolationNames, tooltip: 'Texture sampling filter', onChange: oc }),
        };
    }

    function render(par) {
        const gl = mGLCtx.gl;
        mLastPatternData = par.patternData || null;
        const field = resolveActiveField(par);
        mLastField = field;
        const choicesKey = getFieldChoices().join('\0');
        if (choicesKey !== mLastFieldKey) refreshFieldChoices();
        if (!field) return;

        const mapper = (mConfig.mapper === 'auto') ? pickAutoMapper(field) : mConfig.mapper;
        if (mapper !== mLastMapper) {
            mLastMapper = mapper;
        }
        updateSectionVisibility();
        const channelId = ImageChannelValues[mConfig.imageChannel] ?? 0;
        if (!mFieldRenderer) mFieldRenderer = createSymFieldRenderer();

        if (mapper === 'ink') {
            const styled = applyLayerStyle(field);
            const res = mFieldRenderer.renderColorGroup(gl, par, styled, {
                opacity:       mConfig.opacity,
                interpolation: mConfig.interpolation,
                dataSource:    channelId,
                useMipmap:     mConfig.useMipmap,
            });
            if (res.rendered) return;
        }

        const is2DArray = (field.packing === 'array_4scalar' || field.packing === 'array_2complex');
        const tex2DField = is2DArray && par.dataBuffer
            ? { ...field, packing: 'tex2d', buffer: par.dataBuffer, texture: par.dataBuffer.read || par.dataBuffer }
            : field;

        if (mapper === 'flow') {
            const ok = mFieldRenderer.renderVec2Flow(gl, par, tex2DField, {
                opacity:       mConfig.opacity,
                interpolation: mConfig.interpolation,
                dataSource:    channelId,
                gain:          mConfig.flowGain,
            });
            if (ok) return;
        }

        if (mapper === 'colormap') {
            const src = fieldSourceId(mConfig.dataSource);
            const ok = mFieldRenderer.renderScalarColormap(gl, par, tex2DField, {
                colormap:      mConfig.colormap,
                minValue:      mConfig.minValue,
                maxValue:      mConfig.maxValue,
                cmBanding:     mConfig.cmBanding,
                cmWrap:        mConfig.cmWrap,
                extractMode:   src,
                interpolation: mConfig.interpolation,
                opacity:       mConfig.opacity,
            });
            if (ok) return;
        }

        // Direct RGBA fallback (supports tex2d fields and main buffer)
        const buf = field.buffer || par.dataBuffer;
        if (!buf || !buf.read) return;
        let foldUni = null;
        if (mPrograms.usesFoldGBuffer && mPrograms.usesFoldGBuffer()) {
            const foldRes = getFoldBuffer(gl).ensurePlain({
                width:        par.canvas.width,
                height:       par.canvas.height,
                navigatorUni: par.navigatorUni,
                renderUni:    par.renderUni,
                group:        par.group,
                fastFoldPlan: par.fastFoldPlan,
            });
            if (!foldRes) return;
            foldUni = { uFoldGeomBuf: foldRes.geomTex };
        }
        enableBlending(gl);
        const renderProg = mPrograms.getProgram('bufferToScreenImage');
        renderProg.bind();
        renderProg.setUniforms(par.navigatorUni);
        renderProg.setUniforms(par.renderUni);
        if (foldUni) renderProg.setUniforms(foldUni);
        renderProg.setUniforms({
            uSimBuffer:     buf.read,
            uDataSource:    channelId,
            uTransparency:  1 - mConfig.opacity,
            uInterpolation: getInterpolationId(mConfig.interpolation),
            uUseMipmap:     false,
            uOpacity:       mConfig.opacity,
        });
        setViewport(gl, par.canvas);
        renderProg.blit(null);
    }

    function init(par) {
        mGLCtx = par.glCtx;
        mOnChange = par.onChange;
        mComponents = par.components || null;
        mPrograms = SymRendererPrograms();
        refreshFieldChoices();
    }

    function getParams() {
        if (!mParams) mParams = makeParams(mConfig);
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        refreshFieldChoices();
        const effMapper = (mConfig.mapper === 'auto') ? (mLastField ? pickAutoMapper(mLastField) : 'ink') : mConfig.mapper;
        const showInk = effMapper === 'ink' && (!mLastField || usesOwnStyle(mLastField));
        const showCm  = effMapper === 'colormap';
        const showFlw = effMapper === 'flow';
        const showDir = effMapper === 'direct';
        const isComplex = !!(mLastField && (
            mLastField.kind === 'complex'
            || mLastField.legacyPayload?.kind === 'complex'
            || mLastField.groupAction?.type === 'phase_twist'
        ));
        const isDensity = !!(mLastField && (
            mLastField.kind === 'density'
            || mLastField.legacyPayload?.kind === 'density'
        ));
        const showWave = showInk && isComplex;
        const showGain = showInk && !isDensity;
        const showClassCol = showInk && isDensity;
        const showPal = showInk && (!isDensity || mConfig.classColoring === DENSITY_COLORING_PALETTE);

        const inkFolder      = ParamUiFolder({ name: 'ink rendering', open: true, visible: showInk });
        const waveFolder     = ParamUiFolder({ name: 'wave rendering', open: true, visible: showWave });
        const paletteFolder  = ParamUiFolder({ name: 'color palette', open: false, visible: showPal });
        const colormapFolder = ParamUiFolder({ name: 'colormap', open: true, visible: showCm });
        const flowFolder     = ParamUiFolder({ name: 'flow wheel', open: true, visible: showFlw });
        const directFolder   = ParamUiFolder({ name: 'direct', open: true, visible: showDir });
        const sampling       = ParamUiFolder({ name: 'sampling', open: false });

        const gainRow     = ParamUiRow({ name: 'intensity', labelWidth: 'auto', visible: showGain, tooltip: 'Activator/field display gain' });
        const classColRow = ParamUiRow({ name: 'colors',    labelWidth: 'auto', visible: showClassCol, tooltip: 'palette: a color per class; hue shift: rotate point colors by class' });

        mUiFolders = {
            ink:         inkFolder,
            wave:        waveFolder,
            gainRow,
            classColRow,
            palette:     paletteFolder,
            colormap:    colormapFolder,
            flow:        flowFolder,
            direct:      directFolder,
        };
        mLastVisState = `${showInk ? 1 : 0}${showCm ? 1 : 0}${showFlw ? 1 : 0}${showDir ? 1 : 0}${showWave ? 1 : 0}${showGain ? 1 : 0}${showClassCol ? 1 : 0}${showPal ? 1 : 0}`;

        const rangeRow = ParamUiRow({
            name: 'range',
            tooltip: 'Mapped value range [min, max]',
            menu: () => [
                { label: 'Auto Range (from field)', disabled: !mLastField?.buffer, action: () => autoRange() },
                { separator: true },
                { label: 'Unit [0, 1]',            action: () => { p.minValue.setValue(0); p.maxValue.setValue(1); } },
                { label: 'Symmetric [\u22121, 1]', action: () => { p.minValue.setValue(-1); p.maxValue.setValue(1); } },
            ],
        });

        return {
            fieldId:        p.fieldId,
            mapper:         p.mapper,
            _inkFolder:     inkFolder,
            inks:           inkFolder.contain(p.inks),
            _classColRow:   inkFolder.contain(classColRow),
            classColoring:  inkFolder.contain(classColRow.contain(p.classColoring)),
            _gainRow:       inkFolder.contain(gainRow),
            valueGain:      inkFolder.contain(gainRow.contain(p.valueGain)),
            paperColor:     inkFolder.contain(p.paperColor),
            colorMask:      inkFolder.contain(p.colorMask),
            _waveFolder:    waveFolder,
            waveMode:       waveFolder.contain(p.waveMode),
            waveFreq:       waveFolder.contain(p.waveFreq),
            phaseOffset:    waveFolder.contain(p.phaseOffset),
            _paletteFolder: paletteFolder,
            palette:        paletteFolder.contain(p.palette),
            _cmFolder:     colormapFolder,
            dataSource:    colormapFolder.contain(p.dataSource),
            colormap:      colormapFolder.contain(p.colormap),
            _rangeRow:     colormapFolder.contain(rangeRow),
            minValue:      colormapFolder.contain(rangeRow.contain(p.minValue)),
            maxValue:      colormapFolder.contain(rangeRow.contain(p.maxValue)),
            cmBanding:     colormapFolder.contain(p.cmBanding),
            cmWrap:        colormapFolder.contain(p.cmWrap),
            _flowFolder:   flowFolder,
            flowGain:      flowFolder.contain(p.flowGain),
            _directFolder: directFolder,
            imageChannel:  directFolder.contain(p.imageChannel),
            _sampling:     sampling,
            interpolation: sampling.contain(p.interpolation),
            useMipmap:     sampling.contain(p.useMipmap),
        };
    }

    return {
        getParams,
        getPanelParams,
        autoRange,
        getColorStyle,
        getPaletteHex,
        setPaletteCount,
        refreshFieldChoices,
        getColorTiles:       () => mColorTiles,
        getClassName:        () => MYNAME,
        getId:               () => mIdRef.id,
        setId:               (id) => { mIdRef.id = id; },
        setOnIdChange:       (fn) => { mOnIdChange = fn; },
        init,
        render,
        onComponentsChanged: refreshFieldChoices,
        getRequiredPrograms: (ctx = {}) => {
            if (!mFieldRenderer) mFieldRenderer = createSymFieldRenderer();
            const grp = (mConfig.useSymmetry !== false) ? (ctx.foldModeGroup || 'none') : 'none';
            const fCtx = { ...ctx, foldModeGroup: grp, useMipmap: mConfig.useMipmap, useSymmetry: mConfig.useSymmetry !== false };
            if (mConfig.mapper === 'flow') return mFieldRenderer.getRequiredProgramsForKind('vec2_flow', fCtx);
            if (mConfig.mapper === 'colormap') return mFieldRenderer.getRequiredProgramsForKind('scalar_map', fCtx);
            if (mConfig.mapper === 'ink' || mConfig.mapper === 'auto') {
                if (ctx.hasDensityLayers && mConfig.useSymmetry !== false) return mFieldRenderer.getRequiredProgramsForKind('density', fCtx);
                if (ctx.hasFluidColorLayers) return mFieldRenderer.getRequiredProgramsForKind('fluid', fCtx);
                if (ctx.hasComplexColorLayers) return mFieldRenderer.getRequiredProgramsForKind('complex', fCtx);
                if (mConfig.mapper === 'colormap') return mFieldRenderer.getRequiredProgramsForKind('scalar_map', fCtx);
            }
            const list = mPrograms ? [{ builder: mPrograms, name: 'bufferToScreenImage', label: 'Field Layer', weight: 1, expectedMs: ctx.useFoldGBuffer ? 140 : 400 }] : [];
            if (ctx.useFoldGBuffer) list.push(foldProgramSpec('plain', grp));
            return list;
        },
        usesPatternBuffer: () => mLastMapper !== 'ink',
        get enabled()     { return mConfig.enabled; },
        get useSymmetry() { return mConfig.useSymmetry !== false; },
    };
}

export { VisualizationField };
