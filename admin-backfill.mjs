import {bounds,monday} from './domain.mjs';
export function initBackfill(db){db.exec('CREATE TABLE IF NOT EXISTS admin_backfills(slot TEXT PRIMARY KEY,week TEXT NOT NULL,markedAt INTEGER NOT NULL,reason TEXT NOT NULL)');}
export function applyBackfill(db,cutoff){
 const week=monday(cutoff),row=db.prepare('SELECT body FROM weeks WHERE week=?').get(week);if(!row)throw Error('当前周没有排班');
 const w=JSON.parse(row.body),selected=w.slots.filter(s=>{const end=bounds(s)[1];return (['night','wash'].includes(s.kind)?cutoff>=end:cutoff>end)&&!db.prepare('SELECT completed FROM attendance WHERE slot=?').get(s.id)?.completed&&!db.prepare('SELECT slot FROM admin_backfills WHERE slot=?').get(s.id);});
 db.exec('BEGIN IMMEDIATE');try{for(const s of selected)db.prepare('INSERT INTO admin_backfills VALUES (?,?,?,?)').run(s.id,week,cutoff,'用户授权：当前周签到窗口已结束任务批量标记');db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
 return {week,cutoff,count:selected.length,regions:Object.fromEntries([...new Set(selected.map(s=>s.region))].map(region=>[region,selected.filter(s=>s.region===region).length]))};
}
export function withBackfills(db,weeks,records){
 const byId=new Map(records.map(r=>[r.slot,r]));
 for(const mark of db.prepare('SELECT * FROM admin_backfills').all()){
  const w=weeks.find(w=>w.week===mark.week),s=w?.slots.find(s=>s.id===mark.slot);if(!s||byId.get(s.id)?.completed)continue;
  const original=byId.get(s.id);byId.set(s.id,{...s,slot:s.id,week:w.week,activityWeek:w.week,actor:null,actorName:'',scheduled:s.personId,scheduledName:w.personnel.find(p=>p.id===s.personId)?.name||'',started:null,substitute:0,code:'',floor:null,...original,completed:true,adminBackfill:true,markedAt:mark.markedAt,backfillReason:mark.reason});
 }
 return [...byId.values()];
}
