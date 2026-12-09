import {
    
    createInternalWindow,
    createImageButton,
    hasOsFiles,
    
} from './modules.js';

const DEBUG = false;
const MYNAME = 'ImageSelector';

// the panels' colour (dat-gui-mod.css), as every window
const defaultBackgroundColor = 'var(--background-color, #f9f9f9)';
const IMG_MARGIN = '10';
const DEFAULT_TMB_SIZE = 128;
const PX = 'px';
const DEFAULT_TITLE = 'items';
const DEFAULT_WIDTH = '400px';
const DEFAULT_HEIGHT = '400px';
const DEFAULT_LEFT = '10px';
const DEFAULT_TOP = '10px';
const EXT_JSON = '.json';
const EXT_PNG = '.png';
const DEFAULT_THUMB_URL = 'images/ui/btn_no_image.png';

//  
//  param.onSelect - call back when image is selected (single click)
//  param.onDoubleClick - call back when image is double clicked (opened) 
//  param.onFilesDrop - optional (dataTransfer) => void overriding built-in drop handling
//  param.acceptDrops - false to let OS file drops bubble up instead of being handled here
//  param.startVisible - optional boolean forwarded to createInternalWindow
//  param.height   in string in CSS format 
//  param.width
//  param.left
//  param.top 
//  param.title
// 
//
function createImageSelector(param = {}){
    
    let myself = {
       addItems:         addItems,
       updateItem:       updateItem,
       findItem:         findItem,
       addFiles:         addFiles,
       setGroup:         setGroup,
       updateGroupItem:  updateGroupItem,
       removeGroup:      removeGroup,
       setMainHeader:    setMainHeader,
       setEmptyState:    setEmptyState,
       setVisible:       setVisible,
       isVisible:        () => intWin.isVisible(),
       getWindow:        () => intWin,
       selectItem:       selectItem,
       clear:            clear,
       removeItem:       removeItem,
       setTitle:         (t) => intWin.setTitle(t),
       /** Returns the title-bar DOM element so callers can inject extra buttons. */
       getHeader:        ()  => intWin.header,
       /** Returns the title <div> so callers can apply flex/overflow tweaks. */
       getTitleDiv:      ()  => intWin.titleDiv,
       getInterior:      ()  => intWin.interior,
       updateBgSettings: updateBgSettings,
    };
    
    let onSelect = param.onSelect || onSelectDefault;
    let onContextMenu = param.onContextMenu || null;
    let onDoubleClick = param.onDoubleClick || null;
    let onFilesDrop = param.onFilesDrop || null;
    let acceptDrops = param.acceptDrops !== false;
    let docWidth = (document.body.clientWidth || 200);
    let width = (param.width) || DEFAULT_WIDTH;
    let height = (param.height) || DEFAULT_HEIGHT;
    let top = (param.top) || DEFAULT_TOP;
    let left = (param.left) || DEFAULT_LEFT;
    let title = (param.title) || DEFAULT_TITLE;
    let tmbSize = DEFAULT_TMB_SIZE;
    let mFilesFilter = (param.filesFilter )? (param.filesFilter) : createDefaultImageFilesFilter();
    
    let intWin = createInternalWindow({
                                        width:width, 
                                        height: height,
                                        left: left, 
                                        top: top,
                                        title: title,
                                        canClose: true,
                                        canResize: true,
                                        storageId: param.storageId,
                                        startVisible: param.startVisible,
                                        });    
    
    let div = document.createElement('div');
    let ds = div.style;
    ds.position = 'absolute';
    ds.backgroundColor = defaultBackgroundColor;
    ds.width = '100%';
    ds.height = '100%';
    ds.overflow = 'auto'; 
    ds.boxSizing = 'border-box';
    
    let mDragDepth = 0;
    if (acceptDrops) {
        div.addEventListener('dragover',  onDragOver);
        div.addEventListener('drop',      onDragDrop);
        div.addEventListener('dragenter', onDragEnter);
        div.addEventListener('dragleave', onDragLeave);
    }
    // Prevent any img element inside the dialog from initiating a browser drag
    // (e.g. dragging a thumbnail and dropping it back onto the dialog).
    div.addEventListener('dragstart', evt => evt.preventDefault());
    
    let mCurrentSelect = null;
    let interior = intWin.interior;
    interior.style.overflowY = "auto";
    interior.style.overflowX = "hidden";
    interior.appendChild(div);

    // Structured containers inside the scrollable panel:
    //  1. groupsHost   — optional named group sections (e.g. 'uploaded')
    //  2. mainSection  — optional header + main tile grid (disk folder / default items)
    //  3. emptyStateEl — optional empty-state message & action button
    const groupsHost = document.createElement('div');
    groupsHost.className = 'thumbnail-groups';
    div.appendChild(groupsHost);

    const mainSection = document.createElement('div');
    mainSection.className = 'thumbnail-group thumbnail-group--main';
    div.appendChild(mainSection);

    const mainHeaderEl = document.createElement('div');
    mainHeaderEl.className = 'thumbnail-group__header';
    mainHeaderEl.style.display = 'none';
    const mainChevronEl = document.createElement('span');
    mainChevronEl.className = 'thumbnail-group__chevron';
    mainChevronEl.textContent = '\u25BE';
    const mainTitleEl = document.createElement('span');
    mainTitleEl.className = 'thumbnail-group__title';
    mainHeaderEl.append(mainChevronEl, mainTitleEl);
    mainSection.appendChild(mainHeaderEl);

    const mainGrid = document.createElement('div');
    mainGrid.className = 'thumbnail-group__grid';
    mainSection.appendChild(mainGrid);

    let mMainCollapsed = false;
    mainHeaderEl.addEventListener('click', () => {
        mMainCollapsed = !mMainCollapsed;
        mainGrid.style.display = mMainCollapsed ? 'none' : '';
        mainChevronEl.textContent = mMainCollapsed ? '\u25B8' : '\u25BE';
    });

    const emptyStateEl = document.createElement('div');
    emptyStateEl.className = 'thumbnail-empty';
    emptyStateEl.style.display = 'none';
    div.appendChild(emptyStateEl);

    let mImageItemElems = [];  
    const mGroups = new Map();  // groupId -> { el, header, chevron, titleEl, countEl, actionsEl, grid, elems, collapsed }
    
    const bgColorKey = param.storageId ? (param.storageId + '_bgColor') : 'fileDialog_bgColor';
    const bgCheckerKey = param.storageId ? (param.storageId + '_bgChecker') : 'fileDialog_bgChecker';
    let mBgColor = localStorage.getItem(bgColorKey) ?? '#ffffff';
    let mBgChecker = (localStorage.getItem(bgCheckerKey) ?? 'false') === 'true';

    function applyThumbnailBg(img) {
        if (img.classList.contains('folder-thumbnail')) return;
        if (mBgChecker) {
            img.style.backgroundImage = 'conic-gradient(#ccc 25%, #fff 0 50%, #ccc 0 75%, #fff 0)';
            img.style.backgroundSize = '16px 16px';
            img.style.backgroundColor = '#fff';
        } else {
            img.style.backgroundImage = 'none';
            img.style.backgroundColor = mBgColor;
        }
    }

    function updateBgSettings(color, checker) {
        mBgColor = color;
        mBgChecker = checker;
        localStorage.setItem(bgColorKey, color);
        localStorage.setItem(bgCheckerKey, checker ? 'true' : 'false');
        // Apply background mode to all current non-folder thumbnails
        div.querySelectorAll('.thumbnail-image').forEach(img => {
            applyThumbnailBg(img);
        });
    }
    
    
    function setVisible(visible){
       intWin.setVisible(visible);
    }

    function setDropHighlight(active) {
        div.classList.toggle('thumbnail-drop-active', !!active);
    }
    
    function onDragDrop(evt){
        
        if(DEBUG)console.log(`${MYNAME}.onDragDrop():`, evt);
        mDragDepth = 0;
        setDropHighlight(false);

        // Only handle drops that originate from the OS file system.
        // Browser-internal drags (page images, buttons, links) carry 'text/html'.
        if (!hasOsFiles(evt.dataTransfer)) return;

        evt.stopPropagation();
        evt.preventDefault();

        if (onFilesDrop) {
            onFilesDrop(evt.dataTransfer);
            return;
        }

        var dt = evt.dataTransfer;
        var files = dt.files;
        addFiles(files);
                        
    }

    function addFiles(files){
        if(mFilesFilter){
           if(DEBUG)console.log(`${MYNAME}.addFiles(): `, files);
           let imgItems = mFilesFilter.getImageItems(files);
           addItems(imgItems);
        }  else {
           console.warn("can't add files because mFilesFilter isn't defined"); 
        }            
    }

    function appendItemTo(container, elemList, item) {
        let elem = null;
        if (item.file) {
            if (DEBUG) console.log("image from file:", item.file);
            elem = createImageItemElem({ file: item.file, onClick: onImageClick, onContextMenu: onImageContextMenu, onDoubleClick: onImageDoubleClick, userData: item.data, tmbSize: tmbSize });
        } else if (item.url) {
            if (DEBUG) console.log("image from url:", item.url);
            elem = createImageItemElem({ url: item.url, onClick: onImageClick, onContextMenu: onImageContextMenu, onDoubleClick: onImageDoubleClick, userData: item.data });
        } else if (item.tmb) {
            if (DEBUG) console.log("image from thumbnail:", item.tmb);
            elem = createImageItemElem({ tmb: item.tmb, onClick: onImageClick, onContextMenu: onImageContextMenu, onDoubleClick: onImageDoubleClick, userData: item.data });
        } else {
            if (DEBUG) console.log("unable to create imageItemElement for item:", item);
            return;
        }
        if (!(item.data && item.data.isFolder)) {
            const img = elem.elem.querySelector('.thumbnail-image');
            if (img) applyThumbnailBg(img);
        }
        container.appendChild(elem.elem);
        elemList.push(elem);
    }

    function sortImageItems(imageItems) {
        imageItems.sort((e, f) => {
            let dataE = e.data;
            let dataF = f.data;
            let nameE = dataE.getName ? dataE.getName() : dataE.name;
            let nameF = dataF.getName ? dataF.getName() : dataF.name;
            if (nameE < nameF) return -1;
            if (nameE > nameF) return 1;
            return 0;
        });
    }
    
    function onDragOver(evt){
        if (!hasOsFiles(evt.dataTransfer)) return;
        evt.stopPropagation();
        evt.preventDefault();
        evt.dataTransfer.dropEffect = 'copy';
    }
    
    function onDragEnter(evt){
        if(DEBUG)console.log(`${MYNAME}.onDragEnter():`, evt);
        if (!hasOsFiles(evt.dataTransfer)) return;
        mDragDepth++;
        setDropHighlight(true);
        evt.stopPropagation();
        evt.preventDefault();
    }
    function onDragLeave(evt){
        if(DEBUG)console.log(`${MYNAME}.onDragLeave():`, evt);
        if (!hasOsFiles(evt.dataTransfer)) return;
        mDragDepth = Math.max(0, mDragDepth - 1);
        if (mDragDepth === 0) setDropHighlight(false);
        evt.stopPropagation();
        evt.preventDefault();
    }
    
    //
    // imageItems is array of imageItem 
    // imageItem : {tmb: bitmap, data: userData}
    //     
    // 
    function addItems(imageItems, options = {}){
        
        if(DEBUG)console.log(`${MYNAME}.ImageSelector.addItems()`, imageItems);
        const list = Array.from(imageItems || []);
        if (!options.noSort) {
            sortImageItems(list);
        }

        for (let i = 0; i < list.length; i++) {
            appendItemTo(mainGrid, mImageItemElems, list[i]);
        }
        
    }

    /**
     * Create or replace a named collapsible group section above the main grid
     * (e.g. 'uploaded' for dropped / file-picker-added items).
     */
    function setGroup(groupId, opts = {}) {
        const {
            title: groupTitle = groupId,
            items = [],
            collapsible = true,
            expand = false,
            noSort = false,
            onClear = null,
            onAdd = null,
        } = opts;

        let rec = mGroups.get(groupId);
        if (!rec) {
            const el = document.createElement('div');
            el.className = 'thumbnail-group';
            el.dataset.group = groupId;

            const header = document.createElement('div');
            header.className = 'thumbnail-group__header';

            const chevron = document.createElement('span');
            chevron.className = 'thumbnail-group__chevron';
            chevron.textContent = '\u25BE';

            const titleEl = document.createElement('span');
            titleEl.className = 'thumbnail-group__title';

            const countEl = document.createElement('span');
            countEl.className = 'thumbnail-group__count';

            const actionsEl = document.createElement('div');
            actionsEl.className = 'thumbnail-group__actions';

            header.append(chevron, titleEl, countEl, actionsEl);

            const grid = document.createElement('div');
            grid.className = 'thumbnail-group__grid';

            el.append(header, grid);
            groupsHost.appendChild(el);

            rec = { el, header, chevron, titleEl, countEl, actionsEl, grid, elems: [], collapsed: false };
            mGroups.set(groupId, rec);

            header.addEventListener('click', (e) => {
                if (!collapsible) return;
                if (e.target.closest?.('.thumbnail-group__actions')) return;
                rec.collapsed = !rec.collapsed;
                rec.grid.style.display = rec.collapsed ? 'none' : '';
                rec.chevron.textContent = rec.collapsed ? '\u25B8' : '\u25BE';
            });
        }

        if (expand && rec.collapsed) {
            rec.collapsed = false;
            rec.grid.style.display = '';
            rec.chevron.textContent = '\u25BE';
        }
        rec.chevron.style.display = collapsible ? '' : 'none';
        rec.titleEl.textContent = groupTitle;
        rec.countEl.textContent = `(${items.length})`;

        rec.actionsEl.replaceChildren();
        if (onAdd) {
            const addBtn = document.createElement('button');
            addBtn.type = 'button';
            addBtn.className = 'thumbnail-group__btn';
            addBtn.textContent = '+ Add\u2026';
            addBtn.title = 'Add more files';
            addBtn.addEventListener('click', (e) => { e.stopPropagation(); onAdd(); });
            rec.actionsEl.appendChild(addBtn);
        }
        if (onClear) {
            const clrBtn = document.createElement('button');
            clrBtn.type = 'button';
            clrBtn.className = 'thumbnail-group__btn';
            clrBtn.textContent = 'Clear';
            clrBtn.title = `Clear ${groupTitle}`;
            clrBtn.addEventListener('click', (e) => { e.stopPropagation(); onClear(); });
            rec.actionsEl.appendChild(clrBtn);
        }

        // Clear selection reference if it pointed into this group before rebuild
        if (mCurrentSelect && rec.elems.includes(mCurrentSelect)) {
            mCurrentSelect = null;
        }
        rec.grid.replaceChildren();
        rec.elems = [];

        const list = Array.from(items);
        if (!noSort) sortImageItems(list);
        for (let i = 0; i < list.length; i++) {
            appendItemTo(rec.grid, rec.elems, list[i]);
        }
    }

    function updateGroupItem(groupId, imageItem) {
        const rec = mGroups.get(groupId);
        if (!rec) return;
        const found = findInList(rec.elems, imageItem.data, true);
        if (found) {
            found.setThumbnail(imageItem.tmb);
            found.setUserData(imageItem.data);
        }
    }

    function removeGroup(groupId) {
        const rec = mGroups.get(groupId);
        if (!rec) return;
        if (mCurrentSelect && rec.elems.includes(mCurrentSelect)) {
            mCurrentSelect = null;
        }
        rec.el.remove();
        mGroups.delete(groupId);
    }

    function setMainHeader(headerTitle) {
        if (headerTitle) {
            mainTitleEl.textContent = headerTitle;
            mainHeaderEl.style.display = '';
        } else {
            mainHeaderEl.style.display = 'none';
            mMainCollapsed = false;
            mainGrid.style.display = '';
            mainChevronEl.textContent = '\u25BE';
        }
    }

    function setEmptyState(message, actionLabel = null, onAction = null) {
        emptyStateEl.replaceChildren();
        if (!message) {
            emptyStateEl.style.display = 'none';
            return;
        }
        const p = document.createElement('div');
        p.className = 'thumbnail-empty__msg';
        p.textContent = message;
        emptyStateEl.appendChild(p);
        if (actionLabel && onAction) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'thumbnail-empty__btn';
            btn.textContent = actionLabel;
            btn.addEventListener('click', onAction);
            emptyStateEl.appendChild(btn);
        }
        emptyStateEl.style.display = '';
    }

    function findInList(list, data, silent = false) {
        let name = data.getName ? data.getName() : data.name;
        let foundItem = list.find(e => e.getUserData() === data)
            || list.find(e => {
                let ud = e.getUserData();
                return !!(name && ud && ud.getName && name === ud.getName());
            });
        if (foundItem) return foundItem;
        if (!silent) {
            console.warn(`${MYNAME}.imageItem not found for `, data);
        }
        return null;
    }

    function updateItem(imageItem){
        
        if(DEBUG)console.log(`${MYNAME}.updateItem(): `, imageItem);
        let foundItem = findItem(imageItem.data);
        if(foundItem) {
            if(DEBUG)console.log('found item: ', foundItem); 
            if(DEBUG)console.log('replacing with: ', imageItem); 
            foundItem.setThumbnail(imageItem.tmb);
            foundItem.setUserData(imageItem.data);
            
        }            
        
    }

    function findItem(data, silent = false){
        return findInList(mImageItemElems, data, silent);
    }

    //
    //  remove all main-grid elements (named groups are kept until removed explicitly)
    //
    function clear(){
        
        if (mCurrentSelect && mImageItemElems.includes(mCurrentSelect)) {
            mCurrentSelect = null;
        }
        mainGrid.replaceChildren();
        mImageItemElems = [];
        
    }

    //
    //  remove single image item element from the main grid
    // 
    function removeItem(data){
        
        let imgItemElem = findItem(data);
        
        if(imgItemElem){
            if (mCurrentSelect === imgItemElem) mCurrentSelect = null;
            // remove from DOM
            imgItemElem.elem.remove();
            // remove from array of items 
            let index = mImageItemElems.indexOf(imgItemElem);
            mImageItemElems.splice(index, 1);
        }
    }

    //
    //  it is called by all image items in onClick event 
    //
    function onImageClick(imgItemElem){
        
        if(DEBUG)console.log(`${MYNAME}.onImageClick():`, imgItemElem);
        if(mCurrentSelect) {
            mCurrentSelect.setSelected(false);
        } 
        mCurrentSelect = imgItemElem;
        mCurrentSelect.setSelected(true);
        
        onSelect(imgItemElem.getUserData());
    }

    //
    //  double click on an item opens it (enters a folder, loads a file);
    //  the clicks that precede the dblclick event have selected it already
    //
    function onImageDoubleClick(imgItemElem){
        if(DEBUG)console.log(MYNAME + '.onImageDoubleClick():', imgItemElem);
        if (onDoubleClick) {
            onDoubleClick(imgItemElem.getUserData());
        }
    }

    function onImageContextMenu(imgItemElem, event){
        if(DEBUG)console.log(`${MYNAME}.onImageContextMenu():`, imgItemElem);
        if (onContextMenu) {
            // the menu acts on this item: show that by selecting it
            selectItem(imgItemElem);
            onContextMenu(imgItemElem.getUserData(), event);
        }
    }

    function selectItem(imgItemElem){
        if(DEBUG)console.log('ImageSelector.selectItem():', imgItemElem);
        if(mCurrentSelect) {
            mCurrentSelect.setSelected(false);
        } 
        //TODO - which button represents item
        mCurrentSelect = imgItemElem;
        mCurrentSelect.setSelected(true);
        
    }

    function onSelectDefault(imageData){
        if(DEBUG)console.log(`${MYNAME}.onSelectDefault():`, imageData);
    }
    
    return myself;

} // function createImageSelector()

