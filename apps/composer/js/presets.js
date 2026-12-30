export const COMPOSER_EXAMPLES = [
    {
        id: 'gl_img',
        label: 'GL Waves + Image',
        jsonUrl: 'presets/gl_img.json',
        thumbUrl: 'presets/gl_img.json.png',
    },
    {
        id: 'gs_images',
        label: 'Gray-Scott + 2 Images',
        jsonUrl: 'presets/gs_images.json',
        thumbUrl: 'presets/gs_images.json.png',
    },
    {
        id: 'gl_gs_img',
        label: 'Dual PDE: GL + GS + Image',
        jsonUrl: 'presets/gl_gs_img.json',
        thumbUrl: 'presets/gl_gs_img.json.png',
    },
];

export const COMPOSER_SAMPLES = COMPOSER_EXAMPLES.map((ex) => ({
    name: ex.label,
    url: ex.thumbUrl,
    data: {
        jsonUrl: ex.jsonUrl,
        isSample: true,
    },
}));
