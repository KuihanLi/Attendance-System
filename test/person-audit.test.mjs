import {test} from 'node:test';import assert from 'node:assert/strict';
import {personAudit,auditPeople} from '../public/admin/person-audit.js';
test('人员查验包含跨周无照片任务、替人与被替班，不合并相近姓名',()=>{
 const slot=(id,personId,date)=>({id,personId,date,region:'S1',start:'12:00',end:'13:00',kind:'duty'});
 const data={now:Date.parse('2026-12-02T15:00:00+08:00'),weeks:[{week:'2026-11-30',personnel:[{id:'a',name:'冉彦祺'},{id:'b',name:'冉彦琪'}],slots:[slot('own','a','2026-12-01'),slot('sub','b','2026-12-02'),slot('other','b','2026-12-03')]},{week:'2026-11-23',personnel:[{id:'a',name:'冉彦祺'}],slots:[slot('old','a','2026-11-24')]}],records:[{slot:'own',actor:'b',actorName:'冉彦琪',substitute:1,completed:1},{slot:'sub',actor:'a',actorName:'冉彦祺',substitute:1,completed:1}]};
 const e={events:[{id:'p',slot:'sub',action:'checkout',created:2}],reports:[]},rows=personAudit(data,e,'a');
 assert.equal(auditPeople(data).length,2);assert.equal(rows.length,3);assert.equal(rows[0].relation,'替他人签到');assert.equal(rows[0].checkout.id,'p');assert.equal(rows[1].relation,'本人任务 · 他人替班');assert.equal(rows[2].state,'过期未签到');assert.equal(rows[2].events.length,0);
});
