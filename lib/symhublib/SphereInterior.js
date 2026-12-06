import {
    SymRendererPrograms,
    enableBlending,
    setViewport,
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
function SphereInterior(){

    let mGL = null;
    let mPrograms = null;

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

    return {
        init,
        isReady,
        ground,
    };
}

export {
    SphereInterior,
};
