/**
 * PipelinePanel.js
 *
 * Shared Simulation inspector panel for PipelineManager-based SymSim apps
 * (Gray-Scott, Ginzburg-Landau, and future PDE / cellular-automata pipelines)
 * in StudioUI and WorkspaceUI.
 *
 * Layout:
 *   1. Top transport & quick-action bar (.studio-panel-bar):
 *      - Play / Pause (live-synced with host 'runChanged')
 *      - Step, Restart (initialize)
 *      - Phase Diagram toggle, 1D Slice Plot toggle, Colormap Editor…
 *   2. Visual worker pipeline list (uilib LayerList, top-to-bottom execution order):
 *      - Eye toggle, inline double-click rename, worker kind subtitle, drag-reorder,
 *        + / Duplicate / Delete / Up / Down / Rename buttons, and whole-pipeline eye switch.
 *   3. Selected worker inspector (uilib ParamPanel) + Pipeline & Pattern Box settings
 *      (grid size, passes/frame, collapsible Pattern Box folder with Reset commands).
 */

import {
    DatGUI,
    createParamUI,
    createLayerList,
    createParamPanel,
    ParamUiFolder,
    ParamUiRow,
    optimizeGridPose,
    analyzeGridPose,
    posesMatch,
    poseToPattern,
    formatGridStats,
    resolveMetricParams,
    evalConformalMetric,
    METRIC_KIND_KLEINIAN,
} from '../modules.js';

// Row fields already rendered by LayerList rows (omitted from worker detail ParamPanel)
const ROW_KEYS = ['id', 'enabled'];

const HEADER = 'pipeline start';
const FOOTER = 'pipeline end';

// Whole-pipeline switch (theme-aware using currentColor / --text-muted)
const EYE_STROKE = 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"';
const WHOLE_TOGGLE = {
    on:       `<svg viewBox="0 0 24 24"><path d="M2 12 C6 5 18 5 22 12 C18 19 6 19 2 12 Z" ${EYE_STROKE}/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>`,
    off:      `<svg viewBox="0 0 24 24"><path d="M2 12 C6 5 18 5 22 12 C18 19 6 19 2 12 Z" fill="none" stroke="var(--text-muted, #a0a0a0)" stroke-width="1.5"/><path d="M4 20 L20 4" ${EYE_STROKE}/></svg>`,
    titleOn:  'Pipeline is enabled (click to pause all pipeline passes)',
    titleOff: 'Pipeline is disabled (click to enable pipeline passes)',
};

/** Bottom-first LayerList index i of n -> top-first pipeline execution index. */
export function pipelineListIndex(n, i) {
    return n - 1 - i;
}

/** Build bottom-first LayerList nodes from PipelineManager workers. */
export function pipelineNodes(pattern, keyOf, selected) {
    const kinds = pattern.getWorkerKinds ? pattern.getWorkerKinds() : [];
    const pipeParams = pattern.getParams ? pattern.getParams() : null;
    const whole = pipeParams && pipeParams.enabled ? !!pipeParams.enabled.getValue() : true;
    const workers = pattern.getWorkers ? pattern.getWorkers() : [];
    const nodes = workers.map(w => {
        const cls = w.getClassName ? w.getClassName() : '';
        const k = kinds.find(x => x.name === cls);
        const label = k ? k.label : cls;
        const name = w.getId ? w.getId() : (w.getName ? w.getName() : cls || 'worker');
        const kind = (label && label.toLowerCase() !== name.toLowerCase()) ? label : '';
        return {
            id:      keyOf(w),
            name,
            kind,
            visible: w.enabled !== false,
            active:  keyOf(w) === selected,
            ...(whole ? {} : { dimmed: true }),
        };
    });
    return nodes.reverse();
}

function findPresetsPlot(pattern) {
    if (!pattern || !pattern.getWorkers) return null;
    for (const w of pattern.getWorkers()) {
        if (w && typeof w.getPresetsPlot === 'function') {
            const plot = w.getPresetsPlot();
            if (plot) return plot;
        }
    }
    return null;
}

function findSlicePlot(host) {
    try {
        const misc = host.getParams ? host.getParams().misc : null;
        return misc && misc.dataPlot && misc.dataPlot.getObj ? misc.dataPlot.getObj() : null;
    } catch (_) {
        return null;
    }
}

function isLayerEnabled(layer) {
    if (!layer) return false;
    if (typeof layer.isEnabled === 'function') return !!layer.isEnabled();
    const p = layer.getParams ? layer.getParams().enabled : null;
    return p && p.getValue ? !!p.getValue() : true;
}

function findColormapLayer(host) {
    const vis = host.getVisualization ? host.getVisualization() : null;
    const layers = vis && vis.getLayers ? vis.getLayers() : [];
    const cmLayers = layers.filter(l => l && typeof l.openColormapEditor === 'function');
    return cmLayers.find(isLayerEnabled) || cmLayers[0] || null;
}

/** Pick the primary PDE simulation worker as initial selection when opening the tab. */
function pickDefaultWorker(workers) {
    if (!workers.length) return null;
    const withPlot = workers.find(w => w && typeof w.getPresetsPlot === 'function');
    if (withPlot) return withPlot;
    const simLike = workers.find(w => {
        const cls = w && w.getClassName ? w.getClassName() : '';
        return /Worker$/i.test(cls) && !/Symmetrization|Mask|Initializer/i.test(cls);
    });
    return simLike || workers[0];
}

