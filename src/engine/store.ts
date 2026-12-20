/** localStorage persistence: settings + save slots. */
import { validSoundState, type SoundState } from "./sound.ts";
import { fetchData } from "./manifest.ts";
import { validSpriteStyle, type SpriteStyle } from "./cast.ts";
import { available, type Scenario } from "./flow.ts";
import { MAX_LINES, MAX_UNITS, plainHistory } from "./rewind.ts";
import { cleanText, dialogue } from "./text.ts";
import { validMix, type VoiceMix } from "./voiceMix.ts";
import { rainTicks, readFlight, type Weather } from "./weather.ts";
import { validLayerTimes, type LayerTime } from "./overlays.ts";
import { notifySave } from "./autoBackup.ts";

export interface Settings {
  bgm: number;
  se: number;
  voice: number;
  textSpeed: number; // chars per second, 1..40
  textSize: number;
  fontFamily: "sans" | "serif";
  windowStyle: "modern" | "classic";
  lineSpacing: number; // percentage of the current orientation's line height
  dialogOpacity: number; // horizontal dialogue panel, percent
  skipUnread: boolean;
  movieQuality: "auto" | "high" | "standard";
  voiceMix: VoiceMix;
  timedDialogue: boolean;
  autoDelay: number; // ms
  lang: "cn" | "jp"; // cn = Chinese patch, jp = original Japanese scripts
}

export const DEFAULT_SETTINGS: Settings = {
  bgm: 0.8,
  se: 0.9,
  voice: 0.9,
  textSpeed: 24,
  textSize: 100,
  fontFamily: "sans",
  windowStyle: "modern",
  lineSpacing: 100,
  dialogOpacity: 90,
  skipUnread: false,
  movieQuality: "auto",
  voiceMix: {},
  timedDialogue: true,
  autoDelay: 1400,
  lang: "cn",
};

const SET_KEY = "wa2.settings";
const SAVE_KEY = "wa2.save.";
const AUTO_KEY = "wa2.save.auto";
export const QUICK_KEY = "wa2.save.quick";
export const PAGE_SIZE=6;
export const PAGE_COUNT=10;
export const MANUAL_KEYS=Array.from({length:PAGE_SIZE*PAGE_COUNT},(_,i)=>SAVE_KEY+i);
export const NOTE_LENGTH=48;
export const DELETED_KEY="wa2.deleted.v1";
export const DELETED_LIMIT=3;
const slotId=(id:number)=>Number.isSafeInteger(id) && id>=0 && id<MANUAL_KEYS.length;
const validNote=(v:unknown)=>typeof v==="string" && v.length<=NOTE_LENGTH &&
  !/[\u0000-\u001f\u007f\u2028\u2029]/.test(v);

function volumeSettings(saved:Partial<Settings>) {
  const level=(key:"bgm"|"voice"|"se")=>{
    const n=saved[key];
    return typeof n==="number" && n>=0 && n<=1 ? n : DEFAULT_SETTINGS[key];
  };
  return {bgm:level("bgm"),voice:level("voice"),se:level("se"),
    voiceMix:validMix(saved.voiceMix) ? saved.voiceMix : {}};
}

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SET_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      const percent = (value: unknown, min: number, max: number, fallback: number) =>
        typeof value === "number" && Number.isFinite(value)
          ? Math.max(min, Math.min(max, Math.round(value))) : fallback;
      return {
        ...DEFAULT_SETTINGS, ...saved, ...volumeSettings(saved),
        timedDialogue: saved.timedDialogue!==false,
        movieQuality: saved.movieQuality==="high" || saved.movieQuality==="standard" ? saved.movieQuality : "auto",
        textSize: percent(saved.textSize, 90, 150, DEFAULT_SETTINGS.textSize),
        fontFamily: saved.fontFamily === "serif" ? "serif" : DEFAULT_SETTINGS.fontFamily,
        windowStyle: saved.windowStyle === "classic" ? "classic" : DEFAULT_SETTINGS.windowStyle,
        lineSpacing: percent(saved.lineSpacing, 90, 150, DEFAULT_SETTINGS.lineSpacing),
        dialogOpacity: percent(saved.dialogOpacity, 40, 100, DEFAULT_SETTINGS.dialogOpacity),
      };
    }
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_SETTINGS, voiceMix:{} };
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(SET_KEY, JSON.stringify({...s,...volumeSettings(s)}));
  } catch {
    /* ignore */
  }
}

