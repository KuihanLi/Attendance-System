import sharp from 'sharp';
import exifr from 'exifr';
import {createHash,randomUUID,randomInt} from 'node:crypto';

const DAY=86400000,MAX_BYTES=6*1024*1024;
const error=(message,status=400)=>{throw Object.assign(Error(message),{status});};
export function exifTime(meta,received){
  const raw=meta?.DateTimeOriginal,zone=meta?.OffsetTimeOriginal;
  if(!raw)return {state:'missing',reason:'没有拍摄时间元数据'};
  if(typeof raw!=='string'||!/^\d{4}:\d\d:\d\d[ T]\d\d:\d\d:\d\d$/.test(raw))return {state:'invalid',reason:'拍摄时间格式无法解析'};
  if(typeof zone!=='string'||!/^[-+]\d\d:\d\d$/.test(zone))return {state:'timezone_unknown',raw,reason:'拍摄时间没有明确时区'};
  const stamp=raw.slice(0,10).replaceAll(':','-')+'T'+raw.slice(11)+zone,ms=Date.parse(stamp);
  if(!Number.isFinite(ms))return {state:'invalid',raw,zone,reason:'拍摄时间无效'};
  return {state:Math.abs(received-ms)<=600000?'matched':'conflict',raw,zone,ms,reason:Math.abs(received-ms)<=600000?'拍摄时间与提交时间相符':'拍摄时间与提交时间相差超过10分钟'};
}
export async function analyzeImage(buffer,received){
  if(!buffer.length||buffer.length>MAX_BYTES)error('照片大小需在1字节至6MB之间',413);
  let metadata,pixels,thumb,hashPixels;
  try{
    const image=sharp(buffer,{limitInputPixels:20000000,failOn:'warning',animated:false});metadata=await image.metadata();
    if(!['jpeg','png','webp'].includes(metadata.format)||metadata.pages>1)error('仅支持静态JPEG、PNG、WebP照片');
    thumb=await image.clone().rotate().resize({width:1280,height:1280,fit:'inside',withoutEnlargement:true}).jpeg({quality:82}).toBuffer();
    pixels=await image.clone().rotate().flatten({background:'#fff'}).resize(32,32,{fit:'fill'}).greyscale().raw().toBuffer();
    hashPixels=await image.clone().rotate().flatten({background:'#fff'}).resize(9,8,{fit:'fill'}).greyscale().raw().toBuffer();
  }catch(e){if(e.status)throw e;error('图片无法安全解码，或超过2000万像素；请重拍为JPEG/PNG/WebP');}
  let meta={},parseError=false;
  try{meta=await exifr.parse(buffer,{pick:['DateTimeOriginal','OffsetTimeOriginal','Make','Model'],reviveValues:false})||{};}catch{parseError=true;}
  const time=parseError?{state:'parse_failed',reason:'元数据读取失败'}:exifTime(meta,received);
  const mean=pixels.reduce((a,b)=>a+b,0)/pixels.length,variance=pixels.reduce((a,b)=>a+(b-mean)**2,0)/pixels.length;
  let bits=0n;for(let y=0;y<8;y++)for(let x=0;x<8;x++)bits=(bits<<1n)|BigInt(hashPixels[y*9+x]>hashPixels[y*9+x+1]);
  return {mime:{jpeg:'image/jpeg',png:'image/png',webp:'image/webp'}[metadata.format],width:metadata.width,height:metadata.height,thumb,pixels,sha:createHash('sha256').update(buffer).digest('hex'),dhash:bits.toString(16).padStart(16,'0'),variance,metadata:{time,make:String(meta.Make||'').slice(0,120),model:String(meta.Model||'').slice(0,120)}};
}
export function nearDuplicate(a,b){
  if(a.sha===b.sha)return {type:'exact',distance:0,error:0};
  if(a.variance<100||b.variance<100||!b.pixels)return null;
  let xor=BigInt('0x'+a.dhash)^BigInt('0x'+b.dhash),distance=0;while(xor){distance++;xor&=xor-1n;}
  if(distance>4)return null;
  const mae=a.pixels.reduce((sum,v,i)=>sum+Math.abs(v-b.pixels[i]),0)/a.pixels.length/255;
  return mae<=0.045?{type:'near_trial',distance,error:mae}:null;
}

