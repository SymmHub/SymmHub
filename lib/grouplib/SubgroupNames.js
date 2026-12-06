import { Group, ITransform, iPoint } from '../invlib/invlib.js';
import {
    iWallpaperGroup,
    Group_Frieze,
    Group_Rosette,
    Group_Spherical,
    computeFrame,
    subgroupKey,
    subgroupClassKey,
    wallpaperTypeOfKey,
} from './modules.js';
import { buildSubgroupDomain, classifyEuclidean } from './SubgroupDomain.js';
import {
  subgroupsData,
  subgroupStructure,
  presentationOf,
  permStringToArrays,
  reidemeisterSchreier,
  getPreset,
  WALLPAPER_NAMES,
} from '../sublib/src/sublib.js';

const MYNAME = 'SubgroupNames';
const DEBUG = false;

/*
  SubgroupNames.js — the display names of the subgroups of a group, the way
  the colour group catalogue (250117_colorsym/catalog, tools/make_manifest.mjs)
  names them:

      G/H[n]#k

  G is the orbifold name of the parent group, H the wallpaper type of the
  subgroup, n its index and #k its ordinal among the subgroups of the same
  type and index (omitted when it is alone there).

  The type is read off the geometric key of the subgroup
  (SubgroupKey.wallpaperTypeOfKey): its point group, and for each reflection
  whether the coset holds mirrors, glides or both, which the offsets and the
  lattice decide.  That works at any index.  The catalogue defines the type
  by an isomorphism invariant instead, read off a Reidemeister-Schreier
  presentation of the subgroup: the number of subgroup classes it has at each
  index up to GROWTH_DEPTH together with its first homology (sublib's
  subgroupStructure), compared with the same fingerprint of the 17 wallpaper
  groups (growth to depth 6 leaves three ambiguous pairs; homology splits two
  of them, ** vs 22*, *x vs 22x, and depth 7 the last, 3*3 vs 632).  The two
  agree on every subgroup of the manifests; the fingerprint stays as the
  fallback when there is no key, and it fails beyond index 12 or so, where
  the rewritten presentation has too many generators to enumerate.

  The ordinal sorts the bucket by the geometric key of SubgroupKey.js, which is
  computed for the group in a canonical geometry (iWallpaperGroup with a = 0.5,
  the catalogue's), so the names do not depend on the lattice parameters of the
  document.  The key used is the key of the conjugacy class
  (subgroupClassKey: the least key over the conjugates), so the names survive
  a change of the fundamental domain: another domain shape gives other coset
  tables, standing for other placements of the same subgroups, but the same
  class keys.  The catalogue manifests were regenerated with the class key
  on 2026-09-05; before that they sorted by the key of the representative
  (subgroupKey), which makeSubgroupNamer({classInvariant: false}) still
  gives, and tests/subgroups/catalog_names.mjs shows where the two orders
  differ.

  Wallpaper, frieze, rosette and spherical (axial & polyhedral) groups get
  catalogue names; for any other group the sublib ids ('237.3.1') are the names.  The work is done lazily per index, the first time
  a name of that index is asked for: about 10 to 50 ms per subgroup, so 9 s for
  the subgroups of *2222 at index 24.  That is too long for the page, so the
  namer of a table of the group drawn does no work: it is made with outside: true
  and takes the names another namer made in a worker (SubgroupNameJobs.js).  It
  gives the sublib id until they have come.
*/

// depth of the subgroup growth fingerprint, as in the catalogue
const GROWTH_DEPTH = 8;

// geometry the keys are computed in, as in the catalogue
const GEOMETRY_A = 0.5;

// ---------------------------------------------------------------------------
// the fingerprint of a wallpaper type
// ---------------------------------------------------------------------------

/**
  primary decomposition of a torsion list: [6] and [2,3] both become [2,3],
  so differently spelled but isomorphic homology gives the same key
*/
function primaryTorsion(torsion){
  const out = [];
  for(let t of torsion){
    for(let p = 2; p * p <= t; p++){
      while(t % p === 0){
        let q = p;
        while(t % (q * p) === 0) q *= p;
        out.push(q);
        t /= q;
      }
    }
    if(t > 1) out.push(t);
  }
  return out.sort((x, y) => x - y);
}

function growthVector(d){
  const v = new Array(GROWTH_DEPTH).fill(0);
  for(const e of d.countPerIndex) if(e.index <= GROWTH_DEPTH) v[e.index - 1] = e.count;
  return v;
}

