import {test} from 'node:test';
import assert from 'node:assert/strict';
import {available,bounds} from '../domain.mjs';
import {createApp} from '../server.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('晚巡精确边界：20:55开放，22:30排除；洗板擦不延伸到任意历史日',()=>{
 const s={date:'2026-12-01',start:'21:00',end:'22:00',kind:'night'};
 for(const [clock,expected] of [['20:54:59.999',false],['20:55:00',true],['22:29:59.999',true],['22:30:00',false]])assert.equal(available(s,Date.parse(`2026-12-01T${clock}+08:00`)),expected,clock);
 const wash={...s,kind:'wash',start:'00:00',end:'23:59'};assert.ok(available(wash,Date.parse('2026-12-01T23:59:59.999+08:00')));assert.ok(!available(wash,Date.parse('2026-12-02T00:00:00+08:00')));assert.ok(!available(wash,Date.parse('2026-12-03T12:00:00+08:00')));
 assert.ok(!available({...wash,date:'2026-12-06'},Date.parse('2026-12-07T12:00:00+08:00')));
});
test('洗板擦提醒、前日替班补洗、本人全天签到与晚巡截止完成限制',async()=>{
 let time=Date.parse('2026-12-01T23:59:59.500+08:00');const folder=mkdtempSync(join(tmpdir(),'wash-night-'));const app=createApp({dataDir:folder,now:()=>time});await new Promise(r=>app.adminServer.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${app.adminServer.address().port}`;let cookie='';
 async function req(path,body,token){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie,...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{'X-Device-Token':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:await r.json()};}
 try{await req('/api/admin/setup',{password:'isolated-test-only'});await req('/api/admin/login',{password:'isolated-test-only'});
  const personnel=[{id:'a',name:'甲'},{id:'b',name:'乙'},{id:'c',name:'丙'}];
  const slots=[{date:'2026-12-01',personId:'a',kind:'wash'},{date:'2026-12-01',personId:'c',kind:'wash'},{date:'2026-12-02',personId:'b',kind:'wash'},{date:'2026-12-02',personId:'a',kind:'night',start:'21:00',end:'22:00'}];
  assert.equal((await req('/api/admin/publish',{week:'2026-11-30',personnel,slots})).status,200);
  const a=(await req('/api/register',{personId:'a'})).data,b=(await req('/api/register',{personId:'b'})).data,c=(await req('/api/register',{personId:'c'})).data;
  let tasks=(await req('/api/tasks',undefined,c.token)).data.tasks;assert.equal((await req('/api/checkin',{slotId:tasks.find(s=>s.personId==='c').id,action:'start',region:'未分区'},c.token)).status,200);
  time=Date.parse('2026-12-02T00:00:00+08:00');let response=(await req('/api/tasks',undefined,b.token)).data;assert.equal(response.reminders.length,1);assert.equal(response.reminders[0].name,'甲');assert.ok(response.reminders[0].canMakeup);
  const missed=response.tasks.find(s=>s.makeup);assert.ok(missed);assert.equal((await req('/api/checkin',{slotId:missed.id,action:'start',region:'未分区',substitute:true,replacementId:'a'},b.token)).status,200);
  response=(await req('/api/tasks',undefined,b.token)).data;assert.equal(response.reminders.length,0);assert.equal(response.own.length,1);assert.equal(response.own[0].date,'2026-12-01');assert.ok(response.own[0].completed);
  const today=response.tasks.find(s=>s.personId==='b');assert.equal((await req('/api/checkin',{slotId:today.id,action:'start',region:'未分区'},b.token)).status,200);assert.equal((await req('/api/checkin',{slotId:today.id,action:'start',region:'未分区'},b.token)).status,409);
  time=Date.parse('2026-12-02T22:20:00+08:00');const night=(await req('/api/tasks',undefined,a.token)).data.tasks.find(s=>s.kind==='night');assert.equal((await req('/api/checkin',{slotId:night.id,action:'start',region:'未分区',floor:'5'},a.token)).status,200);
  time=Date.parse('2026-12-02T22:30:00+08:00');assert.equal((await req('/api/checkin',{slotId:night.id,action:'complete'},a.token)).status,403);
 }finally{await new Promise(r=>app.adminServer.close(r));app.db.close();rmSync(folder,{recursive:true,force:true});}
});
