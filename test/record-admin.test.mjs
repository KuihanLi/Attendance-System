import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';import sharp from 'sharp';import {createApp} from '../server.mjs';
test('多设备本人记录与照片、同浏览器异人风险、注销保留历史、二次确认删除和恢复',async()=>{
 const now=Date.parse('2026-12-02T12:00:00+08:00'),app=createApp({dataDir:mkdtempSync(join(tmpdir(),'record-admin-')),now:()=>now});await new Promise(r=>app.adminServer.listen(0,'127.0.0.1',r));let cookie='';const url='http://127.0.0.1:'+app.adminServer.address().port;
 async function req(path,body,token,auth=true){const r=await fetch(url+path,{method:body===undefined?'GET':'POST',headers:{...(auth?{Cookie:cookie}:{}),...(token?{'X-Device-Token':token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:await r.json()};}
 const ok=async(...args)=>{const r=await req(...args);assert.equal(r.status,200,JSON.stringify(r));return r.data;};
 try{
 await ok('/api/admin/setup',{password:'record-qa-only'});await ok('/api/admin/login',{password:'record-qa-only'});await ok('/api/admin/evidence/config',{enabled:true});await ok('/api/admin/publish',{week:'2026-11-30',personnel:[{id:'a',name:'甲'},{id:'b',name:'乙'}],slots:[{date:'2026-12-02',kind:'wash',personId:'a',region:'综合楼'}]});
 const a=await ok('/api/register',{personId:'a',clientId:'a'.repeat(32)}),a2=await ok('/api/register',{personId:'a',clientId:'b'.repeat(32)});assert.equal((await ok('/api/admin/data')).risks.length,0);
 const b=await ok('/api/register',{personId:'b',clientId:'a'.repeat(32)});assert.equal((await ok('/api/admin/data')).risks.length,1);
 const s=(await ok('/api/tasks',undefined,a.token)).tasks[0],payload={slotId:s.id,action:'start',region:'综合楼'},image=(await sharp({create:{width:40,height:40,channels:3,background:'#778899'}}).png().toBuffer()).toString('base64');
 const photo=await ok('/api/evidence/prepare',{...payload,image,source:'upload'},a.token);await ok('/api/checkin',{...payload,evidenceId:photo.evidenceId},a.token);
 const own=await ok('/api/tasks',undefined,a2.token);assert.equal(own.own.length,1);assert.equal(own.own[0].canAct,false);assert.equal(own.evidenceEvents.length,1);assert.equal((await fetch(url+'/api/evidence/image?id='+photo.evidenceId,{headers:{'X-Device-Token':a2.token}})).status,200);assert.equal((await fetch(url+'/api/evidence/image?id='+photo.evidenceId,{headers:{'X-Device-Token':b.token}})).status,404);
 assert.equal((await req('/api/admin/delete-preview',{slotId:s.id},a.token,false)).status,401);
 const preview=await ok('/api/admin/delete-preview',{slotId:s.id});assert.equal(preview.photos,1);assert.equal((await req('/api/admin/delete-record',{ticket:preview.ticket,confirm:'wrong'})).status,400);assert.equal((await ok('/api/admin/data')).records.length,1);
 await ok('/api/admin/delete-record',{ticket:preview.ticket,confirm:'删除签到'});let admin=await ok('/api/admin/data');assert.equal(admin.records.length,0);assert.equal((await ok('/api/admin/evidence')).events.length,0);assert.equal((await ok('/api/tasks',undefined,a2.token)).own.length,0);
 await ok('/api/admin/restore-record',{id:admin.deleted[0].id});assert.equal((await ok('/api/admin/data')).records.length,1);assert.equal((await ok('/api/admin/evidence')).events.length,1);
 await ok('/api/admin/revoke-device',{code:a.code,confirm:'注销标识'});assert.equal((await req('/api/tasks',undefined,a.token)).status,401);admin=await ok('/api/admin/data');assert.equal(admin.records.length,1);assert.equal(admin.risks.length,0);assert.equal(admin.devices.some(d=>d.code===a.code),false);
 await ok('/api/register',{personId:'b',clientId:'a'.repeat(32)},a.token);
 const stale=await ok('/api/admin/delete-preview',{slotId:s.id});app.db.prepare('UPDATE attendance SET completed=completed+1 WHERE slot=?').run(s.id);assert.equal((await req('/api/admin/delete-record',{ticket:stale.ticket,confirm:'删除签到'})).status,409);
 }finally{await new Promise(r=>app.adminServer.close(r));app.db.close();}
});

 test('删除连岗单班不影响另一班；轮次变化或重新签到后不可覆盖恢复',async()=>{
 const {createRecordAdmin}=await import('../record-admin.mjs');let clock=1000;const app=createApp({dataDir:mkdtempSync(join(tmpdir(),'record-round-')),now:()=>clock}),db=app.db,admin=createRecordAdmin(db,()=>clock);
 const call=async(path,body)=>{let result;await admin.handle('/api/admin/'+path,body,v=>result=v);return result;};
 try{
 db.prepare('INSERT INTO duty_rounds VALUES (?,?,?,?,?,?,?,?,?)').run('round','token','a',0,10000,1000,null,null,null);
 for(const [slot,start,end]of [['one','09:00','10:00'],['two','10:00','11:00']]){db.prepare('INSERT INTO attendance VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(slot,'2026-11-30','2026-12-02',start,end,'a','甲','a','甲','token','duty',null,1000,null,0,'综合楼','*');db.prepare('INSERT INTO duty_round_slots VALUES (?,?)').run(slot,'round');}
 const p=await call('delete-preview',{slotId:'one'});assert.equal(p.roundSlots,2);assert.equal('device' in p.record,false);await call('delete-record',{ticket:p.ticket,confirm:'删除签到'});assert.equal(db.prepare('SELECT COUNT(*) n FROM attendance').get().n,1);assert.equal(db.prepare('SELECT slot FROM duty_round_slots').get().slot,'two');let saved=admin.list()[0];
 db.prepare('UPDATE duty_rounds SET checkout=9000').run();await assert.rejects(call('restore-record',{id:saved.id}),/后续操作/);assert.equal(db.prepare('SELECT COUNT(*) n FROM attendance').get().n,1);
 db.prepare('UPDATE duty_rounds SET checkout=NULL').run();await call('restore-record',{id:saved.id});assert.equal(db.prepare('SELECT COUNT(*) n FROM duty_round_slots').get().n,2);
 const again=await call('delete-preview',{slotId:'one'});await call('delete-record',{ticket:again.ticket,confirm:'删除签到'});saved=admin.list().find(x=>!x.restored);db.prepare('INSERT INTO admin_backfills VALUES (?,?,?,?)').run('one','2026-11-30',clock,'qa');await assert.rejects(call('restore-record',{id:saved.id}),/新签到/);
 const expired=await call('delete-preview',{slotId:'two'});clock+=300001;await assert.rejects(call('delete-record',{ticket:expired.ticket,confirm:'删除签到'}),/过期/);
 }finally{db.close();}
 });
