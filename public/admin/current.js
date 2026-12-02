import {$,esc,api,fmtTime} from './common.js';
let region='综合楼',snapshot=null,pending=false;
export function setCurrentRegion(value){region=value;render();}
export async function refreshCurrent(){
  if(pending)return;pending=true;
  try{snapshot=await api('/api/admin/current');render();}
  catch(e){$('#current-updated').textContent='刷新失败，以下不是实时数据：'+e.message;}
  finally{pending=false;}
}
function render(){
  if(!snapshot)return;
  const rows=snapshot.tasks.filter(x=>x.s.region===region),people=new Set(rows.map(x=>x.s.personId));
  $('#current-updated').textContent=region+' · 北京时间 '+fmtTime(snapshot.now)+' · 每15秒更新';
  $('#current-count').innerHTML=[['当前任务',rows.length],['当日/当前应到人数',people.size],['未签到任务',rows.filter(x=>x.state==='未签到').length]].map(([name,n])=>'<div class="stat"><small>'+name+'</small><b>'+n+'</b></div>').join('');
  const groups=Map.groupBy(rows,x=>[x.s.start,x.s.end,x.s.kind,x.s.station||''].join('|'));
  $('#current-list').innerHTML=[...groups.values()].map(group=>'<h3>'+esc(group[0].s.start)+'–'+esc(group[0].s.end)+' · '+esc({duty:'值班',night:'晚巡',noon:'午巡',wash:'洗板擦'}[group[0].s.kind])+(group[0].s.station?' · '+esc(group[0].s.station):'')+'</h3><table><thead><tr><th>应在岗人员</th><th>签到人员</th><th>记录状态</th><th>巡查楼层</th></tr></thead><tbody>'+group.map(x=>'<tr><td>'+esc(x.person)+'</td><td>'+esc(x.actor||'—')+'</td><td>'+esc(x.state)+(x.checkoutAt?'<br><small>'+esc(fmtTime(x.checkoutAt))+'</small>':'')+'</td><td>'+esc(x.floor||'—')+'</td></tr>').join('')+'</tbody></table>').join('')||'<div class="empty">'+(snapshot.published?'当前区域没有正在进行的班次':'本周排班尚未发布')+'</div>';
}
$('#current-refresh').onclick=refreshCurrent;
setInterval(()=>{if(!$('#console').classList.contains('hidden')&&!$('#current').classList.contains('hidden'))refreshCurrent();},15000);
