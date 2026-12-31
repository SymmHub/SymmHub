/**
 * FilePropertiesDialog.js
 *
 * Theme-aware modal dialog displaying structured file and document properties
 * (used by FileSelectionDialog's "Properties..." context menu command).
 *
 * Pure formatting helpers (formatFileSize, formatFileDate, buildPropertiesSummaryText)
 * have no DOM dependency so they can be unit-tested directly in Node.
 */

import {
    createInternalWindow,
    writeClipboardText,
} from './modules.js';

const STYLE_ID = 'file-properties-dialog-style';
const Z_BACKDROP = 100000;

const CSS = `
.fp-backdrop {
    position: fixed;
    inset: 0;
    z-index: ${Z_BACKDROP};
    background: rgba(0, 0, 0, 0.4);
    backdrop-filter: blur(3px);
    -webkit-backdrop-filter: blur(3px);
}
.fp-window {
    font-family: var(--font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
    font-size: 12px;
    color: var(--text-primary, #181c22);
    text-shadow: none;
}
.fp-window .interior-style {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    cursor: default;
}
.fp-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    user-select: text;
    -webkit-user-select: text;
}
.fp-hero {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px;
    border: 1px solid var(--border-subtle, rgba(24, 28, 34, 0.12));
    border-radius: var(--radius-md, 8px);
    background: var(--bg-elevated, #ffffff);
}
.fp-preview {
    width: 72px;
    height: 72px;
    flex: 0 0 72px;
    border-radius: var(--radius-sm, 4px);
    border: 1px solid var(--border-subtle, rgba(24, 28, 34, 0.12));
    background: var(--bg-chip, #eef2f6);
    object-fit: contain;
    display: block;
}
.fp-hero__info {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
}
.fp-hero__name {
    font-size: 14px;
    font-weight: 600;
    overflow-wrap: anywhere;
}
.fp-hero__path {
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    font-size: 11px;
    color: var(--text-secondary, #4a525e);
    overflow-wrap: anywhere;
}
.fp-hero__badges {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 2px;
}
.fp-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
}
.fp-section__title {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted, #687280);
    padding-bottom: 3px;
    border-bottom: 1px solid var(--border-subtle, rgba(24, 28, 34, 0.12));
}
.fp-grid {
    display: grid;
    grid-template-columns: 112px minmax(0, 1fr);
    gap: 5px 10px;
    align-items: start;
}
.fp-label {
    color: var(--text-secondary, #4a525e);
    font-weight: 500;
}
.fp-value {
    min-width: 0;
    overflow-wrap: anywhere;
    line-height: 1.4;
}
.fp-value--mono {
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    font-size: 11.5px;
}
.fp-value--muted {
    color: var(--text-muted, #687280);
}
.fp-value--ok {
    color: #15803d;
}
.fp-value--warn {
    color: #b45309;
}
.fp-value--error {
    color: var(--danger, #c42b1c);
}
:root[data-theme="dark"] .fp-value--ok {
    color: #4ade80;
}
:root[data-theme="dark"] .fp-value--warn {
    color: #fbbf24;
}
.fp-detail {
    display: block;
    font-size: 11px;
    color: var(--text-muted, #687280);
    overflow-wrap: anywhere;
}
.fp-swatch {
    display: inline-block;
    width: 11px;
    height: 11px;
    border-radius: 2px;
    border: 1px solid var(--border-strong, rgba(24, 28, 34, 0.26));
    vertical-align: -1px;
    margin-right: 6px;
}
.fp-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
}
.fp-item {
    padding: 6px 8px;
    border: 1px solid var(--border-subtle, rgba(24, 28, 34, 0.12));
    border-radius: var(--radius-sm, 4px);
    background: var(--bg-elevated, #ffffff);
    display: flex;
    flex-direction: column;
    gap: 2px;
}
.fp-item__top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
}
.fp-item__primary {
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    font-size: 11.5px;
    font-weight: 600;
}
.fp-item__value {
    color: var(--text-secondary, #4a525e);
}
.fp-item__meta {
    font-size: 11px;
    color: var(--text-muted, #687280);
    overflow-wrap: anywhere;
}
.fp-badge {
    display: inline-flex;
    align-items: center;
    padding: 1px 6px;
    border-radius: 999px;
    font-size: 10px;
    font-weight: 600;
    background: var(--bg-chip, #eef2f6);
    color: var(--text-secondary, #4a525e);
    border: 1px solid var(--border-subtle, rgba(24, 28, 34, 0.12));
}
.fp-badge--warn {
    background: rgba(217, 119, 6, 0.14);
    color: #b45309;
    border-color: rgba(217, 119, 6, 0.3);
}
:root[data-theme="dark"] .fp-badge--warn {
    color: #fbbf24;
}
.fp-details {
    margin-top: 4px;
    font-size: 11px;
}
.fp-details summary {
    cursor: pointer;
    color: var(--accent, #0969da);
    user-select: none;
}
.fp-details ul {
    margin: 4px 0 0 16px;
    padding: 0;
    list-style: disc;
    color: var(--text-secondary, #4a525e);
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    font-size: 10.5px;
}
.fp-empty {
    font-size: 11.5px;
    color: var(--text-muted, #687280);
    padding: 2px 0;
}
.fp-footer {
    flex: 0 0 auto;
    padding: 10px 14px;
    border-top: 1px solid var(--border-subtle, rgba(24, 28, 34, 0.12));
    background: var(--bg-elevated, #ffffff);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}
.fp-footer__right {
    display: flex;
    gap: 8px;
}
.fp-btn {
    padding: 5px 14px;
    font-size: 12px;
    font-weight: 500;
    border-radius: var(--radius-sm, 4px);
    border: 1px solid var(--border-strong, rgba(24, 28, 34, 0.26));
    background: var(--bg-elevated, #ffffff);
    color: var(--text-primary, #181c22);
    cursor: pointer;
}
.fp-btn:hover {
    background: var(--bg-hover, #e8ecf1);
}
.fp-btn--primary {
    background: var(--accent, #0969da);
    border-color: var(--accent, #0969da);
    color: var(--text-inverse, #ffffff);
    font-weight: 600;
}
.fp-btn--primary:hover {
    background: var(--accent-hover, #0550ae);
    border-color: var(--accent-hover, #0550ae);
}
@media (prefers-color-scheme: dark) {
    :root[data-theme="system"] .fp-value--ok { color: #4ade80; }
    :root[data-theme="system"] .fp-value--warn { color: #fbbf24; }
    :root[data-theme="system"] .fp-badge--warn { color: #fbbf24; }
}
`;

