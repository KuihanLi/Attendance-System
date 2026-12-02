// Run once when refreshing vendored dependencies. Runtime has no Internet dependency.
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const root=new URL('./public/admin/template/',import.meta.url);
const libs=[['react.production.min.js','https://cdnjs.cloudflare.com/ajax/libs/react/18.2.0/umd/react.production.min.js'],['react-dom.production.min.js','https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.2.0/umd/react-dom.production.min.js'],['babel.min.js','https://cdnjs.cloudflare.com/ajax/libs/babel-standalone/7.23.2/babel.min.js'],['xlsx.full.min.js','https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'],['pinyin-pro.js','https://cdn.jsdelivr.net/npm/pinyin-pro@3.24.2/dist/index.js']];
await mkdir(new URL('vendor/',root),{recursive:true});
let html=await readFile(new URL('index.html',root),'utf8');
for(const [file,url] of libs){const r=await fetch(url,{signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error(url+' '+r.status);const content=await r.text();await writeFile(new URL('vendor/'+file,root),content);html=html.replaceAll(url,'./vendor/'+file);console.log('Downloaded',file,Buffer.byteLength(content));}
await writeFile(new URL('index.html',root),html);
await writeFile(new URL('vendor/SOURCES.txt',root),libs.map(([file,url])=>file+'\n'+url).join('\n\n')+'\n\nReact / ReactDOM: MIT; Babel: MIT; SheetJS: Apache-2.0; pinyin-pro: MIT. Upstream license notices retained in bundles.\n');
