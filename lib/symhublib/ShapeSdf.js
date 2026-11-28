//
//  ShapeSdf.js — Exact 2D Euclidean Signed Distance Field (EDT) computation
//  and WebGL2 R16F texture upload helpers for arbitrary 2D shape masks.
//
//  Uses the linear-time O(W * H) separable 1D lower-envelope algorithm
//  (Felzenszwalb & Huttenlocher, 2012) run twice (outer and inner) while
//  tracking the nearest boundary seed pixel so Canvas2D antialiased alpha
//  coverage refines the distance to subpixel accuracy without staircasing.
//
//  Sign convention:
//    d < 0  inside the shape (minimum value dMin < 0 at deepest interior)
//    d = 0  on the shape boundary (alpha = 0.5 isocontour)
//    d > 0  outside the shape (maximum value dMax >= 0)
//

const INF = 1e20;

/**
 * 1D squared Euclidean distance transform with nearest-index tracking.
 * Computes for q in [0, n):
 *   dOut[q]    = min_p ((q - p)^2 + f[p])
 *   argOut[q]  = argmin_p ((q - p)^2 + f[p])
 */
function edt1dWithArg(f, dOut, argOut, v, z, n) {
    let k = -1;
    for (let q = 0; q < n; q++) {
        const fq = f[q];
        if (fq >= INF) continue;
        if (k < 0) {
            k = 0;
            v[0] = q;
            z[0] = -Infinity;
            z[1] = Infinity;
            continue;
        }
        let s;
        while (true) {
            const r = v[k];
            s = ((fq + q * q) - (f[r] + r * r)) / (2 * (q - r));
            if (s > z[k]) break;
            k--;
            if (k < 0) break;
        }
        k++;
        v[k] = q;
        z[k] = k === 0 ? -Infinity : s;
        z[k + 1] = Infinity;
    }
    if (k < 0) {
        for (let q = 0; q < n; q++) {
            dOut[q] = INF;
            argOut[q] = -1;
        }
        return;
    }
    let j = 0;
    for (let q = 0; q < n; q++) {
        while (z[j + 1] < q) j++;
        const r = v[j];
        const dq = q - r;
        dOut[q] = dq * dq + f[r];
        argOut[q] = r;
    }
}

/**
 * 2D squared Euclidean distance transform with nearest seed pixel index.
 *
 * @param {Float64Array} grid       W*H initial values (0 at seed pixels, INF elsewhere); overwritten with squared dists
 * @param {Int32Array}   seedIdx    W*H output nearest seed linear index (y*W + x), or -1 if no seeds
 * @param {number} width
 * @param {number} height
 * @param {object} scratch          reusable typed scratch arrays
 */
function edt2dWithSeed(grid, seedIdx, width, height, scratch) {
    const { f, d, arg, v, z, colSeed } = scratch;

    // Pass 1: transform each column (along Y), tracking nearest row y' for each (x, y)
    for (let x = 0; x < width; x++) {
        for (let y = 0; y < height; y++) {
            f[y] = grid[y * width + x];
        }
        edt1dWithArg(f, d, arg, v, z, height);
        for (let y = 0; y < height; y++) {
            const idx = y * width + x;
            grid[idx] = d[y];
            colSeed[idx] = arg[y];
        }
    }

    // Pass 2: transform each row (along X), resolving nearest 2D seed (x', y')
    for (let y = 0; y < height; y++) {
        const rowOff = y * width;
        for (let x = 0; x < width; x++) {
            f[x] = grid[rowOff + x];
        }
        edt1dWithArg(f, d, arg, v, z, width);
        for (let x = 0; x < width; x++) {
            const idx = rowOff + x;
            grid[idx] = d[x];
            const sx = arg[x];
            if (sx < 0) {
                seedIdx[idx] = -1;
            } else {
                const sy = colSeed[rowOff + sx];
                seedIdx[idx] = sy >= 0 ? (sy * width + sx) : -1;
            }
        }
    }
}

/**
 * Compute an exact 2D Euclidean Signed Distance Field from an alpha mask.
 *
 * @param {Uint8Array|Uint8ClampedArray|Float32Array} pixels
 *   Either a single-channel alpha array (stride=1, offset=0) or RGBA buffer (stride=4, offset=3).
 *   Uint8 values are normalized by /255; Float32 values are assumed in [0, 1].
 * @param {number} width
 * @param {number} height
 * @param {object} [opts]
 * @param {number} [opts.stride=1]      element stride between pixels (4 for RGBA)
 * @param {number} [opts.offset=0]      channel offset within pixel (3 for RGBA alpha)
 * @param {number} [opts.worldSize=2]   world extent across the larger dimension (default 2 = [-1, 1])
 * @returns {{ data: Float32Array, minVal: number, maxVal: number, width: number, height: number, empty: boolean }}
 */
