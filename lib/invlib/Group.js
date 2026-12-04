
import {
  isDefined,
  getParam, 
  GroupUtils,
  iPoint, 
  objectToString,
  ITransform,
  U4, 
} from './modules.js';


const DEBUG = false;

const DEFAULT_POINT = iPoint([0,1, 0.2, 0.3, 0.01]);

const MYNAME = 'Group';

export class Group {
  
  // this.fundDomain - array of splanes bounding fundamental domain 
  // this.revTransforms  - array of reverse transforms which map tiles of the first crown into fundamental domain 
  // this.transforms - array or direct tranforms which maps FD into first crown 
  
  constructor(arg){
    
    if(isDefined(arg.s)){
      this.fundDomain = arg.s;
      
      if(DEBUG)console.log('%s constructor arg.s: ', MYNAME, objectToString(this.fundDomain))       
    }
    
    //
    //  Walls of the fundamental domain, one entry per side, each entry an array
    //  of splanes: [0] is the wall itself, the rest (if any) are bounds which
    //  mark where along that wall this side actually runs.  A side is crossed
    //  only where the point is outside the wall AND on the positive side of
    //  every bound - see toFundDomain().  Several sides may share one and the
    //  same wall splane, distinguished only by their bounds and paired by
    //  different transforms; without the bounds they are indistinguishable and
    //  the first of them swallows all the others.  Optional: with no walls
    //  given, every side is its own unbounded wall, which is what all the
    //  convex (wallpaper, spherical) groups want.
    //
    if(isDefined(arg.walls)){
      this.fundDomainWalls = arg.walls;
      if(!isDefined(this.fundDomain)) this.fundDomain = arg.walls.map(w => w[0]);
    }
    
    if(arg.genNames){
        this.genNames = arg.genNames;
    } else if(this.fundDomain) {
        // default generators names are a,b,c,d,...
        this.genNames = this.fundDomain.map((_, i) => String.fromCharCode('a'.charCodeAt(0) + i));
    }
    
    if(isDefined(arg.t)){
      // old style group initialization - gives the reverse mappings       
      this.revTransforms = arg.t;
      // direct transforms are inverse 
      this.transforms = GroupUtils.makeInverseTransforms(this.revTransforms);      
      //this.itransforms = GroupUtils.makeInverseTransforms(this.revITransforms); 
      
    }
    
    this.init();
    
  }
  
  //
  //  initialize incomplete data members 
  //
  init(){
    
    if(DEBUG)console.log(`${MYNAME},init()`);
    if(!isDefined(this.transforms)){
      //
      // reflection group, create default transforms 
      //
      this.revTransforms = GroupUtils.makeReflections(this.fundDomain);
      this.transforms = this.revTransforms;
    }
    
    let names = this.getGenNames();
    
    if(false) names.forEach((n, i) => console.log('gen['+i+']='+n));      
         
    // give name to each side 
    let fd = this.fundDomain;
    let trans = this.transforms;
    let rtrans = this.revTransforms;
    let tmap = {};
    this.genMap = tmap;
    
    if(DEBUG)console.log(`${MYNAME} trans:`, trans);
    if(DEBUG)console.log(`${MYNAME} rtrans:`, rtrans);
    if(DEBUG)console.log(`${MYNAME} names:`, names);
    
    for(var i = 0; i < fd.length; i++){
      let word = names[i];
      let tran = trans[i];
      let rtran = rtrans[i];      
      if(DEBUG)console.log('word:', word);
      if(DEBUG)console.log(`tran.word:${tran.word},`, tran);
      if(DEBUG)console.log(`rtran:${rtran.word},`, rtran);
      if(!isDefined(tran.word))tran.word = word; 
      if(!isDefined(rtran.word))rtran.word = GroupUtils.getInverseWord(word); 
      tmap[tran.word]  = tran;
      tmap[rtran.word]  = rtran;     
    }
    
    this.revITransforms = GroupUtils.trans2itrans(rtrans);
    
    if(DEBUG)console.log(`${MYNAME} this.revTransforms:`, this.revTransforms);
    if(DEBUG)console.log(`${MYNAME} this.transforms:`, this.transforms);
    
    
  } // init()
  
