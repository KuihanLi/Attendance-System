import {day} from './domain.mjs';

export function currentShifts(w,records,now){
  const bySlot=new Map(records.map(r=>[r.slot,r]));
  const tasks=(w?.slots||[]).filter(s=>s.date===day(now)&&(s.kind==='wash'||now>=Date.parse(`${s.date}T${s.start}:00+08:00`)&&now<Date.parse(`${s.date}T${s.end}:00+08:00`))).map(s=>{
    const r=bySlot.get(s.id),person=w.personnel.find(p=>p.id===s.personId)?.name||s.personId;
    return {s,person,actor:r?.actorName||'',floor:r?.floor||'',state:r?.adminBackfill?'管理员补录（实到未记录）':r?.duty?r.duty.state:r?.checkoutAt?'已提交离岗':r?.completed?(r.substitute?'替班已签到':'已签到'):r?(r.substitute?'替班巡查中':'巡查中'):'未签到',checkoutAt:r?.checkoutAt||null};
  });
  return {now,date:day(now),published:!!w,tasks};
}