export function createEvidence({db,now,getIntent}){
  db.exec(`CREATE TABLE IF NOT EXISTS evidence_prompts(slot TEXT,device TEXT,action TEXT,prompt TEXT,PRIMARY KEY(slot,device,action));
    CREATE TABLE IF NOT EXISTS evidence_photos(id TEXT PRIMARY KEY,slot TEXT NOT NULL,device TEXT NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,status TEXT NOT NULL,prompt TEXT NOT NULL,source TEXT NOT NULL,mime TEXT NOT NULL,original BLOB,thumb BLOB,pixels BLOB,sha TEXT,dhash TEXT,variance REAL,metadata TEXT NOT NULL,analysis TEXT NOT NULL,flagged INTEGER NOT NULL,deleted INTEGER);
    CREATE INDEX IF NOT EXISTS evidence_photo_history ON evidence_photos(status,created);
    CREATE TABLE IF NOT EXISTS evidence_events(id TEXT PRIMARY KEY,slot TEXT NOT NULL,action TEXT NOT NULL,photo TEXT NOT NULL REFERENCES evidence_photos(id),actor TEXT NOT NULL,device TEXT NOT NULL,created INTEGER NOT NULL,teacherKnown INTEGER,UNIQUE(slot,action));
    CREATE TABLE IF NOT EXISTS peer_reports(id TEXT PRIMARY KEY,slot TEXT NOT NULL,target TEXT NOT NULL,actor TEXT NOT NULL,created INTEGER NOT NULL,UNIQUE(slot,target,actor));
    CREATE TABLE IF NOT EXISTS evidence_reviews(id TEXT PRIMARY KEY,event TEXT NOT NULL REFERENCES evidence_events(id),conclusion TEXT NOT NULL,note TEXT NOT NULL,created INTEGER NOT NULL,reviewer TEXT NOT NULL);`);
  db.exec('CREATE TABLE IF NOT EXISTS peer_report_reviews(id TEXT PRIMARY KEY,report TEXT NOT NULL REFERENCES peer_reports(id),conclusion TEXT NOT NULL,note TEXT NOT NULL,created INTEGER NOT NULL,reviewer TEXT NOT NULL)');
  const config=()=>({enabled:false,retentionDays:45,cameraExempt:true,prompts:{},...JSON.parse(db.prepare("SELECT value FROM settings WHERE key='evidenceConfig'").get()?.value||'{}')});
  let lastClean=-Infinity,inflight=0;const tickets=new Map();
  function cleanup(){
    if(now()-lastClean<60000)return;lastClean=now();const cutoff=now()-config().retentionDays*DAY;
    db.prepare("UPDATE evidence_photos SET original=NULL,thumb=NULL,pixels=NULL,sha=NULL,dhash=NULL,deleted=? WHERE deleted IS NULL AND ((status!='committed' AND expires<?) OR (status='committed' AND created<?))").run(now(),now(),cutoff);
    for(const [key,t]of tickets)if(t.expires<now())tickets.delete(key);
  }
  cleanup();
  const timer=setInterval(cleanup,3600000);timer.unref();
  function context(body,d){if(!config().enabled)error('照片佐证尚未启用',409);return getIntent(body,d);}
  function promptFor(intent,d){
    const defaults={duty:['值班室内任一处时间（时钟或电脑时间）'],noon:['值班室内任一处时间（时钟或电脑时间）'],night:['当前脏板擦状态'],wash:['当前脏板擦状态']};
    const choices=config().prompts['station:'+intent.s.station]||config().prompts[intent.s.kind]||defaults[intent.s.kind];
    let r=db.prepare('SELECT prompt FROM evidence_prompts WHERE slot=? AND device=? AND action=?').get(intent.s.id,d.token,intent.action);
    // Refresh obsolete prompts for future submissions, preserving prompts saved
    // on existing evidence photos as their original audit context.
    if(!r||!choices.some(c=>r.prompt==='请拍照 / 上传一张图片：'+c)){
      const prompt='请拍照 / 上传一张图片：'+choices[randomInt(choices.length)];
      db.prepare('INSERT INTO evidence_prompts VALUES (?,?,?,?) ON CONFLICT(slot,device,action) DO UPDATE SET prompt=excluded.prompt').run(intent.s.id,d.token,intent.action,prompt);r={prompt};
    }return r.prompt;
  }
  function validate(body,d,intent){
    if(!config().enabled)return null;
    const p=db.prepare('SELECT * FROM evidence_photos WHERE id=?').get(String(body.evidenceId||''));
    if(!p||p.device!==d.token||p.slot!==intent.s.id||p.action!==intent.action||p.status!=='draft'||p.expires<=now()||p.deleted)error('请重新选择照片并提交，临时照片已失效',409);
    if(p.flagged&&body.confirmEvidence!==true)error('请确认是否提交本次记录',409);
    if((intent.early||intent.late)&&typeof body.teacherKnown!=='boolean')error(intent.late?'请选择老师是否已知此次迟到':'请选择老师是否已知此次提前离岗');
    const peers=body.absentPeerIds??[];if(!Array.isArray(peers)||peers.length>20||peers.some(id=>!intent.peers.some(p=>p.id===id)))error('同岗申报对象无效');
    return p;
  }
  function commit(p,body,d,intent){
    if(!p)return;
    db.prepare("UPDATE evidence_photos SET status='committed' WHERE id=? AND status='draft'").run(p.id);
    db.prepare('INSERT INTO evidence_events VALUES (?,?,?,?,?,?,?,?)').run(randomUUID(),p.slot,p.action,p.id,d.person,d.token,now(),(intent.early||intent.late)?(body.teacherKnown?1:0):null);
    report(body,d,intent);
  }
  function link(p,d,slot,action,known=null){
    db.prepare('INSERT INTO evidence_events VALUES (?,?,?,?,?,?,?,?)').run(randomUUID(),slot.id,action,p.id,d.person,d.token,now(),known===null?null:known?1:0);
  }
  function report(body,d,intent){for(const target of new Set(body.absentPeerIds||[]))db.prepare('INSERT OR IGNORE INTO peer_reports VALUES (?,?,?,?,?)').run(randomUUID(),intent.s.id,target,d.person,now());}
  function own(d){return db.prepare('SELECT e.id,e.slot,e.action,e.photo,e.created,e.teacherKnown FROM evidence_events e WHERE e.device=? ORDER BY e.created DESC').all(d.token);}
  function adminData(){return {config:config(),events:db.prepare(`SELECT e.id,e.slot,e.actor,e.action,e.photo,e.created,e.teacherKnown,p.prompt,p.source,p.metadata,p.analysis,p.flagged,p.deleted FROM evidence_events e JOIN evidence_photos p ON p.id=e.photo ORDER BY e.created DESC`).all().map(r=>({...r,metadata:JSON.parse(r.metadata),analysis:JSON.parse(r.analysis),reviews:db.prepare('SELECT * FROM evidence_reviews WHERE event=? ORDER BY created DESC,rowid DESC').all(r.id)})),reports:db.prepare('SELECT * FROM peer_reports ORDER BY created DESC').all().map(r=>({...r,reviews:db.prepare('SELECT * FROM peer_report_reviews WHERE report=? ORDER BY created DESC,rowid DESC').all(r.id)}))};}
  function summaries(){
    const map=new Map(),get=id=>{if(!map.has(id))map.set(id,{photoCount:0,evidencePending:false,checkoutAt:null});return map.get(id);};
    const events=db.prepare(`SELECT e.slot,e.action,e.created,e.teacherKnown,p.flagged,(SELECT conclusion FROM evidence_reviews r WHERE r.event=e.id ORDER BY created DESC,rowid DESC LIMIT 1) conclusion FROM evidence_events e JOIN evidence_photos p ON e.photo=p.id`).all();
    const reports=db.prepare(`SELECT p.target,(SELECT conclusion FROM peer_report_reviews r WHERE r.report=p.id ORDER BY created DESC,rowid DESC LIMIT 1) conclusion FROM peer_reports p`).all();
    const reported=new Set(reports.filter(r=>!r.conclusion||r.conclusion==='need_info').map(r=>r.target));
    for(const e of events){const r=get(e.slot);r.photoCount++;if(e.action==='checkout')r.checkoutAt=e.created;if((e.flagged||e.teacherKnown!==null||reported.has(e.slot))&&(!e.conclusion||e.conclusion==='need_info'))r.evidencePending=true;}
    for(const id of reported)get(id).evidencePending=true;
    return map;
  }
  async function handle({path,req,res,body,d,isAdmin,send}){
    cleanup();
    if(path==='/api/admin/evidence'&&req.method==='GET'){send(res,adminData());return true;}
    if(path==='/api/admin/evidence/config'&&req.method==='POST'){
      if(typeof body.enabled!=='boolean')error('请选择是否启用');
      const prompts=body.prompts??config().prompts;
      if(!prompts||typeof prompts!=='object'||Array.isArray(prompts)||Object.keys(prompts).length>100||Object.entries(prompts).some(([k,v])=>!(['duty','noon','night','wash'].includes(k)||/^station:.{1,100}$/.test(k))||!Array.isArray(v)||!v.length||v.length>10||v.some(t=>typeof t!=='string'||!t.trim()||t.length>100)))error('提示配置格式无效；每岗1至10条，每条最多100字');
      // Retention is the user's settled policy; disabling intake must not erase evidence.
      db.prepare("INSERT INTO settings VALUES ('evidenceConfig',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({enabled:body.enabled,retentionDays:45,cameraExempt:true,prompts}));send(res,{ok:true,config:config()});return true;
    }
    if(path==='/api/admin/evidence/review'&&req.method==='POST'){
      if(!['normal','need_info','abnormal'].includes(body.conclusion)||typeof body.note!=='string'||!body.note.trim()||body.note.length>2000)error('请选择复核结论并填写依据（最多2000字）');
      const peer=typeof body.reportId==='string',table=peer?'peer_reports':'evidence_events',id=peer?body.reportId:body.eventId;
      if(!db.prepare('SELECT id FROM '+table+' WHERE id=?').get(String(id)))error('找不到该记录',404);
      db.prepare('INSERT INTO '+(peer?'peer_report_reviews':'evidence_reviews')+' VALUES (?,?,?,?,?,?)').run(randomUUID(),id,body.conclusion,body.note.trim(),now(),'管理员');send(res,{ok:true});return true;
    }
    if(['/api/evidence/image','/api/admin/evidence/image'].includes(path)&&req.method==='GET'){
      const query=new URL(req.url,'http://localhost').searchParams,p=db.prepare('SELECT * FROM evidence_photos WHERE id=?').get(query.get('id')||'');
      if(!p||(!isAdmin&&(!d||p.device!==d.token||p.status!=='committed')))error('照片不存在或无权访问',404);
      if(p.deleted||p.created<now()-45*DAY||!p.original)error('照片已到期清理',410);
      const original=isAdmin&&query.get('variant')==='original';res.writeHead(200,{'Content-Type':original?p.mime:'image/jpeg','Cache-Control':'no-store','Content-Disposition':'inline'});res.end(original?p.original:p.thumb);return true;
    }
    if(!path.startsWith('/api/evidence/'))return false;
    if(!d)error('请先绑定设备',401);
    if(path==='/api/evidence/cancel'&&req.method==='POST'){
      db.prepare("UPDATE evidence_photos SET status='cancelled',expires=0 WHERE id=? AND device=? AND status='draft'").run(String(body.evidenceId),d.token);lastClean=-Infinity;cleanup();send(res,{ok:true});return true;
    }
    if(path==='/api/evidence/report'&&req.method==='POST'){
      const intent=context({...body,action:'report'},d);const ids=body.absentPeerIds;
      if(!Array.isArray(ids)||!ids.length||ids.length>20||ids.some(id=>!intent.peers.some(p=>p.id===id)))error('请选择有效的同岗人员');
      report(body,d,intent);send(res,{ok:true,message:'同岗情况已提交'});return true;
    }
    if(path==='/api/evidence/context'&&req.method==='POST'){
      const intent=context(body,d);send(res,{prompt:promptFor(intent,d),closesAt:intent.closesAt,early:intent.early,late:!!intent.late,roundSlots:intent.roundSlots?.map(s=>({start:s.start,end:s.end})),peers:intent.peers,retentionDays:45});return true;
    }
    if(path==='/api/evidence/camera-ticket'&&req.method==='POST'){
      const intent=context(body,d),id=randomUUID();tickets.set(id,{device:d.token,slot:intent.s.id,action:intent.action,expires:now()+90000});send(res,{ticket:id});return true;
    }
    if(path==='/api/evidence/prepare'&&req.method==='POST'){
      if(inflight>=2)error('图片处理中，请稍后再试',429);
      const intent=context(body,d);const pending=db.prepare("SELECT COUNT(*) AS n FROM evidence_photos WHERE device=? AND status='draft' AND deleted IS NULL AND expires>?").get(d.token,now()).n;if(pending>=3)error('有未提交照片，请返回取消或等待15分钟过期',429);
      if(typeof body.image!=='string'||!body.image.length||body.image.length>Math.ceil(MAX_BYTES/3)*4||body.image.length%4||!/^[A-Za-z0-9+/]*={0,2}$/.test(body.image))error('照片数据无效或超过6MB');
      const original=Buffer.from(body.image,'base64');inflight++;let a;try{a=await analyzeImage(original,now());}finally{inflight--;}
      // Async decoding may have crossed the deadline. Check again before storing.
      context(body,d);
      const ticket=tickets.get(body.cameraTicket);const camera=body.source==='camera'&&ticket&&ticket.device===d.token&&ticket.slot===intent.s.id&&ticket.action===intent.action&&ticket.expires>=now();
      if(body.source==='camera'&&!camera)error('拍摄会话已失效，请重新拍摄');if(camera)tickets.delete(body.cameraTicket);
      const analysis={version:'exif-dhash32-v1',mode:camera?'camera_flow_exempt':'upload_exif_then_fallback',time:a.metadata.time,candidates:[],notes:[],trialThreshold:{hamming:4,mae:0.045,calibrated:false}},issues=[];
      if(!camera){
        if(a.metadata.time.state==='conflict')issues.push(a.metadata.time.reason);
        if(a.metadata.time.state!=='matched'){
          const history=db.prepare("SELECT id,sha,dhash,pixels,variance FROM evidence_photos WHERE status='committed' AND deleted IS NULL AND created>=? AND dhash IS NOT NULL").all(now()-45*DAY);
          for(const row of history){const match=nearDuplicate(a,row);if(match)analysis.candidates.push({photo:row.id,...match});if(analysis.candidates.length>=10)break;}
          if(analysis.candidates.length)issues.push('历史照片存在重复或近重复候选（近重复为试运行线索）');
        }
        const same=a.metadata.model&&db.prepare("SELECT metadata,actor FROM evidence_photos WHERE status='committed' AND actor!=? AND created>=? LIMIT 1000").all(d.person,now()-45*DAY).some(p=>{const m=JSON.parse(p.metadata);return m.model===a.metadata.model&&m.make===a.metadata.make;});
        if(same)analysis.notes.push('其他人员曾使用相同型号；型号相同不代表同一手机，不单独标记');
      }
      analysis.issues=issues;const id=randomUUID(),created=now(),prompt=promptFor(intent,d);
      db.prepare('INSERT INTO evidence_photos VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,intent.s.id,d.token,d.person,intent.action,created,created+900000,'draft',prompt,camera?'camera_flow':'upload',a.mime,original,a.thumb,a.pixels,a.sha,a.dhash,a.variance,JSON.stringify(a.metadata),JSON.stringify(analysis),issues.length?1:0,null);
      send(res,{evidenceId:id,needsConfirmation:issues.length>0,expiresAt:created+900000});return true;
    }
    return false;
  }
  return {handle,config,validate,commit,link,own,cleanup,adminData,summaries,close:()=>clearInterval(timer)};
}
