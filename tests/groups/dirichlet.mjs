/*
  tests of the Dirichlet domain operation (lib/grouplib/DirichletDomain.js)

    node tests/groups/dirichlet.mjs

  1. the loxodromic cyclic group of the Orb preset Cyclic/set_7 with the preset's base
     point and words (a, a^9, a^10 and their inverses): the Dirichlet group has six sides,
     the base is inside, each pairing transform maps its side onto the side of the inverse
     word and an inside point beyond it, random points fold into the domain
  2. the same words read the Orb way (a letter names the pairing transform, the inverse of
     the generator here) give the same sides as the reversed words: the rule of the preset
     converter
  3. dirichletCellAt: the image of the base found by folding a point lies in the tiling
     cell of that point (its fold word is the inverse of the cell's)
  4. selectDirichletSides on the cyclic group finds the hexagon: six sides, the images of
     the preset's words, and the sides bound a cell that contains the base
  5. the wallpaper group 'o' (two translations): the Dirichlet domain of a generic base
     point is a hexagon, of a base point of a rectangular lattice a rectangle; the sides
     found automatically agree with the words of at most two generators
  6. a *22222 reflection group and the untwisted 22222 group: the automatic sides give a
     group into which random points fold, and the pairing transforms map the sides onto
     sides; the twisted 22222 group of the Orb preset set_14 is not discrete (an image of
     the base lies inside the original domain), so there the search only has to stop and
     report
  7. the bent KLMN group of the symdraw preset par_s2223-4: the group survives the data
     round trip of the worker (same folds, same automatic sides), the deadline ends a
     slow search soon after it, startDirichletSearch without Worker searches in place,
     and the preset's long words on deformed groups leave out what overflows instead
     of throwing; the generator elements of such a domain take milliseconds (the
     isometry classification recursed without end there)
  8. the limit bisector (the base on the plane, 2026-10-29): the bisector of the points
     at height w above the base and its image is exactly N(a) - T N(a) + w^2/2 (e_inf -
     T e_inf) in H4 and tends to the side like w^2; the side is the Apollonius circle
     |x - T(a)|^2 = |T'(a)| |x - a|^2, for the unbent KLMN group (upper half plane) the
     hyperbolic bisector of a and T(a), for the wallpaper group o the euclidean one
  9. startDirichletSearch with a Worker (a stand-in speaking the worker's protocol):
     two searches use one worker, loaded once; a worker that fails to load leaves the
     search to the page (auto select never finished in the browser, 2026-10-29)
  10. the words: the partner letter as the inverse (cyclic a~b, 22222 b~f c~e, KLMN's own
      uppercase side names, oN's duplicated side, reflection groups), old uppercase
      inverse letters read as partner letters, the compact notation (powers, repeated
      blocks) expands back, keeps the element, and rejects a wrong notation; auto
      select and the cell under a point give words without inverse letters
  11. the pairings shortened from long words keep the precision of the words: the bent
      KLMN group of the symdraw preset par_s2223-11 (words of up to 161 letters, two half
      turns lost their trace to 5e-5 in the H4 factorization, 2026-10-30) and odd words
      of a reflection group (reversing pairings)
  12. the automatic sides leave no sliver: the twisted 22222 group of the symdraw sample
      par_22222-6 (2026-10-30), where the 14 sides that bound the cell of all candidates
      bound three slivers besides (cut off by the bisector of f, which bounds no arc);
      points of the empty triangle of its view folded into a sliver. Auto select adds
      f and b, no point of the cell's arcs lies beyond an image of a short word, and the
      triangle folds into the domain
  13. the domain of the group, not of a subgroup: the bent twisted 22222 group of the
      symdraw samples par-22222-problem1 .. 3 (2026-10-31; its hexagon's sides S2 and S2a
      cross, so its folds miss the images near these bases). Auto select gave the
      domains of subgroups at the bases of problem2 and 3 (6 and 2 sides): no generator
      folds back to the base, images of problem1's words lie inside. Now every generator
      folds back, no such image is inside, seeds give the same sides, and problem1's
      relation words no longer count as images at the base
  14. the colour permutations of the sides (sidePermutations, 2026-11-03): a fold as the
      shaders do it, composing the permutation of each side it crosses, on the Dirichlet
      domains of the wallpaper group 632, the group 237 with the seven colours of a
      symdraw preset, the hyperbolic KLMN group (side names a b B A C c) and the bent
      22222 group, with coset tables of their subgroups, by cosets and by orbits: a
      point and its image under a generator of the group fold to one point with the
      permutations that generator relates, the permutation of a word is the one of its
      transform, and the group's words read in the old letters are the same transforms
      with the same permutations; the document's permutations on the new sides, or the
      inverses of the right ones, do not relate
  15. the letters of a word are the names of the sides (wordToPerm with the group's
      names, 2026-11-03): every word of up to 3 letters of the groups of section 14 that
      fold, a point of the group's domain and its image: the permutation of the word is
      the one the fold accumulates. KLMN's sides are a b B A C c, so letters read by
      their char code, as wordToPerm did before, take its c and C for the third side and
      do not agree, while they do for the groups named a b c ...
  16. checkDirichletDomain (2026-11-06), which tells in every step of a drag of the base
      whether the sides still bound the domain: the sides found automatically pass, the
      partners read off the images; a redundant side passes and is listed as unused; the
      sides of a base moved a little agree with a search at the new base on several
      groups, both ways; a corner bitten off while the arcs still pair up is seen by the
      products of the sides. sideArcContains tells the arcs of a side from the rest of
      its circle.
  17. sides that are nearly lines (2026-11-12, the symdraw document tests/dirichlet_test.json
      of the workspace): in the group 237 at a base where the bisectors of d and da pass
      near the centre of the disk, circles of radius 1e4 and more, the points of their
      arcs lie thousands away, and H4toU4 took their images under the pairings for
      spheres of radius 1e-7, which iDistanceU4 refused: the check threw (the tool said
      'no side from the words'), and auto select threw in the fold of such a point. A
      point's image is a point now (H4toU4Point): the document's words pass the check,
      and the base moved to where the bisectors pass through the centre, from either
      side, gives sides that pass (dab on one side, a on the other)
  18. the Dirichlet group of a Euclidean group is Euclidean (2026-12-07, the symdraw preset
      wp/par_632-3-colors-2, where a dragged ellipse shrank near the rotation centres):
      the rotations among its pairings, shortened from their words (mobiusToSplanes),
      came out with |k| = 1 - 1.6e-15 and so with a scaling by two circles, and
      GroupGeometry read the group as Kleinian (with the rotation centres as its limit
      set), at other bases as spherical. The preset's group, and the wallpaper groups
      with turns of order 3, 4 and 6 at several bases: Euclidean, no circle in a pairing
*/

import {
  Group_Cyclic,
  Group_WP,
  Group_s22222,
  Group_22222,
  parseWords,
  reduceWord,
  involutionLetters,
  dirichletBase,
  dirichletImage,
  dirichletSide,
  makeDirichletGroup,
  dirichletSourceWord,
  dirichletImages,
  dirichletCellAt,
  dirichletCell,
  sideArcPoint,
  sideArcContains,
  selectDirichletSides,
  checkDirichletDomain,
  Group_KLMN,
  Group_KLM,
  Group_Grandma,
  groupPresentation,
  composePerms,
  invertPerm,
  wordToPerm,
  sidePermutations,
  strToPermutations,
  generatorElements,
  groupToData,
  groupFromData,
  startDirichletSearch,
  expandWord,
  compactWord,
  wordAlphabet,
  inverseWord,
  normalizeWord,
  Group_ON,
  groupGeometry,
} from '../../lib/grouplib/grouplib.js';
import { ITransform, iPoint, iTransformU4, iTransformH4, iGetBisectorU4, iDistanceU4, U4toH4, GroupUtils, mobiusDistance } from '../../lib/invlib/invlib.js';
import { U4 } from '../../lib/invlib/U4.js';
import { subgroupsData } from '../../lib/sublib/src/sublib.js';
import { SPLANE_SPHERE, SPLANE_PLANE } from '../../lib/invlib/ISplane.js';

let failures = 0;
function check(ok, msg){ if(!ok){ failures++; console.log('  FAIL:', msg); } return ok; }

let seed = 20261026;
function rnd(){ seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed/4294967296; }

function pnt(xy){ return iPoint([xy[0], xy[1], 0, 0]); }
function sigDist(side, xy){ return U4.sigDistanceSP(side, pnt(xy)); }
function isInside(sides, xy, eps = 1e-9){ return sides.every(s => sigDist(s, xy) < eps); }
function isStrictlyInside(sides, xy, eps){ return sides.every(s => sigDist(s, xy) < -eps); }

function sameSplane(a, b, eps = 1e-6){
  if(a.type !== b.type) return false;
  const u = a.v, w = b.v;
  if(a.type === SPLANE_SPHERE){
    return Math.hypot(u[0]-w[0], u[1]-w[1], u[2]-w[2]) < eps && Math.abs(Math.abs(u[3]) - Math.abs(w[3])) < eps;
  }
  if(a.type === SPLANE_PLANE){
    const nu = Math.hypot(u[0], u[1], u[2]), nw = Math.hypot(w[0], w[1], w[2]);
    const same = [0, 1, 2, 3].every(i => Math.abs(u[i]/nu - w[i]/nw) < eps);
    const opp  = [0, 1, 2, 3].every(i => Math.abs(u[i]/nu + w[i]/nw) < eps);
    return same || opp;
  }
  return false;
}

