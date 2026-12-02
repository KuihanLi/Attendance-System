import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {createApp} from '../server.mjs';
for(const prior of ['empty','substitute','backfill'])test('双照片值班轮次，保留前班 '+prior,async()=>{
 let time=Date.parse('2026-12-01T12:00:00+08:00');const app=createApp({dataDir:mkdtempSync(join(tmpdir(),'round-')),now:()=>time});await new Promise(r=>app.adminServer.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.adminServer.address().port;let cookie='';
 async function req(path,body,token){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie,...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{'X-Device-Token':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:await r.json()};}
 const ok=async(...args)=>{const r=await req(...args);assert.equal(r.status,200,JSON.stringify(r));return r.data;};
 const image=(await sharp({create:{width:60,height:60,channels:3,background:'#537397'}}).png().toBuffer()).toString('base64');
 try{
 await ok('/api/admin/setup',{password:'round-test-only'});await ok('/api/admin/login',{password:'round-test-only'});
 await ok('/api/admin/publish',{week:'2026-11-30',personnel:[{id:'a',name:'甲'},{id:'b',name:'乙'}],slots:[['12:00','13:00'],['13:00','14:00'],['15:00','16:00']].map(([start,end])=>({date:'2026-12-01',personId:'a',kind:'duty',start,end,region:'综合楼',station:'值班室'}))});
 const a=(await ok('/api/register',{personId:'a'})).token,b=(await ok('/api/register',{personId:'b'})).token;
 const [first,second]=JSON.parse(app.db.prepare('SELECT body FROM weeks').get().body).slots;
 if(prior==='substitute')await ok('/api/checkin',{slotId:first.id,action:'start',substitute:true,replacementId:'a'},b);
 if(prior==='backfill')app.db.prepare('INSERT INTO admin_backfills VALUES (?,?,?,?)').run(first.id,'2026-11-30',time,'test');
 const original=app.db.prepare('SELECT * FROM attendance WHERE slot=?').get(first.id);
 await ok('/api/admin/evidence/config',{enabled:true});
 const slot=prior==='empty'?first:second;time=Date.parse('2026-12-01T'+(prior==='empty'?'12:01':'13:01')+':00+08:00');
 const payload={slotId:slot.id,action:'start',region:'综合楼'};
 assert.equal((await req('/api/evidence/context',{...payload,action:'checkout',consecutive:true},a)).status,409);
 assert.equal((await req('/api/evidence/context',{...payload,action:'checkout'},a)).status,403);
 const ctx=await ok('/api/evidence/context',payload,a);assert.equal(ctx.late,true);assert.equal(ctx.roundSlots.length,prior==='empty'?2:1);
 const p=await ok('/api/evidence/prepare',{...payload,image,source:'upload'},a);
 assert.equal((await req('/api/checkin',{...payload,evidenceId:p.evidenceId},a)).status,400);
 await ok('/api/checkin',{...payload,evidenceId:p.evidenceId,teacherKnown:false},a);
 let data=await ok('/api/admin/data');let r=data.records.find(r=>r.slot===slot.id);assert.equal(r.duty.finished,false);assert.equal(r.duty.lateKnown,0);assert.equal(r.duty.lateMinutes,1);assert.equal(r.photoCount,1);
 const out={...payload,action:'checkout'};assert.equal((await req('/api/evidence/context',out,b)).status,403);
 assert.equal((await req('/api/checkin',{...out,evidenceId:p.evidenceId,teacherKnown:true},a)).status,409);
 time=Date.parse('2026-12-01T13:49:00+08:00');assert.equal((await ok('/api/evidence/context',out,a)).early,true);
 time+=60000;assert.equal((await ok('/api/evidence/context',out,a)).early,false);
 time=Date.parse('2026-12-01T14:01:00+08:00');assert.equal((await ok('/api/admin/data')).records.find(r=>r.slot===slot.id).duty.missing,true);
 const p2=await ok('/api/evidence/prepare',{...out,image,source:'upload'},a);assert.notEqual(p2.evidenceId,p.evidenceId);await ok('/api/checkin',{...out,evidenceId:p2.evidenceId,confirmEvidence:true},a);
 assert.equal((await req('/api/checkin',{...out,evidenceId:p2.evidenceId,confirmEvidence:true},a)).status,409);
 data=await ok('/api/admin/data');r=data.records.find(r=>r.slot===slot.id);assert.equal(r.duty.finished,true);assert.equal(r.photoCount,2);assert.ok(Number.isFinite(r.duty.creditedMinutes));
 if(prior==='empty'){const r2=data.records.find(r=>r.slot===second.id);assert.equal(r.duty.id,r2.duty.id);assert.equal(r2.photoCount,2);assert.equal(r2.duty.creditedMinutes,60);}else assert.deepEqual(app.db.prepare('SELECT * FROM attendance WHERE slot=?').get(first.id),original);
 assert.equal(new Set(app.db.prepare('SELECT photo FROM evidence_events').all().map(e=>e.photo)).size,2);
 }finally{await new Promise(r=>app.adminServer.close(r));app.db.close();}
});