export interface SaveMeta {
  scene: string;
  scope: string;
  idx: number;
  label: string;
  at: string;
}

export interface SaveBlob extends SaveMeta {
  note?: string;
  version?: 1;
  cursor?: { kind: "line" | "movie" | "choice"; token: number };
  history?: HistoryLine[];
  sound?: SoundState;
  route?: import("./flow").Route;
  speaker?: number;
  bgStems?: string[] | null;
  tod?: number | null;
  chroma?: import("./types").Chroma;
  sprites: Record<string, string>;
  spriteStyle?: SpriteStyle;
  positions?: Record<string, number>;
  zoom?: number;
  exposure?: number;
  offsetY?: number;
  clockMs?: number;
  layerTimes?:LayerTime[];
  paragraph?: number;
  readOffset?: number;
  camera?: import("./camera").Camera;
  weather?: Weather | null;
  bg: string | null;
  filter: string | null;
}

export interface HistoryLine {
  speaker: string | null;
  text: string;
  voice?: string | null;
  stop?: Omit<SaveBlob,"history">;
}

// The script token stays stable when presentation instructions are added.
export function cursorAt(op: Scenario["ops"][number]): SaveBlob["cursor"] {
  if (op?.t === "line") return { kind: "line", token: op.token };
  if (op?.t === "movie") return { kind: "movie", token: op.id };
  if (op?.t === "choice") return { kind: "choice", token: op.options[0].token };
}

export function resumeIndex(blob: SaveBlob, program: Scenario): number {
  const { cursor, idx } = blob;
  if (blob.speaker && !program.ops.some(op => op.t === "speaker" && op.token === blob.speaker))
    throw new Error("存档中的说话人无效");
  const current = cursorAt(program.ops[idx]);
  if (!cursor) {
    let migrated=idx;
    for (const pc of program.inserted??[]) if (pc<=migrated) migrated++;
    if (cursorAt(program.ops[migrated])) return migrated;
  }
  if (cursor) {
    const matches = (other: SaveBlob["cursor"]) =>
      other?.kind === cursor.kind && other.token === cursor.token;
    if (matches(current)) return idx;
    const indices = program.ops.flatMap((op, i) => matches(cursorAt(op)) ? [i] : []);
    if (indices.length === 1) return indices[0];
  }
  throw new Error("存档位置与当前剧本不兼容");
}

// The timed-dialogue repair also added speaker commands. Old exports can
// already have a remapped cursor while still carrying the old speaker.
export function resumeSpeaker(blob: SaveBlob, program: Scenario, idx: number): number {
  const saved=blob.speaker ?? 0;
  if (!program.inserted?.length || idx<program.inserted[0] || program.ops[idx]?.t!=="line") return saved;
  for (let i=idx-1;i>=program.inserted[0];i--) {
    const op=program.ops[i];
    if (op.t==="speaker") {
      // 2001's token 595 replaced an explicit zero at the same PC. See
      // recompile.py. All repaired speaker ranges are straight-line code.
      if (program.inserted.includes(i) || (blob.scene==="2001" && op.token===595)) return op.token;
      break;
    }
    if (op.t!=="effect" && op.t!=="line") break;
  }
  return saved;
}

const sceneId = (s: unknown) => typeof s === "string" && /^[1235]\d{3}(?:_\d+)*$/.test(s);
const isIndex = (v: number) => Number.isSafeInteger(v) && v >= 0;
const str = (v: unknown, limit = 128) => typeof v === "string" && v.length <= limit;
const validFlags = (v: unknown): v is number[] => Array.isArray(v) && v.length <= 256 && v.every(isIndex);