function fingerprintKey(growth, abelianization){
  return JSON.stringify([growth, abelianization.rank, primaryTorsion(abelianization.torsion)]);
}

let gReferenceFingerprints = null;

/** fingerprint -> wallpaper type, for the 17 wallpaper groups (computed once, ~50 ms) */
export function wallpaperFingerprints(){
  if(gReferenceFingerprints) return gReferenceFingerprints;
  const ref = new Map();
  for(const name of WALLPAPER_NAMES){
    const d = subgroupsData({ preset: 'wallpaper:' + name, maxIndex: GROWTH_DEPTH, generators: 'none' });
    const st = subgroupStructure(d, d.subgroups[0].subgroup, { abelianization: true });
    const key = fingerprintKey(growthVector(d), st.abelianization);
    if(ref.has(key))
      throw new Error(`${MYNAME}: reference fingerprints collide: ${ref.get(key)} vs ${name}`);
    ref.set(key, name);
  }
  gReferenceFingerprints = ref;
  return ref;
}

/** relators of a sublib presentation as letter words: [1,1] -> 'aa', [-2] -> 'B' */
function relatorWords(pres){
  return pres.relators.map(rel => rel.map(x => x > 0
    ? String.fromCharCode(96 + x)
    : String.fromCharCode(64 - x)).join(''));
}

/**
  the wallpaper type of the subgroup with the given entry of a subgroupsData()
  result, or null when the fingerprint is not one of the 17

  opt = { data, entry, presentation (of the parent, sublib form), relators (letter words) }
*/
export function classifySubgroupType(opt){
  const perms = permStringToArrays(opt.entry.cosets);
  const st = subgroupStructure(opt.data, opt.entry, { abelianization: true, presentation: opt.presentation });
  let rs;
  try {
    rs = reidemeisterSchreier({ perms, relators: opt.relators });
  } catch(e){
    if(DEBUG) console.log(`${MYNAME}: reidemeister failed for ${opt.entry.subgroup}: ${e.message}`);
    return null;
  }
  const sd = subgroupsData({ name: 'h', gens: rs.gens, relators: rs.relators,
                             maxIndex: GROWTH_DEPTH, generators: 'none' });
  const key = fingerprintKey(growthVector(sd), st.abelianization);
  return wallpaperFingerprints().get(key) || null;
}

// ---------------------------------------------------------------------------
// spellings
// ---------------------------------------------------------------------------

/** parse a rosette orbifold name ('n' or '*n' with n >= 2), null otherwise */
function parseRosetteName(name){
  if(!name) return null;
  let m;
  if((m = String(name).match(/^\*(\d+)$/)) && Number(m[1]) >= 2)
    return { name: `*${Number(m[1])}`, type: '*n', n: Number(m[1]) };
  if((m = String(name).match(/^(\d+)$/)) && Number(m[1]) >= 2)
    return { name: String(Number(m[1])), type: 'n', n: Number(m[1]) };
  return null;
}

/**
  enumerate the finite rosette group G <= O(2) once: [{ pos, steps }] where pos is
  true for rotations (det > 0) and steps is an array of generator indices (0..k-1)
  applied left-to-right from the identity.
*/
function rosetteElements(spec){
  const group = new Group_Rosette(spec).getGroup();
  const toO2 = (it) => {
    const c1 = it.transform(iPoint([1, 0, 0, 0])).v;
    const c2 = it.transform(iPoint([0, 1, 0, 0])).v;
    return [[c1[0], c2[0]], [c1[1], c2[1]]];
  };
  const mul2 = (A, B) => [
    [A[0][0]*B[0][0] + A[0][1]*B[1][0], A[0][0]*B[0][1] + A[0][1]*B[1][1]],
    [A[1][0]*B[0][0] + A[1][1]*B[1][0], A[1][0]*B[0][1] + A[1][1]*B[1][1]],
  ];
  const key2 = (M) => M.flat().map(v => (Math.abs(v) < 1e-4 ? 0 : v).toFixed(3)).join(',');
  const ID2 = [[1, 0], [0, 1]];
  const genMats = group.transforms.map(t => toO2(new ITransform(t.slice(), '')));
  // Left-to-right composition: applying generator gi after cur gives M = genMats[gi] * cur.M
  const seen = new Map([[key2(ID2), { M: ID2, pos: true, steps: [] }]]);
  const queue = [seen.get(key2(ID2))];
  const limit = Math.max(250, 4 * spec.n + 10);
  while(queue.length && seen.size < limit){
    const cur = queue.shift();
    for(let gi = 0; gi < genMats.length; gi++){
      const M = mul2(genMats[gi], cur.M);
      const k = key2(M);
      if(!seen.has(k)){
        const rec = { M, pos: (M[0][0]*M[1][1] - M[0][1]*M[1][0]) > 0, steps: cur.steps.concat(gi) };
        seen.set(k, rec);
        queue.push(rec);
      }
    }
  }
  return [...seen.values()];
}

