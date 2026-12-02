import {DatabaseSync,backup} from 'node:sqlite';
const [source,target]=process.argv.slice(2);const db=new DatabaseSync(source);await backup(db,target);db.close();