// two images of the base (dirichletSide) of one element: the same point and scale
function sameImage(a, b, eps = 1e-6){
  return Math.abs(Math.log(a.scale / b.scale)) < eps && Math.hypot(a.point.v[0] - b.point.v[0], a.point.v[1] - b.point.v[1]) < eps * a.scale;
}

function samePoint(p, q, eps = 1e-7){
  return Math.hypot(p.v[0]-q.v[0], p.v[1]-q.v[1], Math.abs(p.v[3])-Math.abs(q.v[3])) < eps;
}

// a point of the domain: the base, or the centre of the sides' bounding box when the base is in
function insidePoint(dg){
  const b = dg.dirichletBase;
  return [b.v[0], b.v[1]];
}

// every side bounds the cell; the pairing transform of side i maps the side onto a side and a
// point just beyond the middle of its free arc into the domain
function checkPairings(dg, label){
  const sides = dg.getFundDomain();
  const rtrans = dg.getReverseTransforms();
  const inside = insidePoint(dg);
  const cell = dirichletCell(sides);
  let ok = check(cell.length === sides.length, `${label}: ${cell.length} of ${sides.length} sides bound the cell`);
  for(const e of cell){
    const i = e.index;
    const tr = new ITransform(rtrans[i]);
    const image = tr.transform(sides[i]);
    const j = sides.findIndex(s => sameSplane(s, image, 1e-6));
    ok = check(j >= 0, `${label}: pairing ${i} ('${dg.dirichletWords[i]}') does not map its side onto a side`) && ok;
    const mid = sideArcPoint(sides[i], e.arcs[0], 0.5, 1);
    const delta = 1e-5*(1 + Math.hypot(mid[0], mid[1]));
    let dir = [mid[0]-inside[0], mid[1]-inside[1]];
    const len = Math.hypot(dir[0], dir[1]) || 1;
    dir = [dir[0]/len, dir[1]/len];
    let beyond = [mid[0] + delta*dir[0], mid[1] + delta*dir[1]];
    if(sigDist(sides[i], beyond) <= 0) beyond = [mid[0] - delta*dir[0], mid[1] - delta*dir[1]];
    ok = check(sigDist(sides[i], beyond) > 0, `${label}: no point beyond side ${i}`) && ok;
    const back = tr.transform(pnt(beyond));
    const bxy = [back.v[0], back.v[1]];
    ok = check(isInside(sides, bxy, 1e-6), `${label}: pairing ${i} maps a point beyond side ${i} to (${bxy.map(x => x.toFixed(4))}) outside the domain`) && ok;
  }
  return ok;
}

// random points of the plane near the domain fold into it
function checkFolding(dg, label, radius, count = 200, maxIter = 2000, minRate = 0.97){
  const sides = dg.getFundDomain();
  const inside = insidePoint(dg);
  let folded = 0;
  for(let k = 0; k < count; k++){
    const xy = [inside[0] + radius*(2*rnd()-1), inside[1] + radius*(2*rnd()-1)];
    const res = dg.toFundDomain({ pnt: pnt(xy), maxIterations: maxIter });
    if(res.inDomain && isInside(sides, [res.pnt.v[0], res.pnt.v[1]], 1e-7)) folded++;
  }
  return check(folded >= minRate*count, `${label}: ${folded} of ${count} points fold into the domain`);
}

// ---- 1. the cyclic group of Cyclic/set_7 with the preset's words ------------------------

console.log('1. cyclic group, the words of the preset Cyclic/set_7');
const cyc = new Group_Cyclic();
cyc.setParamsMap({ AbsLambda: 1.022, ArgLambda: 19.2, finiteFP: false });
const cycGroup = cyc.getGroup();
const base7 = dirichletBase({ baseX: 0.7160210667, baseY: -0.0054142308 });
// the preset's words reversed (single letters, so unchanged)
const words7 = parseWords('a aaaaaaaaa aaaaaaaaaa b bbbbbbbbb bbbbbbbbbb');
const dg7 = makeDirichletGroup(cycGroup, { base: base7, words: words7 });
check(dg7 && dg7.getFundDomain().length === 6, 'six sides');
if(dg7){
  check(isStrictlyInside(dg7.getFundDomain(), [base7.v[0], base7.v[1]], 1e-9), 'the base is inside the domain');
  check(dg7.getReverseTransforms().every(t => t.length <= 5), 'the pairing transforms are shortened to at most 5 reflections');
  checkPairings(dg7, 'set_7');
  checkFolding(dg7, 'set_7', 0.5);
  // the pairing transform of the side of word w is the transform of the inverse word
  for(let i = 0; i < 6; i++){
    const w = dg7.dirichletWords[i];
    const inv = cycGroup.word2trans(inverseWord(cycGroup, normalizeWord(cycGroup, w)));
    const p = pnt([0.3, 0.1]);
    const a = iTransformU4(dg7.getReverseTransforms()[i], p);
    const b = iTransformU4(inv, p);
    check(samePoint(a, b, 1e-8), `pairing of '${w}' is the inverse word's transform`);
  }
}

// ---- 2. the Orb reading of the words ---------------------------------------------------

console.log('2. the Orb letter convention: old word == reversed word here');
{
  // the Orb groups of the 22222 preset set_14 and its (long) words
  const g22 = new Group_22222();
  g22.setParamsMap({ R1: 0.2, R2: 0.2, R3: 1.1, A2: 47.15, A3: 0, A4: 0, T0: -0.394, T1: -0.011, uhp: true });
  const group = g22.getGroup();
  const base = dirichletBase({ baseX: 0.0109922034, baseY: 0.8030285596 });
  const oldWords = parseWords('e d cd c fffffffffffa beffffffffffa ffffffffffacfffffffffffacfffffffffffa fffffffffffaeffffffffffacfffffffffffacfffffffffffa fffffffffffae de ebe a aebe b cebe');
  const names = group.getGenNames();
  const rtrans = group.getReverseTransforms();
  let ok = true;
  for(const w of oldWords){
    // Orb: the letters name the pairing transforms t_i, applied in the order written
    let P = [];
    for(const ch of w) P = P.concat(rtrans[names.indexOf(ch)]);
    const oldSide = dirichletImage(base, GroupUtils.getInverseTransform(P)).side;   // the side of P^{-1}(base)
    const here = dirichletSide(group, base, w.split('').reverse().join(''));
    ok = check(here && sameSplane(here.side, oldSide, 1e-7), `old word '${w.length > 20 ? w.slice(0, 20) + '…' : w}' == reversed word here`) && ok;
  }
  if(ok) console.log('  ', oldWords.length, 'words agree');
}

// ---- 3. the cell under a point ---------------------------------------------------------

console.log('3. dirichletCellAt: the image lies in the tiling cell of the point');
{
  const invol = involutionLetters(cycGroup);
  let ok = true, found = 0;
  for(let k = 0; k < 50; k++){
    const xy = [2*rnd() - 1, 2*rnd() - 1];
    const s = dirichletCellAt(cycGroup, base7, xy, 500, invol);
    if(!s) continue;
    found++;
    const fx = cycGroup.toFundDomain({ pnt: pnt(xy), maxIterations: 500 });
    const fp = cycGroup.toFundDomain({ pnt: pnt([s.point.v[0], s.point.v[1]]), maxIterations: 500 });
    const cellOfPoint = reduceWord(fx.word, invol), cellOfImage = reduceWord(fp.word, invol);
    ok = check(cellOfPoint === cellOfImage, `point (${xy.map(x => x.toFixed(3))}): cell '${cellOfPoint}', its image's cell '${cellOfImage}'`) && ok;
  }
  check(found > 40, `${found} of 50 points gave a cell`);
}

// ---- 4. the automatic sides of the cyclic group: the hexagon ---------------------------

console.log('4. selectDirichletSides on the cyclic group');
{
  const t0 = Date.now();
  const res = selectDirichletSides(cycGroup, { base: base7, depth: 2, maxIterations: 500 });
  console.log(`   ${res.words.length} sides from ${res.candidates} candidates in ${Date.now() - t0} ms: ${res.words.join(' ')}`);
  check(res.words.length === 6, 'six sides (the hexagon)');
  // the images are those of the preset's words
  const expected = words7.map(w => dirichletSide(cycGroup, base7, w).point);
  const matched = expected.filter(p => res.sides.some(s => samePoint(s.point, p, 1e-6))).length;
  check(matched === 6, `${matched} of the 6 images of the preset's words are among the sides`);
  const dg = makeDirichletGroup(cycGroup, { base: base7, words: res.words });
  check(dg && isStrictlyInside(dg.getFundDomain(), [base7.v[0], base7.v[1]], 1e-9), 'the base is inside');
  checkPairings(dg, 'auto cyclic');
  checkFolding(dg, 'auto cyclic', 0.5);
  // every side has a free arc
  const cell = dirichletCell(dg.getFundDomain());
  check(cell.length === 6, `${cell.length} of 6 sides bound the cell`);
}

// ---- 5. the wallpaper group o: hexagon and rectangle -----------------------------------

console.log('5. wallpaper group o');
{
  const wp = new Group_WP({ type: 'o', a: 0.5, b: 0.6, angle_b: 70 });
  const group = wp.getGroup();
  const base = dirichletBase({ baseX: 0.03, baseY: 0.07 });
  const res = selectDirichletSides(group, { base, depth: 2 });
  console.log(`   oblique: ${res.words.length} sides from ${res.candidates} candidates: ${res.words.join(' ')}`);
  check(res.words.length === 6, 'oblique lattice: hexagon');
  // the same from the words of at most 2 generators
  const imgs = dirichletImages(group, { base, depth: 2 });
  const cell = dirichletCell(imgs.map(i => i.side));
  check(cell.length === 6, `depth-2 images: ${cell.length} sides bound the cell`);
  const dg = makeDirichletGroup(group, { base, words: res.words });
  if(dg){ checkPairings(dg, 'o oblique'); checkFolding(dg, 'o oblique', 2); }

  const group2 = new Group_WP({ type: 'o', a: 0.5, b: 0.6, angle_b: 90 }).getGroup();
  const res2 = selectDirichletSides(group2, { base, depth: 2 });
  console.log(`   rectangular: ${res2.words.length} sides: ${res2.words.join(' ')}`);
  check(res2.words.length === 4, 'rectangular lattice: rectangle');
}

