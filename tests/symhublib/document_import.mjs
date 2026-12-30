/**
 * tests/symhublib/document_import.mjs
 *
 * Headless tests for:
 *   - PresetLibraryCatalog integrity (pure data, paths exist)
 *   - DocumentImport parsing (multi-producer, legacy single-producer, snippets)
 *   - Collision-free IDs, ComponentRef rewriting, pose preservation, validation
 *   - executeImport atomic Undo/Redo (including binary sidecar round-trip)
 *   - PatternManager.alwaysSerializeMulti
 *   - VisualizationColorTiles sourceProducer / getSourceConfig
 *   - buildExportSnippet (JSON + optional SYMM .bin sidecar)
 */

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    PRESET_LIBRARY_CATALOG,
    parseImportSource,
    computeImportPlan,
    executeImport,
    buildExportSnippet,
    createPatternProducerRegistry,
    createPatternManager,
    VisualizationManager,
    UnifiedLayerFactory,
    UNIFIED_UPGRADE_MAPPING,
    BinaryStore,
    BinaryLoader,
    EventDispatcher,
    ParamGroup,
    ParamCustom,
    getDocumentHandler,
    getCurrentDocument,
} from '../../lib/symhublib/symhublib.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function makeMockProducerAdapter(typeId, label, shortId, opts = {}) {
    return {
        typeId,
        label,
        shortId,
        defaultLayer: opts.defaultLayer || { cls: 'VisualizationField', baseName: 'field', config: { enabled: true } },
        capabilities: opts.capabilities || { animate: !!opts.animate },
        create: () => {
            const bus = new EventDispatcher();
            let mVal = opts.initialState ?? null;
            let mBin = null;
            const params = ParamGroup({
                name: shortId,
                params: {
                    data: ParamCustom({
                        getValue: () => {
                            const store = getCurrentDocument()?.getBinaryStore?.();
                            if (mBin && store) {
                                return store.register(store.getChunkName(`${shortId}_blob`), 'Uint8', mBin);
                            }
                            return mVal;
                        },
                        setValue: (v) => {
                            const loader = getCurrentDocument()?.getBinaryLoader?.();
                            if (loader && BinaryLoader.isChunkSentinel(v)) {
                                const ref = loader.getChunkRef(BinaryLoader.chunkName(v));
                                if (ref && ref.isValid()) {
                                    mBin = ref.asUint8Array().slice();
                                    return;
                                }
                            }
                            mVal = v;
                        },
                    }),
                },
            });
            return {
                typeId,
                getClassName: () => opts.className || `Mock_${typeId}`,
                getName: () => label,
                getLabel: () => label,
                init: () => {},
                dispose: () => {},
                setGroup: () => {},
                getParams: () => params,
                setParamsMap: (v) => params.setValue(v),
                getPatternData: () => null,
                getFieldSpecs: () => [],
                getBinBytes: () => mBin,
                getRawVal: () => mVal,
                canAnimate: !!opts.animate,
                addEventListener: (t, fn) => bus.addEventListener(t, fn),
                removeEventListener: (t, fn) => bus.removeEventListener(t, fn),
            };
        },
    };
}

function testPresetLibraryCatalog() {
    const raw = readFileSync(resolve(ROOT, 'lib/symhublib/PresetLibraryCatalog.js'), 'utf8');
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/gs, '""');
    assert.ok(!/\bimport\b|\bfunction\b|\bclass\b|=>/.test(code), 'PresetLibraryCatalog.js must remain pure data');

    const ids = new Set();
    for (const pack of PRESET_LIBRARY_CATALOG) {
        assert.ok(pack.id && !ids.has(pack.id), `duplicate or missing pack id: ${pack.id}`);
        ids.add(pack.id);
        assert.ok(pack.label && pack.category);
        assert.ok(existsSync(resolve(ROOT, pack.presetsDir)), `missing presetsDir: ${pack.presetsDir}`);
        assert.ok(existsSync(resolve(ROOT, pack.manifest)), `missing manifest: ${pack.manifest}`);
    }
    console.log(`  PresetLibraryCatalog (${PRESET_LIBRARY_CATALOG.length} packs): OK`);
}

