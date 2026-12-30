import {
    getParamValues,
    writeFile,
    BinaryStore,
    BinaryLoader,
    directoryPickerOptions,
} from './modules.js';


const EXT_JSON = '.json';
const EXT_JSON_BIN = '.json.bin';
const EXT_JSON_PNG = ".json.png";
const EXT_PNG = '.png';
const EXT_JPEG = '.jpg';
const TMB_EXT = EXT_PNG;
const TYPE_PNG = 'image/png';
const TMB_TYPE = TYPE_PNG;



const DEFAULT_THUMB_URL = 'images/ui/btn_no_image.png';

function getFileName(path){
    
    let dot = path.lastIndexOf('.');
    let slash = path.lastIndexOf('/');
    
    return path.substring(slash, dot);
    
}

const DEBUG = true;
const DEFAULT_DOC_FOLDER_ID = 'doc_folder_id';


//let selectedFolder = null;

const MYNAME = 'Document';

// ── Global current-document accessor ─────────────────────────────────────────
//
// Set to the active document just before any getParamValues / setParamValues
// traversal so that ParamCustom implementations can call getCurrentDocument()
// to obtain the active BinaryStore (save) or BinaryLoader (load).

let _currentDocument = null;

/**
 * Returns the document that is currently being saved or loaded, or null.
 * Call from within a ParamCustom getValue() / setValue() to access binary data.
 *
 * @returns {object|null}  The active document, or null outside a save/load.
 */
function getCurrentDocument() {
    return _currentDocument;
}

// ─────────────────────────────────────────────────────────────────────────────

