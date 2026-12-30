/**
 * Unit tests for dynamic pattern producers:
 *   - ComponentRef
 *   - PatternProducer / normalizeProducer / createMissingProducerStub
 *   - PatternProducerRegistry (lazy import, single-flight, error rollback, inferTypeId)
 *   - PatternManager (0..N slots, swap, dispose, pose, undo, serialization, preloading)
 *   - LayerSourceBinding & VisualizationManager cross-producer routing
 */

import assert from 'node:assert/strict';
import {
    COMPONENT_REF_SEP,
    isQualifiedRef,
    formatComponentRef,
    parseComponentRef,
    producerIdProblem,
    stripProducerPrefix,
    renameProducerInRef,
    renameComponentInRef,
    renameProducerInImageList,
    renameComponentInImageList,
    extractProducersFromImageList,
    prefixComponentTree,
    resolveComponentRef,
    normalizeProducer,
    createMissingProducerStub,
    createPatternProducerRegistry,
    createPatternManager,
    inferLayerProducerId,
    stripProducerFromImageList,
    hasCrossProducerMix,
    resolveLayerSource,
    VisualizationManager,
    UnifiedLayerFactory,
} from '../../lib/symhublib/symhublib.js';

function testComponentRef() {
    assert.equal(COMPONENT_REF_SEP, ':');
    assert.equal(isQualifiedRef('gl:z_phase'), true);
    assert.equal(isQualifiedRef('z_phase'), false);
    assert.equal(formatComponentRef('gl', 'z_phase'), 'gl:z_phase');
    assert.deepEqual(parseComponentRef('gl:a:b'), { producerId: 'gl', componentId: 'a:b' });
    assert.deepEqual(parseComponentRef('gs'), { producerId: null, componentId: 'gs' });
    assert.equal(stripProducerPrefix('gl:z_phase', 'gl'), 'z_phase');
    assert.equal(stripProducerPrefix('gs:u', 'gl'), 'gs:u');

    assert.equal(producerIdProblem('gl_1'), null);
    assert.ok(producerIdProblem(''));
    assert.ok(producerIdProblem('a b'));
    assert.ok(producerIdProblem('a+b'));
    assert.ok(producerIdProblem('a:b'));
    assert.ok(producerIdProblem('-'));

    assert.equal(renameProducerInRef('gl:z_phase', 'gl', 'gl2'), 'gl2:z_phase');
    assert.equal(renameProducerInRef('gs:u', 'gl', 'gl2'), 'gs:u');
    assert.equal(renameComponentInRef('draw:l1', 'draw', 'l1', 'bg'), 'draw:bg');
    assert.equal(renameComponentInRef('l1', 'draw', 'l1', 'bg', { layerSourceProducer: 'draw' }), 'bg');
    assert.equal(renameComponentInRef('l1', 'draw', 'l1', 'bg', { layerSourceProducer: 'gs' }), 'l1');

    assert.equal(
        renameProducerInImageList('draw:l1+draw:l2 images:i1 -', 'draw', 'd2'),
        'd2:l1+d2:l2 images:i1 -',
    );
    assert.equal(
        renameComponentInImageList('draw:l1+draw:l2 images:l1', 'draw', 'l1', 'bg'),
        'draw:bg+draw:l2 images:l1',
    );
    assert.deepEqual(extractProducersFromImageList('gl:z_phase+images:i1 gl:u'), ['gl', 'images']);
    assert.equal(hasCrossProducerMix('gl:z_phase+images:i1'), true);
    assert.equal(hasCrossProducerMix('draw:l1+draw:l2 draw:l3'), false);

    const prefixed = prefixComponentTree('draw', [
        { id: 'layer1', kind: 'layer', children: [{ id: 'shape1', kind: 'path', children: [] }] },
    ]);
    assert.equal(prefixed[0].id, 'draw:layer1');
    assert.equal(prefixed[0].label, 'layer1');
    assert.equal(prefixed[0].children[0].id, 'draw:shape1');
    assert.equal(prefixed[0].children[0].label, 'shape1');

    console.log('  ComponentRef: OK');
}

