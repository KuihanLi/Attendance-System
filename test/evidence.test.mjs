import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import sharp from 'sharp';
import {createApp} from '../server.mjs';
import {analyzeImage,nearDuplicate,exifTime} from '../evidence.mjs';

async function pattern(seed=1){const width=160,height=120,b=Buffer.alloc(width*height*3);for(let y=0;y<height;y++)for(let x=0;x<width;x++)for(let c=0;c<3;c++)b[(y*width+x)*3+c]=Math.max(0,Math.min(255,Math.round(125+65*Math.sin((x+seed*15)/20)+50*Math.cos(y*seed/18)+20*Math.sin(x*y/500+c))));return sharp(b,{raw:{width,height,channels:3}}).png().toBuffer();}
test('图像元数据及试运行查重：时区、时间冲突、压缩候选、不同图与格式限制',async()=>{
  const now=Date.parse('2026-12-01T12:35:00+08:00');
  assert.equal(exifTime({DateTimeOriginal:'2026:12:01 12:35:00'},now).state,'timezone_unknown');
  assert.equal(exifTime({DateTimeOriginal:'2026:11:30 12:35:00',OffsetTimeOriginal:'+08:00'},now).state,'conflict');
  const raw=await pattern(),a=await analyzeImage(raw,now),compressed=await analyzeImage(await sharp(raw).jpeg({quality:85}).toBuffer(),now),other=await analyzeImage(await pattern(4),now);
  assert.equal(a.metadata.time.state,'missing');assert.equal(nearDuplicate(a,a).type,'exact');assert.equal(nearDuplicate(a,compressed)?.type,'near_trial');assert.equal(nearDuplicate(a,other),null);
  const flat=await analyzeImage(await sharp({create:{width:40,height:40,channels:3,background:'#999999'}}).png().toBuffer(),now);assert.equal(nearDuplicate(a,flat),null);
  await assert.rejects(()=>analyzeImage(Buffer.from('<svg/>'),now));await assert.rejects(()=>analyzeImage(Buffer.alloc(6*1024*1024+1),now));
  const exif=await sharp(raw).withExif({IFD0:{Make:'Brand',Model:'Same phone model'},IFD2:{DateTimeOriginal:'2026:12:01 12:35:00',OffsetTimeOriginal:'+08:00'}}).jpeg().toBuffer();
  const parsed=await analyzeImage(exif,now),m=parsed.metadata;assert.equal((await sharp(parsed.thumb).metadata()).exif,undefined);assert.equal(m.time.state,'matched');assert.equal(m.model,'Same phone model');
});

