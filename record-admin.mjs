import {randomUUID} from 'node:crypto';
export function createRecordAdmin(db,now){
 db.exec(`CREATE TABLE IF NOT EXISTS revoked_devices(token TEXT PRIMARY KEY,created INTEGER NOT NULL);CREATE TABLE IF NOT EXISTS device_clients(token TEXT PRIMARY KEY,client TEXT NOT NULL);CREATE TABLE IF NOT EXISTS deleted_records(id TEXT PRIMARY KEY,slot TEXT NOT NULL,created INTEGER NOT NULL,body TEXT NOT NULL,restored INTEGER);`);
 const pending=new Map();const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
 function snapshot(slot){
  const attendance=db.prepare('SELECT * FROM attendance WHERE slot=?').all(slot),backfill=db.prepare('SELECT * FROM admin_backfills WHERE slot=?').all(slot);
  const events=db.prepare('SELECT * FROM evidence_events WHERE slot=? ORDER BY id').all(slot),reports=db.prepare('SELECT * FROM peer_reports WHERE slot=? OR target=? ORDER BY id').all(slot,slot);
  const members=db.prepare('SELECT * FROM duty_round_slots WHERE slot=?').all(slot),round=members.length?db.prepare('SELECT * FROM duty_rounds WHERE id=?').all(members[0].round):[];
  return {attendance,backfill,events,reviews:events.flatMap(e=>db.prepare('SELECT * FROM evidence_reviews WHERE event=? ORDER BY id').all(e.id)),reports,reportReviews:reports.flatMap(e=>db.prepare('SELECT * FROM peer_report_reviews WHERE report=? ORDER BY id').all(e.id)),members,round};
 }
 const insert=(table,rows)=>{for(const row of rows){const keys=Object.keys(row);db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(()=>'?').join(',')})`).run(...keys.map(k=>row[k]));}};
 const publicRecord=row=>{if(!row)return row;const {device,...record}=row;return record;};
 const summarize=(id,slot,created,s,restored=null)=>({id,slot,created,restored,record:publicRecord(s.attendance[0]||s.backfill[0]),photos:s.events.length,roundSlots:s.members.length?db.prepare('SELECT COUNT(*) n FROM duty_round_slots WHERE round=?').get(s.members[0].round).n:0});
 function list(){return db.prepare('SELECT * FROM deleted_records ORDER BY created DESC').all().map(r=>summarize(r.id,r.slot,r.created,JSON.parse(r.body),r.restored));}
 async function handle(path,body,send){
  if(path==='/api/admin/delete-preview'){
   const slot=String(body.slotId||''),s=snapshot(slot);if(!s.attendance.length&&!s.backfill.length)fail('该任务没有签到记录',404);
   for(const [k,v]of pending)if(v.expires<now())pending.delete(k);
   const ticket=randomUUID();pending.set(ticket,{slot,s,expires:now()+300000});send({ticket,...summarize(null,slot,now(),s)});return true;
  }
  if(path==='/api/admin/delete-record'){
   const p=pending.get(body.ticket);if(!p||p.expires<now())fail('确认已过期，请重新选择记录',409);if(body.confirm!=='删除签到')fail('请输入“删除签到”进行二次确认');
   db.exec('BEGIN IMMEDIATE');try{
    const s=snapshot(p.slot);if(JSON.stringify(s)!==JSON.stringify(p.s))fail('记录已变化，请重新核对',409);
    db.prepare('INSERT INTO deleted_records VALUES (?,?,?,?,NULL)').run(randomUUID(),p.slot,now(),JSON.stringify(s));
    for(const e of s.events){db.prepare('DELETE FROM evidence_reviews WHERE event=?').run(e.id);db.prepare('DELETE FROM evidence_events WHERE id=?').run(e.id);}
    for(const r of s.reports){db.prepare('DELETE FROM peer_report_reviews WHERE report=?').run(r.id);db.prepare('DELETE FROM peer_reports WHERE id=?').run(r.id);}
    db.prepare('DELETE FROM duty_round_slots WHERE slot=?').run(p.slot);
    db.prepare('DELETE FROM attendance WHERE slot=?').run(p.slot);db.prepare('DELETE FROM admin_backfills WHERE slot=?').run(p.slot);
    db.exec('COMMIT');pending.delete(body.ticket);send({ok:true});return true;
   }catch(e){db.exec('ROLLBACK');throw e;}
  }
  if(path==='/api/admin/restore-record'){
   const r=db.prepare('SELECT * FROM deleted_records WHERE id=? AND restored IS NULL').get(String(body.id||''));if(!r)fail('记录不存在或已恢复',404);
   const s=JSON.parse(r.body);db.exec('BEGIN IMMEDIATE');try{
    const live=snapshot(r.slot);if(live.attendance.length||live.backfill.length||live.events.length)fail('该任务已有新签到，不能覆盖恢复',409);
    for(const saved of s.round){const liveRound=db.prepare('SELECT * FROM duty_rounds WHERE id=?').get(saved.id);if(liveRound&&JSON.stringify(liveRound)!==JSON.stringify(saved))fail('连岗轮次已有后续操作，请人工核对，不能直接恢复',409);}
    insert('attendance',s.attendance);insert('admin_backfills',s.backfill);insert('evidence_events',s.events);insert('evidence_reviews',s.reviews);
    for(const item of s.round)if(!db.prepare('SELECT id FROM duty_rounds WHERE id=?').get(item.id))insert('duty_rounds',[item]);
    insert('duty_round_slots',s.members);for(const item of s.reports){const same=db.prepare('SELECT * FROM peer_reports WHERE slot=? AND target=? AND actor=?').get(item.slot,item.target,item.actor);if(same)fail('相关同岗申报已变化，不能覆盖恢复',409);insert('peer_reports',[item]);}insert('peer_report_reviews',s.reportReviews);
    db.prepare('UPDATE deleted_records SET restored=? WHERE id=?').run(now(),r.id);db.exec('COMMIT');send({ok:true});return true;
   }catch(e){db.exec('ROLLBACK');throw e;}
  }
  if(path==='/api/admin/revoke-device'){
   if(body.confirm!=='注销标识')fail('请输入“注销标识”进行二次确认');const d=db.prepare('SELECT token FROM devices WHERE code=?').get(String(body.code||''));if(!d)fail('标识不存在',404);
   db.prepare('INSERT OR IGNORE INTO revoked_devices VALUES (?,?)').run(d.token,now());send({ok:true});return true;
  }
  return false;
 }
 return {handle,list};
}
