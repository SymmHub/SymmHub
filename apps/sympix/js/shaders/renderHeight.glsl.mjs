export const renderHeight =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform sampler2D uHeightImage;
uniform vec2 uImageCenter;
uniform vec2 uImageScale;
uniform bool uFlipX;
uniform bool uFlipY;

void main() {
    vec2 tc = cMul(uImageScale, (vUv - uImageCenter));
    vec2 tx = tc;
    if (uFlipX) tx.x = -tc.x;
    if (uFlipY) tx.y = -tc.y;
    vec2 tpnt = tx + vec2(0.5, 0.5);
    float sdb = max(abs(tc.x), abs(tc.y)) - 0.5;
    float mask = step(sdb, 0.0);
    float h = texture(uHeightImage, tpnt).r;
    outColor = vec4(h * mask, 0.0, 0.0, 1.0);
}
`;
