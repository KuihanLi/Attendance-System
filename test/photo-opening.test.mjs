import {test} from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../public/worker/photo.js',import.meta.url),'utf8').replace(/^import[^\n]*\n/gm,'').replaceAll('export async function','async function');
for(const kind of ['context','unsupported','dialog'])test('照片窗口未打开时保留原因且不调用签到：'+kind,async()=>{
 const calls=[],dialog={innerHTML:'',...(kind==='dialog'?{showModal(){throw Error('dialog failure');}}:{})};
 const ctx=vm.createContext({api:async(url)=>{calls.push(url);if(kind==='context')throw Error('照片接口连接失败');return {prompt:'图片示例',peers:[]};},$:()=>dialog,esc:String});vm.runInContext(source,ctx);
 await assert.rejects(()=>vm.runInContext("submitWithPhoto({action:'start'},'demo')",ctx),e=>e.beforeSubmission===true&&/连接失败|不支持照片窗口|dialog failure/.test(e.message));assert.deepEqual(calls,['/api/evidence/context']);
});
