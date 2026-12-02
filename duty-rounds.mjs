import {randomUUID} from 'node:crypto';
export const dutyTime=(s,key)=>Date.parse(`${s.date}T${s[key]}:00+08:00`);
export function createDutyRounds(db,now){
 db.exec(`CREATE TABLE IF NOT EXISTS duty_rounds(id TEXT PRIMARY KEY,device TEXT NOT NULL,actor TEXT NOT NULL,plannedStart INTEGER NOT NULL,plannedEnd INTEGER NOT NULL,checkin INTEGER NOT NULL,checkout INTEGER,lateKnown INTEGER,earlyKnown INTEGER);
 CREATE TABLE IF NOT EXISTS duty_round_slots(slot TEXT PRIMARY KEY,round TEXT NOT NULL REFERENCES duty_rounds(id));`);
 const get=slot=>db.prepare('SELECT r.* FROM duty_rounds r JOIN duty_round_slots s ON r.id=s.round WHERE s.slot=?').get(slot);
 const members=id=>db.prepare('SELECT slot FROM duty_round_slots WHERE round=?').all(id).map(x=>x.slot);
 function plan(w,s,d){
  if(s.kind!=='duty')return [];
  const free=p=>!db.prepare('SELECT slot FROM attendance WHERE slot=?').get(p.id)&&!db.prepare('SELECT slot FROM admin_backfills WHERE slot=?').get(p.id);
  const same=p=>p.kind==='duty'&&p.personId===s.personId&&p.date===s.date&&p.region===s.region&&(p.station||'')===(s.station||'');
  const result=[s];
  // Substitutions claim only the explicitly selected task. Never claim a
  // colleague's next shift on their behalf.
  if(s.personId!==d.person)return result;
  for(;;){const candidates=w.slots.filter(p=>same(p)&&p.start===result.at(-1).end);if(candidates.length!==1||!free(candidates[0]))break;result.push(candidates[0]);}
  return result;
 }
 function start(slots,d,teacherKnown){const id=randomUUID(),first=slots[0],last=slots.at(-1),late=now()>dutyTime(first,'start');db.prepare('INSERT INTO duty_rounds VALUES (?,?,?,?,?,?,NULL,?,NULL)').run(id,d.token,d.person,dutyTime(first,'start'),dutyTime(last,'end'),now(),late?(teacherKnown?1:0):null);for(const s of slots)db.prepare('INSERT INTO duty_round_slots VALUES (?,?)').run(s.id,id);return id;}
 function finish(round,teacherKnown){db.prepare('UPDATE duty_rounds SET checkout=?,earlyKnown=? WHERE id=? AND checkout IS NULL').run(now(),now()<round.plannedEnd-600000?(teacherKnown?1:0):null,round.id);}
 function decorate(r){const q=get(r.slot);if(!q)return r;const inAt=q.checkin,outAt=q.checkout,lateMs=Math.max(0,inAt-q.plannedStart),earlyMs=outAt?Math.max(0,q.plannedEnd-outAt):0,late=lateMs>0,early=earlyMs>600000,missing=!outAt&&now()>q.plannedEnd;const state=outAt?['已签退',late?'迟到':'',early?'提前离岗':''].filter(Boolean).join(' · '):[missing?'未签退':'已签到 · 待签退',late?'迟到':''].filter(Boolean).join(' · ');
  return {...r,duty:{id:q.id,slots:members(q.id),plannedStart:q.plannedStart,plannedEnd:q.plannedEnd,checkin:inAt,checkout:outAt,late,early,missing,lateMinutes:Math.ceil(lateMs/60000),earlyMinutes:Math.ceil(earlyMs/60000),lateKnown:q.lateKnown,earlyKnown:q.earlyKnown,state,finished:!!outAt,minutes:outAt?Math.max(0,(outAt-inAt)/60000):null,creditedMinutes:outAt?Math.max(0,(Math.min(outAt,dutyTime(r,'end'))-Math.max(inAt,dutyTime(r,'start')))/60000):null}};
 }
 return {get,members,plan,start,finish,decorate};
}
