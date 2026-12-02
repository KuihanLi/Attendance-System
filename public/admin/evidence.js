import {auditPeople,personAudit} from './person-audit.js';
import {$,esc,api,notice,fmtTime,csv,matchSearch} from './common.js';
let records=null,store=null;
const conclusion={normal:'正常',need_info:'需说明',abnormal:'确认异常'};
const action=a=>({start:'签到',complete:'巡查完成',checkout:'签退'}[a]||a);
const slot=id=>records?.weeks.flatMap(w=>w.slots.map(s=>({...s,week:w.week}))).find(s=>s.id===id);
const person=id=>records?.weeks.flatMap(w=>w.personnel).find(p=>p.id===id)?.name||id;
const attendance=id=>records?.records.find(r=>r.slot===id);
const imageURL=(id,original=false)=>'/api/admin/evidence/image?id='+encodeURIComponent(id)+(original?'&variant=original':'');
const peerLinks=id=>store.reports.filter(r=>r.target===id);
const early=e=>e.teacherKnown!==null;
const timing=e=>e.action==='start'?'迟到':'提前离岗';
const attention=e=>e.flagged||early(e)||peerLinks(e.slot).some(r=>!r.reviews.length||r.reviews[0].conclusion==='need_info');
const status=e=>e.reviews[0]?conclusion[e.reviews[0].conclusion]:attention(e)?'待人工复核':'未标记';

