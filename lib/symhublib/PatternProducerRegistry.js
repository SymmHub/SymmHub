/**
 * PatternProducerRegistry.js
 *
 * Runtime registry and lazy ES-module loader for pattern producers.
 * Zero static imports of apps/* — modules are loaded on demand via dynamic
 * import(resolvedUrl) so pages only download what they actually use.
 *
 * Single-producer pages can call registerLoaded(typeId, adapter) at boot so
 * their initial producer never triggers an extra network request.
 */

import {
    PATTERN_PRODUCER_CATALOG,
} from './modules.js';

function defaultRepoRootUrl() {
    try {
        // lib/symhublib/PatternProducerRegistry.js -> ../../ is repo root
        return new URL('../../', import.meta.url).href;
    } catch (_) {
        return '';
    }
}

export function createPatternProducerRegistry(options = {}) {
    const mRootUrl = options.rootUrl ?? defaultRepoRootUrl();
    const mLoader = options.loader || ((url) => import(url));
    const mDescriptors = new Map();
    const mLoaded = new Map();
    const mInFlight = new Map();

    const seed = options.catalog !== undefined ? options.catalog : PATTERN_PRODUCER_CATALOG;
    for (const entry of (seed || [])) {
        register(entry);
    }

    function register(descriptor) {
        if (!descriptor || !descriptor.id) {
            throw new Error('PatternProducerRegistry.register: descriptor.id is required');
        }
        mDescriptors.set(descriptor.id, { ...descriptor });
        return mDescriptors.get(descriptor.id);
    }

    function registerLoaded(typeId, adapter, descriptorOverride = null) {
        if (!typeId || !adapter || typeof adapter.create !== 'function') {
            throw new Error(`PatternProducerRegistry.registerLoaded(${typeId}): adapter.create() is required`);
        }
        if (descriptorOverride) {
            register({ id: typeId, ...descriptorOverride });
        } else if (!mDescriptors.has(typeId)) {
            register({
                id:           typeId,
                label:        adapter.label || typeId,
                shortId:      adapter.shortId || typeId,
                category:     adapter.category || 'Other',
                description:  adapter.description || '',
                module:       '',
                defaultLayer: adapter.defaultLayer || null,
                capabilities: adapter.capabilities || {},
                legacyClasses: adapter.legacyClasses || [],
                legacyWorkers: adapter.legacyWorkers || [],
            });
        }
        mLoaded.set(typeId, adapter);
        return adapter;
    }

    function getDescriptor(typeId) {
        return mDescriptors.get(typeId) || null;
    }

    function list() {
        return [...mDescriptors.values()];
    }

    function getCategories() {
        const groups = [];
        const byCat = new Map();
        for (const desc of mDescriptors.values()) {
            const cat = desc.category || 'Other';
            if (!byCat.has(cat)) {
                const arr = [];
                byCat.set(cat, arr);
                groups.push({ category: cat, items: arr });
            }
            byCat.get(cat).push(desc);
        }
        return groups;
    }

    function isLoaded(typeId) {
        return mLoaded.has(typeId);
    }

    function getLoaded(typeId) {
        return mLoaded.get(typeId) || null;
    }

    function resolveModuleUrl(modPath) {
        if (!modPath) return '';
        if (/^(https?:|file:|data:|\/)/i.test(modPath)) return modPath;
        return mRootUrl ? new URL(modPath, mRootUrl).href : modPath;
    }

    async function load(typeId, opt = {}) {
        if (mLoaded.has(typeId)) return mLoaded.get(typeId);
        if (mInFlight.has(typeId)) return mInFlight.get(typeId);

        const desc = mDescriptors.get(typeId);
        if (!desc) {
            throw new Error(`Unknown pattern producer type "${typeId}"`);
        }
        if (!desc.module) {
            throw new Error(`Pattern producer "${typeId}" has no module path configured`);
        }

        const url = resolveModuleUrl(desc.module);
        opt.onStatus?.(`Loading ${desc.label || typeId}\u2026`);

        const promise = Promise.resolve()
            .then(() => mLoader(url))
            .then((mod) => {
                const adapter = mod?.default || mod?.producer || mod;
                if (!adapter || typeof adapter.create !== 'function') {
                    throw new Error(`Producer module "${desc.module}" must export an object with create()`);
                }
                const normalized = {
                    typeId,
                    label:           adapter.label || desc.label || typeId,
                    shortId:         adapter.shortId || desc.shortId || typeId,
                    defaultLayer:    adapter.defaultLayer || desc.defaultLayer || null,
                    capabilities:    adapter.capabilities || desc.capabilities || {},
                    create:          adapter.create,
                    upgradeData:     adapter.upgradeData || null,
                    createInspector: adapter.createInspector || null,
                };
                mLoaded.set(typeId, normalized);
                return normalized;
            })
            .finally(() => {
                mInFlight.delete(typeId);
            });

        mInFlight.set(typeId, promise);
        return promise;
    }

    async function loadMany(typeIds, opt = {}) {
        const unique = [...new Set((typeIds || []).filter(Boolean))];
        if (!unique.length) return {};
        const out = {};
        let completed = 0;
        const results = await Promise.allSettled(unique.map(async (id) => {
            const adapter = await load(id, {
                onStatus: (msg) => opt.onStatus?.(msg),
            });
            completed++;
            opt.onProgress?.({ completed, total: unique.length, typeId: id });
            return [id, adapter];
        }));
        for (let i = 0; i < unique.length; i++) {
            const id = unique[i];
            const res = results[i];
            if (res.status === 'fulfilled') {
                out[id] = { ok: true, adapter: res.value[1] };
            } else {
                out[id] = { ok: false, error: res.reason };
            }
        }
        return out;
    }

    function findTypeIdByClassName(rawCls) {
        if (!rawCls || typeof rawCls !== 'string') return null;
        const trimmed = rawCls.trim();
        if (!trimmed) return null;
        const candidates = trimmed.endsWith('-class')
            ? [trimmed, trimmed.slice(0, -6)]
            : [trimmed];
        for (const cls of candidates) {
            if (!cls) continue;
            if (mDescriptors.has(cls)) return cls;
            for (const desc of mDescriptors.values()) {
                if (Array.isArray(desc.legacyClasses) && desc.legacyClasses.includes(cls)) {
                    return desc.id;
                }
            }
        }
        return null;
    }

    /**
     * Extract a legacy producer typeId from appInfo.appName
     * (e.g. "SymRenderer.Group_WP.IteratedAttractor-class.InversiveNavigator_v1").
     * Generic hosts such as PipelineManager or ComposerEmpty return null.
     */
    function inferTypeIdFromAppInfo(appInfo) {
        const appName = typeof appInfo === 'string' ? appInfo : appInfo?.appName;
        if (!appName || typeof appName !== 'string') return null;
        const parts = appName.split('.');
        if (parts.length < 3 || parts[0] !== 'SymRenderer') return null;
        return findTypeIdByClassName(parts[2]);
    }

    /**
     * Infer a producer typeId from a serialized ProducerSlot or legacy
     * patternParams object (by explicit typeId, className, PipelineManager
     * worker classNames, flat legacy markers, or optional opt.appInfo helper).
     */
    function inferTypeId(entry, fallbackTypeId = null, opt = {}) {
        if (!entry || typeof entry !== 'object') {
            return inferTypeIdFromAppInfo(opt?.appInfo) || fallbackTypeId;
        }
        if (entry.typeId && mDescriptors.has(entry.typeId)) return entry.typeId;
        if (entry.params?.typeId && mDescriptors.has(entry.params.typeId)) return entry.params.typeId;

        const inner = (entry.className === 'ProducerSlot' && entry.params?.producer)
            ? entry.params.producer
            : entry;

        const cls = inner?.className || '';
        if (cls) {
            const byCls = findTypeIdByClassName(cls);
            if (byCls) return byCls;
        }

        // PipelineManager: identify PDE family from its worker classNames
        if (cls === 'PipelineManager' || inner?.params?.workers) {
            const workers = inner?.params?.workers?.params?.children
                || inner?.params?.workers?.children
                || [];
            if (Array.isArray(workers)) {
                const workerClasses = new Set(workers.map(w => w?.className).filter(Boolean));
                for (const desc of mDescriptors.values()) {
                    if (Array.isArray(desc.legacyWorkers) && desc.legacyWorkers.some(wc => workerClasses.has(wc))) {
                        return desc.id;
                    }
                }
            }
        }

        // Flat legacy Gray-Scott format (no className, simParams present)
        if (!cls && inner?.simParams != null && mDescriptors.has('gray_scott')) {
            return 'gray_scott';
        }

        const explicit = entry.typeId || entry.params?.typeId;
        if (explicit) return explicit;

        const fromApp = inferTypeIdFromAppInfo(opt?.appInfo);
        if (fromApp) return fromApp;

        return fallbackTypeId;
    }

    /** Run the loaded producer's optional legacy upgradeData() hook. */
    function upgradeData(typeId, doc) {
        const adapter = mLoaded.get(typeId);
        if (adapter && typeof adapter.upgradeData === 'function') {
            adapter.upgradeData(doc);
        }
    }

    return {
        register,
        registerLoaded,
        list,
        getCategories,
        getDescriptor,
        isLoaded,
        getLoaded,
        load,
        loadMany,
        inferTypeId,
        inferTypeIdFromAppInfo,
        upgradeData,
        resolveModuleUrl,
        getRootUrl: () => mRootUrl,
    };
}

let sSharedRegistry = null;

export function getSharedProducerRegistry() {
    if (!sSharedRegistry) {
        sSharedRegistry = createPatternProducerRegistry();
    }
    return sSharedRegistry;
}