/** exact rosette orbifold type ('1', '*', 'k', '*k') of H = Stab_G(coset 0) */
function classifyRosetteEntry(elements, cosets){
  const perms = permStringToArrays(cosets);
  let total = 0, pos = 0;
  for(const el of elements){
    let c = 0;
    for(const gi of el.steps) c = perms[gi][c];
    if(c === 0){
      total++;
      if(el.pos) pos++;
    }
  }
  const refls = total - pos;
  if(pos === 1){
    if(total === 1) return '1';
    if(refls === 1) return '*';
    return null;
  }
  if(refls === 0) return String(pos);
  if(refls === pos) return `*${pos}`;
  return null;
}

/** placement-representative coset order (matches catalog make_manifest.mjs) */
function placementSortKey(cosets){
  const perms = permStringToArrays(cosets);
  const n = perms[0].length;
  const central = [];
  for(let target = 0; target < n; target++){
    const s = new Array(n).fill(-1);
    s[0] = target;
    const q = [0];
    let ok = true;
    while(q.length && ok){
      const i = q.shift();
      for(const p of perms){
        const gi = p[i], gs = p[s[i]];
        if(s[gi] === -1){ s[gi] = gs; q.push(gi); }
        else if(s[gi] !== gs){ ok = false; break; }
      }
    }
    if(ok && s.every(v => v !== -1) && new Set(s).size === n) central.push(s);
  }
  const seen = new Uint8Array(n);
  const reps = [];
  for(let i = 0; i < n; i++){
    if(seen[i]) continue;
    const orb = central.map(s => s[i]);
    for(const j of orb) seen[j] = 1;
    reps.push(Math.min(...orb));
  }
  reps.sort((a, b) => a - b);
  const repSet = new Set(reps);
  const order = reps.slice();
  for(let i = 0; i < n; i++) if(!repSet.has(i)) order.push(i);
  const back = new Array(n);
  order.forEach((old, k) => { back[old] = k; });
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  return perms.map(p => order.map(old => letters[back[p[old]]]).join('')).join(' ');
}

// ---------------------------------------------------------------------------
// frieze and spherical (axial + polyhedral) classification
// ---------------------------------------------------------------------------

const FRIEZE_NAMES = new Set(['*22∞', '22∞', '2*∞', '∞*', '*∞∞', '∞x', '∞∞']);
const FRIEZE_ALIASES = {
  '*22oo': '*22∞', '22oo': '22∞', '2*oo': '2*∞', 'oo*': '∞*',
  '*oooo': '*∞∞',  'oox': '∞x',   'oooo': '∞∞',
};
const FRIEZE_TEST_POINTS = [iPoint([0.12345, 0.06789, 0, 0]), iPoint([-0.07211, 0.16183, 0, 0])];
const FRIEZE_IDENTITY = new ITransform([], '');

function parseFriezeName(name){
  if(!name) return null;
  const canon = FRIEZE_ALIASES[name] || name;
  return FRIEZE_NAMES.has(canon) ? canon : null;
}

