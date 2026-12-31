/*
  Unit tests for Files window context menu path/bin/properties helpers:
    node tests/uilib/file_properties.mjs
*/

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const {
    formatFileSize,
    formatFileDate,
    buildPropertiesSummaryText,
} = await import('../../lib/uilib/FilePropertiesDialog.js');

const {
    buildItemPath,
    buildBinFileRow,
    buildBinChunkItem,
    buildBinChunksSection,
} = await import('../../lib/uilib/FileSelectionDialog.js');

const {
    buildDocumentPropertiesSections,
} = await import('../../lib/symhublib/DocumentImport.js');

let failed = 0, checks = 0;
function check(ok, msg) {
    checks++;
    if (!ok) { failed++; console.log('FAILED:', msg); }
}

// ── 1. formatFileSize ─────────────────────────────────────────────────────────

check(formatFileSize(-1) === '\u2014', 'negative size returns em dash');
check(formatFileSize(NaN) === '\u2014', 'NaN size returns em dash');
check(formatFileSize(0) === '0 bytes', '0 bytes formatting');
check(formatFileSize(1) === '1 byte', 'singular 1 byte formatting');
check(formatFileSize(512) === '512 bytes', 'sub-KB bytes formatting');
check(formatFileSize(1024) === '1.00 KB (1,024 bytes)', 'exact 1 KB formatting');
check(formatFileSize(15360) === '15.0 KB (15,360 bytes)', 'tens-of-KB formatting');
check(formatFileSize(2 * 1024 * 1024) === '2.00 MB (2,097,152 bytes)', 'MB formatting');

// ── 2. formatFileDate ─────────────────────────────────────────────────────────

check(formatFileDate(0).text === '\u2014' && formatFileDate(0).iso === '', 'zero timestamp returns em dash');
{
    const ts = Date.UTC(2026, 11, 31, 18, 30, 0);
    const fd = formatFileDate(ts);
    check(fd.iso === '2026-12-31T18:30:00.000Z', 'valid timestamp ISO matches');
    check(fd.text.length > 0 && fd.text !== '\u2014', 'valid timestamp local text present');
}

// ── 3. buildItemPath ──────────────────────────────────────────────────────────

check(buildItemPath(null, ['presets']) === null, 'null item returns null path');
check(buildItemPath({ _isParent: true, isFolder: true, getName: () => '..' }, ['presets', 'wp']) === null, 'parent .. returns null path');
check(
    buildItemPath({ isFolder: true, getName: () => 'wp' }, ['presets']) === 'presets/wp',
    'subfolder path joined with /'
);
check(
    buildItemPath({ jsonHandle: { name: 'symdraw_2-layers.json' }, getName: () => 'symdraw_2-layers' }, ['presets', 'wp']) === 'presets/wp/symdraw_2-layers.json',
    'disk json path uses folderParts + jsonHandle.name'
);
check(
    buildItemPath({ imageHandle: { name: 'tile.png' }, getName: () => 'tile.png' }, ['images']) === 'images/tile.png',
    'disk image path uses folderParts + imageHandle.name'
);
check(
    buildItemPath({ jsonHandle: { name: 'foo.json' }, getName: () => 'foo', isUploaded: true }, ['ignored']) === 'Uploaded/foo.json',
    'uploaded json path uses Uploaded/filename'
);
check(
    buildItemPath({ imageHandle: { name: 'bar.png' }, getName: () => 'bar.png', isUploaded: true }, ['ignored']) === 'Uploaded/bar.png',
    'uploaded image path uses Uploaded/filename'
);

// ── 4. buildBinFileRow ────────────────────────────────────────────────────────

{
    const none = buildBinFileRow(null, null);
    check(none.value === 'None' && none.tone === 'muted', 'no manifest and no binFile => None');

    const emptyManifest = buildBinFileRow(null, { file: '433[4]_01.json.bin', chunks: {} });
    check(emptyManifest.tone === 'muted' && emptyManifest.value.includes('not present'), '0-chunk missing bin is muted');

    const missingChunks = buildBinFileRow(null, {
        file: 'doc.json.bin',
        chunks: { img1: { type: 'image/svg+xml', byteLength: 2048 } },
    });
    check(missingChunks.tone === 'warn' && missingChunks.value.includes('missing') && missingChunks.detail.includes('1 chunk') && missingChunks.detail.includes('2.00 KB'), 'missing non-empty bin warns and reports chunk count and total size');

    const matched = buildBinFileRow(
        { name: 'doc.json.bin', size: 4096, lastModified: Date.UTC(2026, 0, 1) },
        { file: 'doc.json.bin', chunks: { img1: { type: 'image/svg+xml', byteLength: 2048 }, img2: { type: 'image/png', byteLength: 2048 } } }
    );
    check(matched.tone === 'ok' && matched.detail.includes('2 chunks'), 'matching bin reports ok and chunk count');

    const mismatch = buildBinFileRow(
        { name: 'renamed.json.bin', size: 1024, lastModified: 0 },
        { file: 'original.json.bin', chunks: { c1: { type: 'application/octet-stream', byteLength: 1024 } } }
    );
    check(mismatch.tone === 'warn' && mismatch.detail.includes('mismatch'), 'mismatched bin filename warns');

    const orphan = buildBinFileRow({ name: 'extra.json.bin', size: 512, lastModified: 0 }, null);
    check(orphan.tone === 'warn' && orphan.detail.includes('Unreferenced'), 'unreferenced sidecar warns');
}