function testRealPresetParsing() {
    const reg = createPatternProducerRegistry();
    const glGsImg = JSON.parse(readFileSync(resolve(ROOT, 'apps/composer/presets/gl_gs_img.json'), 'utf8'));
    const parsedMulti = parseImportSource(glGsImg, { registry: reg });
    assert.equal(parsedMulti.isLegacy, false);
    assert.equal(parsedMulti.producers.length, 3);
    assert.ok(parsedMulti.layers.length >= 3);
    assert.equal(parsedMulti.backgroundColor, '#090d16FF');
    assert.equal(parsedMulti.symmetry?.groupType, 'Wallpaper');
    const overlay = parsedMulti.layers.find(l => l.className === 'VisualizationOverlay');
    assert.ok(overlay && overlay.isProducerIndependent);

    // Collision-free plan when target doc already has gl, gs, images
    const plan = computeImportPlan(parsedMulti, {
        existingProducerIds: ['gl', 'gs', 'images'],
        existingLayerIds:    ['gl_field', 'gs_field', 'overlay'],
        currentSharedPose:   { centerX: 0, centerY: 0, scale: 0.5, angle: 0, pivotX: 0, pivotY: 0, bendX: 0, bendY: 0, geometric: true },
    });
    assert.equal(plan.errors.length, 0);
    assert.equal(plan.producerIdMap.get('gl'), 'gl2');
    assert.equal(plan.producerIdMap.get('gs'), 'gs2');
    assert.equal(plan.producerIdMap.get('images'), 'images2');
    const glLayer = plan.plannedLayers.find(l => l.oldId === 'gl_field');
    assert.equal(glLayer.newId, 'gl_field2');
    assert.equal(glLayer.sourceProducer, 'gl2');
    const gsLayer = plan.plannedLayers.find(l => l.oldId === 'gs_field');
    assert.equal(gsLayer.sourceProducer, 'gs2');
    const imgPlanned = plan.plannedProducers.find(p => p.oldId === 'images');
    assert.equal(imgPlanned.transformMode, 'own');

    // Legacy attractor preset with empty chunks: {} must NOT flag missingBinary
    const attJson = JSON.parse(readFileSync(resolve(ROOT, 'apps/attractors/presets/color/433[4]_01.json'), 'utf8'));
    const parsedAtt = parseImportSource(attJson, { registry: reg });
    assert.equal(parsedAtt.isLegacy, true);
    assert.equal(parsedAtt.producers.length, 1);
    assert.equal(parsedAtt.producers[0].typeId, 'symchaos');
    assert.equal(parsedAtt.binaryInfo.hasChunks, false);
    const attPlan = computeImportPlan(parsedAtt, { existingProducerIds: ['gs'] });
    assert.equal(attPlan.missingBinary, false);

    // Invalid manual id override fails cleanly
    const badPlan = computeImportPlan(parsedAtt, {
        producerIdOverrides: { att: 'bad:id' },
    });
    assert.ok(badPlan.errors.length > 0);

    // Legacy visualizer-only import remapped onto existing producer
    const visOnly = computeImportPlan(parsedAtt, {
        selectedProducerIds:  [],
        selectedLayerIndices: parsedAtt.layers.map(l => l.index),
        layerTargetMap:       Object.fromEntries(parsedAtt.layers.map(l => [l.index, 'gs'])),
        existingProducerIds:  ['gs'],
    });
    assert.equal(visOnly.plannedProducers.length, 0);
    for (const pl of visOnly.plannedLayers) {
        if (!parsedAtt.layers.find(l => l.index === pl.oldIndex).isProducerIndependent) {
            assert.equal(pl.sourceProducer, 'gs');
        }
    }

    // Legacy gs_images pose preservation + startPaused
    const gsImg = JSON.parse(readFileSync(resolve(ROOT, 'apps/composer/presets/gs_images.json'), 'utf8'));
    const parsedGsImg = parseImportSource(gsImg, { registry: reg });
    const pausedPlan = computeImportPlan(parsedGsImg, {
        startPaused: true,
        currentSharedPose: { centerX: 0, centerY: 0, scale: 0.5, angle: 0, pivotX: 0, pivotY: 0, bendX: 0, bendY: 0, geometric: true },
    });
    const gsPlanned = pausedPlan.plannedProducers.find(p => p.oldId === 'gs');
    assert.equal(gsPlanned.slotSpec.params.running, false);
    assert.equal(gsPlanned.transformMode, 'own', 'shared pose differing from target should preserve as own');

    // imageId prefix rewrite when importing gs_images with colliding 'images'
    const collideGsImg = computeImportPlan(parsedGsImg, {
        existingProducerIds: ['images'],
    });
    const arrowLayer = collideGsImg.plannedLayers.find(l => l.oldId === 'yellow_arrow');
    assert.equal(arrowLayer.sourceProducer, 'images2');
    assert.equal(arrowLayer.layerSpec.params.imageId, 'images2:img1');

    console.log('  parseImportSource & computeImportPlan: OK');
}