export async function loadEvidenceAdmin(data,region){
  records=data;if(region)$('#evidence-region').value=region;store=await api('/api/admin/evidence');const prev=$('#evidence-week').value;
  $('#evidence-week').innerHTML=data.weeks.map(w=>`<option value="${esc(w.week)}">${esc(w.week)}</option>`).join('');
  if(data.weeks.some(w=>w.week===prev))$('#evidence-week').value=prev;
  $('#evidence-prompts').value=Object.entries(store.config.prompts||{}).map(([k,v])=>k+'='+v.join('|')).join('\n');$('#evidence-enabled').checked=store.config.enabled;$('#evidence-config-state').textContent=(store.config.enabled?'已启用':'尚未启用')+' · 照片45天到期清理 · 临时上传15分钟过期';render();renderAuditPeople();
}
function within(id){const s=slot(id);return s&&s.week===$('#evidence-week').value&&s.region===$('#evidence-region').value;}
function visible(){return !store?[]:store.events.filter(e=>{
  const mode=$('#evidence-filter').value;return within(e.slot)&&matchSearch(person(e.actor),$('#evidence-search').value)&&(mode==='all'||mode==='checkout'&&e.action==='checkout'||mode==='reviewed'&&e.reviews.length||mode==='attention'&&attention(e)&&(!e.reviews.length||e.reviews[0].conclusion==='need_info'));
});}
function reportText(r){const target=attendance(r.target);return target?(target.substitute?'关联任务由 '+target.actorName+' 合法替班签到，不能直接认定原人员在岗':(target.started===r.created?'签到与申报为同一主机时间戳，先后需核实':target.started<r.created?'申报前已有签到':'申报后进行了签到')+' · '+fmtTime(target.started)):'尚无相关签到；申报本身不证明缺勤';}
function render(){
  const events=visible();$('#evidence-count').textContent=$('#evidence-week').value+' · '+$('#evidence-region').value+' · 当前显示 '+events.length+' 条；CSV采用当前周、区域及筛选，不附原图或设备元数据。';
  $('#evidence-list').innerHTML=events.length?'<table><thead><tr><th>人员 / 岗位</th><th>动作 / 提交时间</th><th>线索</th><th>复核状态</th><th>详情</th></tr></thead><tbody>'+events.map(e=>`<tr><td>${esc(person(e.actor))}<br><small>${esc(slot(e.slot)?.station||slot(e.slot)?.label)}</small></td><td>${esc(action(e.action))}<br><small>${esc(fmtTime(e.created))}</small></td><td>${[e.flagged?'图像线索':'',early(e)?timing(e)+'（本人称老师'+(e.teacherKnown?'已知':'未知')+'）':'',peerLinks(e.slot).length?'同岗申报关联':''].filter(Boolean).map(esc).join('<br>')||'—'}</td><td>${esc(status(e))}</td><td><button class="secondary" data-evidence-detail="${esc(e.id)}">查看 / 复核</button></td></tr>`).join('')+'</tbody></table>':'<div class="empty">此范围没有对应照片记录</div>';
  const reports=store.reports.filter(r=>within(r.slot));$('#peer-report-list').innerHTML=reports.map(r=>`<div class="risk"><b>${esc(person(r.actor))} 申报 ${esc(person(slot(r.target)?.personId))} 未到岗</b><p>${esc(fmtTime(r.created))}<br>${esc(reportText(r))}</p><small>${r.reviews[0]?esc(conclusion[r.reviews[0].conclusion]):'尚未复核'}</small><button class="secondary" data-report-detail="${esc(r.id)}">查看 / 复核申报</button></div>`).join('')||'<p class="muted">本周此区域暂无申报。</p>';
}
function reviewForm(reviews){return `<h3>人工复核</h3><p class="muted">只记录判断，不更改签到、不自动扣工时。再次提交会追加记录，保留历史。</p><form id="evidence-review-form"><label>结论<select id="review-conclusion"><option value="normal">正常</option><option value="need_info">需说明</option><option value="abnormal">确认异常</option></select></label><label>判断依据<textarea id="review-note" rows="3" required maxlength="2000"></textarea></label><button>保存复核结论</button></form><div>${reviews.map(r=>`<p><b>${esc(conclusion[r.conclusion])}</b> · ${esc(fmtTime(r.created))}<br>${esc(r.note)}</p>`).join('')||'<p class="muted">暂无复核记录</p>'}</div>`;}
function bindReview(fields){$('#evidence-review-form').onsubmit=async ev=>{ev.preventDefault();const button=ev.currentTarget.querySelector('button');button.disabled=true;try{await api('/api/admin/evidence/review',{...fields,conclusion:$('#review-conclusion').value,note:$('#review-note').value});$('#evidence-dialog').close();const fresh=await api('/api/admin/data');await loadEvidenceAdmin(fresh);document.dispatchEvent(new CustomEvent('evidence-updated',{detail:fresh}));notice('复核结论已保存，原始记录未覆盖');}catch(e){notice(e.message);button.disabled=false;}};}
function openEvent(id){const e=store.events.find(e=>e.id===id);if(!e)return;const s=slot(e.slot),r=attendance(e.slot),meta=e.metadata;
  $('#evidence-dialog').innerHTML=`<div class="section-head"><h2>${esc(person(e.actor))} · ${esc(action(e.action))}</h2><form method="dialog"><button class="secondary">关闭</button></form></div><p>${esc(s?.date)} · ${esc(s?.region)} · ${esc(s?.station||s?.label)}<br>应到：${esc(person(s?.personId))} · 实到：${esc(r?.actorName||person(e.actor))}${r?.substitute?'（替班）':''}<br>主机接收：${esc(fmtTime(e.created))}</p><p>${esc(e.prompt)}</p>${photoComparison(e)}
  <h3>核查线索</h3><p>来源：${e.source==='camera_flow'?'网页相机流程（免额外核验，非硬件认证）':'文件选择上传'}</p><p>${esc(meta.time.reason)}<br>原始时间：${esc(meta.time.raw||'无')} ${esc(meta.time.zone||'')}<br>设备型号：${esc([meta.make,meta.model].filter(Boolean).join(' ')||'无')}</p><ul>${[...(e.analysis.issues||[]),...(e.analysis.notes||[])].map(i=>'<li>'+esc(i)+'</li>').join('')||'<li>没有额外线索</li>'}</ul>
  ${early(e)?'<p>'+timing(e)+'；本人申报老师'+(e.teacherKnown?'已知':'未知')+'，未核实老师是否批准。</p>':''}${peerLinks(e.slot).map(p=>'<p>同岗申报：'+esc(person(p.actor))+' · '+esc(reportText(p))+'</p>').join('')}${reviewForm(e.reviews)}`;
  bindReview({eventId:e.id});$('#evidence-dialog').showModal();
}
function openReport(id){const r=store.reports.find(r=>r.id===id);if(!r)return;$('#evidence-dialog').innerHTML=`<div class="section-head"><h2>同岗未到申报</h2><form method="dialog"><button class="secondary">关闭</button></form></div><p>${esc(person(r.actor))} 申报 ${esc(person(slot(r.target)?.personId))} 未到岗<br>${esc(fmtTime(r.created))}</p><p>${esc(reportText(r))}</p>${store.events.filter(e=>e.slot===r.target).map(e=>`<p><button class="secondary" data-related-evidence="${esc(e.id)}">查看对方${esc(action(e.action))}照片</button></p>`).join('')}${reviewForm(r.reviews)}`;bindReview({reportId:r.id});$('#evidence-dialog').querySelectorAll('[data-related-evidence]').forEach(b=>b.onclick=()=>{$('#evidence-dialog').close();openEvent(b.dataset.relatedEvidence);});$('#evidence-dialog').showModal();}
export function showSlotEvidence(id){const host=$('#slot-info');if(!store)return;const events=store.events.filter(e=>e.slot===id);host.insertAdjacentHTML('beforeend','<h3>照片与离岗</h3>'+(events.map(e=>`<p>${esc(action(e.action))} · ${esc(fmtTime(e.created))} · ${esc(status(e))}<br><button class="secondary" data-slot-evidence="${esc(e.id)}">查看照片 / 复核</button></p>`).join('')||'<p>暂无照片记录（旧记录不补造照片）。</p>'));host.querySelectorAll('[data-slot-evidence]').forEach(b=>b.onclick=()=>{$('#slot-dialog').close();openEvent(b.dataset.slotEvidence);});}
['#evidence-week','#evidence-region','#evidence-filter'].forEach(id=>$(id).onchange=render);$('#evidence-search').oninput=render;
$('#evidence-refresh').onclick=async()=>{try{await loadEvidenceAdmin(await api('/api/admin/data'));}catch(e){notice(e.message);}};
$('#evidence-save-config').onclick=async()=>{if(!confirm('确认'+($('#evidence-enabled').checked?'启用':'关闭')+'照片收集？已提交记录保留，照片45天到期清理。'))return;try{const prompts={};for(const line of $('#evidence-prompts').value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)){const at=line.indexOf('=');if(at<1)throw Error('每行需要用 = 分隔岗位与提示');prompts[line.slice(0,at).trim()]=line.slice(at+1).split('|').map(s=>s.trim()).filter(Boolean);}await api('/api/admin/evidence/config',{enabled:$('#evidence-enabled').checked,prompts});await loadEvidenceAdmin(records);notice('照片收集设置已保存');}catch(e){notice(e.message);}};
$('#evidence-list').onclick=e=>{const b=e.target.closest('[data-evidence-detail]');if(b)openEvent(b.dataset.evidenceDetail);};$('#peer-report-list').onclick=e=>{const b=e.target.closest('[data-report-detail]');if(b)openReport(b.dataset.reportDetail);};
$('#evidence-export').onclick=()=>csv('照片复核_'+$('#evidence-week').value+'_'+$('#evidence-region').value,[['姓名','区域','排班日期','动作','提交时间','图像线索','迟到/提前离岗本人申报','同岗申报关联','复核状态','最新复核依据'],...visible().map(e=>[person(e.actor),slot(e.slot)?.region,slot(e.slot)?.date,action(e.action),fmtTime(e.created),e.flagged?'待核线索':'无',early(e)?timing(e)+' · '+(e.teacherKnown?'老师已知':'老师未知'):'不适用',peerLinks(e.slot).length,status(e),e.reviews[0]?.note||''])]);