// ---- 6. *22222 and 22222 ---------------------------------------------------------------

console.log('6. *22222 and 22222');
{
  const s5 = new Group_s22222();
  const group = s5.getGroup();
  const base = dirichletBase({ baseX: 0.1, baseY: 0.5 });
  const t0 = Date.now();
  const res = selectDirichletSides(group, { base, depth: 2 });
  console.log(`   *22222: ${res.words.length} sides from ${res.candidates} candidates in ${Date.now() - t0} ms: ${res.words.join(' ')}`);
  const dg = makeDirichletGroup(group, { base, words: res.words });
  check(dg && dg.getFundDomain().length >= 5, '*22222: at least five sides');
  if(dg){ checkPairings(dg, '*22222'); checkFolding(dg, '*22222', 1.5); }

  const g22 = new Group_22222();
  g22.setParamsMap({ R1: 0.2, R2: 0.2, R3: 1.1, A2: 47.15, A3: 0, A4: 0, T0: 0, T1: 0, uhp: true });
  const group2 = g22.getGroup();
  const base2 = dirichletBase({ baseX: 0.0109922034, baseY: 0.8030285596 });
  const t1 = Date.now();
  const res2 = selectDirichletSides(group2, { base: base2, depth: 2, maxIterations: 1000 });
  console.log(`   22222 untwisted: ${res2.words.length} sides from ${res2.candidates} candidates in ${Date.now() - t1} ms: ${res2.words.join(' ')}`);
  check(res2.unpaired === 0 && res2.nearIdentity === 0, '22222 untwisted: all sides paired');
  const dg2 = makeDirichletGroup(group2, { base: base2, words: res2.words });
  check(dg2 && dg2.getFundDomain().length >= 6, '22222 untwisted: at least six sides');
  if(dg2){ checkPairings(dg2, '22222 untwisted'); checkFolding(dg2, '22222 untwisted', 1, 200, 3000, 0.9); }

  // the twisted group of the preset set_14 is not discrete: the search stops and says so
  g22.setParamsMap({ T0: -0.394, T1: -0.011 });
  const group3 = g22.getGroup();
  const t2 = Date.now();
  const res3 = selectDirichletSides(group3, { base: base2, depth: 2, maxIterations: 1000 });
  console.log(`   22222 (set_14, twisted): ${res3.words.length} sides from ${res3.candidates} candidates in ${Date.now() - t2} ms, ${res3.unpaired} unpaired, ${res3.nearIdentity} images at the base`);
  check(Date.now() - t2 < 5000, '22222 twisted: the search stops within 5 s');
  check(res3.words.length >= 6, '22222 twisted: a best-effort domain with at least six sides');
  const nearest = dirichletSide(group3, base2, 'afffffffffff');
  const fold = group3.toFundDomain({ pnt: pnt([nearest.point.v[0], nearest.point.v[1]]), maxIterations: 1000 });
  check(fold.inDomain && fold.word === '', '22222 twisted: the nearest image of the base lies inside the original domain (not a fundamental domain)');
  // the preset's own words (reversed) still give a group that renders: the base inside, its sides bound a cell
  const presetWords = parseWords('e d cd c fffffffffffa beffffffffffa ffffffffffacfffffffffffacfffffffffffa fffffffffffaeffffffffffacfffffffffffacfffffffffffa fffffffffffae de ebe a aebe b cebe').map(w => w.split('').reverse().join(''));
  const dgp = makeDirichletGroup(group3, { base: base2, words: presetWords });
  check(dgp && isStrictlyInside(dgp.getFundDomain(), [base2.v[0], base2.v[1]], 1e-9), '22222 twisted: the base is inside the preset\'s domain');
  const pcell = dirichletCell(dgp.getFundDomain());
  console.log(`   the preset's first ${presetWords.length} words: ${pcell.length} of ${dgp.getFundDomain().length} sides bound their cell`);
}

// ---- 7. the group as data (for the worker), the deadline, deformed words ------------

console.log('7. the group as data, the deadline, the words of a deformed group');
{
  // the bent KLMN group of the symdraw preset par_s2223-4, with its base and words
  const klmn = new Group_KLMN();
  const params = { s: false, K: 3, L: 2, M: 2, N: 2, twist: 0.0169, aspect: 0.49, bend: 34, uhp: true };
  klmn.setParamsMap(params);
  const group = klmn.getGroup();
  const base = dirichletBase({ baseX: 0.13563514348191294, baseY: 0.12021362958994072 });

  // the data round trip gives the same group: the same folds and the same automatic sides
  const copy = groupFromData(JSON.parse(JSON.stringify(groupToData(group))));
  check(copy.getGenNames().join('') === group.getGenNames().join(''), 'data: the same generator names');
  let sameFolds = true;
  for (let i = 0; i < 200; i++) {
    const p = pnt([rnd() - 0.5, rnd() * 0.8]);
    const a = group.toFundDomain({ pnt: p, maxIterations: 200 }), b = copy.toFundDomain({ pnt: p, maxIterations: 200 });
    if (a.word !== b.word || a.inDomain !== b.inDomain) sameFolds = false;
  }
  check(sameFolds, 'data: 200 random points fold with the same words');
  const r1 = selectDirichletSides(group, { base, depth: 2 });
  const r2 = selectDirichletSides(copy, { base, depth: 2 });
  check(r1.words.join(' ') === r2.words.join(' '), 'data: the same automatic sides');
  console.log(`   ${r1.words.length} sides, longest word ${Math.max(...r1.words.map(w => w.length))}`);

  // the deadline: a barely discrete bending (aspect 0.3, bend 30: about 3 s unlimited)
  // answers soon after it with the sides found so far
  klmn.setParamsMap({ ...params, twist: 0, aspect: 0.3, bend: 30 });
  const slow = klmn.getGroup();
  let t = Date.now();
  const r3 = selectDirichletSides(slow, { base, depth: 2, deadline: Date.now() + 300 });
  const ms = Date.now() - t;
  console.log(`   deadline 300 ms: answered in ${ms} ms, ${r3.words.length} sides from ${r3.candidates} candidates, timed out: ${r3.timedOut}`);
  check(r3.timedOut && ms < 1500, 'deadline: the search answers within 1.5 s of a 300 ms deadline');
  t = Date.now();
  const r4 = selectDirichletSides(slow, { base, depth: 2, deadline: Date.now() - 1 });
  check(r4.timedOut && Date.now() - t < 1000, 'deadline: a passed deadline answers at once');

  // startDirichletSearch without Worker (Node) searches in place and resolves
  const s = startDirichletSearch(group, { base, depth: 2, minScale: 0.01, maxIterations: 200, timeLimit: 5 });
  const r5 = await s.promise;
  check(r5.words && r5.words.join(' ') === r1.words.join(' '), 'startDirichletSearch: in place without a worker, the same sides');

  // the preset's long words on deformed groups: sides lost to overflow are left out,
  // nothing throws (the factorization reflected an undefined image before)
  const words = parseWords('bAcBcBcBcAcBcBcBcBcBcBcBcBcBcBcBcBcBcBcBcA bAcBcBcbcbcaBacbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcacbcbcbcaB bAcBcBcBcAcBcBcBcBcBcBcBcBcBcBcBcBcBcBcBcAbAcBcBcbcbcaB bAcBcBcBcAcBcBcBcBcBcBcBcBcBcBcBcBcBcBcBcAbAcBcBcbcbcaBacbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcacbcbcbcaB bAcBcBcbcbcaB bAcBcBcBcAcBcBcBcBcBcBcBcBcBcBcBcBcBcBcBcBcA bAcBcBcbcaB bAcBcbcbcaB bAcBcBcBcB acbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcaB bAcBcBcBcBcBcBcBcBcBcBcBcBcBcBcBcBcA bAcBcBcBcBcB');
  const dg = makeDirichletGroup(group, { base, words });
  check(dg && dg.getFundDomain().length === 12, 'preset words: all 12 sides at the preset\'s parameters');
  for (const change of [{ K: 6 }, { twist: 0.3 }, { bend: 30 }]) {
    klmn.setParamsMap({ ...params, ...change });
    let dgc = null, threw = null;
    try { dgc = makeDirichletGroup(klmn.getGroup(), { base, words }); } catch (e) { threw = e.message; }
    check(!threw, `preset words with ${JSON.stringify(change)}: no exception (${threw})`);
    console.log(`   ${JSON.stringify(change)}: ${dgc ? dgc.getFundDomain().length : 0} sides kept`);
  }

  // the generators overlay on the domain left of those words after twist 0.3 and
  // aspect 0.3: classifyIsometry squared a reversing pairing, found the square
  // reversing again (rounding) and recursed with doubling reflection lists - a frame
  // of 21 s in the page, or the memory exhausted (2026-10-29)
  klmn.setParamsMap({ ...params, twist: 0.3, aspect: 0.3 });
  const dgw = makeDirichletGroup(klmn.getGroup(), { base, words });
  check(dgw, 'twist 0.3, aspect 0.3: a Dirichlet group from the remaining words');
  if(dgw){
    t = Date.now();
    let threw = null;
    try { generatorElements({ group: dgw }); } catch (e) { threw = e.message; }
    const gms = Date.now() - t;
    console.log(`   twist 0.3, aspect 0.3: ${dgw.getFundDomain().length} sides, generator elements in ${gms} ms`);
    check(!threw && gms < 2000, `generator elements of the deformed domain within 2 s, no exception (${threw})`);
  }
}

