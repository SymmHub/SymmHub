//
//  InversiveMoves - the moves of the navigator's inversive mode
//  (docs/navigation_tool_plan.md section 3, outside the repository)
//
//  The moves are Moebius maps of the view plane with a pole O in the part of
//  infinity: a Euclidean move S (a translation, a dilation, a turn) fixing
//  infinity, conjugated by the inversion J in a circle about O, is J S J and
//  fixes O. S is two mirrors, so J S J is the two mirrors J(m0), J(m1)
//  (J m1 J J m0 J = J m1 m0 J). With O at infinity (null) the moves are S.
//
//  J's radius is the distance of the move's point p from O, so J fixes p
//  and the numbers stay of the size of the view. J reverses orientation: a
//  turn by a at J(p) = p is a turn by -a after the conjugation, so S turns
//  by -a. A dilation by f at p is one by f after it (by 1/f at O).
//
//    inversiveDrag(p0, p1, pole)   the parabolic map fixing O taking p0 to p1
//                                  (the translation p0 -> p1 for O at infinity)
//    inversiveDilation(p, f, pole) the hyperbolic map with the fixed points p
//                                  and O, multiplier f at p
//    inversiveTurn(p, a, pole)     the elliptic map with the fixed points p
//                                  and O, turning by a (counterclockwise) at p
//
//  Each returns [m0, m1] (the first acts first) or null for no move: a
//  point at the pole, no step.
//
//  The frame of a group's geometry (docs/navigation_tool_plan.md section 4):
//  the hyperbolic and spherical moves are made in the model of the unit
//  circle; a group whose absolute is another circle gets them conjugated by
//  the frame T, the mirrors taking the unit circle onto its absolute in the
//  view plane (the similarity to the absolute in the world, then the Moebius
//  transform):
//
//    similarityMirrors(c, r)       the mirrors of z -> c + r z
//    frameToModel(T, p)            the model point T^-1(p) of the view point p
//    frameMirrors(T, mirrors)      the mirrors of T S T^-1, S the two mirrors
//    frameReverses(T)              T reverses the orientation (an odd count)
//    frameImageOfInfinity(T)       T(infinity), null for infinity itself
//    frameImage(T, q)              T(q), q null for infinity, null for infinity
//
//  The euclidean mode (docs/navigation_modes_plan.md 3.1) makes the inversive
//  moves with the pole the tiling's infinity in the view plane, T(infinity)
//  for T the Moebius transform; the inversive mode's pole O is a point of the
//  tiling's plane (3.4), in the view plane T(O).
//

import {
    iPlane,
    iSphere,
    iPoint,
    iTransformU4,
    SPLANE_SPHERE,
    mirrorsToMap,
} from './modules.js';

const EPS = 1.e-12;

//
//  the inversion of the point q in the circle about o of the radius rho
//
export function invertPoint(q, o, rho){
    const dx = q[0] - o[0], dy = q[1] - o[1];
    const dd = dx*dx + dy*dy;
    if (!(dd > 0)) return null;
    const f = rho*rho/dd;
    return [o[0] + f*dx, o[1] + f*dy];
}

//
//  the image of the mirror s (an iPlane or an iSphere of the plane z = 0) in
//  the inversion about o of the radius rho
//
export function invertSplane(s, o, rho){
    const v = s.v, r2 = rho*rho;
    if (s.type === SPLANE_SPHERE) {
        const cx = v[0] - o[0], cy = v[1] - o[1], r = v[3];
        const cc = cx*cx + cy*cy;
        const delta = cc - r*r;
        if (Math.abs(delta) <= EPS*Math.max(cc, r*r)) {
            // a circle through o: the line across its diameter from o, at r2/2r
            const c = Math.sqrt(cc);
            const u = [cx/c, cy/c];
            return iPlane([u[0], u[1], 0, u[0]*o[0] + u[1]*o[1] + r2/(2*r)]);
        }
        const f = r2/delta;
        return iSphere([o[0] + f*cx, o[1] + f*cy, 0, Math.abs(f)*r]);
    }
    // a line n.x = d: through o itself, or the circle through o and the image of its point nearest o
    const n = [v[0], v[1]];
    const delta = v[3] - (n[0]*o[0] + n[1]*o[1]);
    if (Math.abs(delta) <= EPS*rho) return iPlane([n[0], n[1], 0, v[3]]);
    const h = r2/(2*delta);
    return iSphere([o[0] + h*n[0], o[1] + h*n[1], 0, Math.abs(h)]);
}

// the line through q with the unit normal n
function lineThrough(q, n){
    return iPlane([n[0], n[1], 0, n[0]*q[0] + n[1]*q[1]]);
}

// the line through q along the direction angle phi
function lineAt(q, phi){
    return lineThrough(q, [-Math.sin(phi), Math.cos(phi)]);
}

