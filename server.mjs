import {createRecordAdmin} from './record-admin.mjs';
import {currentShifts} from './current-shifts.mjs';
import {createDutyRounds,dutyTime} from './duty-rounds.mjs';
import {initBackfill,withBackfills} from './admin-backfill.mjs';
import http from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { FLOORS, REGION_FLOORS, floorsFor, patrolCount, selectedFloors, day, monday, addDay, bounds, available, latestWashPeriods, normalizePublish } from './domain.mjs';
import {createEvidence} from './evidence.mjs';
const ROOT=dirname(fileURLToPath(import.meta.url));
const ATTENDANCE_SCHEMA=`CREATE TABLE IF NOT EXISTS attendance(slot TEXT PRIMARY KEY,week TEXT NOT NULL,date TEXT NOT NULL,start TEXT NOT NULL,end TEXT NOT NULL,actor TEXT NOT NULL,actorName TEXT NOT NULL,scheduled TEXT NOT NULL,scheduledName TEXT NOT NULL,device TEXT NOT NULL,kind TEXT NOT NULL,floor TEXT,started INTEGER NOT NULL,completed INTEGER,substitute INTEGER NOT NULL,region TEXT NOT NULL DEFAULT '未分区',scope TEXT NOT NULL DEFAULT '*', UNIQUE(date,start,end,actor,scope),UNIQUE(date,start,end,device,scope));`;
export function createApp({dataDir=resolve(ROOT,'data'),now=()=>Date.now()}={}) {
  mkdirSync(dataDir,{recursive:true});
  const db=new DatabaseSync(resolve(dataDir,'attendance.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS weeks(week TEXT PRIMARY KEY,body TEXT NOT NULL,published INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS devices(token TEXT PRIMARY KEY,code TEXT UNIQUE NOT NULL,person TEXT NOT NULL,created INTEGER NOT NULL,ip TEXT NOT NULL,agent TEXT NOT NULL);
    ${ATTENDANCE_SCHEMA}`);
  if(!db.prepare('PRAGMA table_info(attendance)').all().some(c=>c.name==='region')){
    db.exec('BEGIN IMMEDIATE; ALTER TABLE attendance RENAME TO attendance_legacy_v1;'+ATTENDANCE_SCHEMA+`INSERT INTO attendance SELECT *, '未分区', '*' FROM attendance_legacy_v1; COMMIT;`);
  }
  initBackfill(db);
  const rounds=createDutyRounds(db,now);
  // Night duties in separate buildings must not consume each other's claim.
  db.prepare("UPDATE attendance SET scope='night:' || region WHERE kind='night' AND scope NOT LIKE 'night:%'").run();
  const sessions=new Map(),limits=new Map();
  const getSetting=k=>db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
  const weekData=()=>{const r=db.prepare('SELECT body FROM weeks WHERE week=?').get(monday(now()));return r?JSON.parse(r.body):null;};
  const allWeeks=()=>db.prepare('SELECT body FROM weeks ORDER BY week DESC').all().map(r=>JSON.parse(r.body));
  const priorWashes=()=>latestWashPeriods(allWeeks(),now());
  // A single authorization/window resolver is shared by photo preparation and final commit.
  function evidenceIntent(body,d){
    const w=weekData(),action=body.action;
    const s=w?.slots.find(s=>s.id===body.slotId)||priorWashes().find(s=>s.id===body.slotId);
    if(!w||!s||!w.personnel.some(p=>p.id===d.person))fail('本人或任务不在可办理名单中',403);
    const r=db.prepare('SELECT * FROM attendance WHERE slot=?').get(s.id),patrol=['noon','night'].includes(s.kind);
    const end=Date.parse(s.date+'T'+s.end+':00+08:00'),midnight=Date.parse(addDay(day(now()),1)+'T00:00:00+08:00');
    let closesAt=s.kind==='wash'?midnight:Math.min(midnight,bounds(s)[1]+(s.kind==='night'?0:1));
    if(body.consecutive===true)fail('连岗须到岗先拍照签到，离岗再拍照签退',409);
    if(['checkout','report'].includes(action)){
      if(s.kind!=='duty'||!r?.completed||r.device!==d.token||s.date!==day(now()))fail('仅本人当日已签到的固定值班可办理离岗或同岗申报',403);
      if(action==='checkout'&&db.prepare("SELECT id FROM evidence_events WHERE slot=? AND action='checkout'").get(s.id))fail('已提交离岗',409);
      if(action==='report'&&(now()<Date.parse(s.date+'T'+s.start+':00+08:00')||now()>end))fail('请在值班时段内提交同岗情况',403);
      closesAt=midnight;
    }else{
      if(!available(s,now())&&!(s.kind==='wash'&&priorWashes().some(p=>p.id===s.id)))fail('不在签到窗口',403);
      if(s.kind==='wash'&&body.region!==s.region)fail('洗板擦只允许同一区域',403);
      if(action==='complete'){
        if(!patrol||!r||r.device!==d.token||r.completed||now()-r.started<600000)fail('巡查需由开始设备等待至少10分钟后完成',403);
      }else if(action==='start'){
        if(patrol)fail('巡查在完成签到时提交照片');
        if(r)fail('此任务已被签到',409);
        if(body.substitute===true?(s.personId===d.person||body.replacementId!==s.personId):s.personId!==d.person)fail('请正确选择本人或替班任务',403);
      }else fail('无效签到操作');
    }
    const peers=s.kind==='duty'&&s.station&&now()>=Date.parse(s.date+'T'+s.start+':00+08:00')&&now()<=end?w.slots.filter(p=>p.id!==s.id&&p.kind==='duty'&&p.region===s.region&&p.station===s.station&&p.date===s.date&&p.personId!==d.person&&p.start<s.end&&p.end>s.start).map(p=>({id:p.id,name:w.personnel.find(x=>x.id===p.personId)?.name||p.personId})):[];
    const round=rounds.get(s.id),roundSlots=s.kind==='duty'&&action==='start'?rounds.plan(w,s,d):[];
    return {w,s,r,action,closesAt,peers,round,roundSlots,late:s.kind==='duty'&&action==='start'&&now()>dutyTime(s,'start'),early:action==='checkout'&&now()<(round?.plannedEnd||end)-600000};
  }
  const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
  const send=(res,value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
  const admin=req=>{const token=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('admin_session='))?.slice(14);return token&&sessions.get(token)>now();};
  const device=req=>db.prepare('SELECT * FROM devices WHERE token=? AND token NOT IN (SELECT token FROM revoked_devices)').get(String(req.headers['x-device-token']||''));
  const evidence=createEvidence({db,now,getIntent:evidenceIntent});
  const recordAdmin=createRecordAdmin(db,now);
  function rate(req,group,max) { const key=group+req.socket.remoteAddress;const t=now();let r=limits.get(key);if(!r||r.until<t){r={count:0,until:t+60000};limits.set(key,r);}if(++r.count>max) fail('请求过于频繁，请稍后再试',429);if(limits.size>10000)for(const [k,v] of limits)if(v.until<t)limits.delete(k); }
  const handler=async(req,res,adminSurface)=>{
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Frame-Options','SAMEORIGIN');
    try {
      const path=new URL(req.url,'http://localhost').pathname;
      if(!adminSurface&&(path.startsWith('/api/admin/')||!['/','/index.html','/worker.js','/photo.js','/styles.css','/common.js','/pinyin.js','/regions.js','/shared/regions.js','/api/status','/api/roster','/api/register','/api/tasks','/api/checkin','/api/evidence/context','/api/evidence/prepare','/api/evidence/cancel','/api/evidence/image','/api/evidence/camera-ticket','/api/evidence/report'].includes(path)))fail('页面不存在',404);
      if(req.method==='POST') {
        if(req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`&&req.headers.origin!==`https://${req.headers.host}`) fail('禁止跨站请求',403);
        if(!String(req.headers['content-type']).startsWith('application/json')) fail('需要 JSON 请求',415);
      }
      let body={};
      if(req.method==='POST') {let raw='';const limit=path==='/api/evidence/prepare'?9*1024*1024:4*1024*1024;for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>limit)fail('请求过大',413);}try{body=JSON.parse(raw||'{}');}catch{fail('JSON 格式无效');}}
      if(path==='/api/status'&&req.method==='GET') return send(res,{now:now(),date:day(now()),week:monday(now()),configured:!!getSetting('admin'),admin:!!admin(req),floors:FLOORS,regionFloors:REGION_FLOORS,workerPort:Number(process.env.PORT||3180)});
      if(path==='/api/admin/setup'&&req.method==='POST') {
        if(getSetting('admin')) fail('管理员已设置',409);
        if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress))fail('首次设置请在主机打开 localhost',403);
        if(typeof body.password!=='string'||body.password.length<10||body.password.length>200)fail('管理员密码至少 10 位，最多 200 位');
        const salt=randomBytes(16).toString('hex');db.prepare('INSERT INTO settings VALUES (?,?)').run('admin',JSON.stringify({salt,hash:scryptSync(body.password,salt,64).toString('hex')}));return send(res,{ok:true});
      }
      if(path==='/api/admin/login'&&req.method==='POST') {
        rate(req,'login',10);const cfg=getSetting('admin');if(!cfg)fail('请先在主机设置管理员',403);
        const {salt,hash}=JSON.parse(cfg);if(typeof body.password!=='string'||body.password.length>200||!timingSafeEqual(Buffer.from(hash,'hex'),scryptSync(body.password,salt,64)))fail('密码不正确',401);
        const token=randomBytes(32).toString('hex');for(const [k,v] of sessions)if(v<now())sessions.delete(k);sessions.set(token,now()+8*3600000);res.setHeader('Set-Cookie',`admin_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`);return send(res,{ok:true});
      }
      if(path.startsWith('/api/admin/')) {
        if(!admin(req))fail('请登录后台',401);
        if(req.method==='POST'&&await recordAdmin.handle(path,body,value=>send(res,value)))return;
        if(await evidence.handle({path,req,res,body,isAdmin:true,send}))return;
        if(path==='/api/admin/logout'&&req.method==='POST'){res.setHeader('Set-Cookie','admin_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');return send(res,{ok:true});}
        if(path==='/api/admin/library'&&req.method==='GET')return send(res,JSON.parse(getSetting('library')||'null'));
        if(path==='/api/admin/library'&&req.method==='POST') {
          if(!Array.isArray(body.personnel)||!Array.isArray(body.templateLibrary))fail('需要人员与模板数组');
          db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('library',JSON.stringify(body));return send(res,{ok:true});
        }
        if(path==='/api/admin/current'&&req.method==='GET'){
          const summaries=evidence.summaries(),w=weekData();
          const records=withBackfills(db,w?[w]:[],db.prepare('SELECT * FROM attendance WHERE date=?').all(day(now())).map(r=>rounds.decorate({...r,...summaries.get(r.slot)})));
          return send(res,currentShifts(w,records,now()));
        }
        if(path==='/api/admin/data'&&req.method==='GET') {
          const weeks=db.prepare('SELECT week,body,published FROM weeks ORDER BY week DESC').all().map(r=>({...JSON.parse(r.body),publishedAt:r.published}));
          const devices=db.prepare('SELECT d.code,d.person,d.created,d.ip,d.agent,c.client FROM devices d LEFT JOIN device_clients c ON c.token=d.token WHERE d.token NOT IN (SELECT token FROM revoked_devices) ORDER BY d.created DESC').all();
          const risks=[];const byClient=Map.groupBy(devices.filter(d=>d.client),d=>d.client);
          for(const ds of byClient.values())if(new Set(ds.map(d=>d.person)).size>1)risks.push({level:'需核实',people:[...new Set(ds.map(d=>d.person))],codes:ds.map(d=>d.code),reason:'同一浏览器标识绑定了不同人员；请人工核实'});
          const evidenceSummary=evidence.summaries();return send(res,{week:monday(now()),now:now(),schedule:weekData(),weeks,records:withBackfills(db,weeks,db.prepare('SELECT a.*,d.code FROM attendance a JOIN devices d ON a.device=d.token ORDER BY started DESC').all().map(({device,...r})=>rounds.decorate({...r,activityWeek:monday(r.started),...(evidenceSummary.get(r.slot)||{photoCount:0,evidencePending:false,checkoutAt:null})}))),devices:devices.map(({client,...d})=>d),risks,deleted:recordAdmin.list()});
        }
        if(path==='/api/admin/publish'&&req.method==='POST') {
          const data=normalizePublish(body,now());const old=weekData();
          const used=db.prepare('SELECT slot FROM attendance WHERE week=? UNION SELECT slot FROM admin_backfills WHERE week=?').all(data.week,data.week);
          for(const {slot} of used) {const a=old?.slots.find(s=>s.id===slot),b=data.slots.find(s=>s.id===slot);if(!a||!b||a.kind!==b.kind||a.region!==b.region||(a.station||'')!==(b.station||'')||a.kind==='night'&&patrolCount(a)!==patrolCount(b))fail('已有签到的任务不允许删除或修改时间/类型/区域/岗位标识/晚巡数量',409);}
          if(used.length&&old.personnel.some(p=>data.personnel.find(x=>x.id===p.id)?.name!==p.name))fail('已有签到后不能移除或改名原人员',409);
          db.prepare('INSERT INTO weeks VALUES (?,?,?) ON CONFLICT(week) DO UPDATE SET body=excluded.body,published=excluded.published').run(data.week,JSON.stringify(data),now());return send(res,{ok:true,count:data.slots.length});
        }
        fail('接口不存在',404);
      }
      if(path.startsWith('/api/evidence/')){rate(req,'evidence',40);if(await evidence.handle({path,req,res,body,d:device(req),isAdmin:false,send}))return;}
      if(path==='/api/roster'&&req.method==='GET')return send(res,{personnel:weekData()?.personnel||[]});
      if(path==='/api/register'&&req.method==='POST') {
        rate(req,'register',30);if(device(req))fail('该设备已绑定',409);
        const person=weekData()?.personnel.find(p=>p.id===body.personId);if(!person)fail('请从当周名单选择本人');
        const token=randomBytes(32).toString('hex'),code='CK-'+randomUUID().slice(0,8).toUpperCase();
        db.prepare('INSERT INTO devices VALUES (?,?,?,?,?,?)').run(token,code,person.id,now(),req.socket.remoteAddress,String(req.headers['user-agent']||'').slice(0,500));if(typeof body.clientId==='string'&&/^[a-f0-9-]{32,64}$/i.test(body.clientId))db.prepare('INSERT INTO device_clients VALUES (?,?)').run(token,body.clientId);return send(res,{token,code,name:person.name});
      }
      if(path==='/api/tasks'&&req.method==='GET') {
        const d=device(req);if(!d)fail('请先绑定本人姓名',401);const w=weekData();
        const region=new URL(req.url,'http://localhost').searchParams.get('region');if(region&&!['S1','综合楼','未分区'].includes(region))fail('未知区域');
        const own=db.prepare('SELECT * FROM attendance WHERE actor=? AND (date=? OR started>=?)').all(d.person,day(now()),Date.parse(day(now())+'T00:00:00+08:00'));
        const previous=priorWashes().filter(s=>(!region||s.region===region)&&!db.prepare('SELECT completed FROM attendance WHERE slot=?').get(s.id)?.completed&&!db.prepare('SELECT slot FROM admin_backfills WHERE slot=?').get(s.id));
        const reminders=previous.map(s=>({slotId:s.id,personId:s.personId,region:s.region,name:s.personName,date:s.date,canMakeup:!!w}));
        const tasks=[...(w?.slots||[]).filter(s=>(!region||s.region===region)&&available(s,now())),...(w?previous:[])].map(s=>{
          const r=db.prepare('SELECT * FROM attendance WHERE slot=?').get(s.id);const mine=r?.device===d.token;
          const makeup=s.date!==day(now()),midnight=Date.parse(addDay(day(now()),1)+'T00:00:00+08:00');return {...s,floorOptions:floorsFor(s),floorLimit:patrolCount(s),selectedFloors:mine&&r.floor?r.floor.split('、'):[],makeup,closesAt:makeup?midnight:Math.min(midnight,bounds(s)[1]+(['night','wash'].includes(s.kind)?0:1)),duty:mine?rounds.decorate(r).duty:null,roundPlan:s.kind==='duty'&&!r&&s.personId===d.person&&evidence.config().enabled?rounds.plan(w,s,d).map(x=>({id:x.id,start:x.start,end:x.end})):null,windowLabel:s.kind==='night'?'20:55 — 22:30':s.kind==='wash'?'全天签到':null,personName:s.personName||w.personnel.find(p=>p.id===s.personId)?.name||'',state:r?(r.completed?'completed':'waiting'):'ready',mine,canComplete:!!(mine&&!r.completed&&now()-r.started>=600000),readyAt:mine?r.started+600000:null,floor:mine?r.floor:null};
        });return send(res,{now:now(),date:day(now()),week:monday(now()),published:!!w,code:d.code,personId:d.person,name:w?.personnel.find(p=>p.id===d.person)?.name||'名单外人员',evidence:evidence.config(),evidenceEvents:evidence.own(d),tasks,reminders,replacementPersonnel:previous.map(s=>({id:s.personId,name:s.personName})),own:own.map(({device,...r})=>rounds.decorate({...r,canAct:device===d.token}))});
      }
      if(path==='/api/checkin'&&req.method==='POST') {
        rate(req,'checkin',60);const d=device(req);if(!d)fail('请先绑定设备',401);
        if(body.evidenceId&&!evidence.config().enabled)fail('照片收集设置已改变，请返回刷新任务后再办理',409);
        if(body.action==='checkout'){
          if(!evidence.config().enabled)fail('离岗功能尚未启用',409);
          db.exec('BEGIN IMMEDIATE');try{const intent=evidenceIntent(body,d),p=evidence.validate(body,d,intent);
            evidence.commit(p,body,d,intent);
            if(intent.round){
              rounds.finish(intent.round,body.teacherKnown);
              for(const slot of rounds.members(intent.round.id))if(slot!==intent.s.id)evidence.link(p,d,{id:slot},'checkout',intent.early?body.teacherKnown:null);
            }
            db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}return send(res,{ok:true,message:'签退已成功提交'});
        }
        const w=weekData(),previous=priorWashes().find(s=>s.id===body.slotId),s=previous||w?.slots.find(x=>x.id===body.slotId);if(!w||!s||(!previous&&!available(s,now())))fail('不在签到窗口：仅当前任务或本区域上期未完成的洗抹布任务可签',403);
        if(s.kind==='wash'&&body.region!==s.region)fail('洗板擦只允许签到或补签当前选择的同一区域',403);
        const actor=w.personnel.find(p=>p.id===d.person),target=previous?{id:s.personId,name:s.personName}:w.personnel.find(p=>p.id===s.personId);if(!actor)fail('本人不在当前周名单',403);
        if(db.prepare('SELECT slot FROM admin_backfills WHERE slot=?').get(s.id))fail('此任务已由管理员补录',409);
        const existing=db.prepare('SELECT * FROM attendance WHERE slot=?').get(s.id);
        if(body.action==='complete') {
          if(!['night','noon'].includes(s.kind))fail('该任务无需巡查完成步骤');
          if(!existing||existing.device!==d.token)fail('请先选择楼层开始巡查',403);
          if(existing.completed)fail('该任务已经签到完成',409);
          if(now()-existing.started<600000)fail('巡查开始至少 10 分钟后才能完成',403);
          db.exec('BEGIN IMMEDIATE');try{const intent=evidence.config().enabled?evidenceIntent(body,d):null,p=intent?evidence.validate(body,d,intent):null;db.prepare('UPDATE attendance SET completed=? WHERE slot=? AND completed IS NULL').run(now(),s.id);if(p)evidence.commit(p,body,d,intent);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}return send(res,{ok:true,message:'巡查签到完成'});
        }
        if(body.action!=='start')fail('无效签到操作');
        if(existing)fail('此任务已被签到或已开始巡查',409);
        const sub=body.substitute===true;
        if(sub?(s.personId===d.person||body.replacementId!==s.personId):(s.personId!==d.person))fail('请正确选择本人任务或替班人员',403);
        const patrol=['noon','night'].includes(s.kind),chosen=patrol?selectedFloors(s,body):[];
        db.exec('BEGIN IMMEDIATE');try {const intent=!patrol&&evidence.config().enabled?evidenceIntent(body,d):null,p=intent?evidence.validate(body,d,intent):null;db.prepare('INSERT INTO attendance VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(s.id,s.sourceWeek||w.week,s.date,s.start,s.end,d.person,actor.name,s.personId,target.name,d.token,s.kind,patrol?chosen.join('、'):null,now(),patrol?null:now(),sub?1:0,s.region||'未分区',s.kind==='night'?'night:'+(s.region||'未分区'):s.kind==='wash'?s.region||'未分区':'*');if(p){evidence.commit(p,body,d,intent);if(s.kind==='duty'){
          const group=intent.roundSlots;
          for(const next of group.slice(1)){
            db.prepare('INSERT INTO attendance VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(next.id,w.week,next.date,next.start,next.end,d.person,actor.name,next.personId,actor.name,d.token,'duty',null,now(),now(),0,next.region||'未分区','*');
            evidence.link(p,d,next,'start',intent.late?body.teacherKnown:null);
          }
          rounds.start(group,d,body.teacherKnown);
        }}db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');if(String(e).includes('UNIQUE'))fail('本人或本设备在此时段只能签到一次（洗板擦按区域分别记录）',409);throw e;}
        return send(res,{ok:true,message:patrol?'已开始巡查，至少 10 分钟后回来完成签到':'签到成功'});
      }
      if(path.startsWith('/api/'))fail('接口不存在',404);
      if(req.method!=='GET')fail('方法不支持',405);
      if(path.startsWith('/template/')&&!admin(req)){res.writeHead(302,{Location:'/admin.html'});return res.end();}
      const file=(path==='/'||path==='/admin.html')?'index.html':path==='/parser.js'?'template/assets/js/core.js':decodeURIComponent(path.slice(1)).replace(/^shared\//,'');
      const base=resolve(ROOT,'public',['styles.css','common.js','pinyin.js','regions.js'].includes(file)?'shared':adminSurface?'admin':'worker');const full=resolve(base,file);
      if(!full.startsWith(base+'/')&&!full.startsWith(base+'\\'))fail('禁止访问',403);
      const relative=full.slice(base.length).replaceAll('\\','/').toLowerCase();
      if(relative.startsWith('/template/')&&!admin(req)){res.writeHead(302,{Location:'/admin.html'});return res.end();}
      const content=readFileSync(full);res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8'})[extname(full)]||'application/octet-stream','Cache-Control':'no-store'});res.end(content);
    } catch(e) {if(e.code==='ENOENT')send(res,{error:'页面不存在'},404);else{if(!e.status&&!(e instanceof SyntaxError)&&!String(e.message).match(/排班|名单|任务|人员|当前周|冲突/))console.error(e);send(res,{error:e.status||String(e.message).match(/排班|名单|任务|人员|当前周|冲突/)?e.message:'服务器处理失败'},e.status||400);}}
  };
  const server=http.createServer((req,res)=>handler(req,res,false));
  const adminServer=http.createServer((req,res)=>handler(req,res,true));
  const release=()=>{if(!server.listening&&!adminServer.listening)evidence.close();};server.on('close',release);adminServer.on('close',release);
  return {server,adminServer,db};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const {server,adminServer}=createApp();const port=Number(process.env.PORT||3180),host=process.env.HOST||'0.0.0.0',adminPort=Number(process.env.ADMIN_PORT||3182);
  server.listen(port,host,()=>console.log(`工作人员端：http://本机局域网IP:${port}/（仅签到接口）`));
  adminServer.listen(adminPort,process.env.ADMIN_HOST||'127.0.0.1',()=>console.log(`独立管理后台：http://localhost:${adminPort}/\n首次在主机设置管理员密码；北京时间。后台默认仅主机可访问。`));
}
