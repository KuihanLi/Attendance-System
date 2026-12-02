export const $=s=>document.querySelector(s);
// Same matching algorithm as the original working-hours app.
export function matchSearch(name,q){if(!q)return true;const ql=q.toLowerCase().trim();if(!ql)return true;if(name.toLowerCase().includes(ql))return true;try{const lib=window.pinyinPro;if(lib){const initials=lib.pinyin(name,{pattern:'first',toneType:'none',separator:''});if(initials.toLowerCase().includes(ql))return true;const full=lib.pinyin(name,{toneType:'none',separator:''});if(full.toLowerCase().includes(ql))return true;}}catch{}return false;}
export const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const fmtTime=t=>t?new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—';
export function notice(s){$('#notice').textContent=s;}
export async function api(url,body,token){const r=await fetch(url,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{'X-Device-Token':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});const data=await r.json();if(!r.ok)throw Error(data.error||'请求失败');return data;}
export function csv(name,rows){const text='\ufeff'+rows.map(row=>row.map(v=>'"'+String(v??'').replace(/^[=+@\-\t\r]/,"'$&").replaceAll('"','""')+'"').join(',')).join('\r\n');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));a.download=name+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}