export function setEvidenceRegion(region){$('#evidence-region').value=region;if(store)render();}
$('#evidence-region').onchange=()=>{document.dispatchEvent(new CustomEvent('evidence-region-request',{detail:$('#evidence-region').value}));render();};

function photoComparison(e){
 const image=e.deleted?'<p>照片已到期清理，保留提交及复核记录。</p>':'<img class="evidence-image" src="'+imageURL(e.photo)+'" alt="本次提交照片"><p><a href="'+imageURL(e.photo,true)+'" target="_blank" rel="noopener">查看原始照片（可能包含敏感元数据）</a></p>';
 const candidates=e.analysis.candidates||[];return '<div class="candidate-photos"><figure>'+image+'<figcaption>本次提交 · '+esc(fmtTime(e.created))+'</figcaption></figure>'+candidates.map(c=>{const ref=store.events.find(r=>r.photo===c.photo);return '<figure>'+(ref?.deleted?'<p>候选照片已到期清理</p>':'<img class="evidence-image" src="'+imageURL(c.photo)+'" alt="历史相似候选">')+'<figcaption>'+(c.type==='exact'?'文件完全相同':'近重复候选')+' · 距离 '+esc(c.distance)+'<br>归一化像素差 '+Number(c.error).toFixed(4)+(ref?'<br>'+esc(person(ref.actor))+' · '+esc(fmtTime(ref.created)):'')+'</figcaption></figure>';}).join('')+'</div>'+(candidates.length?'<p class="muted">近重复阈值尚未用真实现场样本校准，仅试运行；相同场景不等于旧图复用。裁剪、加水印与高频噪声图可能漏检。</p>':'');
}

