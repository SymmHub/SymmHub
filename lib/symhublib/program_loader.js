import {
   isDefined,
   isFunction, 
   Program, 
   addLineNumbersWithError,
} from './modules.js';


const DEBUG = false;

//
//   asynchronously fetch a list of text files 
//   files is array of objects 
//      {url: fileUrl, txt: fileContent}
//     
// https://developer.mozilla.org/en-US/docs/Web/API/Cache 
function fetchTextFiles(files, cbSuccess, cbFailure){
  
  function onFetchSuccess(response){
    
    if(response.ok) {
      if(DEBUG)console.log('success:', response.url);
      return response.text();
    } else {
      console.error(`failed to fetch: ${response.url}`);
      return `file ${response.url} not found`;
    }
    
  }
    
  let proms = [];
  for(const prop in files){    
  
    let file = files[prop]; 
         
    if(true){
    //if(!isDefined(file.txt)){
      
      if(DEBUG)console.log('fetching: ', file.url);
      let prom = fetch(new Request(file.url)).
                      then(onFetchSuccess).
                      then(txt => {file.txt = txt; 
                           return txt;});//.catch(onError);
      proms.push(prom);    
    }
  }
  
  Promise.all(proms).then(cbSuccess, cbFailure);
    
} // function fetchTextFiles




const fetchedFilesCache = {};
//
//
//  
//
function fetchTextFilesCached(files, cbSuccess, cbFailure){
  
  //const DEBUG = false;
  function onFetchSuccess(response){
    
    if(response.ok) {
      if(DEBUG)console.log('success:', response.url);
      return response.text();
    } else {
      if(DEBUG)console.error(`failed to fetch: ${response.url}`);
      return `file ${response.url} not found`;
    }
    
  }
    
  let proms = [];
  for(const prop in files){    
  
    let file = files[prop]; 
             
    if(DEBUG)console.log('fetching: ', file.url);
    let oldFile = fetchedFilesCache[file.url];    
    
    if(isDefined(oldFile)){
      
      let oldProm = oldFile.prom;
      oldProm.then(txt => {file.txt = txt; return txt;});
      proms.push(oldProm);   
      if(DEBUG)console.log('old file:', file.url);
    } else {
     // new file 
      if(DEBUG)console.log('new file: ', file.url);
      let prom1 = fetch(new Request(file.url));
      if(DEBUG)console.log('prom1:', prom1);
      let prom2 = prom1.then(onFetchSuccess);
      prom2.then(txt => {file.txt = txt; return txt;});//.catch(onError);
      proms.push(prom2); 
      if(DEBUG)console.log('saving to cache: ', file.url);
      fetchedFilesCache[file.url] = {prom: prom2};
    }
  }
  
  Promise.all(proms).then(cbSuccess, cbFailure);
    
} // function fetchTextFilesCached()



const MIMETYPE_TEXT = 'text/plain';
const MIMETYPE_APP = 'application/octet-stream';
//
//   different version of file fetching, uses await 
//   it is about twice as slow 
//
async function fetchTextFragments(files, onSuccess, onError){

  let errCount = 0;
  for(const prop in files){    
    let file = files[prop]; 
    if(DEBUG)console.log(`fetching "${file.url}"`); 
    let res = await fetch(file.url);
    
    if(res.status == 200){     
      const contentType = res.headers.get('Content-Type');
      if( (MIMETYPE_TEXT == contentType ||  MIMETYPE_APP == contentType)) {
        file.txt = (await res.text());
      } else {
        console.error(`  error: unrecognized mimeType "${contentType}" for file "${file.url}"`);        
      }
    } else {
      console.error(`  error: ${res.status} (${res.statusText}) while reading "${file.url}"`);
      errCount++;
    }       
  }  
  if(errCount == 0){
    if(isDefined(onSuccess)) onSuccess();
  } else {
    if(isDefined(onError)) onError();    
  }
} // function fetchTextFragments 
 

// WebGL2 header 
const GL2_HEADER = 
`#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
precision highp usampler2D;
#define VS_OUT out
#define VS_IN in
#define FS_IN in\n
`;       



let glHeader = GL2_HEADER;


