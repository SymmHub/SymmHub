/**
 * apps/sample/js/producer.js
 *
 * Dynamic PatternProducer adapter for the procedural SampleApp shader demo.
 */

import {
    EventDispatcher,
    createDoubleFBO,
    makeBufferRenderer,
    makePatternData,
} from './modules.js';

export function defaultSampleInitBuffer(glContext) {
    const gl = glContext.gl;
    const size = 512;
    return createDoubleFBO(gl, size, size, gl.RG32F, gl.RG, gl.FLOAT, gl.LINEAR);
}

function disposeDoubleFBO(gl, dbl) {
    if (!gl || !dbl) return;
    for (const fbo of [dbl.read, dbl.write]) {
        if (!fbo) continue;
        if (fbo.textures && gl.deleteTexture) {
            for (const t of fbo.textures) if (t) gl.deleteTexture(t);
        } else if (fbo.texture && gl.deleteTexture) {
            gl.deleteTexture(fbo.texture);
        }
        if (fbo.fbo && gl.deleteFramebuffer) {
            gl.deleteFramebuffer(fbo.fbo);
        }
    }
}

export function createSampleProducer(options = {}) {
    const name = options.name || 'SampleApp';
    const initBufferFn = typeof options.initBuffer === 'function'
        ? options.initBuffer
        : defaultSampleInitBuffer;
    const eventDispatcher = new EventDispatcher();
    let buffer = null;
    let bufferRenderer = null;
    let glContext = null;

    function init(env) {
        const isEnvObj = env && typeof env === 'object' && 'glCtx' in env;
        glContext = isEnvObj ? env.glCtx : env;
        if (!glContext || !glContext.gl) return;
        buffer = initBufferFn(glContext);
        bufferRenderer = makeBufferRenderer(glContext.gl);
        renderBuffer({ animationTime: 0 });
    }

    function dispose(glOverride = null) {
        const gl = glOverride || (glContext && glContext.gl) || null;
        if (gl) {
            disposeDoubleFBO(gl, buffer);
        }
        buffer = null;
        bufferRenderer = null;
        glContext = null;
    }

    function renderBuffer(opt = {}) {
        if (!glContext || !glContext.gl || !buffer || !bufferRenderer) return;
        const gl = glContext.gl;
        const time = opt.animationTime ? opt.animationTime : 0;
        gl.viewport(0, 0, buffer.width, buffer.height);
        bufferRenderer.bind();
        bufferRenderer.setUniforms({ uTime: time });
        gl.disable(gl.BLEND);
        bufferRenderer.blit(buffer.read);
    }

    return {
        typeId:              'sample',
        getName:             () => name,
        getLabel:            () => 'Sample Shader',
        getImageLabel:       () => name,
        getClassName:        () => name,
        addEventListener:    (evtType, listener) => eventDispatcher.addEventListener(evtType, listener),
        removeEventListener: (evtType, listener) => eventDispatcher.removeEventListener(evtType, listener),
        setGroup:            () => {},
        init,
        dispose,
        getSimBuffer:        () => buffer,
        getPatternData:      () => makePatternData({ mainBuffer: buffer }),
        render:              renderBuffer,
        get canAnimate()     { return true; },
    };
}

export const producer = {
    typeId:   'sample',
    label:    'Sample Shader',
    shortId:  'sample',
    category: 'Other',
    create:   createSampleProducer,
    defaultLayer: {
        cls:      'VisualizationColormap',
        baseName: 'colormap',
        config: {
            enabled:  true,
            colormap: 'rainbow',
        },
    },
    capabilities: {
        animate:     true,
        bend:        false,
        drawable:    false,
        vector:      false,
        sprites:     false,
        unfolded:    false,
        hasDataPlot: false,
    },
};

export default producer;