//
//
//
function getDocumentHandler(options){
    
    if(DEBUG)console.log(`${MYNAME}.getDocumentHandler()`, options);
    let mDocFolderId = (options.docFolderId)? options.docFolderId: DEFAULT_DOC_FOLDER_ID;
    let mWritableFolderHandle = null;
    
    //
    //
    //
    function createDocument(docData = {}){
                   
        if(DEBUG)console.log(`${MYNAME}.createDocument()`, docData);
        if(DEBUG)console.trace();
        
        let docName = 'unnamed';
        let jsonFile = docData.jsonFile;
        let docParams = docData.params;
        let jsonText = docData.jsonText;
        let thumbMaker = docData.thumbMaker;
        let docTmb = docData.tmb;
        let mAppInfo = docData.appInfo;
        // Live config reference (preferred) or static fallback
        const mRendererConfig    = docData.rendererConfig ?? null;
        const _useBinaryFallback = !!docData.useBinaryFiles;

        // Document origin — set when loaded from a local FileSystem handle.
        // null means the doc came from a URL/sample and cannot be overwritten in-place.
        let mOriginFolderHandle = docData.originFolderHandle ?? null;
        let mOriginFileName     = docData.originFileName     ?? null;

        // Returns the current useBinaryStorage value — live if config is available.
        function getUseBinaryFiles() {
            return mRendererConfig ? mRendererConfig.useBinaryStorage : _useBinaryFallback;
        }

        // Active binary store/loader — non-null only during beginSave/beginLoad
        let _activeStore  = null;
        let _activeLoader = null;
        
        if(DEBUG)console.log(`${MYNAME} appInfo: `, mAppInfo);
        
        if(docData.jsonFile){
            
            docName = getFileName(docData.jsonFile.name);
            if(DEBUG)console.log('docName: ', docName);        
            
        } else if(docData.name){
            
            docName = docData.name;
            
        }
        
        let myself = {
            isDocument:   true,
            getName:      () => docName,
            setName:      setName,
            getJsonText:  ()=>jsonText,
            getJsonFile:  ()=>jsonFile,
            getImageItem: getImageItem,
            clone:        clone,
            save:         save,
            getTmb:       () => docTmb,   
            appInfo:      mAppInfo,

            // ── Binary accessors (valid only inside beginSave / beginLoad) ───

            /** Active BinaryStore during a save traversal, otherwise null. */
            getBinaryStore:  () => _activeStore,

            /** Active BinaryLoader during a load traversal, otherwise null. */
            getBinaryLoader: () => _activeLoader,

            // ── Origin (set when doc was opened from a local file handle) ────

            /** The folder this doc was loaded from; null for URL/sample docs. */
            getOriginFolderHandle: () => mOriginFolderHandle,
            /** Base filename (no .json) used for in-place overwrite saves. */
            getOriginFileName:     () => mOriginFileName,
            /** Update origin after a Save As so future Save goes directly here. */
            setOrigin(handle, name) {
                mOriginFolderHandle = handle;
                mOriginFileName     = name;
            },

            // ── Lifecycle methods used by SymRenderer during load ────────────

            /**
             * Mark the start of a load traversal with the given BinaryLoader.
             * Sets this document as the global current document.
             * @param {BinaryLoader} loader
             */
            beginLoad(loader) {
                _activeLoader  = loader;
                _currentDocument = myself;
            },

            /** Mark the end of a load traversal and clear the global reference. */
            endLoad() {
                _activeLoader    = null;
                _currentDocument = null;
            },

            /**
             * Run `fn()` synchronously with a scoped BinaryLoader (restoring any
             * prior active document/loader afterward). Used for additive imports.
             */
            withBinaryLoader(loader, fn) {
                const prevDoc = _currentDocument;
                const prevLoader = _activeLoader;
                _activeLoader = loader;
                _currentDocument = myself;
                try {
                    return fn();
                } finally {
                    _activeLoader = prevLoader;
                    _currentDocument = prevDoc;
                }
            },

            /**
             * Run `fn()` synchronously with a scoped BinaryStore (restoring any
             * prior active document/store afterward). Used for snippet exports.
             */
            withBinaryStore(store, fn) {
                const prevDoc = _currentDocument;
                const prevStore = _activeStore;
                _activeStore = store;
                _currentDocument = myself;
                try {
                    return fn();
                } finally {
                    _activeStore = prevStore;
                    _currentDocument = prevDoc;
                }
            },

            // ── Batch-test helpers ───────────────────────────────────────────

            /**
             * Binary-aware params-only write to an explicit folder.
             * Writes JSON (and, if needed, the .json.bin sidecar) but NO thumbnail.
             * Intended for use by the batch test runner (TestWriter) which manages
             * thumbnails separately.
             *
             * @param {FileSystemDirectoryHandle} folderHandle  destination folder
             * @param {string}                   baseName      filename without .json
             */
            async writeParamsTo(folderHandle, baseName) {
                const fileName = baseName + EXT_JSON;

                const store   = new BinaryStore();
                const binName = baseName + EXT_JSON_BIN;

                _activeStore     = store;
                _currentDocument = myself;
                const params = getParamValues(docParams);
                _activeStore     = null;
                _currentDocument = null;

                if (store.getChunkCount() > 0) {
                    const manifest = store.toManifest(binName);
                    const pset = { name: baseName, appInfo: mAppInfo, binary_data: manifest, params };
                    await writeFile(folderHandle, fileName, JSON.stringify(pset, null, 4));
                    await writeFile(folderHandle, binName, new Blob([store.toFileBuffer(manifest)]));
                } else {
                    const pset = { name: baseName, appInfo: mAppInfo, params };
                    await writeFile(folderHandle, fileName, JSON.stringify(pset, null, 4));
                }
            },
        };
        
        
        function setName(name){
            docName = name;
        }
        
        function getParamsAsJSON(name) {

            let pset = {
                name: name,
                appInfo: mAppInfo,
                params: getParamValues(docParams),
            };
            return JSON.stringify(pset, null, 4);

        }
        
        async function saveDocTo(name){
            
            if(DEBUG)console.log(`${MYNAME}.saveDocTo(${name})`);
            if(DEBUG)console.log(`appInfo:`, mAppInfo);

            let fileName = name + EXT_JSON;

            // Always run the serialization traversal with a BinaryStore active
            // so that custom parameters (like ParamImage) can register their binary data.
            const store   = new BinaryStore();
            const binName = name + EXT_JSON_BIN;

            // Make ourselves globally accessible and activate the store
            _activeStore     = store;
            _currentDocument = myself;

            const params = getParamValues(docParams);

            _activeStore     = null;
            _currentDocument = null;

            if (store.getChunkCount() > 0) {
                // At least one ParamCustom registered binary data — write sidecar.
                const manifest = store.toManifest(binName);
                const pset = {
                    name:        name,
                    appInfo:     mAppInfo,
                    binary_data: manifest,
                    params,
                };
                jsonText = JSON.stringify(pset, null, 4);
                await writeFile(mWritableFolderHandle, fileName, jsonText);
                const binBlob = new Blob([store.toFileBuffer(manifest)]);
                await writeFile(mWritableFolderHandle, binName, binBlob);
            } else {
                // No binary chunks registered — save as plain JSON (no empty sidecar).
                const pset = { name, appInfo: mAppInfo, params };
                jsonText = JSON.stringify(pset, null, 4);
                await writeFile(mWritableFolderHandle, fileName, jsonText);
            }

            // Save thumbnail — must complete before save() resolves so that
            // FileSelectionDialog.reload() sees the .png when it rescans the folder.
            if(thumbMaker){
                let tmbName = fileName + TMB_EXT;
                let tmbCanvas = thumbMaker.getThumbnail();
                if(DEBUG)console.log('writing thumbnail to:', tmbName);
                // Convert callback-based toBlob to a Promise so we can await it
                const blob = await new Promise(resolve =>
                    tmbCanvas.toBlob(resolve, TMB_TYPE)
                );
                await writeFile(mWritableFolderHandle, tmbName, blob);
                docTmb = tmbCanvas.toDataURL();
            }
            
            return myself;
        }
        
        function saveDocToHandle(){
            
            if(DEBUG)console.log(`${MYNAME}.saveDocToHandle() writing to jsonFile: `, jsonFile);
            if(DEBUG)console.log(`${MYNAME}.saveDocToHandle() tmbFile: `, jsonFile);
            let jsonText = getParamsAsJSON(docName);
            saveFile(jsonFile.handle, jsonText);
            
            
        }
        
        async function save(){
             
            if(DEBUG)console.log(`${MYNAME}.save() name: `, docName, ` jsonFile: `, jsonFile);
            if(jsonFile){
               jsonFile = null;
                //return;
            }            
            if(!mWritableFolderHandle){
                
                function success(fhandle){
                    mWritableFolderHandle = fhandle;
                    if(DEBUG)console.log(`${MYNAME}.save() writable folder: `, mWritableFolderHandle);
                    return saveDocTo(docName);
                } 
                function failure(){
                    console.error(`${MYNAME}.save() failed to select folder`);
                }
                
                return selectFolder().then(success, failure);            
                
            } else {
                 return saveDocTo(docName); 
            }
                            
        }
        
        //
        //  return representation suitable for ImageSelector component 
        //
        function getImageItem(){
            
            // TODO return usable data 
            return {tbm:DEFAULT_THUMB_URL, data: {json:'{}'}};
            
        }
        
     
        function clone(){
            if(DEBUG)console.log(`${MYNAME}.clone()`, mAppInfo);
            return createDocument({name: docName, 
                                    appInfo: mAppInfo,
                                    jsonText: jsonText, 
                                    params: docParams,
                                    thumbMaker: thumbMaker,
                                    rendererConfig:  mRendererConfig,
                                    useBinaryFiles:  _useBinaryFallback});
            
        }
            
             
        return myself;
        
    } // function createDocument
    
    async function selectFolder() {

        if (DEBUG)
            console.log('selectFolder()');

        //let folderHandle = await 
        let prom = showDirectoryPicker(directoryPickerOptions(mDocFolderId));//, startIn:'downloads'});

        if (DEBUG)
            console.log('selectFolder(), promice', prom);

        return prom;

    }
    
    function selectDocFolder(){
        
        function onSuccess(fhandle){
            mWritableFolderHandle = fhandle;
            if(DEBUG)console.log(`${MYNAME}.selectDocFolder() selected doc folder: `, mWritableFolderHandle);
        } 
        function onFail(){
            console.error(`${MYNAME}.selectDocFolder() failed to select folder`);
        }
        
        selectFolder().then(onSuccess, onFail);
    }
    
            
    return {
        createDocument:  createDocument,
        selectDocFolder: selectDocFolder,
        setWriteFolder(handle) {
            mWritableFolderHandle = handle;
        },
    }
    
} // function getDocumentHandler(options)


const saveFile = async ( handle, data ) =>
{
  // can't get here unless a handle was returned earlier, so no need for feature detection
  try {
    const writable = await handle.createWritable();
    await writable.write(data);
    await writable.close();
  } catch (err) {
    // Fail silently if the user has simply canceled the dialog.
    if (err.name !== 'AbortError') {
      console.error(err.name, err.message);
    }
    return { success: false };
  }
  return { success: true };
}


export {
    getDocumentHandler,
    getCurrentDocument,
};
