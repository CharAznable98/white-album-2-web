import type {Credential} from "./cloudSave";

// Only one account may be linked to this browser's shared local progress.
// A compare-and-swap prevents an old tab from restoring a logged-out session.
export type Device={
  identity:Credential;
  id:string;
  tag:string;
  base:string|null;
  expires:number;
};
const storage="wa2-device-v1";
const store="session";
const key="active";
function open():Promise<IDBDatabase> {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(storage,1);
    req.onupgradeneeded=()=>req.result.createObjectStore(store);
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(new Error("blocked"));
    req.onsuccess=()=>resolve(req.result);
  });
}
async function transaction<T>(write:boolean,op:(db:IDBObjectStore,value?:Device)=>T):Promise<T>{
  const db=await open();
  try {
    return await new Promise<T>((resolve,reject)=>{
      const tx=db.transaction(store,write?"readwrite":"readonly");
      const table=tx.objectStore(store);
      const req=table.get(key);
      let result:T;
      req.onsuccess=()=>{
        try {result=op(table,req.result);}
        catch(err){tx.abort();reject(err);}
      };
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(tx.error);
    });
  } finally {db.close();}
}
export async function readDevice(){
  return transaction(true,(table,device)=>{
    if (!device) return;
    if (!Number.isFinite(device.expires) || device.expires<=Date.now() ||
      device.identity?.material?.algorithm?.name!=="HKDF" || device.identity.material.extractable!==false) {
      table.delete(key);
      return;
    }
    return device;
  });
}
// A non-secret random account salt binds the residual local progress to
// its last account even after logout. Never retain the old device key.
export async function differentOwner(identity:Credential){
  const db=await open();
  try {
    return await new Promise<boolean>((resolve,reject)=>{
      const req=db.transaction(store).objectStore(store).get("owner");
      req.onsuccess=()=>resolve(!!req.result && req.result!==identity.salt);
      req.onerror=()=>reject(req.error);
    });
  }finally{db.close();}
}
// Adopting an existing remote profile can establish the first baseline
// without changing the server tag. Retire any unresolved owner prompt too.
export function sameRevision(a?:Device,b?:Device) {
  return a?.id===b?.id && a?.tag===b?.tag && !!a?.base===!!b?.base;
}
export async function saveDevice(expected?:Device,next?:Device,restore?:()=>void) {
  const changed=await transaction(true,(table,old)=>{
    if(!sameRevision(old,expected)) return false;
    if(next?.base) table.put(next.identity.salt,"owner");
    if(next) table.put(next,key);
    else table.delete(key);
    // The write transaction serializes us with logout and account changes,
    // even without Web Locks. This synchronous restore checks the local
    // snapshot again. A failed restore aborts the pending baseline update.
    restore?.();
    return true;
  });
  if(changed) {
    try { localStorage.setItem("wa2.cloud-event",crypto.randomUUID()); } catch { /* no credentials in notifications */ }
  }
  return changed;
}