// ---- 8. the limit bisector --------------------------------------------------------------

console.log('8. the limit bisector of the base on the plane');
{
  const mink = (p, q) => p[0]*q[0] + p[1]*q[1] + p[2]*q[2] + p[3]*q[3] - p[4]*q[4];
  const unit = v => { const n = Math.sqrt(Math.abs(mink(v, v))); return v.map(x => x/n); };
  const vdist = (u, v) => { const a = unit(u), b = unit(v); return Math.hypot(...a.map((x, i) => x - b[i])); };
  const EINF = [0, 0, 0, 1, 1];
  // points along the trace of a side on the plane
  const tracePoints = side => {
    const arc = side.type === SPLANE_SPHERE ? [0, 2*Math.PI] : [-1, 1];
    return [0.1, 0.3, 0.55, 0.8].map(t => sideArcPoint(side, arc, t, 1)).filter(Boolean);
  };
  const klmn = new Group_KLMN();
  klmn.setParamsMap({ s: false, K: 3, L: 2, M: 2, N: 2, twist: 0, aspect: 0.49, bend: 0, uhp: true });
  const unbent = klmn.getGroup();
  klmn.setParamsMap({ s: false, K: 3, L: 2, M: 2, N: 2, twist: 0.0169, aspect: 0.49, bend: 34, uhp: true });
  const bent = klmn.getGroup();
  const a = [0.13563514348191294, 0.12021362958994072];
  const base = dirichletBase({ baseX: a[0], baseY: a[1] });
  const words = ['a', 'b', 'c', 'B', 'ab', 'bc', 'acb', 'cca', 'abcA', 'aCbc'];
  let pencil = 0, limit2 = 0, limit3 = 0, apol = 0, hyp = 0;
  for (const [label, group] of [['unbent', unbent], ['bent', bent]]) {
    for (const w of words) {
      const T = group.word2trans(w);
      const s = dirichletSide(group, base, w);
      if (!check(s, `${label} '${w}': a side`)) continue;
      check(iDistanceU4(s.side, base) < 0, `${label} '${w}': the base inside its side`);
      // the old bisector of the points at height h above a and T(a): exactly the
      // pencil N(a) - T N(a) + h^2/2 (e_inf - T e_inf), and h^2 away from the side
      const at = h => { const p = iPoint([a[0], a[1], 0, h]); return U4toH4(iGetBisectorU4(p, iTransformU4(T, p))); };
      const N = U4toH4(pnt(a));
      const TN = iTransformH4(T, N), TE = iTransformH4(T, EINF);
      const B = N.map((x, i) => x - TN[i] + (0.3*0.3/2)*(EINF[i] - TE[i]));
      pencil = Math.max(pencil, vdist(B, at(0.3)));
      const B0 = U4toH4(s.side);
      limit2 = Math.max(limit2, vdist(B0, at(1e-2)));
      limit3 = Math.max(limit3, vdist(B0, at(1e-3)));
      // the Apollonius circle; for the unbent group the bisector of the upper half plane
      const b = s.point.v;
      for (const x of tracePoints(s.side)) {
        const da = (x[0]-a[0])**2 + (x[1]-a[1])**2, db = (x[0]-b[0])**2 + (x[1]-b[1])**2;
        apol = Math.max(apol, Math.abs(db - s.scale*da)/db);
        if (label === 'unbent' && x[1] > 0) {
          const ca = 1 + da/(2*x[1]*a[1]), cb = 1 + db/(2*x[1]*b[1]);
          hyp = Math.max(hyp, Math.abs(ca - cb)/ca);
        }
      }
    }
  }
  console.log(`   pencil at w = 0.3: ${pencil.toExponential(1)}; the old bisector at w = 1e-2: ${limit2.toExponential(1)}, at 1e-3: ${limit3.toExponential(1)}; Apollonius ${apol.toExponential(1)}, hyperbolic ${hyp.toExponential(1)}`);
  check(pencil < 1e-9, 'the old bisector at w is N(a) - T N(a) + w^2/2 (e_inf - T e_inf)');
  check(limit3 < 1e-3 && limit3 < limit2/50, 'the old bisector tends to the side like w^2');
  check(apol < 1e-9, "the side is the Apollonius circle |x - T(a)|^2 = |T'(a)| |x - a|^2");
  check(hyp < 1e-9, 'unbent KLMN: the side is the hyperbolic bisector of a and T(a)');

  // the wallpaper group o: a plane, scale 1, the euclidean bisector
  const wp = new Group_WP({ type: 'o', a: 0.5, b: 0.6, angle_b: 70 }).getGroup();
  const wa = [0.03, 0.07];
  const wbase = dirichletBase({ baseX: wa[0], baseY: wa[1] });
  let eu = 0;
  for (const w of ['a', 'c', 'ac', 'aC']) {
    const s = dirichletSide(wp, wbase, w);
    if (!check(s && s.side.type === SPLANE_PLANE && Math.abs(s.scale - 1) < 1e-12, `o '${w}': a plane, scale 1`)) continue;
    const b = s.point.v;
    for (const x of tracePoints(s.side)) eu = Math.max(eu, Math.abs(Math.hypot(x[0]-wa[0], x[1]-wa[1]) - Math.hypot(x[0]-b[0], x[1]-b[1])));
  }
  console.log(`   o: euclidean bisector to ${eu.toExponential(1)}`);
  check(eu < 1e-12, 'o: the side is the euclidean bisector');
}

// ---- 9. the search worker: kept between searches, the page when it fails ------------------

console.log('9. startDirichletSearch with a worker');
{
  const wp = new Group_WP({ type: 'o', a: 0.5, b: 0.6, angle_b: 70 }).getGroup();
  const base = dirichletBase({ baseX: 0.03, baseY: 0.07 });
  const opt = { base, depth: 2, minScale: 0.01, maxIterations: 200, timeLimit: 5 };
  const expected = selectDirichletSides(wp, opt).words.join(' ');
  // a stand-in for DirichletWorker.js: 'ready' after loading, then answers each search
  class GoodWorker {
    constructor() { GoodWorker.made++; setTimeout(() => this.onmessage({ data: { type: 'ready' } }), 20); }
    postMessage(m) {
      setTimeout(() => {
        const res = selectDirichletSides(groupFromData(m.group), { ...m.options, base: iPoint(m.base) });
        this.onmessage({ data: { type: 'done', result: { words: res.words, candidates: res.candidates, unpaired: res.unpaired, nearIdentity: res.nearIdentity, timedOut: res.timedOut } } });
      }, 0);
    }
    terminate() { GoodWorker.terminated++; }
  }
  GoodWorker.made = 0; GoodWorker.terminated = 0;
  class FailingWorker {
    constructor() { setTimeout(() => this.onerror({ message: 'simulated load failure' }), 20); }
    postMessage() {}
    terminate() {}
  }
  const saved = globalThis.Worker;
  try {
    globalThis.Worker = GoodWorker;
    // a module instance of its own (the query), with its own kept worker
    const S1 = await import('../../lib/grouplib/DirichletSearch.js?test=good');
    const stages = [];
    const a = await S1.startDirichletSearch(wp, { ...opt, onStage: s => stages.push(s) }).promise;
    const b = await S1.startDirichletSearch(wp, opt).promise;
    check(a.where === 'worker' && b.where === 'worker', `the searches ran in the worker (${a.where}, ${b.where})`);
    check(a.words.join(' ') === expected && b.words.join(' ') === expected, 'the worker gives the sides of the search in place');
    check(GoodWorker.made === 1 && GoodWorker.terminated === 0, `one worker for two searches (${GoodWorker.made} made, ${GoodWorker.terminated} terminated)`);
    check(stages.join(' ') === 'loading search', `the stages of the first search: ${stages.join(' ')}`);

    globalThis.Worker = FailingWorker;
    const S2 = await import('../../lib/grouplib/DirichletSearch.js?test=failing');
    const t = Date.now();
    const c = await S2.startDirichletSearch(wp, opt).promise;
    check(c.where === 'page' && c.words && c.words.join(' ') === expected && Date.now() - t < 2000,
      `a worker that fails to load: the search runs in the page (${c.where}, ${Date.now() - t} ms)`);
  } finally {
    globalThis.Worker = saved;
  }
  console.log('   one worker for two searches; a failing worker leaves the search to the page');
}

// ---- 10. the words: partner letters and the compact notation -----------------------------

