import {test} from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';
test('手机任务渲染：巡查优先、等待禁用、替班双方与补洗日期',()=>{
const nodes=new Map();const node=id=>{if(!nodes.has(id))nodes.set(id,{value:'',checked:false,innerHTML:'',textContent:'',classList:{toggle(){},add(){},remove(){}},querySelectorAll:()=>[]});return nodes.get(id);};
const ctx=vm.createContext({console,Date,Map,Set,Math,Number,JSON,String,Array,document:{querySelector:node,querySelectorAll:()=>[],addEventListener(){},activeElement:null},localStorage:{getItem:()=>null},$:node,esc:s=>String(s??''),fmtTime:n=>new Date(n).toISOString(),matchSearch:(n,q)=>!q||n.includes(q),api(){throw Error('no network');},notice(){},setInterval(){}});
const src=readFileSync(new URL('../public/worker/worker.js',import.meta.url),'utf8').replace(/^import[^\n]*\n/gm,'').replace(/;load\(\);/,';');
vm.runInContext(src,ctx);const now=Date.now();ctx.fixture={now,published:true,name:'本人',personId:'a',code:'TEST',reminders:[],own:[],tasks:[{id:'wash',personId:'a',date:'2026-11-30',kind:'wash',makeup:true,closesAt:now+3600000,state:'ready'},{id:'patrol',personId:'a',kind:'noon',mine:true,state:'waiting',readyAt:now+600000,closesAt:now+3600000,floor:'3'}]};vm.runInContext('data=fixture;offset=0;render();',ctx);const html=node('#tasks').innerHTML;assert.ok(html.indexOf('data-id="patrol"')<html.indexOf('data-id="wash"'));assert.match(html,/完成签到/);assert.match(html,/disabled/);assert.match(html,/2026-11-30 上期/);assert.match(html,/本人补洗/);
node('#substitute').checked=true;node('#replacement').value='乙';vm.runInContext("roster=[{id:'b',name:'乙'}];render();",ctx);assert.match(node('#scope').textContent,/实际签到：本人 · 应到：乙/);assert.match(node('#tasks').innerHTML,/巡查楼层/);
node('#substitute').checked=false;vm.runInContext('data.tasks=[{id:1,personId:1,kind:"noon",mine:true,state:"completed",closesAt:Date.now()+1000}];data.personId=1;render();',ctx);assert.match(node('#tasks').innerHTML,/已完成签到/);assert.doesNotMatch(node('#tasks').innerHTML,/剩余时间不足/);
vm.runInContext('data.published=false;data.tasks=[];render();',ctx);node('#substitute').checked=false;vm.runInContext('render();',ctx);assert.match(node('#tasks').innerHTML,/本周排班尚未发布/);
});

test('手机切区竞态与断网：迟到旧响应不能覆盖新区域，失败保留已读数据',async()=>{
 const nodes=new Map();const node=id=>{if(!nodes.has(id))nodes.set(id,{value:'',checked:false,innerHTML:'',textContent:'',classList:{toggle(){},add(){},remove(){}},querySelectorAll:()=>[]});return nodes.get(id);};
 const requests=[];const api=url=>url==='/api/roster'?Promise.resolve({personnel:[]}):new Promise((resolve,reject)=>requests.push({resolve,reject}));
 const ctx=vm.createContext({console,Date,Map,Set,Math,Number,JSON,String,Array,Promise,document:{querySelector:node,querySelectorAll:()=>[],addEventListener(){},activeElement:null},localStorage:{getItem:()=>null},$:node,esc:s=>String(s??''),fmtTime:String,matchSearch:()=>true,api,notice(){},setInterval(){}});
 const src=readFileSync(new URL('../public/worker/worker.js',import.meta.url),'utf8').replace(/^import[^\n]*\n/gm,'').replace(/;load\(\);/,';');vm.runInContext(src,ctx);
 vm.runInContext("token='test';selectedRegion='综合楼';var first=load();selectedRegion='S1';var second=load();",ctx);
 const fixture=name=>({now:Date.now(),name,personId:'a',code:'test',tasks:[],own:[],reminders:[]});requests[1].resolve(fixture('新区域'));await ctx.second;requests[0].resolve(fixture('旧区域'));await ctx.first;assert.equal(vm.runInContext('data.name',ctx),'新区域');
 vm.runInContext('var failed=load();',ctx);requests[2].reject(Error('断网'));await ctx.failed;assert.equal(vm.runInContext('data.name',ctx),'新区域');assert.match(node('#sync-state').textContent,/尚未更新/);
});
