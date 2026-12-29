export const COMPOSER_EXAMPLES = [
    {
        id: 'gl_and_haeckel',
        label: 'GL Waves + Haeckel',
        jsonUrl: 'presets/gl_and_haeckel.json',
        thumbUrl: 'img/gl_and_haeckel.svg',
    },
    {
        id: 'gs_and_images',
        label: 'Gray-Scott + 2 Images',
        jsonUrl: 'presets/gs_and_images.json',
        thumbUrl: 'img/gs_and_images.svg',
    },
    {
        id: 'dual_pde_and_image',
        label: 'Dual PDE + Image',
        jsonUrl: 'presets/dual_pde_and_image.json',
        thumbUrl: 'img/dual_pde_and_image.svg',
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
