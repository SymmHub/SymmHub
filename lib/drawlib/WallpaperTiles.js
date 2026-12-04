import {
    iPoint,
    iPlane,
    SPLANE_SPHERE,
    wordMap,
    curvedDomainTile,
    sidePoints,
    sideCourse,
    sideDivision,
    sideNodes,
    piecesOf,
} from './modules.js';

//
//  WallpaperTiles - complete catalog of all 46 fundamental-domain (c1)
//  isohedral tile topologies across the 17 wallpaper groups (28 Heesch
//  mirror-free types + 18 Bigalke-Wippermann mirror-bounded types).
//
//  Each shape is defined geometrically in the canonical coordinate system of
//  iWallpaperGroup(type, a, b, c, angle_a, angle_b), mapped through the
//  group's carried wallpaper.frame (handling symmetry.transform and bent
//  pattern transforms), and resolved into generator words of the active group
//  via toFundDomain() — so every shape works regardless of domainShape or
//  Dirichlet domain without altering the group or its subgroup tables.
//

const SQRT3 = Math.sqrt(3);
const ARC_SEGMENTS = 8;
const ARC_PIECE = Math.PI/2;
const ARC_PIECES_MOST = 8;
const MATCH_TOL = 1.e-5;

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Canonical Euclidean isometry helpers (on [x, y] in canonical wallpaper coordinates)
const tr = (dx, dy) => ([x, y]) => [x + dx, y + dy];
const rot180 = (cx, cy) => ([x, y]) => [2*cx - x, 2*cy - y];
const rot = (cx, cy, deg) => {
    const rad = deg*Math.PI/180, c = Math.cos(rad), s = Math.sin(rad);
    return ([x, y]) => {
        const dx = x - cx, dy = y - cy;
        return [cx + c*dx - s*dy, cy + s*dx + c*dy];
    };
};
const glideX = (y0, dx) => ([x, y]) => [x + dx, 2*y0 - y];
const glideY = (x0, dy) => ([x, y]) => [2*x0 - x, y + dy];
const lineMirrorFn = (a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx*dx + dy*dy;
    return ([x, y]) => {
        const t = ((x - a[0])*dx + (y - a[1])*dy)/L2;
        return [2*(a[0] + t*dx) - x, 2*(a[1] + t*dy) - y];
    };
};

/** exact inverse of a Euclidean isometry fn([x, y]) */
function invertEuclidean(fn){
    const o = fn([0, 0]), ex = fn([1, 0]), ey = fn([0, 1]);
    const L00 = ex[0] - o[0], L10 = ex[1] - o[1];
    const L01 = ey[0] - o[0], L11 = ey[1] - o[1];
    return ([x, y]) => {
        const dx = x - o[0], dy = y - o[1];
        return [L00*dx + L10*dy, L01*dx + L11*dy];
    };
}

/** line splane through points a and b, normal pointing away from interior point o */
function lineThrough(a, b, o){
    let nx = b[1] - a[1], ny = a[0] - b[0];
    const L = Math.hypot(nx, ny);
    if (!(L > 1.e-15)) return null;
    nx /= L; ny /= L;
    if ((a[0] - o[0])*nx + (a[1] - o[1])*ny < 0) { nx = -nx; ny = -ny; }
    return iPlane([nx, ny, 0, nx*a[0] + ny*a[1]]);
}

/** transform a 2D point by an ITransform (forward or inverse) */
function mapByFrame(frame, p, inverse = false){
    if (!frame || !frame.getLength()) return [p[0], p[1]];
    const ip = iPoint([p[0], p[1], 0, 0]);
    const out = inverse ? frame.inverseTransform(ip) : frame.transform(ip);
    return [out.v[0], out.v[1]];
}

/** wallpaper metadata carried by group (or its Dirichlet source) */
function groupWallpaperInfo(group){
    if (!group) return null;
    if (group.wallpaper && group.wallpaper.type && group.wallpaper.type !== 'trivial') return group.wallpaper;
    const src = group.dirichletSource;
    if (src && src.wallpaper && src.wallpaper.type && src.wallpaper.type !== 'trivial') return src.wallpaper;
    return null;
}

/** normalize a wallpaper group name to canonical WallpaperGroupNames casing */
function canonicalType(type){
    if (type === '*x') return '*X';
    if (type === '22x') return '22X';
    if (type === 'xx') return 'XX';
    if (type === 'o') return 'O';
    return type;
}

/** ensure polygon vertices are counter-clockwise (reversing vertices & remapping edge specs if needed) */
function orientCCW(verts, specs){
    let area2 = 0;
    const n = verts.length;
    for (let i = 0; i < n; i++) {
        const a = verts[i], b = verts[(i + 1) % n];
        area2 += a[0]*b[1] - b[0]*a[1];
    }
    if (area2 >= 0) return { verts, specs };
    // Reversing vertex list [v0, v1, ..., v_{n-1}] -> [v0, v_{n-1}, ..., v1]:
    // new edge k runs from old vertex (n - k) % n to old vertex (n - 1 - k) % n,
    // which is old edge (n - 1 - k) traversed backwards
    const newVerts = [verts[0], ...verts.slice(1).reverse()];
    const oldToNew = (oldEdge) => n - 1 - oldEdge;
    const newSpecs = new Array(n);
    for (let oldK = 0; oldK < n; oldK++) {
        const s = specs[oldK];
        const nk = oldToNew(oldK);
        if (s.locked) newSpecs[nk] = { locked: true };
        else newSpecs[nk] = { pair: oldToNew(s.pair), fn: s.fn };
    }
    return { verts: newVerts, specs: newSpecs };
}

