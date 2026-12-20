import { assetScope, bgUrl, musicUrls, soundUrl, spriteUrl, voiceUrl, type Manifest } from "./manifest.ts";
import type { BnrRec } from "./types.ts";
import { maskName } from "./transitions.ts";
import type { Runner } from "./runner.ts";
import type { Scenario } from "./flow.ts";
import type { SaveBlob } from "./store.ts";
import { plateCandidates } from "./cast.ts";

import {effectiveType,network} from "./network.ts";

export function permitsPreload(movie=false) {
  const connection=network();
  return !document.hidden && navigator.onLine!==false && !connection?.saveData &&
    !(movie && connection?.type==="cellular") &&
    !["slow-2g","2g","3g"].includes(effectiveType(connection)??"");
}

// Only confirmed transitions use this slower path. General lookahead
// stays off. Don't speculate on 2G, offline, hidden or metered opt-out.
export function permitsConstrainedPreload() {
  const connection=network();
  return effectiveType(connection)==="3g" && !connection?.saveData &&
    !document.hidden && navigator.onLine!==false;
}

export function watchPreload(cancel:()=>void,cancelMovie?:()=>void) {
  const changed=()=>{
    if (!permitsPreload()) cancel();
    else if (!permitsPreload(true)) cancelMovie?.();
  };
  const connection=network();
  connection?.addEventListener?.("change",changed);
  document.addEventListener("visibilitychange",changed);
  window.addEventListener("offline",cancel);
  return ()=>{
    connection?.removeEventListener?.("change",changed);
    document.removeEventListener("visibilitychange",changed);
    window.removeEventListener("offline",cancel);
    cancel();
  };
}

export type Destination = {scene:string; label?:number; idx?:number};
export const entryKey=({scene,label}:Destination)=>label ? scene+"."+label : scene;

export function indexedPlate(m:Manifest,dest:Destination,reduced=false) {
  if (dest.idx!==undefined) return;
  const item=m.entryPlates?.[entryKey(dest)];
  const url=Array.isArray(item) ? item[reduced?1:0] : item;
  if (url && /^assets\/bgs\/(?:ic_bak|bak|patch|root|ic)\/[\w%.-]+\.png$/.test(url)) return url;
}
// Only scan the straight-line tail of the current dialogue. Never evaluate
// a condition or advance the VM to make a prediction. The CATCH scripts
// are presentation-only and resume at the same instruction.
export function upcomingScene(runner:Runner, atWait=false):Destination | undefined {
  const {events,idx,route}=runner;
  if (!atWait && (events[idx]?.t!=="line" || runner.paragraph+1<runner.paragraphs)) return;
  for (let i=idx+(atWait?0:1);i<Math.min(events.length,idx+25);i++) {
    const op=events[i];
    switch (op.t) {
      case "effect": case "speaker": case "filter": case "set": case "flag": case "decrement": break;
      case "goto": case "call": return {scene:op.scene,label:op.label};
      case "return": {
        const frame=route.stack[route.stack.length-1];
        return frame && {scene:frame.scene,idx:frame.idx};
      }
      default: return;
    }
  }
}