//
// makes imageItem array out of array of files 
// this filter tests if the file is image file 
//
function createDefaultImageFilesFilter(){
    
    function getImageItems(files){
        
        //var count = files.length;
        if(DEBUG)console.log(`${MYNAME}.DefaultImageFilesFilter.getImageItems(), files: `, files);
        
        let items = [];
        for (var i = 0; i < files.length; i++) {
            let file = files[i];
          if(DEBUG)console.log("file:", file);
          if(file.type.startsWith('image/'))
            items.push({name: file.name, file: file, data: file});
        } 

        return items;
               
    }
    
    return {
        getImageItems: getImageItems,
    }
} // function createDefaultImageFilesFilter(){ 

// used to filter dropped files into sensible data 
// 
// this filter pairs .json file and corresponding thumbnail .json.png file into 
// single ImageItem 
// if json file has no thumbnail it creates default thumbnail 
// 
function createPresetsFilesFilter(){

    function getImageItems(fileList){
        
        var count = fileList.length;
        if(DEBUG)console.log(`${MYNAME}.PresetsFileFilter.getImageItems(), fileList: `, fileList);
        let files = [];
        for (var i = 0; i < fileList.length; i++) {
            files.push(fileList[i]);
        }
        
        let items = [];
        for (var i = 0; i < files.length; i++) {
            let file = files[i];
            if(file.name.endsWith(EXT_JSON)){
                
                if(DEBUG)console.log(`${MYNAME}.PresetsFileFilter.getImageItems() json file:`, file);
                
                let tmbName = file.name + EXT_PNG;
                let binName = file.name + '.bin';
                
                let fileName = stripExtension(getFileName(file.name));
                let getName = (()=>fileName);
                
                let tmbFile = files.find((f) => {return (f.name === tmbName);});
                let binFile = files.find((f) => {return (f.name === binName);});
                
                if(tmbFile) {
                    
                    items.push({file: tmbFile, data: {jsonFile:file, tmbFile:tmbFile, binFile:binFile, getName:getName}});
                    
                } else {
                    
                    items.push({tmb: DEFAULT_THUMB_URL, data: {jsonFile:file, binFile:binFile, getName:getName}});
                    
                }
            }
        } 

        return items;
               
    }
    
    return {
        getImageItems: getImageItems,
    }    
} // function createPresetsFilesFilter()