// ---------------------------------------------------------------------------
// Complete catalog of all 46 fundamental-domain (c1) wallpaper tile shapes
//
// Each entry:
//   id       stable identifier
//   label    concise human-readable name (shown in TileTool shape menu)
//   heesch   Heesch / Grünbaum-Shephard IH tag
//   dofs     corner degrees of freedom (used to group free-corner shapes first)
//   build(p) -> { verts: [[x,y], ...], specs: [{ locked: true } | { pair, fn }] }
//            specs[k] describes edge k from verts[k] to verts[(k+1)%n];
//            for a paired edge, fn maps edge k onto edge pair (need only be
//            supplied on one side of each pair — inverse is derived automatically)
// ---------------------------------------------------------------------------

function makePairs(n, pairs){
    const specs = Array.from({ length: n }, () => ({ locked: true }));
    for (const [i, j, fn] of pairs) {
        specs[i] = { pair: j, fn };
        specs[j] = { pair: i, fn: invertEuclidean(fn) };
    }
    return specs;
}

const CATALOG = {
    '*632': [
        {
            id: 's632_tri', label: '30-60-90 triangle', heesch: 'M-M-M (IH93)', dofs: 0,
            build: ({ a }) => ({
                verts: [[0, 0], [a/2, 0], [0, a*SQRT3/2]],
                specs: makePairs(3, []),
            }),
        },
    ],
    '*442': [
        {
            id: 's442_tri', label: '45-45-90 triangle', heesch: 'M-M-M (IH77)', dofs: 0,
            build: ({ a }) => ({
                verts: [[0, 0], [a/2, 0], [0, a/2]],
                specs: makePairs(3, []),
            }),
        },
    ],
    '*333': [
        {
            id: 's333_tri', label: 'Equilateral triangle', heesch: 'M-M-M (IH92)', dofs: 0,
            build: ({ a }) => ({
                verts: [[-a/2, 0], [a/2, 0], [0, a*SQRT3/2]],
                specs: makePairs(3, []),
            }),
        },
    ],
    '*2222': [
        {
            id: 's2222_rect', label: 'Rectangle', heesch: 'M-M-M-M (IH76)', dofs: 0,
            build: ({ a, b }) => ({
                verts: [[0, 0], [a/2, 0], [a/2, b/2], [0, b/2]],
                specs: makePairs(4, []),
            }),
        },
    ],
    '**': [
        {
            id: 'ss_rect', label: 'Rectangle / Parallelogram', heesch: 'M-T-M-T', dofs: 2,
            build: ({ a, b }) => ({
                verts: [[0, -b/2], [a/2, -b/2], [a/2, b/2], [0, b/2]],
                specs: makePairs(4, [[0, 2, tr(0, b)]]),
            }),
        },
    ],
    '4*2': [
        {
            id: '4s2_square', label: 'Square / Kite (4-*-*2-*)', heesch: 'M-M-C4', dofs: 1,
            build: ({ a }) => ({
                verts: [[a/2, 0], [a/2, a/2], [0, a/2], [0, 0]],
                specs: makePairs(4, [[0, 3, rot(a/2, 0, 90)]]),
            }),
        },
        {
            id: '4s2_tri', label: 'Triangle (4-*2-*2)', heesch: 'M-C4', dofs: 0,
            build: ({ a }) => ({
                verts: [[0, -a/2], [a/2, 0], [0, a/2]],
                specs: makePairs(3, [[0, 1, rot(a/2, 0, -90)]]),
            }),
        },
    ],
    '3*3': [
        {
            id: '3s3_kite', label: 'Kite (3-*-*3-*)', heesch: 'M-M-C3', dofs: 1,
            build: ({ a }) => {
                const H = a*SQRT3/2;
                return {
                    verts: [[a/2, 0], [3*a/4, H/2], [0, H], [0, 0]],
                    specs: makePairs(4, [[0, 3, rot(a/2, 0, 120)]]),
                };
            },
        },
        {
            id: '3s3_tri', label: 'Triangle (3-*3-*3)', heesch: 'M-C3', dofs: 0,
            build: ({ a }) => {
                const H = a*SQRT3/2;
                return {
                    verts: [[0, -H], [a/2, 0], [0, H]],
                    specs: makePairs(3, [[0, 1, rot(a/2, 0, -120)]]),
                };
            },
        },
    ],
    '2*22': [
        {
            id: '2s22_rect', label: 'Rectangle (3M + C)', heesch: 'M-M-M-C', dofs: 1,
            build: ({ a, b }) => ({
                verts: [[0, -b/2], [a/2, -b/2], [a/2, b/2], [0, b/2], [0, 0]],
                specs: makePairs(5, [[3, 4, rot180(0, 0)]]),
            }),
        },
        {
            id: '2s22_rect_alt', label: 'Rectangle (alt mirror, 3M + C)', heesch: 'M-M-M-C', dofs: 1,
            build: ({ a, b }) => ({
                verts: [[-a/2, 0], [0, 0], [a/2, 0], [a/2, b/2], [-a/2, b/2]],
                specs: makePairs(5, [[0, 1, rot180(0, 0)]]),
            }),
        },
        {
            id: '2s22_tri', label: 'Right triangle (2M + C)', heesch: 'M-M-C', dofs: 0,
            build: ({ a, b }) => ({
                verts: [[a/2, -b/2], [a/2, b/2], [-a/2, b/2], [0, 0]],
                specs: makePairs(4, [[2, 3, rot180(0, 0)]]),
            }),
        },
    ],
    '*X': [
        {
            id: 'sx_pentagon', label: 'Pentagon (M-T-G-G-T)', heesch: 'M-T-G-G-T', dofs: 3,
            build: ({ a, b }) => ({
                verts: [[-a, b/2], [-a, b/6], [0, -b/6], [a, b/6], [a, b/2]],
                specs: makePairs(5, [[0, 3, tr(2*a, 0)], [1, 2, glideX(0, a)]]),
            }),
        },
        {
            id: 'sx_rect', label: 'Rectangle (M-G-M-G)', heesch: 'M-G-M-G', dofs: 2,
            build: ({ a, b }) => ({
                verts: [[-a/2, -b/2], [a/2, -b/2], [a/2, b/2], [-a/2, b/2]],
                specs: makePairs(4, [[1, 3, glideX(0, -a)]]),
            }),
        },
        {
            id: 'sx_tri', label: 'Triangle (M-G-G)', heesch: 'M-G-G', dofs: 1,
            build: ({ a, b }) => ({
                verts: [[-a, b/2], [0, -b/2], [a, b/2]],
                specs: makePairs(3, [[0, 1, glideX(0, a)]]),
            }),
        },
    ],
    '22*': [
        {
            id: '22s_pentagon', label: 'Pentagon (M-T-C-C-T)', heesch: 'M-T-C-C-T', dofs: 3,
            build: ({ a, b }) => ({
                verts: [[-a/4, b/2], [-a/4, b/6], [0, 0], [a/4, -b/6], [a/2, 0], [3*a/4, b/6], [3*a/4, b/2]],
                specs: makePairs(7, [[0, 5, tr(a, 0)], [1, 2, rot180(0, 0)], [3, 4, rot180(a/2, 0)]]),
            }),
        },
        {
            id: '22s_rect', label: 'Rectangle (M-C-M-C)', heesch: 'M-C-M-C', dofs: 2,
            build: ({ a, b }) => ({
                verts: [[0, -b/2], [a/2, -b/2], [a/2, 0], [a/2, b/2], [0, b/2], [0, 0]],
                specs: makePairs(6, [[1, 2, rot180(a/2, 0)], [4, 5, rot180(0, 0)]]),
            }),
        },
        {
            id: '22s_trap', label: 'Wide rectangle / Trapezoid (M-T-C-T)', heesch: 'M-T-C-T', dofs: 1,
            build: ({ a, b }) => ({
                verts: [[-a/2, b/2], [-a/2, 0], [0, 0], [a/2, 0], [a/2, b/2]],
                specs: makePairs(5, [[0, 3, tr(a, 0)], [1, 2, rot180(0, 0)]]),
            }),
        },
        {
            id: '22s_tri', label: 'Triangle (M-C-C)', heesch: 'M-C-C', dofs: 1,
            build: ({ a, b }) => ({
                verts: [[-a/4, b/2], [0, 0], [a/4, -b/2], [a/2, 0], [3*a/4, b/2]],
                specs: makePairs(5, [[0, 1, rot180(0, 0)], [2, 3, rot180(a/2, 0)]]),
            }),
        },
    ],
    'O': [
        {
            id: 'o_hex', label: 'Hexagon (TTTTTT, IH1)', heesch: 'TTTTTT (IH1)', dofs: 4,
            build: ({ a, b, angle_a, angle_b }) => {
                const u = [a*Math.cos(angle_a), a*Math.sin(angle_a)];
                const v = [b*Math.cos(angle_b), b*Math.sin(angle_b)];
                const pt = (su, sv) => [su*u[0] + sv*v[0], su*u[1] + sv*v[1]];
                return orientCCW(
                    [pt(-1/3, -1/3), pt(1/3, -2/3), pt(2/3, -1/3), pt(1/3, 1/3), pt(-1/3, 2/3), pt(-2/3, 1/3)],
                    makePairs(6, [[0, 3, tr(v[0], v[1])], [1, 4, tr(v[0] - u[0], v[1] - u[1])], [2, 5, tr(-u[0], -u[1])]]),
                );
            },
        },
        {
            id: 'o_para', label: 'Parallelogram (TTTT, IH41)', heesch: 'TTTT (IH41)', dofs: 2,
            build: ({ a, b, angle_a, angle_b }) => {
                const u = [a*Math.cos(angle_a), a*Math.sin(angle_a)];
                const v = [b*Math.cos(angle_b), b*Math.sin(angle_b)];
                const pt = (su, sv) => [su*u[0] + sv*v[0], su*u[1] + sv*v[1]];
                return orientCCW(
                    [pt(-0.5, -0.5), pt(0.5, -0.5), pt(0.5, 0.5), pt(-0.5, 0.5)],
                    makePairs(4, [[0, 2, tr(v[0], v[1])], [1, 3, tr(-u[0], -u[1])]]),
                );
            },
        },
    ],
    'XX': [
        {
            id: 'xx_hex_ih2', label: 'Hexagon (T + 2G, IH2)', heesch: 'TG1G2TG2G1 (IH2)', dofs: 4,
            build: ({ a, b }) => ({
                verts: [[a/4, -b/4], [3*a/4, b/4], [a/4, 3*b/4], [-a/4, 3*b/4], [-3*a/4, b/4], [-a/4, -b/4]],
                specs: makePairs(6, [[0, 4, glideX(0, -a)], [1, 3, glideX(b/2, -a)], [2, 5, tr(0, -b)]]),
            }),
        },
        {
            id: 'xx_hex_ih3', label: 'Hexagon (T∥ + 2G adj, IH3)', heesch: 'TG1G1TG2G2 (IH3)', dofs: 4,
            build: ({ a, b }) => ({
                verts: [[-a, 3*b/8], [-a, b/8], [0, -b/8], [a, b/8], [a, 3*b/8], [0, 5*b/8]],
                specs: makePairs(6, [[0, 3, tr(2*a, 0)], [1, 2, glideX(0, a)], [4, 5, glideX(b/2, -a)]]),
            }),
        },
        {
            id: 'xx_rect', label: 'Rectangle / Parallelogram (TGTG, IH43)', heesch: 'TGTG (IH43)', dofs: 2,
            build: ({ a, b }) => ({
                verts: [[a/2, -b/2], [a/2, b/2], [-a/2, b/2], [-a/2, -b/2]],
                specs: makePairs(4, [[0, 2, glideX(0, -a)], [1, 3, tr(0, -b)]]),
            }),
        },
        {
            id: 'xx_diamond', label: 'Diamond / Chevron (G1G1G2G2, IH44)', heesch: 'G1G1G2G2 (IH44)', dofs: 2,
            build: ({ a, b }) => ({
                verts: [[-a, b/4], [0, -b/4], [a, b/4], [0, 3*b/4]],
                specs: makePairs(4, [[0, 1, glideX(0, a)], [2, 3, glideX(b/2, -a)]]),
            }),
        },
    ],
    '333': [
        {
            id: '333_hex', label: 'Hexagon (3a-3b-3c, C3C3C3 / IH7)', heesch: 'C3C3C3 (IH7)', dofs: 2,
            build: ({ a }) => {
                const H = a*SQRT3/2;
                return {
                    verts: [[-a/2, 0], [-a/2, -2*H/3], [0, -H], [a/2, -2*H/3], [a/2, 0], [0, H/3]],
                    specs: makePairs(6, [[0, 5, rot(-a/2, 0, 120)], [1, 2, rot(0, -H, -120)], [3, 4, rot(a/2, 0, -120)]]),
                };
            },
        },
        {
            id: '333_rhomb_ab', label: 'Rhombus (3a-3c-3b-3c)', heesch: 'C3C3', dofs: 0,
            build: ({ a }) => {
                const H = a*SQRT3/2;
                return {
                    verts: [[a/2, 0], [0, H], [-a/2, 0], [0, -H]],
                    specs: makePairs(4, [[0, 3, rot(a/2, 0, 120)], [1, 2, rot(-a/2, 0, -120)]]),
                };
            },
        },
        {
            id: '333_rhomb_ac', label: 'Rhombus (3a-3b-3c-3b)', heesch: 'C3C3', dofs: 0,
            build: ({ a }) => {
                const H = a*SQRT3/2;
                return {
                    verts: [[-a/2, 0], [a/2, 0], [a, H], [0, H]],
                    specs: makePairs(4, [[0, 1, rot(a/2, 0, -120)], [2, 3, rot(0, H, -120)]]),
                };
            },
        },
        {
            id: '333_rhomb_bc', label: 'Rhombus (3b-3a-3c-3a)', heesch: 'C3C3', dofs: 0,
            build: ({ a }) => {
                const H = a*SQRT3/2;
                return {
                    verts: [[-a, H], [-a/2, 0], [a/2, 0], [0, H]],
                    specs: makePairs(4, [[0, 1, rot(-a/2, 0, -120)], [2, 3, rot(0, H, -120)]]),
                };
            },
        },
    ],
    '442': [
        {
            id: '442_pent', label: 'Pentagon (4a-4b-2, C4C4C)', heesch: 'C4C4C', dofs: 2,
            build: ({ a }) => ({
                verts: [[a/2, 0], [a/3, a/3], [0, a/2], [-a/6, a/6], [0, 0], [a/6, -a/6]],
                specs: makePairs(6, [[0, 5, rot(a/2, 0, 90)], [1, 2, rot(0, a/2, -90)], [3, 4, rot180(0, 0)]]),
            }),
        },
        {
            id: '442_tri_4a', label: 'Triangle (4a-4b-4b)', heesch: 'C4C', dofs: 0,
            build: ({ a }) => ({
                verts: [[0, -a/2], [a/2, 0], [0, a/2], [0, 0]],
                specs: makePairs(4, [[0, 1, rot(a/2, 0, -90)], [2, 3, rot180(0, 0)]]),
            }),
        },
        {
            id: '442_tri_4b', label: 'Triangle (4b-4a-4a)', heesch: 'C4C', dofs: 0,
            build: ({ a }) => ({
                verts: [[-a/2, 0], [0, 0], [a/2, 0], [0, a/2]],
                specs: makePairs(4, [[0, 1, rot180(0, 0)], [2, 3, rot(0, a/2, -90)]]),
            }),
        },
        {
            id: '442_square', label: 'Square (4a-2-4b-2)', heesch: 'C4C4', dofs: 0,
            build: ({ a }) => ({
                verts: [[0, 0], [a/2, 0], [a/2, a/2], [0, a/2]],
                specs: makePairs(4, [[0, 1, rot(a/2, 0, -90)], [2, 3, rot(0, a/2, -90)]]),
            }),
        },
    ],
    '632': [
        {
            id: '632_pent', label: 'Pentagon (6-3-2, C3C6C / IH21)', heesch: 'C3C6C (IH21)', dofs: 2,
            build: ({ a }) => {
                const H = a*SQRT3/2;
                return {
                    verts: [[a/2, 0], [a/2, H/2], [0, H], [-a/8, H/4], [0, 0], [a/8, -H/4]],
                    specs: makePairs(6, [[0, 5, rot(a/2, 0, 120)], [1, 2, rot(0, H, -60)], [3, 4, rot180(0, 0)]]),
                };
            },
        },
        {
            id: '632_tri_636', label: 'Triangle (6-3-6)', heesch: 'C3C', dofs: 0,
            build: ({ a }) => {
                const H = a*SQRT3/2;
                return {
                    verts: [[0, -H], [a/2, 0], [0, H], [0, 0]],
                    specs: makePairs(4, [[0, 1, rot(a/2, 0, -120)], [2, 3, rot180(0, 0)]]),
                };
            },
        },
        {
            id: '632_tri_633', label: 'Triangle (6-3-3)', heesch: 'C6C', dofs: 0,
            build: ({ a }) => {
                const H = a*SQRT3/2;
                return {
                    verts: [[-a/2, 0], [0, 0], [a/2, 0], [0, H]],
                    specs: makePairs(4, [[0, 1, rot180(0, 0)], [2, 3, rot(0, H, -60)]]),
                };
            },
        },
        {
            id: '632_kite', label: 'Kite (6-2-3-2)', heesch: 'C6C3', dofs: 0,
            build: ({ a }) => {
                const H = a*SQRT3/2;
                return {
                    verts: [[0, 0], [a/2, 0], [3*a/4, H/2], [0, H]],
                    specs: makePairs(4, [[0, 1, rot(a/2, 0, -120)], [2, 3, rot(0, H, -60)]]),
                };
            },
        },
    ],
    '2222': (() => {
        // Affine chart from (u, v) = (M1 - M0, M3 - M0) = ((a, 2c), (0, b/2)) with origin M0 = (0, -c)
        const chart2222 = ({ a, b, c }) => {
            const pt = (su, sv) => [su*a, -c + su*(2*c) + sv*(b/2)];
            const M0 = pt(0, 0), M1 = pt(1, 0), M2 = pt(1, 1), M3 = pt(0, 1);
            const M2b = pt(1, -1);
            return { pt, M0, M1, M2, M3, M2b, Tv: tr(0, b) };
        };
        return [
            {
                id: '2222_hex', label: 'Hexagon (TCCCCT, IH4)', heesch: 'TCCCCT (IH4)', dofs: 4,
                build: (p) => {
                    const { pt, M0, M1, M2, M3, Tv } = chart2222(p);
                    return {
                        verts: [pt(1/3, -1/2), pt(2/3, -1/2), M1, pt(4/3, 1/2), M2, pt(2/3, 3/2), pt(1/3, 3/2), M3, pt(-1/3, 1/2), M0],
                        specs: makePairs(10, [[0, 5, Tv], [1, 2, rot180(...M1)], [3, 4, rot180(...M2)], [6, 7, rot180(...M3)], [8, 9, rot180(...M0)]]),
                    };
                },
            },
            {
                id: '2222_para', label: 'Parallelogram (CCCC, IH46)', heesch: 'CCCC (IH46)', dofs: 2,
                build: (p) => {
                    const { pt, M0, M1, M2, M3 } = chart2222(p);
                    return {
                        verts: [pt(-1/2, 1/2), M0, pt(1/2, -1/2), M1, pt(3/2, 1/2), M2, pt(1/2, 3/2), M3],
                        specs: makePairs(8, [[0, 1, rot180(...M0)], [2, 3, rot180(...M1)], [4, 5, rot180(...M2)], [6, 7, rot180(...M3)]]),
                    };
                },
            },
            {
                id: '2222_pent', label: 'Pentagon (TCCTC)', heesch: 'TCCTC', dofs: 2,
                build: (p) => {
                    const { pt, M0, M1, M2, M3, Tv } = chart2222(p);
                    return {
                        verts: [pt(0, -1), pt(2/3, -1/2), M1, pt(4/3, 1/2), M2, pt(2/3, 3/2), M3, M0],
                        specs: makePairs(8, [[0, 5, Tv], [1, 2, rot180(...M1)], [3, 4, rot180(...M2)], [6, 7, rot180(...M0)]]),
                    };
                },
            },
            {
                id: '2222_quad', label: 'Quad (CTCT)', heesch: 'CTCT', dofs: 0,
                build: (p) => {
                    const { pt, M0, M1, M2, M3, Tv } = chart2222(p);
                    return {
                        verts: [pt(0, -1), pt(1, -1), M1, M2, M3, M0],
                        specs: makePairs(6, [[0, 3, Tv], [1, 2, rot180(...M1)], [4, 5, rot180(...M0)]]),
                    };
                },
            },
            {
                id: '2222_tri', label: 'Triangle (CCC)', heesch: 'CCC', dofs: 0,
                build: (p) => {
                    const { pt, M0, M1, M2b } = chart2222(p);
                    return {
                        verts: [pt(0, -1), M2b, pt(2, -1), M1, pt(0, 1), M0],
                        specs: makePairs(6, [[0, 1, rot180(...M2b)], [2, 3, rot180(...M1)], [4, 5, rot180(...M0)]]),
                    };
                },
            },
        ];
    })(),
    '22X': (() => {
        // Normalized (x/a, y/b) coordinates for iGroup_22X(a, b):
        // Gx(x,y) = (x+a, -y), Gy(x,y) = (-x, y+b), 2a = (a/2, -b/2), 2b = (a/2, b/2)
        const s22x = ({ a, b }) => ({
            pt: (u, v) => [u*a, v*b],
            Gx: glideX(0, a), GxInv: glideX(0, -a),
            Gy: glideY(0, b), GyInv: glideY(0, -b),
            Ty: tr(0, 2*b),
            R2a: rot180(a/2, -b/2), R2b: rot180(a/2, b/2),
        });
        return [
            {
                id: '22x_hex_ih6', label: 'Hexagon (2G + 2C, IH6)', heesch: 'G1CG2G1CG2 (IH6)', dofs: 4,
                build: (p) => {
                    const { pt, GxInv, Gy, R2a, R2b } = s22x(p);
                    return {
                        verts: [pt(3/4, 1/4), pt(1/2, 1/2), pt(1/4, 3/4), pt(-1/4, 1/4), pt(-1/4, -1/4), pt(1/4, -3/4), pt(1/2, -1/2), pt(3/4, -1/4)],
                        specs: makePairs(8, [[0, 1, R2b], [2, 4, invertEuclidean(Gy)], [3, 7, invertEuclidean(GxInv)], [5, 6, R2a]]),
                    };
                },
            },
            {
                id: '22x_hex_ih5', label: 'Hexagon (T + G + 2C, IH5)', heesch: 'TGGTC1C2 (IH5)', dofs: 4,
                build: (p) => {
                    const { pt, GyInv, Ty, R2a, R2b } = s22x(p);
                    return {
                        verts: [pt(1/8, -1), pt(3/8, -1), pt(1/2, -1/2), pt(5/8, 0), pt(1/2, 1/2), pt(3/8, 1), pt(1/8, 1), pt(-1/8, 0)],
                        specs: makePairs(8, [[0, 5, Ty], [1, 2, R2a], [3, 4, R2b], [6, 7, GyInv]]),
                    };
                },
            },
            {
                id: '22x_quad_gcgc', label: 'Quad (G-C-G-C)', heesch: 'GCGC', dofs: 2,
                build: (p) => {
                    const { pt, GxInv, R2a, R2b } = s22x(p);
                    return {
                        verts: [pt(1, -1/2), pt(1, 1/2), pt(1/2, 1/2), pt(0, 1/2), pt(0, -1/2), pt(1/2, -1/2)],
                        specs: makePairs(6, [[0, 3, GxInv], [1, 2, R2b], [4, 5, R2a]]),
                    };
                },
            },
            {
                id: '22x_quad_ggcc', label: 'Quad (G-G-C-C)', heesch: 'GGCC', dofs: 2,
                build: (p) => {
                    const { pt, GyInv, R2a, R2b } = s22x(p);
                    return {
                        verts: [pt(3/4, 0), pt(1/2, 1/2), pt(1/4, 1), pt(-1/4, 0), pt(1/4, -1), pt(1/2, -1/2)],
                        specs: makePairs(6, [[0, 1, R2b], [2, 3, GyInv], [4, 5, R2a]]),
                    };
                },
            },
            {
                id: '22x_pent_2gc', label: 'Pentagon (2G + C)', heesch: 'G1G2CG2G1', dofs: 2,
                build: (p) => {
                    const { pt, GxInv, GyInv, R2b } = s22x(p);
                    return {
                        verts: [pt(1/2, -1/2), pt(3/4, 1/4), pt(1/2, 1/2), pt(1/4, 3/4), pt(-1/2, 1/2), pt(-1/4, -1/4)],
                        specs: makePairs(6, [[0, 4, GxInv], [1, 2, R2b], [3, 5, GyInv]]),
                    };
                },
            },
            {
                id: '22x_pent_tgc', label: 'Pentagon (T + G + C)', heesch: 'TGGTC', dofs: 2,
                build: (p) => {
                    const { pt, GyInv, Ty, R2a } = s22x(p);
                    return {
                        verts: [pt(1/4, -3/2), pt(1/2, -3/2), pt(1/2, -1/2), pt(1/2, 1/2), pt(1/4, 1/2), pt(-1/4, -1/2)],
                        specs: makePairs(6, [[0, 3, Ty], [1, 2, R2a], [4, 5, GyInv]]),
                    };
                },
            },
            {
                id: '22x_rect', label: 'Rectangle (G1G2G1G2)', heesch: 'G1G2G1G2', dofs: 0,
                build: (p) => {
                    const { pt, GxInv, GyInv } = s22x(p);
                    return {
                        verts: [pt(1/2, -1/2), pt(1/2, 1/2), pt(-1/2, 1/2), pt(-1/2, -1/2)],
                        specs: makePairs(4, [[0, 2, GxInv], [1, 3, GyInv]]),
                    };
                },
            },
            {
                id: '22x_tri', label: 'Triangle (G-G-C)', heesch: 'GGC', dofs: 0,
                build: (p) => {
                    const { pt, GyInv, R2b } = s22x(p);
                    return {
                        verts: [pt(1/2, -1/2), pt(1/2, 1/2), pt(1/2, 3/2), pt(-1/2, 1/2)],
                        specs: makePairs(4, [[0, 1, R2b], [2, 3, GyInv]]),
                    };
                },
            },
        ];
    })(),
};