console.log('10. the words');
{
  const act = (g, w) => iTransformU4(g.word2trans(w), pnt([0.123, 0.0456]));
  // the alphabets
  const g22 = new Group_22222().getGroup();
  const alc = wordAlphabet(cycGroup), al22 = wordAlphabet(g22);
  check(alc.inverse.a === 'b' && alc.inverse.b === 'a', 'cyclic: a and b are partners');
  check(al22.inverse.a === 'a' && al22.inverse.b === 'f' && al22.inverse.c === 'e' && al22.inverse.d === 'd', '22222: a, d involutions, b~f, c~e');
  const klmn = new Group_KLMN(); klmn.setParamsMap({ s: false });
  const gk = klmn.getGroup(), alk = wordAlphabet(gk);
  check(alk.names.join('') === 'abBACc' && alk.inverse.a === 'A' && alk.inverse.B === 'b' && alk.alias.c === 'C', `KLMN: its own uppercase side names, c the same half turn as C (${JSON.stringify(alk.inverse)})`);
  const gon = new Group_ON().getGroup(), alo = wordAlphabet(gon);
  check(alo.alias.b === 'a' && alo.inverse.c === 'd', `oN: the duplicated side b reads as a (${JSON.stringify(alo.alias)})`);
  const gs5 = new Group_s22222().getGroup();
  check(Object.values(wordAlphabet(gs5).inverse).every((v, i) => v === wordAlphabet(gs5).names[i]), '*22222: every letter its own inverse');

  // old uppercase inverse letters read as the partner letters, same element
  for (const [g, w, want] of [[cycGroup, 'BBBBBBBBB', 'a9'], [cycGroup, 'A', 'b'], [g22, 'FaFaFac', 'ba(ba)2c'], [g22, 'dBd', 'dfd'], [gs5, 'aB', 'ab']]) {
    const plain = normalizeWord(g, w);
    const c = compactWord(plain);
    check(c === want || compactWord(normalizeWord(g, want)) === c, `'${w}' reads as '${c}', expected '${want}'`);
    if (g !== gs5) check(samePoint(act(g, w), act(g, plain), 1e-9), `'${w}' and '${plain}' are the same element`);
  }
  check(normalizeWord(g22, 'ab') === 'ab' && normalizeWord(g22, 'bf') === '' && normalizeWord(g22, 'aa') === '', '22222: b f and a a cancel');
  check(normalizeWord(gk, 'aA') === '' && normalizeWord(gk, 'cC') === '', 'KLMN: a A and c C cancel');
  check(normalizeWord(g22, 'az') === null, 'a letter that is no side name does not read');

  // the notation
  for (const [w, plain] of [['f11', 'fffffffffff'], ['(af)3', 'afafaf'], ['a(f11ca)2', 'afffffffffffcafffffffffffca'], ['d(af)2(ce4g)2', 'dafafceeeegceeeeg'], ['((ab)2c)2', 'ababcababc'], ['abc', 'abc']]) {
    check(expandWord(w) === plain, `expand '${w}'`);
    check(expandWord(compactWord(plain)) === plain && compactWord(plain).length <= w.length, `compact '${plain}' -> '${compactWord(plain)}'`);
  }
  for (const w of ['(ab', 'ab)', '3a', 'a-b', '()2x']) check(expandWord(w) === null || w === '()2x', `'${w}' is a notation error`);
  check(compactWord('ad'.repeat(33)) === '(ad)33', `(ad)33: '${compactWord('ad'.repeat(33))}'`);
  check(compactWord('f'.repeat(10)) === 'f10', 'a run stays whole: f10');
  // the long word of 22222-set_14 keeps its element in the compact notation
  const g14 = new Group_22222();
  g14.setParamsMap({ R1: 0.2, R2: 0.2, R3: 1.1, A2: 47.15, A3: 0, A4: 0, T0: -0.394, T1: -0.011, uhp: true });
  const gg = g14.getGroup();
  const long = 'af11caf11caf11caf11caf10eaf11';
  const c = compactWord(expandWord(long));
  check(samePoint(act(gg, expandWord(long)), act(gg, expandWord(c)), 1e-6), `'${long}' -> '${c}' keeps its element`);
  const side = dirichletSide(gg, dirichletBase({ baseX: 0.011, baseY: 0.803 }), c);
  check(side && side.word === expandWord(long), 'dirichletSide reads the compact word');

  // auto select and the cell under a point: no inverse letters
  const res = selectDirichletSides(g22, { base: dirichletBase({ baseX: 0.0109922034, baseY: 0.8030285596 }), depth: 2 });
  check(res.words.every(w => /^[a-f0-9()]+$/.test(w)), `22222 auto select in side names: ${res.words.join(' ')}`);
  let upper = 0;
  for(let k = 0; k < 30; k++){
    const s = dirichletCellAt(cycGroup, base7, [2*rnd() - 1, 2*rnd() - 1], 500);
    if (s && /[A-Z]/.test(s.word)) upper++;
  }
  check(upper === 0, `cells under points: ${upper} words with uppercase letters`);
}

// ---- 11. the shortened pairings keep the precision of the words ---------------------------

console.log('11. the shortened pairings');
{
  // each word's pairing, the inverse of its transform, is one of the Dirichlet group's
  // generators up to the precision of the matrices (the group lists a side without
  // a partner side by the word itself)
  const checkShort = (group, base, words, name) => {
    const dg = makeDirichletGroup(group, { base, words });
    if (!check(dg && dg.dirichletWords.length === words.length, `${name}: every word gives a side`)) return;
    const gens = dg.getTransforms();
    let worst = 0, longest = 0;
    for (const w of dg.dirichletWords) {
      const tr = group.word2trans(w), inv = GroupUtils.getInverseTransform(tr);
      longest = Math.max(longest, inv.length);
      worst = Math.max(worst, Math.min(...gens.map(g => Math.min(mobiusDistance(g, inv), mobiusDistance(g, tr)))));
    }
    check(gens.every(g => g.length <= 5), `${name}: at most five reflections per pairing`);
    check(worst < 1e-9, `${name}: the pairings of words of up to ${longest} reflections within ${worst.toExponential(1)} of the words`);
  };
  const klmn = new Group_KLMN();
  klmn.setParamsMap({ s: false, K: 3, L: 2, M: 2, N: 2, twist: 0.0362, aspect: 0.49, bend: 34.68, uhp: true });
  checkShort(klmn.getGroup(), dirichletBase({ baseX: 0.1292231066542999, baseY: 0.11946168615193525 }),
    parseWords('C(BC)7A C(BC)7AbACBCa(BC)9AbC CBa(Cb)9ACbCaBaC(bC)7 bACBCa(BC)9AbC CBa(Cb)9ACbCaB aC(bC)11aB2AbACBCa(BC)9A bC CB (CBa(Cb)9ACbCaB)3aC(bC)11aB2AbACBCa(BC)9A (CBa(Cb)9ACbCaB)4aC(bC)11aB2AbACBCa(BC)9A C(BC)6AbAC(BC)11A C(BC)7AbAC(BC)11A'),
    'par_s2223-11');
  checkShort(new Group_s22222().getGroup(), dirichletBase({ baseX: 0.1, baseY: 0.5 }), ['abcdeabcd', '(ab)4c', '(bc)5d'], '*22222 odd words');
}

// ---- 12. the automatic sides leave no sliver ------------------------------------------

console.log('12. no slivers');
{
  const g22 = new Group_22222();
  g22.setParamsMap({ R1: 0.2, R2: 0.2, R3: 0.2, A2: 48.6, A3: 0, A4: 0, T0: 0.0017, T1: 0.02, uhp: true });
  const group = g22.getGroup();
  const base = dirichletBase({ baseX: 0.03995731946678962, baseY: 0.08453654590523309 });
  const images = dirichletImages(group, { base, depth: 4, minScale: 1e-3, maxCount: 20000 });
  // the points along the free arcs of the cell of the words that lie beyond an image's bisector
  const beyond = words => {
    const sides = words.map(w => dirichletSide(group, base, w).side);
    let n = 0;
    for (const e of dirichletCell(sides)) for (const arc of e.arcs) for (const t of [0.25, 0.5, 0.75]) {
      const xy = sideArcPoint(sides[e.index], arc, t);
      if (images.some(im => sigDist(im.side, xy) > 1e-9)) n++;
    }
    return n;
  };
  // the folded point of the triangle lies beyond f's bisector in a sliver, or in the domain
  const fside = dirichletSide(group, base, 'f').side;
  const foldTriangle = words => {
    const dg = makeDirichletGroup(group, { base, words });
    const res = dg.toFundDomain({ pnt: pnt([-3.9, -1.28]), maxIterations: 40 });
    return res.inDomain ? [res.pnt.v[0], res.pnt.v[1]] : null;
  };
  const old = parseWords('abab8a abda adfa af7adfa abdab7a abab7a af7adab7a abea abdbea abdfa ab ab2 abdafa abadfa');
  const nOld = beyond(old), pOld = foldTriangle(old);
  check(nOld > 0 && pOld && sigDist(fside, pOld) > 0, `the old sides: ${nOld} arc points beyond an image, the triangle folds beyond f`);
  const res = selectDirichletSides(group, { base, depth: 2, minScale: 0.001, maxIterations: 400 });
  const nNew = beyond(res.words), pNew = foldTriangle(res.words);
  // the same elements, perhaps by shorter words (abab8a is b7a: ab is a half turn)
  const hasSide = w => res.sides.some(s => sameImage(s, dirichletSide(group, base, w)));
  check(old.every(hasSide) && hasSide('f') && hasSide('b') && res.words.length === old.length + 2,
    `auto select keeps the 14 sides and adds f and b (${res.words.join(' ')})`);
  check(res.unpaired === 0 && nNew === 0, `no arc point beyond an image (${nNew}), ${res.unpaired} unpaired`);
  check(pNew && images.every(im => sigDist(im.side, pNew) <= 1e-9), `the triangle folds into the domain (${pNew && pNew.map(x => x.toFixed(4))})`);
  console.log(`   ${res.words.length} sides from ${res.candidates} candidates; the old sides left ${nOld} arc points beyond an image`);
}

// ---- 13. the domain of the group, not of a subgroup --------------------------------------