function makeFakeProducer(typeId, opts = {}) {
    const listeners = new Map();
    let disposed = 0;
    let steps = 0;
    let group = null;
    let running = true;
    let params = { val: opts.val ?? 1 };
    const mainBuf = { id: `${typeId}_buf`, read: { tex: `${typeId}_tex` }, write: {}, width: 64, height: 64 };
    const fields = opts.fields || [{ id: opts.mainField || 'main', label: opts.mainField || 'main', kind: 'scalar', buffer: mainBuf }];
    const tree = opts.tree || fields.map(f => ({ id: f.id, kind: 'buffer', children: [] }));
    const inst = {
        typeId,
        getName: () => typeId,
        getClassName: () => opts.className || typeId,
        getLabel: () => opts.label || typeId,
        init: () => {},
        dispose: () => { disposed++; },
        getDisposed: () => disposed,
        setGroup: (g) => { group = g; },
        getGroup: () => group,
        setGroupTables: () => {},
        onPresentationChanged: () => {},
        getParams: () => ({
            val: {
                getValue: () => params.val,
                setValue: (v) => { params.val = v; },
            },
        }),
        setParamsMap: (v) => { if (v && 'val' in v) params.val = v.val; },
        getPatternData: () => ({
            getMainBuffer: () => mainBuf,
            getComponentBuffer: (name) => fields.find(f => f.id === name)?.buffer || null,
            getFields: () => fields,
        }),
        getFieldSpecs: () => fields,
        getComponentTree: () => tree,
        getSelectedIds: () => [tree[0]?.id].filter(Boolean),
        doStep: () => { steps++; },
        getSteps: () => steps,
        setRunning: (r) => { running = !!r; },
        isRunning: () => running,
        canAnimate: opts.canAnimate ?? true,
        canBend: () => !!opts.canBend,
        usesFluidColorLayers: () => !!opts.usesFluid,
        addEventListener: (t, fn) => {
            if (!listeners.has(t)) listeners.set(t, []);
            listeners.get(t).push(fn);
        },
        removeEventListener: (t, fn) => {
            const arr = listeners.get(t);
            if (!arr) return;
            const i = arr.indexOf(fn);
            if (i >= 0) arr.splice(i, 1);
        },
        emit: (ev) => {
            for (const fn of (listeners.get(ev.type) || []).slice()) fn(ev);
        },
    };
    return inst;
}

