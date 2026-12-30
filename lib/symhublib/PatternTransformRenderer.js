/**
 * PatternTransformRenderer.js
 *
 * Responsible for UI visualization of the PatternTransformHandler's state.
 * Draws the bounding box, corner handles, and (when editing the pattern box
 * itself) the custom pivot point: as geometry in world coordinates for the GPU
 * pass (getOverlayGeometry, EditingOverlay.js), which lies on the picture under
 * any projection of the view, or on the 2D canvas through the canvas transform
 * (renderUI) where there is no pass.
 * When an individual image copy is selected, only the frame and corner handles
 * around that currently edited copy are drawn.
 */
import {
    poseToWorld,
    poseBoxOutline,
    newGeometry,
    transformFrameGeometry,
    transformSecondaryFrameGeometry,
    transformCornersGeometry,
    transformPivotGeometry,
} from './modules.js';

// points along each edge of the box: a bent box (PatternPose.js) draws as a curve
const OUTLINE_POINTS_PER_EDGE = 12;

// Module-level constants for styling/colors
const COLOR_BOUNDS = 'rgba(0, 191, 255, 0.85)'; // Modern accent: deep sky blue glow
const COLOR_CORNER_FILL = '#FFFFFFAA';
const COLOR_CORNER_STROKE = 'rgba(0, 191, 255, 0.95)';
const COLOR_PIVOT = 'rgba(255, 140, 0, 0.9)'; // Sleek accent: dark orange
const COLOR_PIVOT_CROSSHAIR = 'rgba(255, 140, 0, 0.8)';
const COLOR_PIVOT_FILL = 'rgba(255, 255, 255, 0.5)';

// Module-level constants for sizing
const SIZE_PIVOT_OUTER = 9;
const SIZE_PIVOT_INNER = 3;
const SIZE_PIVOT_CROSSHAIR = 14;
const SIZE_CORNER_RADIUS = 7;

// Configurations for drawPoint
const PIVOT_COLORS = {
    point: COLOR_PIVOT,
    crosshair: COLOR_PIVOT_CROSSHAIR,
    fill: COLOR_PIVOT_FILL
};

const PIVOT_SIZES = {
    outer: SIZE_PIVOT_OUTER,
    inner: SIZE_PIVOT_INNER,
    crosshair: SIZE_PIVOT_CROSSHAIR
};

/**
 * Draws the dashed bounding box around pattern bounds.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<Array<number>>} cornersScreen
 * @param {string} color - Stroke color for bounding box
 */
function drawBounds(ctx, cornersScreen) {
    function tracePath() {
        ctx.beginPath();
        ctx.moveTo(cornersScreen[0][0], cornersScreen[0][1]);
        for (let i = 1; i < cornersScreen.length; i++) {
            ctx.lineTo(cornersScreen[i][0], cornersScreen[i][1]);
        }
        ctx.closePath();
    }

    ctx.save();
    ctx.setLineDash([]);

    // Wide white pass — visible on dark/coloured backgrounds
    tracePath();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.stroke();

    // Thin black pass on top — visible on white/light backgrounds
    tracePath();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.stroke();

    ctx.restore();
}

/**
 * Draws a subtle dashed blue-on-white reference frame (for unselected images or the
 * outer clipping pattern box when an individual image is selected).
 */
function drawSecondaryBounds(ctx, cornersScreen, strong = false) {
    if (!cornersScreen || cornersScreen.length < 2) return;
    function tracePath() {
        ctx.beginPath();
        ctx.moveTo(cornersScreen[0][0], cornersScreen[0][1]);
        for (let i = 1; i < cornersScreen.length; i++) {
            ctx.lineTo(cornersScreen[i][0], cornersScreen[i][1]);
        }
        ctx.closePath();
    }

    ctx.save();
    ctx.setLineDash(strong ? [12, 7] : [7, 5]);
    tracePath();
    ctx.lineWidth = strong ? 4.0 : 2.8;
    ctx.strokeStyle = strong ? 'rgba(255, 255, 255, 0.92)' : 'rgba(255, 255, 255, 0.78)';
    ctx.stroke();

    tracePath();
    ctx.lineWidth = strong ? 2.2 : 1.3;
    ctx.strokeStyle = strong ? 'rgba(13, 82, 184, 0.95)' : 'rgba(13, 87, 173, 0.85)';
    ctx.stroke();
    ctx.restore();
}

