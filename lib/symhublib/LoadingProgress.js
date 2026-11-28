/**
 * LoadingProgress.js
 *
 * Manages a sleek loading progress bar that ONLY appears if loading takes
 * longer than a configurable delay (default: 1000 ms).
 *
 * Two presentation modes:
 *  1. Boot mode (`beginBoot` / `setBootProgress` / `dismissBoot`):
 *     Full-screen themed overlay (#sym-boot-loader) during initial page startup.
 *     Seamlessly adopts an existing inline #sym-boot-loader element from HTML
 *     or injects one dynamically for pages without inline boot markup.
 *     If startup completes within 1 second, the overlay is removed before it
 *     ever becomes visible (zero flash on fast / cached loads).
 *
 *  2. Floating task mode (`beginTask`):
 *     Post-boot floating progress card shown over the live canvas ONLY if a
 *     mid-session operation (e.g. compiling a transition shader or loading a
 *     heavy preset) takes longer than 1 second.
 *
 * Self-contained (injects its own scoped <style>, zero external CSS or UI
 * module imports) so SymRenderer stays independent of lib/symhublib/ui/.
 */

const DEFAULT_DELAY_MS = 1000;
const COMPLETE_FADE_MS = 180;
const STYLE_ID = 'sym-loading-progress-style';
const BOOT_ID = 'sym-boot-loader';
const OVERLAY_ID = 'sym-loading-overlay';

const STYLES = `
@keyframes sym-lp-indeterminate {
  0%   { transform: translateX(-100%); }
  100% { transform: translateX(300%); }
}
@keyframes sym-lp-shimmer {
  0%   { transform: translateX(-100%); }
  100% { transform: translateX(200%); }
}
#${BOOT_ID} {
  position: fixed; inset: 0; z-index: 20000;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px;
  background: #eae8e3; color: #181c22;
  font: 500 14px/1.4 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  opacity: 0; pointer-events: none;
  transition: opacity 0.22s ease-out;
}
#${BOOT_ID}[data-visible="true"] {
  opacity: 1; pointer-events: auto;
}
#${BOOT_ID}[data-theme="dark"] {
  background: #11141a; color: #e6edf3;
}
#${OVERLAY_ID} {
  position: fixed; left: 50%; top: 50%; z-index: 19900;
  transform: translate(-50%, calc(-50% + 6px));
  min-width: 268px; max-width: min(360px, calc(100vw - 32px));
  padding: 14px 18px;
  border-radius: 12px;
  background: rgba(248, 247, 244, 0.94);
  color: #181c22;
  border: 1px solid rgba(24, 28, 34, 0.14);
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.18);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  display: flex; flex-direction: column; align-items: stretch; gap: 8px;
  font: 500 13px/1.4 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  opacity: 0; pointer-events: none;
  transition: opacity 0.2s ease-out, transform 0.2s ease-out;
}
#${OVERLAY_ID}[data-visible="true"] {
  opacity: 1;
  transform: translate(-50%, -50%);
}
#${OVERLAY_ID}[data-theme="dark"] {
  background: rgba(22, 27, 34, 0.94);
  color: #e6edf3;
  border-color: rgba(230, 237, 243, 0.16);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
}
.sym-lp-title {
  font-size: 14px; font-weight: 600; text-align: center;
}
#${OVERLAY_ID} .sym-lp-title {
  font-size: 13px; text-align: left;
}
.sym-lp-track {
  position: relative;
  width: 240px; max-width: calc(100vw - 48px); height: 6px;
  border-radius: 999px; overflow: hidden;
  background: rgba(24, 28, 34, 0.12);
}
#${OVERLAY_ID} .sym-lp-track {
  width: 100%;
}
[data-theme="dark"] .sym-lp-track {
  background: rgba(230, 237, 243, 0.16);
}
.sym-lp-fill {
  position: relative;
  height: 100%; width: 0%;
  border-radius: 999px;
  background: linear-gradient(90deg, #0969da, #218bff);
  transition: width 120ms ease-out;
  overflow: hidden;
}
[data-theme="dark"] .sym-lp-fill {
  background: linear-gradient(90deg, #388bfd, #79c0ff);
}
.sym-lp-fill::after {
  content: "";
  position: absolute; inset: 0;
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.35), transparent);
  animation: sym-lp-shimmer 1.3s ease-in-out infinite;
}
.sym-lp-track[data-indeterminate="true"] .sym-lp-fill {
  width: 34% !important;
  transition: none;
  animation: sym-lp-indeterminate 1.25s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}
.sym-lp-track[data-indeterminate="true"] .sym-lp-fill::after {
  display: none;
}
.sym-lp-meta {
  display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
  width: 240px; max-width: calc(100vw - 48px);
  font-size: 12px; opacity: 0.76;
}
#${OVERLAY_ID} .sym-lp-meta {
  width: 100%;
}
.sym-lp-status {
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.sym-lp-pct {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
.sym-lp-error {
  color: #c42b1c;
  opacity: 1 !important;
  white-space: normal;
  text-align: center;
}
[data-theme="dark"] .sym-lp-error {
  color: #ff7b72;
}
`;