    //
    //  return count of group generators ( == length of the fundamental domain) 
    //
    getGeneratorsCount(){
       return this.fundDomain.length;
    }

 
  /**
    return the sides of the fundamental domain 
  */
  getFundDomain(){
    if(DEBUG)console.log(this.constructor.name + '.getFundDomain():' + objectToString(this.fundDomain));
    return this.fundDomain;
    
  }
  
  /**
    return transforms which maps domain -> cells
  */
  getTransforms(){
    
    return this.transforms;
    
  }
   
  /**
    return transforms which maps abjacent cell into domain 
  */
  getReverseTransforms(){
    
    return this.revTransforms;
    
  }

  /**
    return reverse transforms
    
  */
  getReverseITransforms(){
    
    return this.revITransforms;
    
  }
    
  /**
    return names of group generators 
  */
  getGenNames(){
    
    if(isDefined(this.genNames)) {
      return this.genNames;
    }
    this.genNames = GroupUtils.makeCanonicalGenNames(this);
    return this.genNames;
  }
  
  /**
    return transform corresponding to the given word in generators 
  */
  word2trans(word){
     return GroupUtils.word2trans(this.genMap, word);
  }
  
  /**
      make reverse transforms of the group 
      reverse transforms transform adjacent cells into fundamental domain
      params = {
        maxWordCount:1, 
        maxCount: 100,
        basePoint: iPoint([0.1, 0.2, 0.3, 0.1]),  point to use as test for unique transforms 
        tester: new DefaultTransformTester()
      }
      return ITransform[] 
    
  */
  makeReverseTransforms(params){
    
    return GroupUtils.makeTransforms(this.getReverseTransforms(), params);
    
  }
  
  
  /**
    maps point into Fundamental Domain using sequence or reverse pairing transforms 
    param.pnt iPoint to map, default iPoint([0.1, 0.2, 0.3, 0]) 
    param.maxIterations - maximal number or iteraitons to use, default 20
  */
  toFundDomain(params){
    
    let pnt = getParam(params.pnt, DEFAULT_POINT);
    const maxIterations = getParam(params.maxIterations, 20);
    
    
    const trs = getParam(params.pairingTransforms, this.getReverseITransforms());
    const fd = getParam(params.fundDomain, this.getFundDomain());
    // bounded walls, if this group has any; walls[i][0] is fd[i] (a domain given in
    // params has no walls of this group: only the walls given with it)
    const walls = isDefined(params.fundDomain) ? params.fundDomainWalls : getParam(params.fundDomainWalls, this.fundDomainWalls);
    
    
    // start with identity 
    let totalTrans = new ITransform();
    //console.log('totalTrans:' + objectToString(totalTrans));
    let inDomain = false;
    
    for(let k = 0;  k < maxIterations; k++){
      
      let found = false;
      for(let i = 0; i < fd.length; i++){
          //console.log('fd[i]:', fd[i], ' pnt:', pnt );
          if(U4.sigDistanceSP(fd[i], pnt) > 0 && Group.withinWallBounds(walls && walls[i], pnt)) {
            // point is outside of that side 
            let tr = trs[i];
            pnt = tr.transform(pnt);
            totalTrans.concat(tr);
            found = true;
            break;
          }
      }
      if(!found){
        // no wrong sides were found, we are in the fundamental domain now
        inDomain = true;
        break;
      }
    } // for(let k = 0;  k < maxIterations; k++){
    
    //console.log('Group.toFundDomain(params) found word: ', totalTrans.getWord());
  return {
          inDomain:inDomain, 
          transform:totalTrans,
          pnt:pnt,
          word: totalTrans.getWord(),
          };    
  } // toFundDomain()
  
  
  /**
    apply given ITransform to the group fund domain and generators 
  */
  applyTransform(trans){
    
    let fd = this.fundDomain;
    //if(DEBUG) console.log('Group.applyTransform(), trans: ', trans);
    
    for(let i = 0; i < fd.length; i++){
      fd[i] = trans.transform(fd[i]);
    }
    
    // the bounds of the walls move with them
    let walls = this.fundDomainWalls;
    if(walls){
      for(let i = 0; i < walls.length; i++){
        walls[i] = [fd[i]].concat(walls[i].slice(1).map(b => trans.transform(b)));
      }
    }
    
    let revitr = this.revITransforms;
    
    for(let i = 0; i < revitr.length; i++){
      // transform the transformation 
      revitr[i].applyTransform(trans);
      
      // refresh local copies 
      this.revTransforms[i] = revitr[i].ref;
      this.transforms[i] =   GroupUtils.makeInverseTransform(revitr[i].ref.slice());
    }
    // a Dirichlet domain's group it was made from goes along (its own copy: clone)
    if(this.dirichletSource) this.dirichletSource.applyTransform(trans);
    // and its base, a point of the domain (see clone)
    if(this.dirichletBase) this.dirichletBase = trans.transform(this.dirichletBase);
    // and so does the absolute of the maker's model (see clone)
    if(this.absolute) this.absolute = trans.transform(this.absolute);
    // and the wallpaper frame mapping canonical wallpaper coordinates into this group
    if(this.wallpaper && this.wallpaper.frame){
      this.wallpaper.frame = this.wallpaper.frame.clone().concat(trans);
      this.wallpaper.frame.doFactorization();
    }
    // to fix missing trans.word 
    this.init();
    
  }
  
