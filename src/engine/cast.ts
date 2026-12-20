import type { BnrRec } from "./types";
import type { Scenario } from "./flow";

// Native actor allocation slot, distinct from the script's horizontal
// position. Sprite handles are 0x379 + slot*2 + active buffer (0x415fb2).
export type SpriteStyle = Record<string,{alpha?:number; priority?:number; slot?:number}>;
type Cast = {sprites:Record<string,string>; positions:Record<string,number>; spriteStyle:SpriteStyle};

const capacity=8;
export function validSpriteStyle(style:SpriteStyle,sprites:Cast["sprites"]) {
  if (!style || typeof style!=="object" || Array.isArray(style)) return false;
  const used=new Set<number>();
  for (const [key,s] of Object.entries(style)) {
    if (!Object.prototype.hasOwnProperty.call(sprites,key) || !s || typeof s!=="object" ||
        Array.isArray(s) || Object.keys(s).some(k=>k!=="alpha" && k!=="priority" && k!=="slot")) return false;
    if (s.alpha!==undefined && (!Number.isInteger(s.alpha) || s.alpha<0 || s.alpha>256)) return false;
    if (s.priority!==undefined && s.priority!==0 && s.priority!==1) return false;
    if (s.slot!==undefined) {
      if (!Number.isInteger(s.slot) || s.slot<0 || s.slot>=capacity || used.has(s.slot)) return false;
      used.add(s.slot);
    }
  }
  return true;
}

// 0x402220 searches for the actor first. 0x402250 then chooses the first
// free slot. A CRW (0x45564c) marks state 8 until 0x4026c0 retires it at
// the plate change. A CW in that same batch cannot steal the slot.
function freeSlot(style:SpriteStyle,retiring?:Map<string,number>) {
  const used=new Set(retiring?.values());
  for (const s of Object.values(style)) if (s.slot!==undefined) used.add(s.slot);
  for (let i=0;i<capacity;i++) if (!used.has(i)) return i;
}

export function applySprite(cast:Cast,r:BnrRec,retiring?:Map<string,number>) {
  const name=String(r.prefix);
  const current=cast.spriteStyle[name]?.slot;
  if (r.show && typeof r.file==="string") {
    const slot=current ?? retiring?.get(name) ?? freeSlot(cast.spriteStyle,retiring);
    retiring?.delete(name);
    cast.sprites[name]=r.file;
    cast.positions[name]=Number(r.slot??1);
    const style:SpriteStyle[string]={};
    if (slot!==undefined) style.slot=slot;
    if (r.alpha!==undefined) style.alpha=Number(r.alpha);
    if (r.priority!==undefined) style.priority=Number(r.priority);
    cast.spriteStyle[name]=style;
  } else {
    if (r.fade===0 && current!==undefined) retiring?.set(name,current);
    delete cast.spriteStyle[name];
    delete cast.sprites[name];
    delete cast.positions[name];
  }
}

// Early saves lost the final +100000 operand of a close-up, and stored no
// opacity. Only repair a matching actor within the same linear scene block.
// An unknown route, custom artwork or an intervening branch wins over inference.
export function restoreCast(cast:Cast, program:Scenario, pc:number, saved:Pick<Cast,"sprites"> & Partial<Cast>) {
  cast.sprites={...saved.sprites};
  cast.positions={...saved.positions};
  cast.spriteStyle=structuredClone(saved.spriteStyle??{});
  // Legacy snapshots kept actor insertion order but not previously freed
  // slots. Fill only the missing slots, keeping every explicit position.
  for (const name of Object.keys(cast.sprites)) {
    if (name==="__grp" || cast.spriteStyle[name]?.slot!==undefined) continue;
    const slot=freeSlot(cast.spriteStyle);
    if (slot===undefined) break;
    cast.spriteStyle[name]={...cast.spriteStyle[name],slot};
  }
  if (saved.spriteStyle) return;
  const remaining=new Set(Object.keys(cast.sprites));
  if (!remaining.size) return;
  const joins=new Set(program.ops.flatMap(op=>op.t==="branch" ? [op.to] : []));
  for(let i=pc-1;i>=0 && remaining.size;i--) {
    if (joins.has(i+1)) break;
    const op=program.ops[i];
    if (!op || ["branch","choice","goto","call","return","end"].includes(op.t)) break;
    const records=[...(program.visuals?.[i]??[])];
    if (op.t==="effect") records.push(op.rec);
    for(const r of records.reverse()) {
      if (r.ev==="img" && r.sprClear) return;
      if (r.ev!=="spr") continue;
      const name=String(r.prefix);
      if (!remaining.delete(name) || !r.show || typeof r.file!=="string") continue;
      const old=cast.sprites[name];
      if ((old===r.file && (r.alpha!==undefined || r.priority!==undefined)) ||
          (Number(r.base)>=100000 && old===r.file.replace(/1(?=\d{5}\.tga$)/,"0")))
        applySprite(cast,r);
    }
  }
}

// The original save format can put gallery thumbnails before the actual
// candidates. Match bgUrl's exclusion before applying any route correction.
export function plateCandidates(stems?:string[]|null) {
  return stems?.some(name=>/^tv\d+$/i.test(name))
    ? stems.filter(name=>!/^tv\d+$/i.test(name)) : stems??null;
}

// Earlier versions used the first variant on both paths. A save still
// contains the decremented choice. Match the last picture by its exact stem.
export function restoredPlate(program:Scenario,pc:number,pick:number,stems?:string[]|null) {
  stems=plateCandidates(stems);
  if (pick===1 && stems?.length) {
    for (let i=pc-1;i>=0;i--) {
      const op=program.ops[i];
      if (op?.t!=="effect" || op.rec.ev!=="img") continue;
      const {clear,stems:base,alternateStems:alt}=op.rec;
      if (!clear && !base) continue;
      if (Array.isArray(base) && Array.isArray(alt) && base[0]===stems[0].toLowerCase()) return alt;
      break;
    }
  }
  return stems??null;
}
