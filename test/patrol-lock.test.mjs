import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createApp} from '../server.mjs';
for(const kind of ['noon','night'])test(`${kind}：任务互锁、楼层固定、10分钟解锁；当前不互斥同楼层`,async()=>{
 let time=Date.parse(`2026-12-02T${kind==='night'?'21:00':'12:30'}:00+08:00`);const app=createApp({dataDir:mkdtempSync(join(tmpdir(),'patrol-lock-')),now:()=>time});await new Promise(r=>app.adminServer.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.adminServer.address().port;let cookie='';
 async function req(path,body,token){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie,...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{'X-Device-Token':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:await r.json()};}
 const ok=async(...a)=>{const r=await req(...a);assert.equal(r.status,200,JSON.stringify(r));return r.data;};
 try{await ok('/api/admin/setup',{password:'patrol-test-only'});await ok('/api/admin/login',{password:'patrol-test-only'});await ok('/api/admin/publish',{week:'2026-11-30',personnel:[{id:'a',name:'甲'},{id:'b',name:'乙'}],slots:['a','b'].map(personId=>({personId,date:'2026-12-02',kind,region:'综合楼',start:kind==='night'?'21:00':'12:30',end:kind==='night'?'22:00':'13:30'}))});
 const a=(await ok('/api/register',{personId:'a'})).token,b=(await ok('/api/register',{personId:'b'})).token,tasks=(await ok('/api/tasks',undefined,a)).tasks,sa=tasks.find(s=>s.personId==='a'),sb=tasks.find(s=>s.personId==='b');
 assert.equal((await req('/api/checkin',{slotId:sa.id,action:'start'},a)).status,400);
 assert.equal((await req('/api/checkin',{slotId:sa.id,action:'complete'},a)).status,403);
 await ok('/api/checkin',{slotId:sa.id,action:'start',floor:'3'},a);
 assert.equal((await req('/api/checkin',{slotId:sa.id,action:'start',floor:'4'},a)).status,409);
 assert.equal((await req('/api/checkin',{slotId:sa.id,action:'start',floor:'3',substitute:true,replacementId:'a'},b)).status,409);
 await ok('/api/checkin',{slotId:sb.id,action:'start',floor:'3'},b); // Explicitly documents absent floor-wide locking.
 time+=599999;assert.equal((await req('/api/checkin',{slotId:sa.id,action:'complete'},a)).status,403);assert.equal((await ok('/api/tasks',undefined,a)).tasks.find(t=>t.id===sa.id).canComplete,false);
 time++;assert.equal((await ok('/api/tasks',undefined,a)).tasks.find(t=>t.id===sa.id).canComplete,true);assert.equal((await req('/api/checkin',{slotId:sa.id,action:'complete'},b)).status,403);
 await ok('/api/checkin',{slotId:sa.id,action:'complete',floor:'5'},a);assert.equal(app.db.prepare('SELECT floor FROM attendance WHERE slot=?').get(sa.id).floor,'3');assert.equal((await req('/api/checkin',{slotId:sa.id,action:'complete'},a)).status,409);
 }finally{await new Promise(r=>app.adminServer.close(r));app.db.close();}
});