function detectDarkTheme(doc) {
    try {
        const htmlTheme = doc?.documentElement?.dataset?.theme;
        if (htmlTheme === 'dark') return true;
        if (htmlTheme === 'light') return false;
        const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('symmhub_theme') : null;
        if (stored === 'dark') return true;
        if (stored === 'light') return false;
        if (stored === 'system' && typeof matchMedia === 'function') {
            return matchMedia('(prefers-color-scheme: dark)').matches;
        }
    } catch (_) { /* ignore storage/media errors */ }
    return false;
}

function defaultTitle(doc) {
    const raw = (doc && doc.title) ? String(doc.title).trim() : '';
    if (!raw) return 'Loading\u2026';
    const short = raw.replace(/\s*\([^)]*\)\s*$/, '').trim() || raw;
    return `Loading ${short}\u2026`;
}

function clamp01(v) {
    if (typeof v !== 'number' || Number.isNaN(v)) return null;
    return Math.max(0, Math.min(1, v));
}

/**
 * Create a LoadingProgress controller for a SymRenderer instance.
 *
 * @param {object} [options]
 * @param {number}   [options.delayMs=1000]        Delay before displaying progress UI.
 * @param {string}   [options.title]               Title shown in boot overlay.
 * @param {boolean}  [options.enabled=true]        Disable DOM rendering (e.g. headless scripts).
 * @param {boolean}  [options.fromNavigationStart=true] Measure boot delay from navigation start.
 * @param {Document} [options.doc]                 Override document (for tests).
 * @param {function} [options.now]                 Clock in ms (for tests).
 * @param {function} [options.setTimer]            setTimeout override (for tests).
 * @param {function} [options.clearTimer]          clearTimeout override (for tests).
 */
