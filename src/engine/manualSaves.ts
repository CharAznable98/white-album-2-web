import { DELETED_KEY, DELETED_LIMIT, MANUAL_KEYS, isSave, readSave, writeSave, type SaveBlob } from "./store.ts";
import { plainHistory } from "./rewind.ts";
import { notifySave } from "./autoBackup.ts";

export type DeletedSave={slot:number; deletedAt:string; save:SaveBlob};
const changed="存档已变更，请重新选择。";
const unavailable="存储空间不足或没有写入权限，请先导出备份。";

export function validDeleted(value:unknown):value is DeletedSave[] {
  return Array.isArray(value) && value.length<=DELETED_LIMIT && value.every(d=>
    !!d && typeof d==="object" && !Array.isArray(d) &&
    Object.keys(d).every(k=>["slot","deletedAt","save"].includes(k)) &&
    Number.isSafeInteger(d.slot) && d.slot>=0 && d.slot<MANUAL_KEYS.length &&
    typeof d.deletedAt==="string" && d.deletedAt.length<=32 && Number.isFinite(Date.parse(d.deletedAt)) &&
    isSave(d.save));
}

function parseBin(raw:string|null) {
  const list:unknown=JSON.parse(raw??"[]");
  if (!validDeleted(list)) throw new Error("最近删除记录损坏，请先导出备份。");
  return list;
}

export function deletedSaves() {
  try { return parseBin(localStorage.getItem(DELETED_KEY)); }
  catch { return []; }
}

export function matchesSlot(slot:number,expected:SaveBlob|null) {
  const key=MANUAL_KEYS[slot];
  if (!key) return false;
  return expected ? JSON.stringify(readSave(slot))===JSON.stringify(expected) : localStorage.getItem(key)===null;
}

export function renameSave(slot:number,expected:SaveBlob,note:string) {
  if (!matchesSlot(slot,expected)) throw new Error(changed);
  const next={...expected,note:note.trim() || undefined};
  if (!isSave(next)) throw new Error("备注格式无效。");
  // A note edit must preserve the original timestamp and consume no checkpoint.
  localStorage.setItem(MANUAL_KEYS[slot],JSON.stringify(next));
  notifySave("manual");
}

function writeBin(list:DeletedSave[]) {
  if (!list.length) return localStorage.removeItem(DELETED_KEY);
  try { localStorage.setItem(DELETED_KEY,JSON.stringify(list)); }
  catch(error) {
    if (!(error instanceof DOMException && error.name==="QuotaExceededError")) throw error;
    const compact=list.map(item=>({...item,save:{...item.save,history:plainHistory(item.save.history)}}));
    localStorage.setItem(DELETED_KEY,JSON.stringify(compact));
  }
}

export function deleteSave(slot:number, expected:SaveBlob) {
  if (!matchesSlot(slot,expected)) throw new Error(changed);
  const before=localStorage.getItem(DELETED_KEY);
  const previous=parseBin(before);
  const entry={slot,deletedAt:new Date().toISOString(),save:expected};
  // Copy before removing. A failed delete must never destroy the only copy.
  writeBin([entry,...previous.slice(0,DELETED_LIMIT-1)]);
  try { localStorage.removeItem(MANUAL_KEYS[slot]); }
  catch(error) {
    if (before===null) localStorage.removeItem(DELETED_KEY);
    else localStorage.setItem(DELETED_KEY,before);
    throw error;
  }
  notifySave("manual");
}

export function restoreDeleted(entry:DeletedSave) {
  const list=parseBin(localStorage.getItem(DELETED_KEY));
  const i=list.findIndex(item=>JSON.stringify(item)===JSON.stringify(entry));
  if (i<0) throw new Error(changed);
  const slot=matchesSlot(entry.slot,null) ? entry.slot : MANUAL_KEYS.findIndex(key=>localStorage.getItem(key)===null);
  if (slot<0) throw new Error("手动存档已满，请先导出此存档。");
  if (!writeSave(slot,entry.save,{deferNotification:true})) throw new Error(unavailable);
  list.splice(i,1);
  try { writeBin(list); }
  catch(error) {
    localStorage.removeItem(MANUAL_KEYS[slot]);
    throw error;
  }
  notifySave("manual");
  return slot;
}

export function storageMessage(error:unknown) {
  return error instanceof Error && !(error instanceof DOMException) && !(error instanceof SyntaxError)
    ? error.message : unavailable;
}
