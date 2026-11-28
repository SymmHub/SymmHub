/*
 * Internal windows — floating, draggable, resizable panels inside the page.
 *
 * The internals here were ported from the stellation fork of this file
 * (2026-08), which rewrote them against an unchanged API. SymmHub's chrome is
 * deliberately kept: the .drag-style / .header-style / .interior-style /
 * .close-button-style classes, the --drag-header-size header, and the close
 * button as a div whose .onclick a consumer can replace — FolderPickerDialog
 * routes it into its own cancel flow, so these stay property assignments
 * rather than addEventListener. What came across is behaviour:
 *
 *  - Dragging uses Pointer Events with setPointerCapture instead of
 *    document.onmousemove globals. The old path was mouse-only, so a touch
 *    drag fought page scrolling, and any other code assigning
 *    document.onmousemove silently clobbered it. Capture also keeps the drag
 *    alive when the pointer leaves the header, with no document-level state
 *    left to clean up.
 *
 *  - Resizing is a corner grip driven by the same pointer pattern, instead of
 *    CSS `resize: both`. The CSS resizer has no touch support and its
 *    affordance is a faint corner texture nobody finds.
 *
 *  - A stored size below MIN_W/MIN_H (or the window's own params.minWidth,
 *    params.minHeight) is refused, on read and on write. A
 *    resizable window built empty and hidden measures its borders and nothing
 *    else, and writing that down is how a window comes back two pixels tall:
 *    visible, correct, and empty, with nothing in the console. Refusing on
 *    read matters as much as refusing on write, because it is the stored value
 *    that hurts and it outlives the fix that stopped it being written.
 *
 *  - Windows clamp to params.container (default document.body) rather than
 *    always to the viewport, and the clamp keeps the header reachable rather
 *    than insisting the whole window fit — a window taller than the screen is
 *    no longer pinned to the top edge.
 *
 *  - Escape closes the top-most closable dialog by clicking its close button,
 *    so a consumer that replaced button.onclick still gets its own flow. Only
 *    role:'dialog' windows answer to it; a workspace panel is not a dialog and
 *    must not vanish on a keystroke, so 'region' is the default.
 *
 *  - Clicking anywhere in a window raises it, not just the header.
 *
 * Geometry is read and written through getComputedStyle, matching what
 * style.width/left set. .drag-style is content-box, so measuring with
 * offsetWidth here and restoring into style.width would grow every window by
 * its borders on each save/restore cycle.
 *
 * Unchanged: the createInternalWindow(params) signature, the returned object
 * (isVisible, clamp, grip, canClose and setInteriorSize are added) and the localStorage contract
 * (`<storageId>_params` for geometry, `<storageId>_visible` for visibility).
 *
 * Each window has a z-order band (the constants below) and restacks within
 * it. Since 2026-11-04 all the windows and panels share one band: the main
 * toolbar alone floats above them, the dialogs above that, and the canvas
 * stays behind. Before, the tool panels had a band of their own, always
 * above the plain windows: they hid Save As, Export Image and any other
 * window, and no click brought those forward.
 */

const HDR_SIZE = '24px';
const DEFAULT_SIZE = '40%';
const DEFAULT_OFFSET = '10px';
const DEBUG = false;

const MYNAME = 'InternalWindow';

// The z-order bands, from the bottom, each well under the next, so that a few
// windows restacking in a band stay in it:
//   Z_BACKGROUND     the workspace (the canvas), behind every window
//   Z_BASE           the windows and panels: a press or being shown brings one to the top
//   Z_ALWAYS_ON_TOP  the main toolbar
//   Z_DIALOG         dialogs (role 'dialog')
//   Z_MODAL          modal dialogs, above their backdrops (100000)
// Popup menus are above them all (Z_POPUP of PopupMenu.js).
const Z_BACKGROUND = 1;
const Z_BASE = 5;
const Z_ALWAYS_ON_TOP = 90000;
const Z_DIALOG = 95000;
const Z_MODAL = 100001;

// px — a size below these is a measurement accident, not a size anyone chose.
// The grip clamps to them, so nothing dragged by hand is ever refused.
const MIN_W = 120;
const MIN_H = 60;