/** Validate both local saves and external files before using any paths or game state. */
export function isSave(value: unknown): value is SaveBlob {
  if (!value || typeof value !== "object") return false;
  const b = value as SaveBlob;
  if (b.note!==undefined && !validNote(b.note)) return false;
  if (b.version != null && b.version !== 1) return false;
  if (!sceneId(b.scene) || !["root", "root_jp", "ic"].includes(b.scope) ||
    !isIndex(b.idx) || !str(b.label, 512) || !str(b.at)) return false;
  const r = b.route;
  if (r && r.preview !== undefined && typeof r.preview !== "boolean") return false;
  if (r?.trail !== undefined && (!r.trail || typeof r.trail.id !== "string" ||
    !/^[a-f0-9]{24}$/.test(r.trail.id) || !isIndex(r.trail.value) || !r.trail.value)) return false;
  if (r != null && (!Array.isArray(r.g) || r.g.length !== 29 || !r.g.every(Number.isSafeInteger) ||
    !Number.isSafeInteger(r.pick) || !validFlags(r.flags) ||
    !Array.isArray(r.stack) || r.stack.length > 32 ||
    !r.stack.every(f => f && sceneId(f.scene) && isIndex(f.idx) && Number.isSafeInteger(f.pick)))) return false;
  if (b.version === 1 && (!r || !b.cursor)) return false;
  if (b.paragraph !== undefined && (!isIndex(b.paragraph) || b.paragraph>15 ||
      b.cursor?.kind!=="line" || !b.scene.startsWith("5"))) return false;
  if (b.readOffset!==undefined && (!isIndex(b.readOffset) || b.readOffset>65536 ||
      b.cursor?.kind!=="line" || !b.scene.startsWith("5"))) return false;
  if (b.cursor && (!["line", "movie", "choice"].includes(b.cursor.kind) || !isIndex(b.cursor.token))) return false;
  if (b.speaker != null && !isIndex(b.speaker)) return false;
  if (b.tod != null && !Number.isFinite(b.tod)) return false;
  if (b.chroma !== undefined && ![0,255,256].includes(b.chroma)) return false;
  if (b.zoom != null && (!Number.isFinite(b.zoom) || b.zoom < 0.1 || b.zoom > 10)) return false;
  if (b.exposure != null && (!isIndex(b.exposure) || b.exposure>255)) return false;
  if (b.offsetY != null && (!Number.isFinite(b.offsetY) || Math.abs(b.offsetY) > 1440)) return false;
  if (b.clockMs !== undefined && (!Number.isFinite(b.clockMs) || b.clockMs < 0 || b.clockMs > 86400000)) return false;
  if (b.layerTimes!==undefined && !validLayerTimes(b.layerTimes)) return false;
  const camera = b.camera;
  if (camera !== undefined) {
    const inBounds = (n:number,min:number,max:number) => Number.isFinite(n) && n>=min && n<=max;
    const position = (p:{x:number;y:number}) => p && inBounds(p.x,-3000,3000) && inBounds(p.y,-3000,3000);
    if (!position(camera) || !inBounds(camera.zoom,1,4)) return false;
    if (camera.paused!==undefined && typeof camera.paused!=="boolean") return false;
    if (camera.holdFrames!==undefined && (!camera.paused || !inBounds(camera.holdFrames,0,10000) ||
        camera.holdFrames===0)) return false;
    if (camera.pan !== undefined && (!position(camera.pan) || !inBounds(camera.pan.frames,0,30000))) return false;
    if (camera.scale !== undefined && (!camera.scale || !inBounds(camera.scale.zoom,1,4) ||
      !inBounds(camera.scale.frames,0,30000))) return false;
  }
  if ((b.bg != null && !str(b.bg)) || (b.filter != null && !str(b.filter))) return false;
  if (b.bgStems != null && (!Array.isArray(b.bgStems) || b.bgStems.length > 32 || !b.bgStems.every(x => str(x)))) return false;
  if (!b.sprites || typeof b.sprites !== "object" || Array.isArray(b.sprites) ||
    Object.keys(b.sprites).length > 64 || !Object.values(b.sprites).every(x => str(x))) return false;
  if (b.spriteStyle!==undefined && !validSpriteStyle(b.spriteStyle,b.sprites)) return false;
  if (b.positions != null && (typeof b.positions !== "object" || Array.isArray(b.positions) ||
    Object.values(b.positions).some(x => !isIndex(x) || x > 10))) return false;
  const w = b.weather;
  if (w != null && (!isIndex(w.kind) || (w.kind > 4 && w.kind!==6) || !isIndex(w.count) || w.count > 512 ||
    ![w.sx, w.sy].every(x => Number.isFinite(x) && Math.abs(x) <= 100) ||
    (w.filled!==undefined && typeof w.filled!=="boolean") ||
    (w.live!==undefined && (w.kind===0 || !isIndex(w.live) || w.live>400)) ||
    (w.flight!==undefined && !readFlight(w)) ||
    (w.rainTick!==undefined && (w.kind!==0 || !isIndex(w.rainTick) || w.rainTick>=rainTicks)) ||
    (w.layer!==undefined && (!isIndex(w.layer) || w.layer>2)) ||
    (w.depth!==undefined && (!isIndex(w.depth) || w.depth>5)) ||
    (w.persistent!==undefined && typeof w.persistent!=="boolean") || typeof w.enabled !== "boolean")) return false;
  if (b.sound !== undefined && !validSoundState(b.sound)) return false;
  if (b.history == null) return true;
  if (!Array.isArray(b.history) || b.history.length>200) return false;
  let lines=0, decisions=0, units=0;
  for (const h of b.history) {
    if (!h || !str(h.text,16384) || !(h.speaker===null || str(h.speaker)) ||
        (h.voice!=null && !(typeof h.voice==="string" && /^assets\/audio\/voice\/(root|ic)\/[\w-]+\.ogg$/.test(h.voice)))) return false;
    const p=h.stop;
    if (p===undefined) continue;
    if (!p || typeof p!=="object" || "history" in p || p.version!==1 || !isSave(p)) return false;
    if (p.cursor?.kind==="line") {
      if (++lines>MAX_LINES || (h.voice??null)!==(p.sound?.voice0?.url??null)) return false;
    } else if (p.cursor?.kind==="choice") {
      if (++decisions>1 || h.speaker!==null || h.voice || !h.text.startsWith("▶ ")) return false;
    } else return false;
    units+=JSON.stringify(p).length;
    if (units>MAX_UNITS) return false;
  }
  return true;
}

