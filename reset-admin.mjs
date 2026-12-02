// Explicit local recovery: stop both HTTP listeners before running this command.
// Resets only the admin password. Never deletes schedules, devices or attendance.
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,scryptSync} from 'node:crypto';
import {createInterface} from 'node:readline/promises';
const db=new DatabaseSync(new URL('./data/attendance.sqlite',import.meta.url));
let password;
if(process.argv.includes('--stdin')){const reader=createInterface({input:process.stdin});password=(await reader.question('')).trim();reader.close();if(password.length<10||password.length>200)throw Error('密码需要 10–200 位');}
else password=randomBytes(15).toString('base64url');
const salt=randomBytes(16).toString('hex');
db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('admin',JSON.stringify({salt,hash:scryptSync(password,salt,64).toString('hex')}));
db.close();console.log(process.argv.includes('--stdin')?'管理员密码已更新':JSON.stringify({password}));