/**
 * Draws a point (pivot or double click target) with rings and crosshairs.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} px - Point screen X coordinate
 * @param {number} py - Point screen Y coordinate
 * @param {Object} colors - Object containing point, crosshair, and fill colors
 * @param {Object} sizes - Object containing outer, inner, and crosshair sizes
 */
function drawPoint(ctx, px, py, colors, sizes) {
    ctx.save();
    ctx.setLineDash([]);

    // Outer ring — white halo, then black stroke on top
    ctx.beginPath();
    ctx.arc(px, py, sizes.outer + 1.5, 0, 2 * Math.PI);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(px, py, sizes.outer, 0, 2 * Math.PI);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.0)';   // transparent fill — ring only
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
    ctx.lineWidth = 2.0;
    ctx.stroke();

    // Inner center dot — white halo, then black fill on top
    ctx.beginPath();
    ctx.arc(px, py, sizes.inner + 1.5, 0, 2 * Math.PI);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(px, py, sizes.inner, 0, 2 * Math.PI);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.9)';
    ctx.fill();

    // Crosshairs — wide white first, thin black on top
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.beginPath();
    ctx.moveTo(px - sizes.crosshair, py);
    ctx.lineTo(px + sizes.crosshair, py);
    ctx.moveTo(px, py - sizes.crosshair);
    ctx.lineTo(px, py + sizes.crosshair);
    ctx.stroke();

    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.beginPath();
    ctx.moveTo(px - sizes.crosshair, py);
    ctx.lineTo(px + sizes.crosshair, py);
    ctx.moveTo(px, py - sizes.crosshair);
    ctx.lineTo(px, py + sizes.crosshair);
    ctx.stroke();

    ctx.restore();
}


/**
 * Draws the corner handles as simple filled circles.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<Array<number>>} cornersScreen
 * @param {string} strokeColor - Stroke color for corner handles
 */
function drawCorners(ctx, cornersScreen) {
    ctx.save();
    ctx.setLineDash([]);
    cornersScreen.forEach(corner => {
        const cx = corner[0];
        const cy = corner[1];

        // White halo ring behind the black handle
        ctx.beginPath();
        ctx.arc(cx, cy, SIZE_CORNER_RADIUS + 1.5, 0, 2 * Math.PI);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.fill();

        // Black filled handle on top
        ctx.beginPath();
        ctx.arc(cx, cy, SIZE_CORNER_RADIUS, 0, 2 * Math.PI);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.95)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
    });
    ctx.restore();
}

/**
 * Draws side handles as filled squares, in the corner handles' look.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<Array<number>>} pointsScreen
 */
function drawSquares(ctx, pointsScreen) {
    const r = SIZE_CORNER_RADIUS - 1;
    const halo = r + 1.5;
    ctx.save();
    ctx.setLineDash([]);
    pointsScreen.forEach(p => {
        // White halo behind the black handle
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.fillRect(p[0] - halo, p[1] - halo, 2 * halo, 2 * halo);

        // Black filled handle on top
        ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
        ctx.fillRect(p[0] - r, p[1] - r, 2 * r, 2 * r);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.95)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(p[0] - r, p[1] - r, 2 * r, 2 * r);
    });
    ctx.restore();
}

//
//  the same drawing for other tools' transform boxes (screen coordinates):
//  the frame, the pivot, round handles at the corners, square ones at the sides
//
function drawTransformFrame(ctx, cornersScreen) {
    drawBounds(ctx, cornersScreen);
}

function drawTransformPivot(ctx, px, py) {
    drawPoint(ctx, px, py, PIVOT_COLORS, PIVOT_SIZES);
}

function drawTransformCorners(ctx, cornersScreen) {
    drawCorners(ctx, cornersScreen);
}

function drawTransformSquares(ctx, pointsScreen) {
    drawSquares(ctx, pointsScreen);
}