export function compileShaderWithDefs(gl, shaderType, source, defines = null, shaderId = null) {
  
    if(defines) source = defines + source;
    
    source = glHeader + source;

    const shader = gl.createShader(shaderType);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)){
        
        const lastError = gl.getShaderInfoLog(shader);
        let listing = addLineNumbersWithError(source, lastError);
        console.error(`Error compiling shader\n source: '${shaderId}'\n ${lastError}`);
        console.log(listing);
        return null;
        //console.trace(gl.getShaderInfoLog(shader));
        
    }
    return shader;
};


const shaderSourceCache = {};

// Per-WebGL-context compilation caches (prevents cross-context collisions and
// cleanly keys shaders/programs by preprocessor defines as well as fragment lists).
const glCaches = new WeakMap();

function getGLCache(gl) {
    let c = glCaches.get(gl);
    if (!c) {
        let khrChecked = false;
        let khrExt = null;
        c = {
            shaders:  new Map(), // shaderKey -> WebGLShader (or null on failure)
            programs: new Map(), // progKey   -> { program: Program|null, result: boolean }
            pending:  new Map(), // progKey   -> async compile job
            errors:   [],        // capped compile/link errors for diagnostics
            getKhr() {
                if (!khrChecked) {
                    khrChecked = true;
                    try {
                        khrExt = (gl && typeof gl.getExtension === 'function')
                            ? gl.getExtension('KHR_parallel_shader_compile')
                            : null;
                    } catch (_) {
                        khrExt = null;
                    }
                }
                return khrExt;
            },
        };
        glCaches.set(gl, c);
    }
    return c;
}

function nowMs() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

//
//  combine text of shaders into single txt property
//
function combineShaderFragments(shader){

    if(DEBUG)console.log('combineShaderFragments:', shader);
    let frags = shader.frags;
    if(!isDefined(shader.id)){
      let id = "[";
      for(let i = 0; i < frags.length; i++){
          if(!frags[i].url){
                initFragment(frags[i]);
          }
          id += frags[i].url;
          if(i < frags.length-1)id += ',';      
      }
      id += ']';    
      shader.id = id;
    }
    if(DEBUG)console.log('looking for shader:', shader.id);
    let oldShader = shaderSourceCache[shader.id];
    if(isDefined(oldShader)){
      if(DEBUG)console.log('old shader found:', shader.id);
      shader.id = oldShader.id;
      shader.txt = oldShader.txt;
      return;
    }
    if(DEBUG)console.log('  making new shader:', shader.id);    
    let txt = '';
    for(let k = 0; k < frags.length; k++){
      let fr = frags[k];
      if(!isDefined(fr.txt)) 
          initFragment(fr);         
      if(!isDefined(fr.txt)) {
        console.error('undefined fragment:', fr);
        txt += `// undefined fragment ${fr.url}\n`;              
      } else {
        txt += `\n`;        
        txt += `/********* fragment: '${fr.url}' *********/\n`;        
        txt += `\n`;        
        txt += fr.txt;
      }
      
    }  
    shader.txt = txt;
    shaderSourceCache[shader.id] = { id: shader.id, txt: shader.txt };
}

function prepareProgramSources(program, defines = null) {
    const effDefines = defines ?? program.defines ?? '';
    combineShaderFragments(program.vs);
    combineShaderFragments(program.fs);
    const vsKey = (effDefines ? `${effDefines}::` : '') + program.vs.id;
    const fsKey = (effDefines ? `${effDefines}::` : '') + program.fs.id;
    const progKey = vsKey + ',' + fsKey;
    if (!isDefined(program.id)) {
        program.id = progKey;
    }
    return {
        effDefines: effDefines || null,
        vsKey,
        fsKey,
        progKey,
        vsSource: glHeader + (effDefines || '') + program.vs.txt,
        fsSource: glHeader + (effDefines || '') + program.fs.txt,
    };
}

function logShaderError(gl, shader, source, shaderId) {
    const lastError = gl.getShaderInfoLog(shader);
    const listing = addLineNumbersWithError(source, lastError);
    console.error(`Error compiling shader\n source: '${shaderId}'\n ${lastError}`);
    console.log(listing);
}

