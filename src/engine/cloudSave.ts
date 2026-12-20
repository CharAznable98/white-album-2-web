import {PROFILE_LIMIT} from "./profile.ts";

// Only the salted access proof goes to the service. The device remembers
// non-exportable key material, never a password, bearer or decryption key file.
const utf8=new TextEncoder();
const maxBytes=1_900_000;
const media="application/octet-stream";
const hex=(bytes:Uint8Array)=>Array.from(bytes,n=>n.toString(16).padStart(2,"0")).join("");
export class CloudFailure extends Error {
  status:number;
  constructor(message:string,status=0){super(message);this.status=status;}
}
export type Credential={name:string;login:string;salt:string;material:CryptoKey};
const errors:Record<number,string>={
  401:"登录已失效，请重新登录",404:"用户名或密码不正确",409:"用户名已被使用",
  412:"云端进度已更新，正在重新核对",413:"存档过大，请使用整包导出",
  429:"操作过于频繁，请稍后再试",507:"云端空间不足，请先导出本地备份",
};
const version=(tag:string|null)=>{
  if (!tag || !/^"[a-f0-9]{32}"$/.test(tag)) throw new CloudFailure("云端版本信息无效");
  return tag;
};

export function normalizeName(input:string) {
  const name=input.trim().normalize("NFKC");
  if(!/^[\p{L}\p{N}_-]{3,24}$/u.test(name)) throw new CloudFailure("用户名需为 3 至 24 个字母、汉字、数字、下划线或短横线");
  return name;
}
export async function credentials(input:string,password:string,create=false):Promise<Credential>{
  const name=normalizeName(input);
  if(password.length<12 || password.length>128) throw new CloudFailure("密码长度需为 12 至 128 位");
  const login=hex(new Uint8Array(await crypto.subtle.digest("SHA-256",utf8.encode("wa2/name/v1/"+name.toLowerCase()))));
  const salt=create?hex(crypto.getRandomValues(new Uint8Array(16))):
    await request("HEAD",{"X-WA2-Login":login},undefined,r=>r.headers.get("X-WA2-Salt"));
  if(!salt || !/^[0-9a-f]{32}$/.test(salt)) throw new CloudFailure("账户服务暂不可用");
  const pass=await crypto.subtle.importKey("raw",utf8.encode(password),"PBKDF2",false,["deriveBits"]);
  const raw=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",iterations:600000,
    salt:utf8.encode("wa2/account/v1/"+login+"/"+salt)},pass,256);
  const material=await crypto.subtle.importKey("raw",raw,"HKDF",false,["deriveKey","deriveBits"]);
  return {name,login,salt,material};
}
async function request<T>(method:string,headers:Record<string,string>,body:ArrayBuffer|undefined,handle:(r:Response)=>T|Promise<T>):Promise<T>{
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),25000);
  try {
    const response=await fetch("/api/save",{method,headers,body,redirect:"error",cache:"no-store",
      credentials:"omit",referrerPolicy:"no-referrer",signal:controller.signal});
    if (!response.ok && response.status!==304)
      throw new CloudFailure(errors[response.status]??"云存档暂不可用，请稍后重试",response.status);
    return await handle(response);
  } catch(error) {
    if (error instanceof CloudFailure) throw error;
    throw new CloudFailure("云端连接中断，进度已保留在本机");
  } finally {clearTimeout(timer);}
}
async function bounded(stream:ReadableStream<Uint8Array>,limit:number) {
  const reader=stream.getReader(),chunks:Uint8Array[]=[];
  let length=0;
  try {
    for (;;) {
      const {value,done}=await reader.read();
      if (done) break;
      length+=value.length;
      if (length>limit) {
        void reader.cancel().catch(()=>{});
        throw new CloudFailure("存档过大，请使用整包导出");
      }
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  const bytes=new Uint8Array(length);
  let cursor=0;
  for (const chunk of chunks) {bytes.set(chunk,cursor);cursor+=chunk.length;}
  return bytes;
}


export async function cloudAccount({login,salt,material}:Credential) {
  const params=(purpose:string)=>({name:"HKDF",hash:"SHA-256",salt:utf8.encode("wa2/cloud/v2"),info:utf8.encode(purpose)});
  const key=await crypto.subtle.deriveKey(params("encryption"),material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const token=hex(new Uint8Array(await crypto.subtle.deriveBits(params("access"),material,256)));
  const auth={"X-WA2-Login":login,Authorization:"Bearer "+token};
  return {
    async upload(raw:string,etag?:string) {
      const text=utf8.encode(raw);
      if (text.length>PROFILE_LIMIT) throw new CloudFailure("备份超过本地上限");
      const compressed=typeof CompressionStream!=="undefined" && typeof DecompressionStream!=="undefined";
      const data=compressed ? await bounded(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip")),maxBytes) : text;
      if (data.length+29>maxBytes) throw new CloudFailure(errors[413]);
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const header=new Uint8Array(13);
      header[0]=compressed ? 1 : 0;
      header.set(iv,1);
      const sealed=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:header},key,data);
      const blob=new Uint8Array(13+sealed.byteLength);
      blob.set(header);
      blob.set(new Uint8Array(sealed),13);
      const headers:Record<string,string>={...auth,"Content-Type":"application/vnd.wa2.account+octet-stream"};
      if (etag) headers["If-Match"]=version(etag);
      else {headers["If-None-Match"]="*";headers["X-WA2-Salt"]=salt;}
      return request("PUT",headers,blob.buffer,r=>version(r.headers.get("ETag")));
    },
    async versions(){
      return request("GET",{...auth,"X-WA2-History":"list"},undefined,async r=>{
        if(!r.body) throw new CloudFailure("历史版本无效");
        const list=JSON.parse(new TextDecoder().decode(await bounded(r.body,1024))).versions;
        if(!Array.isArray(list) || list.length>3) throw new CloudFailure("历史版本无效");
        return list.map(x=>version(x));
      });
    },
    async read(known?:string,historical?:string) {
      const headers:Record<string,string>={...auth};
      if(historical) headers["X-WA2-History"]=version(historical);
      else if(known) headers["If-None-Match"]=version(known);
      return request("GET",headers,undefined,async r=>{
        const tag=version(r.headers.get("ETag"));
        if(r.status===304 && known===tag) return null;
        if(!r.body || r.headers.get("Content-Type")?.split(";")[0]!==media || historical && historical!==tag)
          throw new CloudFailure("云端返回的存档格式无效");
        const bytes=await bounded(r.body,maxBytes);
        try {
          if (!bytes || bytes.length<=29 || bytes[0]>1) throw Error();
          const data=await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes.slice(1,13),
            additionalData:bytes.slice(0,13)},key,bytes.slice(13));
          const text=bytes[0] ? await bounded(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip")),PROFILE_LIMIT)
            : new Uint8Array(data);
          return {tag,raw:new TextDecoder("utf-8",{fatal:true}).decode(text)};
        } catch {throw new CloudFailure("无法解密或校验云存档，本机进度未修改");}
      });
    },
    async remove(etag:string) {await request("DELETE",{...auth,"If-Match":version(etag)},undefined,()=>{});}
  };
}
