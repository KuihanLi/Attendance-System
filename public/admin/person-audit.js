// Exact IDs select people; fuzzy matching is only used to find a selection.
export function auditPeople(data){const people=new Map();for(const w of data.weeks)for(const p of w.personnel)if(!people.has(p.id))people.set(p.id,p);return [...people.values()];}
export function personAudit(data,evidence,id){
 const actual=new Map(data.records.map(r=>[r.slot,r])),seen=new Set(),rows=[];
 for(const w of data.weeks)for(const s of w.slots){const r=actual.get(s.id);if(seen.has(s.id)||(s.personId!==id&&r?.actor!==id))continue;seen.add(s.id);
 const end=s.kind==='wash'?Date.parse(s.date+'T23:59:59.999+08:00'):s.kind==='night'?Date.parse(s.date+'T22:30:00+08:00'):Date.parse(s.date+'T'+s.end+':00+08:00')+600000;
 const expired=s.kind==='night'?data.now>=end:data.now>end;
 const events=evidence.events.filter(e=>e.slot===s.id),checkout=events.find(e=>e.action==='checkout');
 rows.push({s,r,week:w.week,events,checkout,scheduledName:w.personnel.find(p=>p.id===s.personId)?.name||r?.scheduledName||s.personId,relation:s.personId===id?(r?.substitute?'本人任务 · 他人替班':'本人任务'):'替他人签到',state:r?.adminBackfill?'已签到 · 管理员补录':r?.duty?r.duty.state:r?.completed?'已完成':r?(expired?'巡查超时未完成':'巡查中'):expired?'过期未签到':'待签到'});
 }
 return rows.sort((a,b)=>b.s.date.localeCompare(a.s.date)||b.s.start.localeCompare(a.s.start)||a.s.id.localeCompare(b.s.id));
}