async function testExecuteImportUndoBinaryAndSerialize() {
    const reg = createPatternProducerRegistry();
    reg.registerLoaded('gray_scott', makeMockProducerAdapter('gray_scott', 'Gray-Scott', 'gs', { animate: true }));
    reg.registerLoaded('sympix_images', makeMockProducerAdapter('sympix_images', 'Images', 'images', { animate: false }));

    const pm = createPatternManager({
        registry:             reg,
        alwaysSerializeMulti: true,
    });
    const vis = VisualizationManager({
        layerFactory:   UnifiedLayerFactory,
        upgradeMapping: UNIFIED_UPGRADE_MAPPING,
        visLayers:      [],
    });
    vis.init({ glCtx: null, onChange: () => {}, patternManager: pm });

    // Confirm alwaysSerializeMulti emits `producers` even with 0 and 1 slot
    assert.ok(pm.getSerializedPattern().producers, '0 slots should serialize producers');
    await pm.addProducer('gray_scott', { id: 'gs', recordUndo: false });
    const oneSlotJson = pm.getSerializedPattern();
    assert.ok(oneSlotJson.producers && !oneSlotJson.patternParams, 'alwaysSerializeMulti must serialize 1 shared slot with producers');

    // Verify VisualizationColorTiles exposes getSourceConfig / getSourceProducerId
    const ctLayers = vis.importLayers([{
        className: 'VisualizationColorTiles',
        params: { id: 'ct', enabled: true, sourceProducer: 'gs' },
    }]);
    assert.equal(ctLayers.length, 1);
    assert.equal(ctLayers[0].getSourceProducerId(), 'gs');
    assert.equal(ctLayers[0].requiresSourceData, false);
    assert.deepEqual(ctLayers[0].getSourceConfig(), { sourceProducer: 'gs' });

    // Build a synthetic SYMM binary sidecar + snippet JSON
    const payloadBytes = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]);
    const store = new BinaryStore();
    const sentinel = store.register('images_blob', 'Uint8', payloadBytes);
    const manifest = store.toManifest('snippet.json.bin');
    const binBuf = store.toFileBuffer(manifest);

    const docHandler = getDocumentHandler({ docFolderId: 'test_import' });
    const curDoc = docHandler.createDocument({ appInfo: { fileFormatRelease: 1 }, params: {} });

    const importJson = {
        name: 'img_bundle',
        symmhubSnippet: 'selection',
        binary_data: manifest,
        producers: [{
            className: 'ProducerSlot',
            params: {
                id: 'images',
                typeId: 'sympix_images',
                enabled: true,
                running: false,
                transformMode: 'own',
                patternTransform: { centerX: 0.2, centerY: -0.1, scale: 0.4, angle: 15, pivotX: 0, pivotY: 0, bendX: 0, bendY: 0, geometric: true },
                producer: { data: sentinel },
            },
        }],
        layers: [{
            className: 'VisualizationImage',
            params: { id: 'img_layer', enabled: true, sourceProducer: 'images', imageId: 'images:img1' },
        }],
    };

    const parsed = parseImportSource(importJson, { registry: reg });
    assert.equal(parsed.binaryInfo.hasChunks, true);
    const plan = computeImportPlan(parsed, {
        existingProducerIds: pm.getSlots().map(s => s.id),
        existingLayerIds:    vis.getLayers().map(l => l.getId()),
    });
    assert.equal(plan.missingBinary, true);

    let symState = { groupType: 'Wallpaper' };
    let bgState = '#ffffffFF';
    const result = await executeImport({
        parsed,
        plan,
        patternManager:       pm,
        visualizationManager: vis,
        binaryBuffer:         binBuf,
        currentDocument:      curDoc,
        applySymmetry:        false,
        applyBackground:      false,
        applyParams: {
            getSymmetry:   () => symState,
            setSymmetry:   (v) => { symState = v; },
            getBackground: () => bgState,
            setBackground: (v) => { bgState = v; },
        },
        recordUndo: true,
    });

    assert.equal(getCurrentDocument(), null, 'scoped BinaryLoader must restore previous currentDocument');
    assert.equal(result.addedSlots.length, 1);
    assert.equal(result.addedLayers.length, 1);
    const importedInst = result.addedSlots[0].instance;
    assert.deepEqual([...importedInst.raw.getBinBytes()], [...payloadBytes]);

    // Export snippet with linked layers and confirm binary sidecar is preserved
    const snippet = buildExportSnippet({
        name:                'exported_img',
        slotIds:             ['images'],
        includeLinkedLayers: true,
        patternManager:      pm,
        visualizationManager: vis,
        currentDocument:     curDoc,
        appInfo:             { appName: 'Composer', fileFormatRelease: 1 },
        withBinary:          true,
    });
    assert.equal(snippet.jsonObj.producers.length, 1);
    assert.equal(snippet.jsonObj.layers.length, 1);
    assert.ok(snippet.binBuffer && snippet.binBuffer.byteLength > 0);
    assert.equal(getCurrentDocument(), null, 'scoped BinaryStore must restore previous currentDocument');

    // Atomic Undo removes both imported slot and layer
    assert.equal(pm.getSlotCount(), 2);
    assert.equal(vis.getLayers().length, 2);
    pm.undo();
    assert.equal(pm.getSlotCount(), 1);
    assert.equal(vis.getLayers().length, 1);

    // Atomic Redo restores both slot (with binary bytes!) and layer
    pm.redo();
    assert.equal(pm.getSlotCount(), 2);
    assert.equal(vis.getLayers().length, 2);
    assert.deepEqual([...pm.getSlot('images').instance.raw.getBinBytes()], [...payloadBytes]);

    // withBinaryLoader restores prior document even when throwing
    assert.throws(() => curDoc.withBinaryLoader(new BinaryLoader({ chunks: {} }, new ArrayBuffer(0)), () => {
        throw new Error('boom');
    }), /boom/);
    assert.equal(getCurrentDocument(), null);

    console.log('  executeImport, binary Undo/Redo, alwaysSerializeMulti & export snippet: OK');
}

async function main() {
    console.log('Testing document import / export & Composer improvements...');
    testPresetLibraryCatalog();
    testRealPresetParsing();
    await testExecuteImportUndoBinaryAndSerialize();
    console.log('ALL document import tests PASSED');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