// Only a live, voiced closing line may lend its playback time to the next
// chapter. Loading a save directly on that line does not emit its voice.
// The caller still checks the actual channel's start and remaining time.
export function voicedChapterExit(r:Runner):Destination|undefined {
  const {idx,events,sounds}=r;
  const previous=events[idx-1];
  if (events[idx]?.t!=="line" || r.paragraphs!==1 || previous?.t!=="effect" ||
      previous.rec.ev!=="voice" || previous.rec.ch!==0 || previous.rec.loop!==0 ||
      !(Number(previous.rec.vol)>0) || typeof previous.rec.clip!=="string" || !previous.rec.clip ||
      sounds.length!==1 || sounds[0]!==previous.rec) return;
  let narration=false,cleared=false;
  for (let i=idx;i<Math.min(events.length,idx+25);i++) {
    const {visuals,audio,card,demo}=r.chapterCuesAt(i);
    if (demo || r.pages?.[i] || audio?.length ||
        visuals?.some(c=>c.ev!=="windowClose" || c.novel || c.wait)) return;
    const op=events[i];
    if (card) {
      const pause=events[i-1];
      if (card.script==="catch" && card.label===1 && op.t==="goto" && cleared &&
          pause.t==="effect" && pause.rec.ev==="wait" && Number(pause.rec.frames)>0)
        return {scene:op.scene,label:op.label};
      return;
    }
    if (i===idx || (op.t==="speaker" && op.token===0)) continue;
    if (op.t==="line" && cleared && !narration) {
      narration=true;
      continue;
    }
    if (op.t!=="effect") return;
    const cue=op.rec;
    if (cue.ev==="seChEnd" || cue.ev==="bgmStop" || cue.ev==="wait") continue;
    // B(0) with an ordinary fade clears both layers without a mask fetch.
    if (cue.ev!=="img" || cue.clear!==true || cue.sprClear!==true ||
        cue.stems || cue.alternateStems || cue.transition!==1) return;
    cleared=true;
  }
}

// Older saves can need artwork corrections at a fork. Apply the same
// unambiguous fixes to the restored frame and its early requests.
export function correctedStems(scene:string,tod:number|null|undefined,stems?:string[]|null) {
  const candidates=plateCandidates(stems);
  const first=candidates?.[0]?.toLowerCase();
  if (scene==="2009" && first==="b103303") return ["b103302"];
  if (scene==="3013" && tod===3 && first && /^b(21360|20480)2$/.test(first))
    return [first.slice(0,-1)+"3"];
  return candidates;
}

export function savedFrame(m:Manifest,blob:SaveBlob) {
  const urls=new Set<string>();
  // Legacy saves can remap both the scene cursor and sprite filenames.
  if (blob.version!==1 || !blob.route || blob.cursor?.kind==="movie") return urls;
  const scope=assetScope(m,blob.scene);
  // A decremented pick may select an alternate plate that is only known
  // after reading the script. Never request the other arm from a legacy save.
  const stems=blob.route.pick===1 ? [] : correctedStems(blob.scene,blob.tod,blob.bgStems);
  for (const name of [blob.bg,...(stems??[])]) {
    const url=name && bgUrl(m,scope,name);
    if (url) { urls.add(url); break; }
  }
  if (blob.spriteStyle) for (const [key,name] of Object.entries(blob.sprites)) {
    if (key==="__grp") continue;
    const url=spriteUrl(m,scope,name.replace(/\.tga$/i,""));
    if (url) urls.add(url);
    if (urls.size===5) break;
  }
  return urls;
}

// Read only the unconditional prefix at the actual destination. A branch
// whose jump equals fallthrough (e.g. 1008 PC3) has only one successor.
// A movie can be skipped, but playback always resumes at the next opcode.
export function entryPlate(m:Manifest,dest:Destination,program:Scenario,reduced=false) {
  const scope=assetScope(m,dest.scene);
  const start=dest.idx ?? program.entry[dest.label??0];
  let last:string|undefined;
  for (let i=start;i<Math.min(program.ops.length,start+32);i++) {
    const op=program.ops[i];
    if (reduced && program.interludes?.[i]?.script==="catch") last=undefined;
    const visuals=program.visuals?.[i]??[];
    for (const cue of op.t==="effect" ? [...visuals,op.rec] : visuals) {
      if (cue.ev!=="img") continue;
      if (cue.clear) last=undefined;
      if (!Array.isArray(cue.stems)) continue;
      if (cue.alternateStems) return;
      last=undefined;
      for (const stem of cue.stems) {
        const url=bgUrl(m,scope,stem);
        if (url) { last=url; break; }
      }
      if (!reduced) return last;
    }
    // Without timed waits, intermediate plates never reach the canvas.
    if (reduced && (op.t==="line" || op.t==="choice" || op.t==="movie")) return last;
    if (op.t==="branch" && op.to===i+1) continue;
    if (!["effect","speaker","filter","movie","set","flag","decrement"].includes(op.t)) return;
  }
}