/** exact Conway orbifold name of a finite-index subgroup of a frieze group */
function classifyFriezeEntry(group, cosets){
  const domain = buildSubgroupDomain({ group, cosets, testPoints: FRIEZE_TEST_POINTS });
  const gens = domain.generators.map(gi => domain.pairings[gi].itrans);
  const steps = gens.concat(gens.map(g => g.getInverse()));
  const keyOf = (t) => {
    const a = t.transform(FRIEZE_TEST_POINTS[0]).v;
    const b = t.transform(FRIEZE_TEST_POINTS[1]).v;
    return [a[0], a[1], b[0], b[1]].map(v => (Math.abs(v) < 1e-9 ? 0 : v).toFixed(4)).join(',');
  };
  let frontier = [FRIEZE_IDENTITY];
  const seen = new Map([[keyOf(FRIEZE_IDENTITY), FRIEZE_IDENTITY]]);
  for(let d = 0; d < 4 && seen.size < 250; d++){
    const next = [];
    for(const cur of frontier) for(const g of steps){
      const c = cur.getCopy().concat(g);
      const k = keyOf(c);
      if(!seen.has(k)){ seen.set(k, c); next.push(c); }
    }
    frontier = next;
  }
  let hasRot2 = false, hasHMirror = false, hasVMirror = false, hasGlide = false;
  for(const t of seen.values()){
    const cls = classifyEuclidean(t);
    if(cls.type === 'rotation') hasRot2 = true;
    else if(cls.type === 'reflection'){
      if(Math.abs(cls.axis.dir[1]) < 1e-3) hasHMirror = true;
      else if(Math.abs(cls.axis.dir[0]) < 1e-3) hasVMirror = true;
    } else if(cls.type === 'glide') hasGlide = true;
  }
  if(hasHMirror && hasVMirror) return '*22∞';
  if(hasHMirror) return '∞*';
  if(hasVMirror && hasRot2) return '2*∞';
  if(hasVMirror) return '*∞∞';
  if(hasRot2) return '22∞';
  if(hasGlide) return '∞x';
  return '∞∞';
}

const POLYHEDRAL_NAMES = new Set(['*332', '332', '3*2', '*432', '432', '*532', '532']);
const SPHERICAL_TYPES = new Set([
  '*nn', 'nn', 'nx', 'n*', '*22n', '2*n', '22n',
  '*332', '332', '3*2', '*432', '432', '*532', '532',
]);

function parseSphericalSpec(name, presKey){
  if(presKey){
    const parts = String(presKey).split(',');
    if(parts.length === 4 && SPHERICAL_TYPES.has(parts[0])){
      const type = parts[0];
      const n = Math.max(2, Number(parts[1]) || 2);
      const subtype = Number(parts[2]) || 0;
      const centered = parts[3] !== 'false';
      return { name: type.replace(/n/g, n), type, n, subtype, centered };
    }
  }
  if(!name) return null;
  const s = String(name);
  if(POLYHEDRAL_NAMES.has(s)) return { name: s, type: s, n: 2, subtype: 0, centered: true };
  let m;
  if((m = s.match(/^\*22(\d+)$/)) && Number(m[1]) >= 2) return { name: s, type: '*22n', n: Number(m[1]), subtype: 0, centered: true };
  if((m = s.match(/^2\*(\d+)$/))  && Number(m[1]) >= 2) return { name: s, type: '2*n',  n: Number(m[1]), subtype: 0, centered: true };
  if((m = s.match(/^22(\d+)$/))   && Number(m[1]) >= 2) return { name: s, type: '22n',  n: Number(m[1]), subtype: 0, centered: true };
  if((m = s.match(/^\*(\d+)\1$/)) && Number(m[1]) >= 2) return { name: s, type: '*nn',  n: Number(m[1]), subtype: 0, centered: true };
  if((m = s.match(/^(\d+)\1$/))   && Number(m[1]) >= 2) return { name: s, type: 'nn',   n: Number(m[1]), subtype: 0, centered: true };
  if((m = s.match(/^(\d+)\*$/))   && Number(m[1]) >= 2) return { name: s, type: 'n*',   n: Number(m[1]), subtype: 0, centered: true };
  if((m = s.match(/^(\d+)x$/))    && Number(m[1]) >= 2) return { name: s, type: 'nx',   n: Number(m[1]), subtype: 0, centered: true };
  return null;
}