function buildPipelineSettingsParams(pipeParams) {
    if (!pipeParams) return {};
    const out = {};
    const folder = ParamUiFolder({ name: 'pipeline', open: true });
    let hasAny = false;
    if (pipeParams.gridSize) {
        out._pipeFolder = folder;
        out.gridSize = folder.contain(pipeParams.gridSize);
        hasAny = true;
    }
    if (pipeParams.stepsPerFrame) {
        if (!hasAny) out._pipeFolder = folder;
        out.stepsPerFrame = folder.contain(pipeParams.stepsPerFrame);
        hasAny = true;
    }
    if (pipeParams.saveSimData) {
        if (!hasAny) out._pipeFolder = folder;
        out.saveSimData = folder.contain(pipeParams.saveSimData);
        hasAny = true;
    }
    return hasAny ? out : {};
}

const RESET_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>' +
    '</svg>';

function findMetricMode(pattern) {
    if (!pattern || typeof pattern.getWorkers !== 'function') return 'auto';
    for (const w of pattern.getWorkers()) {
        if (!w || w.enabled === false) continue;
        const p = typeof w.getParams === 'function' ? w.getParams() : null;
        if (!p) continue;
        if (p.metric && typeof p.metric.getValue === 'function') {
            const m = String(p.metric.getValue() || 'auto');
            return m === 'legacy' ? 'auto' : m;
        }
    }
    return 'auto';
}

function readPoseFromParam(ptParam) {
    if (!ptParam) return {};
    return {
        centerX: ptParam.centerX?.getValue?.() ?? 0,
        centerY: ptParam.centerY?.getValue?.() ?? 0,
        scale:   ptParam.scale?.getValue?.()   ?? 1,
        angle:   ptParam.angle?.getValue?.()   ?? 0,
        bendX:   ptParam.bendX?.getValue?.()   ?? 0,
        bendY:   ptParam.bendY?.getValue?.()   ?? 0,
    };
}

/**
 * Wrap SymRenderer's patternTransform ParamGroup inside a compact closed
 * "pattern box" folder with inline reset buttons, Auto-fit Möbius grid
 * optimization, and live conformal distortion diagnostics (kappa, stiffness, fill).
 */