// Controls a consumer injects into the header - FileSelectionDialog's hamburger
// menu, the close button - must keep their own clicks. While a pointer is
// captured the click that follows is retargeted to the capturing element, so a
// drag started from one of these would swallow it.
const HEADER_CONTROLS = 'button, a, input, select, textarea, [role="button"]';

const titleStyle = {
    position: 'relative',
    left: '8px',
    width: `calc(100% - 2.2 * ${HDR_SIZE})`,
    'font-size':  '12px',
    'font-weight': '600',
    'font-family': 'var(--font-sans, system-ui, sans-serif)',
    // Ellipsis for long titles; tooltip shows the full text on hover.
    'white-space':   'nowrap',
    'overflow':      'hidden',
    'text-overflow': 'ellipsis',
};

// two diagonal strokes, the familiar resize texture
const GRIP_SVG =
    '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">' +
    '<path d="M14 6L6 14M14 10l-4 4" fill="none" stroke="currentColor"' +
    ' stroke-width="1.5" stroke-linecap="round"/></svg>';

function setStyle(el, style){

    if(DEBUG)console.log(`${MYNAME}.setStyle() `, style);
    let estyle = el.style;
    let entries = Object.entries(style);
    entries.forEach(([prop,value]) => {estyle.setProperty(prop, value);});

}

let gWindowManager = null;


function getWindowManager(){
    if(!gWindowManager)
        gWindowManager = createWindowManager();
    return gWindowManager;
}

function createWindowManager(){

    const windows = [];

    function band(w){
        if(w.modal) return Z_MODAL;
        if(w.isDialog) return Z_DIALOG;
        if(w.alwaysOnTop) return Z_ALWAYS_ON_TOP;
        return w.background ? Z_BACKGROUND : Z_BASE;
    }

    // every window in its band, in the order of the array
    function restack(){
        const counts = new Map();
        windows.forEach(w => {
            const z = band(w), n = counts.get(z) || 0;
            counts.set(z, n + 1);
            w.wnd.style.zIndex = z + n;
        });
    }

    function addElement(iwnd){
       windows.push(iwnd);
       restack();
    }

    function toTop(iwnd){
        const i = windows.indexOf(iwnd);
        if(i < 0){
            console.warn(`${MYNAME}: window not found`, iwnd);
            return;
        }
        windows.splice(i, 1);
        windows.push(iwnd);
        restack();
    }

    // the windows and panels that can be shown and hidden, for a menu of them
    function panels(){
        return windows.filter(w => band(w) === Z_BASE && !w.alwaysVisible && !w.isDocked() && w.titleDiv.textContent);
    }

    // is a part of this element's window under another window of its band
    function isCovered(wnd){
        const i = windows.findIndex(w => w.wnd === wnd);
        if(i < 0) return false;
        const r = wnd.getBoundingClientRect();
        return windows.slice(i + 1).some(w => {
            if(band(w) !== band(windows[i]) || !w.isVisible()) return false;
            const q = w.wnd.getBoundingClientRect();
            return q.left < r.right && r.left < q.right && q.top < r.bottom && r.top < q.bottom;
        });
    }

    // the top-most visible dialog that can close - what Escape acts on. A
    // workspace panel (role 'region', the default) is deliberately not a
    // candidate: Escape must not take away the Documents or samples panel.
    // A modal dialog decides first, wherever it sits in the array - a dialog
    // shown after it moves to the end, yet stays under it. Walking the array
    // alone made Escape in the folder picker opened from a
    // re-shown Save As close the Save As dialog beneath it (2026-10-30).
    function topClosable(){
        const closable = windows.filter(w => w.canClose && w.isDialog && w.isVisible());
        const modal = closable.filter(w => w.modal);
        if(modal.length) return modal[modal.length - 1];
        return closable.length ? closable[closable.length - 1] : null;
    }

    window.addEventListener('resize', () => {
        // a window left near the edge must not be stranded off-screen by a
        // narrower viewport, or by rotating a tablet
        windows.forEach(w => { if(w.isVisible()) w.clamp(); });
    });

    /*
     * Escape closes the top dialog, matching what every floating-panel UI
     * teaches - but only a dialog, never a workspace panel like Documents or
     * samples, which the user expects to stay put. Two further abstentions:
     * an event another handler already claimed, and native <dialog>s, which
     * own Escape in the top layer. The close goes through the button rather
     * than setVisible, so a consumer that replaced button.onclick gets its
     * cancel flow instead of a bare hide.
     */
    window.addEventListener('keydown', (e) => {
        if(e.key !== 'Escape') return;
        if(e.defaultPrevented) return;
        if(document.querySelector('dialog[open]')) return;
        const w = topClosable();
        if(!w) return;
        /*
         * A text field outside the dialog keeps its Escape - there the key
         * means "abandon my edit". A field inside it does not: closing on
         * Escape is what a dialog is for, and its own inputs are part of it.
         * Export Image opens with focus already in a dat.gui field, so an
         * abstention that ignored where the field lives made Escape do
         * nothing there at all.
         */
        const t = e.target;
        if(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
             && !w.wnd.contains(t)) return;
        e.preventDefault();
        w.button.click();
    });

    return {
        getCount: ()=> {return windows.length;},
        toTop: toTop,
        panels: panels,
        isCovered: isCovered,
        addElement: addElement,
        nextIndex: ()=>{return windows.length;}
    }
}


