import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server.mjs';
import {monday,day,normalizePublish} from '../domain.mjs';
test('北京时间与跨年周边界',()=>{const t=Date.parse('2027-01-03T16:01:00Z');assert.equal(day(t),'2027-01-04');assert.equal(monday(t),'2027-01-04');});
test('拒绝跨周、缺失时间、重复名单与冲突任务',()=>{const now=Date.parse('2026-12-01T12:00:00+08:00');const p={week:'2026-11-30',personnel:[{id:'a',name:'甲'}],slots:[{date:'2026-12-01',personId:'a',start:'12:00',end:'13:00',kind:'duty'}]};assert.equal(normalizePublish(p,now).slots.length,1);assert.throws(()=>normalizePublish({...p,week:'2026-12-07'},now));assert.throws(()=>normalizePublish({...p,slots:[{...p.slots[0],start:''}]},now));assert.throws(()=>normalizePublish({...p,slots:[...p.slots,{...p.slots[0],kind:'night'}]},now));});
test('工作人员端不能读取后台页面、脚本、模板或管理 API',async()=>{const folder=mkdtempSync(join(tmpdir(),'attendance-isolation-'));const app=createApp({dataDir:folder});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${app.server.address().port}`;try{for(const p of ['/admin.html','/admin.js','/template/index.html','/api/admin/data','/api/admin/library','/template%2Findex.html'])assert.equal((await fetch(base+p)).status,404,p);assert.equal((await fetch(base+'/')).status,200);}finally{await new Promise(r=>app.server.close(r));app.db.close();rmSync(folder,{recursive:true,force:true});}});
test('完整签到：发布、绑定、时间边界、替班、等待、持久化、差异与风险',async()=>{
  let time=Date.parse('2026-12-01T11:49:59+08:00');const folder=mkdtempSync(join(tmpdir(),'attendance-test-'));let app=createApp({dataDir:folder,now:()=>time});await new Promise(r=>app.adminServer.listen(0,'127.0.0.1',r));let base=`http://127.0.0.1:${app.adminServer.address().port}`;let cookie='';
  async function request(path,body,token,auth=true){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(auth?{Cookie:cookie}:{}),...(token?{'X-Device-Token':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:await r.json()};}
  try{
    assert.equal((await request('/api/admin/data')).status,401);
    assert.equal((await request('/api/admin/setup',{password:'test-password-only'})).status,200);
    assert.equal((await request('/api/admin/login',{password:'bad-password'})).status,401);
    assert.equal((await request('/api/admin/login',{password:'test-password-only'})).status,200);
    const personnel=[{id:'a',name:'甲'},{id:'b',name:'乙'},{id:'c',name:'丙'}];
    const slots=personnel.map(p=>({date:'2026-12-01',personId:p.id,start:'12:00',end:'13:00',kind:p.id==='a'?'duty':'noon',label:'测试'}));
    const payload={week:'2026-11-30',personnel,slots,template:{name:'测试模板'}};
    assert.equal((await request('/api/admin/publish',{...payload,week:'2026-12-07'})).status,400);
    assert.equal((await request('/api/admin/publish',payload)).data.count,3);
    const a=(await request('/api/register',{personId:'a'})).data,b=(await request('/api/register',{personId:'b'})).data;
    assert.ok(a.token&&a.code);assert.equal((await request('/api/tasks',undefined,a.token)).data.tasks.length,0);
    time+=1000;let tasks=(await request('/api/tasks',undefined,a.token)).data.tasks;assert.equal(tasks.length,3);
    const duty=tasks.find(t=>t.personId==='a'),patrol=tasks.find(t=>t.personId==='b'),third=tasks.find(t=>t.personId==='c');
    assert.equal((await request('/api/checkin',{slotId:duty.id,action:'start'},a.token)).status,200);
    assert.equal((await request('/api/checkin',{slotId:duty.id,action:'start'},a.token)).status,409);
    assert.equal((await request('/api/checkin',{slotId:patrol.id,action:'start',floor:'3'},a.token)).status,403);
    assert.equal((await request('/api/checkin',{slotId:patrol.id,action:'start',floor:'bad'},b.token)).status,400);
    assert.equal((await request('/api/checkin',{slotId:patrol.id,action:'start',floor:'S12'},b.token)).status,200);
    assert.equal((await request('/api/checkin',{slotId:patrol.id,action:'complete'},b.token)).status,403);
    time+=599999;assert.equal((await request('/api/checkin',{slotId:patrol.id,action:'complete'},b.token)).status,403);
    time+=1;assert.equal((await request('/api/checkin',{slotId:patrol.id,action:'complete'},b.token)).status,200);
    assert.equal((await request('/api/checkin',{slotId:third.id,action:'start',floor:'3',substitute:true,replacementId:'c'},a.token)).status,409);
    assert.equal((await request('/api/admin/publish',{...payload,slots:[slots[2]]})).status,409);
    const c=(await request('/api/register',{personId:'a'})).data;
    assert.equal((await request('/api/checkin',{slotId:third.id,action:'start',floor:'N12',substitute:true,replacementId:'c'},c.token)).status,409);
    // Same identity on another browser cannot sign twice in one period.
    time=Date.parse('2026-12-01T13:10:00+08:00');assert.equal((await request('/api/tasks',undefined,b.token)).data.tasks.length,3);
    time+=1;assert.equal((await request('/api/tasks',undefined,b.token)).data.tasks.length,0);
    assert.equal((await request('/api/checkin',{slotId:third.id,action:'start',floor:'3'},b.token)).status,403);
    const later={date:'2026-12-01',personId:'c',start:'21:00',end:'22:00',kind:'night',label:'晚巡测试'};
    await request('/api/admin/publish',{...payload,slots:[...slots,later]});time=Date.parse('2026-12-01T21:00:00+08:00');
    const next=(await request('/api/tasks',undefined,b.token)).data.tasks[0];assert.ok(next);
    assert.equal((await request('/api/checkin',{slotId:next.id,action:'start',substitute:true,replacementId:'a',floor:'4'},b.token)).status,403);
    assert.equal((await request('/api/checkin',{slotId:next.id,action:'start',substitute:true,replacementId:'c',floor:'4'},b.token)).status,200);
    time+=600000;assert.equal((await request('/api/checkin',{slotId:next.id,action:'complete'},b.token)).status,200);
    await request('/api/admin/login',{password:'test-password-only'});
    const overview=(await request('/api/admin/data')).data;assert.equal(overview.records.length,3);assert.ok(overview.risks.some(r=>r.level==='需核实'));assert.ok(overview.records.every(r=>!('device' in r)));assert.equal(overview.records.find(r=>r.slot===next.id).scheduledName,'丙');
    const lib={personnel,templateLibrary:[{id:'tpl',name:'原始模板',preview:{rawGrid:[[{val:'甲'}]],cellSlotMap:{}}}],types:[],scheduleRules:{}};
    assert.equal((await request('/api/admin/library',lib)).status,200);assert.deepEqual((await request('/api/admin/library')).data,lib);
    await new Promise(r=>app.adminServer.close(r));app.db.close();app=createApp({dataDir:folder,now:()=>time});await new Promise(r=>app.adminServer.listen(0,'127.0.0.1',r));base=`http://127.0.0.1:${app.adminServer.address().port}`;
    assert.equal((await request('/api/tasks',undefined,b.token)).data.tasks[0].state,'completed');
    time=Date.parse('2026-12-07T12:00:00+08:00');assert.equal((await request('/api/tasks',undefined,b.token)).data.tasks.length,0);
  } finally {await new Promise(r=>app.adminServer.close(r));app.db.close();rmSync(folder,{recursive:true,force:true});}
});