// Only actors placed immediately before an unconditional opening plate
// can share its preload. Never guess a replacement, expression or branch.
export function entryCast(m:Manifest,dest:Destination,p:Scenario,plate:string) {
  if (dest.idx!==undefined) return;
  const start=p.entry[dest.label??0],scope=assetScope(m,dest.scene);
  const cast=new Map<string,string>();
  for(let i=start;i<Math.min(p.ops.length,start+16);i++) {
    if (p.interludes?.[i] || p.visuals?.[i]?.length) return;
    const op=p.ops[i];
    if (op.t==="branch" && op.to===i+1) continue;
    if (op.t!=="effect") return;
    const cue=op.rec;
    if (["bgmStop","bgm","tod","seCh"].includes(cue.ev)) continue;
    if (cue.ev==="spr" && cue.show && !cue.fade && typeof cue.file==="string" && typeof cue.prefix==="string") {
      const url=spriteUrl(m,scope,cue.file.replace(/\.tga$/i,""));
      if (!url || cast.has(cue.prefix) || cast.size>=2) return;
      cast.set(cue.prefix,url);
    } else if (cue.ev==="img") {
      if (cue.clear && !cast.size) continue;
      if (cue.sprClear===false && !cue.alternateStems && Array.isArray(cue.stems) &&
          cue.stems.length===1 && bgUrl(m,scope,cue.stems[0])===plate && cast.size)
        return [...cast.values()];
      return;
    } else return;
  }
}

// A long, visible pause can cover the next shot. Only keep actors which
// are installed without a fade and survive the same blocking plate.
export function frameAfterWait(m:Manifest,runner:Runner) {
  return frameFromCues(m,runner.scene,runner.afterWait());
}

// Some scenes fade to black for several spoken lines, then reveal a
// new cast together. Only look through a short uninterrupted sequence
// of ordinary speech. The caller checks that its audio is already local.
export function castAfterDialogue(m:Manifest,r:Runner) {
  const {events,idx}=r;
  if (r.bg || r.bgStems || Object.keys(r.sprites).length || r.paragraphs!==1 ||
      events[idx]?.t!=="line" || events[idx-2]?.t!=="speaker") return;
  const clear=events[idx-3];
  if (clear?.t!=="effect" || clear.rec.ev!=="img" || !clear.rec.clear || !clear.rec.sprClear) return;
  const voices:string[]=[],cues:BnrRec[]=[];
  for (let i=idx-1;i<Math.min(events.length,idx+25);i++) {
    const op=events[i],{visuals,audio,card,demo}=r.chapterCuesAt(i);
    if (card || demo || r.pages?.[i] || visuals?.length) return;
    // A synchronous sound wait immediately following its own cue (1008)
    // has a single successor. Do not cross any other parallel command.
    const prior=cues[cues.length-1];
    if (audio?.length && !(audio.length===1 && audio[0].ev==="waitSe" &&
        prior?.ev==="seCh" && !prior.loop && prior.ch===audio[0].ch)) return;
    if (!cues.length) {
      if (op.t==="speaker" || op.t==="line") continue;
      if (op.t==="effect" && op.rec.ev==="voice" && op.rec.ch===0 && op.rec.loop===0) {
        const url=voiceUrl(op.rec.clip);
        if (!url || events[i+1]?.t!=="line") return;
        voices.push(url);
        continue;
      }
    }
    if (op.t!=="effect" || voices.length<4 || !["seCh","tod","spr","img"].includes(op.rec.ev)) return;
    cues.push(op.rec);
    if (op.rec.ev==="img") {
      const urls=frameFromCues(m,r.scene,cues);
      if (urls && urls.length>1) return {voices,urls};
      return;
    }
  }
}