// ── 4b. buildBinChunkItem & buildBinChunksSection ────────────────────────────

{
    check(buildBinChunksSection(null) === null, 'null binary_data returns null binChunks section');
    check(buildBinChunksSection({ file: 'empty.bin', chunks: {} }) === null, 'empty chunks returns null binChunks section');

    // Real CH-NS preset with typed Float32 simulation chunks
    const chns = loadPreset('apps/symsim/ch_navier_stokes/presets/wp/wp_333_3color_nrch_vortices.json');
    const sec = buildBinChunksSection(chns.binary_data, { size: 600000 });
    check(sec && sec.id === 'binChunks' && sec.title === 'Bin Chunks (3)', 'CH-NS binChunks section has 3 items');
    const sim = sec.items[0];
    check(sim.primary === 'PipelineManager.simData' && sim.value === 'Float32', 'simData primary and type');
    check(sim.badges.includes('128\u00d7128') && sim.badges.includes('2 components'), 'simData dimensions and components badges');
    check(sim.meta.includes('128 KB') && sim.meta.includes('16,384 px') && sim.meta.includes('32,768 values') && sim.meta.includes('Offset: 0'), 'simData size, px, values, offset');
    const species = sec.items[2];
    check(species.badges.includes('4 components') && species.meta.includes('Offset: 262,144'), 'species chunk reports 4 components and offset');

    // Real SymDraw preset with PNG/SVG chunks (no meta)
    const sdImgs = loadPreset('apps/symdraw/presets/wp/symdraw_images-2.json');
    const sdSec = buildBinChunksSection(sdImgs.binary_data);
    check(sdSec && sdSec.items.length === 5, 'symdraw_images-2 has 5 bin chunks');
    check(sdSec.items[0].value === 'image/png' && sdSec.items[0].badges.length === 0, 'PNG chunk without meta has no dimension/component badges');
    check(sdSec.items[2].value === 'image/svg+xml' && sdSec.items[2].meta.includes('Offset: 2,378,848'), 'SVG chunk reports type and offset');

    // filename + extra meta keys + singular component
    const custom = buildBinChunkItem('tex', {
        type: 'Float32',
        byteOffset: 0,
        byteLength: 16,
        meta: { width: 2, height: 2, components: 1, filename: 'height.png', encoding: 'raw' },
    });
    check(custom.badges.includes('2\u00d72') && custom.badges.includes('1 component'), 'singular component badge');
    check(custom.meta.includes('File: height.png') && custom.meta.includes('encoding: raw'), 'filename and extra meta keys shown');

    // Size mismatch & truncation warnings
    const badSize = buildBinChunkItem('bad', {
        type: 'Float32',
        byteOffset: 0,
        byteLength: 64,
        meta: { width: 8, height: 8, components: 2 },
    }, { size: 32 });
    check(badSize.badges.some(b => typeof b === 'object' && b.text === 'Size mismatch' && b.tone === 'warn'), 'mismatched typed-array size warns');
    check(badSize.badges.some(b => typeof b === 'object' && b.text === 'Truncated' && b.tone === 'warn'), 'chunk exceeding binFile.size warns');

    // Packed Uint32 RGBA8 (SPHContext convention: components: 4 with 4 bytes/pixel) does not false-warn
    const packed = buildBinChunkItem('sph', {
        type: 'Uint32',
        byteOffset: 0,
        byteLength: 64 * 64 * 4,
        meta: { width: 64, height: 64, components: 4 },
    });
    check(!packed.badges.some(b => typeof b === 'object' && b.text === 'Size mismatch'), 'packed Uint32 RGBA8 does not false-warn');

    // Summary includes Bin Chunks section
    const summary = buildPropertiesSummaryText([sec]);
    check(summary.includes('[Bin Chunks (3)]') && summary.includes('128\u00d7128, 2 components'), 'Copy Summary includes chunk dimensions and components');
}

// ── 5. buildDocumentPropertiesSections on real presets & edge cases ───────────

function loadPreset(relPath) {
    return JSON.parse(readFileSync(resolve(relPath), 'utf8'));
}

