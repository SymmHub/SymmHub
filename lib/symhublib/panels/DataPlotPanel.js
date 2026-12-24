//
//  DataPlotPanel.js: interactive 1D slice plot across a row of a simulation's
//  RG32F buffer ('simulation data'), with inline Slice Y slider, U/V vs |ψ|/arg
//  mode toggle, and live color-coded channel min/max readouts.
//
import {
    createDataPlot,
    readPixelsFromBuffer,
    ParamGroup,
    ParamObj,
} from '../modules.js';

function fmtVal(v) {
    if (!Number.isFinite(v)) return '—';
    return v.toFixed(3);
}

/**
 * Extract 1D plot curves & min/max stats from a flat RGBA float buffer row.
 * plotType: 0 = (ch0, ch1) raw channels; 1 = (|ψ|, arg(ψ)/π).
 */
export function extractSliceCurves(data, plotType = 0, chA = 0, chB = 1) {
    const len = Math.floor((data?.length || 0) / 4);
    const plotA = [];
    const plotB = [];
    let minA = Infinity, maxA = -Infinity;
    let minB = Infinity, maxB = -Infinity;
    const c0 = Math.max(0, Math.min(3, chA | 0));
    const c1 = Math.max(0, Math.min(3, chB | 0));

    for (let i = 0; i < len; i++) {
        const x = len > 1 ? (i * 2 / (len - 1) - 1) : 0;
        let a = data[4 * i + c0];
        let b = data[4 * i + c1];
        if (plotType === 1) {
            const m = Math.sqrt(a * a + b * b);
            b = Math.atan2(b, a) / Math.PI;
            a = m;
        }
        if (a < minA) minA = a;
        if (a > maxA) maxA = a;
        if (b < minB) minB = b;
        if (b > maxB) maxB = b;
        plotA.push(x, a);
        plotB.push(x, b);
    }

    return {
        plotA,
        plotB,
        statsA: len > 0 ? { min: minA, max: maxA } : null,
        statsB: len > 0 ? { min: minB, max: maxB } : null,
    };
}

