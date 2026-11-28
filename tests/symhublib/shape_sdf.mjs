import assert from 'node:assert/strict';
import { computeSignedDistanceField } from '../../lib/symhublib/ShapeSdf.js';
import { sdRoundedBox2D } from '../../lib/symhublib/ColorTransition.js';

function near(a, b, eps, label = '') {
    assert.ok(Math.abs(a - b) <= eps, `${label}: expected ${a} ≈ ${b} (diff=${Math.abs(a - b)}, eps=${eps})`);
}

// 1. Antialiased disk — verify exact Euclidean distance & subpixel boundary accuracy
{
    const N = 128;
    const worldSize = 2.0;
    const step = worldSize / N;
    const R = 0.55;
    const alpha = new Float32Array(N * N);

    for (let y = 0; y < N; y++) {
        const wy = ((y + 0.5) / N - 0.5) * worldSize;
        for (let x = 0; x < N; x++) {
            const wx = ((x + 0.5) / N - 0.5) * worldSize;
            const d = Math.hypot(wx, wy) - R;
            // Smooth 1-texel box-filter antialiased alpha ramp matching Canvas2D coverage
            alpha[y * N + x] = Math.max(0, Math.min(1, 0.5 - d / step));
        }
    }

    const sdf = computeSignedDistanceField(alpha, N, N, { worldSize });
    assert.equal(sdf.empty, false);
    assert.equal(sdf.width, N);
    assert.equal(sdf.height, N);

    // For even N, the 4 pixels nearest (0,0) sit at (±0.5, ±0.5) texels -> exact distance -(R - step/sqrt(2))
    const exactGridMin = -(R - Math.SQRT1_2 * step);
    near(sdf.minVal, exactGridMin, step * 0.15, 'disk minVal');
    assert.ok(sdf.maxVal > 0.7, `disk maxVal should reach corners (got ${sdf.maxVal})`);

    // Compare every pixel against analytical circle SDF
    let maxErr = 0;
    let sumSq = 0;
    for (let y = 0; y < N; y++) {
        const wy = ((y + 0.5) / N - 0.5) * worldSize;
        for (let x = 0; x < N; x++) {
            const wx = ((x + 0.5) / N - 0.5) * worldSize;
            const exact = Math.hypot(wx, wy) - R;
            const err = Math.abs(sdf.data[y * N + x] - exact);
            if (err > maxErr) maxErr = err;
            sumSq += err * err;
        }
    }
    const rmsErr = Math.sqrt(sumSq / (N * N));
    assert.ok(maxErr <= step * 0.6, `antialiased disk max error ${maxErr} exceeded 0.6 texel (${step * 0.6})`);
    assert.ok(rmsErr <= step * 0.15, `antialiased disk RMS error ${rmsErr} exceeded 0.15 texel (${step * 0.15})`);
}

// 2. Sharp binary axis-aligned rectangle — exact Euclidean match against sdRoundedBox2D
{
    const N = 96;
    const worldSize = 2.0;
    const step = worldSize / N;
    // Align rectangle edges exactly to pixel boundaries: x in [24, 72), y in [32, 64)
    const x0 = 24, x1 = 72, y0 = 32, y1 = 64;
    const rx = ((x1 - x0) * 0.5) * step;
    const ry = ((y1 - y0) * 0.5) * step;
    const rgba = new Uint8ClampedArray(N * N * 4);

    for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
            const inside = x >= x0 && x < x1 && y >= y0 && y < y1;
            rgba[(y * N + x) * 4 + 3] = inside ? 255 : 0;
        }
    }

    const sdf = computeSignedDistanceField(rgba, N, N, { stride: 4, offset: 3, worldSize });
    assert.equal(sdf.empty, false);
    near(sdf.minVal, -Math.min(rx, ry) + 0.5 * step, 1e-5, 'binary rect minVal');

    // Every pixel should match analytical box SDF to within 0.5 texel at corners and ~0 on faces
    let maxFaceErr = 0;
    for (let y = 0; y < N; y++) {
        const wy = ((y + 0.5) / N - 0.5) * worldSize;
        for (let x = 0; x < N; x++) {
            const wx = ((x + 0.5) / N - 0.5) * worldSize;
            const exact = sdRoundedBox2D(wx, wy, rx, ry, 0);
            const d = sdf.data[y * N + x];
            // Sign must strictly agree everywhere
            assert.equal(d < 0, exact < 0, `sign mismatch at (${x},${y}): d=${d}, exact=${exact}`);
            const err = Math.abs(d - exact);
            assert.ok(err <= step * 0.6, `rect error ${err} too large at (${x},${y})`);
            if (Math.abs(wx) < rx - step && Math.abs(wy) < ry - step) {
                if (err > maxFaceErr) maxFaceErr = err;
            }
        }
    }
    assert.ok(maxFaceErr <= 1e-5, `interior face distance should be exact (got ${maxFaceErr})`);
}

// 3. Concave L-shape — verify exact distance around re-entrant corner
{
    const N = 64;
    const worldSize = 2.0;
    const step = worldSize / N;
    const alpha = new Uint8Array(N * N);
    // L-shape occupying [16,48) x [16,48) minus top-right quadrant [32,48) x [32,48)
    for (let y = 16; y < 48; y++) {
        for (let x = 16; x < 48; x++) {
            if (x >= 32 && y >= 32) continue;
            alpha[y * N + x] = 255;
        }
    }
    const sdf = computeSignedDistanceField(alpha, N, N, { worldSize });
    assert.equal(sdf.empty, false);
    // Re-entrant corner at (32, 32) in pixel space: pixel (36, 36) is outside at distance sqrt(4.5^2+4.5^2) or ~4.5*sqrt(2)
    // Exact distance from pixel center (36.5, 36.5) to nearest inside region (y < 32 or x < 32):
    // nearest point is on y=32 at x=36.5? No, x >= 32 and y < 32 IS inside! So nearest edge is y = 32, distance = 4.5 texels!
    near(sdf.data[36 * N + 36], 4.5 * step, step * 0.1, 'concave L-shape outside nearest arm');
    // Inside pixel (31, 31) near re-entrant corner (32, 32): nearest outside pixel is (32, 32) diagonally at sqrt(2) - 0.5 texels
    const dCornerIn = sdf.data[31 * N + 31];
    assert.ok(dCornerIn < 0 && Math.abs(dCornerIn) < 1.2 * step, `re-entrant inner corner distance should be small negative (got ${dCornerIn})`);
    // Deepest interior of each arm (half-width = 8 texels -> around (24, 24) where distance to (32, 32) is sqrt(8^2+8^2) > 8, and to edges x=16/y=16 is 8)
    near(sdf.minVal, -8.5 * step, step * 1.1, 'L-shape deepest interior');
}

// 4. Degenerate masks: empty & full solid
{
    const N = 32;
    const empty = computeSignedDistanceField(new Uint8Array(N * N), N, N, { worldSize: 2.0 });
    assert.equal(empty.empty, true);
    assert.equal(empty.minVal, 0);
    assert.ok(empty.data[0] > 0);

    const full = computeSignedDistanceField(new Uint8Array(N * N).fill(255), N, N, { worldSize: 2.0 });
    assert.equal(full.empty, false);
    assert.ok(full.minVal < 0);
    assert.equal(full.maxVal, 0);
}

console.log('All ShapeSdf exact 2D EDT checks passed!');