function read(key: string): SaveBlob | null {
  try {
    const blob = JSON.parse(localStorage.getItem(key) ?? "null");
    return isSave(blob) ? blob : null;
  } catch {
    return null;
  }
}

export const readAuto = () => read(AUTO_KEY);
export const readQuick = () => read(QUICK_KEY);
export const readSave = (slot: number) => slotId(slot) ? read(MANUAL_KEYS[slot]) : null;

// Keep a tab-specific snapshot when leaving the page. A shared link should still
// start at the beginning of its scene even if the device has an existing save.
const TAB_KEY = "wa2.resume";
function persist(storage:Storage,key:string,blob:SaveBlob) {
  try { storage.setItem(key,JSON.stringify(blob)); }
  catch(error) {
    if (!(error instanceof DOMException && error.name==="QuotaExceededError" && blob.history?.some(h=>h.stop))) throw error;
    // Keep all text, replay links and the actual save if only the optional
    // rewind window no longer fits. The in-memory points remain unchanged.
    storage.setItem(key,JSON.stringify({...blob,history:plainHistory(blob.history)}));
  }
}
export function rememberTab(save: SaveBlob | null) {
  try {
    if (save) persist(sessionStorage,TAB_KEY,save);
    else sessionStorage.removeItem(TAB_KEY);
  } catch { /* local autosave remains the fallback */ }
}

export function resumeTab(scene: string): SaveBlob | null {
  const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (navigation?.type !== "reload" && navigation?.type !== "back_forward") return null;
  try {
    const blob = JSON.parse(sessionStorage.getItem(TAB_KEY) ?? "null");
    if (isSave(blob) && blob.scene === scene) return blob;
  } catch { /* local fallback */ }
  const saved = readAuto();
  return saved?.scene === scene ? saved : null;
}