function frameFromCues(m:Manifest,scene:string,cues:Iterable<BnrRec>) {
  const scope=assetScope(m,scene);
  const cast=new Map<string,string>();
  for (const cue of cues) {
    if (["seCh","seChEnd","bgm","bgmStop","tod"].includes(cue.ev)) continue;
    if (cue.ev==="spr" && cue.show && !cue.fade && typeof cue.file==="string" && typeof cue.prefix==="string") {
      const url=spriteUrl(m,scope,cue.file.replace(/\.tga$/i,""));
      if (!url || cast.has(cue.prefix) || cast.size>=2) return;
      cast.set(cue.prefix,url);
      continue;
    }
    if (cue.ev!=="img" || cue.wait===false || cue.clear || cue.alternateStems ||
        !Array.isArray(cue.stems) || cue.stems.length!==1 || cast.size && cue.sprClear!==false) return;
    const plate=bgUrl(m,scope,cue.stems[0]);
    if (plate) return [...cast.values(),plate];
    return;
  }
}

// A real WAIT after video playback leaves time for both parts of a
// patterned transition. 1013 also has five one-tick plates before the
// wait. Never pull that sequence ahead of the movie or follow a branch.
export function postMovieWipe(m:Manifest,runner:Runner,watching=false) {
  const {events,scene}=runner;
  // During playback only look past an immediately following WAIT. In
  // particular, do not jump over the montage after movie 7 (scene 1013).
  if (watching && events[runner.idx]?.t!=="movie") return;
  const idx=watching ? runner.idx+2 : runner.idx;
  const wait=events[idx-1];
  if (wait?.t!=="effect" || wait.rec.ev!=="wait" || Number(wait.rec.frames)<60 ||
      runner.pendingInterlude) return;
  const prior=events.slice(Math.max(0,idx-12),idx-1).reverse().find(op=>op.t!=="effect");
  if (prior?.t!=="movie") return;
  const scope=assetScope(m,scene);
  const effect=(op:typeof events[number],loop:boolean)=>{
    if (op?.t!=="effect" || op.rec.ev!=="seCh" || op.rec.mode!==0 ||
        !!op.rec.loop!==loop || !(Number(op.rec.vol)>0)) return;
    return soundUrl(m,scope,Number(op.rec.id))??undefined;
  };
  for(let i=idx;i<Math.min(events.length,idx+8);i++) {
    const op=events[i];
    if (op.t!=="effect") return;
    const cue=op.rec;
    if (cue.ev==="tod" || cue.ev==="seCh") continue;
    if (cue.ev!=="img" || !Array.isArray(cue.stems) || cue.alternateStems || cue.wait===false) return;
    const mask=maskName(Number(cue.transition));
    if (!mask) return;
    const pattern=bgUrl(m,scope,mask);
    if (!pattern) return;
    for (const stem of cue.stems) {
      const plate=bgUrl(m,scope,stem);
      if (plate) return {idx,plate,stems:cue.stems,pattern,ambient:effect(events[i-1],true),
        after:effect(events[i+1],false),afterIdx:i+1};
    }
    return;
  }
}

// During an actual fade to black, a replacement can already be certain.
// Never cross a second wait, control flow, line, parallel scene or cast.
export function plateAfterClear(m:Manifest,r:Runner,idx=r.idx) {
  const clear=r.events[idx-1];
  if (clear?.t!=="effect" || clear.rec.ev!=="img" || !clear.rec.clear) return;
  for (let i=idx;i<Math.min(r.events.length,idx+6);i++) {
    const {visuals,audio,card,demo}=r.chapterCuesAt(i);
    if (card || demo || r.pages?.[i] || audio?.length ||
        visuals?.some(v=>v.ev!=="chroma" && !(v.ev==="exposure" && !v.frames))) return;
    const op=r.events[i];
    if (op.t==="filter") continue;
    if (op.t!=="effect") return;
    const cue=op.rec;
    if (cue.ev==="tod" || cue.ev==="weatherStop") continue;
    if (cue.ev!=="img" || cue.clear || cue.alternateStems ||
        !Array.isArray(cue.stems) || cue.stems.length!==1) return;
    const url=bgUrl(m,assetScope(m,r.scene),cue.stems[0]);
    if (url && m.entryPreviews?.includes(url)) return {url,stems:cue.stems};
    return;
  }
}

