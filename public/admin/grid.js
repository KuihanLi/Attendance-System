import {esc} from '../shared/common.js';
import {regionRows} from '../shared/regions.js';
export function rawGridHTML(preview,region,decorate=()=>({})){const grid=preview.rawGrid||[],indices=regionRows(grid,region),starts=new Map(),skip=new Set();if(!indices.length)return '<div class="empty">该模板没有此区域的排版。</div>';let maxC=0;
 for(const r of indices)grid[r].forEach((v,c)=>{if(String(v?.val??v??'').trim())maxC=Math.max(maxC,c);});
 for(const m of preview.rawMerges||[]){starts.set(`${m.s.r},${m.s.c}`,m);if(indices.includes(m.s.r))maxC=Math.max(maxC,m.e.c);for(let r=m.s.r;r<=m.e.r;r++)for(let c=m.s.c;c<=m.e.c;c++)if(r!==m.s.r||c!==m.s.c)skip.add(`${r},${c}`);}
 const col=n=>{let s='';for(n++;n>0;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};
 return '<table class="raw-grid"><thead><tr><th>#</th>'+Array.from({length:maxC+1},(_,c)=>`<th>${col(c)}</th>`).join('')+'</tr></thead><tbody>'+indices.map(r=>`<tr><th>${r+1}</th>`+Array.from({length:maxC+1},(_,c)=>{const key=`${r},${c}`;if(skip.has(key))return '';const m=starts.get(key),d=decorate(key)||{},raw=grid[r]?.[c],value=raw?.val??raw??'';return `<td data-cell="${key}" ${m?`rowspan="${m.e.r-m.s.r+1}" colspan="${m.e.c-m.s.c+1}"`:''} class="${esc(d.className||'')}" ${d.interactive?`data-key="${key}" role="button" tabindex="0" aria-label="查看 ${esc(value)} 签到"`:''}>${esc(value)}${d.note?`<small>${esc(d.note)}</small>`:''}</td>`;}).join('')+'</tr>').join('')+'</tbody></table>';
}