const BACKUPS = "wa2.checkpoints";
export function checkpoints(): SaveBlob[] {
  try {
    const list = JSON.parse(localStorage.getItem(BACKUPS) ?? "[]");
    return Array.isArray(list) ? list.filter(isSave).slice(0, 8) : [];
  } catch { return []; }
}

function sameStop(a:SaveBlob,b:SaveBlob) {
  return a.scene===b.scene && a.scope===b.scope && a.idx===b.idx && a.paragraph===b.paragraph &&
    a.readOffset===b.readOffset && JSON.stringify(a.route)===JSON.stringify(b.route);
}

function archive(blob: SaveBlob, fromAuto=false) {
  const prior=checkpoints();
  // Quick load has already captured the live clock, audio and viewport.
  // Replacing the autosave must not roll that snapshot back to line entry.
  if (fromAuto && prior[0] && prior[0].at>=blob.at && sameStop(prior[0],blob)) return;
  const rest = prior.filter(b => !sameStop(b,blob));
  const next=[blob, ...rest.slice(0, 7)];
  try { localStorage.setItem(BACKUPS,JSON.stringify(next)); }
  catch(error) {
    if (!(error instanceof DOMException && error.name==="QuotaExceededError")) throw error;
    localStorage.setItem(BACKUPS,JSON.stringify(next.map(s=>({...s,history:plainHistory(s.history)}))));
  }
}

// A full backup list can rotate successfully even when the new slot does not
// fit. Keep the oldest checkpoint in that case as no overwrite took place.
function persistWithBackup(key:string, blob:SaveBlob, previous:SaveBlob|null) {
  if (!previous) return persist(localStorage,key,blob);
  const before=localStorage.getItem(BACKUPS);
  archive(previous,key===AUTO_KEY);
  try { persist(localStorage,key,blob); }
  catch (error) {
    if (before===null) localStorage.removeItem(BACKUPS);
    else localStorage.setItem(BACKUPS,before);
    throw error;
  }
}

export function writeCheckpoint(blob:SaveBlob):boolean {
  try {
    if (!isSave(blob)) return false;
    archive(blob);
    return true;
  } catch { return false; }
}

function writeSlot(key:string, blob:SaveBlob, deferNotification=false):boolean {
  try {
    if (!isSave(blob)) return false;
    const previous = read(key);
    if (!previous && localStorage.getItem(key)!==null) return false;
    const next=previous?.note && blob.note===undefined ? {...blob,note:previous.note} : blob;
    persistWithBackup(key,next,previous);
    if (!deferNotification) notifySave("manual");
    return true;
  } catch { return false; }
}

export const writeSave = (slot:number,blob:SaveBlob,options?:{deferNotification:boolean}) =>
  slotId(slot) && writeSlot(MANUAL_KEYS[slot],blob,options?.deferNotification);
export const writeQuick = (blob:SaveBlob) => writeSlot(QUICK_KEY,blob);

export function writeAuto(blob: SaveBlob, preserve = false): boolean {
  try {
    if (!isSave(blob)) return false;
    const old = readAuto();
    const backup=old && (old.scene !== blob.scene ||
      ((preserve || old.cursor?.kind === "choice") && !sameStop(old,blob)));
    persistWithBackup(AUTO_KEY,blob,backup ? old : null);
    notifySave("auto");
    return true;
  } catch { return false; }
}

export function exportSave(save: SaveBlob): string {
  return JSON.stringify({ format: "wa2-web", version: 1, save });
}