/**
  enumerate the finite spherical group G <= O(3) once:
  [{ pos, refl, inv, ord, steps }] where steps are generator indices applied left-to-right.
  When parentPres is given, tries canonical (subtype=0, centered=true) first and falls back
  across other subtypes / centered=false until the geometric generators satisfy parentPres.relators
  (so polyhedral subtypes 0..5 and uncentered axial domains all classify cleanly).
*/
function sphericalElements(spec, parentPres = null){
  const stereoInv = (u, v) => {
    if(!Number.isFinite(u) || !Number.isFinite(v)) return [0, 0, -1];
    const r2 = u*u + v*v;
    if(r2 > 1e12) return [0, 0, -1];
    const d = 1 + r2;
    return [2*u/d, 2*v/d, (1 - r2)/d];
  };
  const toO3 = (it) => {
    const applyS2 = (p) => {
      const q = it.transform(iPoint([p[0], p[1], 0, 0])).v;
      return stereoInv(q[0], q[1]);
    };
    const c1 = applyS2([1, 0]), c2 = applyS2([0, 1]), c3 = applyS2([0, 0]);
    return [[c1[0], c2[0], c3[0]], [c1[1], c2[1], c3[1]], [c1[2], c2[2], c3[2]]];
  };
  const mul3 = (A, B) => {
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for(let i = 0; i < 3; i++) for(let j = 0; j < 3; j++)
      C[i][j] = A[i][0]*B[0][j] + A[i][1]*B[1][j] + A[i][2]*B[2][j];
    return C;
  };
  const tr3 = (A) => [
    [A[0][0], A[1][0], A[2][0]],
    [A[0][1], A[1][1], A[2][1]],
    [A[0][2], A[1][2], A[2][2]],
  ];
  const isId3 = (M) =>
    Math.abs(M[0][0] - 1) < 1e-3 && Math.abs(M[1][1] - 1) < 1e-3 && Math.abs(M[2][2] - 1) < 1e-3
    && Math.abs(M[0][1]) < 1e-3 && Math.abs(M[0][2]) < 1e-3 && Math.abs(M[1][2]) < 1e-3;
  const det3 = (M) =>
    M[0][0]*(M[1][1]*M[2][2] - M[1][2]*M[2][1])
    - M[0][1]*(M[1][0]*M[2][2] - M[1][2]*M[2][0])
    + M[0][2]*(M[1][0]*M[2][1] - M[1][1]*M[2][0]);
  const trace3 = (M) => M[0][0] + M[1][1] + M[2][2];
  const key3 = (M) => M.flat().map(v => (Math.abs(v) < 1e-4 ? 0 : v).toFixed(3)).join(',');
  const maxOrd = Math.max(60, 2 * (spec.n || 2));
  const matOrder3 = (M) => {
    let cur = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for(let k = 1; k <= maxOrd; k++){
      cur = mul3(M, cur);
      if(isId3(cur)) return k;
    }
    return 0;
  };
  const ID3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const matchesPres = (genMats) => {
    if(!parentPres) return true;
    if(genMats.length !== parentPres.gens.length) return false;
    const invMats = genMats.map(tr3);
    for(const rel of parentPres.relators){
      let cur = ID3;
      // left-to-right word: applying step M after cur gives M * cur
      for(const x of rel){
        const M = x > 0 ? genMats[x - 1] : invMats[-x - 1];
        if(!M) return false;
        cur = mul3(M, cur);
      }
      if(!isId3(cur)) return false;
    }
    return true;
  };

  const candidates = [spec];
  if(POLYHEDRAL_NAMES.has(spec.type)){
    for(let subtype = 0; subtype <= 5; subtype++)
      if(subtype !== spec.subtype) candidates.push({ ...spec, subtype });
  } else {
    candidates.push({ ...spec, centered: !spec.centered });
  }
  let genMats = null;
  for(const cand of candidates){
    const g = new Group_Spherical(cand).getGroup();
    const mats = g.transforms.map(t => toO3(new ITransform(t.slice(), '')));
    if(matchesPres(mats)){ genMats = mats; break; }
  }
  if(!genMats) return null;

  const infoOf = (M, steps) => {
    const d = det3(M), tr = trace3(M);
    const pos = d > 0;
    return {
      M, steps, pos,
      refl: !pos && Math.abs(tr - 1) < 1e-3,
      inv:  !pos && Math.abs(tr + 3) < 1e-3,
      ord:  pos ? matOrder3(M) : 0,
    };
  };
  const seen = new Map([[key3(ID3), infoOf(ID3, [])]]);
  const queue = [seen.get(key3(ID3))];
  const limit = Math.max(250, 8 * (spec.n || 2) + 20);
  while(queue.length && seen.size < limit){
    const cur = queue.shift();
    for(let gi = 0; gi < genMats.length; gi++){
      const M = mul3(genMats[gi], cur.M);
      const k = key3(M);
      if(!seen.has(k)){
        const rec = infoOf(M, cur.steps.concat(gi));
        seen.set(k, rec);
        queue.push(rec);
      }
    }
  }
  return [...seen.values()];
}