{
    // Multi-producer Composer preset
    const glGs = loadPreset('apps/composer/presets/gl_gs_img.json');
    const sections = buildDocumentPropertiesSections(glGs, { baseName: 'gl_gs_img', fileName: 'gl_gs_img.json' });
    const doc = sections.find(s => s.id === 'document');
    const prod = sections.find(s => s.id === 'producers');
    const vis = sections.find(s => s.id === 'visualizers');
    check(doc.rows.some(r => r.label === 'Creator' && r.value.includes('ComposerEmpty')), 'gl_gs_img creator shows appName');
    check(doc.rows.some(r => r.label === 'Document Kind' && r.value === 'Multi-producer'), 'gl_gs_img kind is Multi-producer');
    check(doc.rows.some(r => r.label === 'Symmetry' && r.value.length > 0), 'gl_gs_img includes symmetry');
    check(doc.rows.some(r => r.label === 'Background' && r.swatch === '#090d16FF'), 'gl_gs_img includes background swatch');
    check(doc.rows.some(r => r.label === 'Active Producer' && r.value === 'gs'), 'gl_gs_img includes active producer');
    check(prod.items.length === 3, `gl_gs_img has 3 producers (got ${prod.items.length})`);
    check(vis.items.length === 4, `gl_gs_img has 4 visualizers (got ${vis.items.length})`);
    check(vis.items.some(v => v.primary === 'overlay' && v.value === 'Overlay (VisualizationOverlay)'), 'VisualizationOverlay keeps Overlay label');
}

{
    // Binary-sidecar SymDraw preset
    const sd = loadPreset('apps/symdraw/presets/wp/symdraw_2-layers.json');
    const sections = buildDocumentPropertiesSections(sd, { baseName: 'symdraw_2-layers', fileName: 'symdraw_2-layers.json' });
    const doc = sections.find(s => s.id === 'document');
    const prod = sections.find(s => s.id === 'producers');
    const vis = sections.find(s => s.id === 'visualizers');
    check(doc.rows.some(r => r.label === 'Creator' && r.value.includes('PatternDrawing')), 'symdraw creator shows PatternDrawing');
    check(prod.items.length === 1 && prod.items[0].meta.includes('3 bin chunks'), 'symdraw producer reports 3 referenced bin chunks');
    check(vis.items.length === 3, `symdraw has 3 visualizers (got ${vis.items.length})`);
}

{
    // Legacy single-producer Attractor preset
    const att = loadPreset('apps/attractors/presets/color/433[4]_01.json');
    const sections = buildDocumentPropertiesSections(att, { baseName: '433[4]_01', fileName: '433[4]_01.json' });
    const doc = sections.find(s => s.id === 'document');
    const prod = sections.find(s => s.id === 'producers');
    const vis = sections.find(s => s.id === 'visualizers');
    check(doc.rows.some(r => r.label === 'Document Kind' && r.value === 'Single-producer (legacy)'), 'attractor kind is Single-producer (legacy)');
    check(prod.items.length === 1, `attractor has 1 producer (got ${prod.items.length})`);
    check(vis.items.length === 2, `attractor has 2 visualizers (got ${vis.items.length})`);
}

{
    // Explicit creator field
    const custom = { name: 'Custom', creator: 'Alice', appInfo: { appName: 'SymRenderer.Test', fileFormatRelease: 1 }, params: {} };
    const sections = buildDocumentPropertiesSections(custom);
    const doc = sections.find(s => s.id === 'document');
    check(doc.rows.some(r => r.label === 'Creator' && r.value === 'Alice'), 'explicit creator takes precedence');
    check(doc.rows.some(r => r.label === 'App' && r.value === 'SymRenderer.Test'), 'appName shown as App when explicit creator present');
}

{
    // Invalid JSON fallback
    const sections = buildDocumentPropertiesSections(null, { parseError: 'Unexpected token' });
    check(sections.length === 1 && sections[0].rows[0].tone === 'error' && sections[0].rows[0].value.includes('Unexpected token'), 'invalid JSON returns error section');
}

{
    // Plain-text summary formatting
    const summary = buildPropertiesSummaryText(
        [
            { title: 'File', rows: [{ label: 'Size', value: '1.00 KB (1,024 bytes)', detail: 'ok' }] },
            { title: 'Producers (1)', items: [{ primary: 'gs', value: 'Gray-Scott', badges: ['Own pose'], meta: 'grid 256×256' }] },
        ],
        { name: 'test.json', path: 'presets/test.json' }
    );
    check(summary.includes('test.json') && summary.includes('presets/test.json'), 'summary includes header');
    check(summary.includes('[File]') && summary.includes('Size: 1.00 KB (1,024 bytes) (ok)'), 'summary includes rows');
    check(summary.includes('gs \u2014 Gray-Scott [Own pose] (grid 256×256)'), 'summary includes producer items');
}

console.log(`file_properties: ${checks - failed}/${checks} passed`);
if (failed) process.exit(1);