function PatternTransformRenderer(params) {
    const mConfig = params.config;
    const mHandler = params.handler;

    /**
     * Map a point from pattern space coordinates to world space coordinates
     * by the pose of the pattern box (PatternPose.js: the similarity of the
     * centre, scale and angle, bent by bendX, bendY).
     */
    function patternToWorld(ppnt) {
        return poseToWorld(mConfig, ppnt);
    }

    /**
     * Render the UI elements on the 2D overlay canvas.
     *
     * @param {CanvasRenderingContext2D} ctx - The 2D overlay canvas context.
     * @param {CanvasTransform} canvasTransform - Coordinate conversion utility.
     */
    function renderUI(ctx, canvasTransform) {
        if (!canvasTransform || !ctx) return;

        const sel = (mHandler && mHandler.getSelection) ? mHandler.getSelection() : null;
        if (sel && sel.kind === 'none') return;

        const n = OUTLINE_POINTS_PER_EDGE;
        const images = (mHandler && mHandler.getImageOutlines) ? mHandler.getImageOutlines(n) : [];
        const selected = images.find(im => im.selected);
        const outlineWorld = poseBoxOutline(mConfig, n);
        const outlineScreen = outlineWorld.map(wp => canvasTransform.world2screen(wp));

        // Always show both the outer pattern box and individual image outlines so clipping
        // and independent placement are visible simultaneously.
        if (selected) {
            drawSecondaryBounds(ctx, outlineScreen, true);
            for (const im of images) {
                if (!im.selected) drawSecondaryBounds(ctx, im.outline.map(wp => canvasTransform.world2screen(wp)));
            }
            const scr = selected.outline.map(wp => canvasTransform.world2screen(wp));
            drawBounds(ctx, scr);
            if (selected.pivot) {
                const pivScr = canvasTransform.world2screen(selected.pivot);
                drawPoint(ctx, pivScr[0], pivScr[1], PIVOT_COLORS, PIVOT_SIZES);
            }
            drawCorners(ctx, selected.corners.map(wp => canvasTransform.world2screen(wp)));
            return;
        }

        // Pattern box is the active target: show individual image boxes dashed inside it
        for (const im of images) {
            drawSecondaryBounds(ctx, im.outline.map(wp => canvasTransform.world2screen(wp)));
        }
        const cornersScreen = [0, 1, 2, 3].map(i => outlineScreen[i*n]);
        const pivotWorld = patternToWorld([mConfig.pivotX || 0, mConfig.pivotY || 0]);
        const pivotScreen = canvasTransform.world2screen(pivotWorld);

        drawBounds(ctx, outlineScreen);
        drawPoint(ctx, pivotScreen[0], pivotScreen[1], PIVOT_COLORS, PIVOT_SIZES);
        drawCorners(ctx, cornersScreen);
    }

    /**
     * the same as geometry in world coordinates (OverlayGeometry.js), for the GPU
     * pass: only the edited copy's frame and corners when an image is selected,
     * else the pattern box's frame, pivot, and corners
     */
    function getOverlayGeometry() {
        const geo = newGeometry();
        const sel = (mHandler && mHandler.getSelection) ? mHandler.getSelection() : null;
        if (sel && sel.kind === 'none') return geo;

        const n = OUTLINE_POINTS_PER_EDGE;
        const images = (mHandler && mHandler.getImageOutlines) ? mHandler.getImageOutlines(n) : [];
        const selected = images.find(im => im.selected);
        const outlineWorld = poseBoxOutline(mConfig, n);

        if (selected) {
            transformSecondaryFrameGeometry(geo, outlineWorld, { strong: true });
            for (const im of images) {
                if (!im.selected) transformSecondaryFrameGeometry(geo, im.outline);
            }
            transformFrameGeometry(geo, selected.outline);
            if (selected.pivot) transformPivotGeometry(geo, selected.pivot);
            transformCornersGeometry(geo, selected.corners);
            return geo;
        }

        for (const im of images) {
            transformSecondaryFrameGeometry(geo, im.outline);
        }
        const corners = [0, 1, 2, 3].map(i => outlineWorld[i*n]);
        const pivotWorld = patternToWorld([mConfig.pivotX || 0, mConfig.pivotY || 0]);
        transformFrameGeometry(geo, outlineWorld);
        transformPivotGeometry(geo, pivotWorld);
        transformCornersGeometry(geo, corners);
        return geo;
    }

    return {
        renderUI,
        getOverlayGeometry,
    };
}

export {
    PatternTransformRenderer,
    drawTransformFrame,
    drawTransformPivot,
    drawTransformCorners,
    drawTransformSquares,
};
