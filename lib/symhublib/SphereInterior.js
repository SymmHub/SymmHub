import {
    SymRendererPrograms,
    enableBlending,
    setViewport,
    sphereLightUniforms,
} from './modules.js';

//
//  SphereInterior - the inside of the sphere view seen through the picture's holes,
//  a little darker (docs/sphere_interior_plan.md, phase 1; outside the repository)
//
//  The pixel's ray meets the sphere twice: at the front point, which the sphere view
//  shows, and at the back point, the front point inverted in the unit circle
//  (makeSphericalProjection with u_sphereBack, lib/shaders/projection_v2.glsl.mjs).
//  A frame with the interior is painted back to front (SymRenderer.renderGLCanvas):
//
//    1. the canvas cleared to transparent
//    2. the back pass: every layer, with the navigator's u_sphereBack true
//    3. ground(): one full-screen draw of the background colour whose blending makes
//       the back darker and puts the background under it, in place on the canvas:
//           rgb = back.rgb*(1 - darkness) + ground.rgb*(1 - back.a)
//           a   = back.a + ground.a*(1 - back.a)
//       The colours are premultiplied and "over" is linear in them, so this is the
//       whole back composite darkened, over the background
//    4. the front pass: every layer as always, over it
//
//  The order is per pass, never per layer: a layer's back drawn after the layer under
//  it would cover that layer's front.
//
//  With lights (phase 2) the front can no longer go straight over the back: each side is
//  lit by its own normal. The passes are copied off the canvas instead
//  (SymRenderer.renderGLCanvas):
//
//    1. the canvas cleared to transparent, the back pass, capture('back')
//    2. the canvas cleared to transparent, the front pass, capture('front')
//    3. light(): one full-screen draw (lib/shaders/sphereLighting.glsl.mjs) that lights
//       both copies (SphereLighting.js) and writes lit front over darker lit back over
//       the background, every pixel of the canvas
//
//  Without the interior step 1 is left out. The copies are canvas-sized RGBA8 textures,
//  made again when the canvas's size changes.
//
function SphereInterior(){

    let mGL = null;
    let mPrograms = null;
    // the passes' copies, {tex, w, h}
    const mCopies = { front: null, back: null };

    function init(glCtx){
        mGL = glCtx.gl;
        mPrograms = SymRendererPrograms();
    }

    // the program compiled (getProgram compiles it on the first call): without it a
    // frame is drawn as without the interior
    function isReady(){
        return !!(mGL && mPrograms && mPrograms.getProgram('sphereInterior'));
    }

    /**
     * the back pass on the canvas becomes the ground under the front
     * @param {HTMLCanvasElement} canvas  the GL canvas
     * @param {number[]} background       the background colour, premultiplied [r, g, b, a]
     * @param {number} darkness           0 (the back as it is) to 1 (black)
     */
    function ground(canvas, background, darkness){
        if (!mGL) return false;
        const prog = mPrograms.getProgram('sphereInterior');
        if (!prog) return false;
        const gl = mGL;
        const k = 1 - Math.min(1, Math.max(0, darkness));
        gl.enable(gl.BLEND);
        gl.blendColor(k, k, k, 1);
        gl.blendFuncSeparate(gl.ONE_MINUS_DST_ALPHA, gl.CONSTANT_COLOR, gl.ONE_MINUS_DST_ALPHA, gl.ONE);
        prog.bind();
        prog.setUniforms({ uSphereGround: background });
        setViewport(gl, canvas);
        prog.blit(null);
        // the layers' blending back
        enableBlending(gl);
        return true;
    }

    // the lit composite's program compiled
    function isLightReady(){
        return !!(mGL && mPrograms && mPrograms.getProgram('sphereLighting'));
    }

    function makeCopy(gl, w, h){
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        return { tex, w, h };
    }

    /**
     * the canvas as the last pass left it, copied into the side's texture
     * @param {'front'|'back'} side
     * @param {HTMLCanvasElement} canvas  the GL canvas
     */
    function capture(side, canvas){
        if (!mGL) return false;
        const gl = mGL;
        const w = canvas.width, h = canvas.height;
        let c = mCopies[side];
        if (!c || c.w !== w || c.h !== h) {
            if (c) gl.deleteTexture(c.tex);
            c = mCopies[side] = makeCopy(gl, w, h);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, c.tex);
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);
        gl.bindTexture(gl.TEXTURE_2D, null);
        return true;
    }

    /**
     * the captured sides lit and put over the background, onto the whole canvas
     * @param {HTMLCanvasElement} canvas
     * @param {object} opt
     *    navigatorUni  the navigator's uniforms (the canvas transform: u_scale, u_center,
     *                  u_aspect, u_rotation) for the sphere point of each pixel
     *    lighting      the navigator's sphereLighting(): {ambient, specular, shininess, lights}
     *    background    the background colour, premultiplied [r, g, b, a]
     *    darkness      the interior's, 0 to 1
     *    back          the back was captured this frame (the interior on)
     */
    function light(canvas, opt){
        if (!mGL || !mCopies.front) return false;
        const prog = mPrograms.getProgram('sphereLighting');
        if (!prog) return false;
        const gl = mGL;
        const nu = opt.navigatorUni || {};
        const back = !!(opt.back && mCopies.back && mCopies.back.w === mCopies.front.w && mCopies.back.h === mCopies.front.h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.disable(gl.BLEND);
        prog.bind();
        prog.setUniforms({
            u_scale:  nu.u_scale,
            u_center: nu.u_center,
            u_aspect: nu.u_aspect,
            u_rotation: nu.u_rotation || 0,
            uSphereFront: mCopies.front.tex,
            // a sampler must read some texture, read or not
            uSphereBackSide: back ? mCopies.back.tex : mCopies.front.tex,
            uSphereHasBack: back,
            uSphereGround: opt.background,
            uSphereDarkness: Math.min(1, Math.max(0, opt.darkness || 0)),
            ...sphereLightUniforms(opt.lighting, nu.u_rotation || 0),
        });
        setViewport(gl, canvas);
        prog.blit(null);
        enableBlending(gl);
        return true;
    }

    return {
        init,
        isReady,
        ground,
        isLightReady,
        capture,
        light,
    };
}

export {
    SphereInterior,
};
