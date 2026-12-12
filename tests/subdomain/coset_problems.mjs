/*
  test of cosetTableProblems (lib/grouplib/SubgroupDomain.js): coset permutations are the
  coset action of a subgroup of G only when every relator of G acts trivially on them

    node tests/subdomain/coset_problems.mjs

  1. every subgroup of the catalogue to index MAX_INDEX passes, with the presentation the
     domain gives (groupPresentation, the default) and with the one the table was made from
  2. tables with a permutation changed: those of no subgroup (sublib's findByPermutations up
     to conjugacy) break a relator, named in the problem, or are not transitive; those of a
     subgroup pass
  3. the form: the count of permutations, permutations of one size
  4. why it matters: on the group 44 of the sphere (the rotations about one axis, sides a, b
     paired: a*b = 1) the permutations 'ab ba' give a domain, but the class of the fast fold
     (fastFoldPoint) and of the fold side by side (subgroupFold) part; the subgroup 'ba ba'
     gives one class
*/

import { GroupMakerFactory, fastFoldPoint, buildFastFoldPlan } from '../../lib/grouplib/grouplib.js';
import { iWallpaperGroup } from '../../lib/grouplib/WallpaperGroups.js';
import { makeHyperbolicTriangle } from '../../lib/grouplib/Group_KLM.js';
import { Group, iPoint } from '../../lib/invlib/invlib.js';
import { groupPresentation } from '../../lib/grouplib/GroupPresentation.js';
import {
  buildSubgroupDomain,
  subgroupDomainTable,
  subgroupFold,
  cosetTableProblems,
  parseCosetPerms,
} from '../../lib/grouplib/SubgroupDomain.js';
import { subgroupsData, findByPermutations } from '../../lib/sublib/src/sublib.js';

const MAX_INDEX = 4;

let failures = 0;
function check(ok, msg){ if(!ok){ failures++; console.log('  FAIL:', msg); } return ok; }

let seed = 20261212;
function rnd(){ seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed/4294967296; }

const quiet = (fn) => { const log = console.log; console.log = () => {}; try { return fn(); } finally { console.log = log; } };
const letters = perm => perm.map(v => String.fromCharCode(97 + v)).join('');

// ---- the groups ----------------------------------------------------------------

const CASES = [];
for(const name of ['632', '442', '*442', '2222', '333', '*333', '22x', 'xx', '**', '4*2'])
  CASES.push({ label: name, group: new Group(iWallpaperGroup({ name, a: 0.5, b: 0.6, c: 0.05 })) });
{
  const s = makeHyperbolicTriangle(Math.PI/2, Math.PI/3, Math.PI/7);
  CASES.push({ label: '*237', group: new Group({ s, t: s.map(sp => [sp]) }) });
}
const gmf = quiet(() => GroupMakerFactory());
function makerGroup(name, values){
  return quiet(() => {
    const maker = gmf.getObject(name);
    const params = maker.getParams();
    for(const [k, v] of Object.entries(values)) params[k].setValue(v);
    const g = maker.getGroup();
    return (g instanceof Group) ? g : new Group(g);
  });
}
CASES.push({ label: 'spherical 44', group: makerGroup('Spherical', { type: 'nn', n: 4 }) });
CASES.push({ label: 'spherical *432', group: makerGroup('Spherical', { type: '*432' }) });
CASES.push({ label: 'frieze', group: makerGroup('Frieze', {}) });

// ---- 1 and 2: the catalogue passes, changed tables break a relator ------------

