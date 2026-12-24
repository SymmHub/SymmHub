/**
 * ImageArrayHelpers.js
 *
 * Shared GPU texture-array upload (with WebGL2-safe float -> RGBA8 mipmap blit)
 * and crown-tile caching helpers used by VisualizationImage and
 * VisualizationColorSym (keeps SymDraw/SymPix/ColorTransition behavior intact).
 */

import { CrownCalculator } from './modules.js';

/**
 * Create/update a TEXTURE_2D_ARRAY containing one slice per DoubleFBO.
 * For float sources (RGBA32F / RGBA16F) with mipmaps enabled, each slice is
 * blitted into an RGBA8 array texture via `copyProg` so gl.generateMipmap() is
 * guaranteed by WebGL2 core on every GPU.
 *
 * @param {WebGL2RenderingContext} gl
 * @param {Array} doubleFBOs
 * @param {{ cache: { tex: WebGLTexture|null, count: number, size: number, intFmt: number }, sliceFbo: WebGLFramebuffer|null }} state
 * @param {{ wantMipmap?: boolean, copyProg?: object|null }} [opt]
 * @returns {{ tex: WebGLTexture, canMipmap: boolean }}
 */
export function updateImageArrayTexture(gl, doubleFBOs, state, opt = {}) {
    const count = doubleFBOs.length;
    const size  = doubleFBOs[0].width;
    const srcFmt = doubleFBOs[0].internalFormat ?? doubleFBOs[0].read?.internalFormat;
    const isFloatSrc = (srcFmt !== undefined)
        ? (srcFmt === gl.RGBA32F || srcFmt === gl.RGBA16F)
        : !!gl.getExtension('EXT_color_buffer_float');
    const wantMipmap = !!opt.wantMipmap;
    const blitToRGBA8 = wantMipmap && isFloatSrc;
    const copyProg = blitToRGBA8 ? (opt.copyProg || null) : null;
    const useRGBA8Blit = blitToRGBA8 && !!copyProg;

    const hasFloatLinear = isFloatSrc && !!gl.getExtension('OES_texture_float_linear');
    const canLinear = useRGBA8Blit || !isFloatSrc || hasFloatLinear;
    const canMipmap = wantMipmap && (useRGBA8Blit || !isFloatSrc);
    const intFmt = useRGBA8Blit ? gl.RGBA8 : ((srcFmt !== undefined) ? srcFmt : (isFloatSrc ? gl.RGBA32F : gl.RGBA8));
    const pixType = useRGBA8Blit ? gl.UNSIGNED_BYTE : (isFloatSrc ? (srcFmt === gl.RGBA16F ? gl.HALF_FLOAT : gl.FLOAT) : gl.UNSIGNED_BYTE);

    const cache = state.cache;
    gl.activeTexture(gl.TEXTURE0);
    if (!cache.tex || cache.count !== count || cache.size !== size || cache.intFmt !== intFmt) {
        if (cache.tex) gl.deleteTexture(cache.tex);
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
        gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, intFmt, size, size, count, 0, gl.RGBA, pixType, null);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        state.cache = { tex, count, size, intFmt };
    }

    const activeTex = state.cache.tex;
    if (useRGBA8Blit) {
        if (!state.sliceFbo) state.sliceFbo = gl.createFramebuffer();
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, size, size);
        copyProg.bind();
        for (let i = 0; i < count; i++) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, state.sliceFbo);
            gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, activeTex, 0, i);
            copyProg.setUniforms({
                u_aspect: 1.0,
                u_scale: 0.5,
                u_center: [0.5, 0.5],
                u_rotation: 0.0,
                uInput: doubleFBOs[i].read.texture,
                uMipmapLevel: 0.0,
            });
            copyProg.blit({ fbo: state.sliceFbo, width: size, height: size });
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, state.sliceFbo);
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null, 0, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, activeTex);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        return { tex: activeTex, canMipmap: true };
    }

    gl.bindTexture(gl.TEXTURE_2D_ARRAY, activeTex);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, canMipmap ? gl.LINEAR_MIPMAP_LINEAR : (canLinear ? gl.LINEAR : gl.NEAREST));
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, canLinear ? gl.LINEAR : gl.NEAREST);
    for (let i = 0; i < count; i++) {
        const w = Math.min(size, doubleFBOs[i].width || size);
        const h = Math.min(size, doubleFBOs[i].height || size);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, doubleFBOs[i].read.fbo);
        gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, 0, 0, w, h);
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    if (canMipmap) {
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    return { tex: activeTex, canMipmap };
}

/**
 * Cache and return the nearest `maxCount` crown reverse transforms for a
 * given symmetry group and pattern-box pose.
 */
export function getCachedCrownRevTrans(group, patternTransform, maxCount, cacheRef) {
    const key = [
        patternTransform.centerX, patternTransform.centerY,
        patternTransform.scale, patternTransform.angle,
        patternTransform.bendX || 0, patternTransform.bendY || 0,
    ].join(' ');
    if (!cacheRef.current || cacheRef.current.group !== group || cacheRef.current.key !== key) {
        cacheRef.current = {
            group,
            key,
            revTrans: CrownCalculator.calculate(group, patternTransform, { gridRadius: 15, maxCount }),
        };
    }
    return cacheRef.current.revTrans;
}

/** Return crown direct transforms ordered farthest-first so inner tiles draw on top. */
export function crownDirTransforms(revTrans, maxCount) {
    const loopCount = Math.min(revTrans.length, maxCount);
    return revTrans.slice(0, loopCount).reverse().map(t => t.getInverse());
}