/**
 * list of isohedral tile shapes available for the group (empty for non-wallpaper
 * groups): [{ id, label, heesch, dofs, edges }]
 */
function wallpaperTileShapes(group){
    const wp = groupWallpaperInfo(group);
    if (!wp) return [];
    const list = CATALOG[canonicalType(wp.type)];
    if (!list) return [];
    return list.map(s => ({ id: s.id, label: s.label, heesch: s.heesch, dofs: s.dofs }));
}

/**
 * resolve a canonical Euclidean isometry fn (mapped into active group coords
 * via frame) into a word in the active group's generators by folding seeds into
 * the active fundamental domain via toFundDomain(); null if unresolved
 */
function resolveWord(group, fn, frame, seed, checkPairs){
    if (!group || !group.toFundDomain) return null;
    const invFn = invertEuclidean(fn);
    const Ginv = (p) => mapByFrame(frame, invFn(mapByFrame(frame, p, true)), false);
    const offsets = [[0.073, 0.041], [-0.059, 0.083], [0.047, -0.067], [-0.031, -0.053], [0.113, -0.029]];
    let span = 0;
    for (const [src, dst] of checkPairs) span = Math.max(span, dist(src, dst));
    if (!(span > 1.e-6) && checkPairs.length >= 2) span = dist(checkPairs[0][0], checkPairs[1][0]);
    const tol = MATCH_TOL*Math.max(1.e-3, span);
    const verifies = (word) => {
        if (!word) return false;
        const m = wordMap(group, word);
        if (!m) return false;
        for (const [src, dst] of checkPairs) {
            const img = m(src);
            if (!img || !Number.isFinite(img[0]) || !Number.isFinite(img[1]) || dist(img, dst) > tol) return false;
        }
        return true;
    };
    for (const [ox, oy] of offsets) {
        const p = mapByFrame(frame, [seed.center[0] + ox*seed.radius, seed.center[1] + oy*seed.radius], false);
        if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
        const f0 = group.toFundDomain({ pnt: iPoint([p[0], p[1], 0, 0]), maxIterations: 200 });
        if (!f0 || !f0.inDomain) continue;
        const o = [f0.pnt.v[0], f0.pnt.v[1]];
        const q = Ginv(o);
        if (!Number.isFinite(q[0]) || !Number.isFinite(q[1])) continue;
        const f = group.toFundDomain({ pnt: iPoint([q[0], q[1], 0, 0]), maxIterations: 200 });
        if (!f || !f.inDomain || !f.word) continue;
        if (verifies(f.word)) return f.word;
    }
    return null;
}