/** exact Conway orbifold type of H = Stab_G(coset 0) <= O(3) */
function classifySphericalEntry(elements, cosets){
  const perms = permStringToArrays(cosets);
  let N = 0, Npos = 0, refls = 0, hasInv = false, c2 = 0, c3 = 0, maxOrd = 1;
  for(const el of elements){
    let c = 0;
    for(const gi of el.steps) c = perms[gi][c];
    if(c !== 0) continue;
    N++;
    if(el.pos){
      Npos++;
      if(el.ord === 2) c2++;
      else if(el.ord === 3) c3++;
      if(el.ord > maxOrd) maxOrd = el.ord;
    } else {
      if(el.refl) refls++;
      if(el.inv) hasInv = true;
    }
  }
  // Polyhedral groups (more than one axis of order >= 3 -> c3 >= 8)
  if(c3 >= 8){
    if(Npos === 60) return N === 120 ? '*532' : '532';
    if(Npos === 24) return N === 48 ? '*432' : '432';
    if(Npos === 12){
      if(N === 12) return '332';
      return hasInv ? '3*2' : '*332';
    }
    return null;
  }
  // Order-1 orientation-preserving part (H+ = {I})
  if(Npos === 1){
    if(N === 1) return '1';
    if(refls === 1) return '*';
    if(hasInv) return 'x';
    return null;
  }
  // Dihedral H+ = D_n
  const isDihedral = (Npos === 4 && c2 === 3) || (maxOrd >= 3 && Npos === 2 * maxOrd);
  if(isDihedral){
    const n = Npos / 2;
    if(N === Npos) return `22${n}`;
    if(refls === n + 1) return `*22${n}`;
    if(refls === n) return `2*${n}`;
    return null;
  }
  // Cyclic H+ = C_n (n = N+ >= 2)
  const n = Npos;
  if(N === n) return `${n}${n}`;
  if(refls === n) return `*${n}${n}`;
  if(refls === 1) return `${n}*`;
  if(refls === 0) return `${n}x`;
  return null;
}

/** sublib's spelling of a wallpaper group name ('22X' -> '22x'), null when it is not one */
export function wallpaperNameOf(name){
  if(!name) return null;
  try {
    const p = getPreset('wallpaper:' + name);
    return (p && p.family === 'wallpaper') ? p.name : null;
  } catch(e){
    return null;
  }
}

/** grouplib's spelling of a wallpaper group name ('22x' -> '22X') */
export function grouplibWallpaperName(name){
  return name.replace(/x/g, 'X').replace(/^o$/, 'O');
}

/**
  order of the names in a list: by the name up to the ordinal, as text, then
  by the ordinal as a number (632/2222[3] before 632/632[3], #2 before #10)
*/
export function compareSubgroupNames(a, b){
  const [na, ka] = String(a).split('#');
  const [nb, kb] = String(b).split('#');
  if(na !== nb) return na < nb ? -1 : 1;
  return (parseInt(ka, 10) || 0) - (parseInt(kb, 10) || 0);
}

// ---------------------------------------------------------------------------
// the namer
// ---------------------------------------------------------------------------

