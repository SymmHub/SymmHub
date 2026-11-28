/*
  Unit tests for File API helpers in lib/uilib/files.js:
    node tests/uilib/files_upload.mjs
*/

const {
    hasOsFiles,
    extractDroppedFiles,
    makeVirtualFileHandle,
    mergeUploadedJsonFiles,
    buildUploadedJsonEntries,
    matchesImageFile,
} = await import('../../lib/uilib/files.js');

let failed = 0, checks = 0;
function check(ok, msg) {
    checks++;
    if (!ok) { failed++; console.log('FAILED:', msg); }
}

// ── 1. hasOsFiles cross-browser drag detection ────────────────────────────────

check(hasOsFiles({ types: ['Files'] }) === true, 'Chrome Windows desktop drop');
check(hasOsFiles({ types: ['application/x-moz-file', 'Files'] }) === true, 'Firefox Windows desktop drop');
check(hasOsFiles({ types: ['application/x-moz-file', 'text/uri-list', 'Files'] }) === true, 'Firefox Linux/macOS desktop drop with text/uri-list');
check(hasOsFiles({ types: ['Files', 'text/html', 'text/uri-list'] }) === false, 'Browser webpage image drag (has text/html) rejected');
check(hasOsFiles({ types: ['text/plain'] }) === false, 'Plain text drag rejected');
check(hasOsFiles(null) === false, 'null DataTransfer rejected');
check(hasOsFiles({}) === false, 'empty DataTransfer rejected');

// ── 2. makeVirtualFileHandle ──────────────────────────────────────────────────

{
    const fakeFile = { name: 'pattern.json', text: async () => '{"ok":true}' };
    const handle = makeVirtualFileHandle(fakeFile);
    check(handle.kind === 'file', 'virtual handle kind is file');
    check(handle.name === 'pattern.json', 'virtual handle name matches file');
    check(handle.isVirtual === true, 'virtual handle marks isVirtual=true');
    check((await handle.getFile()) === fakeFile, 'virtual handle getFile() returns original File');
}

// ── 3. mergeUploadedJsonFiles & buildUploadedJsonEntries ──────────────────────

{
    const raw = new Map();
    const fJson = { name: 'Star.json' };
    const fPng  = { name: 'Star.json.png' };
    const fBin  = { name: 'Star.json.bin' };
    const fTxt  = { name: 'notes.txt' };

    const r1 = mergeUploadedJsonFiles(raw, [fJson, fPng, fBin, fTxt]);
    check(r1.entries.length === 1, 'one paired json document entry');
    check(r1.entries[0].baseName === 'Star', 'preserves original baseName casing');
    check(r1.entries[0].jsonFile === fJson, 'pairs jsonFile');
    check(r1.entries[0].tmbFile === fPng, 'pairs .json.png thumbnail');
    check(r1.entries[0].binFile === fBin, 'pairs .json.bin sidecar');
    check(r1.affectedBases.length === 1 && r1.affectedBases[0] === 'star', 'reports affected base');
    check(r1.skippedNames.length === 1 && r1.skippedNames[0] === 'notes.txt', 'reports skipped non-json file');

    // Drop a second .json without companions first
    const fAlpha = { name: 'alpha.json' };
    const r2 = mergeUploadedJsonFiles(raw, [fAlpha]);
    check(r2.entries.length === 2, 'merges second json document');
    check(r2.entries[0].baseName === 'Star' && r2.entries[1].baseName === 'alpha', 'entries sorted deterministically');
    check(r2.entries[1].tmbFile === null && r2.entries[1].binFile === null, 'missing companions are null');

    // Later drop companion .json.png and .json.bin for alpha.json
    const fAlphaPng = { name: 'alpha.json.png' };
    const fAlphaBin = { name: 'alpha.json.bin' };
    const r3 = mergeUploadedJsonFiles(raw, [fAlphaPng, fAlphaBin]);
    check(r3.affectedBases.includes('alpha'), 'companion update marks existing base as affected');
    check(r3.pendingCompanions.length === 0, 'no pending companions when json already exists');
    const alphaEntry = r3.entries.find(e => e.baseName === 'alpha');
    check(alphaEntry.tmbFile === fAlphaPng && alphaEntry.binFile === fAlphaBin, 'companions paired incrementally');

    // Drop orphan companion before its .json arrives
    const fOrphanPng = { name: 'future.json.png' };
    const r4 = mergeUploadedJsonFiles(raw, [fOrphanPng]);
    check(r4.affectedBases.length === 0, 'orphan companion alone does not report affected doc');
    check(r4.pendingCompanions.includes('future'), 'orphan companion tracked in pendingCompanions');

    // Now drop future.json — should automatically pair with previously staged future.json.png
    const fFuture = { name: 'future.json' };
    const r5 = mergeUploadedJsonFiles(raw, [fFuture]);
    const futureEntry = r5.entries.find(e => e.baseName === 'future');
    check(!!futureEntry && futureEntry.tmbFile === fOrphanPng, 'delayed .json pairs with staged companion');

    // Re-uploading same .json replaces without creating duplicate
    const fStarV2 = { name: 'Star.json', v: 2 };
    const r6 = mergeUploadedJsonFiles(raw, [fStarV2]);
    check(r6.entries.length === 3, 're-uploading replaces existing doc without duplicating');
    check(r6.entries.find(e => e.baseName === 'Star').jsonFile === fStarV2, 'newer File replaces older');

    // buildUploadedJsonEntries reflects deletions
    raw.delete('alpha.json');
    check(buildUploadedJsonEntries(raw).length === 2, 'deleting json removes entry');
}

