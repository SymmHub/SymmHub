import {
    sqrt,
    clamp01,
} from './modules.js';

/**
 * Compute the non-trivial stable uniform equilibrium (U*, V*) for
 * Gray-Scott parameters (feed, kill), falling back to trivial (1, 0).
 */
export function gs_uniformUV(feed, kill) {
    const sqrtF = sqrt(Math.max(0, feed));
    let U = 1.0;
    let V = 0.0;
    if (kill < (sqrtF - 2.0 * feed) / 2.0) {
        const A = sqrtF / (feed + kill);
        const disc = Math.max(0, A * A - 4.0);
        U = clamp01((A - sqrt(disc)) / (2.0 * A));
        V = clamp01(sqrtF * (A + sqrt(disc)) / 2.0);
    }
    return [U, V];
}