/**
  names for the subgroups of a subgroupsData() result

  opt = {
    data:         the subgroupsData() result the names are for
    presentation: the parent's presentation as SymRenderer's getGroupPresentation()
                  gives it: {name, domainShape, preset?, gens?, relators?}; optional
    family:       'wallpaper' | 'klm' | '*klm' ...  alternative to presentation
    name:         group name, alternative to presentation.name
    classInvariant: sort by the key of the conjugacy class (default true), or by
                  the key of the representative as the catalogue manifests do
    outside:      true: the names come through addNames(), nothing is computed here
  }

  return {
    isCatalogue:      true when the catalogue naming applies (a wallpaper group)
    groupName:        the G of the names
    nameOf(entry):    the name of a subgroup entry (or id); the sublib id when the
                      catalogue naming does not apply
    entryByName(str): the entry with that name, or that id; null when unknown
    infoOf(entry):    {name, type, key} of an entry (type and key null outside the catalogue)
    indexOfName(str): the index in a catalogue name of this group, null for anything else
    hasNames(index):  false only while an outside namer waits for the names of the index
    namesOfIndex(index): [{subgroup, name, type, key}] of the index, what addNames() takes
    addNames(index, names): the names of the index have come; [] when none will
  }
*/
export function makeSubgroupNamer(opt){

  const data = opt.data;
  const pres = opt.presentation || null;
  const rawName = (pres && pres.name) || opt.name || (data && data.name) || '';
  const family = opt.family || (pres && pres.preset ? String(pres.preset).split(':')[0] : null);

  const wpName = (family === null || family === 'wallpaper') ? wallpaperNameOf(rawName) : null;
  const rosetteSpec = (!wpName && family === 'rosette') ? parseRosetteName(rawName) : null;
  const friezeName = (!wpName && !rosetteSpec && family === 'frieze') ? parseFriezeName(rawName) : null;
  const sphericalSpec = (!wpName && !rosetteSpec && !friezeName && (family === 'spherical' || family === 'axial' || family === 'polyhedral'))
    ? parseSphericalSpec(rawName, pres && pres.key) : null;
  const groupName = wpName || (rosetteSpec ? rosetteSpec.name : (friezeName || (sphericalSpec ? sphericalSpec.name : rawName)));
  const classInvariant = opt.classInvariant !== false;
  const outside = opt.outside === true;

  // the parent presentation: the one the table was computed from, or rebuilt
  // from the GAP strings of a table read from a file; without it no types
  let mParentPres = null;
  try {
    mParentPres = (data && Array.isArray(data.subgroups)) ? presentationOf(data) : null;
  } catch(e){
    if(DEBUG) console.log(`${MYNAME}: no presentation for the table of ${rawName}: ${e.message}`);
  }
  const isCatalogue = !!((wpName || rosetteSpec || friezeName || sphericalSpec) && mParentPres);

  const byId = new Map();      // sublib id -> info
  const byName = new Map();    // name -> entry
  const done = new Set();      // indices named so far

  let mGroup = null, mFrame = null, mRelators = null;
  let mRosetteElems = null, mFriezeGroup = null, mSphericalElems = null;
  let mPrepared = false;

  /** the canonical geometry and the parent relators, once */
  function prepare(){
    if(mPrepared) return;
    mPrepared = true;
    if(rosetteSpec){
      try {
        mRosetteElems = rosetteElements(rosetteSpec);
      } catch(e){
        console.warn(`${MYNAME}: no rosette geometry for ${rosetteSpec.name}: ${e.message}`);
        mRosetteElems = null;
      }
      return;
    }
    if(friezeName){
      try {
        mFriezeGroup = new Group_Frieze({ type: friezeName, a: GEOMETRY_A }).getGroup();
      } catch(e){
        console.warn(`${MYNAME}: no frieze geometry for ${friezeName}: ${e.message}`);
        mFriezeGroup = null;
      }
      return;
    }
    if(sphericalSpec){
      try {
        mSphericalElems = sphericalElements(sphericalSpec, mParentPres);
      } catch(e){
        console.warn(`${MYNAME}: no spherical geometry for ${sphericalSpec.name}: ${e.message}`);
        mSphericalElems = null;
      }
      return;
    }
    mRelators = relatorWords(mParentPres);
    try {
      const gname = grouplibWallpaperName(wpName);
      const group = new Group(iWallpaperGroup({ name: gname, a: GEOMETRY_A,
                                                domainShape: pres ? pres.domainShape : undefined }));
      const genCount = mParentPres.gens.length;
      if(group.getFundDomain().length !== genCount){
        console.warn(`${MYNAME}: ${wpName}: ${group.getFundDomain().length} sides but ${genCount} generators, no geometric keys`);
      } else {
        mGroup = group;
        mFrame = computeFrame(group);
      }
    } catch(e){
      console.warn(`${MYNAME}: no canonical geometry for ${wpName}: ${e.message}`);
      mGroup = null;
    }
  }

  function typeOf(entry){
    if(!mRelators) return null;
    try {
      return classifySubgroupType({ data, entry, presentation: mParentPres, relators: mRelators });
    } catch(e){
      if(DEBUG) console.log(`${MYNAME}: no type for ${entry.subgroup}: ${e.message}`);
      return null;
    }
  }

  /** the key result of the entry (subgroupClassKey or subgroupKey), null without one */
  function keyResultOf(entry){
    if(!mGroup) return null;
    try {
      const arg = { group: mGroup, frame: mFrame, cosets: entry.cosets };
      return classInvariant ? subgroupClassKey(arg) : subgroupKey(arg);
    } catch(e){
      if(DEBUG) console.log(`${MYNAME}: no key for ${entry.subgroup}: ${e.message}`);
      return null;
    }
  }

  /** name every subgroup of the index: the buckets need all of them */
  function ensureIndex(index){
    if(outside || done.has(index)) return;
    done.add(index);
    prepare();
    const t0 = Date.now();
    const infos = data.subgroups.filter(s => s.index === index).map(entry => {
      if(rosetteSpec){
        const type = mRosetteElems ? classifyRosetteEntry(mRosetteElems, entry.cosets) : null;
        return { entry, type, key: placementSortKey(entry.cosets), name: null };
      }
      if(friezeName){
        let type = null;
        if(mFriezeGroup){
          try { type = classifyFriezeEntry(mFriezeGroup, entry.cosets); }
          catch(e){ if(DEBUG) console.log(`${MYNAME}: frieze type failed for ${entry.subgroup}: ${e.message}`); }
        }
        return { entry, type, key: placementSortKey(entry.cosets), name: null };
      }
      if(sphericalSpec){
        const type = mSphericalElems ? classifySphericalEntry(mSphericalElems, entry.cosets) : null;
        return { entry, type, key: placementSortKey(entry.cosets), name: null };
      }
      const kr = keyResultOf(entry);
      // the type from the geometry of the key; the fingerprint when there is none
      const type = (kr && wallpaperTypeOfKey(mFrame, kr)) || typeOf(entry);
      return { entry, type, key: kr ? kr.key : null, name: null };
    });
    const buckets = new Map();
    for(const info of infos){
      const b = info.type || '?';
      if(!buckets.has(b)) buckets.set(b, []);
      buckets.get(b).push(info);
    }
    for(const [type, arr] of buckets){
      // the ordinal: the bucket sorted by the geometric key, as the catalogue does it
      arr.sort((p, q) => (p.key || p.entry.cosets) < (q.key || q.entry.cosets) ? -1 : 1);
      arr.forEach((info, i) => {
        info.name = `${groupName}/${type}[${index}]` + (arr.length > 1 ? '#' + (i + 1) : '');
      });
    }
    for(const info of infos){
      byId.set(info.entry.subgroup, info);
      byName.set(info.name, info.entry);
    }
    if(DEBUG) console.log(`${MYNAME}: ${groupName} index ${index}: ${infos.length} names in ${Date.now() - t0}ms`);
  }

  function entryOf(entryOrId){
    if(entryOrId && typeof entryOrId === 'object') return entryOrId;
    return data.subgroups.find(s => String(s.subgroup) === String(entryOrId)) || null;
  }

  function infoOf(entryOrId){
    const entry = entryOf(entryOrId);
    if(!entry) return null;
    if(!isCatalogue) return { name: String(entry.subgroup), type: null, key: null };
    ensureIndex(entry.index);
    const info = byId.get(entry.subgroup);
    return info ? { name: info.name, type: info.type, key: info.key }
                : { name: String(entry.subgroup), type: null, key: null };
  }

  function nameOf(entryOrId){
    const info = infoOf(entryOrId);
    return info ? info.name : String(entryOrId);
  }

  /** G/H[n]#k of this group: n, null for a sublib id or a name of another group */
  function indexOfName(str){
    if(!isCatalogue || !String(str).startsWith(groupName + '/')) return null;
    const m = /\[(\d+)\]/.exec(str);
    return m ? Number(m[1]) : null;
  }

  /** the entry with the given catalogue name, or with the given sublib id */
  function entryByName(str){
    if(!str) return null;
    // the index is in the brackets, so only that index has to be named
    const index = indexOfName(str);
    if(index !== null){
      ensureIndex(index);
      const e = byName.get(str);
      if(e) return e;
    }
    return entryOf(str);
  }

  function hasNames(index){
    return !isCatalogue || !outside || done.has(index);
  }

  function namesOfIndex(index){
    ensureIndex(index);
    return data.subgroups.filter(s => s.index === index).map(s => {
      const info = byId.get(s.subgroup);
      return { subgroup: s.subgroup, name: info.name, type: info.type, key: info.key };
    });
  }

  function addNames(index, names){
    done.add(index);
    const entries = new Map(data.subgroups.filter(s => s.index === index).map(s => [s.subgroup, s]));
    for(const { subgroup, name, type, key } of names){
      const entry = entries.get(subgroup);
      if(!entry) continue;
      byId.set(subgroup, { entry, type, key, name });
      byName.set(name, entry);
    }
  }

  return {
    isCatalogue,
    groupName,
    nameOf,
    entryByName,
    infoOf,
    indexOfName,
    hasNames,
    namesOfIndex,
    addNames,
  };
}
