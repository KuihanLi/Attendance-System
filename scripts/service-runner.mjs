import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const [release,dataDir,configJSON]=process.argv.slice(2),config=JSON.parse(configJSON||'{}');
let app,active=false,closing=false;
async function close(){if(closing)return;closing=true;if(!app)return process.exit(0);await Promise.all([app.server,app.adminServer].map(s=>new Promise(r=>{if(!s.listening)return r();s.close(r);s.closeIdleConnections();})));app.db.close();process.exit(0);}
process.on('message',m=>{if(m==='activate'){active=true;process.send?.({type:'active'});}if(m==='stop')close();});
process.on('disconnect',close);process.on('SIGTERM',close);process.on('SIGINT',close);
try{
 const {createApp}=await import(pathToFileURL(path.join(release,'server.mjs')));
 app=createApp({dataDir});
 for(const server of [app.server,app.adminServer]){
  const handler=server.listeners('request')[0];server.removeAllListeners('request');
  server.on('request',(req,res)=>{if(!active&&req.url!=='/api/status'){res.writeHead(503,{'Retry-After':'5'});return res.end('Updating; retry shortly.');}handler(req,res);});
 }
 await Promise.all([[app.server,config.port??3180,config.host||'0.0.0.0'],[app.adminServer,config.adminPort??3182,config.adminHost||'127.0.0.1']].map(([s,p,h])=>new Promise((ok,no)=>{s.once('error',no);s.listen(p,h,ok);}))); 
 process.send?.({type:'ready',port:app.server.address().port,adminPort:app.adminServer.address().port});
}catch(e){process.send?.({type:'error',error:e.message});console.error(e);process.exit(1);}