function check(valid:unknown):asserts valid {
  if (!valid) throw new Error("存档字段或历史记录无效");
}
function fields(value:unknown,names:string) {
  const keys=names.split(" ");
  check(value && typeof value==="object" && !Array.isArray(value) && Object.keys(value).every(k=>keys.includes(k)));
}
function validateFields(value:SaveBlob) {
    fields(value,"scene scope idx label at note version cursor paragraph readOffset history sound clockMs layerTimes route speaker bgStems tod chroma sprites positions spriteStyle zoom exposure offsetY camera weather bg filter");
    if (value.camera) {
      fields(value.camera,"x y zoom pan scale paused holdFrames");
      if (value.camera.pan) fields(value.camera.pan,"x y frames");
      if (value.camera.scale) fields(value.camera.scale,"zoom frames");
    }
    if (value.cursor) fields(value.cursor,"kind token");
    if (value.weather) fields(value.weather,"kind sx sy count enabled persistent filled depth layer live rainTick flight");
    if (value.route) {
      fields(value.route,"g pick flags stack trail preview");
      if (value.route.trail) fields(value.route.trail,"id value");
      for (const frame of value.route.stack) fields(frame,"scene idx pick");
    }
    for (const line of value.history ?? []) fields(line,"speaker text voice stop");
    for (const [key,cue] of Object.entries(value.sound ?? {}))
      fields(cue,key==="bgm" ? "url tail loop vol position" : "url loop vol position");
    for (const item of [value.bg,value.filter,...(value.bgStems ?? []),...Object.values(value.sprites)])
      check(!item || !/[\\/:]/.test(item));
}

// Concurrent checks can reference the same scenario or history text.
// Keep in-flight requests scoped to one import, including response decoding.
export class SaveReads {
  private pending=new Map<string,Promise<unknown>>();
  private controller=new AbortController();
  cancel(){this.controller.abort();}
  async read<T>(path:string,decode:(r:Response)=>Promise<T>):Promise<T>{
    const hit=this.pending.get(path);
    if(hit) return hit as Promise<T>;
    const task=this.fetchSource(path,decode);
    this.pending.set(path,task);
    return task;
  }
  private async fetchSource<T>(path:string,decode:(r:Response)=>Promise<T>){
    const batch=this.controller.signal;
    const controller=new AbortController();
    const abort=()=>controller.abort();
    if(batch.aborted) throw new Error("校验已取消");
    batch.addEventListener("abort",abort);
    const timer=setTimeout(abort,12000);
    try {
      const response=await fetchData(path,controller.signal,undefined,"low");
      if(!response.ok) throw new Error("无法读取剧本");
      return await decode(response);
    } finally {
      clearTimeout(timer);
      batch.removeEventListener("abort",abort);
    }
  }
}

export async function importSave(raw: string, scenes: string[], cache = new Map<string,Scenario>(),
    scripts = new Map<string,string[]>(), reads = new SaveReads()): Promise<SaveBlob> {
  check(raw.length<=1024*1024);
  const file = JSON.parse(raw);
  if (file?.format !== "wa2-web" || file.version !== 1 || !isSave(file.save))
    throw new Error("存档格式无效或版本不兼容");
  const save: SaveBlob = file.save;
  fields(file,"format version save");
  const getProgram = async (scene: string): Promise<Scenario> => {
    if (!scenes.includes(scene)) throw new Error("未知场景");
    const hit = cache.get(scene);
    if (hit) return hit;
    const program: Scenario = await reads.read("data/scenario/"+scene+".json",r=>r.json());
    cache.set(scene, program);
    return program;
  };
  const validateStop = async (point:SaveBlob, row?:HistoryLine) => {
    validateFields(point);
    const program=await getProgram(point.scene);
    const route=point.route;
    if (!route) return;
    point.idx = resumeIndex(point, program);
    const op = program.ops[point.idx];
    point.cursor = cursorAt(op);
    if (op.t === "choice" && !op.options.some(option => available(option, route)))
      throw new Error("分支状态与当前剧本不兼容");
    const oldSpeaker=point.speaker ?? 0;
    const speaker=resumeSpeaker(point,program,point.idx);
    if (speaker!==oldSpeaker) point.speaker=speaker;
    await validateReturnStack(point,route,program,point.idx,async(callee,scene)=>{
      const caller=await getProgram(scene);
      return caller.ops.flatMap((op,i)=>op.t==="call" && op.scene===callee
        ? [{scene,idx:i+1,label:op.label}] : []);
    });
    if (!row && point.paragraph===undefined && point.readOffset===undefined) return;
    const path="data/scripts/"+point.scope+"/"+point.scene+".txt";
    let tokens=scripts.get(path);
    if (!tokens) {
      tokens=await reads.read(path,async r=>(await r.text()).split(","));
      scripts.set(path,tokens);
    }
    if (op.t==="choice") {
      check(row && op.options.some(o=>available(o,route) &&
        row.text==="▶ "+cleanText(tokens[o.token]).replace(/^[０-９0-9]+[．.]\s*/, "")));
    } else {
      check(op.t==="line");
      const source=tokens[op.token];
      const parts=program.pages?.[point.idx]?.novel ? source.split("\\k") : [source];
      if (parts.length>1 && !parts[parts.length-1].trim()) parts.pop();
      const paragraph=point.paragraph ?? 0;
      check(paragraph<parts.length);
      if (point.readOffset!==undefined) {
        const page=program.pages?.[point.idx];
        check(page?.novel);
        const before=page.before.map(t=>tokens![t]).join("");
        check(point.readOffset<=dialogue(before+parts.slice(0,paragraph+1).join(""),true).text.length);
      }
      if (row) {
        const text=cleanText(parts[paragraph]);
        // The old Chinese patch substituted 隙 for 罅 in this one narration.
        // Match the entire previous line, never a substring of imported text.
        if (point.scope==="root" && point.scene==="3103" && op.token===473 &&
            paragraph===0 && oldSpeaker===0 && row.text!==text &&
            row.text===text.replace("之间的罅隙","之间的隙隙")) {
          if (point.label===row.text.slice(0,48)) point.label=text.slice(0,48);
          row.text=text;
        }
        check(row.text===text &&
          row.speaker===(cleanText(tokens[oldSpeaker]) || null));
        if (speaker!==oldSpeaker) row.speaker=cleanText(tokens[speaker]) || null;
      }
    }
  };
  await validateStop(save);
  for (const row of save.history ?? []) if (row.stop) await validateStop(row.stop,row);
  check(isSave(save));
  return save;
}