let subgroups = 0, valid = 0, broken = 0, brokenNamed = 0;
for(const c of CASES){
  const pres = groupPresentation(c.group);
  const data = subgroupsData({ name: c.label, gens: pres.gens, relators: pres.relators, maxIndex: MAX_INDEX });
  const subs = data.subgroups;
  check(subs.length > 0, `${c.label}: no subgroups`);
  for(const sub of subs){
    subgroups++;
    const p1 = cosetTableProblems({ group: c.group, cosets: sub.cosets });
    const p2 = cosetTableProblems({ group: c.group, cosets: sub.cosets, presentation: pres });
    check(p1.length === 0 && p2.length === 0, `${c.label} ${sub.subgroup} '${sub.cosets}': ${p1.concat(p2).join('; ')}`);

    // change one permutation: swap two of its values
    if(sub.index < 2) continue;
    const perms = parseCosetPerms(sub.cosets);
    const k = Math.floor(rnd()*perms.length);
    const i = Math.floor(rnd()*sub.index);
    const j = (i + 1 + Math.floor(rnd()*(sub.index - 1))) % sub.index;
    const q = perms[k].slice();
    [q[i], q[j]] = [q[j], q[i]];
    const changed = perms.map((p, m) => m === k ? q : p);
    const text = changed.map(letters).join(' ');
    // a changed table may be another subgroup's, or a conjugate's, or the cosets numbered
    // otherwise (the list has one subgroup a conjugacy class, numbered canonically): then
    // it must pass
    const isSubgroup = !!findByPermutations(data, text, { upToConjugacy: true });
    const p3 = cosetTableProblems({ group: c.group, cosets: changed });
    if(isSubgroup){
      valid++;
      check(p3.length === 0, `${c.label}: '${text}' is a subgroup's table, refused: ${p3.join('; ')}`);
      continue;
    }
    broken++;
    // a table no subgroup has: either it is not transitive (no coset table of the list
    // either) or a relator moves a coset
    if(p3.length){
      brokenNamed++;
      check(/^the relator .+ takes coset [a-z] to [a-z]$/.test(p3[0]), `${c.label}: the problem's text '${p3[0]}'`);
    } else {
      let transitive = true;
      try { buildSubgroupDomain({ group: c.group, cosets: changed }); }
      catch(e){ transitive = !/not transitive/.test(e.message); }
      check(!transitive, `${c.label} ${sub.subgroup}: '${text}' is no subgroup's table, but no relator is broken`);
    }
  }
}
console.log(`${CASES.length} groups, ${subgroups} subgroups to index ${MAX_INDEX} pass`);
console.log(`changed tables: ${valid} another subgroup's (up to conjugacy), pass; ${broken} no subgroup's: ${brokenNamed} break a relator, the others are not transitive`);
check(brokenNamed > 0.8*broken, 'most changed tables break a relator');

// ---- 3: the form -------------------------------------------------------------------

{
  const g = CASES[0].group;     // 632: three sides
  const p = cosetTableProblems({ group: g, cosets: 'ab ba' });
  check(p.length === 1 && /2 permutations for 3 generators/.test(p[0]), `count: ${p}`);
  const q = cosetTableProblems({ group: g, cosets: 'ab ba abc' });
  check(q.length === 1 && /'abc' is not a permutation of 2 cosets/.test(q[0]), `size: ${q}`);
  const r = cosetTableProblems({ group: g, cosets: 'aa ab ab' });
  check(r.length === 1 && /'aa' is not a permutation/.test(r[0]), `repeat: ${r}`);
}

// ---- 4: a broken table splits the folds ---------------------------------------------

{
  const c = CASES.find(cs => cs.label === 'spherical 44');
  const g = c.group;
  const pres = groupPresentation(g);
  check(/a\*b/.test(pres.relators), `spherical 44: the sides are paired (${pres.relators})`);
  const p = cosetTableProblems({ group: g, cosets: 'ab ba' });
  check(p.length > 0 && /a\*b/.test(p[0]), `spherical 44: 'ab ba' breaks a*b: ${p}`);
  const plan = buildFastFoldPlan(g);
  const parts = {};
  for(const cosets of ['ab ba', 'ba ba']){
    const domain = buildSubgroupDomain({ group: g, cosets });
    const next = subgroupDomainTable(domain).next;
    let differ = 0, tried = 0;
    for(let t = 0; t < 400; t++){
      const xy = [(2*rnd() - 1)*3, (2*rnd() - 1)*3];
      const fast = fastFoldPoint(g, xy, { plan, subNext: next, maxResidualSteps: 60 });
      const slow = subgroupFold({ group: g, table: { next }, pnt: iPoint([xy[0], xy[1], 0, 0]), maxIterations: 400 });
      if(!fast.inDomain || !slow.inDomain) continue;
      tried++;
      if(fast.cls !== slow.cls) differ++;
    }
    parts[cosets] = { differ, tried };
  }
  console.log(`spherical 44, the two folds' classes part on: 'ab ba' ${parts['ab ba'].differ} of ${parts['ab ba'].tried} points, 'ba ba' ${parts['ba ba'].differ} of ${parts['ba ba'].tried}`);
  check(parts['ab ba'].differ > 0, `spherical 44: 'ab ba' should part the folds`);
  check(parts['ba ba'].differ === 0 && parts['ba ba'].tried > 300, `spherical 44: 'ba ba' should not part them`);
}

console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} FAILURES`);
process.exit(failures ? 1 : 0);