async function testRegistry() {
    let calls = 0;
    let shouldFail = false;
    const reg = createPatternProducerRegistry({
        rootUrl: 'https://example.test/SymmHub/',
        loader: async (url) => {
            calls++;
            await new Promise(r => setTimeout(r, 10));
            if (shouldFail) throw new Error('network boom');
            if (url.endsWith('ginzburg_landau/js/producer.js')) {
                return {
                    default: {
                        typeId: 'ginzburg_landau',
                        label: 'Ginzburg-Landau',
                        create: (opt) => makeFakeProducer('ginzburg_landau', opt),
                        upgradeData: (doc) => { doc.__upgraded = true; },
                    },
                };
            }
            if (url.endsWith('sympix/js/producer.js')) {
                return {
                    default: {
                        typeId: 'sympix_images',
                        label: 'Images (SymPix)',
                        create: (opt) => makeFakeProducer('sympix_images', { canAnimate: false, canBend: true, mainField: 'img1', ...opt }),
                    },
                };
            }
            throw new Error(`unexpected url: ${url}`);
        },
    });

    // Single-flight deduplication
    const [a, b] = await Promise.all([reg.load('ginzburg_landau'), reg.load('ginzburg_landau')]);
    assert.equal(a, b);
    assert.equal(calls, 1);
    assert.equal(reg.isLoaded('ginzburg_landau'), true);
    assert.equal(reg.isLoaded('sympix_images'), false);

    // Failed load cleans up inFlight so retry works
    shouldFail = true;
    await assert.rejects(() => reg.load('sympix_images'), /network boom/);
    shouldFail = false;
    const imgAdapter = await reg.load('sympix_images');
    assert.equal(imgAdapter.typeId, 'sympix_images');

    // Legacy type inference for all 13 catalog entries
    assert.equal(reg.inferTypeId({ className: 'Gray-Scott', params: {} }), 'gray_scott');
    assert.equal(reg.inferTypeId({ simParams: { feedCoeff: 0.05 } }), 'gray_scott');
    assert.equal(reg.inferTypeId({
        className: 'PipelineManager',
        params: { workers: { params: { children: [{ className: 'GrayScottWorker' }] } } },
    }), 'gray_scott');
    assert.equal(reg.inferTypeId({
        className: 'PipelineManager',
        params: { workers: { params: { children: [{ className: 'GinzburgLandauWorker' }] } } },
    }), 'ginzburg_landau');
    assert.equal(reg.inferTypeId({
        className: 'PipelineManager',
        params: { workers: { params: { children: [{ className: 'NavierStokesWorker' }] } } },
    }), 'navier_stokes');
    assert.equal(reg.inferTypeId({
        className: 'PipelineManager',
        params: { workers: { params: { children: [{ className: 'CahnHillardWorker' }] } } },
    }), 'cahn_hillard');
    assert.equal(reg.inferTypeId({
        className: 'PipelineManager',
        params: { workers: { params: { children: [{ className: 'CHNSWorker' }] } } },
    }), 'ch_navier_stokes');
    assert.equal(reg.inferTypeId({
        className: 'PipelineManager',
        params: { workers: { params: { children: [{ className: 'LotkaVolterraWorker' }] } } },
    }), 'lotka_volterra');
    assert.equal(reg.inferTypeId({
        className: 'PipelineManager',
        params: { workers: { params: { children: [{ className: 'SwiftHohenbergWorker' }] } } },
    }), 'swift_hohenberg');
    assert.equal(reg.inferTypeId({
        className: 'PipelineManager',
        params: { workers: { params: { children: [{ className: 'VdPDuffingWorker' }] } } },
    }), 'vdp_duffing');
    assert.equal(reg.inferTypeId({
        className: 'PipelineManager',
        params: { workers: { params: { children: [{ className: 'SPHWorker' }] } } },
    }), 'sph_fluid');
    assert.equal(reg.inferTypeId({ className: 'PatternImageArray', params: {} }), 'sympix_images');
    assert.equal(reg.inferTypeId({ className: 'PatternDrawing', params: {} }), 'symdraw');
    assert.equal(reg.inferTypeId({ className: 'IteratedAttractor', params: {} }), 'symchaos');
    assert.equal(reg.inferTypeId({ className: 'IteratedAttractor-class', params: {} }), 'symchaos');
    assert.equal(reg.inferTypeId({ className: 'SampleApp', params: {} }), 'sample');

    // appInfo.appName fallback helper for legacy presets without className
    assert.equal(reg.inferTypeIdFromAppInfo({ appName: 'SymRenderer.Group_WP.IteratedAttractor-class.InversiveNavigator_v1' }), 'symchaos');
    assert.equal(reg.inferTypeIdFromAppInfo({ appName: 'SymRenderer.Group_WP.IteratedAttractor.InversiveNavigator_v1' }), 'symchaos');
    assert.equal(reg.inferTypeIdFromAppInfo({ appName: 'SymRenderer.Group_KLM.PatternImage.InversiveNavigator_v1' }), 'sympix_images');
    assert.equal(reg.inferTypeIdFromAppInfo({ appName: 'SymRenderer.Group_WP.PatternImageArray.InversiveNavigator_v1' }), 'sympix_images');
    assert.equal(reg.inferTypeIdFromAppInfo({ appName: 'SymRenderer.Group_5splanes.SampleApp-class.InversiveNavigator_v1' }), 'sample');
    assert.equal(reg.inferTypeIdFromAppInfo({ appName: 'SymRenderer.Group_WP.PipelineManager.InversiveNavigator_v1' }), null);
    assert.equal(reg.inferTypeIdFromAppInfo({ appName: 'SymRenderer.Group_WP.ComposerEmpty.InversiveNavigator_v1' }), null);
    assert.equal(reg.inferTypeIdFromAppInfo({ appName: 'OtherApp.Group_WP.PatternImage.Nav' }), null);
    assert.equal(
        reg.inferTypeId({ attType: 'Clifford', attractor: {} }, 'composer_empty', {
            appInfo: { appName: 'SymRenderer.Group_WP.IteratedAttractor-class.InversiveNavigator_v1' },
        }),
        'symchaos',
    );
    // Explicit payload className always wins over appInfo.appName
    assert.equal(
        reg.inferTypeId({ className: 'PatternDrawing', params: {} }, 'composer_empty', {
            appInfo: { appName: 'SymRenderer.Group_WP.PatternImage.InversiveNavigator_v1' },
        }),
        'symdraw',
    );

    // Missing stub preserves raw JSON
    const stub = createMissingProducerStub({ id: 'broken', typeId: 'foo', reason: '404', rawData: { a: 42 } });
    assert.equal(stub.isMissing, true);
    assert.deepEqual(stub.getRawData(), { a: 42 });

    // normalizeProducer adds safe removeEventListener even on legacy emitters
    const legacyRaw = {
        getName: () => 'legacy',
        addEventListener: () => {},
    };
    const norm = normalizeProducer(legacyRaw, { typeId: 'legacy' });
    norm.removeEventListener('imageChanged', () => {});
    norm.dispose(null);

    console.log('  PatternProducerRegistry & PatternProducer: OK');
}