export function createLoadingProgress(options = {}) {
    const delayMs = (typeof options.delayMs === 'number' && options.delayMs >= 0)
        ? options.delayMs : DEFAULT_DELAY_MS;
    const enabled = options.enabled !== false;
    const fromNavStart = options.fromNavigationStart !== false;
    const doc = options.doc !== undefined ? options.doc : (typeof document !== 'undefined' ? document : null);
    const now = options.now || (() => (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());
    const setTimer = options.setTimer || ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = options.clearTimer || ((id) => clearTimeout(id));

    const bootTitle = options.title || defaultTitle(doc);

    // ── State ─────────────────────────────────────────────────────────────────
    let mPhase = 'idle';        // 'idle' | 'boot' | 'overlay' | 'error'
    let mBootDismissed = false;
    let mVisible = false;
    let mFraction = null;       // null = indeterminate, 0..1 = determinate
    let mTitle = bootTitle;
    let mStatus = 'Initializing graphics engine\u2026';
    let mError = null;
    let mShowTimer = null;
    let mHideTimer = null;
    let mNextTaskId = 1;
    const mTasks = new Map();   // id -> { title, status, fraction }

    // ── DOM references ────────────────────────────────────────────────────────
    let mBootEl = null;
    let mBootRefs = null;
    let mOverlayEl = null;
    let mOverlayRefs = null;

    function ensureStyle() {
        if (!doc || !doc.head) return;
        if (doc.getElementById(STYLE_ID)) return;
        const style = doc.createElement('style');
        style.id = STYLE_ID;
        style.textContent = STYLES;
        doc.head.appendChild(style);
    }

    function buildBarMarkup(container, titleText, statusText) {
        container.textContent = '';
        const titleEl = doc.createElement('div');
        titleEl.className = 'sym-lp-title';
        titleEl.textContent = titleText;

        const trackEl = doc.createElement('div');
        trackEl.className = 'sym-lp-track';
        trackEl.setAttribute('role', 'progressbar');
        trackEl.setAttribute('aria-valuemin', '0');
        trackEl.setAttribute('aria-valuemax', '100');
        trackEl.dataset.indeterminate = 'true';

        const fillEl = doc.createElement('div');
        fillEl.className = 'sym-lp-fill';
        trackEl.appendChild(fillEl);

        const metaEl = doc.createElement('div');
        metaEl.className = 'sym-lp-meta';

        const statusEl = doc.createElement('span');
        statusEl.className = 'sym-lp-status';
        statusEl.id = (container.id === BOOT_ID) ? 'sym-boot-status' : 'sym-loading-status';
        statusEl.textContent = statusText;

        const pctEl = doc.createElement('span');
        pctEl.className = 'sym-lp-pct';
        pctEl.textContent = '';

        metaEl.appendChild(statusEl);
        metaEl.appendChild(pctEl);

        container.appendChild(titleEl);
        container.appendChild(trackEl);
        container.appendChild(metaEl);

        return { titleEl, trackEl, fillEl, statusEl, pctEl };
    }

    function ensureBootEl() {
        if (!enabled || !doc || !doc.body) return null;
        ensureStyle();
        if (!mBootEl) {
            const existing = doc.getElementById(BOOT_ID);
            if (existing) {
                mBootEl = existing;
                // Remove legacy inline style so unified progress bar styles govern visibility
                const legacyStyle = doc.getElementById('sym-boot-loader-style');
                if (legacyStyle) legacyStyle.remove();
                // Adopt existing progress elements if present, otherwise upgrade markup
                const trackEl = existing.querySelector('.sym-lp-track');
                const fillEl = existing.querySelector('.sym-lp-fill');
                const statusEl = existing.querySelector('#sym-boot-status, .sym-lp-status');
                const pctEl = existing.querySelector('.sym-lp-pct');
                const titleEl = existing.querySelector('.sym-lp-title');
                if (trackEl && fillEl && statusEl && pctEl && titleEl) {
                    mBootRefs = { titleEl, trackEl, fillEl, statusEl, pctEl };
                } else {
                    const existingTitle = existing.querySelector('.sym-lp-title')?.textContent || bootTitle;
                    const existingStatus = statusEl?.textContent || mStatus;
                    mBootRefs = buildBarMarkup(existing, existingTitle, existingStatus);
                }
            } else {
                mBootEl = doc.createElement('div');
                mBootEl.id = BOOT_ID;
                mBootEl.setAttribute('role', 'status');
                mBootEl.setAttribute('aria-live', 'polite');
                mBootRefs = buildBarMarkup(mBootEl, mTitle, mStatus);
                doc.body.appendChild(mBootEl);
            }
        }
        mBootEl.dataset.theme = detectDarkTheme(doc) ? 'dark' : 'light';
        return mBootEl;
    }

    function ensureOverlayEl() {
        if (!enabled || !doc || !doc.body) return null;
        ensureStyle();
        if (!mOverlayEl) {
            mOverlayEl = doc.getElementById(OVERLAY_ID);
            if (!mOverlayEl) {
                mOverlayEl = doc.createElement('div');
                mOverlayEl.id = OVERLAY_ID;
                mOverlayEl.setAttribute('role', 'status');
                mOverlayEl.setAttribute('aria-live', 'polite');
                mOverlayRefs = buildBarMarkup(mOverlayEl, mTitle, mStatus);
                doc.body.appendChild(mOverlayEl);
            } else {
                mOverlayRefs = buildBarMarkup(mOverlayEl, mTitle, mStatus);
            }
        }
        mOverlayEl.dataset.theme = detectDarkTheme(doc) ? 'dark' : 'light';
        return mOverlayEl;
    }

    function syncDOM() {
        const isBoot = (mPhase === 'boot' || mPhase === 'error');
        const el = isBoot ? mBootEl : mOverlayEl;
        const refs = isBoot ? mBootRefs : mOverlayRefs;
        if (!el || !refs) return;

        el.dataset.theme = detectDarkTheme(doc) ? 'dark' : 'light';
        el.dataset.visible = mVisible ? 'true' : 'false';
        refs.titleEl.textContent = mTitle;
        refs.statusEl.textContent = mError || mStatus;
        refs.statusEl.classList.toggle('sym-lp-error', !!mError);

        if (mError) {
            refs.trackEl.style.display = 'none';
            refs.pctEl.textContent = '';
            return;
        }
        refs.trackEl.style.display = '';
        if (mFraction === null) {
            refs.trackEl.dataset.indeterminate = 'true';
            refs.trackEl.removeAttribute('aria-valuenow');
            refs.pctEl.textContent = '';
        } else {
            const pct = Math.round(mFraction * 100);
            refs.trackEl.dataset.indeterminate = 'false';
            refs.trackEl.setAttribute('aria-valuenow', String(pct));
            refs.fillEl.style.width = `${pct}%`;
            refs.pctEl.textContent = `${pct}%`;
        }
    }

    function cancelTimers() {
        if (mShowTimer !== null) {
            clearTimer(mShowTimer);
            mShowTimer = null;
        }
        if (mHideTimer !== null) {
            clearTimer(mHideTimer);
            mHideTimer = null;
        }
    }

    function scheduleReveal(remainingMs) {
        if (mVisible || mShowTimer !== null) return;
        const wait = Math.max(0, remainingMs);
        if (wait === 0) {
            mVisible = true;
            syncDOM();
            return;
        }
        mShowTimer = setTimer(() => {
            mShowTimer = null;
            if (mPhase === 'boot' || mPhase === 'overlay') {
                mVisible = true;
                syncDOM();
            }
        }, wait);
    }

    // ── Boot API ──────────────────────────────────────────────────────────────

    function beginBoot(status = 'Initializing graphics engine\u2026', title = null) {
        if (mBootDismissed) return;
        cancelTimers();
        mPhase = 'boot';
        mError = null;
        if (title) mTitle = title;
        if (status) mStatus = status;
        mFraction = null;
        ensureBootEl();
        // Account for time already spent fetching/parsing ES modules since page navigation
        const elapsed = fromNavStart ? Math.max(0, now()) : 0;
        const remaining = (elapsed < delayMs * 10) ? Math.max(0, delayMs - elapsed) : delayMs;
        syncDOM();
        scheduleReveal(remaining);
    }

    function setBootStatus(status) {
        if (mBootDismissed || mPhase === 'error') return;
        if (mPhase === 'idle') beginBoot(status);
        else {
            mStatus = status || mStatus;
            syncDOM();
        }
    }

    function setBootProgress(fraction, status = null) {
        if (mBootDismissed || mPhase === 'error') return;
        if (mPhase === 'idle') beginBoot(status || mStatus);
        const f = clamp01(fraction);
        if (f !== null) {
            // Keep boot progress monotonic so phases never jump backwards
            mFraction = (mFraction === null) ? f : Math.max(mFraction, f);
        }
        if (status !== null && status !== undefined) mStatus = status;
        syncDOM();
    }

    function showBootError(message) {
        cancelTimers();
        mPhase = 'error';
        mError = message;
        mVisible = true;
        ensureBootEl();
        if (mBootEl) {
            mBootEl.style.animation = 'none';
            mBootEl.style.opacity = '1';
        }
        syncDOM();
    }

    function dismissBoot() {
        if (mBootDismissed) return;
        mBootDismissed = true;
        const wasVisible = mVisible && mPhase === 'boot';
        cancelTimers();

        const removeBootDom = () => {
            if (mBootEl) { mBootEl.remove(); mBootEl = null; mBootRefs = null; }
            if (doc) {
                const leftover = doc.getElementById(BOOT_ID);
                if (leftover) leftover.remove();
                const legacyStyle = doc.getElementById('sym-boot-loader-style');
                if (legacyStyle) legacyStyle.remove();
            }
        };

        if (mPhase === 'error') return;

        if (wasVisible && mBootEl) {
            mFraction = 1;
            syncDOM();
            mVisible = false;
            mPhase = 'idle';
            mBootEl.dataset.visible = 'false';
            mHideTimer = setTimer(() => {
                mHideTimer = null;
                removeBootDom();
            }, COMPLETE_FADE_MS);
        } else {
            mVisible = false;
            mPhase = 'idle';
            removeBootDom();
        }
    }

    // ── Post-boot Task API ────────────────────────────────────────────────────

    function recomputeTaskDisplay() {
        if (mTasks.size === 0) return;
        let sum = 0;
        let detCount = 0;
        let latest = null;
        for (const t of mTasks.values()) {
            latest = t;
            if (t.fraction !== null) {
                sum += t.fraction;
                detCount++;
            }
        }
        mTitle = latest.title || 'Loading\u2026';
        mStatus = latest.status || '';
        mFraction = detCount > 0 ? (sum / mTasks.size) : null;
        syncDOM();
    }

    function beginTask(opts = {}) {
        const id = mNextTaskId++;
        const task = {
            title: opts.title || 'Loading\u2026',
            status: opts.status || '',
            fraction: clamp01(opts.fraction),
        };
        const isFirst = mTasks.size === 0;
        mTasks.set(id, task);

        // If boot screen is still active, feed progress into boot screen instead
        // of spawning a second floating overlay.
        if (!mBootDismissed && mPhase === 'boot') {
            if (task.fraction !== null) setBootProgress(task.fraction, task.status || null);
            else if (task.status) setBootStatus(task.status);
        } else if (mPhase !== 'error') {
            if (mHideTimer !== null) {
                clearTimer(mHideTimer);
                mHideTimer = null;
            }
            mPhase = 'overlay';
            ensureOverlayEl();
            recomputeTaskDisplay();
            if (isFirst) {
                const taskDelay = (typeof opts.delayMs === 'number' && opts.delayMs >= 0)
                    ? opts.delayMs : delayMs;
                scheduleReveal(taskDelay);
            }
        }

        let ended = false;
        return {
            setProgress(fraction, status) {
                if (ended) return;
                const f = clamp01(fraction);
                if (f !== null) task.fraction = f;
                if (status !== undefined && status !== null) task.status = status;
                if (!mBootDismissed && mPhase === 'boot') {
                    setBootProgress(task.fraction, task.status);
                } else if (mPhase === 'overlay') {
                    recomputeTaskDisplay();
                }
            },
            setStatus(status) {
                if (ended) return;
                if (status !== undefined && status !== null) task.status = status;
                if (!mBootDismissed && mPhase === 'boot') {
                    setBootStatus(task.status);
                } else if (mPhase === 'overlay') {
                    recomputeTaskDisplay();
                }
            },
            end() {
                if (ended) return;
                ended = true;
                mTasks.delete(id);
                if (mPhase !== 'overlay') return;
                if (mTasks.size > 0) {
                    recomputeTaskDisplay();
                    return;
                }
                const wasVisible = mVisible;
                cancelTimers();
                if (wasVisible && mOverlayEl) {
                    mFraction = 1;
                    syncDOM();
                    mVisible = false;
                    mPhase = 'idle';
                    mOverlayEl.dataset.visible = 'false';
                    mHideTimer = setTimer(() => {
                        mHideTimer = null;
                        if (mOverlayEl && mPhase === 'idle') {
                            mOverlayEl.remove();
                            mOverlayEl = null;
                            mOverlayRefs = null;
                        }
                    }, COMPLETE_FADE_MS);
                } else {
                    mVisible = false;
                    mPhase = 'idle';
                    if (mOverlayEl) {
                        mOverlayEl.remove();
                        mOverlayEl = null;
                        mOverlayRefs = null;
                    }
                }
            },
        };
    }

    function getState() {
        return {
            phase: mPhase,
            visible: mVisible,
            fraction: mFraction,
            title: mTitle,
            status: mStatus,
            error: mError,
            bootDismissed: mBootDismissed,
            activeTasks: mTasks.size,
        };
    }

    function dispose() {
        cancelTimers();
        mTasks.clear();
        mVisible = false;
        mPhase = 'idle';
        if (mBootEl) { mBootEl.remove(); mBootEl = null; mBootRefs = null; }
        if (mOverlayEl) { mOverlayEl.remove(); mOverlayEl = null; mOverlayRefs = null; }
    }

    return {
        beginBoot,
        setBootStatus,
        setBootProgress,
        showBootError,
        dismissBoot,
        beginTask,
        getState,
        dispose,
    };
}
