/*
  Check PatternProducerCatalog.js integrity:

    node tests/structure/producers.mjs

  1. PatternProducerCatalog.js is pure data (no imports, functions, or classes).
  2. Every entry has a unique, valid id (safe inside ComponentRef and ImageList).
  3. Every entry's module path exists on disk.
  4. No duplicate legacyClasses / legacyWorkers claims across entries.
*/

import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PATTERN_PRODUCER_CATALOG } from '../../lib/symhublib/PatternProducerCatalog.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const catalogPath = resolve(ROOT, 'lib/symhublib/PatternProducerCatalog.js');
const raw = readFileSync(catalogPath, 'utf8');

function stripComments(src) {
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

const problems = [];
const code = stripComments(raw).replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/gs, '""');
if (/\bimport\b|\bfunction\b|\bclass\b|=>/.test(code)) {
    problems.push('PatternProducerCatalog.js must stay pure data (no imports, functions, classes, or arrow functions)');
}

const ids = new Set();
const legacyClasses = new Map();
const legacyWorkers = new Map();

for (const entry of PATTERN_PRODUCER_CATALOG) {
    if (!entry || typeof entry !== 'object') {
        problems.push('catalog entry is not an object');
        continue;
    }
    const { id, label, module: modPath } = entry;
    if (!id || typeof id !== 'string') {
        problems.push('entry missing string id');
        continue;
    }
    if (ids.has(id)) problems.push(`duplicate producer id "${id}"`);
    ids.add(id);

    if (/\s|\+|:/.test(id) || id === '-') {
        problems.push(`invalid producer id "${id}" (cannot contain whitespace, +, :, or equal -)`);
    }
    if (!label) problems.push(`producer "${id}" missing label`);
    if (!modPath || typeof modPath !== 'string') {
        problems.push(`producer "${id}" missing module path`);
    } else if (!existsSync(resolve(ROOT, modPath))) {
        problems.push(`producer "${id}" module does not exist: ${modPath}`);
    }

    for (const lc of (entry.legacyClasses || [])) {
        if (legacyClasses.has(lc)) {
            problems.push(`legacyClass "${lc}" claimed by both "${legacyClasses.get(lc)}" and "${id}"`);
        } else {
            legacyClasses.set(lc, id);
        }
    }
    for (const lw of (entry.legacyWorkers || [])) {
        if (legacyWorkers.has(lw)) {
            problems.push(`legacyWorker "${lw}" claimed by both "${legacyWorkers.get(lw)}" and "${id}"`);
        } else {
            legacyWorkers.set(lw, id);
        }
    }
}

console.log(`catalog entries: ${PATTERN_PRODUCER_CATALOG.length}`);
for (const entry of PATTERN_PRODUCER_CATALOG) {
    console.log(`  ${entry.id} -> ${entry.module}`);
}
if (problems.length) {
    for (const p of problems) console.error('  ERROR:', p);
    process.exit(1);
}
console.log('producers catalog: OK');