// the two mirrors of S carried through J (about o, the radius rho); o null: S itself
function conjugate(mirrors, o, rho){
    if (!mirrors) return null;
    if (!o) return mirrors;
    return mirrors.map(m => invertSplane(m, o, rho));
}

function distance(a, b){
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

//
//  the parabolic map fixing the pole taking p0 to p1: J T J with T the
//  translation from p0 (= J(p0)) to J(p1)
//
export function inversiveDrag(p0, p1, pole){
    let a = p0, b = p1, rho = 0;
    if (pole) {
        rho = distance(p0, pole);
        if (!(rho > 0) || !(distance(p1, pole) > 0)) return null;
        b = invertPoint(p1, pole, rho);
    }
    const t = [b[0] - a[0], b[1] - a[1]];
    const len = Math.hypot(t[0], t[1]);
    if (!(len > EPS*Math.max(1, rho))) return null;
    const n = [t[0]/len, t[1]/len];
    // the mirror through a, then the one through the middle: a goes to b
    const T = [lineThrough(a, n), lineThrough([(a[0] + b[0])/2, (a[1] + b[1])/2], n)];
    return conjugate(T, pole, rho);
}

//
//  the hyperbolic map with the fixed points p and the pole, the multiplier f
//  at p: J D J with D the dilation by f about p (= J(p)), two circles about p
//  of the radii r and r sqrt(f), both inside the distance to the pole
//
export function inversiveDilation(p, f, pole){
    if (!(f > 0) || f === 1) return null;
    let rho = 0, r0 = 1;
    if (pole) {
        rho = distance(p, pole);
        if (!(rho > 0)) return null;
        r0 = 0.5*rho/Math.max(1, Math.sqrt(f));
    }
    const D = [iSphere([p[0], p[1], 0, r0]), iSphere([p[0], p[1], 0, r0*Math.sqrt(f)])];
    return conjugate(D, pole, rho);
}

//
//  the elliptic map with the fixed points p and the pole, turning by a at p:
//  J R J with R the turn by -a about p, two lines through p; the first goes
//  through the pole and stays a line
//
export function inversiveTurn(p, a, pole){
    if (!a) return null;
    let rho = 0, phi = 0, b = a;
    if (pole) {
        rho = distance(p, pole);
        if (!(rho > 0)) return null;
        phi = Math.atan2(pole[1] - p[1], pole[0] - p[0]);
        b = -a;
    }
    const R = [lineAt(p, phi), lineAt(p, phi + b/2)];
    return conjugate(R, pole, rho);
}

//
//  the mirrors of the similarity z -> c + r z (r > 0): the dilation by r
//  about 0, two circles about 0 of the radii 1 and sqrt(r), then the
//  translation by c, two lines across it
//
export function similarityMirrors(c, r){
    const out = [];
    if (r > 0 && Math.abs(r - 1) > EPS) out.push(iSphere([0, 0, 0, 1]), iSphere([0, 0, 0, Math.sqrt(r)]));
    const len = Math.hypot(c[0], c[1]);
    if (len > EPS) {
        const n = [c[0]/len, c[1]/len];
        out.push(iPlane([n[0], n[1], 0, 0]), iPlane([n[0], n[1], 0, len/2]));
    }
    return out;
}

//
//  T^-1 at the view point p by the Moebius matrix of the mirrors (mirrorsToMap,
//  determinant 1): {q, dir, scale} as frameToModelTangent, dir the image of the
//  unit vector dir. For a point the mirrors one by one cannot take: one at a
//  circle's centre goes through infinity there (the frame of a dilation about 0
//  takes 0 to 0, its first mirror 0 to infinity). null where T^-1 is infinite
//
function modelTangentByMap(T, p, dir){
    const map = mirrorsToMap(T.slice().reverse());
    if (!map) return null;
    const [a, b, c, d] = map.m;
    // an anti map is M(conj z): its derivative takes v to M'(conj z) conj(v)
    const z = map.anti ? [p[0], -p[1]] : [p[0], p[1]];
    const den = [c[0]*z[0] - c[1]*z[1] + d[0], c[0]*z[1] + c[1]*z[0] + d[1]];
    const dd = den[0]*den[0] + den[1]*den[1];
    if (!(dd > 0)) return null;
    const num = [a[0]*z[0] - a[1]*z[1] + b[0], a[0]*z[1] + a[1]*z[0] + b[1]];
    const q = [(num[0]*den[0] + num[1]*den[1])/dd, (num[1]*den[0] - num[0]*den[1])/dd];
    // M' = 1/den^2: the direction turned by -2 arg(den), the scale 1/|den|^2
    const t = Math.atan2(den[1], den[0]);
    const v = map.anti ? [dir[0], -dir[1]] : [dir[0], dir[1]];
    const cs = Math.cos(-2*t), sn = Math.sin(-2*t);
    const w = [cs*v[0] - sn*v[1], sn*v[0] + cs*v[1]];
    const wn = Math.hypot(w[0], w[1]);
    if (!(wn > 0) || !isFinite(q[0]) || !isFinite(q[1])) return null;
    return { q, dir: [w[0]/wn, w[1]/wn], scale: 1/dd };
}

//  the model point of the view point p: the frame's mirrors in reverse order
//  (by the frame's Moebius matrix where they pass through infinity)
export function frameToModel(T, p){
    let q = iPoint([p[0], p[1], 0, 0]);
    for (let i = T.length - 1; i >= 0; i--) q = iTransformU4([T[i]], q);
    if (isFinite(q.v[0]) && isFinite(q.v[1])) return [q.v[0], q.v[1]];
    const m = modelTangentByMap(T, p, [1, 0]);
    return m ? m.q : [q.v[0], q.v[1]];
}

//  the model point q = T^-1(p), pushed-forward unit tangent direction, and conformal scale |d(T^-1)/dz| at p
export function frameToModelTangent(T, p, dir){
    let x = p[0], y = p[1];
    let vx = dir[0], vy = dir[1];
    const v0 = Math.hypot(vx, vy);
    if (!(v0 > 0)) return null;
    vx /= v0; vy /= v0;
    const unit = [vx, vy];
    let scale = 1;
    for (let i = T.length - 1; i >= 0; i--) {
        const s = T[i], v = s.v;
        if (s.type === SPLANE_SPHERE) {
            const cx = x - v[0], cy = y - v[1];
            const dd = cx*cx + cy*cy;
            // at the circle's centre: through infinity, by the frame's matrix
            if (!(dd > 0)) return modelTangentByMap(T, p, unit);
            const f = (v[3]*v[3]) / dd;
            x = v[0] + f*cx;
            y = v[1] + f*cy;
            const proj = 2*(cx*vx + cy*vy) / dd;
            vx -= proj*cx;
            vy -= proj*cy;
            scale *= f;
        } else {
            const nx = v[0], ny = v[1];
            const n2 = nx*nx + ny*ny;
            if (!(n2 > 0)) return null;
            const dist = (nx*x + ny*y - v[3]) / n2;
            x -= 2*dist*nx;
            y -= 2*dist*ny;
            const proj = 2*(nx*vx + ny*vy) / n2;
            vx -= proj*nx;
            vy -= proj*ny;
        }
    }
    const vn = Math.hypot(vx, vy);
    if (!(vn > 0) || !Number.isFinite(scale) || !Number.isFinite(x) || !Number.isFinite(y))
        return modelTangentByMap(T, p, unit);
    return { q: [x, y], dir: [vx/vn, vy/vn], scale };
}

//  the two mirrors of a move S of the model carried into the view plane: T S T^-1
export function frameMirrors(T, mirrors){
    if (!mirrors || !mirrors[0] || !mirrors[1]) return null;
    return mirrors.map(m => iTransformU4(T, m));
}

//  true when the frame reverses the orientation: a turn of the model is the opposite one in the view
export function frameReverses(T){
    return (T.length % 2) === 1;
}

//  points this far out (relative to the mirrors' sizes) are infinity: a similarity
//  of many mirrors takes infinity through a circle's centre and back to a point
//  of rounding noise, not to infinity
const FAR = 1.e8;

//
//  the view point T(infinity), the mirrors in order (the first acts first); null
//  for infinity: T fixes infinity (a similarity), or takes it as far as rounding
//  can tell from infinity
//
export function frameImageOfInfinity(T){
    return frameImage(T, null);
}

//
//  the view point T(q) of the model point q (null: infinity), the mirrors in
//  order; null for infinity, as frameImageOfInfinity
//
export function frameImage(T, q){
    let p = q ? [q[0], q[1]] : null;
    let size = p ? Math.max(1, Math.abs(p[0]), Math.abs(p[1])) : 1;
    for (const s of T || []) {
        const v = s.v;
        if (s.type === SPLANE_SPHERE) {
            const r2 = v[3]*v[3];
            size = Math.max(size, Math.abs(v[3]), Math.abs(v[0]), Math.abs(v[1]));
            if (!p) { p = [v[0], v[1]]; continue; }
            const dx = p[0] - v[0], dy = p[1] - v[1];
            const dd = dx*dx + dy*dy;
            // the centre goes to infinity (a point within r/FAR of it beyond r*FAR)
            if (!(dd*FAR*FAR > r2)) { p = null; continue; }
            p = [v[0] + r2*dx/dd, v[1] + r2*dy/dd];
        } else if (p) {
            const n2 = v[0]*v[0] + v[1]*v[1];
            if (!(n2 > 0)) continue;
            const dist = (v[0]*p[0] + v[1]*p[1] - v[3])/n2;
            p = [p[0] - 2*dist*v[0], p[1] - 2*dist*v[1]];
        }
    }
    if (p && !(Math.hypot(p[0], p[1]) < FAR*size)) return null;
    return p;
}
