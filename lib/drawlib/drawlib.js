// external exports of drawlib: vector drawings in world coordinates as
// SymmHub patterns (see docs/symdraw_plan.md, outside the repository)

export {
    PatternDrawing,
    PatternDrawingCreator,
    DrawingDocument,
    // shared Z-height painting & channel editor (used by SymDraw and SymPix)
    createDepthPaintTool,
    DEPTH_TOOL_ICON_DATA_URI,
    createImageChannelEditor,
    createHeightField,
    copyHeightField,
    heightFieldFromRGBA,
    heightFieldToRGBA,
    writeHeightFieldToImageData,
    isFlatField,
    brushWeight,
    brushDab,
    brushStroke,
    gradientFill,
    invertField,
    fillField,
    fieldSizeFor,
} from './modules.js';