//
//  Start compiling & linking a WebGL program WITHOUT blocking on COMPILE_STATUS
//  or LINK_STATUS. When KHR_parallel_shader_compile is supported by the driver,
//  shader translation and D3D11/Metal/Vulkan compilation run on background
//  worker threads while the main thread stays responsive.
//
function startProgramCompile(gl, program, defines = null) {
    const cache = getGLCache(gl);
    const prep = prepareProgramSources(program, defines);
    const { vsKey, fsKey, progKey, vsSource, fsSource } = prep;

    const cached = cache.programs.get(progKey);
    if (cached) {
        program.program = cached.program;
        program.result = cached.result;
        return { done: true, ok: cached.result, program: cached.program, cached: true };
    }

    const existingJob = cache.pending.get(progKey);
    if (existingJob) {
        existingJob.targets.add(program);
        return existingJob;
    }

    let vs = cache.shaders.get(vsKey);
    let vsOwned = false;
    if (vs === undefined) {
        vs = gl.createShader(gl.VERTEX_SHADER);
        gl.shaderSource(vs, vsSource);
        gl.compileShader(vs);
        cache.shaders.set(vsKey, vs);
        vsOwned = true;
    }

    let fs = cache.shaders.get(fsKey);
    let fsOwned = false;
    if (fs === undefined) {
        fs = gl.createShader(gl.FRAGMENT_SHADER);
        gl.shaderSource(fs, fsSource);
        gl.compileShader(fs);
        cache.shaders.set(fsKey, fs);
        fsOwned = true;
    }

    if (vs == null || fs == null) {
        const failed = { program: null, result: false };
        cache.programs.set(progKey, failed);
        program.program = null;
        program.result = false;
        return { done: true, ok: false, program: null, cached: false };
    }

    const glProgram = gl.createProgram();
    gl.attachShader(glProgram, vs);
    gl.attachShader(glProgram, fs);
    gl.linkProgram(glProgram);

    const job = {
        gl,
        cache,
        progKey,
        vsKey,
        fsKey,
        vs,
        fs,
        vsOwned,
        fsOwned,
        vsSource,
        fsSource,
        vsId: program.vs.id,
        fsId: program.fs.id,
        name: program.name || progKey,
        glProgram,
        khr: cache.getKhr(),
        targets: new Set([program]),
        startedAt: nowMs(),
        done: false,
        ok: false,
        program: null,
        cached: false,
    };
    cache.pending.set(progKey, job);
    return job;
}

function isProgramJobReady(job) {
    if (!job || job.done) return true;
    if (job.khr) {
        return !!job.gl.getProgramParameter(job.glProgram, job.khr.COMPLETION_STATUS_KHR);
    }
    return true;
}

function recordShaderError(cache, name, stage, log) {
    if (!cache || !cache.errors || cache.errors.length >= 12) return;
    const firstLine = String(log || '').split(/\r?\n/).find(l => l.trim()) || 'failed';
    cache.errors.push({ name: String(name || 'unknown'), stage, message: firstLine.slice(0, 180) });
}

function getShaderErrors(gl) {
    if (!gl) return [];
    const cache = glCaches.get(gl);
    return (cache && cache.errors) ? cache.errors.map(e => ({ ...e })) : [];
}

function finalizeProgramJob(job) {
    if (!job) return null;
    if (job.done) return job.program;

    const { gl, cache, progKey, vs, fs, glProgram } = job;
    cache.pending.delete(progKey);

    const linked = !!gl.getProgramParameter(glProgram, gl.LINK_STATUS);
    if (!linked) {
        let hadCompileErr = false;
        if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
            const log = gl.getShaderInfoLog(vs);
            logShaderError(gl, vs, job.vsSource, job.vsId);
            recordShaderError(cache, job.name, 'VS', log);
            cache.shaders.set(job.vsKey, null);
            hadCompileErr = true;
        }
        if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
            const log = gl.getShaderInfoLog(fs);
            logShaderError(gl, fs, job.fsSource, job.fsId);
            recordShaderError(cache, job.name, 'FS', log);
            cache.shaders.set(job.fsKey, null);
            hadCompileErr = true;
        }
        const infoLog = gl.getProgramInfoLog(glProgram);
        if (infoLog) console.error('WebGL program link failed:', infoLog);
        if (!hadCompileErr || infoLog) {
            recordShaderError(cache, job.name, 'LINK', infoLog || 'link failed');
        }
        gl.deleteProgram(glProgram);

        const failed = { program: null, result: false };
        cache.programs.set(progKey, failed);
        for (const t of job.targets) {
            t.program = null;
            t.result = false;
        }
        job.ok = false;
        job.program = null;
        job.done = true;
        return null;
    }

    const prog = new Program(gl, null, null, glProgram);
    const entry = { program: prog, result: true };
    cache.programs.set(progKey, entry);
    for (const t of job.targets) {
        t.vs.shader = vs;
        t.fs.shader = fs;
        t.program = prog;
        t.result = true;
    }
    job.ok = true;
    job.program = prog;
    job.done = true;
    return prog;
}

