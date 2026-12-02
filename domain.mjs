import { createHash } from 'node:crypto';
import {regionOf} from './public/shared/regions.js';
export const FLOORS = ['S12','N12','3','4','5'];
export const REGION_FLOORS={'综合楼':FLOORS,S1:['1','2','3','4','5']};
export const floorsFor=s=>REGION_FLOORS[s.region]||FLOORS;
// Published duplicate rows merge by stable task ID; distinct source cells retain
// the number of patrol assignments, without borrowing quota from another region.
export function patrolCount(s){return s.kind==='night'?Math.min(floorsFor(s).length,Math.max(1,new Set(s.sources||[]).size)):1;}
export function selectedFloors(s,body){const values=body.floors??(body.floor?[body.floor]:[]);if(!Array.isArray(values)||!values.length||values.length>patrolCount(s)||new Set(values).size!==values.length||values.some(f=>!floorsFor(s).includes(f)))throw Object.assign(Error('请选择本区域有效楼层，数量不得超过本任务晚巡数量'),{status:400});return floorsFor(s).filter(f=>values.includes(f));}
export function day(now) { return new Date(now+8*3600000).toISOString().slice(0,10); }
export function monday(now) { const d=new Date(day(now)+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7)); return d.toISOString().slice(0,10); }
export function addDay(date,n) { const d=new Date(date+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); }
export function clockValid(s) { return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s); }
export function bounds(s) {
 if(s.kind==='wash')return [Date.parse(`${s.date}T00:00:00+08:00`),Date.parse(`${addDay(s.date,1)}T00:00:00+08:00`)];
 if(s.kind==='night')return [Date.parse(`${s.date}T20:55:00+08:00`),Date.parse(`${s.date}T22:30:00+08:00`)];
 return [Date.parse(`${s.date}T${s.start}:00+08:00`)-600000,Date.parse(`${s.date}T${s.end}:00+08:00`)+600000];
}
export function available(s,now) { const [a,b]=bounds(s);return s.date===day(now)&&now>=a&&(s.kind==='night'||s.kind==='wash'?now<b:now<=b); }
// A period is the most recent scheduled washing date per region, not yesterday.
// Select the date before checking completion, so an older missed period is never substituted for it.
export function latestWashPeriods(weeks,now){const candidates=weeks.flatMap(w=>w.slots.filter(s=>s.kind==='wash'&&s.date<day(now)).map(s=>({...s,sourceWeek:w.week,personName:w.personnel.find(p=>p.id===s.personId)?.name||''})));const dates=new Map();for(const s of candidates)if(!dates.has(s.region)||s.date>dates.get(s.region))dates.set(s.region,s.date);return candidates.filter(s=>s.date===dates.get(s.region));}
export function id(s) { return createHash('sha256').update(JSON.stringify([s.date,s.personId,s.start,s.end,regionOf(s)])).digest('hex').slice(0,24); }
export function normalizePublish(body,now) {
  if(body.week!==monday(now)) throw Error('只允许发布服务器当前周的排班');
  if(!Array.isArray(body.personnel)||!body.personnel.length||body.personnel.length>2000) throw Error('请提供人员名单');
  const personnel=body.personnel.map(p=>({id:String(p.id||'').trim(),name:String(p.name||'').trim()}));
  if(personnel.some(p=>!p.id||!p.name||p.id.length>100||p.name.length>100)||new Set(personnel.map(p=>p.id)).size!==personnel.length||new Set(personnel.map(p=>p.name)).size!==personnel.length) throw Error('名单 ID 和姓名必须非空且唯一');
  if(!Array.isArray(body.slots)||!body.slots.length||body.slots.length>5000) throw Error('排班为空或过大');
  const slots=body.slots.map(raw=>{
    const s={date:raw.date,personId:raw.personId,start:raw.start,end:raw.end,kind:raw.kind,label:String(raw.label||'').slice(0,200),sources:(Array.isArray(raw.sources)?raw.sources:[raw.source]).filter(x=>typeof x==='string'&&x.length<100)};
    s.region=regionOf(raw);
    if(raw.station!==undefined){if(typeof raw.station!=='string'||raw.station.length>100)throw Error('岗位标识最多100字');s.station=raw.station.trim();}
    if(s.kind==='wash'){s.start='00:00';s.end='23:59';}
    if(!personnel.some(p=>p.id===s.personId)||!['duty','noon','night','wash'].includes(s.kind)||!clockValid(s.start)||!clockValid(s.end)||s.end<=s.start) throw Error('每个任务必须有有效人员、类型和同日明确起止时间');
    if(!Array.from({length:7},(_,i)=>addDay(body.week,i)).includes(s.date)) throw Error('排班日期必须在当前周');
    s.id=id(s); return s;
  });
  const seen=new Map();
  for(const s of slots) { const prev=seen.get(s.id); if(prev&&prev.kind!==s.kind) throw Error('同人同时间段存在冲突类型，请先合并'); if(prev)s.sources=[...new Set([...prev.sources,...s.sources])];seen.set(s.id,s); }
  return {week:body.week,personnel,slots:[...seen.values()],template:body.template||null};
}
