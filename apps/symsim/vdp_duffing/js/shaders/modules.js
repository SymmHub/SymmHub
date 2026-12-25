import { VDP_common }                                    from './vdp_common.glsl.mjs';
import { VDP_foldLut }                                   from './vdp_fold_lut.glsl.mjs';
import {
    VDP_rk2Stage1Layers,
    VDP_rk2Stage2Layers,
    VDP_verletKickDriftLayers,
    VDP_verletKickLayers,
} from './vdp_step_layers.glsl.mjs';
import {
    VDP_rk2Stage1SignedZ2,
    VDP_rk2Stage2SignedZ2,
    VDP_verletKickDriftSignedZ2,
    VDP_verletKickSignedZ2,
    VDP_symSignedZ2,
    VDP_symSignedZ2Direct,
    VDP_splatSignedZ2,
    VDP_previewSignedZ2,
} from './vdp_step_signed_z2.glsl.mjs';
import {
    VDP_rk2Stage1Scalar,
    VDP_rk2Stage2Scalar,
    VDP_verletKickDriftScalar,
    VDP_verletKickScalar,
    VDP_splatScalar,
    VDP_initScalar,
} from './vdp_step_scalar.glsl.mjs';
import { VDP_symLayers }                                 from './vdp_sym_layers.glsl.mjs';
import { VDP_symLayersDirect }                           from './vdp_sym_layers_direct.glsl.mjs';
import { VDP_initLayers }                                from './vdp_init_layers.glsl.mjs';
import { VDP_splatLayer }                                from './vdp_splat_layer.glsl.mjs';
import { VDP_previewComposite, VDP_diagnostics }         from './vdp_preview_composite.glsl.mjs';

const VDPName = 'VdPDuffingFragments';

export const VdPDuffingFragments = {
    name:    VDPName,
    getName: () => VDPName,
    VDP_common,
    VDP_foldLut,
    VDP_rk2Stage1Layers,
    VDP_rk2Stage2Layers,
    VDP_verletKickDriftLayers,
    VDP_verletKickLayers,
    VDP_rk2Stage1SignedZ2,
    VDP_rk2Stage2SignedZ2,
    VDP_verletKickDriftSignedZ2,
    VDP_verletKickSignedZ2,
    VDP_symSignedZ2,
    VDP_symSignedZ2Direct,
    VDP_splatSignedZ2,
    VDP_previewSignedZ2,
    VDP_rk2Stage1Scalar,
    VDP_rk2Stage2Scalar,
    VDP_verletKickDriftScalar,
    VDP_verletKickScalar,
    VDP_splatScalar,
    VDP_initScalar,
    VDP_symLayers,
    VDP_symLayersDirect,
    VDP_initLayers,
    VDP_splatLayer,
    VDP_previewComposite,
    VDP_diagnostics,
};