function create(host) {

    let sliceY     = 0.5;
    let plotType   = 0; // 0 = raw (U, V / Re, Im), 1 = polar (|ψ|, arg/π)
    let bufferName = ''; // '' = primary buffer; named buffer when pattern exposes multiple components

    let bufSelectEl = null;
    let sliceValEl  = null;
    let modeRawBtn  = null;
    let modePolBtn  = null;
    let legendAEl   = null;
    let legendBEl   = null;
    let lastStatsA  = null;
    let lastStatsB  = null;

    function safeGetPattern() {
        try {
            return host.getPattern ? host.getPattern() : null;
        } catch (_) {
            return null;
        }
    }

    function activeFieldMeta() {
        const pattern = safeGetPattern();
        const list = (pattern && typeof pattern.getFieldSpecs === 'function') ? pattern.getFieldSpecs() : null;
        if (!Array.isArray(list) || !list.length) return null;
        if (bufferName) {
            const exact = list.find(f => f && f.id === bufferName);
            if (exact) return exact;
        }
        return list.find(f => f && f.packing === 'tex2d' && f.buffer) || list[0];
    }

    function getBufferIds() {
        const pattern = safeGetPattern();
        const specs = (pattern && typeof pattern.getFieldSpecs === 'function') ? pattern.getFieldSpecs() : null;
        if (Array.isArray(specs) && specs.length > 0) {
            const ids = specs.filter(f => f && f.packing === 'tex2d' && f.buffer).map(f => f.id);
            if (ids.length > 0) return ids;
        }
        const tree = (pattern && typeof pattern.getComponentTree === 'function') ? pattern.getComponentTree() : null;
        if (!Array.isArray(tree)) return [];
        return tree.map(n => n && n.id).filter(Boolean);
    }

    function syncBufferSelector() {
        if (!bufSelectEl) return;
        const ids = getBufferIds();
        if (ids.length <= 1) {
            bufSelectEl.style.display = 'none';
            bufferName = '';
            return;
        }
        bufSelectEl.style.display = '';
        const prev = bufferName || ids[0];
        const curOpts = Array.from(bufSelectEl.options || []).map(o => o.value);
        if (curOpts.join('\n') !== ids.join('\n')) {
            bufSelectEl.textContent = '';
            for (const id of ids) {
                const opt = document.createElement('option');
                opt.value = id;
                opt.textContent = id;
                bufSelectEl.appendChild(opt);
            }
        }
        bufferName = ids.includes(prev) ? prev : ids[0];
        bufSelectEl.value = bufferName;
    }

    function getRawChannelNames() {
        const spec = activeFieldMeta();
        if (spec && Array.isArray(spec.channelLabels) && spec.channelLabels.length > 0) {
            return [spec.channelLabels[0], spec.channelLabels[1] || '0'];
        }
        if (bufferName === 'velocity')  return ['vx', 'vy'];
        if (bufferName === 'vorticity') return ['\u03C9', '0'];
        if (bufferName === 'pressure')  return ['P', '0'];
        if (bufferName === 'dye')       return ['R', 'G'];
        const pattern = safeGetPattern();
        const info = (pattern && typeof pattern.getBrushInfo === 'function') ? pattern.getBrushInfo() : null;
        if (info && Array.isArray(info.labels) && info.labels.length >= 2) {
            return [info.labels[0], info.labels[1]];
        }
        return ['U', 'V'];
    }

    function getChannelNames() {
        if (plotType === 1) return ['|\u03C8|', 'arg/\u03C0'];
        return getRawChannelNames();
    }

    function updateLegend() {
        const [nameA, nameB] = getChannelNames();
        if (legendAEl) {
            legendAEl.textContent = lastStatsA
                ? `${nameA}: [${fmtVal(lastStatsA.min)}, ${fmtVal(lastStatsA.max)}]`
                : nameA;
        }
        if (legendBEl) {
            legendBEl.textContent = lastStatsB
                ? `${nameB}: [${fmtVal(lastStatsB.min)}, ${fmtVal(lastStatsB.max)}]`
                : nameB;
        }
        if (modeRawBtn) {
            modeRawBtn.textContent = getRawChannelNames().join(', ');
            modeRawBtn.classList.toggle('dataplot-btn--active', plotType === 0);
            modeRawBtn.setAttribute('aria-pressed', plotType === 0 ? 'true' : 'false');
        }
        if (modePolBtn) {
            modePolBtn.classList.toggle('dataplot-btn--active', plotType === 1);
            modePolBtn.setAttribute('aria-pressed', plotType === 1 ? 'true' : 'false');
        }
    }

    function refreshSlice() {
        if (!plot.isVisible()) return;
        const res = sampleSlice(sliceY, plotType);
        if (!res) return;
        lastStatsA = res.statsA;
        lastStatsB = res.statsB;
        plot.setPlotData(res.plotA, 0);
        plot.setPlotData(res.plotB, 1);
        updateLegend();
        plot.repaint();
    }

    const plot = createDataPlot({
        repainter: () => host.scheduleRepaint(),
        left:      14,
        top:       60,
        width:     56,
        height:    28,
        plotName:  'simulation data',
        floating:  true,
        storageId: 'bufferData',
        onVisibilityChange: (vis) => { if (vis) refreshSlice(); },
        onBuildToolbar: (container) => {
            // Optional buffer selector (hidden for single-buffer PDEs like Gray-Scott / Ginzburg-Landau)
            bufSelectEl = document.createElement('select');
            bufSelectEl.className = 'dataplot-select';
            bufSelectEl.title = 'Simulation buffer to slice';
            bufSelectEl.style.display = 'none';
            bufSelectEl.addEventListener('change', () => {
                bufferName = bufSelectEl.value || '';
                updateLegend();
                refreshSlice();
            });

            // Slice Y slider
            const sliceWrap = document.createElement('label');
            sliceWrap.style.display = 'inline-flex';
            sliceWrap.style.alignItems = 'center';
            sliceWrap.style.gap = '4px';
            sliceWrap.title = 'Vertical row Y sampled from the simulation buffer (0 = bottom, 1 = top)';

            const lbl = document.createElement('span');
            lbl.textContent = 'Y';
            lbl.style.fontWeight = '600';

            const slider = document.createElement('input');
            slider.type = 'range';
            slider.className = 'dataplot-range';
            slider.min = '0';
            slider.max = '1';
            slider.step = '0.01';
            slider.value = String(sliceY);

            sliceValEl = document.createElement('span');
            sliceValEl.className = 'dataplot-readout';
            sliceValEl.textContent = sliceY.toFixed(2);

            slider.addEventListener('input', () => {
                sliceY = parseFloat(slider.value);
                sliceValEl.textContent = sliceY.toFixed(2);
                refreshSlice();
            });
            sliceWrap.append(lbl, slider, sliceValEl);

            // Mode toggle (U, V vs |ψ|, arg)
            const modeWrap = document.createElement('span');
            modeWrap.style.display = 'inline-flex';
            modeWrap.style.gap = '2px';

            modeRawBtn = document.createElement('button');
            modeRawBtn.type = 'button';
            modeRawBtn.className = 'dataplot-btn dataplot-btn--active';
            modeRawBtn.textContent = 'U, V';
            modeRawBtn.title = 'Plot raw channels (U, V or Re, Im)';
            modeRawBtn.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') e.preventDefault(); });
            modeRawBtn.addEventListener('click', () => {
                if (plotType === 0) return;
                plotType = 0;
                updateLegend();
                refreshSlice();
            });

            modePolBtn = document.createElement('button');
            modePolBtn.type = 'button';
            modePolBtn.className = 'dataplot-btn';
            modePolBtn.textContent = '|\u03C8|, arg';
            modePolBtn.title = 'Plot complex modulus |\u03C8| and phase arg(\u03C8)/\u03C0';
            modePolBtn.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') e.preventDefault(); });
            modePolBtn.addEventListener('click', () => {
                if (plotType === 1) return;
                plotType = 1;
                updateLegend();
                refreshSlice();
            });
            modeWrap.append(modeRawBtn, modePolBtn);

            // Color-coded channel legend with live min/max
            const legend = document.createElement('span');
            legend.className = 'dataplot-legend';

            const itemA = document.createElement('span');
            itemA.className = 'dataplot-legend__item';
            const dotA = document.createElement('span');
            dotA.className = 'dataplot-legend__dot';
            dotA.style.background = '#e11d48';
            legendAEl = document.createElement('span');
            itemA.append(dotA, legendAEl);

            const itemB = document.createElement('span');
            itemB.className = 'dataplot-legend__item';
            const dotB = document.createElement('span');
            dotB.className = 'dataplot-legend__dot';
            dotB.style.background = '#16a34a';
            legendBEl = document.createElement('span');
            itemB.append(dotB, legendBEl);

            legend.append(itemA, itemB);
            container.append(bufSelectEl, sliceWrap, modeWrap, legend);
            syncBufferSelector();
            updateLegend();
        },
    });

    // a document of another pattern saved with these params loads as ever, the values left out
    host.addParams('', 'misc', () => ParamGroup({
        name:   'misc',
        params: {
            dataPlot: ParamObj({ name: 'plot', obj: plot }),
        },
    }), { after: 'visualization' });

    host.addEventListener('start', () => {
        syncBufferSelector();
        updateLegend();
    });

    host.addEventListener('frameRendered', () => {
        if (!plot.isVisible()) return;
        syncBufferSelector();
        refreshSlice();
    });

    function sampleSlice(dataSliceY, mode) {
        const glCtx = host.getGLContext ? host.getGLContext() : null;
        if (!glCtx || !glCtx.gl) return null;
        const gl = glCtx.gl;
        const pattern = safeGetPattern();
        if (!pattern || !pattern.getPatternData) return null;
        const pdata = pattern.getPatternData({ patternTransConfig: host.patternBox?.getConfig?.() });
        const spec = (bufferName && pdata?.getField) ? pdata.getField(bufferName) : null;
        const buffer = (spec && spec.buffer)
            || (bufferName && pdata && typeof pdata.getComponentBuffer === 'function'
                ? pdata.getComponentBuffer(bufferName)
                : null)
            || (pdata && pdata.getMainBuffer ? pdata.getMainBuffer() : null);
        if (!buffer || !buffer.read) return null;

        gl.bindFramebuffer(gl.FRAMEBUFFER, buffer.read.fbo);
        const y = Math.max(0, Math.min(buffer.height - 1, Math.round(dataSliceY * (buffer.height - 1))));
        const data = readPixelsFromBuffer(gl, gl.COLOR_ATTACHMENT0, 0, y, buffer.width, 1);
        const chA = (spec && Array.isArray(spec.channels) && spec.channels.length > 0) ? spec.channels[0] : 0;
        const chB = (spec && Array.isArray(spec.channels) && spec.channels.length > 1) ? spec.channels[1] : (chA === 0 ? 1 : chA);
        return extractSliceCurves(data, mode, chA, chB);
    }

    return { plot, refreshSlice };
}

export const DataPlotPanel = { create, extractSliceCurves };