console.log('13. not a subgroup\'s domain');
{
  const g22 = new Group_22222();
  g22.setParamsMap({ R1: 0.2, R2: 0.2, R3: 0.2, A2: 48.6, A3: 0, A4: 0, T0: 0.0017, T1: 0.02, uhp: true });
  const group = g22.getGroup();
  const t0 = Date.now();
  // the samples par-22222-problem1 .. 3 (2026-10-31): one group, three bases, the words
  // auto select gave for each
  const base1 = dirichletBase({ baseX: 0.3145057598279523, baseY: 1.6222983665393242 });
  const words1 = parseWords('df7dbab8d df8afdb7d df8afdfadbab8d df8a(fdfa)2b6d df8afdfab6d df8a(fdfa)3b6d df8afdebabdbab8d df8afdfafcdbab8d df8afdfaebabdbab8d df8afdfafdebabdbab8d df8afdfadbabadf8dbab8d df8afdf(ab7d)2 df8afdb8dab7d df7adf8dbab8d');
  const cases = [
    { name: 'problem2', base: dirichletBase({ baseX: 0.3630940799316282, baseY: 1.627948172204975 }),
      old: parseWords('df7dbab8d df8afdb7d df8afdb7dadbab8d df8afdadf7dbab8d df7adf7dbab8d df8afdb7dab7d'), sides: 15 },
    { name: 'problem3', base: dirichletBase({ baseX: 0.5297634763821106, baseY: 1.8228664676699224 }),
      old: parseWords('df7adb7d df7dab7d'), sides: 14 },
  ];
  // the generators whose image of the base the domain's own fold does not bring back to the base
  const astray = (base, words) => {
    const dg = makeDirichletGroup(group, { base, words });
    return group.getGenNames().filter(x => {
      const im = dirichletSide(group, base, x).point;
      const res = dg.toFundDomain({ pnt: pnt([im.v[0], im.v[1]]), maxIterations: 400 });
      return !(res.inDomain && Math.hypot(res.pnt.v[0] - base.v[0], res.pnt.v[1] - base.v[1]) < 1e-6);
    });
  };
  // the images of the base under the words that lie inside the cell of the sides
  const imagesInside = (base, sideWords, words) => {
    const sides = sideWords.map(w => dirichletSide(group, base, w).side);
    return words.filter(w => { const p = dirichletSide(group, base, w).point; return isStrictlyInside(sides, [p.v[0], p.v[1]], 1e-9); });
  };
  check(astray(base1, words1).length === 0, 'problem1: every generator folds back to the base');
  const res1 = selectDirichletSides(group, { base: base1, depth: 2, minScale: 0.01, maxIterations: 200 });
  check(res1.nearIdentity === 0 && res1.ungenerated === 0 && res1.unpaired === 0 && res1.words.length === 14,
    `problem1: 14 sides (${res1.words.length}), no image at the base (${res1.nearIdentity}: the relation words left 2e-12 by their rounding counted)`);
  for (const c of cases) {
    // the old sides bound the domain of a subgroup: no generator folds back, and images of
    // the base under problem1's words lie inside
    const oldAstray = astray(c.base, c.old), oldInside = imagesInside(c.base, c.old, words1);
    check(oldAstray.length === 6 && oldInside.length > 0, `${c.name}: the old ${c.old.length} sides: ${oldAstray.length} generators astray, ${oldInside.length} images inside`);
    const res = selectDirichletSides(group, { base: c.base, depth: 2, minScale: 0.01, maxIterations: 200 });
    check(res.unpaired === 0 && res.ungenerated === 0 && res.nearIdentity === 0 && !res.timedOut && res.words.length === c.sides,
      `${c.name}: auto select gives ${res.words.length} sides (${c.sides}), ${res.unpaired} unpaired, ${res.ungenerated} generators astray`);
    check(astray(c.base, res.words).length === 0, `${c.name}: every generator folds back into the base by the new domain`);
    check(imagesInside(c.base, res.words, words1.concat(c.old)).length === 0, `${c.name}: no image of the old words inside the new domain`);
    // started from problem1's sides (the base moved from there), the same sides, sooner
    const seeded = selectDirichletSides(group, { base: c.base, depth: 2, minScale: 0.01, maxIterations: 200, seeds: words1 });
    const same = seeded.sides.length === res.sides.length && seeded.sides.every(s => res.sides.some(t => sameImage(s, t, 1e-4)));
    check(same, `${c.name}: seeded with problem1's words, the same sides (${seeded.words.length})`);
    console.log(`   ${c.name}: ${res.words.length} sides from ${res.candidates} candidates, seeded ${seeded.candidates}`);
  }
  check(compactWord('') === '', 'the compact notation of the empty word');
  console.log(`   ${Date.now() - t0} ms`);
}