// ── 4. matchesImageFile ───────────────────────────────────────────────────────

{
    const defaults = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.bmp', '.svg'];
    check(matchesImageFile({ name: 'photo.PNG', type: '' }, null, defaults) === true, 'case-insensitive default image ext');
    check(matchesImageFile({ name: 'vector.svg', type: 'image/svg+xml' }, ['.svg'], defaults) === true, 'matches custom extension [.svg]');
    check(matchesImageFile({ name: 'photo.png', type: 'image/png' }, ['.svg'], defaults) === false, 'rejects .png when restricted to [.svg]');
    check(matchesImageFile({ name: 'mystery', type: 'image/webp' }, null, defaults) === true, 'MIME fallback image/* when allowedExtensions is null');
    check(matchesImageFile({ name: 'preset.json', type: 'application/json' }, null, defaults) === false, 'rejects .json in image mode');
}

// ── 5. extractDroppedFiles (flat + webkitGetAsEntry directory recursion) ──────

{
    // Flat fallback
    const f1 = { name: 'a.json' };
    const flat = await extractDroppedFiles({ files: [f1], items: [] });
    check(flat.length === 1 && flat[0] === f1, 'extractDroppedFiles falls back to dt.files');

    // Nested directory with paginated readEntries (>1 batch)
    const dirFileA = { name: 'one.json' };
    const dirFileB = { name: 'one.json.png' };
    const nestedFile = { name: 'two.json' };

    function makeFileEntry(file) {
        return { isFile: true, isDirectory: false, file: (cb) => cb(file) };
    }
    function makeDirEntry(batches) {
        let idx = 0;
        return {
            isFile: false,
            isDirectory: true,
            createReader: () => ({
                readEntries: (cb) => cb(idx < batches.length ? batches[idx++] : []),
            }),
        };
    }

    const subDir = makeDirEntry([[makeFileEntry(nestedFile)]]);
    const rootDir = makeDirEntry([[makeFileEntry(dirFileA)], [makeFileEntry(dirFileB), subDir]]);
    const dt = {
        files: [],
        items: [{ kind: 'file', webkitGetAsEntry: () => rootDir }],
    };
    const extracted = await extractDroppedFiles(dt);
    check(extracted.length === 3, 'extractDroppedFiles expands paginated & nested directories');
    check(extracted[0] === dirFileA && extracted[1] === dirFileB && extracted[2] === nestedFile, 'preserves extracted files');

    // maxFiles cap
    const capped = await extractDroppedFiles({
        files: [],
        items: [{ kind: 'file', webkitGetAsEntry: () => makeDirEntry([[makeFileEntry(dirFileA), makeFileEntry(dirFileB), makeFileEntry(nestedFile)]]) }],
    }, { maxFiles: 2 });
    check(capped.length === 2, 'extractDroppedFiles enforces maxFiles cap');
}

console.log(`files_upload: ${checks - failed}/${checks} passed`);
if (failed) process.exit(1);
