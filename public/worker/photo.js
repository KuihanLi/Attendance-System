import {$,esc,api} from './common.js';

// Originals are read as-is. Thumbnails and EXIF extraction happen on the host.
export async function submitWithPhoto(payload,token){
  try{return await openPhotoSubmission(payload,token);}catch(e){e.beforeSubmission=true;throw e;}
}
async function openPhotoSubmission(payload,token){
  const context=await api('/api/evidence/context',payload,token),reportOnly=payload.action==='report';
  const dialog=$('#photo-dialog');let image='',evidenceId=null,busy=false,previewURL=null;
  dialog.innerHTML=`<div class="section-head"><div><div class="eyebrow">${reportOnly?'同岗情况':payload.action==='checkout'?'拍照签退':'照片佐证'}</div><h2>${reportOnly?'另一同学未到岗':esc(context.prompt.replace(/^请拍照\s*\/\s*上传一张图片：/, '图片示例：'))}</h2></div><button type="button" class="secondary" data-photo-close>返回</button></div>
  ${reportOnly?'':`<div class="photo-actions"><label class="file-picker">选择照片<input id="photo-file" type="file" accept="image/jpeg,image/png,image/webp"></label></div><img id="photo-preview" class="hidden" alt="本次提交照片预览">`}
  ${context.early||context.late?'<fieldset><legend>'+ (context.late?'老师是否已知此次迟到？':'老师是否已知此次提前离岗？')+'</legend><label class="check-label"><input type="radio" name="teacher-known" value="yes">已知</label><label class="check-label"><input type="radio" name="teacher-known" value="no">未知</label></fieldset>':''}
  ${context.peers.length?'<fieldset><legend>同岗情况（可选）</legend>'+context.peers.map(p=>`<label class="check-label"><input type="checkbox" name="absent-peer" value="${esc(p.id)}">${esc(p.name)} 未到岗</label>`).join('')+'</fieldset>':reportOnly?'<p>当前暂无同岗人员。</p>':''}
  <p id="photo-status" role="status"></p><div class="photo-actions"><button id="photo-submit">${reportOnly?'提交同岗情况':'提交'}</button><button type="button" class="secondary" data-photo-close>取消</button></div>`;
  if(typeof dialog.showModal!=='function')throw Error('当前浏览器不支持照片窗口，请更新浏览器或使用新版 Chrome / Edge');
  dialog.showModal();
  const revoke=()=>{if(previewURL)URL.revokeObjectURL(previewURL);previewURL=null;};
  function showImage(base64,url){if(evidenceId)api('/api/evidence/cancel',{evidenceId},token).catch(()=>{});image=base64;evidenceId=null;delete $('#photo-submit').dataset.confirm;$('#photo-preview').src=url;$('#photo-preview').classList.remove('hidden');$('#photo-status').textContent='';$('#photo-submit').textContent='提交';}
  return await new Promise(resolve=>{
    function close(result){revoke();dialog.close();if(evidenceId&&!result)api('/api/evidence/cancel',{evidenceId},token).catch(()=>{});resolve(result);}
    dialog.oncancel=e=>{e.preventDefault();if(!busy)close(null);};
    dialog.querySelectorAll('[data-photo-close]').forEach(b=>b.onclick=()=>{if(!busy)close(null);});
    if(!reportOnly){
      $('#photo-file').onchange=async()=>{
        const file=$('#photo-file').files[0];if(!file)return;
        if(file.size>6*1024*1024){$('#photo-status').textContent='照片超过6MB，请重拍或选择较小照片';return;}
        revoke();
        try{const base64=await new Promise((res,rej)=>{const reader=new FileReader();reader.onload=()=>res(String(reader.result).split(',')[1]);reader.onerror=()=>rej(Error('无法读取照片'));reader.readAsDataURL(file);});previewURL=URL.createObjectURL(file);showImage(base64,previewURL);}catch(e){$('#photo-status').textContent=e.message;}
      };
    }
    $('#photo-submit').onclick=async()=>{
      if(busy)return;
      const teacher=dialog.querySelector('input[name="teacher-known"]:checked');
      if((context.early||context.late)&&!teacher){$('#photo-status').textContent=context.late?'请先选择老师是否已知此次迟到':'请先选择老师是否已知此次提前离岗';return;}
      const absentPeerIds=[...dialog.querySelectorAll('input[name="absent-peer"]:checked')].map(x=>x.value);
      if(reportOnly&&!absentPeerIds.length){$('#photo-status').textContent='请选择未到岗同学，或返回';return;}
      if(!reportOnly&&!image){$('#photo-status').textContent='请先选择一张照片';return;}
      busy=true;dialog.querySelectorAll('button,input').forEach(n=>n.disabled=true);const button=$('#photo-submit');button.textContent='正在提交…';
      try{
        const fields={...payload,absentPeerIds,...(teacher?{teacherKnown:teacher.value==='yes'}:{})};
        if(reportOnly){close(await api('/api/evidence/report',fields,token));return;}
        if(!evidenceId){const r=await api('/api/evidence/prepare',{...payload,image,source:'upload'},token);evidenceId=r.evidenceId;
          if(r.needsConfirmation){$('#photo-status').textContent='是否提交本次记录？';button.dataset.confirm='yes';button.textContent='确认提交';return;}}
        const r=await api('/api/checkin',{...fields,evidenceId,confirmEvidence:button.dataset.confirm==='yes'},token);close({...r,message:'已成功提交'});
      }catch(e){
        if(e.message.includes('请选择老师是否已知此次迟到')&&!context.late){context.late=true;button.insertAdjacentHTML('beforebegin','<fieldset><legend>老师是否已知此次迟到？</legend><label><input type="radio" name="teacher-known" value="yes">已知</label><label><input type="radio" name="teacher-known" value="no">未知</label></fieldset>');}
        // A lost response must not become a second claim. Reconcile the durable
        // receipt before offering any retry, using the exact uploaded photo ID.
        if(evidenceId){try{const receipt=await api('/api/tasks?region='+encodeURIComponent(payload.region),undefined,token);if(receipt.evidenceEvents?.some(ev=>ev.photo===evidenceId&&ev.slot===payload.slotId&&ev.action===payload.action)){close({ok:true,message:'已成功提交（已核对主机回执）'});return;}}catch{}}
        $('#photo-status').textContent=e.message+'。若网络结果未知，请返回刷新并核对今日记录后再办理。';button.textContent='重试提交';}
      finally{busy=false;if(dialog.open){dialog.querySelectorAll('button,input').forEach(n=>n.disabled=false);}}
    };
  });
}

export async function showOwnPhoto(id,token){
  const dialog=$('#photo-view-dialog');let url=null;
  try{const r=await fetch('/api/evidence/image?id='+encodeURIComponent(id),{headers:{'X-Device-Token':token}});if(!r.ok){const body=await r.json();throw Error(body.error);}url=URL.createObjectURL(await r.blob());dialog.innerHTML='<h2>已提交照片</h2><img class="evidence-image" alt="签到佐证照片" src="'+url+'"><form method="dialog"><button>关闭</button></form>';dialog.onclose=()=>{if(url)URL.revokeObjectURL(url);};dialog.showModal();}catch(e){throw e;}
}