console.log('14. the colour permutations of the sides');
{
  const t0 = Date.now();
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  // a fold as the shaders do it (permutations24.glsl.mjs): across the first side the
  // point lies beyond, composing that side's permutation
  const fold = (group, perms, xy, useOrbit) => {
    const fd = group.getFundDomain(), rev = group.getReverseITransforms();
    let p = iPoint([xy[0], xy[1], 0, 0]);
    let perm = perms[0].map((_, i) => i);
    for (let n = 0; n < 3000; n++) {
      const g = fd.findIndex(s => iDistanceU4(s, p) > 1e-9);
      if (g < 0) return { xy: [p.v[0], p.v[1]], perm };
      p = rev[g].transform(p);
      perm = useOrbit ? composePerms(perms[g], perm) : composePerms(perm, perms[g]);
    }
    return null;
  };
  const imageOf = (trans, xy) => {
    const v = new ITransform(trans.slice()).transform(iPoint([xy[0], xy[1], 0, 0])).v;
    return [v[0], v[1]];
  };
  // a point and its image under a side of the source group fold to one point (two near
  // a side may not: left out) and the image's first step is back across that side.
  // How many points agree with that, and how many do not
  const relate = (group, perms, source, sourcePerms, useOrbit, points) => {
    let good = 0, bad = 0;
    for (const xy of points) {
      const a = fold(group, perms, xy, useOrbit);
      if (!a) continue;
      source.getTransforms().forEach((t, k) => {
        const b = fold(group, perms, imageOf(t, xy), useOrbit);
        if (!b || Math.hypot(a.xy[0] - b.xy[0], a.xy[1] - b.xy[1]) > 1e-6) return;
        const want = useOrbit ? composePerms(a.perm, sourcePerms[k]) : composePerms(sourcePerms[k], a.perm);
        if (same(want, b.perm)) good++; else bad++;
      });
    }
    return { good, bad };
  };
  // points around the base, on a sunflower
  const pointsAround = (base, r, n) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = 2.399963*i, q = r*Math.sqrt((i + 0.5)/n);
      out.push([base.v[0] + q*Math.cos(a), base.v[1] + q*Math.sin(a)]);
    }
    return out;
  };
  // the coset tables of subgroups of a presentation, as permutations of the sides: a
  // side that is no generator is the inverse of its partner (KLMN's C, the half turn c)
  const tablesOf = (group, gens, relators, maxIndex, count = 3) => {
    const { inverse } = wordAlphabet(group);
    const list = gens.split(' ');
    return subgroupsData({ name: 'test', gens, relators, maxIndex, generators: 'none' }).subgroups
      .filter(t => t.index > 2).slice(-count).map(t => {
        const perms = strToPermutations(t.invcos);
        return group.getGenNames().map(x => {
          const k = list.indexOf(x);
          if (k >= 0) return perms[k];
          const partner = list.indexOf(inverse[x]);
          return invertPerm(perms[partner >= 0 ? partner : list.indexOf(x.toLowerCase())]);
        });
      });
  };

  const wp = new Group_WP({ type: '632', a: 0.5 });
  const g632 = wp.getGroup();
  const pres632 = groupPresentation(g632);
  // Group_KLM logs as it builds its group
  const log = console.log;
  console.log = () => {};
  const klm = new Group_KLM(); klm.setParamsMap({ s: false, K: 2, L: 3, M: 7, hasR: false });
  const g237 = klm.getGroup();
  console.log = log;
  const klmn = new Group_KLMN(); klmn.setParamsMap({ s: false });
  // with M = 2 the sides C and c are one half turn, with M = 3 inverses of order 3
  const klmn3 = new Group_KLMN(); klmn3.setParamsMap({ s: false, K: 3, L: 2, M: 3, N: 2 });
  const g22 = new Group_22222();
  g22.setParamsMap({ R1: 0.2, R2: 0.2, R3: 0.2, A2: 48.6, A3: 0, A4: 0, T0: 0.0017, T1: 0.02, uhp: true });
  const cases = [
    { name: '632', group: g632, base: dirichletBase({ baseX: 0.11, baseY: 0.043 }), r: 0.4, sourceFolds: true,
      tables: tablesOf(g632, pres632.gens, pres632.relators, 6) },
    // the 7 colours of the symdraw preset symdraw-237-seven-colors-2
    { name: '237', group: g237, base: dirichletBase({ baseX: 0.07, baseY: 0.11 }), r: 0.2, sourceFolds: true,
      tables: [strToPermutations('abdcegf cabfdeg abdcegf bcaefdg')] },
    { name: 'KLMN', group: klmn.getGroup(), base: dirichletBase({ baseX: 0.13, baseY: 0.77 }), r: 0.2, sourceFolds: true,
      tables: tablesOf(klmn.getGroup(), 'a b c', 'b^3, c^2, (a*c)^2, (a*B)^2', 5) },
    { name: 'KLMN M3', group: klmn3.getGroup(), base: dirichletBase({ baseX: 0.05, baseY: 0.6 }), r: 0.1, sourceFolds: true,
      tables: tablesOf(klmn3.getGroup(), 'a b c', 'b^3, c^3, (a*B)^2, (a*C)^2', 6) },
    // its hexagon is no domain of the group
    { name: 'bent 22222', group: g22.getGroup(), base: dirichletBase({ baseX: 0.3145057598279523, baseY: 1.6222983665393242 }), r: 0.25, sourceFolds: false,
      tables: tablesOf(g22.getGroup(), 'a b c d', 'a^2, d^2, (a*b)^2, (b*C)^2, (c*d)^2', 5) },
  ];
  for (const c of cases) {
    const { group, base } = c;
    const res = selectDirichletSides(group, { base, depth: 2, minScale: 0.01, maxIterations: 200 });
    const dg = makeDirichletGroup(group, { base, words: res.sides.map(s => s.word) });
    const longest = Math.max(...dg.dirichletWords.map(w => w.length));
    check(res.unpaired === 0 && res.ungenerated === 0, `${c.name}: a domain of the group, ${res.words.length} sides`);
    check(c.tables.length > 0, `${c.name}: subgroups to colour by`);
    console.log(`   ${c.name}: ${res.words.length} sides, words of up to ${longest} letters, ${c.tables.length} tables of ${c.tables.map(t => t[0].length).join(' ')} colours`);
    const points = pointsAround(base, c.r, 40);
    const letters = dg.getGenNames().concat(dg.getGenNames().map(x => x.toUpperCase()));
    let wrong = 0, wrongInverse = 0;
    for (const perms of c.tables) {
      check(perms.length === group.getFundDomain().length, `${c.name}: one permutation per side`);
      check(sidePermutations(group, perms, false) === perms, `${c.name}: a group of its own keeps the permutations`);
      for (const useOrbit of [false, true]) {
        const label = `${c.name} ${perms[0].length} colours ${useOrbit ? 'by orbits' : 'by cosets'}`;
        if (c.sourceFolds) {
          const own = relate(group, perms, group, perms, useOrbit, points);
          check(own.good > 40 && own.bad === 0, `${label}: the group's own domain: ${own.good} agree, ${own.bad} not`);
        }
        const mapped = sidePermutations(dg, perms, useOrbit);
        const inv = mapped.map(invertPerm);
        check(mapped.length === dg.getFundDomain().length, `${label}: one permutation per new side`);
        const r = relate(dg, mapped, group, perms, useOrbit, points);
        check(r.good > 40 && r.bad === 0, `${label}: ${r.good} agree, ${r.bad} not`);
        // the permutation of a word is the one of its transform, read in either group's letters
        for (let i = 0; i < 12; i++) {
          let word = '';
          for (let k = 0; k < 1 + i % 4; k++) word += letters[(7*i + 11*k + i*k) % letters.length];
          const image = imageOf(dg.word2trans(word), [base.v[0], base.v[1]]);
          const end = fold(dg, mapped, image, useOrbit);
          const perm = wordToPerm(word, mapped, inv, useOrbit, dg.getGenNames());
          if (end) check(same(end.perm, invertPerm(perm)), `${label}: the permutation of the word ${word}`);
          const src = dirichletSourceWord(dg, word);
          const back = imageOf(group.word2trans(src), [base.v[0], base.v[1]]);
          check(same(perm, wordToPerm(src, perms, perms.map(invertPerm), useOrbit, group.getGenNames())), `${label}: the word ${word} in the old letters: the same permutation`);
          check(Math.hypot(image[0] - back[0], image[1] - back[1]) < 1e-5*(1 + Math.hypot(image[0], image[1])), `${label}: the word ${word} in the old letters: the same transform`);
        }
        // the permutations as they were, on the new sides, and the inverses of the right ones
        wrong += relate(dg, dg.getGenNames().map((_, k) => perms[k % perms.length]), group, perms, useOrbit, points).bad;
        wrongInverse += relate(dg, inv, group, perms, useOrbit, points).bad;
      }
    }
    check(wrong > 0, `${c.name}: the permutations as they were do not colour the new sides`);
    check(wrongInverse > 0, `${c.name}: nor do the inverses of the right ones`);
    const copy = dg.clone();
    check(same(sidePermutations(copy, c.tables[0], false).flat(), sidePermutations(dg, c.tables[0], false).flat()), `${c.name}: a clone keeps the words of its sides`);
  }
  console.log(`   ${Date.now() - t0} ms`);

  console.log('15. the letters of a word are the names of the sides');
  const t1 = Date.now();
  // a point well inside a group's own domain
  const insidePoint = group => {
    for (let i = 0; i < 4000; i++) {
      const a = 2.399963*i, q = 1.5*Math.sqrt((i + 0.5)/4000);
      const xy = [q*Math.cos(a), q*Math.sin(a)];
      const p = iPoint([xy[0], xy[1], 0, 0]);
      if (group.getFundDomain().every(s => iDistanceU4(s, p) < -0.02)) return xy;
    }
    return null;
  };
  for (const c of cases.filter(x => x.sourceFolds)) {
    const { group } = c;
    const names = group.getGenNames();
    const point = insidePoint(group);
    check(!!point, `${c.name}: a point inside its domain`);
    const other = x => x === x.toLowerCase() ? x.toUpperCase() : x.toLowerCase();
    const letters = [...new Set(names.concat(names.map(other)))];
    const words = letters.slice();
    for (const x of letters) for (const y of letters) {
      words.push(x + y);
      for (const z of letters) words.push(x + y + z);
    }
    let good = 0, bad = 0, byCode = 0;
    for (const perms of c.tables) {
      const inv = perms.map(invertPerm);
      for (const useOrbit of [false, true]) {
        for (const word of words) {
          const end = fold(group, perms, imageOf(group.word2trans(word), point), useOrbit);
          if (!end || Math.hypot(end.xy[0] - point[0], end.xy[1] - point[1]) > 1e-6) continue;
          const want = invertPerm(end.perm);
          if (same(want, wordToPerm(word, perms, inv, useOrbit, names))) good++; else bad++;
          if (!same(want, wordToPerm(word, perms, inv, useOrbit))) byCode++;
        }
      }
    }
    console.log(`   ${c.name}, sides ${names.join(' ')}: ${good} words agree, ${bad} not; by char code ${byCode} not`);
    check(good > 200 && bad === 0, `${c.name}: the permutations of its words: ${good} agree, ${bad} not`);
    const plain = names.every((x, k) => x.charCodeAt(0) === 97 + k);
    check(plain ? byCode === 0 : byCode > 0, `${c.name}: letters by their char code: ${byCode} not, ${plain ? 'the same reading' : 'another reading'}`);
  }
  console.log(`   ${Date.now() - t1} ms`);
}

// ---- 16. the check of the sides ------------------------------------------------------------

console.log('16. the check of the sides');
{
  const t1 = Date.now();
  const opt = { depth: 2, minScale: 0.01, maxIterations: 200 };
  const find = (group, base, seeds = []) => selectDirichletSides(group, { ...opt, base, seeds });
  const checked = (group, base, words) => checkDirichletDomain(group, makeDirichletGroup(group, { base, words }), opt);

  // the partners and a redundant side, on the cyclic group's hexagon
  const base = dirichletBase({ baseX: 0.7160210667, baseY: -0.0054142308 });
  const found = find(cycGroup, base);
  const hexagon = checked(cycGroup, base, found.words);
  check(hexagon.ok && hexagon.unused.length === 0, 'the automatic hexagon passes');
  check(hexagon.partner.every((j, i) => j >= 0 && j !== i && hexagon.partner[j] === i), `the sides of the hexagon are paired: ${hexagon.partner}`);
  const extra = checked(cycGroup, base, found.words.concat(['aaaaaaaaaaa']));
  check(extra.ok && extra.unused.length === 1 && extra.unused[0] === 6, `a redundant side passes and is unused: ${extra.ok}, ${extra.unused}`);
  const missing = checked(cycGroup, base, found.words.slice(0, 5));
  check(!missing.ok && missing.unpaired > 0, 'a side left out shows');

  // moves of the base: the check against a search at the new base
  const groups = [
    ['632', new Group_WP({ type: '632', a: 0.5 }).getGroup(), [0.1, 0.07], 0.15],
    ['klm', (() => { const m = new Group_KLM(); m.setParamsMap({ s: false, K: 2, L: 3, M: 7, hasR: false }); return m.getGroup(); })(), [0.05, 0.1], 0.1],
    ['22222', (() => { const m = new Group_22222(); m.setParamsMap({ R1: 0.2, R2: 0.2, R3: 1.1, A2: 47.15, A3: 0, A4: 0, T0: 0, T1: 0, uhp: true }); return m.getGroup(); })(), [0.2, 1], 0.2],
    ['grandma', new Group_Grandma().getGroup(), [0.1, 0.3], 0.1],
  ];
  const place = s => `${s.point.v[0].toFixed(4)},${s.point.v[1].toFixed(4)}`;
  const log = console.warn;
  console.warn = () => {};      // the searches of bases near the limit set say so
  for (const [name, group, c, step] of groups) {
    let same = 0, changed = 0, wrong = 0;
    for (let k = 0; k < 40; k++) {
      const b0 = dirichletBase({ baseX: c[0] + step*(2*rnd() - 1), baseY: c[1] + step*(2*rnd() - 1) });
      const r0 = find(group, b0);
      if (r0.timedOut || r0.unpaired || r0.ungenerated || r0.nearIdentity) continue;
      const d = step*Math.pow(10, -2*rnd());
      const b1 = dirichletBase({ baseX: b0.v[0] + d*(2*rnd() - 1), baseY: b0.v[1] + d*(2*rnd() - 1) });
      const verdict = checked(group, b1, r0.words);
      const r1 = find(group, b1, r0.words);
      if (r1.nearIdentity) continue;
      const old = r0.words.map(w => dirichletSide(group, b1, w)).filter(Boolean);
      const oldKeys = dirichletCell(old.map(s => s.side)).map(e => place(old[e.index])).sort().join(';');
      const newKeys = r1.sides.filter(s => s.arcs.length).map(place).sort().join(';');
      const stays = oldKeys === newKeys;
      if (stays) same++; else changed++;
      if (stays !== verdict.ok) wrong++;
    }
    console.log(`   ${name}: ${same} moves keep the sides, ${changed} change them, ${wrong} judged wrongly`);
    check(wrong === 0 && same > 5 && changed > 0, `${name}: the check agrees with the search: ${wrong} wrong of ${same + changed}`);
  }
  console.warn = log;

  // a bite in the middle of an arc: the arcs still pair up, only a product of the sides shows it
  const grandma = new Group_Grandma().getGroup();
  const bitten = checked(grandma, dirichletBase({ baseX: 0.1792, baseY: 0.3764 }), parseWords('g h e f a b hf eg bhf ega'));
  check(!bitten.ok && bitten.cutting > 0 && bitten.unpaired === 0 && bitten.mismatched === 0 && bitten.stray === 0,
    `the bite shows by the products alone: cutting ${bitten.cutting}, unpaired ${bitten.unpaired}, mismatched ${bitten.mismatched}, stray ${bitten.stray}`);

  // the arcs of a side: the middle of an arc and the far side of its circle, also past the angle PI
  const dg = makeDirichletGroup(cycGroup, { base, words: found.words });
  const fd = dg.getFundDomain();
  let onArc = 0, offArc = 0;
  for (const e of hexagon.cell) {
    for (const arc of e.arcs) {
      const a = [arc[0] + 0.5*(arc[1] - arc[0])];
      const mid = sideArcPoint(fd[e.index], arc, 0.5);
      if (sideArcContains(fd[e.index], e.arcs, mid)) onArc++;
      const v = fd[e.index].v, r = Math.abs(v[3]);
      const far = [v[0] + r*Math.cos(a[0] + Math.PI), v[1] + r*Math.sin(a[0] + Math.PI)];
      if (fd[e.index].type === SPLANE_SPHERE && arc[1] - arc[0] < Math.PI && !sideArcContains(fd[e.index], e.arcs, far)) offArc++;
    }
  }
  check(onArc === hexagon.cell.length && offArc === hexagon.cell.length, `the arcs of the hexagon: ${onArc} middles on them, ${offArc} opposite points off them`);
  check(sideArcContains(fd[0], [[3, 3.5]], [fd[0].v[0] + Math.abs(fd[0].v[3])*Math.cos(3.3), fd[0].v[1] + Math.abs(fd[0].v[3])*Math.sin(3.3)]), 'an arc past the angle PI');
  console.log(`   ${Date.now() - t1} ms`);
}

