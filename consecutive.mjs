import {available,day} from './domain.mjs';

// A convenience action, never a shared attendance identity. Only exact adjacent
// scheduled duties at the same post qualify; existing claims remain authoritative.
export function consecutivePlan(db,w,s,d,now){
  if(!w||!s||s.kind!=='duty'||s.personId!==d.person||s.date!==day(now)||!available(s,now)||now<Date.parse(`${s.date}T${s.start}:00+08:00`))return null;
  const previous=w.slots.filter(p=>p.kind==='duty'&&p.id!==s.id&&p.personId===s.personId&&p.date===s.date&&p.region===s.region&&(p.station||'')===(s.station||'')&&p.end===s.start);
  if(previous.length!==1)return null;
  const entries=[previous[0],s].map(slot=>{
    const record=db.prepare('SELECT * FROM attendance WHERE slot=?').get(slot.id);
    const marked=!!db.prepare('SELECT slot FROM admin_backfills WHERE slot=?').get(slot.id);
    const out=!!db.prepare("SELECT id FROM evidence_events WHERE slot=? AND action='checkout'").get(slot.id);
    return {slot,record,eligible:!marked&&(!record||(record.device===d.token&&record.actor===d.person&&!!record.completed))&&!out};
  });
  if(!entries[1].eligible)return null;
  return {entries,slots:entries.filter(e=>e.eligible)};
}
