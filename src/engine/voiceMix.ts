// The voice archive suffix identifies a performer even if a line hides its
// speaker, uses a nickname, or changes language. Do not classify by the text.
export const performers = [
  [0,"春希"],[1,"和纱"],[2,"雪菜"],[3,"小春"],[4,"千晶"],[5,"麻理"],
  [10,"武也"],[11,"依绪"],[12,"亲志"],[15,"孝宏"],[16,"曜子"],[19,"朋"],[255,"其他"],
] as const;

const ids = new Set<number>(performers.map(([id])=>id));
export type VoiceMix = Partial<Record<number,number>>;
export function validMix(v:unknown):v is VoiceMix {
  return !!v && typeof v==="object" && !Array.isArray(v) && Object.entries(v).every(
    ([id,n])=>String(+id)===id && ids.has(+id) && typeof n==="number" && n>=0 && n<=1);
}

export function voiceIndex(roles?:Record<string,string>) {
  const banks: Record<string,string>={};
  for (const scope of ["ic","root"]) {
    const encoded=roles?.[scope];
    if (encoded) banks[scope]=atob(encoded);
  }
  return (url:string)=>{
    const match=/\/(ic|root)\/v(\d{5})\.ogg$/.exec(url);
    const role=match ? banks[match[1]]?.charCodeAt(+match[2]) : undefined;
    return role!==undefined && ids.has(role) ? role : 255;
  };
}