//
//  creates internal window with optional params
//
//  param.width      CSS length string
//  param.height
//  param.left
//  param.top
//  param.title
//  param.canClose   show the close button; Escape can close it
//  param.canResize  show the corner grip
//  param.resizeHeight  false: the grip sets the width only, and the owner
//                   fits the height to its content (default true)
//  param.minWidth / param.minHeight  px, the least size the grip gives and a
//                   stored size must have (MIN_W, MIN_H by default)
//  param.onResize(entries)     called whenever the window box changes
//  param.onClose(win, visible) called on every visibility change
//  param.storageId  persist geometry and visibility under this key
//  param.alwaysOnTop  in the band of the main toolbar, above the windows
//  param.background   the workspace, behind every window, a press leaves it there
//  param.modal        in the band of modal dialogs, above all the others
//  param.alwaysVisible  setVisible(false) is ignored
//  param.container  element the window lives in and is clamped to
//                   (default document.body)
//  param.role       ARIA role, and what answers to Escape: 'dialog' for a
//                   transient picker (Escape closes it, in the band of the
//                   dialogs), 'region' for a workspace panel (Escape leaves
//                   it alone, in the band of the windows). Default 'region'.
//
function createInternalWindow(params = {}){

    let manager = getWindowManager();

    let container = (params.container || document.body);

    let mWindow = document.createElement('div');

    let height = (params.height || DEFAULT_SIZE);
    let width  = (params.width || DEFAULT_SIZE);
    let left   = (params.left || DEFAULT_OFFSET);
    let top = (params.top || DEFAULT_OFFSET);
    let titleText = (params.title || '');
    let canClose =  (params.canClose || false);
    let canResize = (params.canResize || false);
    let resizeHeight = (params.resizeHeight !== false);
    let minW = (params.minWidth || MIN_W);
    let minH = (params.minHeight || MIN_H);
    let onResize = (params.onResize);
    let onClose = (params.onClose);
    let storageId = (params.storageId);
    let storageName = (storageId)? storageId + '_params': null;
    let modal = (params.modal || false);
    let alwaysOnTop = (params.alwaysOnTop || false);
    let background = (params.background || false);
    let alwaysVisible = (params.alwaysVisible || false);
    let mDocked = false;
    let mDockHooks = null;
    let mDockBtn = null;

    mWindow.classList.add('drag-style');
    mWindow.classList.add('hide-overflow');
    // A window is a workspace panel unless the caller says otherwise. Only a
    // dialog answers to Escape - see topClosable() in the manager.
    let isDialog = (params.role || 'region') === 'dialog';
    mWindow.setAttribute('role', params.role || 'region');
    if(titleText) mWindow.setAttribute('aria-label', titleText);

    let sizeStyle = {
        width:  width,
        height: height,
        left:   left,
        top:    top,
    };
    setStyle(mWindow,sizeStyle);

    if(storageName){
        let txt = window.localStorage.getItem(storageName);
        if(txt) {
            try {
                let ss = JSON.parse(txt);
                if(DEBUG)console.log(`${MYNAME}.storedStyle: `, storageName, ss);
                mWindow.style.left = Math.max(parseInt(ss.left) || 0, 0) + 'px';
                mWindow.style.top  = Math.max(parseInt(ss.top)  || 0, 0) + 'px';
                // Size is restored only for resizable windows, so a layout
                // change in a new version is not vetoed by an old entry — and
                // only when it is a real size, see MIN_W/MIN_H above.
                if(canResize){
                    if(parseInt(ss.width)  >= minW) mWindow.style.width  = ss.width;
                    if(resizeHeight && parseInt(ss.height) >= minH) mWindow.style.height = ss.height;
                }
            } catch (e) {
                console.warn(`${MYNAME}: ignoring corrupted geometry for ${storageName}`, e);
            }
        }
    }
    let startVisible = true;
    if (alwaysVisible) {
        startVisible = true;
    } else if (params.startVisible === false) {
        startVisible = false;
    } else if (storageId) {
        try {
            let vis = window.localStorage.getItem(storageId + '_visible');
            if (vis === 'false') {
                startVisible = false;
            }
        } catch (e) {
            console.warn('localStorage error in createInternalWindow:', e);
        }
    }
    if (!startVisible) {
        mWindow.style.visibility = 'hidden';
    }

    let hdr = document.createElement('div');
    hdr.classList.add('header-style');

    let interior = document.createElement('div');
    interior.classList.add('interior-style');

    mWindow.appendChild(interior);
    mWindow.appendChild(hdr);

    let btn = document.createElement('div');
    btn.classList.add('close-button-style');
    btn.setAttribute('role', 'button');
    btn.setAttribute('aria-label', 'Close');

    let titleP = document.createElement('div');
    setStyle(titleP, titleStyle);

    let title = document.createTextNode(titleText);
    titleP.appendChild(title);

    hdr.appendChild(titleP);

    if(canClose)hdr.appendChild(btn);

    let grip = null;
    if(canResize){
        grip = document.createElement('div');
        grip.classList.add('drag-grip');
        if(!resizeHeight) grip.classList.add('drag-grip--width');
        grip.innerHTML = GRIP_SVG;
        mWindow.appendChild(grip);
    }

    function containerBox(){
        // For document.body use the viewport, which is what this clamped
        // against before params.container existed: body.clientWidth drops the
        // scrollbar and the body margins, and would pull every window in.
        if(container === document.body){
            return { w: window.innerWidth, h: window.innerHeight };
        }
        return {
            w: container.clientWidth  || window.innerWidth,
            h: container.clientHeight || window.innerHeight,
        };
    }

    function currentPos(){
        let st = window.getComputedStyle(mWindow);
        return { left: parseInt(st.left) || 0, top: parseInt(st.top) || 0 };
    }

    function currentSize(){
        let st = window.getComputedStyle(mWindow);
        return {
            w: parseInt(st.width)  || 0, h: parseInt(st.height) || 0,
            // raw strings so a % size round-trips exactly instead of
            // losing its fraction and shrinking a pixel on first restore
            rawW: st.width, rawH: st.height,
        };
    }

    // keep at least the header reachable and keep resizable floating windows
    // inside narrow viewports so close buttons never clip offscreen
    function clamp(){
        if (mDocked) return;
        let box = containerBox();
        let changed = false;
        if (canResize) {
            const maxW = Math.max(minW, box.w - 8);
            if (mWindow.offsetWidth > maxW && box.w > 0) {
                mWindow.style.width = maxW + 'px';
                changed = true;
            }
            if (resizeHeight) {
                const maxH = Math.max(minH, box.h - 8);
                if (mWindow.offsetHeight > maxH && box.h > 0) {
                    mWindow.style.height = maxH + 'px';
                    changed = true;
                }
            }
        }
        let pos = currentPos();
        let newLeft = Math.min(Math.max(0, pos.left), Math.max(0, box.w - mWindow.offsetWidth));
        let newTop  = Math.min(Math.max(0, pos.top),  Math.max(0, box.h - hdr.offsetHeight));
        if (newLeft !== pos.left || newTop !== pos.top) {
            mWindow.style.left = newLeft + 'px';
            mWindow.style.top  = newTop + 'px';
            changed = true;
        }
        if (changed) myOnMove();
    }

    function myOnMove(){
        if(DEBUG)console.log('moved: ', storageId);
        saveSize();
    }

    function saveSize(){

        if(!storageName || mDocked) return;
        let pos = currentPos();
        let position = {
            top:  Math.max(0, pos.top)+'px',
            left: Math.max(0, pos.left)+'px',
        };
        /*
         * Record a size only when there is a real one to record. A window
         * measured before its content exists reports its borders and nothing
         * else. When there is nothing worth recording, whatever was stored
         * before is kept: being measured at an awkward moment should not cost
         * a window the size its owner gave it. A window whose owner fits its
         * height records the width alone.
         */
        if (canResize) {
            let size = currentSize();
            let prev = null;
            try {
                prev = JSON.parse(window.localStorage.getItem(storageName) || 'null');
            } catch (e) { /* nothing worth keeping */ }
            if (size.w >= minW) position.width = size.rawW;
            else if (prev && parseInt(prev.width) >= minW) position.width = prev.width;
            if (resizeHeight) {
                if (size.h >= minH) position.height = size.rawH;
                else if (prev && parseInt(prev.height) >= minH) position.height = prev.height;
            }
        }
        try {
            window.localStorage.setItem(storageName, JSON.stringify(position, null, 4));
        } catch (e) {
            console.warn(`${MYNAME}: could not persist geometry for ${storageName}`, e);
        }

    }


    function setTitle(newTitle){
        titleText = newTitle;
        title.nodeValue = newTitle;
        titleP.title    = newTitle;  // tooltip shows full path when text is truncated
        mWindow.setAttribute('aria-label', newTitle);
        if (mDockHooks && mDockHooks.onTitleChange) mDockHooks.onTitleChange(newTitle);
    }

    function getTitle(){
        return titleText;
    }

    function isDocked(){
        return mDocked;
    }

    function notifyResized(){
        if (onResize) onResize();
    }

    function isVisible(){
        if (mDocked) {
            return mDockHooks && mDockHooks.isVisible ? !!mDockHooks.isVisible() : true;
        }
        return mWindow.style.visibility !== 'hidden';
    }

    // the window sized so that its interior is w by h pixels under the
    // header, whether the page makes .drag-style content-box or border-box;
    // w null keeps the width (a window whose width the grip sets)
    function setInteriorSize(w, h){
        if (mDocked) return;
        const borderBox = getComputedStyle(mWindow).boxSizing === 'border-box';
        const bw = borderBox ? mWindow.offsetWidth - mWindow.clientWidth : 0;
        const bh = borderBox ? mWindow.offsetHeight - mWindow.clientHeight : 0;
        if (w !== null) mWindow.style.width = (w + bw) + 'px';
        mWindow.style.height = (h + hdr.offsetHeight + bh) + 'px';
    }

    // a press raises a window, but a modal one keeps the place being shown gave it
    function raise(){
        if (mDocked) {
            if (mDockHooks && mDockHooks.onShow) mDockHooks.onShow();
            return;
        }
        if (!modal) manager.toTop(myself);
    }

    function setVisible(visible){
        if (mDocked) {
            if (visible) {
                if (mDockHooks && mDockHooks.onShow) mDockHooks.onShow();
            } else {
                if (mDockHooks && mDockHooks.onHide) mDockHooks.onHide();
            }
            if (onClose) onClose(myself, !!visible);
            return;
        }
        if (alwaysVisible) {
            visible = true;
        }
        if(visible) {
            mWindow.style.visibility = 'visible';
            manager.toTop(myself);
            clamp();
        } else {
            mWindow.style.visibility = 'hidden';
        }
        if (storageId) {
            try {
                window.localStorage.setItem(storageId + '_visible', visible ? 'true' : 'false');
            } catch (e) {
                console.warn('localStorage error in setVisible:', e);
            }
        }
        if (onClose) {
            onClose(myself, visible);
        }
    }

    /**
     * Reparent the window's interior into a docked container slot, hiding the
     * floating window chrome while routing setVisible/raise to the dock host.
     */
    function dockInto(slotEl, hooks = {}){
        if (!slotEl) return;
        mDockHooks = hooks;
        mDocked = true;
        interior.classList.add('interior-style--docked');
        slotEl.appendChild(interior);
        mWindow.style.display = 'none';
        if (mDockBtn) mDockBtn.style.display = 'none';
        notifyResized();
    }

    /**
     * Restore the window's interior back into its floating InternalWindow frame,
     * displaying a header Dock button when a redock callback was registered.
     */
    function undock(rect = null){
        if (!mDocked) return;
        const redock = mDockHooks && mDockHooks.onRedock;
        mDocked = false;
        mDockHooks = null;
        interior.classList.remove('interior-style--docked');
        mWindow.insertBefore(interior, hdr);
        mWindow.style.display = '';
        if (rect) {
            if (rect.width)  mWindow.style.width  = rect.width;
            if (rect.height) mWindow.style.height = rect.height;
            if (rect.left)   mWindow.style.left   = rect.left;
            if (rect.top)    mWindow.style.top    = rect.top;
        }
        if (redock) {
            if (!mDockBtn) {
                mDockBtn = document.createElement('button');
                mDockBtn.type = 'button';
                mDockBtn.className = 'dock-button-style';
                mDockBtn.textContent = '\u2199';
                mDockBtn.title = 'Dock back into sidebar';
                mDockBtn.setAttribute('aria-label', 'Dock back into sidebar');
                mDockBtn.onpointerdown = (e) => e.stopPropagation();
                hdr.appendChild(mDockBtn);
            }
            mDockBtn.style.display = '';
            mDockBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                redock();
            };
        }
        setVisible(true);
        notifyResized();
    }

    let myself = {
        header:   hdr,
        button:   btn,
        wnd:      mWindow,
        interior: interior,
        titleDiv:  titleP,   // exposed so callers can apply flex/overflow tweaks
        grip:      grip,
        storageId: storageId,
        setTitle:   setTitle,
        getTitle:   getTitle,
        setVisible: setVisible,
        isVisible:  isVisible,
        isDocked:   isDocked,
        dockInto:   dockInto,
        undock:     undock,
        notifyResized: notifyResized,
        raise:      raise,
        setInteriorSize: setInteriorSize,
        clamp:      clamp,
        onMove:     myOnMove,
        canClose:   canClose,
        isDialog:   isDialog,
        modal:      modal,
        alwaysOnTop: alwaysOnTop,
        background: background,
        alwaysVisible: alwaysVisible,
    };

    /*
     * One pointer-capture drag helper serves both the header (move) and the
     * grip (resize). Capture means the gesture cannot be lost to the interior,
     * an iframe, or the page, and needs no document-level listeners to clean
     * up afterwards. The header and grip carry touch-action:none in CSS, so a
     * finger drags the window instead of scrolling the page; the interior
     * deliberately does not, so its content still scrolls.
     */
    function pointerDrag(el, onDrag, ignoreSelector){
        el.addEventListener('pointerdown', (e) => {
            if(e.button !== undefined && e.button !== 0) return;
            // a control living on the drag surface keeps its own click
            if(ignoreSelector && e.target !== el && e.target.closest?.(ignoreSelector)) return;
            raise();
            const x0 = e.clientX, y0 = e.clientY;
            const start = onDrag(null);          // null asks for the start state
            const move = (ev) => onDrag({ dx: ev.clientX - x0, dy: ev.clientY - y0, start });
            const up = () => {
                el.removeEventListener('pointermove', move);
                el.removeEventListener('pointerup', up);
                el.removeEventListener('pointercancel', up);
                saveSize();
            };
            el.addEventListener('pointermove', move);
            el.addEventListener('pointerup', up);
            el.addEventListener('pointercancel', up);
            try { el.setPointerCapture(e.pointerId); } catch (err) { /* untracked pointer */ }
            e.preventDefault();
        });
    }

    pointerDrag(hdr, (m) => {
        if(!m) return currentPos();
        let box = containerBox();
        let newLeft = Math.min(Math.max(0, m.start.left + m.dx), Math.max(0, box.w - mWindow.offsetWidth));
        let newTop  = Math.min(Math.max(0, m.start.top  + m.dy), Math.max(0, box.h - hdr.offsetHeight));
        mWindow.style.left = newLeft + 'px';
        mWindow.style.top  = newTop + 'px';
        myOnMove();
    }, HEADER_CONTROLS);

    if(grip){
        pointerDrag(grip, (m) => {
            if(!m) return currentSize();
            let box = containerBox();
            let pos = currentPos();
            let w = Math.min(Math.max(minW, m.start.w + m.dx), Math.max(minW, box.w - pos.left));
            mWindow.style.width = w + 'px';
            if(!resizeHeight) return;
            let h = Math.min(Math.max(minH, m.start.h + m.dy), Math.max(minH, box.h - pos.top));
            mWindow.style.height = h + 'px';
        });
    }

    // clicking anywhere in a window raises it, not just the header — capture
    // phase, so it wins even when the target stops propagation
    mWindow.addEventListener('pointerdown', raise, true);

    // Property assignments, not addEventListener: FolderPickerDialog replaces
    // button.onclick to route the close button into its own cancel flow, and
    // an assignment is what lets a consumer take the handler over rather than
    // stack a second one on top of ours.
    btn.onpointerdown = function(e){
        if(DEBUG)console.log('buttonDown(e)');
        e.stopPropagation();     // must not start a header drag
    };
    btn.onclick = function(e){
        e.preventDefault();
        if(DEBUG)console.log('closeElement()', myself);
        setVisible(false);
    };

    container.appendChild(mWindow);

    /*
     * The ResizeObserver is the one notifier for size changes however they
     * happen — the grip, a stylesheet, a programmatic set — which is how
     * consumers rely on onResize (a GUI panel re-syncing its width, a canvas
     * re-fitting). It also persists, so geometry survives without every code
     * path remembering to save.
     */
    if(onResize || storageName) {
        if(DEBUG)console.log('setting ResizeObserver for : ', titleText, storageId);
        new ResizeObserver((entries) => {
            if(onResize) onResize(entries);
            saveSize();
        }).observe(mWindow);
    }

    manager.addElement(myself);
    clamp();

    return myself;
}

