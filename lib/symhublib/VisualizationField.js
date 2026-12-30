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
    ParamCustom,
    ParamFloat,
    ParamFunc,
    ParamChoice,
    ParamObj,
    ParamString,
    ParamUiFolder,
    ParamUiRow,
    createColormapEditor,
    setViewport,
    enableBlending,
    BLEND_MODES,
    normalizeBlendMode,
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
    CM_HUE_OKLCH,
    CM_HUE_SPACES,
    LAYER_COLORING_PALETTE,
    LAYER_COLORING_COLORMAP,
    LAYER_COLORINGS,
    DENSITY_LAYER_COLORINGS,
    colormapCssGradient,
    createChannelColormapCache,
    MAX_COLORS_COUNT,
    defaultLayerColors,
    parseHexRGBA,
    parsePaperColor,
    rgbFloatToHex,
    normalizeColorMask,
    inferLayerProducerId,
    getProducerChoices,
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
        enabled:        true,
        useSymmetry:    true,
        opacity:        1,
        blendMode:      'normal',
        sourceProducer: '',
        fieldId:        'auto',
        mapper:         'auto',
        // Ink & color-group styling (owned here for migrated apps)
        inks:           INK_LIGHT,
        layerColoring:  LAYER_COLORING_PALETTE,
        classColoring:  DENSITY_COLORING_PALETTE,
        valueGain:      2.8,
        waveMode:       COMPLEX_WAVE_AMPLITUDE,
        waveFreq:       1.0,
        phaseOffset:    0.0,
        paperColor:     '#f7f5ef',
        colorMask:      '',
        // Scalar & per-channel colormap controls
        dataSource:     FIELD_SOURCE_NAMES[0],
        imageChannel:   ImageChannelNames[0],
        colormap:       Colormaps.getNames()[0],
        minValue:       0.0,
        maxValue:       1.0,
        cmWrap:         Colormaps.wrapNames[0],
        cmBanding:      0.5,
        cmHueSpace:     CM_HUE_OKLCH,
        cmHueOffset:    0.0,
        cmHueSpan:      360.0,
        cmMaskBelowMin: true,
        flowGain:       1.0,
        useMipmap:      false,
        interpolation:  InterpolationNames[0],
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
    let mLastStripSig = '';
    let mUiFolders = null;
    let mEditorInstance = null;
    let mCustomColormap = null;
    let mCustomVersion = 0;
    let mUpdateCmStrip = null;
    const mChannelCmCache = createChannelColormapCache();

    function onChange(param) {
        updateSectionVisibility();
        mUpdateCmStrip?.();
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

    function isDensityField(field = mLastField) {
        return !!(field && (field.kind === 'density' || field.legacyPayload?.kind === 'density'));
    }

    function isChannelColormapActive(field = mLastField) {
        const effMapper = (mConfig.mapper === 'auto') ? (field ? pickAutoMapper(field) : 'ink') : mConfig.mapper;
        if (effMapper !== 'ink') return false;
        if (field && !usesOwnStyle(field)) return false;
        return isDensityField(field)
            ? mConfig.classColoring === LAYER_COLORING_COLORMAP
            : mConfig.layerColoring === LAYER_COLORING_COLORMAP;
    }

    function getCmRotationOptions() {
        return {
            hueSpace:     CM_HUE_SPACES.includes(mConfig.cmHueSpace) ? mConfig.cmHueSpace : CM_HUE_OKLCH,
            hueOffsetDeg: Number.isFinite(Number(mConfig.cmHueOffset)) ? Number(mConfig.cmHueOffset) : 0.0,
            hueSpanDeg:   Number.isFinite(Number(mConfig.cmHueSpan)) ? Number(mConfig.cmHueSpan) : 360.0,
        };
    }

    function getActiveColormap({ clone = false } = {}) {
        if (mConfig.colormap === 'custom') {
            if (!mCustomColormap) {
                const defCm = Colormaps.getColormap(Colormaps.getNames()[0]) || Colormaps.getColormap('band12');
                const intervals = defCm
                    ? JSON.parse(JSON.stringify(defCm.intervals))
                    : [{ x0: 0.0, x1: 1.0, color0: [0, 0, 0, 1], color1: [1, 1, 1, 1] }];
                mCustomColormap = {
                    name: 'custom',
                    version: ++mCustomVersion,
                    intervals,
                    data: Colormaps.convertIntervalsToPoints(intervals),
                    dirty: true,
                };
            }
            if (mCustomColormap.dirty || !mCustomColormap.data) {
                mCustomColormap.data = Colormaps.convertIntervalsToPoints(mCustomColormap.intervals);
            }
            if (!clone) return mCustomColormap;
            return {
                name: 'custom',
                version: mCustomColormap.version,
                intervals: JSON.parse(JSON.stringify(mCustomColormap.intervals)),
                data: mCustomColormap.data.map(p => [...p]),
            };
        }
        const presetCm = Colormaps.getColormap(mConfig.colormap) || Colormaps.getColormap(Colormaps.getNames()[0]);
        if (!presetCm) return null;
        if (!clone) return presetCm;
        return {
            name: presetCm.name,
            intervals: JSON.parse(JSON.stringify(presetCm.intervals)),
            data: presetCm.data ? presetCm.data.map(p => [...p]) : Colormaps.convertIntervalsToPoints(presetCm.intervals),
            tex: presetCm.tex,
        };
    }

    function openColormapEditor() {
        const targetCm = getActiveColormap({ clone: true });
        if (!targetCm) return;
        if (mEditorInstance) {
            mEditorInstance.setRange(mConfig.minValue, mConfig.maxValue);
            mEditorInstance.setColormap(targetCm);
            mEditorInstance.setVisible(true);
            return;
        }
        mEditorInstance = createColormapEditor({
            colormap: targetCm,
            minValue: mConfig.minValue,
            maxValue: mConfig.maxValue,
            onChange: (editedCm) => {
                if (!editedCm) return;
                const intervals = JSON.parse(JSON.stringify(editedCm.intervals));
                mCustomColormap = {
                    name: 'custom',
                    version: ++mCustomVersion,
                    intervals,
                    data: Colormaps.convertIntervalsToPoints(intervals),
                    dirty: true,
                };
                mChannelCmCache.invalidate();
                if (mConfig.colormap !== 'custom') {
                    mConfig.colormap = 'custom';
                    mParams?.colormap?.updateDisplay?.();
                }
                onChange('colormap');
            },
        });
    }

    function makeColormapPreviewParam() {
        return {
            serializable: false,
            createUI(gui) {
                if (typeof document === 'undefined' || !gui || !gui.__ul) return;
                const li = document.createElement('li');
                li.className = 'cr';
                li.style.height = 'auto';
                li.style.padding = '3px 4px 4px';

                const btn = document.createElement('button');
                btn.type = 'button';
                btn.title = 'Click to open visual Colormap Editor for the base colormap';
                btn.style.cssText = 'display:flex;flex-direction:column;gap:1px;width:100%;min-height:18px;padding:0;border:1px solid var(--border-strong,rgba(0,0,0,0.35));border-radius:3px;cursor:pointer;position:relative;overflow:hidden;background:repeating-conic-gradient(#ccc 0 25%,#fff 0 50%) 0 0/8px 8px;';

                const refresh = () => {
                    const activeCm = getActiveColormap();
                    const channelMode = isChannelColormapActive(mLastField);
                    const n = channelMode ? Math.max(2, colorCountOfField(mLastField) || mColorTiles.getCount?.() || 2) : 1;
                    const rotOpt = getCmRotationOptions();
                    const mask = normalizeColorMask(mConfig.colorMask);
                    const sig = `${channelMode ? 1 : 0}\0${n}\0${activeCm?.name || ''}\0${activeCm?.version || 0}\0${rotOpt.hueSpace}\0${rotOpt.hueOffsetDeg}\0${rotOpt.hueSpanDeg}\0${mask}`;
                    if (sig === mLastStripSig) return;
                    mLastStripSig = sig;
                    btn.textContent = '';

                    if (!channelMode) {
                        const bar = document.createElement('span');
                        bar.style.cssText = 'display:block;width:100%;height:18px;';
                        bar.style.background = colormapCssGradient(activeCm);
                        btn.appendChild(bar);
                        return;
                    }
                    const rotated = mChannelCmCache.getRotated(activeCm, n, rotOpt);
                    const barH = Math.max(2, Math.min(10, Math.floor(54 / Math.max(1, n))));
                    for (let c = 0; c < rotated.count; c++) {
                        const bar = document.createElement('span');
                        const hidden = (c < mask.length && mask[c] === '0');
                        bar.style.cssText = `display:block;width:100%;height:${barH}px;opacity:${hidden ? 0.18 : 1};`;
                        bar.style.background = colormapCssGradient(rotated.colormaps[c]);
                        btn.appendChild(bar);
                    }
                };
                mUpdateCmStrip = refresh;
                refresh();

                btn.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') e.preventDefault(); });
                btn.addEventListener('click', () => openColormapEditor());

                li.appendChild(btn);
                gui.__ul.appendChild(li);
            },
        };
    }

    function setPaletteCount(n) {
        const count = Math.max(2, Math.min(MAX_COLORS_COUNT, n | 0));
        if (count >= 2) {
            mColorTiles.setCount(count);
            mColorTiles.updateStrip();
            mUpdateCmStrip?.();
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
        const layerColoring = isChannelColormapActive(mLastField) ? LAYER_COLORING_COLORMAP : LAYER_COLORING_PALETTE;
        const waveMode = COMPLEX_WAVE_MODES.includes(mConfig.waveMode) ? mConfig.waveMode : COMPLEX_WAVE_AMPLITUDE;
        const waveFreq = Math.max(1.0, Number(mConfig.waveFreq) || 1.0);
        const phaseOffset = Number.isFinite(Number(mConfig.phaseOffset)) ? Number(mConfig.phaseOffset) : 0.0;
        const valueGain = Math.max(0.05, Number(mConfig.valueGain) || 1.0);
        const mask = normalizeColorMask(mConfig.colorMask);
        const isDensity = isDensityField(mLastField);
        const paper = isDensity
            ? parseHexRGBA(mConfig.paperColor, [1, 1, 1, 0])
            : parsePaperColor(mConfig.paperColor, inks === INK_TONE ? INK_LIGHT : inks);
        return {
            n,
            inks,
            classColoring,
            layerColoring,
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

    function buildChannelColormapOverrides(gl, n) {
        const activeCm = getActiveColormap();
        const tex = (gl && activeCm) ? mChannelCmCache.getTexture(gl, activeCm, n, getCmRotationOptions()) : null;
        if (!tex) return { layerColoring: LAYER_COLORING_PALETTE };
        return {
            layerColoring:    LAYER_COLORING_COLORMAP,
            channelColormaps: tex,
            cmMinValue:       Number.isFinite(Number(mConfig.minValue)) ? Number(mConfig.minValue) : 0.0,
            cmMaxValue:       Number.isFinite(Number(mConfig.maxValue)) ? Number(mConfig.maxValue) : 1.0,
            cmBanding:        Number.isFinite(Number(mConfig.cmBanding)) ? Number(mConfig.cmBanding) : 0.5,
            cmWrap:           mConfig.cmWrap,
            cmMaskBelowMin:   mConfig.cmMaskBelowMin !== false,
        };
    }

    function applyLayerStyle(field, gl = null) {
        if (!field || !usesOwnStyle(field)) return field;
        const lp = field.legacyPayload;
        if (!lp || (lp.kind !== 'fluid' && lp.kind !== 'complex' && lp.kind !== 'density')) return field;

        const n = colorCountOfField(field) || (lp.data?.n | 0) || 2;
        const st = getColorStyle(n);
        const wantCm = (lp.kind === 'density')
            ? (mConfig.classColoring === LAYER_COLORING_COLORMAP)
            : (mConfig.layerColoring === LAYER_COLORING_COLORMAP);
        const cmOverrides = wantCm
            ? buildChannelColormapOverrides(gl, n)
            : { layerColoring: LAYER_COLORING_PALETTE };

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
                ...cmOverrides,
            };
            return {
                ...field,
                legacyPayload: { ...lp, data: nextData },
                styleHint: {
                    ...(field.styleHint || {}),
                    inks:          st.inks,
                    coloring:      st.classColoring,
                    layerColoring: cmOverrides.layerColoring,
                    colors:        st.colors,
                    alphas:        st.alphas,
                    mask:          st.mask,
                    paper:         densityPaper,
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
            ...cmOverrides,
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
                inks:          effInks,
                layerColoring: cmOverrides.layerColoring,
                gain:          st.valueGain,
                waveMode:      st.waveMode,
                waveFreq:      st.waveFreq,
                phaseOffset:   effPhaseOffset,
                colors:        st.colors,
                alphas:        st.alphas,
                mask:          st.mask,
                paper:         effPaper,
            },
        };
    }

    function collectTreeLeafIds(nodes, out = []) {
        if (!Array.isArray(nodes)) return out;
        for (const n of nodes) {
            if (!n) continue;
            if (n.selectable !== false && n.id) out.push(n.id);
            if (Array.isArray(n.children) && n.children.length) {
                collectTreeLeafIds(n.children, out);
            }
        }
        return out;
    }

    function getFieldChoices() {
        const tree = mComponents && typeof mComponents.getTree === 'function' ? mComponents.getTree() : null;
        const ids = collectTreeLeafIds(tree, []);
        const choices = ['auto', ...ids];
        if (mLastPatternData && typeof mLastPatternData.getFields === 'function') {
            const pid = mConfig.sourceProducer || mLastPatternData.__producerId || '';
            const multi = (mComponents?.getProducers?.()?.length || 0) > 1;
            for (const f of mLastPatternData.getFields()) {
                if (!f || !f.id) continue;
                const ref = (multi && pid) ? `${pid}:${f.id}` : f.id;
                if (!choices.includes(ref)) choices.push(ref);
            }
        }
        if (mConfig.fieldId && !choices.includes(mConfig.fieldId)) choices.push(mConfig.fieldId);
        return choices;
    }

    function getSourceProducerChoices() {
        const pm = mComponents?.getProducers ? { getSlots: () => mComponents.getProducers() } : null;
        return getProducerChoices(pm, mConfig.sourceProducer);
    }

    function refreshFieldChoices() {
        const choices = getFieldChoices();
        mLastFieldKey = choices.join('\0');
        mParams?.fieldId?.updateChoices?.(choices);
        mParams?.sourceProducer?.updateChoices?.(getSourceProducerChoices());
    }

    function computeVisibility(field = mLastField) {
        const effMapper = (mConfig.mapper === 'auto') ? (field ? pickAutoMapper(field) : 'ink') : mConfig.mapper;
        const showInk = effMapper === 'ink' && (!field || usesOwnStyle(field));
        const showCmMode = effMapper === 'colormap';
        const showFlw = effMapper === 'flow';
        const showDir = effMapper === 'direct';
        const isComplex = !!(field && (
            field.kind === 'complex'
            || field.legacyPayload?.kind === 'complex'
            || field.groupAction?.type === 'phase_twist'
        ));
        const isDensity = isDensityField(field);
        const showChannelCm = showInk && (isDensity
            ? mConfig.classColoring === LAYER_COLORING_COLORMAP
            : mConfig.layerColoring === LAYER_COLORING_COLORMAP);
        const showCm = showCmMode || showChannelCm;
        const showDataSrc = showCmMode;
        const showWave = showInk && isComplex;
        const showGain = showInk && !isDensity && !showChannelCm;
        const showClassCol = showInk && isDensity;
        const showLayerCol = showInk && !isDensity;
        const showPal = showInk && !showChannelCm && (!isDensity || mConfig.classColoring === DENSITY_COLORING_PALETTE);
        return {
            showInk, showCm, showDataSrc, showCmRot: showChannelCm,
            showFlw, showDir, showWave, showGain, showClassCol, showLayerCol, showPal,
            key: [showInk, showCm, showDataSrc, showChannelCm, showFlw, showDir, showWave, showGain, showClassCol, showLayerCol, showPal]
                .map(b => (b ? '1' : '0')).join(''),
        };
    }

    function updateSectionVisibility() {
        if (!mUiFolders) return;
        const v = computeVisibility(mLastField);
        if (v.key === mLastVisState) return;
        mLastVisState = v.key;
        mUiFolders.ink?.setVisible?.(v.showInk);
        mUiFolders.wave?.setVisible?.(v.showWave);
        mUiFolders.gainRow?.setVisible?.(v.showGain);
        mUiFolders.classColRow?.setVisible?.(v.showClassCol);
        mUiFolders.layerColRow?.setVisible?.(v.showLayerCol);
        mUiFolders.palette?.setVisible?.(v.showPal);
        mUiFolders.colormap?.setVisible?.(v.showCm);
        mUiFolders.dataSourceRow?.setVisible?.(v.showDataSrc);
        mUiFolders.cmRotation?.setVisible?.(v.showCmRot);
        mUiFolders.flow?.setVisible?.(v.showFlw);
        mUiFolders.direct?.setVisible?.(v.showDir);
        mUpdateCmStrip?.();
    }

    function resolveActiveField(par) {
        const pd = par.patternData;
        const fields = resolveFieldSpecsFromPatternData(pd);
        const wantedId = (par.localFieldId !== undefined && par.localFieldId !== '') ? par.localFieldId : mConfig.fieldId;
        if (wantedId && wantedId !== 'auto') {
            const exact = fields.find(f => f.id === wantedId);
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
        const colormapChoices = ['custom', ...Colormaps.getNames()];
        const srcProxy = {
            get value()  { return cf.sourceProducer || 'auto'; },
            set value(v) { cf.sourceProducer = (!v || v === 'auto') ? '' : String(v); },
        };
        const rawSrcChoice = ParamChoice({
            obj: srcProxy, key: 'value', name: 'producer',
            choice: getSourceProducerChoices(),
            tooltip: 'Source pattern producer slot',
            onChange: oc,
        });
        const sourceProducerParam = {
            ...rawSrcChoice,
            getValue: () => cf.sourceProducer || '',
            setValue: (v) => {
                cf.sourceProducer = (!v || v === 'auto') ? '' : String(v);
                rawSrcChoice.updateDisplay?.();
                oc('sourceProducer');
            },
        };
        return {
            id:             ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Layer identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); } }),
            enabled:        ParamBool({ obj: cf, key: 'enabled', tooltip: 'Toggle layer visibility', onChange: oc }),
            useSymmetry:    ParamBool({ obj: cf, key: 'useSymmetry', name: 'symmetry', tooltip: 'Fold layer by group', onChange: oc }),
            opacity:        ParamFloat({ obj: cf, key: 'opacity', min: 0, max: 1, step: 0.001, tooltip: 'Layer overall opacity', onChange: oc }),
            blendMode:      ParamChoice({ obj: cf, key: 'blendMode', name: 'blend', choice: BLEND_MODES, tooltip: 'Compositing blend mode (premultiplied alpha)', onChange: oc }),
            sourceProducer: sourceProducerParam,
            fieldId:        ParamChoice({ obj: cf, key: 'fieldId', name: 'field', choice: getFieldChoices(), tooltip: 'Simulation field buffer', onChange: oc }),
            mapper:         ParamChoice({ obj: cf, key: 'mapper', name: 'mapper', choice: MAPPER_NAMES, tooltip: 'Conversion mode from field data to RGBA', onChange: oc }),
            // Ink & palette styling
            inks:           ParamChoice({ obj: cf, key: 'inks', choice: INK_ALL_MODES, name: 'ink blend', tooltip: 'Commutative multi-layer ink blending mode (tone is density-driven YUV)', onChange: oc }),
            layerColoring:  ParamChoice({ obj: cf, key: 'layerColoring', choice: LAYER_COLORINGS, name: 'colors', tooltip: 'palette: a flat color per channel; colormap: a hue-rotated sharp colormap per channel', onChange: oc }),
            classColoring:  ParamChoice({ obj: cf, key: 'classColoring', choice: DENSITY_LAYER_COLORINGS, name: 'colors', tooltip: 'palette: a color per class; hue shift: rotate point colors by class; colormap: rotated sharp colormap over log density', onChange: oc }),
            valueGain:      ParamFloat({ obj: cf, key: 'valueGain', min: 0.1, max: 8.0, step: 0.05, name: 'intensity', tooltip: 'Activator/field display gain', onChange: oc }),
            waveMode:       ParamChoice({ obj: cf, key: 'waveMode', choice: COMPLEX_WAVE_MODES, name: 'wave render', tooltip: 'Wave extractor for complex/phase-twist fields', onChange: oc }),
            waveFreq:       ParamFloat({ obj: cf, key: 'waveFreq', min: 1.0, max: 8.0, step: 1.0, name: 'wave bands', tooltip: 'Harmonic multiplier for wave bands', onChange: oc }),
            phaseOffset:    ParamFloat({ obj: cf, key: 'phaseOffset', min: -180, max: 180, step: 1, name: 'phase shift', tooltip: 'Global phase rotation in degrees (cyclic Z_N)', onChange: oc }),
            paperColor:     ParamColor({ obj: cf, key: 'paperColor', name: 'paper color', tooltip: 'Paper backdrop for print/mix inks', onChange: oc }),
            colorMask:      ParamString({ obj: cf, key: 'colorMask', name: 'color mask', tooltip: 'Per-class visibility mask string', onChange: () => { mColorTiles.updateStrip(); oc('colorMask'); } }),
            palette:        ParamObj({ name: 'palette', obj: mColorTiles }),
            // Colormap / direct / flow controls
            dataSource:     ParamChoice({ obj: cf, key: 'dataSource', name: 'feature', choice: FIELD_SOURCE_NAMES, tooltip: 'Scalar/channel extraction mode', onChange: oc }),
            imageChannel:   ParamChoice({ obj: cf, key: 'imageChannel', name: 'channel', choice: ImageChannelNames, tooltip: 'Display RGBA channel', onChange: oc }),
            colormap:       ParamChoice({
                obj: cf,
                key: 'colormap',
                choice: colormapChoices,
                tooltip: 'Base color gradient palette (rotated per channel in colormap mode)',
                onChange: (p) => {
                    if (mConfig.colormap !== 'custom') {
                        mCustomColormap = null;
                    }
                    mChannelCmCache.invalidate();
                    oc(p);
                    mEditorInstance?.setColormap(getActiveColormap({ clone: true }));
                },
            }),
            editColormap:   ParamFunc({ name: 'edit colormap...', tooltip: 'Open visual colormap editor', func: () => openColormapEditor() }),
            customColormap: ParamCustom({
                name: 'customColormap',
                getValue: () => {
                    if (mConfig.colormap === 'custom' && mCustomColormap) {
                        return {
                            name: 'custom',
                            intervals: JSON.parse(JSON.stringify(mCustomColormap.intervals)),
                        };
                    }
                    return null;
                },
                setValue: (val) => {
                    if (val && val.intervals) {
                        const intervals = JSON.parse(JSON.stringify(val.intervals));
                        mCustomColormap = {
                            name: 'custom',
                            version: ++mCustomVersion,
                            intervals,
                            data: Colormaps.convertIntervalsToPoints(intervals),
                            dirty: true,
                        };
                    } else if (mConfig.colormap !== 'custom') {
                        mCustomColormap = null;
                    }
                    mChannelCmCache.invalidate();
                    if (mConfig.colormap === 'custom') {
                        onChange('colormap');
                    }
                    mEditorInstance?.setColormap(getActiveColormap({ clone: true }));
                },
            }),
            minValue:       ParamFloat({
                obj: cf, key: 'minValue', name: 'min', min: -10, max: 10, step: 0.00001, tooltip: 'Minimum mapped value',
                onChange: (p) => {
                    oc(p);
                    mEditorInstance?.setRange(mConfig.minValue, mConfig.maxValue);
                },
            }),
            maxValue:       ParamFloat({
                obj: cf, key: 'maxValue', name: 'max', min: -10, max: 10, step: 0.00001, tooltip: 'Maximum mapped value',
                onChange: (p) => {
                    oc(p);
                    mEditorInstance?.setRange(mConfig.minValue, mConfig.maxValue);
                },
            }),
            cmBanding:      ParamFloat({ obj: cf, key: 'cmBanding', name: 'banding', min: -1, max: 1, step: 0.00001, tooltip: 'Color band sharpness', onChange: oc }),
            cmWrap:         ParamChoice({ obj: cf, key: 'cmWrap', name: 'wrap', choice: Colormaps.wrapNames, tooltip: 'Out-of-range wrap mode', onChange: oc }),
            cmHueSpace:     ParamChoice({ obj: cf, key: 'cmHueSpace', name: 'hue space', choice: CM_HUE_SPACES, tooltip: 'Color space used to rotate the base colormap across channels', onChange: (p) => { mChannelCmCache.invalidate(); oc(p); } }),
            cmHueOffset:    ParamFloat({ obj: cf, key: 'cmHueOffset', name: 'hue offset', min: -180, max: 180, step: 1, tooltip: 'Hue rotation offset in degrees for channel 0', onChange: (p) => { mChannelCmCache.invalidate(); oc(p); } }),
            cmHueSpan:      ParamFloat({ obj: cf, key: 'cmHueSpan', name: 'hue span', min: -360, max: 360, step: 1, tooltip: 'Total hue rotation span distributed across all N channels (degrees)', onChange: (p) => { mChannelCmCache.invalidate(); oc(p); } }),
            cmMaskBelowMin: ParamBool({ obj: cf, key: 'cmMaskBelowMin', name: 'hide below min', tooltip: 'Mask out values below min in clamp mode so opaque bottom stops do not flood empty regions', onChange: oc }),
            flowGain:       ParamFloat({ obj: cf, key: 'flowGain', name: 'flow gain', min: 0.05, max: 20, step: 0.05, tooltip: 'Speed gain for vec2 flow wheel', onChange: oc }),
            useMipmap:      ParamBool({ obj: cf, key: 'useMipmap', name: 'mipmap', tooltip: 'Enable mipmap filtering', onChange: oc }),
            interpolation:  ParamChoice({ obj: cf, key: 'interpolation', choice: InterpolationNames, tooltip: 'Texture sampling filter', onChange: oc }),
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
        mUpdateCmStrip?.();
        const channelId = ImageChannelValues[mConfig.imageChannel] ?? 0;
        if (!mFieldRenderer) mFieldRenderer = createSymFieldRenderer();

        if (mapper === 'ink') {
            const styled = applyLayerStyle(field, gl);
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
            const activeCm = getActiveColormap();
            const ok = mFieldRenderer.renderScalarColormap(gl, par, tex2DField, {
                colormap:      mConfig.colormap,
                colormapTex:   activeCm ? Colormaps.getColormapTexture(gl, { colormap: activeCm }) : undefined,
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
        const v = computeVisibility(mLastField);

        const inkFolder      = ParamUiFolder({ name: 'ink rendering', open: true, visible: v.showInk });
        const waveFolder     = ParamUiFolder({ name: 'wave rendering', open: true, visible: v.showWave });
        const paletteFolder  = ParamUiFolder({ name: 'color palette', open: false, visible: v.showPal });
        const colormapFolder = ParamUiFolder({ name: 'colormap', open: true, visible: v.showCm });
        const cmRotFolder    = ParamUiFolder({ name: 'channel rotation', open: true, visible: v.showCmRot });
        const flowFolder     = ParamUiFolder({ name: 'flow wheel', open: true, visible: v.showFlw });
        const directFolder   = ParamUiFolder({ name: 'direct', open: true, visible: v.showDir });
        const sampling       = ParamUiFolder({ name: 'sampling', open: false });

        const gainRow       = ParamUiRow({ name: 'intensity', labelWidth: 'auto', visible: v.showGain, tooltip: 'Activator/field display gain' });
        const classColRow   = ParamUiRow({ name: 'colors',    labelWidth: 'auto', visible: v.showClassCol, tooltip: 'palette: a color per class; hue shift: rotate point colors by class; colormap: rotated sharp colormap over log density' });
        const layerColRow   = ParamUiRow({ name: 'colors',    labelWidth: 'auto', visible: v.showLayerCol, tooltip: 'palette: a flat color per channel; colormap: a hue-rotated sharp colormap per channel' });
        const dataSourceRow = ParamUiRow({ name: 'feature',   labelWidth: 'auto', visible: v.showDataSrc, tooltip: 'Scalar/channel extraction mode' });

        mUiFolders = {
            ink:           inkFolder,
            wave:          waveFolder,
            gainRow,
            classColRow,
            layerColRow,
            palette:       paletteFolder,
            colormap:      colormapFolder,
            dataSourceRow,
            cmRotation:    cmRotFolder,
            flow:          flowFolder,
            direct:        directFolder,
        };
        mLastVisState = v.key;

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

        const showProducer = (mComponents?.getProducers?.()?.length || 0) > 1 || !!mConfig.sourceProducer;
        return {
            blendMode:      p.blendMode,
            ...(showProducer ? { sourceProducer: p.sourceProducer } : {}),
            fieldId:        p.fieldId,
            mapper:         p.mapper,
            _inkFolder:     inkFolder,
            inks:           inkFolder.contain(p.inks),
            _layerColRow:   inkFolder.contain(layerColRow),
            layerColoring:  inkFolder.contain(layerColRow.contain(p.layerColoring)),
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
            _cmFolder:      colormapFolder,
            _dataSourceRow: colormapFolder.contain(dataSourceRow),
            dataSource:     colormapFolder.contain(dataSourceRow.contain(p.dataSource)),
            colormap:       colormapFolder.contain(p.colormap),
            _cmStrip:       colormapFolder.contain(makeColormapPreviewParam()),
            _rangeRow:      colormapFolder.contain(rangeRow),
            minValue:       colormapFolder.contain(rangeRow.contain(p.minValue)),
            maxValue:       colormapFolder.contain(rangeRow.contain(p.maxValue)),
            cmBanding:      colormapFolder.contain(p.cmBanding),
            cmWrap:         colormapFolder.contain(p.cmWrap),
            _cmRotFolder:   cmRotFolder,
            cmHueSpace:     cmRotFolder.contain(p.cmHueSpace),
            cmHueOffset:    cmRotFolder.contain(p.cmHueOffset),
            cmHueSpan:      cmRotFolder.contain(p.cmHueSpan),
            cmMaskBelowMin: cmRotFolder.contain(p.cmMaskBelowMin),
            _flowFolder:    flowFolder,
            flowGain:       flowFolder.contain(p.flowGain),
            _directFolder:  directFolder,
            imageChannel:   directFolder.contain(p.imageChannel),
            _sampling:      sampling,
            interpolation:  sampling.contain(p.interpolation),
            useMipmap:      sampling.contain(p.useMipmap),
        };
    }

    const FIELD_STYLE_KEYS = [
        'mapper', 'inks', 'layerColoring', 'classColoring', 'valueGain',
        'waveMode', 'waveFreq', 'phaseOffset', 'paperColor', 'colorMask',
        'palette', 'colormap', 'customColormap', 'minValue', 'maxValue',
        'cmBanding', 'cmWrap', 'cmHueSpace', 'cmHueOffset', 'cmHueSpan',
        'cmMaskBelowMin', 'flowGain', 'useMipmap', 'interpolation',
    ];

    function getStyle() {
        const p = getParams();
        const out = {};
        for (const k of FIELD_STYLE_KEYS) {
            if (!p[k] || !p[k].getValue) continue;
            const v = p[k].getValue();
            if (v !== undefined) out[k] = (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
        }
        return out;
    }

    function applyStyle(style) {
        if (!style || typeof style !== 'object') return false;
        const p = getParams();
        let changed = false;
        for (const k of FIELD_STYLE_KEYS) {
            if (!(k in style) || !p[k] || !p[k].setValue) continue;
            const v = style[k];
            const copy = (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
            p[k].setValue(copy, false);
            changed = true;
        }
        if (changed) {
            mChannelCmCache.invalidate();
            mColorTiles.updateStrip?.();
            onChange('style');
        }
        return changed;
    }

    return {
        getParams,
        getPanelParams,
        getStyle,
        applyStyle,
        autoRange,
        getColorStyle,
        getPaletteHex,
        setPaletteCount,
        refreshFieldChoices,
        openColormapEditor,
        getColorTiles:       () => mColorTiles,
        getClassName:        () => MYNAME,
        getId:               () => mIdRef.id,
        setId:               (id) => { mIdRef.id = id; },
        setOnIdChange:       (fn) => { mOnIdChange = fn; },
        getSourceProducerId: () => inferLayerProducerId(mConfig),
        getSourceConfig:     () => ({ sourceProducer: mConfig.sourceProducer, fieldId: mConfig.fieldId }),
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
                if (ctx.hasDensityLayers && mConfig.useSymmetry !== false) {
                    const lc = mConfig.classColoring === LAYER_COLORING_COLORMAP ? LAYER_COLORING_COLORMAP : LAYER_COLORING_PALETTE;
                    return mFieldRenderer.getRequiredProgramsForKind('density', { ...fCtx, layerColoring: lc });
                }
                if (ctx.hasFluidColorLayers) return mFieldRenderer.getRequiredProgramsForKind('fluid', { ...fCtx, layerColoring: mConfig.layerColoring });
                if (ctx.hasComplexColorLayers) return mFieldRenderer.getRequiredProgramsForKind('complex', { ...fCtx, layerColoring: mConfig.layerColoring });
            }
            const list = mPrograms ? [{ builder: mPrograms, name: 'bufferToScreenImage', label: 'Field Layer', weight: 1, expectedMs: ctx.useFoldGBuffer ? 140 : 400 }] : [];
            if (ctx.useFoldGBuffer) list.push(foldProgramSpec('plain', grp));
            return list;
        },
        usesPatternBuffer: () => mLastMapper !== 'ink',
        get enabled()     { return mConfig.enabled; },
        get useSymmetry() { return mConfig.useSymmetry !== false; },
        get blendMode()   { return normalizeBlendMode(mConfig.blendMode); },
    };
}

export { VisualizationField };