function isProgramCached(gl, program, defines = null) {
    if (!gl || !program) return false;
    const cache = getGLCache(gl);
    const { progKey } = prepareProgramSources(program, defines);
    return cache.programs.has(progKey);
}

//
//  build program from preloaded fragments (synchronous; reuses any in-flight
//  async compile job for the same program key)
//
function buildProgramCached(gl, program, defines = null){

    if(DEBUG)console.log(`buildProgramCached(${program.name})`);
    const job = startProgramCompile(gl, program, defines);
    if (!job.done) {
        finalizeProgramJob(job);
    }
    return !!program.result;

}

//
//
//
function buildProgramsCached(gl, programs, defines = null){
  
  for(const prop in programs){    
  
    let result = buildProgramCached(gl, programs[prop], defines); 
    if(! result) 
      return false;    
  }
  
  return true;
  
}

//
//
//
function initFragment(frag){
    //console.log('frag: ', frag.id, 'obj.name: ', frag.obj.name);
    if(!isDefined(frag.obj)) 
        throw new Error('undefined fragments object:\n' + JSON.stringify(frag,null,2));
    if(!isFunction(frag.obj.getName)){
        console.error('error in frag: ', frag);
        throw new Error(`undefined frag.obj.getName() frag.id:"${frag.id}" obj.name: ${frag.obj.name}`, frag);
    }
    frag.txt = frag.obj[frag.id];
    if(!isDefined(frag.txt))
        throw new Error(`fragments collection ${frag.obj.getName()} has no such fragment: ${frag.id}`);
    frag.url = frag.obj.getName() + '.' + frag.id;
    let url = frag.url;
    if(DEBUG)console.log(`fragment" "${frag.id}" (${frag.txt.length} bytes) url:${url}`);                    
        ;//console.log('fragment txt:', frag.txt);                    
}

function initFragments(fragments){
    
    if(DEBUG)console.log(`initFragments(fragments.length: ${fragments.length})`);
    let result = true;
    for(let i= 0; i < fragments.length; i++){
        initFragment(fragments[i]);
    }
    return result;
}



