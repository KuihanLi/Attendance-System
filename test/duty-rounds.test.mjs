import {test} from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';import {createDutyRounds} from '../duty-rounds.mjs';
test('轮次边界：不跨区域/岗位/日期/间隔；替班只领取所选任务；准点与提前10分钟',()=>{
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE attendance(slot TEXT);CREATE TABLE admin_backfills(slot TEXT)');let now=Date.parse('2026-12-02T09:00:00+08:00');let rounds=createDutyRounds(db,()=>now);
 const a={id:'1',date:'2026-12-02',personId:'a',region:'综合楼',station:'值班室',kind:'duty',start:'09:00',end:'10:00'},b={...a,id:'2',start:'10:00',end:'11:00'},d={person:'a',token:'token'};
 assert.equal(rounds.plan({slots:[a,b]},a,d).length,2);for(const patch of [{region:'S1'},{station:'其他'},{date:'2026-12-03'},{start:'10:01'},{personId:'b'}])assert.equal(rounds.plan({slots:[a,{...b,...patch}]},a,d).length,1);
 assert.equal(rounds.plan({slots:[a,b]},a,{...d,person:'b'}).length,1);db.prepare('INSERT INTO attendance VALUES (?)').run(b.id);assert.equal(rounds.plan({slots:[a,b]},a,d).length,1);
 const id=rounds.start([a,b],d);rounds=createDutyRounds(db,()=>now);let r=rounds.decorate({...a,slot:a.id});assert.equal(r.duty.id,id);assert.equal(r.duty.late,false);assert.equal(r.duty.lateKnown,null);now=Date.parse('2026-12-02T10:50:00+08:00');rounds.finish(rounds.get(a.id));r=rounds.decorate({...a,slot:a.id});assert.equal(r.duty.early,false);assert.equal(r.duty.earlyMinutes,10);assert.equal(r.duty.creditedMinutes,60);db.close();
});