export function computeSignedDistanceField(pixels, width, height, opts = {}) {
    const stride = opts.stride ?? 1;
    const offset = opts.offset ?? 0;
    const worldSize = opts.worldSize ?? 2.0;
    const isFloat = pixels instanceof Float32Array || pixels instanceof Float64Array;
    const scaleNorm = isFloat ? 1.0 : (1.0 / 255.0);
    const n = width * height;

    const alpha = new Float32Array(n);
    const gridOut = new Float64Array(n);
    const gridIn  = new Float64Array(n);

    let hasInside = false;
    let hasOutside = false;

    for (let i = 0; i < n; i++) {
        let a = pixels[i * stride + offset] * scaleNorm;
        if (a < 0) a = 0;
        else if (a > 1) a = 1;
        alpha[i] = a;

        // Pass A (outside distance): seeded at inside pixels (a >= 0.5)
        // Pass B (inside distance):  seeded at outside pixels (a < 0.5)
        const isIn = a >= 0.5;
        gridOut[i] = isIn ? 0.0 : INF;
        gridIn[i]  = isIn ? INF : 0.0;
        if (isIn) hasInside = true;
        else hasOutside = true;
    }

    const out = new Float32Array(n);
    const worldPerTexel = worldSize / Math.max(width, height, 1);

    // Degenerate masks: completely empty or completely full
    if (!hasInside) {
        out.fill(worldSize);
        return { data: out, minVal: 0, maxVal: worldSize, width, height, empty: true };
    }
    if (!hasOutside) {
        const half = -0.5 * worldSize;
        out.fill(half);
        return { data: out, minVal: half, maxVal: 0, width, height, empty: false };
    }

    const maxDim = Math.max(width, height);
    const scratch = {
        f:       new Float64Array(maxDim),
        d:       new Float64Array(maxDim),
        arg:     new Int32Array(maxDim),
        v:       new Int32Array(maxDim),
        z:       new Float64Array(maxDim + 1),
        colSeed: new Int32Array(n),
    };
    const seedOut = new Int32Array(n);
    const seedIn  = new Int32Array(n);

    edt2dWithSeed(gridOut, seedOut, width, height, scratch);
    edt2dWithSeed(gridIn,  seedIn,  width, height, scratch);

    let minVal = Infinity;
    let maxVal = -Infinity;

    for (let i = 0; i < n; i++) {
        const a = alpha[i];
        let dTex;
        if (a > (1 / 255) && a < (254 / 255)) {
            // Antialiased boundary pixel: coverage directly gives subpixel signed distance in (-0.5, +0.5)
            dTex = 0.5 - a;
        } else if (a >= 0.5) {
            const s = seedIn[i];
            const base = s >= 0 ? Math.sqrt(gridIn[i]) : 0;
            const sub = s >= 0 ? (0.5 - alpha[s]) : 0;
            dTex = -base + sub;
            if (dTex > 0) dTex = 0;
        } else {
            const s = seedOut[i];
            const base = s >= 0 ? Math.sqrt(gridOut[i]) : maxDim;
            const sub = s >= 0 ? (0.5 - alpha[s]) : 0;
            dTex = base + sub;
            if (dTex < 0) dTex = 0;
        }
        const dWorld = dTex * worldPerTexel;
        out[i] = dWorld;
        if (dWorld < minVal) minVal = dWorld;
        if (dWorld > maxVal) maxVal = dWorld;
    }

    return { data: out, minVal, maxVal, width, height, empty: false };
}

/**
 * Create or update a WebGL2 R16F 2D texture holding a Float32Array SDF.
 * R16F + GL_LINEAR is guaranteed core WebGL2 on both desktop and mobile without extensions.
 */
export function uploadSdfTexture(gl, existingTex, sdf) {
    const tex = existingTex || gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, sdf.width, sdf.height, 0, gl.RED, gl.FLOAT, sdf.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
}

/**
 * Create a 1x1 R16F dummy SDF texture with value +1.0 (strictly outside),
 * bound whenever no 2D SDF texture is active.
 */
export function createDummySdfTexture(gl) {
    return uploadSdfTexture(gl, null, {
        data:   new Float32Array([1.0]),
        width:  1,
        height: 1,
    });
}
