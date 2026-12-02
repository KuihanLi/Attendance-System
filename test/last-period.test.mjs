import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server.mjs';
test('上期按实际排班选择：跳过无排班日、跨周同区补洗，不追溯更早漏洗',async()=>{
 let time=Date.parse('2026-11-27T13:00:00+08:00');const dir=mkdtempSync(join(tmpdir(),'last-wash-period-'));const app=createApp({dataDir:dir,now:()=>time});await new Promise(r=>app.adminServer.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${app.adminServer.address().port}`;let cookie='';
 async function req(path,body,token){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie,...(body?{'Content-Type':'application/json'}:{}),...(token?{'X-Device-Token':token}:{})},...(body?{body:JSON.stringify(body)}:{})});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:await r.json()};}
 try{const password='isolated-period-test';await req('/api/admin/setup',{password});await req('/api/admin/login',{password});const personnel=[{id:'a',name:'甲'},{id:'b',name:'乙'},{id:'c',name:'丙'}];
 await req('/api/admin/publish',{week:'2026-11-23',personnel,slots:[{date:'2026-11-23',personId:'a',kind:'wash',region:'S1'},{date:'2026-11-27',personId:'b',kind:'wash',region:'S1'},{date:'2026-11-25',personId:'c',kind:'wash',region:'综合楼'}]});
 const old=(await req('/api/admin/data')).data.schedule.slots.find(s=>s.date==='2026-11-23');
 time=Date.parse('2026-12-01T13:00:00+08:00');await req('/api/admin/login',{password});await req('/api/admin/publish',{week:'2026-11-30',personnel,slots:[{date:'2026-12-04',personId:'a',kind:'wash',region:'S1'}]});const d=(await req('/api/register',{personId:'a'})).data;
 let data=(await req('/api/tasks?region=S1',undefined,d.token)).data;assert.equal(data.reminders.length,1);assert.equal(data.reminders[0].date,'2026-11-27');assert.equal(data.reminders[0].name,'乙');assert.ok(data.reminders[0].canMakeup);assert.ok(data.tasks[0].makeup);
 assert.equal((await req('/api/checkin',{slotId:old.id,action:'start',region:'S1'},d.token)).status,403);
 const task=data.tasks[0];assert.equal((await req('/api/checkin',{slotId:task.id,action:'start',region:'综合楼',substitute:true,replacementId:'b'},d.token)).status,403);
 assert.equal((await req('/api/checkin',{slotId:task.id,action:'start',region:'S1',substitute:true,replacementId:'b'},d.token)).status,200);
 data=(await req('/api/tasks?region=S1',undefined,d.token)).data;assert.equal(data.reminders.length,0);assert.ok(!data.tasks.some(s=>s.id===old.id));assert.equal(data.own[0].date,'2026-11-27');
 const record=(await req('/api/admin/data')).data.records[0];assert.equal(record.week,'2026-11-23');assert.equal(record.activityWeek,'2026-11-30');assert.equal(record.completed,time);
 const other=(await req('/api/tasks?region='+encodeURIComponent('综合楼'),undefined,d.token)).data;assert.equal(other.reminders[0].date,'2026-11-25');
 }finally{await new Promise(r=>app.adminServer.close(r));app.db.close();rmSync(dir,{recursive:true,force:true});}
});