  /**
    the walls of the fundamental domain, one array of splanes per side, or
    undefined for a group whose sides are unbounded walls
  */
  getFundDomainWalls(){
    return this.fundDomainWalls;
  }
  
  /**
    true if pnt lies within the bounds of the given wall - that is, on the
    positive side of every bound splane after the wall itself.  A missing or
    single-splane wall is unbounded, so everything is within it.
  */
  static withinWallBounds(wall, pnt){
    if(!wall) return true;
    for(let j = 1; j < wall.length; j++){
      if(U4.sigDistanceSP(wall[j], pnt) <= 0) return false;
    }
    return true;
  }
  
  /**
    return deep clone of the group and it's transforms 
  */
  clone(){
      
    //if(DEBUG)console.log('Group.clone()'); 
    
    // clone fd 
    let fd = (this.fundDomain);
    let clonedFD = [];
    //console.log('  fd:', fd);       
    for(let i = 0; i < fd.length; i++){ 
      let clonedSide = fd[i].clone();
      clonedFD.push(clonedSide);
    }
    
    //if(DEBUG)console.log('  clonedFD: ', clonedFD); 

    // clone inv transforms
    let trs = (this.revTransforms);
    let ctrs = [];
   
    for(let i = 0; i < trs.length; i++){
      let tr = trs[i];
      let ctr = [];
      ctrs[i] = ctr;
      for(let j = 0; j < tr.length; j++){
        ctr[j] = tr[j].clone();
      }
    }
    let names = this.genNames;
    let cnames = [];
    for(let i = 0;i < names.length; i++){
      cnames[i] = names[i];
    }
    // the bounds of the walls (an orbifold's sides sharing one wall), if any: clonedFD
    // supplies the wall itself
    let clonedWalls;
    if(this.fundDomainWalls){
      clonedWalls = this.fundDomainWalls.map((wall, i) =>
        [clonedFD[i]].concat(wall.slice(1).map(b => b.clone())));
    }
    let copy = new Group({s:clonedFD, t: ctrs, genNames: cnames, walls: clonedWalls});
    // a Dirichlet domain (lib/grouplib/DirichletDomain.js) keeps the words of its sides
    if(this.dirichletWords){
      copy.dirichletWords = this.dirichletWords;
      copy.dirichletSideNames = this.dirichletSideNames;
      if(this.dirichletSource) copy.dirichletSource = this.dirichletSource.clone();
      // the base, a point on the plane: the domain's sides bound a polygon in every
      // component the group tiles, and the Dirichlet domain is the one that holds the
      // base (lib/drawlib/Tiles.js: tileFromDomain)
      if(this.dirichletBase) copy.dirichletBase = this.dirichletBase.clone();
    }
    // the absolute of the model the group's maker built its domain in, a splane with
    // the domain on its inside (lib/grouplib/group_utils.js: modelAbsolute). A maker
    // that bends its group sets it: the sides of a bent group fit no model, and they
    // bound a polygon on each side of the absolute, of which the one inside is the
    // maker's domain (lib/grouplib/GeneratorElements.js: modelPoints)
    if(this.absolute) copy.absolute = this.absolute.clone();
    if(this.wallpaper){
      copy.wallpaper = Object.assign({}, this.wallpaper, {
        frame: this.wallpaper.frame ? this.wallpaper.frame.clone() : ITransform.getIdentity(),
      });
    }
    return copy;
    
  }
  
  
} // class Group 