// Both Coda callers enter the same two bodies at label 0. Matching the
// callee alone would let a save switch routes at Return. In 3014 G[22]=1
// bypasses the choice. Otherwise G[25] records the choice before option 1
// transfers to 3015 (SLoad clears pick) and option 2 stays in 3014.
function codaCaller(scene:string,g:number[]) {
  if (scene!=="3014_2" && scene!=="3014_3") return;
  if (g[22]===0 && g[25]===2) return {scene:"3014",pick:2};
  if ((g[22]===0 && g[25]===1) || (g[22]===1 && g[25]===0)) return {scene:"3015",pick:0};
}

// The reader passes a cloned route and a migrated PC. Each call site's
// idx is the first instruction *after* SCall, as in the saved frame.
type CallSite={scene:string;idx:number;label:number};
export async function validateReturnStack(point:SaveBlob,route:NonNullable<SaveBlob["route"]>,
    program:Scenario,pc:number,getCalls:(callee:string,caller:string)=>Promise<readonly CallSite[]>) {
  const {g,pick,stack}=route;
  const bad=()=>new Error("分支记录无效");
  const expected=codaCaller(point.scene,g);
  const frame=stack[0];
  // Direct links have no caller. None of the five SCalls nests another.
  if (!frame && !expected) return;
  if (stack.length>1 || (expected && (pick!==0 || (frame &&
      (frame.scene!==expected.scene || frame.pick!==expected.pick))))) throw bad();
  if (!frame && point.version!==undefined) throw bad();
  const parent=frame?.scene??expected!.scene;
  const sites=(await getCalls(point.scene,parent)).filter(s=>s.scene===parent);
  const call=frame ? sites.find(s=>s.idx===frame.idx) : sites.length===1 ? sites[0] : undefined;
  if (!call || !reachableFrom(program,call.label,pc)) throw bad();
  // Only repair an unversioned save after proving a unique, reachable
  // return address. Never silently replace a contradictory saved frame.
  if (!frame) stack.push({scene:parent,idx:call.idx,pick:expected!.pick});
}

// SCall can enter a different section of the same file (1012_030_2).
// A return, SLoad or title ends that section. Preserve both conditional
// arms since a register may have changed since the call.
function reachableFrom(program:Scenario,label:number,target:number) {
  const work=[program.entry[label]], seen=new Set<number>();
  while (work.length) {
    const pc=work.pop()!, op=program.ops[pc];
    if (!op || seen.has(pc)) continue;
    if (pc===target) return true;
    seen.add(pc);
    if (op.t==="return" || op.t==="goto" || op.t==="end") continue;
    if (op.t==="branch") {
      work.push(op.to);
      if (op.test===undefined) continue;
    }
    work.push(pc+1);
  }
  return false;
}

