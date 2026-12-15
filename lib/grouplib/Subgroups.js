/*
  Subgroups.js — the subgroups folder of a colour layer (VisualizationColorSym,
  VisualizationColorTiles), wrapping the shared SubgroupChooser.js.

  The layer keeps its own `cosets` param (and `count` / `permIndex`), while this folder
  saves `{ maxIndex, subgroup }` (the catalogue name G/H[n]#k for a wallpaper group, or
  the sublib id otherwise) and follows the catalogue name across domain/group changes.
  Older documents may carry groupType, groupName, fileName and index, which are ignored:
  the group is always the one drawn.

  options:
    getGroupTables()     the renderer's makeGroupTables(), or null
    getLayerParams()     the layer's params { cosets, permIndex, useOrbit, count }
    onChange()           the layer has to be repainted
*/

import {
    DEFAULT_MAX_INDEX,
    MAX_MAX_INDEX,
    clampMaxIndex,
    makeSubgroupChooser,
    SUBGROUP_SELECT,
} from './modules.js';

const MYNAME = 'Subgroups';
const SELECT = SUBGROUP_SELECT;

function Subgroups(options = {}) {

    const mConfig = {
        maxIndex: DEFAULT_MAX_INDEX,
        subgroup: SELECT,           // the name of the subgroup selected (saved)
    };

    let mParamsInitialized = false;

    function layerParams() {
        return options.getLayerParams ? options.getLayerParams() : null;
    }

    const mChooser = makeSubgroupChooser({
        config:         mConfig,
        getGroupTables: options.getGroupTables,
        getCosetsParam: () => {
            const layer = layerParams();
            return layer ? (layer.cosets || layer.permutations || null) : null;
        },
        onApplyEntry: (entry) => {
            const layer = layerParams();
            if (!layer) return;
            if (layer.count) layer.count.setValue(entry.index);
            if (layer.permIndex) layer.permIndex.setMax(entry.index - 1);
        },
        onChange:     options.onChange,
        maxMaxIndex:  MAX_MAX_INDEX,
        names:        { maxIndex: 'Max Index', index: 'Index', subgroup: 'Subgroup' },
        followGroup:  true,
        saveSubgroup: true,
    });

    function getParams() {
        if (!mParamsInitialized) {
            mParamsInitialized = true;
            mChooser.refresh();
        }
        return mChooser.params;
    }

    /**
     * Load a document's values. The layer's cosets stay untouched, and the table of the
     * previous group is ignored until the document's group arrives (or microtask ends).
     */
    function setParamsMap(params, initialize) {
        if (!params) return;
        if (initialize) mChooser.beginDocumentLoad();
        if (params.maxIndex !== undefined) mConfig.maxIndex = clampMaxIndex(params.maxIndex);
        else if (initialize) mConfig.maxIndex = DEFAULT_MAX_INDEX;
        if (params.subgroup !== undefined || initialize) mChooser.clearUnnamed();
        if (params.subgroup !== undefined) mConfig.subgroup = String(params.subgroup) || SELECT;
        else if (initialize) mConfig.subgroup = SELECT;
        if (mParamsInitialized) mChooser.params.maxIndex.updateDisplay();
        mChooser.refresh();
    }

    return {
        getParams,
        setParamsMap,
        onGroupChanged:        mChooser.onGroupChanged,
        onPresentationChanged: mChooser.onPresentationChanged,
        onPermutationsChanged: mChooser.onExternalCosetsChanged,
        updateCheck:           mChooser.updateCheck,
        recalculate:           mChooser.recalculate,
        getTable:              mChooser.getTable,
        getStatus:             mChooser.getStatus,
        getChoices:            mChooser.getChoices,
        setIndex:              mChooser.setIndex,
        setSubgroup:           mChooser.setSubgroup,
        getClassName:          () => MYNAME,
        get enabled() { return true; },
    };
}

export { Subgroups };
