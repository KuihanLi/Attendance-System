// One owner for the service and updates. Code releases are immutable; data stays at root/data.
import fs from 'node:fs';import path from 'node:path';import {spawn,fork} from 'node:child_process';import {fileURLToPath} from 'node:url';
const root=path.resolve(process.argv[2]||path.join(path.dirname(fileURLToPath(import.meta.url)),'..'));
const home=path.join(root,'.updates');fs.mkdirSync(home,{recursive:true});
const read=(p,d={})=>fs.existsSync(p)?JSON.parse(fs.readFileSync(p,'utf8')):d;
const write=(p,x)=>{fs.writeFileSync(p+'.tmp',JSON.stringify(x,null,2));fs.renameSync(p+'.tmp',p);};
const cfg=read(path.join(root,'updater.local.json'),{repository:'https://github.com/KuihanLi/Attendance-System.git',branch:'main'});
if(!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\.git)?$/.test(cfg.repository)||!/^[-\w./]+$/.test(cfg.branch)||cfg.branch.startsWith('-'))throw Error('Invalid repository/branch');
const host=read(path.join(root,'host.local.json')),statePath=path.join(home,'state.json'),stopPath=path.join(home,'stop'),pidPath=path.join(home,'pid.json');
const log=s=>fs.appendFileSync(path.join(home,'updater.log'),new Date().toISOString()+' '+s+'\n');
const runner=path.join(path.dirname(fileURLToPath(import.meta.url)),'service-runner.mjs');
const backupScript=path.join(path.dirname(fileURLToPath(import.meta.url)),'backup-db.mjs');
const data=path.join(root,'data');fs.mkdirSync(data,{recursive:true});
let current,stopping=false,state=read(statePath,{active:root,commit:null}),lastCheck=0;
function alive(pid){try{process.kill(pid,0);return true;}catch{return false;}}
if(fs.existsSync(pidPath)&&alive(read(pidPath).pid))throw Error('Updater already running');
// Safe stale marker removal: marker only, never another process.
if(fs.existsSync(pidPath))fs.unlinkSync(pidPath);fs.writeFileSync(pidPath,JSON.stringify({pid:process.pid,started:Date.now()}),{flag:'wx'});if(fs.existsSync(stopPath))fs.unlinkSync(stopPath);
function run(exe,args,cwd=root,timeout=300000){return new Promise((resolve,reject)=>{const p=spawn(exe,args,{cwd,windowsHide:true,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'Never'},stdio:['ignore','pipe','pipe']});let out='',err='';const timer=setTimeout(()=>{p.kill();reject(Error('Command timed out: '+path.basename(exe)));},timeout);p.stdout.on('data',b=>out+=b);p.stderr.on('data',b=>err+=b);p.on('error',e=>{clearTimeout(timer);reject(e);});p.on('exit',code=>{clearTimeout(timer);code===0?resolve(out.trim()):reject(Error(path.basename(exe)+' failed '+code+': '+err.slice(-2000)));});});}
const git=(...a)=>run('git',a,root,120000);
async function stop(child){if(!child||child.exitCode!==null||child.signalCode!==null)return;await new Promise(resolve=>{const timer=setTimeout(()=>child.kill(),30000);child.once('exit',()=>{clearTimeout(timer);resolve();});if(child.connected)child.send('stop');else child.kill();});}
async function boot(release,dir,settings){
 const out=fs.openSync(path.join(home,'service.log'),'a');const child=fork(runner,[release,dir,JSON.stringify(settings)],{cwd:release,execPath:process.execPath,windowsHide:true,silent:true,stdio:['ignore',out,out,'ipc']});fs.closeSync(out);
 try{const info=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Service startup timeout')),30000);const finish=(err,value)=>{clearTimeout(timer);child.off('message',onmessage);err?reject(err):resolve(value);};const onmessage=m=>{if(m.type==='ready')finish(null,m);if(m.type==='error')finish(Error(m.error));};child.on('message',onmessage);child.once('error',e=>finish(e));child.once('exit',code=>finish(Error('Service exited '+code)));});
  for(const port of [info.port,info.adminPort]){const r=await fetch('http://127.0.0.1:'+port+'/api/status',{signal:AbortSignal.timeout(5000)});if(!r.ok||!(await r.json()).date)throw Error('Health check failed');}
  return child;
 }catch(e){await stop(child);throw e;}
}
async function activate(child){await new Promise((ok,no)=>{const timer=setTimeout(()=>no(Error('Activation timeout')),5000);const cb=m=>{if(m.type==='active'){clearTimeout(timer);child.off('message',cb);ok();}};child.on('message',cb);child.send('activate');});}
function safeRelease(p){const full=path.resolve(p);if(full!==root&&!full.startsWith(path.join(home,'releases')+path.sep))throw Error('Invalid saved release');return full;}
async function update(){
 const repo=path.join(home,'repository');
 if(!fs.existsSync(path.join(repo,'.git')))await git('clone','--no-checkout','--origin','origin',cfg.repository,repo);
 const origin=await git('-C',repo,'config','--get','remote.origin.url');if(origin!==cfg.repository)throw Error('Repository URL changed; manual review required');
 await git('-C',repo,'fetch','origin',cfg.branch);
 const commit=await git('-C',repo,'rev-parse','FETCH_HEAD');if(!/^[a-f0-9]{40,64}$/.test(commit))throw Error('Invalid revision');if(commit===state.commit)return;
 if(state.commit)await git('-C',repo,'merge-base','--is-ancestor',state.commit,commit);
 const entries=(await git('-C',repo,'ls-tree','-r','--name-only',commit)).split('\n');
 // Reject accidental data/config publication before checkout; never sync these into the host.
 if(entries.some(p=>/^(data|backups|output|tmp|node_modules|\.updates|\.runtime)(\/|$)|(^|\/)(host\.local\.json|updater\.local\.json|\.env[^/]*$)|\.sqlite(?:-|$)/i.test(p)))throw Error('Remote tree contains private/runtime paths');
 const release=path.join(home,'releases',commit);fs.mkdirSync(path.dirname(release),{recursive:true});
 if(!fs.existsSync(release))await git('-C',repo,'worktree','add','--detach',release,commit);
 if(await git('-C',release,'status','--porcelain','--untracked-files=no'))throw Error('Local release modified; refusing overwrite');
 const npm=path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
 await run(process.execPath,[npm,'ci','--no-audit','--no-fund'],release,600000);
 const validation=path.join(home,'validation',commit+'-'+Date.now());fs.mkdirSync(validation,{recursive:true});
 const database=path.join(data,'attendance.sqlite');
 if(fs.existsSync(database))await run(process.execPath,[backupScript,database,path.join(validation,'attendance.sqlite')]);
 const check=await boot(release,validation,{port:0,adminPort:0,host:'127.0.0.1',adminHost:'127.0.0.1'});await stop(check);
 if(stopping||fs.existsSync(stopPath))return;
 // Drain the old process before the final snapshot; candidate cannot accept writes until activated.
 log('Switching to '+commit);await stop(current);current=null;
 const recovery=path.join(home,'recovery',String(Date.now()));fs.mkdirSync(recovery,{recursive:true});
 const files=fs.readdirSync(data);for(const f of files)fs.cpSync(path.join(data,f),path.join(recovery,f),{recursive:true});
 const old={...state};let candidate;
 try{
  candidate=await boot(release,data,host);
  // Publish the durable selection before accepting new writes. A crash restarts this version.
  state={active:release,commit,previous:old.active,updated:new Date().toISOString()};write(statePath,state);
  current=candidate;
 }catch(e){
  await stop(candidate);log('Update failed; restoring pre-activation snapshot: '+e.message);
  // Only our SQLite files are replaced; preserve all unrelated host files.
  for(const name of ['attendance.sqlite','attendance.sqlite-wal','attendance.sqlite-shm']){const dst=path.join(data,name);if(fs.existsSync(dst))fs.renameSync(dst,path.join(recovery,'failed-'+name));if(fs.existsSync(path.join(recovery,name)))fs.copyFileSync(path.join(recovery,name),dst);}
  state=old;write(statePath,state);current=await boot(safeRelease(old.active),data,host);await activate(current);throw e;
 }
 // After activation may accept real writes: never restore an older data snapshot.
 await activate(current);log('Updated '+commit);
}
process.on('SIGINT',()=>stopping=true);process.on('SIGTERM',()=>stopping=true);
try{
 current=await boot(safeRelease(state.active),data,host);await activate(current);log('Started; hourly update enabled');
 while(!stopping&&!fs.existsSync(stopPath)){
  if(!current||current.exitCode!==null||current.signalCode!==null){log('Service exited; restarting current version');current=await boot(safeRelease(state.active),data,host);await activate(current);}
  if(Date.now()-lastCheck>=3600000){lastCheck=Date.now();try{await update();}catch(e){log('Update skipped: '+e.message);}}
  await new Promise(r=>setTimeout(r,1000));
 }
}catch(e){log('Fatal: '+e.stack);process.exitCode=1;}
finally{await stop(current);if(fs.existsSync(pidPath)&&read(pidPath).pid===process.pid)fs.unlinkSync(pidPath);log('Stopped');}