function buildPatternBoxParams(ptParam, host, pattern) {
    if (!ptParam) return { params: {}, updateGridStats: () => {} };
    const resetBox = () => {
        ptParam.centerX?.setValue(0);
        ptParam.centerY?.setValue(0);
        ptParam.scale?.setValue(1);
        ptParam.angle?.setValue(0);
        ptParam.pivotX?.setValue(0);
        ptParam.pivotY?.setValue(0);
        ptParam.bendX?.setValue(0);
        ptParam.bendY?.setValue(0);
    };
    const resetCenter = () => {
        ptParam.centerX?.setValue(0);
        ptParam.centerY?.setValue(0);
    };
    const resetScaleAngle = () => {
        ptParam.scale?.setValue(1);
        ptParam.angle?.setValue(0);
    };
    const resetBend = () => {
        ptParam.bendX?.setValue(0);
        ptParam.bendY?.setValue(0);
    };
    const resetPivot = () => {
        ptParam.pivotX?.setValue(0);
        ptParam.pivotY?.setValue(0);
    };

    const groupIds = new WeakMap();
    let nextGroupId = 1;
    let lastStatsKey = '';
    let statsEl = null;

    const updateGridStats = (force = false, overrideTitle = null) => {
        if (!statsEl) return;
        const worldGroup = host && typeof host.getGroup === 'function' ? host.getGroup() : null;
        if (!worldGroup) {
            if (lastStatsKey !== 'none' || force) {
                lastStatsKey = 'none';
                statsEl.textContent = 'no group';
                statsEl.title = 'Load a symmetry group to compute grid metric diagnostics';
            }
            return;
        }
        let gid = groupIds.get(worldGroup);
        if (!gid) { gid = nextGroupId++; groupIds.set(worldGroup, gid); }
        const pose = readPoseFromParam(ptParam);
        const metricMode = findMetricMode(pattern);
        const gridSize = (pattern && typeof pattern.getGridSize === 'function') ? pattern.getGridSize() : null;
        const key = `${gid}|${metricMode}|${gridSize ?? ''}|${pose.centerX.toFixed(4)},${pose.centerY.toFixed(4)},${pose.scale.toFixed(4)},${pose.angle.toFixed(2)},${pose.bendX.toFixed(4)},${pose.bendY.toFixed(4)}`;
        if (!force && key === lastStatsKey) return;
        lastStatsKey = key;
        const stats = analyzeGridPose({ worldGroup, pose, metricMode, gridSize });
        statsEl.textContent = formatGridStats(stats);
        if (overrideTitle) {
            statsEl.title = overrideTitle;
        } else {
            const kStr = Number.isFinite(stats.kappa) ? stats.kappa.toFixed(3) : '\u221E';
            const sStr = Number.isFinite(stats.stiffness) ? stats.stiffness.toFixed(2) : '\u221E';
            statsEl.title = `Grid metric (${stats.metricKind}): \u03BA = max(\u03BC)/min(\u03BC) = ${kStr}, stiffness \u03BA\u00B2 = ${sStr}\u00D7, fill = ${Math.round(stats.fillFactor * 100)}%`;
        }
    };

    const autoFitGrid = () => {
        const worldGroup = host && typeof host.getGroup === 'function' ? host.getGroup() : null;
        if (!worldGroup) return;
        const oldPose = readPoseFromParam(ptParam);
        const oldSize = (pattern && typeof pattern.getGridSize === 'function') ? pattern.getGridSize() : 512;
        const gridSizes = (pattern && typeof pattern.getGridSizes === 'function') ? pattern.getGridSizes() : [64, 128, 256, 512, 1024, 2048];
        const oldGroup = (pattern && typeof pattern.getGroup === 'function') ? pattern.getGroup() : null;
        const metricMode = findMetricMode(pattern);
        const res = optimizeGridPose({ worldGroup, metricMode, oldPose, gridSize: oldSize, gridSizes, minAutoSize: 128 });
        if (!res || !res.pose) return;

        const { pose, stats, unbentStats, oldStats, resolution } = res;
        const newSize = resolution ? resolution.newSize : oldSize;
        const workers = (pattern && typeof pattern.getWorkers === 'function') ? pattern.getWorkers() : [];
        const hasLegacy = workers.some(w => w?.getParams?.()?.metric?.getValue?.() === 'legacy');

        if (posesMatch(oldPose, pose) && newSize === oldSize && !hasLegacy) {
            updateGridStats(true, `Already optimal (${stats.metricKind}): ${newSize}\u00B2, \u03BA=${Number.isFinite(stats.kappa) ? stats.kappa.toFixed(2) : '\u221E'}, fill ${Math.round(stats.fillFactor * 100)}%`);
            return;
        }

        // Resample the live simulation buffer(s) from oldPose (oldSize) -> pose (newSize)
        // BEFORE updating patternTransform so oldGroup still reflects oldPose.
        let resampled = false;
        if (pattern && typeof pattern.resampleToPose === 'function') {
            resampled = !!pattern.resampleToPose({
                oldPose,
                newPose: pose,
                newSize,
                oldGroup,
                recordUndo: true,
                label: 'grid auto-fit',
            });
        }

        // Preserve physical diffusion length (2 * sqrt(D) * scale / N) when switching
        // grid resolution (or legacy unbent H-metric -> conformal orbifold metric) in
        // Gray-Scott / Ginzburg-Landau, and keep explicit Gray-Scott dt CFL-safe.
        const sizeRatio = (oldSize > 0 && newSize > 0) ? (newSize / oldSize) : 1;
        let dtNote = '';
        for (const w of workers) {
            const wp = w && typeof w.getParams === 'function' ? w.getParams() : null;
            if (!wp) continue;
            const cls = w.getClassName ? String(w.getClassName()) : '';
            const isGS = /GrayScott/i.test(cls);
            const isGL = /GinzburgLandau/i.test(cls);
            const wasLegacy = wp.metric?.getValue?.() === 'legacy';
            if (wasLegacy && wp.metric?.setValue) {
                wp.metric.setValue('auto');
            }
            if ((isGS || isGL) && (Math.abs(sizeRatio - 1) > 1e-6 || wasLegacy)) {
                const useH = !!(wp.useHMetric?.getValue?.());
                const mMode = wp.metric?.getValue?.() ?? 'auto';
                if (useH || mMode !== 'euclidean') {
                    const useHScale = isGS && mMode === 'auto' && wp.HMetricScale;
                    const scaleParam = useHScale ? wp.HMetricScale : wp.metricScale;
                    if (scaleParam && typeof scaleParam.getValue === 'function' && typeof scaleParam.setValue === 'function') {
                        const oldScale = Number(scaleParam.getValue()) || 1;
                        let newScaleRaw = oldScale * sizeRatio;
                        if (wasLegacy && isGS && oldStats && oldStats.muMin > 0 && oldStats.muMax > 0) {
                            const oldH = Number(wp.HMetricScale?.getValue?.()) || 1;
                            // Legacy shader uses mu_legacy = max(0, 1 - |oldH * p|^2) with NO outer oldH factor;
                            // orbifold shader uses newScale * mu_orb_new. Match physical diffusion length at the
                            // new FD center directly: newScale = (newSize / oldSize) * (muLegacy / muOrbOld).
                            const pCenter = poseToPattern(oldPose, [pose.centerX, pose.centerY]);
                            const pOk = pCenter && Number.isFinite(pCenter[0]) && Number.isFinite(pCenter[1]);
                            const r2 = pOk ? (oldH * oldH * (pCenter[0] * pCenter[0] + pCenter[1] * pCenter[1])) : 0;
                            const muLegacy = Math.max(0.05, 1.0 - r2);
                            let muOrb = Math.sqrt(oldStats.muMin * oldStats.muMax);
                            if (pOk && oldGroup) {
                                const oldMp = resolveMetricParams(oldGroup, 'auto', 1.0);
                                if (oldMp.kind !== METRIC_KIND_KLEINIAN) {
                                    const evalOld = evalConformalMetric(oldMp, pCenter);
                                    if (evalOld && evalOld.mu > 1e-4 && Number.isFinite(evalOld.mu)) {
                                        muOrb = evalOld.mu;
                                    }
                                }
                            }
                            if (muOrb > 1e-4) {
                                newScaleRaw = sizeRatio * (muLegacy / muOrb);
                            }
                        }
                        const newScale = Math.max(0.01, Math.min(10, newScaleRaw));
                        scaleParam.setValue(newScale);
                        if (isGS && wp.deltaT && stats.muMax > 0) {
                            const dt = Number(wp.deltaT.getValue()) || 0;
                            const dMax = Math.max(Number(wp.DiffR?.getValue?.()) || 0, Number(wp.DiffG?.getValue?.()) || 0);
                            const eigMax = wp.useLaplas9?.getValue?.() ? 6.4 : 8.0;
                            const muMaxEff = stats.muMax * newScale;
                            if (dt > 0 && dMax > 0 && muMaxEff > 0) {
                                const dtSafe = (0.95 * 1.85) / (muMaxEff * muMaxEff * dMax * eigMax);
                                if (dt > dtSafe) {
                                    const clamped = Math.max(0.001, Math.floor(dtSafe * 1000) / 1000);
                                    wp.deltaT.setValue(clamped);
                                    let stepsNote = '';
                                    if (wp.stepsCount && typeof wp.stepsCount.getValue === 'function' && typeof wp.stepsCount.setValue === 'function') {
                                        const oldSteps = Math.max(1, Math.round(Number(wp.stepsCount.getValue()) || 1));
                                        const totalSteps = Math.max(1, Math.min(10000, Math.round(oldSteps * (dt / clamped))));
                                        const spfParam = pattern?.getParams?.()?.stepsPerFrame;
                                        const oldPasses = (spfParam && typeof spfParam.getValue === 'function')
                                            ? Math.round(Number(spfParam.getValue()) || 0) : 0;
                                        const MAX_AUTO_STEPS_PER_PASS = 64;
                                        if (totalSteps > MAX_AUTO_STEPS_PER_PASS && oldPasses >= 1 && typeof spfParam.setValue === 'function') {
                                            const splitFactor = Math.ceil(totalSteps / MAX_AUTO_STEPS_PER_PASS);
                                            const nextPasses = Math.min(10000, oldPasses * splitFactor);
                                            const nextSteps = Math.max(1, Math.round(totalSteps / splitFactor));
                                            if (nextSteps !== oldSteps) wp.stepsCount.setValue(nextSteps);
                                            if (nextPasses !== oldPasses) spfParam.setValue(nextPasses);
                                            stepsNote = `, steps ${oldSteps}\u2192${nextSteps}\u00D7${nextPasses}`;
                                        } else if (totalSteps !== oldSteps) {
                                            wp.stepsCount.setValue(totalSteps);
                                            stepsNote = `, steps ${oldSteps}\u2192${totalSteps}`;
                                        }
                                    }
                                    dtNote = `, dt ${dt.toFixed(2)}\u2192${clamped.toFixed(3)}${stepsNote}`;
                                }
                            }
                        }
                    }
                }
            }
        }

        if (typeof ptParam.setValue === 'function') {
            ptParam.setValue(pose, false);
        } else {
            ptParam.centerX?.setValue(pose.centerX);
            ptParam.centerY?.setValue(pose.centerY);
            ptParam.scale?.setValue(pose.scale);
            ptParam.angle?.setValue(pose.angle);
            ptParam.bendX?.setValue(pose.bendX);
            ptParam.bendY?.setValue(pose.bendY);
        }

        const kOld = oldStats && Number.isFinite(oldStats.kappa) ? oldStats.kappa.toFixed(2)
                   : (unbentStats && Number.isFinite(unbentStats.kappa) ? unbentStats.kappa.toFixed(2) : '\u221E');
        const kNew = Number.isFinite(stats.kappa) ? stats.kappa.toFixed(2) : '\u221E';
        const fOld = oldStats ? `${Math.round(oldStats.fillFactor * 100)}%` : null;
        const fNew = `${Math.round(stats.fillFactor * 100)}%`;
        const sizePart = (oldSize !== newSize) ? `${oldSize}\u00B2\u2192${newSize}\u00B2` : `${newSize}\u00B2`;
        const effPart = resolution
            ? `, ${resolution.precisionGain >= 1 ? `${resolution.precisionGain.toFixed(1)}\u00D7 finer` : `${(1 / resolution.precisionGain).toFixed(2)}\u00D7 coarser`}, ${resolution.totalSpeedup.toFixed(1)}\u00D7 eff`
            : '';
        const fillPart = fOld ? `fill ${fOld}\u2192${fNew}` : `fill ${fNew}`;
        const copyPart = resampled ? ', resampled' : '';
        const msg = `Auto-fitted (${stats.metricKind}): ${sizePart}, \u03BA ${kOld}\u2192${kNew}, ${fillPart}${effPart}${dtNote}${copyPart}`;
        updateGridStats(true, msg);
    };

    const folder = ParamUiFolder({ name: 'pattern box', open: false });
    const out = { _patternBoxFolder: folder };

    const modeRow = ParamUiRow({
        name: 'box',
        labelWidth: '4em',
        action: {
            label:   'Reset',
            title:   'Reset center, scale, angle, pivot, and bend',
            onClick: resetBox,
        },
    });
    out._patternBoxModeRow = folder.contain(modeRow);
    if (ptParam.geometric) {
        out.geometric = folder.contain(modeRow.contain(ptParam.geometric, {
            label:   'in geometry',
            tooltip: 'Move pattern box in the symmetry group geometry',
        }));
    }

    const gridRow = ParamUiRow({
        name: 'grid',
        labelWidth: '4em',
        tooltip: 'Optimal M\u00F6bius grid bending and conformal distortion diagnostics (\u03BA = max \u03BC / min \u03BC)',
        action: {
            label:   'Auto-fit',
            title:   'Optimize M\u00F6bius bend, box framing, and grid resolution, then resample the simulation buffer onto the new grid',
            onClick: autoFitGrid,
        },
    });
    out._patternBoxGridRow = folder.contain(gridRow);
    const statsParam = {
        serializable: false,
        createUI(gui) {
            const holder = { text: '' };
            const ctrl = gui.add(holder, 'text');
            statsEl = document.createElement('span');
            statsEl.className = 'pipeline-grid-stats';
            statsEl.style.fontSize = '10px';
            statsEl.style.color = 'var(--text-muted, #a0a0a0)';
            statsEl.style.whiteSpace = 'nowrap';
            statsEl.style.overflow = 'hidden';
            statsEl.style.textOverflow = 'ellipsis';
            statsEl.style.flex = '1 1 auto';
            statsEl.style.minWidth = '0';
            statsEl.style.padding = '0 4px';
            if (ctrl?.domElement) {
                ctrl.domElement.textContent = '';
                ctrl.domElement.style.display = 'flex';
                ctrl.domElement.style.alignItems = 'center';
                ctrl.domElement.style.flex = '1 1 auto';
                ctrl.domElement.style.minWidth = '0';
                ctrl.domElement.appendChild(statsEl);
            } else if (ctrl?.__li) {
                ctrl.__li.textContent = '';
                ctrl.__li.appendChild(statsEl);
            }
            updateGridStats(true);
        },
    };
    out._patternBoxGridStats = folder.contain(gridRow.contain(statsParam));

    if (ptParam.centerX || ptParam.centerY) {
        const centerRow = ParamUiRow({
            name: 'center',
            labelWidth: '4em',
            tooltip: 'Pattern box center (X, Y)',
            action: {
                icon:    RESET_ICON,
                title:   'Reset center to (0, 0)',
                onClick: resetCenter,
            },
        });
        out._patternBoxCenterRow = folder.contain(centerRow);
        if (ptParam.centerX) out.centerX = folder.contain(centerRow.contain(ptParam.centerX, { tooltip: 'Center X' }));
        if (ptParam.centerY) out.centerY = folder.contain(centerRow.contain(ptParam.centerY, { tooltip: 'Center Y' }));
    }

    if (ptParam.scale || ptParam.angle) {
        const scaleRow = ParamUiRow({
            name: 'scale/\u00B0',
            labelWidth: '4em',
            tooltip: 'Pattern box scale and rotation angle (degrees)',
            action: {
                icon:    RESET_ICON,
                title:   'Reset scale to 1 and angle to 0',
                onClick: resetScaleAngle,
            },
        });
        out._patternBoxScaleRow = folder.contain(scaleRow);
        if (ptParam.scale) out.scale = folder.contain(scaleRow.contain(ptParam.scale, { tooltip: 'Scale' }));
        if (ptParam.angle) out.angle = folder.contain(scaleRow.contain(ptParam.angle, { tooltip: 'Angle (degrees)' }));
    }

    if (ptParam.pivotX || ptParam.pivotY) {
        const pivotRow = ParamUiRow({
            name: 'pivot',
            labelWidth: '4em',
            tooltip: 'Pivot (X, Y) for rotation and scaling',
            action: {
                icon:    RESET_ICON,
                title:   'Reset pivot to (0, 0)',
                onClick: resetPivot,
            },
        });
        out._patternBoxPivotRow = folder.contain(pivotRow);
        if (ptParam.pivotX) out.pivotX = folder.contain(pivotRow.contain(ptParam.pivotX, { tooltip: 'Pivot X' }));
        if (ptParam.pivotY) out.pivotY = folder.contain(pivotRow.contain(ptParam.pivotY, { tooltip: 'Pivot Y' }));
    }

    if (ptParam.bendX || ptParam.bendY) {
        const bendRow = ParamUiRow({
            name: 'bend',
            labelWidth: '4em',
            tooltip: 'M\u00F6bius bend (X, Y)',
            action: {
                icon:    RESET_ICON,
                title:   'Clear M\u00F6bius bend (bend X, bend Y)',
                onClick: resetBend,
            },
        });
        out._patternBoxBendRow = folder.contain(bendRow);
        if (ptParam.bendX) out.bendX = folder.contain(bendRow.contain(ptParam.bendX, { tooltip: 'Bend X' }));
        if (ptParam.bendY) out.bendY = folder.contain(bendRow.contain(ptParam.bendY, { tooltip: 'Bend Y' }));
    }

    return { params: out, updateGridStats };
}