function ensureStyle() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
}

/** Format a byte count for display (e.g. "512 bytes", "12.4 KB (12,718 bytes)"). */
export function formatFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '\u2014';
    const exact = Math.round(bytes);
    if (exact === 1) return '1 byte';
    if (exact < 1024) return `${exact} bytes`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = exact;
    let unitIndex = -1;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex++;
    }
    const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toFixed(decimals)} ${units[unitIndex]} (${exact.toLocaleString('en-US')} bytes)`;
}

/** Format a millisecond timestamp into local display text and ISO string. */
export function formatFileDate(lastModified) {
    if (!Number.isFinite(lastModified) || lastModified <= 0) {
        return { text: '\u2014', iso: '' };
    }
    const date = new Date(lastModified);
    if (Number.isNaN(date.getTime())) {
        return { text: '\u2014', iso: '' };
    }
    return {
        text: date.toLocaleString(),
        iso:  date.toISOString(),
    };
}

/** Convert structured properties sections into a plain-text summary for clipboard copy. */
export function buildPropertiesSummaryText(sections, header = null) {
    const lines = [];
    if (header?.name) lines.push(header.name);
    if (header?.path && header.path !== header.name) lines.push(header.path);
    if (lines.length) lines.push('');

    for (const section of (sections || [])) {
        if (!section) continue;
        if (section.title) lines.push(`[${section.title}]`);
        if (Array.isArray(section.rows)) {
            for (const row of section.rows) {
                if (!row) continue;
                const val = row.value ?? '\u2014';
                let line = `${row.label}: ${val}`;
                if (row.detail) line += ` (${row.detail})`;
                lines.push(line);
                if (Array.isArray(row.subItems) && row.subItems.length) {
                    for (const sub of row.subItems) lines.push(`  - ${sub}`);
                }
            }
        }
        if (Array.isArray(section.items)) {
            if (!section.items.length) {
                lines.push(section.emptyText || 'None');
            } else {
                for (const item of section.items) {
                    const parts = [item.primary, item.value].filter(Boolean).join(' \u2014 ');
                    const badgeStr = Array.isArray(item.badges) && item.badges.length
                        ? ` [${item.badges.map(b => (typeof b === 'string' ? b : b.text)).join(', ')}]`
                        : '';
                    let line = `  - ${parts}${badgeStr}`;
                    if (item.meta) line += ` (${item.meta})`;
                    lines.push(line);
                }
            }
        }
        lines.push('');
    }
    return lines.join('\n').trim();
}

/**
 * Create a reusable modal Properties dialog backed by createInternalWindow.
 */
export function createFilePropertiesDialog(options = {}) {
    ensureStyle();

    const width  = options.width  ?? '480px';
    const height = options.height ?? '480px';

    let mObjectUrls  = [];
    let mCurrentText = '';
    let mIsOpen      = false;

    const backdrop = document.createElement('div');
    backdrop.className = 'fp-backdrop';
    backdrop.style.display = 'none';
    document.body.appendChild(backdrop);

    const mWindow = createInternalWindow({
        title:     'Properties',
        width,
        height,
        minWidth:  340,
        minHeight: 260,
        left:      '180px',
        top:       '100px',
        canClose:  true,
        canResize: true,
        role:      'dialog',
        modal:     true,
    });
    mWindow.wnd.classList.add('fp-window');
    mWindow.setVisible(false);
    mWindow.button.onclick = (e) => {
        e.preventDefault();
        close();
    };
    backdrop.addEventListener('click', close);

    const bodyEl = document.createElement('div');
    bodyEl.className = 'fp-body';
    mWindow.interior.appendChild(bodyEl);

    const footerEl = document.createElement('div');
    footerEl.className = 'fp-footer';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'fp-btn';
    copyBtn.textContent = 'Copy Summary';

    const rightBtns = document.createElement('div');
    rightBtns.className = 'fp-footer__right';

    const copyPathBtn = document.createElement('button');
    copyPathBtn.type = 'button';
    copyPathBtn.className = 'fp-btn';
    copyPathBtn.textContent = 'Copy Path';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'fp-btn fp-btn--primary';
    closeBtn.textContent = 'Close';

    rightBtns.appendChild(copyPathBtn);
    rightBtns.appendChild(closeBtn);
    footerEl.appendChild(copyBtn);
    footerEl.appendChild(rightBtns);
    mWindow.interior.appendChild(footerEl);

    let mCurrentPath = '';

    function flashButton(btn, label, fallback) {
        btn.textContent = label;
        setTimeout(() => {
            if (btn.textContent === label) btn.textContent = fallback;
        }, 1400);
    }

    copyBtn.addEventListener('click', async () => {
        if (!mCurrentText) return;
        const ok = await writeClipboardText(mCurrentText);
        if (ok) flashButton(copyBtn, 'Copied', 'Copy Summary');
    });

    copyPathBtn.addEventListener('click', async () => {
        if (!mCurrentPath) return;
        const ok = await writeClipboardText(mCurrentPath);
        if (ok) flashButton(copyPathBtn, 'Copied', 'Copy Path');
    });

    closeBtn.addEventListener('click', close);

    function revokeObjectUrls() {
        for (const url of mObjectUrls) {
            try { URL.revokeObjectURL(url); } catch (_) {}
        }
        mObjectUrls = [];
    }

    function onKeyDown(e) {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close();
        }
    }

    function center() {
        const wnd = mWindow.wnd;
        const r = wnd.getBoundingClientRect();
        wnd.style.left = Math.max(0, Math.round((window.innerWidth - r.width) / 2)) + 'px';
        wnd.style.top  = Math.max(0, Math.round((window.innerHeight - r.height) / 3)) + 'px';
    }

    function close() {
        if (!mIsOpen) return;
        mIsOpen = false;
        window.removeEventListener('keydown', onKeyDown, true);
        backdrop.style.display = 'none';
        mWindow.setVisible(false);
        revokeObjectUrls();
    }

    function renderValue(row) {
        const valEl = document.createElement('div');
        valEl.className = 'fp-value';
        if (row.mono) valEl.classList.add('fp-value--mono');
        if (row.tone === 'muted') valEl.classList.add('fp-value--muted');
        else if (row.tone === 'ok') valEl.classList.add('fp-value--ok');
        else if (row.tone === 'warn') valEl.classList.add('fp-value--warn');
        else if (row.tone === 'error') valEl.classList.add('fp-value--error');

        const mainLine = document.createElement('span');
        if (row.swatch) {
            const sw = document.createElement('span');
            sw.className = 'fp-swatch';
            sw.style.backgroundColor = row.swatch;
            mainLine.appendChild(sw);
        }
        mainLine.appendChild(document.createTextNode(row.value ?? '\u2014'));
        valEl.appendChild(mainLine);

        if (row.detail) {
            const detailEl = document.createElement('span');
            detailEl.className = 'fp-detail';
            detailEl.textContent = row.detail;
            valEl.appendChild(detailEl);
        }

        if (Array.isArray(row.subItems) && row.subItems.length) {
            const details = document.createElement('details');
            details.className = 'fp-details';
            const summary = document.createElement('summary');
            summary.textContent = row.subLabel || `Details (${row.subItems.length})`;
            details.appendChild(summary);
            const ul = document.createElement('ul');
            for (const item of row.subItems) {
                const li = document.createElement('li');
                li.textContent = item;
                ul.appendChild(li);
            }
            details.appendChild(ul);
            valEl.appendChild(details);
        }

        return valEl;
    }

    /**
     * Show the dialog with the provided header and structured sections.
     *
     * @param {object} spec
     * @param {string} [spec.title]
     * @param {string} spec.name
     * @param {string} [spec.path]
     * @param {string[]} [spec.badges]
     * @param {Blob|File|null} [spec.previewBlob]
     * @param {string|null} [spec.previewUrl]
     * @param {function} [spec.onPreviewDimensions]  (width, height) => void
     * @param {Array<object>} spec.sections
     */
    function show(spec = {}) {
        revokeObjectUrls();
        bodyEl.innerHTML = '';

        const name = spec.name || 'File';
        const path = spec.path || '';
        mCurrentPath = path;
        copyPathBtn.style.display = path ? '' : 'none';
        copyPathBtn.textContent = 'Copy Path';
        copyBtn.textContent = 'Copy Summary';

        mWindow.setTitle(spec.title || `Properties: ${name}`);

        const sections = Array.isArray(spec.sections) ? spec.sections : [];
        mCurrentText = buildPropertiesSummaryText(sections, { name, path });

        // Header card with optional thumbnail preview
        const hero = document.createElement('div');
        hero.className = 'fp-hero';

        let previewSrc = spec.previewUrl || null;
        if (!previewSrc && spec.previewBlob) {
            try {
                previewSrc = URL.createObjectURL(spec.previewBlob);
                mObjectUrls.push(previewSrc);
            } catch (_) {
                previewSrc = null;
            }
        }
        if (previewSrc) {
            const img = document.createElement('img');
            img.className = 'fp-preview';
            img.alt = name;
            img.src = previewSrc;
            if (typeof spec.onPreviewDimensions === 'function') {
                img.addEventListener('load', () => {
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                        spec.onPreviewDimensions(img.naturalWidth, img.naturalHeight);
                        mCurrentText = buildPropertiesSummaryText(sections, { name, path });
                    }
                }, { once: true });
            }
            hero.appendChild(img);
        }

        const heroInfo = document.createElement('div');
        heroInfo.className = 'fp-hero__info';

        const nameEl = document.createElement('div');
        nameEl.className = 'fp-hero__name';
        nameEl.textContent = name;
        heroInfo.appendChild(nameEl);

        if (path) {
            const pathEl = document.createElement('div');
            pathEl.className = 'fp-hero__path';
            pathEl.textContent = path;
            heroInfo.appendChild(pathEl);
        }

        if (Array.isArray(spec.badges) && spec.badges.length) {
            const badgesEl = document.createElement('div');
            badgesEl.className = 'fp-hero__badges';
            for (const b of spec.badges) {
                const badge = document.createElement('span');
                badge.className = 'fp-badge';
                badge.textContent = b;
                badgesEl.appendChild(badge);
            }
            heroInfo.appendChild(badgesEl);
        }

        hero.appendChild(heroInfo);
        bodyEl.appendChild(hero);

        // Sections
        for (const section of sections) {
            if (!section) continue;
            const secEl = document.createElement('div');
            secEl.className = 'fp-section';

            if (section.title) {
                const titleEl = document.createElement('div');
                titleEl.className = 'fp-section__title';
                titleEl.textContent = section.title;
                secEl.appendChild(titleEl);
            }

            if (Array.isArray(section.rows) && section.rows.length) {
                const grid = document.createElement('div');
                grid.className = 'fp-grid';
                for (const row of section.rows) {
                    if (!row) continue;
                    const labelEl = document.createElement('div');
                    labelEl.className = 'fp-label';
                    labelEl.textContent = row.label;
                    const valEl = renderValue(row);
                    if (typeof row.onMount === 'function') {
                        row.onMount(valEl);
                    }
                    grid.appendChild(labelEl);
                    grid.appendChild(valEl);
                }
                secEl.appendChild(grid);
            }

            if (Array.isArray(section.items)) {
                if (!section.items.length) {
                    const emptyEl = document.createElement('div');
                    emptyEl.className = 'fp-empty';
                    emptyEl.textContent = section.emptyText || 'None';
                    secEl.appendChild(emptyEl);
                } else {
                    const listEl = document.createElement('div');
                    listEl.className = 'fp-list';
                    for (const item of section.items) {
                        const itemEl = document.createElement('div');
                        itemEl.className = 'fp-item';

                        const topEl = document.createElement('div');
                        topEl.className = 'fp-item__top';

                        const primaryEl = document.createElement('span');
                        primaryEl.className = 'fp-item__primary';
                        primaryEl.textContent = item.primary || '';
                        topEl.appendChild(primaryEl);

                        if (item.value) {
                            const vEl = document.createElement('span');
                            vEl.className = 'fp-item__value';
                            vEl.textContent = item.value;
                            topEl.appendChild(vEl);
                        }

                        if (Array.isArray(item.badges)) {
                            for (const b of item.badges) {
                                const badgeEl = document.createElement('span');
                                const text = typeof b === 'string' ? b : b.text;
                                const tone = typeof b === 'string' ? '' : (b.tone || '');
                                badgeEl.className = 'fp-badge' + (tone === 'warn' ? ' fp-badge--warn' : '');
                                badgeEl.textContent = text;
                                topEl.appendChild(badgeEl);
                            }
                        }

                        itemEl.appendChild(topEl);

                        if (item.meta) {
                            const metaEl = document.createElement('div');
                            metaEl.className = 'fp-item__meta';
                            metaEl.textContent = item.meta;
                            itemEl.appendChild(metaEl);
                        }

                        listEl.appendChild(itemEl);
                    }
                    secEl.appendChild(listEl);
                }
            }

            bodyEl.appendChild(secEl);
        }

        backdrop.style.display = 'block';
        mWindow.setVisible(true);
        center();
        if (!mIsOpen) {
            mIsOpen = true;
            window.addEventListener('keydown', onKeyDown, true);
        }
        setTimeout(() => closeBtn.focus(), 40);
    }

    return {
        show,
        close,
        isVisible: () => mIsOpen,
    };
}