export function hasSave(slot: number): boolean {
  return readSave(slot) !== null;
}

/** True when any manual slot holds a save (the title 读档 gate). */
export function hasAnySave(): boolean {
  return MANUAL_KEYS.some((_,s)=>readSave(s)!==null);
}

/** The most recently written manual save, by its `at` timestamp. */
export function latestSave(): SaveBlob | null {
  let best: SaveBlob | null = null;
  for (let s = 0; s < MANUAL_KEYS.length; s += 1) {
    const sv = readSave(s);
    if (sv && (!best || (Date.parse(sv.at)||0) > (Date.parse(best.at)||0))) best = sv;
  }
  return best;
}

// The revision belongs to this browser. Profiles and individual saves
// never export it. A restored profile may have exactly the same flags.
export const PROFILE_REVISION="wa2.profile-revision";
const FLAGS="wa2.flags";
let revision:string|null|undefined;
let session=0;
let replacing=false;
let flagsRaw:string|null|undefined;
let persisted:number[]=[], pending:number[]=[];
const earned=new Set<number>();

function syncFlags() {
  try {
    const next=localStorage.getItem(PROFILE_REVISION);
    // An existing tab may receive a storage event halfway through a large
    // restore. Wait for its commit or rollback before reconciling flags.
    // A newly opened document can recover even after an interrupted import.
    replacing=revision!==undefined && revision!==next && !!next?.startsWith("~");
    if (replacing) return false;
    const raw=localStorage.getItem(FLAGS);
    if (next===revision && raw===flagsRaw) return true;
    const flags:unknown=JSON.parse(raw??"[]");
    if (!validFlags(flags)) return false;
    // Two tabs can both see the same localStorage snapshot, then publish
    // different additions. Repair only our own displaced unlocks. An import,
    // deletion or pure rollback always wins over this reader's old state.
    const lost=persisted.filter(f=>!flags.includes(f));
    const conflict=lost.length && lost.every(f=>earned.has(f)) && flags.some(f=>!persisted.includes(f));
    if ((revision!==undefined && revision!==next) || (lost.length && !conflict)) {
      session++;
      pending=[];
      earned.clear();
    } else if (conflict) pending=[...new Set([...pending,...lost])];
    revision=next;
    flagsRaw=raw;
    persisted=flags;
    return true;
  } catch { return false; }
}

export function progressSession() {
  syncFlags();
  return replacing ? -1 : session;
}

export function gameFlags() {
  syncFlags();
  return [...new Set([...persisted,...pending])];
}

function flushFlags(owner:number) {
  if (!pending.length || !syncFlags() || owner!==session) return;
  const merged=[...new Set([...persisted,...pending])];
  if (!validFlags(merged)) return;
  const raw=JSON.stringify(merged);
  try {
    localStorage.setItem(FLAGS,raw);
    for (const f of pending) earned.add(f);
    flagsRaw=raw;
    persisted=merged;
    pending=[];
  } catch { /* Keep the unlock in memory and retry on the next stop. */ }
}

// Keep the first write synchronous for immediate title / reload / close.
// The storage event follows cross-process propagation, which can lag even
// a Web Lock hand-off. Re-read storage rather than trusting an old event.
if (typeof window!=="undefined") {
  window.addEventListener("storage",event=>{
    if (event.key===FLAGS || event.key===PROFILE_REVISION || event.key===null) unlock([]);
  });
  window.addEventListener("pagehide",()=>unlock([]));
}

export function unlock(flags:number[],owner=session) {
  const writable=syncFlags();
  if (owner!==session) return;
  if (!pending.length && flags.every(f=>persisted.includes(f))) return;
  pending=[...new Set([...pending,...flags])].filter(f=>!persisted.includes(f));
  if (!writable || !pending.length) return;
  flushFlags(owner);
}
