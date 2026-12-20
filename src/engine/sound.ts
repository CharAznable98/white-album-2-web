import type { BnrRec } from "./types";
import { type Manifest, musicUrls, soundUrl, voiceUrl } from "./manifest.ts";
import { audio, type MusicPosition, type RestorePlan, type SoundPart } from "./audio.ts";
import type { SaveBlob } from "./store.ts";

type Cue = { url:string; tail?:string; loop:boolean; vol:number; position?:MusicPosition };
export type SoundState = Partial<Record<string,Cue>>;

// The two live performances are non-looping SEP tracks 9779/9780. Saves
// retain the archive name, even when both editions share one physical file.
const concert=(url:string)=>/^assets\/audio\/se\/(ic\/se0082[67]|root\/se0112[89])\.ogg$/.test(url);

export function validSoundState(value:unknown): value is SoundState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([key,c]) => {
    if (!c || typeof c !== "object" || typeof c.loop!=="boolean" ||
        typeof c.url!=="string" || !Number.isFinite(c.vol) || c.vol<0 || c.vol>1) return false;
    const music = /^assets\/audio\/bgm\/(ic|root)\/bgm\d{5}\.ogg$/;
    const p=c.position;
    if (p!==undefined && (!p || typeof p!=="object" ||
      Object.keys(p).some(k=>k!=="part" && k!=="seconds") ||
      !(p.part===0 || (key==="bgm" && p.part===1 && !!c.tail)) || !Number.isFinite(p.seconds) ||
      p.seconds<0 || p.seconds>86400)) return false;
    if (key==="bgm") return music.test(c.url) && (c.tail===undefined || (typeof c.tail==="string" && music.test(c.tail)));
    if (c.tail!==undefined || (key==="voice0" && !c.loop && p!==undefined)) return false;
    if (/^voice[0-2]$/.test(key)) return /^assets\/audio\/voice\/(ic|root)\/v\d{5}\.ogg$/.test(c.url);
    if (/^se[0-6]$/.test(key)) return /^assets\/audio\/se\/(ic|root)\/se\d{5}\.ogg$/.test(c.url);
    return false;
  });
}

export function captureSound(state:SoundState):SoundState {
  const copy=structuredClone(state);
  for (const [key,cue] of Object.entries(copy)) {
    // Replay the current spoken line in full. Keep ongoing ambience, backing
    // vocals and layered instrumental tracks aligned on their audio timeline.
    if (!cue || (key==="voice0" && !cue.loop)) continue;
    const position=audio.position(key,cue.url,cue.tail);
    if (position) cue.position=position;
    else if (!cue.loop) delete copy[key];
  }
  return copy;
}

export function refreshSavedMusic(blob:SaveBlob|null):SaveBlob|null {
  if (!blob?.sound) return blob;
  return {...blob,sound:captureSound(blob.sound)};
}

export function prepareRestore(state:SoundState|undefined,signal:AbortSignal) {
  if (!validSoundState(state)) return;
  const urls:string[]=[];
  // Match restore order. Only the main line and the current segment of
  // the song are useful immediately. Layered effects wait for commit.
  for (const [key,c] of Object.entries(state)) {
    if (!c?.vol) continue;
    if (key==="bgm" && audio.volumes.bgm) urls.push(c.position?.part===1 ? c.tail! : c.url);
    if (key==="voice0" && audio.volumes.voice) urls.push(c.url);
  }
  return audio.prepareRestore(urls,signal);
}

export function restoreSound(state?:SoundState,prepared?:RestorePlan) {
  return prepared ? prepared(()=>startSound(state)) : startSound(state);
}

function startSound(state?:SoundState) {
  audio.stopAll();
  if (!validSoundState(state)) return {};
  const effects:SoundPart[]=[];
  for (const [key,c] of Object.entries(state)) {
    if (!c) continue;
    if (key==="bgm") void audio.playBgm(c.url,0,c.tail,c.loop,c.vol,c.position);
    else if (key.startsWith("voice")) void audio.playVoice(c.url,Number(key.slice(5)),c.loop,c.vol,c.position);
    else effects.push({url:c.url,ch:Number(key.slice(2)),loop:c.loop,vol:c.vol,fadeMs:0,offset:c.position});
  }
  if (effects.length) {
    const song=effects.find(p=>p.ch===2 && !p.loop && concert(p.url));
    if (song) song.concert=true;
    void audio.playTogether(effects);
  }
  return structuredClone(state);
}

export function playEvents(m:Manifest,scope:string,state:SoundState,events:BnrRec[],skip:boolean) {
  const together:SoundPart[]=[];
  const flush=()=>{
    if (together.length) void audio.playTogether(together.splice(0));
  };
  for (const r of events) {
    // 1008_030 starts the crowd in the same tick as the music. 1008
    // separates the two by Wait(60), so the crowd remains a later cue.
    const crowd=together[0]?.concert && r.ev==="seCh" && r.mode===0 && r.ch===0 && r.id===3020;
    if (!crowd && (r.ev!=="seCh" || r.mode!==2)) flush();
    const ms = skip ? 0 : Math.max(0,Number(r.fade ?? 0))*1000/60;
    const vol = Math.max(0,Math.min(1,Number(r.vol ?? 255)/255));
    const ch = Number(r.ch ?? 0);
    const loop = !!r.loop;
    switch(r.ev) {
      case "bgm": {
        const [url,tail] = musicUrls(m,scope,Number(r.track));
        if (!url) break;
        state.bgm = {url,tail,loop,vol};
        void audio.playBgm(url,ms,tail,loop,vol);
        break;
      }
      case "bgmStop":
        delete state.bgm;
        audio.stop("bgm",ms);
        break;
      case "se":
      case "seCh": {
        const url=soundUrl(m,scope,Number(r.id));
        if (!url) break;
        const channel = r.ev==="seCh" ? ch : undefined;
        if (channel!==undefined && r.mode===1) {
          if (!skip || loop) audio.prepareSe(url,ch);
          break;
        }
        if (channel!==undefined) {
          // Single-shot SE channels also carry entire concert performances.
          // captureSound drops finished clips at each checkpoint.
          if (loop || !skip) state["se"+ch] = {url,loop,vol};
          else delete state["se"+ch];
        }
        if (!skip && channel===2 && !loop && concert(url))
          together.push({url,ch,loop,vol,fadeMs:ms,concert:true});
        else if ((!skip || loop) && (r.mode===2 || crowd)) together.push({url,ch,loop,vol,fadeMs:ms});
        else if (!skip || loop) void audio.playSe(url,channel,loop,vol,ms);
        else if (channel!==undefined) audio.stop("se"+ch);
        break;
      }
      case "voice": {
        const url=voiceUrl(r.clip);
        if (!url) break;
        if (!ch || loop || !skip) state["voice"+ch]={url,loop,vol};
        else delete state["voice"+ch];
        if (!skip || loop) void audio.playVoice(url,ch,loop,vol);
        else audio.stop("voice"+ch);
        break;
      }
      case "seChEnd":
      case "voiceStop": {
        const key=(r.ev==="seChEnd"?"se":"voice")+ch;
        delete state[key];
        audio.stop(key,ms);
        break;
      }
      case "bgmVol":
      case "voiceVol":
      case "seVol": {
        const key=r.ev==="bgmVol"?"bgm":(r.ev==="voiceVol"?"voice":"se")+ch;
        const current=state[key];
        if (current) state[key]={...current,vol};
        audio.level(key,vol,ms);
        break;
      }
    }
  }
  flush();
}