//
//  Generic lazy/eager GPU program registry factory.
//
//  programs   — dict of { name: programDef } — same shape as used by buildProgramsCached.
//  compileAll — if true, compile every program on the first getProgram() call;
//               if false (default), compile each program only when first requested.
//
//  Returns { getProgram(gl, name), isCompiled(gl, name), startCompile(gl, name), getProgramNames() }.
//
function programBuilder(programs, compileAll = false) {
    const LOG_COMPILE = true;
    const MYNAME = 'programBuilder';
    let mGL = null;

    function getDef(progName) {
        const pr = programs[progName];
        if (!pr) throw new Error(`programBuilder: program '${progName}' not found`);
        return pr;
    }

    function ensureCompiled(gl, pr, progName) {
        if (pr.compileFailed && pr.compileFailedGL === gl) return;
        if (isProgramCached(gl, pr)) {
            buildProgramCached(gl, pr);
            return;
        }
        const t0 = nowMs();
        if (LOG_COMPILE) console.log(`${MYNAME}.ensureCompiled(${progName}) compiling...`);
        buildProgramCached(gl, pr);
        if (!pr.program) {
            console.error(`${MYNAME} failed to compile '${progName}'`);
            pr.compileFailed = true;
            pr.compileFailedGL = gl;
        } else if (LOG_COMPILE) {
            const dt = nowMs() - t0;
            if (dt >= 50) console.log(`${MYNAME}: '${progName}' compiled in ${Math.round(dt)} ms`);
        }
    }

    function getProgram(gl, progName) {
        const pr = getDef(progName);
        if (compileAll) {
            if (mGL !== gl) {
                mGL = gl;
                for (const [name, prog] of Object.entries(programs))
                    ensureCompiled(gl, prog, name);
            }
        } else {
            ensureCompiled(gl, pr, progName);
        }
        return pr.program;
    }

    function isCompiled(gl, progName) {
        const pr = programs[progName];
        if (!pr) return true;
        if (pr.compileFailed) return true;
        return isProgramCached(gl, pr);
    }

    function startCompile(gl, progName) {
        const pr = getDef(progName);
        if (pr.compileFailed) return { done: true, ok: false, program: null, cached: true };
        return startProgramCompile(gl, pr);
    }

    function getProgramNames() {
        return Object.keys(programs);
    }

    return { getProgram, isCompiled, startCompile, getProgramNames };
}

function yieldNextFrame() {
    return new Promise((resolve) => {
        if (typeof requestAnimationFrame === 'function') {
            let done = false;
            const finish = () => { if (!done) { done = true; resolve(); } };
            requestAnimationFrame(() => setTimeout(finish, 0));
            // Safeguard when browser tab is backgrounded and rAF pauses
            setTimeout(finish, 60);
        } else {
            setTimeout(resolve, 0);
        }
    });
}