/**
 * build a tile item from a named wallpaper isohedral shape in CATALOG, in world
 * coordinates (fromPattern: pattern -> world similarity); returns null when the
 * group is not a matching wallpaper group or the shape id is unknown
 */
function tileFromWallpaperShape(group, shapeId, fromPattern, style, curves = false){
    const wp = groupWallpaperInfo(group);
    if (!wp) return null;
    const list = CATALOG[canonicalType(wp.type)];
    if (!list) return null;
    const entry = list.find(s => s.id === shapeId);
    if (!entry) return null;

    const built = entry.build(wp);
    if (!built || !built.verts || built.verts.length < 3) return null;
    const { verts, specs } = orientCCW(built.verts, built.specs);
    const n = verts.length;
    const frame = wp.frame || null;

    // Interior reference point in canonical coords (centroid) for side normal orientation & word seeds
    let cx = 0, cy = 0;
    for (const v of verts) { cx += v[0]; cy += v[1]; }
    cx /= n; cy /= n;
    const centroid = [cx, cy];
    let radius = 0;
    for (const v of verts) radius = Math.max(radius, dist(centroid, v));
    const home = { center: centroid, radius: radius > 1.e-6 ? radius : 1 };

    // Map canonical corners, edge midpoints, and edge splanes through frame
    const corners = verts.map(v => mapByFrame(frame, v, false));
    const edges = [];
    for (let k = 0; k < n; k++) {
        const aCan = verts[k], bCan = verts[(k + 1) % n];
        const midCan = [0.5*(aCan[0] + bCan[0]), 0.5*(aCan[1] + bCan[1])];
        const a = corners[k], b = corners[(k + 1) % n];
        const mid = mapByFrame(frame, midCan, false);
        const spCan = lineThrough(aCan, bCan, centroid);
        const sp = (spCan && frame && frame.getLength()) ? frame.transform(spCan) : spCan;
        const spec = specs[k];
        const curved = !!sp && sp.type === SPLANE_SPHERE;
        const points = sp ? sidePoints(sp, a, b, mid, curved ? ARC_SEGMENTS : 1) : [a[0], a[1], b[0], b[1]];
        const course = sp ? sideCourse(sp, a, b, mid) : {};
        if (spec.locked) {
            const Rcan = lineMirrorFn(aCan, bCan);
            // Probe off the mirror to distinguish reflection from identity
            const dir = [bCan[0] - aCan[0], bCan[1] - aCan[1]];
            const probeCan = [midCan[0] - 0.1*dir[1], midCan[1] + 0.1*dir[0]];
            const probeImgCan = Rcan(probeCan);
            const word = resolveWord(group, Rcan, frame, home, [
                [a, a], [b, b],
                [mapByFrame(frame, probeCan, false), mapByFrame(frame, probeImgCan, false)],
            ]);
            edges.push({ points, course, pair: null, word, reversed: false, locked: true });
        } else {
            const p = spec.pair;
            const pa = corners[p], pb = corners[(p + 1) % n];
            const ia = mapByFrame(frame, spec.fn(aCan), false);
            const ib = mapByFrame(frame, spec.fn(bCan), false);
            const dRev = dist(ia, pb) + dist(ib, pa), dFwd = dist(ia, pa) + dist(ib, pb);
            const reversed = dRev <= dFwd;
            const im = mapByFrame(frame, spec.fn(midCan), false);
            const word = resolveWord(group, spec.fn, frame, home, [
                [a, reversed ? pb : pa],
                [b, reversed ? pa : pb],
                [mid, im],
            ]);
            if (!word) return null;
            edges.push({ points, course, pair: p, word, reversed, locked: false });
        }
    }

    // Re-sample paired arcs/lines consistently (matching tileFromDomain)
    for (let k = 0; k < n; k++) {
        const e = edges[k];
        if (e.pair === null || e.pair < k) continue;
        const partner = edges[e.pair];
        const map = wordMap(group, e.word);
        if (!map) return null;
        const a = e.points.slice(0, 2), b = e.points.slice(-2);
        const pa = partner.points.slice(0, 2), pb = partner.points.slice(-2);
        const anyArc = !!(e.course.arc || partner.course.arc);
        if (anyArc && e.points.length/2 - 1 < ARC_SEGMENTS) {
            const q = sideDivision(e.course, a, b, ARC_SEGMENTS);
            e.points = q.flat();
        }
        const inner = [];
        for (let i = 2; i + 3 < e.points.length; i += 2) inner.push(map([e.points[i], e.points[i + 1]]));
        if (e.reversed) inner.reverse();
        partner.points = [...pa, ...inner.flat(), ...pb];
        if (curves) {
            const imageOf = (q) => { const im = q.slice(1, -1).map(map); if (e.reversed) im.reverse(); return [pa, ...im, pb]; };
            let segs = Math.max(piecesOf(e.course), piecesOf(partner.course)), q, qp;
            for (;; segs++) {
                q = sideDivision(e.course, a, b, segs);
                qp = imageOf(q);
                if (segs >= ARC_PIECES_MOST || !pieceTurnsSafe(partner.course, qp)) break;
            }
            e.nodes = sideNodes(e.course, q);
            partner.nodes = sideNodes(partner.course, qp);
            partner.fitted = true;
        }
    }

    if (curves) return curvedDomainTile(edges, fromPattern, style);

    const points = [];
    const tileEdges = [];
    for (const e of edges) {
        const pts = e.points;
        for (let i = 0; i + 3 < pts.length; i += 2) points.push(...fromPattern.map(pts[i], pts[i + 1]));
        tileEdges.push({ count: pts.length/2 - 1, pair: e.pair, word: e.word, reversed: e.reversed, locked: e.locked });
    }
    return { type: 'polyline', closed: true, points, style, tile: { edges: tileEdges } };
}

function pieceTurnsSafe(course, q){
    if (!course.arc) return false;
    const { c, d } = course.arc;
    const TWO_PI = 2*Math.PI;
    const ang = p => Math.atan2(p[1] - c[1], p[0] - c[0]);
    const wrap = t => ((t % TWO_PI) + TWO_PI) % TWO_PI;
    for (let i = 0; i + 1 < q.length; i++) {
        let t = wrap(ang(q[i + 1]) - ang(q[i]));
        if (d < 0) t -= TWO_PI;
        if (Math.abs(t) > 1.15*ARC_PIECE) return true;
    }
    return false;
}

export {
    wallpaperTileShapes,
    tileFromWallpaperShape,
    groupWallpaperInfo,
    CATALOG as WALLPAPER_TILE_CATALOG,
};
