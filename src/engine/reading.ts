/** Per-scene bitsets, addressed by the source token rather than the transient PC. */
import type { Runner } from "./runner.ts";
import { dialogue, cleanText } from "./text.ts";
import { progressSession } from "./store.ts";

/** One LSCR page can span multiple commands and multiple inline click stops.
 * Keep visible context separate from the new text used by history and speech.
 */
export function passage(runner:Runner) {
  const op=runner.events[runner.idx];
  if (op?.t!=="line") throw new Error("Not on a line");
  const window=runner.pages?.[runner.idx];
  const source=runner.tokens[op.token];
  const parts=window?.novel ? source.split("\\k") : [source];
  if (parts.length>1 && !parts[parts.length-1].trim()) parts.pop();
  runner.paragraphs=parts.length;
  runner.paragraph=Math.min(runner.paragraph,parts.length-1);
  const before=window?.before.map(token=>runner.tokens[token]).join("")??"";
  const prior=before+parts.slice(0,runner.paragraph).join("");
  const current=parts[runner.paragraph];
  const parsed=dialogue(prior+current,window?.novel);
  const excerpt=cleanText(current);
  const start=Math.max(0,parsed.text.length-excerpt.length);
  const beats=parsed.beats.filter(b=>b.at>=start);
  return {text:parsed.text,runs:parsed.runs,beats,start,excerpt,novel:!!window?.novel};
}

// Old readers knew only whole tokens. The extras use tokens 0..122.
// Reserve bits from 256 for their own paragraph-level read receipts.
function receipts(runner:Runner,token:number) {
  if (!(runner.paragraphs>1)) return [token];
  const bit=256+16*token+runner.paragraph;
  // 5000's newspaper passage is the only unequal split. The second
  // Japanese stop covers BOTH Chinese stops. Old bit 481 alone cannot
  // distinguish a completed Japanese passage from half a translation.
  return runner.scene==="5000" && token===14 && runner.paragraphs===2 && runner.paragraph===1
    ? [bit,bit+1] : [bit];
}

type Page={bits:Uint8Array; raw?:string|null; dirty:boolean};
const pages=new Map<string,Page>();
let owner:number|undefined, session:number|undefined;

export function bindReading(reader:number) {
  owner=reader;
  return ()=>{owner=undefined;};
}

function page(key:string) {
  const current=progressSession();
  if (current<0) return;
  if (current!==session) {
    session=current;
    pages.clear();
  }
  if (owner!==undefined && owner!==current) return;
  let p=pages.get(key);
  if (!p) {
    p={bits:new Uint8Array(),dirty:false};
    pages.set(key,p);
  }
  try {
    const raw=localStorage.getItem(key);
    if (raw===p.raw) return p;
    if (raw===null && p.raw!==undefined) {
      p.bits=new Uint8Array();
      p.dirty=false;
    } else {
      // Choices in different tabs can reveal disjoint parts of one
      // scene. Read receipts only grow within a profile revision.
      const binary=atob(raw??"");
      const bits=new Uint8Array(Math.max(binary.length,p.bits.length));
      p.dirty=false;
      for (let i=0;i<bits.length;i++) {
        const saved=binary.charCodeAt(i)||0;
        bits[i]=saved|p.bits[i];
        if (bits[i]!==saved) p.dirty=true;
      }
      p.bits=bits;
    }
    p.raw=raw;
  } catch { p.raw=undefined; } // Restricted storage still permits in-memory skip.
  return p;
}

function flush(key:string,p:Page|undefined) {
  if (!p?.dirty || p.raw===undefined) return;
  try {
    const raw=btoa(String.fromCharCode(...p.bits));
    localStorage.setItem(key,raw);
    p.raw=raw;
    p.dirty=false;
  } catch { /* Retry on the next stop, including a repeat of this line. */ }
}

if (typeof window!=="undefined") {
  // Simultaneous writers may both see the old snapshot. Repair it after
  // propagation using current storage, never the event's obsolete value.
  window.addEventListener("storage",({key})=>{
    if (key && pages.has(key)) flush(key,page(key));
  });
  window.addEventListener("pagehide",()=>{
    for (const [key,p] of pages) if (p.dirty) flush(key,page(key));
  });
}

export function hasRead(runner:Runner) {
  const op=runner.events[runner.idx];
  if (op?.t!=="line") return false;
  const p=page("wa2.read."+runner.scene);
  if (!p) return false;
  const read=(bit:number)=>!!(p.bits[bit>>>3] & (1<<(bit%8)));
  return read(op.token) || receipts(runner,op.token).every(read);
}

export function finishReading(runner:Runner, timed=false) {
  const op=runner.events[runner.idx];
  if (op?.t!=="line") return;
  const key="wa2.read."+runner.scene, p=page(key);
  if (p) {
    for (const bit of receipts(runner,op.token)) {
      const i=bit>>>3, mask=1<<(bit%8);
      if (p.bits[i]&mask) continue;
      if (p.bits.length<=i) {
        const expanded=new Uint8Array(i+32);
        expanded.set(p.bits);
        p.bits=expanded;
      }
      p.bits[i]|=mask;
      p.dirty=true;
    }
    flush(key,p);
  }
  if (timed && runner.pacing==="hold" && runner.paragraph+1===runner.paragraphs) {
    runner.afterLine();
    runner.idx++; // The timed caption already consumed the adjacent WAIT.
  }
  else if (runner.paragraphs>1) runner.afterParagraph();
  else runner.afterLine();
}