//
//  Compile a list of GPU programs asynchronously without blocking the UI thread.
//
//  specs: Array of { builder, name, label?, weight?, expectedMs? }
//    - builder: a programBuilder() instance (or SymRendererPrograms() wrapper)
//    - name:    program name in builder
//    - label:   human-readable label for progress status (optional)
//    - weight:  relative progress weight (default 1)
//    - expectedMs: soft time constant for in-flight interpolation (default 1200)
//
//  options:
//    - onProgress({ completed, total, fraction, label, elapsedMs, done })
//    - signal: optional { aborted: boolean } or AbortSignal
//
//  Uses KHR_parallel_shader_compile when available to compile all pending
//  programs concurrently on background threads while polling once per rAF.
//  Falls back to yielding a frame between sequential program compilations so
//  the progress bar remains visible and responsive on drivers without KHR.
//
async function compileProgramsAsync(gl, specs, options = {}) {
    if (!gl || !Array.isArray(specs) || specs.length === 0) {
        return { compiled: 0, total: 0, elapsedMs: 0 };
    }

    // Deduplicate and filter out already-compiled programs
    const seen = new Map(); // builder -> Set<name>
    const pending = [];
    for (const s of specs) {
        if (!s || !s.builder || !s.name) continue;
        const b = typeof s.builder.getBuilder === 'function' ? s.builder.getBuilder() : s.builder;
        if (!b || typeof b.startCompile !== 'function') continue;
        let set = seen.get(b);
        if (!set) { set = new Set(); seen.set(b, set); }
        if (set.has(s.name)) continue;
        set.add(s.name);
        if (typeof b.isCompiled === 'function' && b.isCompiled(gl, s.name)) continue;
        pending.push({
            builder: b,
            name: s.name,
            label: s.label || s.name,
            weight: (s.weight > 0) ? s.weight : 1,
            expectedMs: (s.expectedMs > 0) ? s.expectedMs : 1200,
            job: null,
            done: false,
        });
    }

    const total = pending.length;
    if (total === 0) {
        return { compiled: 0, total: 0, elapsedMs: 0 };
    }

    const onProgress = options.onProgress || null;
    const signal = options.signal || null;
    const totalWeight = pending.reduce((acc, p) => acc + p.weight, 0);
    const t0 = nowMs();
    const cache = getGLCache(gl);
    const hasParallel = !!cache.getKhr();

    const report = (completedCount, activeLabel, forceDone = false) => {
        if (!onProgress) return;
        const elapsedMs = nowMs() - t0;
        let fraction;
        if (forceDone) {
            fraction = 1;
        } else {
            let accWeight = 0;
            for (const entry of pending) {
                if (entry.done) {
                    accWeight += entry.weight;
                } else if (entry.job && !entry.job.done) {
                    const jobElapsed = Math.max(0, nowMs() - entry.job.startedAt);
                    // Smoothly approach 85% of this job's slice while GPU driver compiles
                    accWeight += entry.weight * 0.85 * (1 - Math.exp(-jobElapsed / entry.expectedMs));
                }
            }
            fraction = Math.max(0, Math.min(0.98, accWeight / totalWeight));
        }
        onProgress({
            completed: completedCount,
            total,
            fraction,
            label: activeLabel,
            elapsedMs,
            done: forceDone,
        });
    };

    if (hasParallel) {
        // Kick off all pending shader compiles/links concurrently (~1ms on main thread)
        let completed = 0;
        for (const entry of pending) {
            entry.job = entry.builder.startCompile(gl, entry.name);
            if (entry.job.done) {
                entry.done = true;
                completed++;
            }
        }
        if (completed >= total) {
            const elapsedMs = nowMs() - t0;
            report(total, '', true);
            return { compiled: total, total, elapsedMs };
        }

        report(completed, pending.find(p => !p.done)?.label || '');

        await new Promise((resolve) => {
            let timerId = null;
            let rafId = null;
            let settled = false;

            const cleanup = () => {
                if (timerId !== null) { clearTimeout(timerId); timerId = null; }
                if (rafId !== null && typeof cancelAnimationFrame === 'function') {
                    cancelAnimationFrame(rafId);
                    rafId = null;
                }
            };

            const finish = () => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve();
            };

            const tick = () => {
                if (settled) return;
                cleanup();
                if (signal && signal.aborted) {
                    finish();
                    return;
                }
                for (const entry of pending) {
                    if (entry.done) continue;
                    if (isProgramJobReady(entry.job)) {
                        const prog = finalizeProgramJob(entry.job);
                        entry.done = true;
                        completed++;
                        const dt = Math.round(nowMs() - entry.job.startedAt);
                        if (prog && dt >= 50) {
                            console.log(`programBuilder: '${entry.name}' compiled in ${dt} ms (parallel)`);
                        }
                    }
                }
                if (completed >= total) {
                    report(total, '', true);
                    finish();
                    return;
                }
                const next = pending.find(p => !p.done);
                report(completed, next ? next.label : '');
                if (typeof requestAnimationFrame === 'function') {
                    rafId = requestAnimationFrame(tick);
                }
                // Background-tab safeguard: keep polling even if rAF is throttled
                timerId = setTimeout(tick, 80);
            };

            if (typeof requestAnimationFrame === 'function') {
                rafId = requestAnimationFrame(tick);
            }
            timerId = setTimeout(tick, 50);
        });
    } else {
        // Sequential fallback without KHR_parallel_shader_compile:
        // yield before each shader so the progress UI paints between compilations.
        let completed = 0;
        for (const entry of pending) {
            if (signal && signal.aborted) break;
            report(completed, entry.label);
            await yieldNextFrame();
            if (signal && signal.aborted) break;
            const job = entry.builder.startCompile(gl, entry.name);
            entry.job = job;
            if (!job.done) {
                finalizeProgramJob(job);
            }
            entry.done = true;
            completed++;
            const dt = Math.round(nowMs() - (job.startedAt || t0));
            if (job.program && dt >= 50) {
                console.log(`programBuilder: '${entry.name}' compiled in ${dt} ms`);
            }
            report(completed, pending.find(p => !p.done)?.label || '', completed >= total);
        }
    }

    const elapsedMs = nowMs() - t0;
    return { compiled: pending.filter(p => p.done).length, total, elapsedMs };
}

export {
  initFragments,
  fetchTextFiles,
  fetchTextFilesCached,
  fetchTextFragments,
  buildProgramCached,
  buildProgramsCached,
  programBuilder,
  startProgramCompile,
  isProgramJobReady,
  finalizeProgramJob,
  isProgramCached,
  compileProgramsAsync,
  getShaderErrors,
};