test('照片完整链路：临时取消、确认、权限、同岗先后、离岗边界、人工复核及45天清理',async()=>{
  let time=Date.parse('2026-12-01T12:35:00+08:00');const folder=mkdtempSync(join(tmpdir(),'attendance-photo-'));const app=createApp({dataDir:folder,now:()=>time});
  await new Promise(r=>app.adminServer.listen(0,'127.0.0.1',r));await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+app.adminServer.address().port,worker='http://127.0.0.1:'+app.server.address().port;let cookie='';
  async function request(path,body,token,{auth=true,surface=base}={}){const r=await fetch(surface+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(auth?{Cookie:cookie}:{}),...(token?{'X-Device-Token':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:await r.json()};}
  const good=async(...args)=>{const r=await request(...args);assert.equal(r.status,200,JSON.stringify(r));return r.data;};
  try{
    await good('/api/admin/setup',{password:'photo-test-only'});await good('/api/admin/login',{password:'photo-test-only'});await good('/api/admin/evidence/config',{enabled:true});
    const personnel=['a','b','c','d'].map((id,i)=>({id,name:['甲','乙','丙','丁'][i]}));const slots=personnel.map(p=>({date:'2026-12-01',personId:p.id,kind:p.id==='c'?'noon':'duty',start:'12:00',end:'14:00',region:'综合楼',station:p.id==='d'?'另一工位':'值班室',label:'测试值班'}));
    await good('/api/admin/publish',{week:'2026-11-30',personnel,slots});const tokens={};for(const p of personnel)tokens[p.id]=(await good('/api/register',{personId:p.id})).token;
    const tasks=(await good('/api/tasks',undefined,tokens.a)).tasks,[a,b,c,d]=personnel.map(p=>tasks.find(t=>t.personId===p.id));
    const payload=(s,action='start')=>({slotId:s.id,action,region:'综合楼',...(action==='start'?{teacherKnown:false}:{})});const raw=await pattern(),image=raw.toString('base64');
    const prepare=async(s,token,action='start',extra={})=>good('/api/evidence/prepare',{...payload(s,action),image,source:'upload',...extra},token);
    assert.equal((await request('/api/checkin',payload(a),tokens.a)).status,409);assert.equal(app.db.prepare('SELECT COUNT(*) n FROM attendance').get().n,0);
    const ctx=await good('/api/evidence/context',payload(a),tokens.a);assert.deepEqual(ctx.peers.map(p=>p.name),['乙']);assert.equal((await good('/api/evidence/context',payload(a),tokens.a)).prompt,ctx.prompt);
    const cancelled=await prepare(a,tokens.a);await good('/api/evidence/cancel',{evidenceId:cancelled.evidenceId},tokens.a);assert.equal((await request('/api/checkin',{...payload(a),evidenceId:cancelled.evidenceId},tokens.a)).status,409);assert.equal(app.db.prepare('SELECT COUNT(*) n FROM attendance').get().n,0);
    const p=await prepare(a,tokens.a);assert.equal(p.needsConfirmation,false);assert.equal((await request('/api/checkin',{...payload(b),evidenceId:p.evidenceId},tokens.b)).status,409);
    await good('/api/checkin',{...payload(a),evidenceId:p.evidenceId,absentPeerIds:[b.id]},tokens.a);assert.equal(app.db.prepare('SELECT COUNT(*) n FROM peer_reports').get().n,1);
    const q=await prepare(b,tokens.b);assert.equal(q.needsConfirmation,true);assert.equal((await request('/api/checkin',{...payload(b),evidenceId:q.evidenceId},tokens.b)).status,409);
    await good('/api/checkin',{...payload(b),evidenceId:q.evidenceId,confirmEvidence:true},tokens.b);
    const unauth=await fetch(worker+'/api/evidence/image?id='+p.evidenceId);assert.equal(unauth.status,404);assert.equal((await fetch(worker+'/api/evidence/image?id='+p.evidenceId,{headers:{'X-Device-Token':tokens.b}})).status,404);assert.equal((await fetch(worker+'/api/evidence/image?id='+p.evidenceId,{headers:{'X-Device-Token':tokens.a}})).headers.get('content-type'),'image/jpeg');
    assert.equal((await request('/api/admin/evidence',undefined,null,{auth:false})).status,401);assert.equal((await fetch(worker+'/api/admin/evidence',{headers:{Cookie:cookie}})).status,404);
    await good('/api/checkin',{...payload(c),floor:'3'},tokens.c);assert.equal((await request('/api/evidence/context',payload(c,'complete'),tokens.c)).status,403);
    time+=600000;const patrolPhoto=await prepare(c,tokens.c,'complete');await good('/api/checkin',{...payload(c,'complete'),evidenceId:patrolPhoto.evidenceId,confirmEvidence:true},tokens.c);
    assert.equal((await request('/api/evidence/prepare',{...payload(d),image,source:'camera'},tokens.d)).status,400);
    const ticket=(await good('/api/evidence/camera-ticket',payload(d),tokens.d)).ticket;const camera=await prepare(d,tokens.d,'start',{source:'camera',cameraTicket:ticket});assert.equal(camera.needsConfirmation,false);await good('/api/checkin',{...payload(d),evidenceId:camera.evidenceId},tokens.d);
    time=Date.parse('2026-12-01T13:49:00+08:00');const out=await prepare(a,tokens.a,'checkout');assert.equal((await good('/api/evidence/context',payload(a,'checkout'),tokens.a)).early,true);assert.equal((await request('/api/checkin',{...payload(a,'checkout'),evidenceId:out.evidenceId,confirmEvidence:true},tokens.a)).status,400);
    await good('/api/checkin',{...payload(a,'checkout'),evidenceId:out.evidenceId,confirmEvidence:true,teacherKnown:false},tokens.a);
    time+=60000;assert.equal((await good('/api/evidence/context',payload(b,'checkout'),tokens.b)).early,false);
    time+=60000;assert.equal((await good('/api/evidence/context',payload(b,'checkout'),tokens.b)).early,false);
    const bout=await prepare(b,tokens.b,'checkout');await good('/api/checkin',{...payload(b,'checkout'),evidenceId:bout.evidenceId,confirmEvidence:true},tokens.b);
    assert.equal((await request('/api/checkin',{...payload(a,'checkout'),evidenceId:out.evidenceId,confirmEvidence:true},tokens.a)).status,409);
    const data=await good('/api/admin/evidence');assert.equal(data.events.length,6);assert.equal(data.reports.length,1);assert.equal(data.events.find(e=>e.action==='checkout'&&e.actor==='a').teacherKnown,0);
    const id=data.events.find(e=>e.actor==='b'&&e.action==='start').id;await good('/api/admin/evidence/review',{eventId:id,conclusion:'need_info',note:'请说明相同图片来源'});await good('/api/admin/evidence/review',{eventId:id,conclusion:'normal',note:'现场核对后正常'});assert.equal((await good('/api/admin/evidence')).events.find(e=>e.id===id).reviews.length,2);
    await good('/api/admin/evidence/review',{reportId:data.reports[0].id,conclusion:'need_info',note:'申报后签到，待核对抵达时间'});
    const expired=await prepare(d,tokens.d,'checkout');time+=16*60000;assert.equal((await request('/api/checkin',{...payload(d,'checkout'),evidenceId:expired.evidenceId,confirmEvidence:true},tokens.d)).status,409);assert.equal(app.db.prepare("SELECT COUNT(*) n FROM evidence_events WHERE slot=? AND action='checkout'").get(d.id).n,0);
    time+=46*86400000;assert.equal((await fetch(worker+'/api/evidence/image?id='+p.evidenceId,{headers:{'X-Device-Token':tokens.a}})).status,410);assert.equal(app.db.prepare('SELECT original FROM evidence_photos WHERE id=?').get(p.evidenceId).original,null);assert.equal(app.db.prepare('SELECT COUNT(*) n FROM evidence_reviews').get().n,2);
  }finally{await new Promise(r=>app.server.close(r));await new Promise(r=>app.adminServer.close(r));app.db.close();}
});

test('照片不能延长晚巡窗口；同区上期补洗照片仍归原任务且记录实际日期',async()=>{
  let time=Date.parse('2026-12-06T22:19:59+08:00');const folder=mkdtempSync(join(tmpdir(),'attendance-photo-boundary-')),app=createApp({dataDir:folder,now:()=>time});await new Promise(r=>app.adminServer.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.adminServer.address().port;let cookie='';
  async function req(path,body,token){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie,...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{'X-Device-Token':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:await r.json()};}
  const ok=async(...args)=>{const r=await req(...args);assert.equal(r.status,200,JSON.stringify(r));return r.data;};
  try{
    await ok('/api/admin/setup',{password:'photo-boundary-test'});await ok('/api/admin/login',{password:'photo-boundary-test'});await ok('/api/admin/evidence/config',{enabled:true});const personnel=[{id:'a',name:'甲'}];await ok('/api/admin/publish',{week:'2026-11-30',personnel,slots:[{date:'2026-12-06',personId:'a',kind:'night',start:'21:00',end:'22:00',region:'综合楼'},{date:'2026-12-06',personId:'a',kind:'wash',region:'S1'}]});const token=(await ok('/api/register',{personId:'a'})).token,night=(await ok('/api/tasks',undefined,token)).tasks.find(t=>t.kind==='night');await ok('/api/checkin',{slotId:night.id,action:'start',floor:'N12'},token);
    time+=600000;const image=(await pattern()).toString('base64'),payload={slotId:night.id,action:'complete',region:'综合楼'},photo=await ok('/api/evidence/prepare',{...payload,image,source:'upload'},token);time+=1000;assert.equal((await req('/api/checkin',{...payload,evidenceId:photo.evidenceId},token)).status,403);assert.equal(app.db.prepare('SELECT completed FROM attendance WHERE slot=?').get(night.id).completed,null);
    time=Date.parse('2026-12-07T12:00:00+08:00');await ok('/api/admin/login',{password:'photo-boundary-test'});await ok('/api/admin/publish',{week:'2026-12-07',personnel,slots:[{date:'2026-12-07',personId:'a',kind:'wash',region:'综合楼'}]});const wash=(await ok('/api/tasks?region=S1',undefined,token)).tasks.find(t=>t.makeup);assert.ok(wash);const wp={slotId:wash.id,action:'start',region:'S1'};assert.equal((await req('/api/evidence/context',{...wp,region:'综合楼'},token)).status,403);const wphoto=await ok('/api/evidence/prepare',{...wp,image,source:'upload'},token);await ok('/api/checkin',{...wp,evidenceId:wphoto.evidenceId},token);const record=app.db.prepare('SELECT * FROM attendance WHERE slot=?').get(wash.id);assert.equal(record.week,'2026-11-30');assert.equal(record.date,'2026-12-06');assert.equal(new Date(record.completed+8*3600000).toISOString().slice(0,10),'2026-12-07');
  }finally{await new Promise(r=>app.adminServer.close(r));app.db.close();}
});
