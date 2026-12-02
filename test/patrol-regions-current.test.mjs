import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createApp} from '../server.mjs';import {currentShifts} from '../current-shifts.mjs';import {patrolCount} from '../domain.mjs';
test('晚巡多楼层：本区域数量、分区校验、独立领取、持久化、发布保护与当前班次权限',async()=>{
 let now=Date.parse('2026-12-02T21:00:00+08:00');const folder=mkdtempSync(join(tmpdir(),'patrol-regions-'));let app=createApp({dataDir:folder,now:()=>now});await new Promise(r=>app.adminServer.listen(0,'127.0.0.1',r));await new Promise(r=>app.server.listen(0,'127.0.0.1',r));let cookie='';const base='http://127.0.0.1:'+app.adminServer.address().port;
 async function req(path,body,token){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie,...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{'X-Device-Token':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:await r.json()};}
 const ok=async(...a)=>{const r=await req(...a);assert.equal(r.status,200,JSON.stringify(r));return r.data;};
 try{
  assert.equal((await req('/api/admin/current')).status,401);
  await ok('/api/admin/setup',{password:'patrol-regions-test'});await ok('/api/admin/login',{password:'patrol-regions-test'});
  const slot={date:'2026-12-02',personId:'a',kind:'night',start:'21:00',end:'22:00'};
  const publish={week:'2026-11-30',personnel:[{id:'a',name:'甲'}],slots:[{...slot,region:'综合楼',source:'3,1'},{...slot,region:'综合楼',source:'4,1'},{...slot,region:'综合楼',source:'4,1'},{...slot,region:'S1',source:'30,1'}]};
  await ok('/api/admin/publish',publish);const token=(await ok('/api/register',{personId:'a'})).token;
  const tasks=(await ok('/api/tasks',undefined,token)).tasks,g=tasks.find(t=>t.region==='综合楼'),s=tasks.find(t=>t.region==='S1');assert.equal(g.floorLimit,2);assert.equal(s.floorLimit,1);assert.deepEqual(g.floorOptions,['S12','N12','3','4','5']);assert.deepEqual(s.floorOptions,['1','2','3','4','5']);
  const start=(t,floors)=>req('/api/checkin',{slotId:t.id,action:'start',floors},token);
  for(const floors of [['1'],['3','3'],['3','4','5']])assert.equal((await start(g,floors)).status,400);
  for(const floors of [['S12'],['1','2']])assert.equal((await start(s,floors)).status,400);
  assert.equal((await start(g,['S12','3'])).status,200);assert.equal((await start(s,['1'])).status,200);
  assert.equal((await start(g,['4'])).status,409);
  assert.equal((await req('/api/checkin',{slotId:g.id,action:'complete'},token)).status,403);
  const live=await ok('/api/admin/current');assert.equal(live.tasks.length,2);assert.equal(live.tasks.find(x=>x.s.id===g.id).floor,'S12、3');assert.equal(live.tasks[0].state,'巡查中');
  assert.equal((await fetch('http://127.0.0.1:'+app.server.address().port+'/api/admin/current',{headers:{Cookie:cookie}})).status,404);
  assert.equal((await req('/api/admin/publish',{...publish,slots:[...publish.slots,{...slot,region:'综合楼',source:'5,1'}]})).status,409);
  now+=600000;await ok('/api/checkin',{slotId:g.id,action:'complete',floors:['5']},token);await ok('/api/checkin',{slotId:s.id,action:'complete'},token);
  assert.equal(app.db.prepare('SELECT floor FROM attendance WHERE slot=?').get(g.id).floor,'S12、3');
  assert.deepEqual((await ok('/api/tasks',undefined,token)).tasks.find(t=>t.id===g.id).selectedFloors,['S12','3']);
  await new Promise(r=>app.server.close(r));await new Promise(r=>app.adminServer.close(r));app.db.prepare("UPDATE attendance SET scope='*' WHERE slot=?").run(g.id);app.db.close();app=createApp({dataDir:folder,now:()=>now});
  assert.equal(app.db.prepare('SELECT scope FROM attendance WHERE slot=?').get(g.id).scope,'night:综合楼');
  assert.equal(app.db.prepare('SELECT floor FROM attendance WHERE slot=?').get(g.id).floor,'S12、3');
 }finally{if(app.server.listening)await new Promise(r=>app.server.close(r));if(app.adminServer.listening)await new Promise(r=>app.adminServer.close(r));app.db.close();}
});
test('当前班次按排班半开区间，不含余量、默认含洗板擦；替班、离岗、补录分别呈现',()=>{
 const now=Date.parse('2026-12-02T13:00:00+08:00'),base={date:'2026-12-02',personId:'a',region:'S1',kind:'duty',start:'13:00',end:'14:00'};
 const w={personnel:[{id:'a',name:'甲'}],slots:[{...base,id:'old',start:'12:00',end:'13:00'},{...base,id:'next',start:'13:10'},{...base,id:'out'},{...base,id:'sub'},{...base,id:'mark'},{...base,id:'wash',kind:'wash',start:'00:00',end:'23:59'}]};
 const r=currentShifts(w,[{slot:'out',completed:now,checkoutAt:now,actorName:'甲'},{slot:'sub',completed:now,substitute:1,actorName:'乙'},{slot:'mark',completed:true,adminBackfill:true}],now);
 assert.deepEqual(r.tasks.map(x=>x.s.id),['out','sub','mark','wash']);assert.deepEqual(r.tasks.map(x=>x.state),['已提交离岗','替班已签到','管理员补录（实到未记录）','未签到']);assert.equal(r.tasks[1].person,'甲');assert.equal(r.tasks[1].actor,'乙');
 assert.equal(patrolCount({...base,kind:'night',sources:['x','x','y']}),2);assert.equal(patrolCount({...base,kind:'noon',sources:['x','y']}),1);
});