// ---- 17. sides that are nearly lines -------------------------------------------------------

console.log('17. sides that are nearly lines');
{
  const t1 = Date.now();
  const log = console.log;
  console.log = () => {};
  const klm = new Group_KLM(); klm.setParamsMap({ s: false, K: 2, L: 3, M: 7, hasR: false });
  const g237 = klm.getGroup();
  console.log = log;
  const opt = { depth: 2, minScale: 0.01, maxIterations: 200 };
  const words = parseWords('b d ab da dab');
  const at = x => dirichletBase({ baseX: x, baseY: 0.06320127210954384 });
  const tryCheck = (base, ws) => {
    try {
      return checkDirichletDomain(g237, makeDirichletGroup(g237, { base, words: ws }), opt);
    } catch (e) {
      return { ok: false, error: e.message };
    }
  };

  // the document's base and words: side d is a circle of radius 7e3
  const base = at(0.1049305927);
  const dg = makeDirichletGroup(g237, { base, words });
  const d = dg.getFundDomain()[1];
  check(d.type === SPLANE_SPHERE && Math.abs(d.v[3]) > 5e3, `side d is nearly a line: radius ${d.v[3].toFixed(0)}`);
  const doc = tryCheck(base, words);
  check(!doc.error, `the check runs: ${doc.error}`);
  check(doc.ok && doc.cell.length === 5 && doc.partner.join() === '1,0,3,2,4', `the document's words pass: ok ${doc.ok}, ${doc.cell?.length} sides, partners ${doc.partner}`);

  // a far point of d's arc and its image under the pairing: a point, where the H4 vector says
  const far = dirichletCell(dg.getFundDomain()).find(e => e.index === 1).arcs
    .map(arc => sideArcPoint(d, arc, 0.98)).reduce((a, b) => Math.hypot(...a) > Math.hypot(...b) ? a : b);
  const pairing = dg.getReverseITransforms()[1];
  const q = pairing.transform(pnt(far));
  const v = iTransformH4(dg.getReverseTransforms()[1], U4toH4(pnt(far)));
  const qx = v[0] / (v[4] - v[3]), qy = v[1] / (v[4] - v[3]);
  check(Math.hypot(...far) > 1e3 && q.type === iPoint([0, 0, 0, 0]).type && Math.hypot(q.v[0] - qx, q.v[1] - qy) < 1e-9 * (1 + Math.hypot(qx, qy)),
    `the image of the point ${far.map(x => x.toFixed(0))} is a point: type ${q.type} at ${q.v.slice(0, 2).map(x => x.toFixed(6))}`);
  check(iTransformU4(dg.getReverseTransforms()[1], pnt(far)).type === q.type, 'iTransformU4 gives a point too');

  // the base where the bisectors of d and da pass through the centre, approached from both
  // sides: the arc of dab shrinks to nothing there, a takes its place beyond
  const f = x => dirichletSide(g237, at(x), 'd').scale - 1;
  let lo = 0.1, hi = 0.11;
  for (let k = 0; k < 100; k++) { const m = (lo + hi) / 2; if (f(m) < 0) lo = m; else hi = m; }
  const x0 = (lo + hi) / 2;
  const warn = console.warn;
  console.warn = () => {};
  const found = [];
  for (const dx of [1e-3, 1e-5, 1e-7, -1e-7, -1e-5, -1e-3]) {
    let r = null, c = null, error = '';
    try {
      r = selectDirichletSides(g237, { ...opt, base: at(x0 + dx) });
      c = tryCheck(at(x0 + dx), r.words);
      error = c.error || '';
    } catch (e) {
      error = e.message;
    }
    found.push({ dx, words: r ? r.words.slice().sort().join(' ') : '', ok: !!(c && c.ok), error });
  }
  console.warn = warn;
  const threw = found.filter(s => s.error);
  check(threw.length === 0, `auto select and the check run near the centre: ${threw.map(s => `${s.dx}: ${s.error}`).join('; ')}`);
  check(found.every(s => s.ok), `the sides pass: ${found.filter(s => !s.ok).map(s => `${s.dx}: ${s.words}`).join('; ')}`);
  const plus = found.filter(s => s.dx > 0), minus = found.filter(s => s.dx < 0);
  check(plus.every(s => s.words === 'ab b d da dab') && minus.every(s => s.words === 'a ab b d da'),
    `dab on one side, a on the other: ${found.map(s => `${s.dx}: ${s.words}`).join('; ')}`);
  // the document's words are not the domain beyond the centre
  check(!tryCheck(at(x0 - 1e-5), words).ok, 'the document\'s words do not close up beyond the centre');
  console.log(`   ${Date.now() - t1} ms`);
}

// ---- 18. the Dirichlet group of a Euclidean group is Euclidean ----------------------------

console.log('18. Euclidean Dirichlet groups');
{
  const t1 = Date.now();
  const log = console.log, warn = console.warn;
  const hush = (make) => { console.log = () => {}; console.warn = () => {}; try { return make(); } finally { console.log = log; console.warn = warn; } };
  const circles = dg => dg.getReverseITransforms().reduce((n, tr) => n + tr.getRef().filter(s => s.type === SPLANE_SPHERE).length, 0);

  // the preset's group, base and words
  const g632 = hush(() => new Group_WP({ type: '632', domainShape: '6-2-3-2 kite', a: 0.5, b: 0.51, c: 0, angle_a: 0, angle_b: 90 }).getGroup());
  const base = dirichletBase({ baseX: 0.6316431741929933, baseY: 0.3344845384870488 });
  const dg = hush(() => makeDirichletGroup(g632, { base, words: parseWords('bd2 a2c bd2cd ab cd') }));
  const geom = groupGeometry(dg);
  check(dg.getReverseITransforms().length === 5 && circles(dg) === 0 && geom.kind === 'euclidean',
    `par_632-3-colors-2: ${dg.getReverseITransforms().length} pairings, ${circles(dg)} circles, ${geom.kind}`);

  // the groups with turns of order 3, 4 and 6, the sides found automatically
  const bases = [[0.31, 0.23], [0.63, 0.33], [-0.2, 0.41], [0.05, -0.37]];
  const wrong = [];
  for (const type of ['333', '442', '632', '3*3', '*333', '4*2', '*442', '*632']) {
    const group = hush(() => new Group_WP({ type }).getGroup());
    for (const b of bases) {
      const r = hush(() => {
        const base = dirichletBase({ baseX: b[0], baseY: b[1] });
        const res = selectDirichletSides(group, { base, depth: 2, maxIterations: 1000 });
        const dg = makeDirichletGroup(group, { base, words: res.words });
        return { kind: groupGeometry(dg).kind, circles: circles(dg) };
      });
      if (r.kind !== 'euclidean' || r.circles) wrong.push(`${type} at ${b}: ${r.kind}, ${r.circles} circles`);
    }
  }
  check(wrong.length === 0, `the wallpaper groups with turns: ${wrong.join('; ')}`);
  console.log(`   ${Date.now() - t1} ms`);
}

console.log(failures ? `\n${failures} FAILURES` : '\nall passed');
process.exit(failures ? 1 : 0);