$('#peer-report-export').onclick=()=>csv('同岗申报_'+$('#evidence-week').value+'_'+$('#evidence-region').value,[['申报人','被申报人','岗位','区域','申报时间','相关签到情况','复核结论','复核依据'],...store.reports.filter(r=>within(r.slot)).map(r=>[person(r.actor),person(slot(r.target)?.personId),slot(r.slot)?.station,slot(r.slot)?.region,fmtTime(r.created),reportText(r),r.reviews[0]?conclusion[r.reviews[0].conclusion]:'待核实',r.reviews[0]?.note||''])]);

function renderAuditPeople(){
 const previous=$('#audit-person').value,people=auditPeople(records).filter(p=>matchSearch(p.name,$('#audit-person-search').value));
 $('#audit-person').innerHTML='<option value="">请选择人员</option>'+people.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+'</option>').join('');
 if(people.some(p=>p.id===previous))$('#audit-person').value=previous;renderAudit();
}
function auditRows(){const id=$('#audit-person').value;return id?personAudit(records,store,id):[];}
function renderAudit(){
 const id=$('#audit-person').value,rows=auditRows();$('#audit-summary').textContent=id?person(id)+' · 跨周全部区域 · '+rows.length+'项关联任务 · 完成'+rows.filter(x=>x.r?.duty?x.r.duty.finished:x.r?.completed).length+'项 · 过期未完成'+rows.filter(x=>x.r?.duty?.missing||x.state.startsWith('过期')||x.state.startsWith('巡查超时')).length+'项':'请先搜索并明确选择人员';
 $('#audit-export').disabled=!id;
 $('#audit-records').innerHTML=rows.length?'<table><thead><tr><th>日期 / 区域</th><th>关系 / 时段</th><th>应到 / 实到</th><th>状态 / 离岗</th><th>照片与复核</th></tr></thead><tbody>'+rows.map(x=>'<tr><td>'+esc(x.s.date)+'<br>'+esc(x.s.region)+'</td><td>'+esc(x.relation)+'<br>'+esc(x.s.start)+'–'+esc(x.s.end)+'</td><td>应到：'+esc(x.scheduledName)+'<br>实到：'+esc(x.r?.actorName||'—')+'</td><td>'+esc(x.state)+'<br>'+esc(x.checkout?'离岗提交 '+fmtTime(x.checkout.created):x.s.kind==='duty'&&x.r?.completed?'尚无离岗提交':'')+'</td><td>'+ (x.events.map(e=>'<button class="secondary" data-audit-event="'+esc(e.id)+'">'+esc(action(e.action))+' · '+esc(status(e))+'</button>').join(' ')||'暂无照片')+'</td></tr>').join('')+'</tbody></table>':id?'<p class="muted">此人暂无关联任务</p>':'';
 $('#audit-reports').innerHTML=id?store.reports.filter(r=>r.actor===id||slot(r.target)?.personId===id||attendance(r.target)?.actor===id).map(r=>'<p>'+esc(person(r.actor))+' 申报 '+esc(person(slot(r.target)?.personId))+' 未到岗 · '+esc(fmtTime(r.created))+'<br>'+esc(reportText(r))+' <button class="secondary" data-audit-report="'+esc(r.id)+'">查看申报</button></p>').join('')||'<p class="muted">暂无相关申报</p>':'';
}
$('#audit-person-search').oninput=renderAuditPeople;$('#audit-person').onchange=renderAudit;
$('#audit-records').onclick=e=>{const b=e.target.closest('[data-audit-event]');if(b)openEvent(b.dataset.auditEvent);};
$('#audit-reports').onclick=e=>{const b=e.target.closest('[data-audit-report]');if(b)openReport(b.dataset.auditReport);};
$('#audit-export').onclick=()=>csv('人员签到查验_'+person($('#audit-person').value),[['排班周','日期','区域','关系','开始','结束','应到','实到','签到状态','签到开始','签到完成','离岗提交','照片数量','复核结论'],...auditRows().map(x=>[x.week,x.s.date,x.s.region,x.relation,x.s.start,x.s.end,x.scheduledName,x.r?.actorName||'',x.state,fmtTime(x.r?.started),x.r?.adminBackfill?'未记录（管理员补录）':fmtTime(x.r?.duty?x.r.duty.checkout:x.r?.completed),fmtTime(x.checkout?.created),x.events.length,x.events.map(e=>action(e.action)+':'+status(e)).join('；')])]);