// A patterned clear consumes a full-size alpha plane, even though it
// has no next background. Only the immediate, mandatory wipe is eligible.
export function nextWipe(m:Manifest,r:Runner) {
  if (r.events[r.idx]?.t!=="line" || r.paragraph+1<r.paragraphs) return;
  return wipeAt(m,r,r.idx+1);
}

function wipeAt(m:Manifest,r:Runner,i:number) {
  const op=r.events[i];
  if (op?.t!=="effect" || op.rec.ev!=="img" || !op.rec.clear ||
      op.rec.wait===false || !(Number(op.rec.fade)>=60)) return;
  const {visuals,audio,card,demo}=r.chapterCuesAt(i);
  if (card || demo || audio?.length || r.pages?.[i] ||
      visuals?.some(v=>v.ev!=="windowClose" || v.wait!==false)) return;
  const name=maskName(Number(op.rec.transition));
  if (name) return bgUrl(m,assetScope(m,r.scene),name);
}

// Once the film and its immediate cues are buffered, only cross a pair
// of unconditional narration lines with a single looping song between them.
// Never evaluate a branch, consult unseen text or advance the live runner.
export function postMovieSong(m:Manifest,r:Runner,watching=true) {
  const plan=postMovieWipe(m,r,watching);
  if (!plan?.ambient || !plan.after) return;
  let line=false,song:string|undefined;
  for (let i=plan.idx-1;i<Math.min(r.events.length,plan.afterIdx+9);i++) {
    const {visuals,audio,card,demo}=r.chapterCuesAt(i);
    if (card || demo || r.pages?.[i] || audio?.length || visuals?.length) return;
    // postMovieWipe already checked the WAIT, background and adjacent SE.
    if (i<=plan.afterIdx) continue;
    const op=r.events[i];
    if (op.t==="speaker" && op.token===0) continue;
    if (op.t==="line") {
      if (!line) { line=true; continue; }
      const pattern=wipeAt(m,r,i+1);
      if (song && pattern) return {song,pattern,following:plateAfterClear(m,r,i+2)?.url};
      return;
    }
    if (op.t!=="effect") return;
    if (!line && op.rec.ev==="weather") continue;
    if (!line || song || op.rec.ev!=="bgm" || !op.rec.loop || !(Number(op.rec.vol)>0)) return;
    const [intro,tail]=musicUrls(m,assetScope(m,r.scene),Number(op.rec.track));
    if (!intro || !tail) return;
    song=intro;
  }
}

// During a wait the program counter addresses the next instruction. A
// branch whose target is the very next PC converges regardless of flags.
// Never read through an actual fork or fetch artwork for a silent date.
export function nextCalendar(r:Runner) {
  const op=r.events[r.idx];
  const next=op?.t==="branch" && op.to===r.idx+1 ? r.events[r.idx+1] : op;
  if (next?.t==="effect" && next.rec.ev==="cal" && next.rec.mode===1)
    return next.rec.dow===7 ? "date" : "weekday";
}

// Resolve just the first upcoming plate, using the same scope, route and
// spelling as the stage. Never run the script or touch gallery progress.
export function upcomingImage(m:Manifest,runner:Runner) {
  const scope=assetScope(m,runner.scene);
  for (const cue of runner.upcomingCues()) {
    if (cue.ev==="img" && Array.isArray(cue.stems)) {
      const stems=runner.route.pick===1 && Array.isArray(cue.alternateStems) ? cue.alternateStems : cue.stems;
      for (const stem of stems) {
        const url=bgUrl(m,scope,stem);
        if (url) return url;
      }
    }
    if (cue.ev==="spr" && cue.show && typeof cue.file==="string") {
      const url=spriteUrl(m,scope,cue.file.replace(/\.tga$/i,""));
      if (url) return url;
    }
  }
}