//
//   
//
function createImageItemElem(options){
    
    let url = options.url;
    let tmb = options.tmb;
    let file = options.file;
    
    let tmbSize = options.tmbSize;
    let userData = options.userData;
    let onClick = options.onClick;
    let onContextMenu = options.onContextMenu;
    let onDoubleClick = options.onDoubleClick;
    
    
    let doc = document;        
    
    let container = doc.createElement('div');
    container.classList.add('thumbnail-container');
    
    let imgElem = doc.createElement('img');
    imgElem.loading = 'lazy';
    imgElem.decoding = 'async';
    if(tmb){
        imgElem.setAttribute('src',tmb);        
    } else if(url){
        imgElem.setAttribute('src',url);
    } else if(file) {
        createImageBitmap(file).then(onImgLoaded);        
        function onImgLoaded(loadedImage){         
            if(DEBUG)console.log('onImgLoaded(): ', loadedImage); 
            imgElem.setAttribute('src', createTmb(loadedImage,tmbSize)); 
        }                    
    }
    
    imgElem.classList.add('thumbnail-image');
    // Suppress browser default image-drag. draggable=false is ignored by Chrome
    // for <img>; a dragstart handler is the definitive fix.
    imgElem.addEventListener('dragstart', evt => evt.preventDefault());
    if (userData && userData.isFolder) {
        imgElem.classList.add('folder-thumbnail');
    }
    
    // click, double click and the context menu act on the whole tile,
    // the caption included
    container.addEventListener("click", myOnClick);
    if (onDoubleClick) {
        container.addEventListener("dblclick", myOnDoubleClick);
    }
    if (onContextMenu) {
        container.addEventListener("contextmenu", myOnContextMenu);
    }
    
    container.appendChild(imgElem);
    let caption = doc.createElement('div');
    caption.classList.add('thumbnail-caption');
    let fullText = "";
    if(url){ 
        fullText = getFileName(url);
    } else if(tmb) {
        fullText = userData.getName();
    } else if(file){
        fullText = file.name; 
    }
    
    let displayName = fullText;
    if (displayName.endsWith('.json.png')) {
        displayName = displayName.slice(0, -9);
    }
    
    caption.appendChild(doc.createTextNode(displayName));
    container.setAttribute('title', displayName);
    
    container.appendChild(caption);
    
    function myOnClick(){
        
        if(DEBUG)console.log(`${MYNAME}.onClick() userData: `, userData);
        if(onClick) onClick(myself);
        
    }
    
    function myOnDoubleClick(){
        if(DEBUG)console.log(MYNAME + '.onDoubleClick() userData: ', userData);
        if(onDoubleClick) onDoubleClick(myself);
    }

    function myOnContextMenu(e){
        e.preventDefault();
        if(onContextMenu) onContextMenu(myself, e);
    }
    
    function setSelected(state){
        
       if(state) container.classList.add('selected');
       else      container.classList.remove('selected');
       
    }
    
    //
    //  the text under the image, and the tooltip of the tile
    //
    function setCaption(text){
        caption.textContent = text;
        container.setAttribute('title', text);
    }

    function setUserData(data){
       if(DEBUG)console.log(`${MYNAME}.setUserData() userData: `, data);
       userData = data;
    }

    function getUserData(){
       if(DEBUG)console.log(`${MYNAME}.getUserData() userData: `, userData);
       return userData;
    }
    
    function setThumbnail(thumbnail){
        
        imgElem.setAttribute('src', thumbnail);
        
    }
    
    let myself = 
    {
        elem:           container,
        setSelected:    setSelected,
        setThumbnail:   setThumbnail,
        setCaption:     setCaption,
        setUserData:    setUserData, 
        getUserData:    getUserData, 
    };
    
    return myself;
    
} // function createImageItemElem(options){
    


//
//  create thumbnail of given size and return as data url
//
function createTmb(img, tmbSize){

    const canvas = document.createElement("canvas");
    const size = tmbSize;
    
    canvas.width = size; // the size, not the style
    canvas.height = size;
    let sizeX = size;
    let sizeY = size;
    let offsetX = 0;
    let offsetY = 0;
    if(img.width >= img.height){
        sizeY = ((size*img.height)/img.width);
        offsetY = (size - sizeY)/2;
    } else {
        sizeX = ((size*img.width)/img.height);
        offsetX = (size - sizeX)/2;            
    }
    const ctx = canvas.getContext('2d');
    
    ctx.drawImage(img, offsetX, offsetY, sizeX, sizeY);
    
    let url = canvas.toDataURL();
    canvas.remove();
    return url;
}

//
//  return file name without extension 
//
function stripExtension(fullName){
    
    let dotIndex = fullName.lastIndexOf('.');
    if(dotIndex >= 0) 
        return fullName.substring(0, dotIndex);
    else
        return fullName;
        
}

function getFileName(path){

  return path.split('/').pop();
    
}

export {
    createImageSelector,
    createPresetsFilesFilter,
    createDefaultImageFilesFilter,
}