/**
 * popup menu items (PopupMenu) for the windows, each checked while its window
 * shows: entries [{ label, title, window }, { separator: true }], window an
 * internal window or an object acting as one ({ wnd, isVisible(),
 * setVisible(visible) }); after them, under their titles, the page's other
 * windows and panels. An item shows a hidden window, brings a covered one to
 * the top and hides one that nothing covers. An entry without a window is
 * left out, and so is a separator with no item before or after it.
 * options.omit: windows kept out of the menu (another menu opens them)
 */
function windowMenuItems(entries, options = {}){
    const manager = getWindowManager();
    const named = new Set([...entries, ...(options.omit || []).map(window => ({ window }))]
                          .map(e => e.window?.wnd).filter(Boolean));
    const others = manager.panels().filter(w => !named.has(w.wnd))
                          .map(w => ({ label: w.titleDiv.textContent, window: w }))
                          .sort((a, b) => a.label.localeCompare(b.label));
    const all = [...entries, { separator: true }, ...others];
    const items = all.filter(e => e.separator || e.window).map(e => (e.separator ? { separator: true } : {
        label:   e.label,
        title:   e.title,
        checked: e.window.isVisible(),
        action:  () => e.window.setVisible(!e.window.isVisible() || manager.isCovered(e.window.wnd)),
    }));
    return items.filter((it, i) => !it.separator || (i > 0 && i < items.length - 1 && !items[i + 1].separator));
}

/**
 * Non-destructively clear persisted geometry/visibility keys for the given
 * InternalWindow storageIds (never touches document folder handles or IndexedDB).
 */
function resetWindowLayouts(storageIds = []) {
    try {
        for (const id of storageIds) {
            if (!id) continue;
            window.localStorage.removeItem(id + '_params');
            window.localStorage.removeItem(id + '_visible');
            window.localStorage.removeItem(id + '_closed');
        }
    } catch (e) { /* storage unavailable */ }
}

export {
    createInternalWindow,
    windowMenuItems,
    resetWindowLayouts,
};
