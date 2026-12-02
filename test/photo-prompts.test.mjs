import {test} from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';import {createEvidence} from '../evidence.mjs';
test('四类岗位照片提示及过期缓存更新',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');db.prepare('INSERT INTO settings VALUES (?,?)').run('evidenceConfig',JSON.stringify({enabled:true}));
 const e=createEvidence({db,now:()=>Date.now(),getIntent:b=>({s:{id:b.kind,kind:b.kind},action:b.action,peers:[],early:false})});
 try{for(const kind of ['duty','noon','night','wash'])for(const action of kind==='duty'?['start','checkout']:['complete']){
  db.prepare('INSERT INTO evidence_prompts VALUES (?,?,?,?)').run(kind,'test',action,'请拍照 / 上传一张图片：旧提示');let result;
  await e.handle({path:'/api/evidence/context',req:{method:'POST'},body:{kind,action},d:{token:'test'},send:(_,v)=>{result=v;}});
  assert.equal(result.prompt,'请拍照 / 上传一张图片：'+(['duty','noon'].includes(kind)?'值班室内任一处时间（时钟或电脑时间）':'当前脏板擦状态'));
  assert.equal(db.prepare('SELECT prompt FROM evidence_prompts WHERE slot=? AND action=?').get(kind,action).prompt,result.prompt);
 }}finally{e.close();db.close();}
});