/**
 * Create the docked/floating Simulation Pipeline inspector panel.
 *
 * @param {object} host
 * @param {object} [opt]
 * @param {string} [opt.id='simulation']
 * @param {string} [opt.label='Simulation']
 * @param {string} [opt.title]
 * @param {string} [opt.diagramLabel='Phase Map']
 * @param {string} [opt.diagramTitle]
 */
export function createPipelinePanel(host, opt = {}) {
    const pattern  = host.getPattern();
    const patParam = host.getParams ? host.getParams().pattern : null;
    const pipeParams = pattern && pattern.getParams ? pattern.getParams() : null;

    const panelId      = opt.id    || 'simulation';
    const panelLabel   = opt.label || 'Simulation';
    const panelTitle   = opt.title || 'Simulation pipeline, PDE parameters, phase map, and colormap tools';
    const diagramLabel = opt.diagramLabel || 'Phase Map';
    const diagramTitle = opt.diagramTitle || 'Show or hide the interactive parameter phase diagram';

    // ── Stable keys & selection state ────────────────────────────────────────

    const mKeys = new WeakMap();
    let mNextKey = 1;
    const keyOf = (w) => {
        let k = mKeys.get(w);
        if (!k) { k = 'w' + (mNextKey++); mKeys.set(w, k); }
        return k;
    };

    let mSelected   = null;
    let mSelectedId = null;
    let mKnown      = new Set();
    let mPending    = false;

    const workers = () => (pattern && pattern.getWorkers ? pattern.getWorkers() : []);
    const workersParam = () => (pipeParams ? pipeParams.workers : null);
    const workerKinds  = () => (pattern && pattern.getWorkerKinds ? pattern.getWorkerKinds() : []);

    function kindLabel(w) {
        const cls = w.getClassName ? w.getClassName() : '';
        const k = workerKinds().find(x => x.name === cls);
        return k ? k.label : cls;
    }

    function find(key) {
        if (!key) return null;
        const all = workers();
        const index = all.findIndex(w => keyOf(w) === key);
        return index < 0 ? null : { worker: all[index], index };
    }

    function settingsParams(worker) {
        if (typeof worker.setOnDiagramToggle === 'function') {
            worker.setOnDiagramToggle(() => syncBarButtons());
        }
        if (typeof worker.setOnInitializeNow === 'function') {
            worker.setOnInitializeNow(() => host.initSimulation());
        }
        const raw = worker.getPanelParams ? worker.getPanelParams() : (worker.getParams ? worker.getParams() : {});
        const out = {};
        for (const key of Object.keys(raw)) {
            if (!ROW_KEYS.includes(key)) out[key] = raw[key];
        }
        return out;
    }

    // ── Top transport & quick-action bar ─────────────────────────────────────

    const bar = document.createElement('div');
    bar.className = 'studio-panel-bar';
    bar.style.flex = '0 0 auto';

    const makeBtn = (label, title, className, onClick) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = className || 'studio-panel-btn';
        btn.textContent = label;
        btn.title = title;
        btn.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') e.preventDefault(); });
        btn.addEventListener('click', onClick);
        return btn;
    };

    const runBtn = makeBtn(
        '\u25B6 Run',
        'Run or pause the simulation (P)',
        'studio-panel-btn studio-panel-btn--primary',
        () => host.toggleRun(),
    );
    bar.appendChild(runBtn);

    let stepBtn = null;
    if (pattern && typeof pattern.singleStep === 'function') {
        stepBtn = makeBtn(
            'Step',
            'Advance the PDE simulation by one pass (.)',
            'studio-panel-btn',
            () => { pattern.singleStep(); host.scheduleRepaint(); },
        );
        bar.appendChild(stepBtn);
    }

    bar.appendChild(makeBtn(
        'Restart',
        'Initialize the simulation buffer (Shift+R)',
        'studio-panel-btn',
        () => host.restart(),
    ));

    const diagramBtn = makeBtn(
        diagramLabel,
        diagramTitle,
        'studio-panel-btn',
        () => {
            const plot = findPresetsPlot(pattern);
            if (!plot) return;
            plot.setVisible(!plot.isVisible());
            syncBarButtons();
        },
    );
    bar.appendChild(diagramBtn);

    const sliceBtn = makeBtn(
        'Slice Plot',
        'Show or hide the 1D buffer slice plot (u, v channels)',
        'studio-panel-btn',
        () => {
            const plot = findSlicePlot(host);
            if (!plot) return;
            plot.setVisible(!plot.isVisible());
            syncBarButtons();
        },
    );
    bar.appendChild(sliceBtn);

    const cmBtn = makeBtn(
        'Colormap\u2026',
        'Open the visual Colormap Editor for the active colormap layer',
        'studio-panel-btn',
        () => {
            const cm = findColormapLayer(host);
            if (cm) cm.openColormapEditor();
        },
    );
    bar.appendChild(cmBtn);

    // Optional simulation-specific quick-action buttons (e.g. Random Splats, Clear Dye/Vel)
    const quickBar = document.createElement('span');
    quickBar.style.display = 'contents';
    bar.appendChild(quickBar);
    let lastQuickKey = '';

    function syncQuickActions() {
        const actions = (pattern && typeof pattern.getQuickActions === 'function')
            ? (pattern.getQuickActions() || [])
            : [];
        const key = actions.map(a => `${a.id || a.label}|${a.label}|${a.title || ''}|${!!a.disabled}`).join('\n');
        if (key === lastQuickKey) return;
        lastQuickKey = key;
        quickBar.textContent = '';
        for (const act of actions) {
            if (!act || !act.label || typeof act.action !== 'function') continue;
            const btn = makeBtn(act.label, act.title || act.label, 'studio-panel-btn', () => {
                act.action();
                host.scheduleRepaint?.();
            });
            if (act.disabled) btn.disabled = true;
            quickBar.appendChild(btn);
        }
    }

    function syncRunButton(running) {
        const isRun = !!running;
        runBtn.textContent = isRun ? '\u23F8 Pause' : '\u25B6 Run';
        runBtn.title = isRun ? 'Pause simulation (P)' : 'Run simulation (P)';
        runBtn.setAttribute('aria-pressed', isRun ? 'true' : 'false');
        runBtn.classList.toggle('studio-panel-btn--primary', !isRun);
        runBtn.classList.toggle('studio-panel-btn--active', isRun);
    }

    function syncBarButtons() {
        const pPlot = findPresetsPlot(pattern);
        diagramBtn.style.display = pPlot ? '' : 'none';
        diagramBtn.disabled = !pPlot;
        const pVis = !!(pPlot && pPlot.isVisible && pPlot.isVisible());
        diagramBtn.classList.toggle('studio-panel-btn--active', pVis);
        diagramBtn.setAttribute('aria-pressed', pVis ? 'true' : 'false');

        const sPlot = findSlicePlot(host);
        sliceBtn.style.display = sPlot ? '' : 'none';
        const sVis = !!(sPlot && sPlot.isVisible && sPlot.isVisible());
        sliceBtn.classList.toggle('studio-panel-btn--active', sVis);
        sliceBtn.setAttribute('aria-pressed', sVis ? 'true' : 'false');

        const cm = findColormapLayer(host);
        cmBtn.style.display = cm ? '' : 'none';
        cmBtn.disabled = !cm;

        syncQuickActions();
    }

    // ── Worker LayerList + Detail ParamPanel ─────────────────────────────────

    let mList = null;
    let mPanel = null;

    function showSettings() {
        if (!mPanel) return;
        const at = find(mSelected);
        if (!at) {
            mPanel.clear({ note: workers().length ? 'Select a worker' : 'No workers \u2014 click + to add one.' });
            return;
        }
        const w = at.worker;
        const params = settingsParams(w);
        const note = Object.keys(params).length ? '' : 'No adjustable settings';
        const title = w.getId ? w.getId() : (w.getName ? w.getName() : 'worker');
        const kLabel = kindLabel(w);
        mPanel.show(w, () => settingsParams(w), {
            title,
            kind:  (kLabel && kLabel.toLowerCase() !== title.toLowerCase()) ? kLabel : '',
            note,
        });
    }

    function select(key) {
        const at = find(key);
        if (!at) return;
        mSelected = key;
        mSelectedId = at.worker.getId ? at.worker.getId() : null;
        showSettings();
        if (mList) mList.refresh();
    }

    function keepSelection(lastIndex = -1) {
        if (find(mSelected)) return;
        const all = workers();
        let pick = mSelectedId ? all.find(w => w.getId && w.getId() === mSelectedId) : null;
        if (!pick && lastIndex >= 0 && all.length) {
            pick = all[Math.max(0, Math.min(lastIndex, all.length - 1))];
        }
        if (!pick && all.length) pick = pickDefaultWorker(all);
        mSelected = pick ? keyOf(pick) : null;
        if (pick && pick.getId) mSelectedId = pick.getId();
    }

    function syncPanels() {
        if (!mPanel) return;
        const now = new Set();
        for (const w of workers()) {
            now.add(w);
            if (!mPanel.has(w)) mPanel.prepare(w, () => settingsParams(w));
        }
        for (const old of mKnown) {
            if (!now.has(old)) mPanel.forget(old);
        }
        mKnown = now;
    }

    function onAdd(where, kind) {
        const wp = workersParam();
        if (!wp) return;
        const at = find(mSelected);
        const index = at ? (where === 'above' ? at.index : at.index + 1) : workers().length;
        const added = wp.addChild(kind || workerKinds()[0]?.name, index);
        if (added) {
            select(keyOf(added));
            host.scheduleRepaint();
        }
    }

    function onDuplicate(key) {
        const wp = workersParam();
        const at = find(key);
        if (!wp || !at) return;
        const copy = wp.duplicateChild(at.index);
        if (copy) {
            select(keyOf(copy));
            host.scheduleRepaint();
        }
    }

    function onRemove(key) {
        const wp = workersParam();
        const at = find(key);
        if (!wp || !at) return;
        wp.removeChildAt(at.index);
        mSelected = null;
        mSelectedId = null;
        keepSelection(at.index);
        refresh();
        host.scheduleRepaint();
    }

    function onRename(key, name) {
        const wp = workersParam();
        const at = find(key);
        if (!wp || !at) return null;
        const trimmed = String(name || '').trim();
        if (!trimmed) return 'Name cannot be empty';
        if (workers().some(w => w !== at.worker && w.getId && w.getId() === trimmed)) {
            return `"${trimmed}" is already used`;
        }
        if (at.worker.getId && at.worker.getId() === trimmed) return null;
        wp.setChildId(at.index, trimmed);
        mSelectedId = trimmed;
        showSettings();
        return null;
    }

    function onVisible(key, visible) {
        const at = find(key);
        if (!at) return;
        const p = at.worker.getParams ? at.worker.getParams().enabled : null;
        if (p && p.setValue) p.setValue(!!visible);
        host.scheduleRepaint();
    }

    function addItems() {
        return workerKinds().map(k => ({
            label:  k.label,
            title:  `Add ${k.label} worker after the selected row`,
            action: () => onAdd('below', k.name),
        }));
    }

    const wholeParam = () => (pipeParams ? pipeParams.enabled : null);

    mList = createLayerList({
        title:       panelLabel.toLowerCase(),
        storageId:   host.storageKey('simulation_window'),
        width:       '320px',
        height:      '540px',
        left:        'calc(100% - 340px)',
        top:         '80px',
        detail:      true,
        minLayers:   0,
        noun:        'worker',
        eyeTitles:   ['Enabled (click to disable worker)', 'Disabled (click to enable worker)'],
        header:      HEADER,
        footer:      FOOTER,
        toolToggles: wholeParam()
            ? [{ ...WHOLE_TOGGLE, get: () => !!wholeParam().getValue(), set: (v) => { wholeParam().setValue(!!v); host.scheduleRepaint(); } }]
            : [],
        getLayers:   () => pipelineNodes(pattern, keyOf, mSelected),
        onActivate:  select,
        onVisible,
        onRename,
        kinds:       workerKinds,
        addItems,
        addTitle:    'Add a worker below the selected row',
        onAdd,
        onDuplicate,
        onRemove,
        onMove:      (from, to) => {
            const wp = workersParam();
            if (!wp) return;
            const n = workers().length;
            wp.moveChildTo(pipelineListIndex(n, from), pipelineListIndex(n, to));
            host.scheduleRepaint();
        },
        layerMenu:   (key) => {
            const at = find(key);
            if (!at) return [];
            const w = at.worker;
            const items = [];
            if (typeof w.getPresetsPlot === 'function' && w.getPresetsPlot() && !w.hasInlineDiagramButton) {
                const plot = w.getPresetsPlot();
                items.push({
                    label:  plot.isVisible() ? `Hide ${diagramLabel}` : `Show ${diagramLabel}`,
                    action: () => { plot.setVisible(!plot.isVisible()); syncBarButtons(); },
                });
            }
            if (typeof w.initialize === 'function' && !w.hasInlineInitButton) {
                items.push({
                    label:  'Run Initialize Now',
                    action: () => host.initSimulation(),
                });
            }
            return items;
        },
    });

    const win = mList.window;
    // Stack the transport bar above LayerList so LayerList's split divider uses exact remaining height
    const layerListEl = win.interior.firstElementChild;
    win.interior.style.display = 'flex';
    win.interior.style.flexDirection = 'column';
    win.interior.insertBefore(bar, layerListEl);
    if (layerListEl) {
        layerListEl.style.flex = '1 1 auto';
        layerListEl.style.minHeight = '0';
        layerListEl.style.height = 'auto';
    }

    // Detail pane: active worker ParamPanel + shared Pipeline & Pattern Box folders
    const panelHost = document.createElement('div');
    mList.detail.appendChild(panelHost);
    mPanel = createParamPanel({ element: panelHost });
    const paramPanelRoot = panelHost.querySelector('.param-panel');
    if (paramPanelRoot) paramPanelRoot.style.minHeight = '0';

    // Catch nested sub-object edits (e.g. MaskWorker shapes) so they record undo & repaint
    const onDetailInput = () => {
        if (pattern && pattern.notifyUserChange) pattern.notifyUserChange();
    };
    panelHost.addEventListener('change', onDetailInput);
    panelHost.addEventListener('input', onDetailInput);

    const patternBox = buildPatternBoxParams(patParam?.patternTransform, host, pattern);
    const sharedParams = {
        ...buildPipelineSettingsParams(pipeParams),
        ...patternBox.params,
    };
    if (Object.keys(sharedParams).length > 0) {
        const sharedHost = document.createElement('div');
        mList.detail.appendChild(sharedHost);
        const sharedGui = new DatGUI({ autoPlace: false, width: Math.max(160, mList.detail.clientWidth || 280) });
        sharedGui.domElement.classList.add('gui-window-panel');
        createParamUI(sharedGui, sharedParams);
        sharedHost.appendChild(sharedGui.domElement);
        const fitShared = () => { sharedGui.width = Math.max(160, mList.detail.clientWidth || 280); };
        if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fitShared).observe(mList.detail);
    }

    // ── Live sync with PipelineManager, Undo/Redo, and Host events ───────────

    function refresh() {
        syncPanels();
        keepSelection();
        mList.refresh();
        showSettings();
        syncBarButtons();
        patternBox.updateGridStats();
    }

    function schedule() {
        if (mPending) return;
        mPending = true;
        queueMicrotask(() => {
            mPending = false;
            refresh();
        });
    }

    if (pattern && pattern.addListener) {
        pattern.addListener(schedule);
    }
    if (pattern && pattern.setOnUndoSelect) {
        pattern.setOnUndoSelect((obj) => {
            if (obj && find(keyOf(obj))) select(keyOf(obj));
            else schedule();
        });
    }

    syncRunButton(host.isRunning ? host.isRunning() : false);
    if (host.addEventListener) {
        host.addEventListener('runChanged', (e) => syncRunButton(!!e?.running));
        host.addEventListener('documentLoaded', schedule);
        host.addEventListener('frameRendered', () => {
            // Keep plot toggle buttons synced if the user closed a floating plot window via [x]
            const pPlot = findPresetsPlot(pattern);
            const pVis = !!(pPlot && pPlot.isVisible && pPlot.isVisible());
            if (diagramBtn.classList.contains('studio-panel-btn--active') !== pVis) {
                diagramBtn.classList.toggle('studio-panel-btn--active', pVis);
                diagramBtn.setAttribute('aria-pressed', pVis ? 'true' : 'false');
            }
            const sPlot = findSlicePlot(host);
            const sVis = !!(sPlot && sPlot.isVisible && sPlot.isVisible());
            if (sliceBtn.classList.contains('studio-panel-btn--active') !== sVis) {
                sliceBtn.classList.toggle('studio-panel-btn--active', sVis);
                sliceBtn.setAttribute('aria-pressed', sVis ? 'true' : 'false');
            }
            patternBox.updateGridStats();
        });
    }

    refresh();

    return {
        id:     panelId,
        label:  panelLabel,
        title:  panelTitle,
        window: win,
        refresh,
    };
}
