// Adapts the original parser's absolute cell slots without inventing missing times.
import {regionOf} from '../shared/regions.js';
export function makeDraft(template,personnel,week){
 const slots=Object.values(template.preview?.cellSlotMap||{});
 const time=text=>{const m=String(text||'').replaceAll('：',':').match(/(\d{1,2}:\d{2})\s*[-—–~～至]\s*(\d{1,2}:\d{2})/);return m?[m[1].padStart(5,'0'),m[2].padStart(5,'0')]:null;};
 const addDay=n=>{const d=new Date(week+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
 return slots.map(s=>{
  const p=personnel.find(p=>p.name===s.personName),text=[s.rowLimit,s.contextLabel,s.typeName].filter(Boolean).join(' '),section=s.sectionLabel||'';
  const kind=s.semanticKind==='wash'||/洗板擦|洗抹布|洗板擦布/.test(text)?'wash':s.semanticKind==='night_patrol'||/晚巡/.test(text)||(/负责人/.test(text)&&/巡视|巡查/.test(section))?'night':/午巡|中午巡视|中午巡查/.test(text+' '+section)?'noon':'duty';
  let range=time(text),timeSource='排班原文';
  if(kind==='wash'){range=['00:00','23:59'];timeSource='洗板擦全天签到';}
  if(!range&&kind==='night'&&(/负责人/.test(text)||s.role==='leader')){
   const ranges=[...new Set(slots.filter(x=>x.sectionLabel===s.sectionLabel&&x.weekday===s.weekday&&x.semanticKind==='night_patrol').map(x=>time(x.rowLimit)).filter(Boolean).map(JSON.stringify))];
   if(ranges.length===1){range=JSON.parse(ranges[0]);timeSource='同区域同日晚巡时段';}
  }
  return {date:addDay(Number(s.weekday)),personId:p?.id||'',name:s.personName,start:range?.[0]||'',end:range?.[1]||'',kind,label:text,source:s.slotKey,enabled:!!range,timeSource:range?timeSource:'缺少明确起止时间',section,region:regionOf(s,template.preview)};
 });
}
