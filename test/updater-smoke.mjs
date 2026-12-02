import fs from 'node:fs';import path from 'node:path';import {spawn,execFileSync} from 'node:child_process';import {pathToFileURL} from 'node:url';import {DatabaseSync} from 'node:sqlite';import assert from 'node:assert/strict';
fs.mkdirSync('tmp',{recursive:true});
const source=process.cwd(),base=fs.mkdtempSync(path.join(source,'tmp','updater-qa-')),remote=path.join(base,'remote'),host=path.join(base,'host');
const git=(...args)=>execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();git('clone',source,remote);git('clone',source,host);fs.writeFileSync(path.join(host,'host.local.json'),JSON.stringify({host:'127.0.0.1',adminHost:'127.0.0.1',port:0,adminPort:0}));fs.mkdirSync(path.join(host,'data'));
let db=new DatabaseSync(path.join(host,'data/attendance.sqlite'));db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); INSERT INTO settings VALUES ('qa_sentinel','keep-me')");db.close();
const url='https://github.com/KuihanLi/Attendance-System.git';const env={...process.env,GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+pathToFileURL(remote).href+'.insteadOf',GIT_CONFIG_VALUE_0:url};
let proc;const logFile=path.join(host,'.updates/updater.log'),stateFile=path.join(host,'.updates/state.json');
const logs=()=>fs.existsSync(logFile)?fs.readFileSync(logFile,'utf8'):'';
async function wait(fn){const start=Date.now();while(Date.now()-start<120000){if(fn())return;if(proc.exitCode!==null)throw Error('Updater exited '+logs());await new Promise(r=>setTimeout(r,200));}throw Error('Timeout '+logs());}
function launch(){proc=spawn(process.execPath,[path.join(host,'scripts/updater.mjs'),host],{env,stdio:['ignore','pipe','pipe'],windowsHide:true});proc.stderr.on('data',b=>process.stderr.write(b));}
async function stop(){fs.writeFileSync(path.join(host,'.updates/stop'),'stop');await new Promise((r,j)=>{const t=setTimeout(()=>j(Error('Stop timeout')),35000);proc.once('exit',()=>{clearTimeout(t);r();});});}
try{
 launch();await wait(()=>logs().includes('Updated '));const first=JSON.parse(fs.readFileSync(stateFile));assert.ok(first.commit);await stop();console.log('PASS: isolated install, validation, activation, stop');
 git('-C',remote,'config','user.name','QA');git('-C',remote,'config','user.email','qa@example.invalid');fs.appendFileSync(path.join(remote,'server.mjs'),"\nthrow Error('injected bad release');\n");git('-C',remote,'add','server.mjs');git('-C',remote,'commit','-m','Bad candidate test');
 launch();await wait(()=>logs().includes('injected bad release'));assert.equal(JSON.parse(fs.readFileSync(stateFile)).commit,first.commit);await stop();console.log('PASS: bad candidate leaves active release unchanged');
 db=new DatabaseSync(path.join(host,'data/attendance.sqlite'),{readOnly:true});assert.equal(db.prepare("SELECT value FROM settings WHERE key='qa_sentinel'").get().value,'keep-me');db.close();console.log('PASS: local database preserved');
 const original=fs.readFileSync(path.join(source,'server.mjs'),'utf8');
 const broken=original.replace("mkdirSync(dataDir,{recursive:true});", "mkdirSync(dataDir,{recursive:true}); if(dataDir.endsWith('data')) { const testDB=new DatabaseSync(resolve(dataDir,'attendance.sqlite')); testDB.prepare(\"UPDATE settings SET value='changed' WHERE key='qa_sentinel'\").run(); testDB.close(); throw Error('injected activation migration failure'); }");
 fs.writeFileSync(path.join(remote,'server.mjs'),broken);git('-C',remote,'add','server.mjs');git('-C',remote,'commit','-m','Fail only on actual data');
 launch();await wait(()=>logs().includes('Update skipped: injected activation migration failure'));assert.equal(JSON.parse(fs.readFileSync(stateFile)).commit,first.commit);await stop();
 db=new DatabaseSync(path.join(host,'data/attendance.sqlite'),{readOnly:true});assert.equal(db.prepare("SELECT value FROM settings WHERE key='qa_sentinel'").get().value,'keep-me');db.close();console.log('PASS: failed migration rollback restores data and prior service');
 console.log('QA directory',base);
}finally{if(proc?.exitCode===null){fs.writeFileSync(path.join(host,'.updates/stop'),'stop');}}