async function testPatternManager() {
    const created = [];
    const layerAdds = [];
    const renames = [];
    let shouldFailSwap = false;

    const reg = createPatternProducerRegistry({
        rootUrl: 'https://example.test/SymmHub/',
        loader: async (url) => {
            if (shouldFailSwap) throw new Error('swap load failed');
            if (url.includes('ginzburg_landau')) {
                return {
                    default: {
                        typeId: 'ginzburg_landau',
                        label: 'Ginzburg-Landau',
                        defaultLayer: { cls: 'VisualizationField', baseName: 'field', config: { fieldId: 'auto' } },
                        create: () => { const p = makeFakeProducer('ginzburg_landau', { mainField: 'gl' }); created.push(p); return p; },
                        upgradeData: (doc) => { doc.params.pattern.patternParams.__glUpgraded = true; },
                    },
                };
            }
            if (url.includes('sympix')) {
                return {
                    default: {
                        typeId: 'sympix_images',
                        label: 'Images (SymPix)',
                        defaultLayer: { cls: 'VisualizationImage', baseName: 'image', config: { useCrown: true } },
                        create: () => { const p = makeFakeProducer('sympix_images', { mainField: 'img1', canAnimate: false, canBend: true }); created.push(p); return p; },
                    },
                };
            }
            throw new Error(`unexpected ${url}`);
        },
    });

    const gsInst = makeFakeProducer('gray_scott', { mainField: 'gs', className: 'PipelineManager', usesFluid: true });
    created.push(gsInst);
    reg.registerLoaded('gray_scott', {
        typeId: 'gray_scott',
        label: 'Gray-Scott',
        create: () => { const p = makeFakeProducer('gray_scott', { mainField: 'gs', className: 'PipelineManager', usesFluid: true }); created.push(p); return p; },
    });

    const sharedPose = { centerX: 0, centerY: 0, scale: 0.5, angle: 0, bendX: 0, bendY: 0 };
    const pm = createPatternManager({
        registry: reg,
        defaultTypeId: 'gray_scott',
        getSharedPose: () => sharedPose,
        onCreateLayer: (slot, spec) => layerAdds.push({ slotId: slot.id, spec }),
        onProducerRenamed: (from, to) => renames.push([from, to]),
    });

    // Boot single-producer slot: serializes as legacy patternParams
    const gsSlot = pm.addLoadedInstance({ id: 'gs', typeId: 'gray_scott', label: 'Gray-Scott', instance: gsInst });
    assert.equal(pm.getSlotCount(), 1);
    const legacyOut = pm.getSerializedPattern(sharedPose);
    assert.ok(legacyOut.patternParams, 'single default slot stays legacy patternParams');
    assert.equal(legacyOut.producers, undefined);

    // Add GL dynamically with createLayer: false (explicit checkbox off)
    const glSlot = await pm.addProducer('ginzburg_landau', { id: 'gl', createLayer: false });
    assert.equal(pm.getSlotCount(), 2);
    assert.equal(layerAdds.length, 0);

    // Add SymPix dynamically with createLayer: true (explicit checkbox on)
    const imgSlot = await pm.addProducer('sympix_images', { id: 'images', createLayer: true, transformMode: 'own', patternTransform: { centerX: 0.2, centerY: -0.1, scale: 0.25, angle: 30, bendX: 0, bendY: 0 } });
    assert.equal(layerAdds.length, 1);
    assert.equal(layerAdds[0].slotId, 'images');

    // Combined tree qualifies refs with '<slotId>:'
    const tree = pm.getComponentTree();
    assert.equal(tree.length, 3);
    assert.equal(tree[0].children[0].id, 'gs:gs');
    assert.equal(tree[1].children[0].id, 'gl:gl');
    assert.equal(tree[2].children[0].id, 'images:img1');

    // Independent pose uniforms
    const gsUni = pm.getSlotPoseUniforms('gs');
    const imgUni = pm.getSlotPoseUniforms('images');
    assert.deepEqual(gsUni.uBufCenter, [0, 0]);
    assert.deepEqual(imgUni.uBufCenter, [0.2, -0.1]);

    // Independent run/pause
    pm.setSlotRunning('gs', false);
    pm.stepAndRender({});
    assert.equal(gsInst.getSteps(), 0);
    assert.equal(created[1].getSteps(), 1); // gl ran

    // Failed swap preserves existing slot intact
    const prevDisposed = created[1].getDisposed();
    shouldFailSwap = true;
    await assert.rejects(() => pm.swapProducerType('gl', 'symdraw'), /swap load failed/);
    assert.equal(pm.getSlot('gl').typeId, 'ginzburg_landau');
    assert.equal(created[1].getDisposed(), prevDisposed);
    shouldFailSwap = false;

    // Real swap disposes old instance and keeps slot id & pose
    pm.setSlotTransformMode('gl', 'own');
    pm.updateSlotPose('gl', { centerX: 0.4 });
    await pm.swapProducerType('gl', 'sympix_images', { preservePose: true });
    assert.equal(pm.getSlot('gl').typeId, 'sympix_images');
    assert.equal(created[1].getDisposed(), prevDisposed + 1);
    assert.equal(pm.getEffectivePose(pm.getSlot('gl')).centerX, 0.4);

    // Rename propagates
    const rn = pm.renameProducer('gl', 'overlay_imgs');
    assert.equal(rn.ok, true);
    assert.deepEqual(renames, [['gl', 'overlay_imgs']]);

    // Multi-producer serialization round-trip into a fresh manager
    const multiOut = pm.getSerializedPattern(sharedPose);
    assert.ok(multiOut.producers, 'multi-producer serializes producers ObjArray');
    assert.equal(multiOut.producers.params.children.length, 3);
    assert.equal(multiOut.patternParams, undefined);

    const pmReloaded = createPatternManager({
        registry: reg,
        defaultTypeId: 'gray_scott',
        getSharedPose: () => sharedPose,
    });
    pmReloaded.applyProducersValue(multiOut.producers, true);
    assert.equal(pmReloaded.getSlotCount(), 3);
    assert.equal(pmReloaded.getSlot('gs').running, false);
    assert.equal(pmReloaded.getSlot('overlay_imgs').transformMode, 'own');
    assert.equal(pmReloaded.getEffectivePose(pmReloaded.getSlot('overlay_imgs')).centerX, 0.4);
    assert.equal(pmReloaded.getSlot('images').transformMode, 'own');
    assert.deepEqual(pmReloaded.getSlotPoseUniforms('images').uBufCenter, [0.2, -0.1]);
    pmReloaded.dispose();

    // normalizeProducer exposes raw for host.getPattern() unwrapping
    const rawWithCustom = {
        getName: () => 'custom',
        getWorkers: () => ['w1'],
        addEventListener: () => {},
    };
    const wrappedCustom = normalizeProducer(rawWithCustom, { typeId: 'custom' });
    assert.equal(wrappedCustom.raw, rawWithCustom);
    assert.deepEqual(wrappedCustom.raw.getWorkers(), ['w1']);

    // resolveLayerSource routes each layer cleanly
    const srcGs = resolveLayerSource({ patternManager: pm }, { fieldId: 'gs:gs' });
    assert.equal(srcGs.producerId, 'gs');
    assert.equal(srcGs.localFieldId, 'gs');
    assert.equal(srcGs.missingProducer, false);
    const srcMissing = resolveLayerSource({ patternManager: pm }, { fieldId: 'deleted:u' });
    assert.equal(srcMissing.missingProducer, true);
    assert.equal(srcMissing.patternData, null);

    // LayerSourceBinding helpers
    assert.equal(inferLayerProducerId({ imageId: 'overlay_imgs:img1' }), 'overlay_imgs');
    assert.equal(stripProducerFromImageList('overlay_imgs:img1+overlay_imgs:img2 -', 'overlay_imgs'), 'img1+img2 -');

    // Remove & undo restore
    assert.equal(pm.removeProducer('overlay_imgs'), true);
    assert.equal(pm.getSlot('overlay_imgs'), null);
    assert.equal(pm.canUndo(), true);
    pm.undo();
    assert.ok(pm.getSlot('overlay_imgs'));

    // Preload + upgradeData hook inside ensureProducersLoaded
    const legacyGlDoc = {
        appInfo: { fileFormatRelease: 1 },
        params: {
            pattern: {
                patternParams: {
                    className: 'PipelineManager',
                    params: { workers: { params: { children: [{ className: 'GinzburgLandauWorker' }] } } },
                },
            },
        },
    };
    await pm.ensureProducersLoaded(legacyGlDoc);
    assert.equal(legacyGlDoc.params.pattern.patternParams.__glUpgraded, true);

    // Universal Composer host (defaultTypeId: 'composer_empty') using appInfo.appName
    const compReg = createPatternProducerRegistry({
        rootUrl: 'https://example.test/SymmHub/',
        loader: async (url) => {
            if (url.includes('attractors')) {
                return {
                    default: {
                        typeId: 'symchaos',
                        label: 'SymChaos Attractors',
                        create: () => makeFakeProducer('symchaos', { className: 'IteratedAttractor' }),
                        upgradeData: (doc) => { doc.params.pattern.patternParams.__attUpgraded = true; },
                    },
                };
            }
            if (url.includes('sample')) {
                return {
                    default: {
                        typeId: 'sample',
                        label: 'Sample Shader',
                        create: () => makeFakeProducer('sample', { className: 'SampleApp' }),
                    },
                };
            }
            if (url.includes('sympix')) {
                return {
                    default: {
                        typeId: 'sympix_images',
                        label: 'Images (SymPix)',
                        create: () => makeFakeProducer('sympix_images', { className: 'PatternImageArray' }),
                    },
                };
            }
            throw new Error(`unexpected ${url}`);
        },
    });
    const compPm = createPatternManager({
        registry: compReg,
        defaultTypeId: 'composer_empty',
        getSharedPose: () => sharedPose,
    });
    const legacyAttDoc = {
        appInfo: { appName: 'SymRenderer.Group_WP.IteratedAttractor-class.InversiveNavigator_v1', fileFormatRelease: 1 },
        params: { pattern: { patternParams: { attType: 'Clifford', attractor: {} } } },
    };
    await compPm.ensureProducersLoaded(legacyAttDoc);
    assert.equal(legacyAttDoc.params.pattern.patternParams.__attUpgraded, true);
    compPm.applyLegacyPatternParams(legacyAttDoc.params.pattern.patternParams, true);
    assert.equal(compPm.getActiveSlot()?.typeId, 'symchaos');

    // Legacy Sample preset without params.pattern.patternParams
    const legacySampleDoc = {
        appInfo: { appName: 'SymRenderer.Group_5splanes.SampleApp-class.InversiveNavigator_v1', fileFormatRelease: 1 },
        params: {},
    };
    await compPm.ensureProducersLoaded(legacySampleDoc);
    assert.deepEqual(legacySampleDoc.params.pattern, { patternParams: {} });
    compPm.applyLegacyPatternParams(legacySampleDoc.params.pattern.patternParams, true);
    assert.equal(compPm.getActiveSlot()?.typeId, 'sample');

    // Orbifold preset with no appInfo and no pattern stays untouched
    const orbDoc = { params: { symmetry: {} } };
    await compPm.ensureProducersLoaded(orbDoc);
    assert.equal(orbDoc.params.pattern, undefined);
    compPm.dispose();

    // UnifiedLayerFactory + VisualizationManager renameProducer/renameComponent
    const vm = VisualizationManager({
        layerFactory: UnifiedLayerFactory,
        visLayers: [],
    });
    const kinds = vm.getLayerKinds().map(k => k.name);
    for (const k of ['VisualizationField', 'VisualizationImage', 'VisualizationColorSym', 'VisualizationColormap']) {
        assert.ok(kinds.includes(k), `UnifiedLayerFactory missing ${k}`);
    }
    const imgLayer = vm.addLayer('VisualizationImage', { baseName: 'img', config: { sourceProducer: 'overlay_imgs', imageId: 'overlay_imgs:img1' } });
    assert.ok(imgLayer);
    vm.renameProducer('overlay_imgs', 'hero');
    assert.equal(imgLayer.getParams().sourceProducer.getValue(), 'hero');
    assert.equal(imgLayer.getParams().imageId.getValue(), 'hero:img1');
    vm.renameComponent('img1', 'flower', 'hero');
    assert.equal(imgLayer.getParams().imageId.getValue(), 'hero:flower');

    // Cross-producer resolveComponentRef fallback
    const hit = resolveComponentRef('flower', { patternManager: pm });
    assert.equal(hit.missingProducer, false);

    // Check dispose clears all slots
    pm.dispose();
    assert.equal(pm.getSlotCount(), 0);

    console.log('  PatternManager, LayerSourceBinding & VisualizationManager: OK');
}

console.log('Testing pattern producer refactor...');
testComponentRef();
await testRegistry();
await testPatternManager();
console.log('ALL pattern producer tests PASSED');
