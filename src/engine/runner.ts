import type { BnrRec, Chroma } from "./types";
import { updateWeather, type Weather } from "./weather.ts";
import { interludePlan } from "./interludeScript.ts";
import { calendarFrames,type CalendarCard } from "./calendar.ts";
import { cameraSnapshot, neutralCamera } from "./camera.ts";
import { applyOverlay, finishOverlays, restoreLayers, type Layers, type LayerTime } from "./overlays.ts";
import { exposureFrames, exposureRGB, exposureTint, overlayRGB, restoreExposure, type Exposure, type ExposureRGB } from "./exposure.ts";
import { cleanText } from "./text.ts";
import { applySprite, type SpriteStyle } from "./cast.ts";
import { available, evaluate, newRoute, type Route, type Scenario } from "./flow.ts";

export type Choice = { text: string; value: number };
export type Step =
  | { kind: "wait"; ms: number; channel?: number; card?: number; se?:number; sync?:boolean;
      calendar?:CalendarCard; actor?:boolean; plate?:boolean; shake?:boolean; close?:{novel:boolean; frames:number} }
  | { kind: "line"; speaker: string | null; text: string }
  | { kind: "choice"; options: Choice[]; rows: { choice: Choice; prefix: string }[] }
  | { kind: "movie"; id: number }
  | { kind: "goto"; target: string; idx?: number; label?: number }
  | { kind: "end" };

export class Runner {
  scene = "";
  events: Scenario["ops"] = [];
  tokens: string[] = [];
  speaker = 0;
  route: Route = newRoute();
  idx = 0;
  pages: Scenario["pages"];
  private deadlines: Scenario["deadlines"];
  private demoLines = new Set<number>();
  private skipBranches?: number[];
  get dialogueDeadline() {
    return this.clockMs===undefined ? undefined : this.deadlines?.[this.idx];
  }
  get pacing() {
    if (!this.demoLines.has(this.idx)) return;
    if (this.deadlines?.[this.idx]!==undefined)
      return this.clockMs===undefined ? undefined : "clock";
    const prev=this.events[this.idx-1], next=this.events[this.idx+1];
    if (prev?.t==="effect" && prev.rec.ev==="voice") return "voice";
    if (next?.t==="effect" && next.rec.ev==="wait" &&
        !this.visuals?.[this.idx+1] && !this.audioBefore[this.idx+1]) return "hold";
  }
  // In silent demo captions the adjacent WAIT is the display duration.
  // Only consume it when playback has already shown the whole interval.
  demoReady(shownMs:number,voiceBusy:boolean) {
    if (shownMs<800) return false;
    switch (this.pacing) {
      case "clock": return this.clockMs! >= this.dialogueDeadline!;
      case "voice": return !voiceBusy;
      case "hold": {
        const next=this.events[this.idx+1];
        return next.t==="effect" && shownMs>=Number(next.rec.frames)*1000/60;
      }
      default: return false;
    }
  }
  paragraph = 0;
  paragraphs = 1;
  sprites: Record<string, string> = {};
  spriteStyle: SpriteStyle = {};
  private retiringActors = new Map<string,number>();
  bg: string | null = null;
  bgStems: string[] | null = null;
  filter: string | null = null;
  chroma: Chroma = 256;
  positions: Record<string, number> = {};
  private visuals?: Record<number, BnrRec[]>;
  private interludes?: Scenario["interludes"];
  get pendingInterlude() { return this.resumeCall ? undefined : this.interludes?.[this.idx]; }
  // A lookahead must check the parallel LSCR cue lists as well as ops.
  chapterCuesAt(i:number):{
    visuals?:readonly Readonly<BnrRec>[]; audio?:readonly Readonly<BnrRec>[];
    card?:Readonly<import("./flow.ts").Interlude>; demo:boolean;
  } {
    return {visuals:this.visuals?.[i],audio:this.audioBefore[i],card:this.interludes?.[i],
      demo:this.demoLines.has(i) || this.deadlines?.[i]!==undefined};
  }
  // The caller has already verified a straight-line chapter exit. Locate
  // its CATCH even if the current WAIT precedes a fade and a second WAIT.
  get chapterCard() {
    if (this.resumeCall) return;
    // A timed hold displays its caption during the following WAIT.
    // Ordinary reading lines remain barriers, including the end of 1007.
    const hold=this.pacing==="hold" && this.paragraph+1===this.paragraphs;
    for (let i=this.idx+(hold?1:0);i<Math.min(this.events.length,this.idx+25);i++) {
      const call=this.interludes?.[i];
      if (call) return call.script==="catch" ? call.label : undefined;
      if (this.events[i].t!=="effect") return;
    }
  }
  // Only the linear interval up to the next displayed line is predictable.
  *upcomingCues() {
    if (this.events[this.idx]?.t!=="line" || this.paragraph+1<this.paragraphs) return;
    for (let i=this.idx+1;i<Math.min(this.events.length,this.idx+25);i++) {
      const op=this.events[i];
      if (this.interludes?.[i] || !["effect","speaker","filter","line"].includes(op.t)) return;
      if (this.visuals?.[i]) yield* this.visuals[i];
      if (op.t==="line") return;
      if (op.t==="effect") yield op.rec;
    }
  }
  // During a fixed WAIT the cursor already points at its successor.
  // Stop before any hidden presentation call or control flow instruction.
  *afterWait() {
    const wait=this.events[this.idx-1];
    if (wait?.t!=="effect" || wait.rec.ev!=="wait") return;
    for (let i=this.idx;i<Math.min(this.events.length,this.idx+12);i++) {
      const op=this.events[i];
      if (op.t!=="effect" || this.interludes?.[i] || this.visuals?.[i]?.length ||
          this.audioBefore[i]?.some(rec=>rec.ev==="waitSe")) return;
      yield op.rec;
    }
  }
  private resumeCall = false;
  camera = neutralCamera();
  // The stage advances this from the cue, even while its plate is in flight.
  cameraMs = 0;
  private waitingForCamera = false;
  layers: Layers = {};
  layerMs=0;
  private waitingForLayers=false;
  weather: Weather | null = null;
  sounds: BnrRec[] = [];
  private audioBefore: Record<number,BnrRec[]> = {};
  private nextAudio = 0;
  private nextVisual = 0;
  exposure = 128;
  private program?:Scenario;
  private lighting?:Exposure;
  private releaseFrames=0;
  private exposureMs = 0;
  elapsed = 0;
  clockMs?: number;
  private deadline?: number;
  private restored = false;

  restoreStop(clockMs?:number,times?:LayerTime[],light?:number) {
    this.restored=true;
    this.clockMs=clockMs;
    this.layers=restoreLayers({visuals:this.visuals},this.idx,times);
    this.exposure=restoreExposure(this.scene,this.program,this.idx,light);
  }

  tick(ms:number) {
    if (this.clockMs!==undefined) this.clockMs=Math.min(86400000,this.clockMs+ms);
  }

  // 0x40c359 increments the StopSZR timer before 0x40c3aa checks it.
  // Use the scene clock even when a stationary picture needs no redraw.
  tickCameraHold(ms:number) {
    const camera=this.camera;
    if (!camera.paused || camera.holdFrames===undefined || ms<=0) return false;
    const left=camera.holdFrames-ms*.06;
    if (left>1e-8) {
      camera.holdFrames=left;
      return false;
    }
    // The release tick itself advances the pan/zoom. A new object tells
    // Stage to sample the resumed motion without replaying the plate fade.
    this.camera={...camera};
    delete this.camera.paused;
    delete this.camera.holdFrames;
    this.cameraMs=(1-left)*1000/60;
    return true;
  }

  private finishCamera() {
    if (this.camera.holdFrames!==undefined) {
      this.camera={...this.camera};
      delete this.camera.holdFrames;
      delete this.camera.paused;
    }
    this.cameraMs=Infinity;
  }

  light(animate:boolean):ExposureRGB {
    if (animate && this.elapsed<this.exposureMs) {
      if (this.releaseFrames) return overlayRGB(this.releaseFrames,this.elapsed);
      if (this.lighting) return exposureRGB(this.lighting,this.elapsed);
    }
    return [this.exposure,this.exposure,this.exposure];
  }
  tint(animate:boolean) { return exposureTint(this.light(animate)); }
  tod: number | null = null;
  shake?: {type:number; direction:number; strength:number; frames:number; amount:number; flags:number; wait:boolean};
  pendingCal: CalendarCard | null = null;
  /** bg crossfade duration in ms, set by img records with fade (frames @60fps) */
  bgFadeMs = 0;
  transition?: {code:number;frames:number};


  load(scene: string, script: string, program: Scenario, route: Route, idx?: number, label = 0) {
    this.scene = scene;
    this.pendingCal=null;
    this.tokens = script.split(",");
    this.events = program.ops;
    this.program = program;
    this.retiringActors.clear();
    this.shake=undefined;
    this.transition=undefined;
    this.pages = program.pages;
    this.deadlines = program.deadlines;
    this.demoLines = new Set(program.demoLines);
    this.skipBranches = program.skipBranches;
    this.paragraph = 0;
    this.paragraphs = 1;
    this.visuals = program.visuals;
    this.audioBefore = program.audioBefore ?? {};
    this.interludes = program.interludes;
    this.resumeCall = false;
    this.nextAudio = 0;
    this.nextVisual = 0;
    this.clockMs=this.deadline=undefined;
    this.cameraMs=0;
    this.waitingForCamera=false;
    this.layers={};
    this.layerMs=0;
    this.lighting=undefined;
    this.exposureMs=this.releaseFrames=0;
    this.waitingForLayers=false;
    this.restored=false;
    this.route = route;
    this.idx = idx ?? program.entry[label];
    if (this.idx == null) throw new Error("Missing entry " + scene + "/" + label);
  }

  private applyRec(r: BnrRec) {
    switch (r.ev) {
      case "overlay":
        applyOverlay(this.layers,r,this.layerMs);
        break;
      case "spr": {
        applySprite(this,r,this.retiringActors);
        this.bgFadeMs = (r.mode===-1 ? 1 : Number(r.fade ?? 0)) * (1000 / 60);
        break;
      }
      case "img": {
        this.retiringActors.clear();
        const code=Number(r.transition??1);
        // A -1 transition is committed on the next client frame. Its
        // nominal duration operand is ignored by both supplied versions.
        this.transition={code,frames:code===-1 ? 1 : Math.max(1,Number(r.fade??0))};
        // The native image updater releases local weather on a full layer
        // replacement. BC retains both actors and weather (2019 PC 111).
        if (this.weather?.enabled && !this.weather.persistent && r.sprClear!==false)
          this.weather={...this.weather,enabled:false};
        if (r.clear || Array.isArray(r.stems)) {
          this.bg = null;
          const names=this.route.pick===1 && r.alternateStems ? r.alternateStems : r.stems;
          this.bgStems = Array.isArray(names) ? names : null;
          if (!r.keepCamera) {
            this.cameraMs = 0;
            this.camera = {
              x: Number(r.offsetX ?? 0), y: Number(r.offsetY ?? 0), zoom: Number(r.zoom ?? 1),
            };
          }
        }
        if (r.sprClear) {
          this.sprites = {};
          this.positions = {};
          this.spriteStyle = {};
        }
        this.bgFadeMs = this.transition.frames * (1000 / 60);
        break;
      }
      case "pauseCamera":
      case "pan":
      case "scale": {
        // Start from the pose actually displayed. Resetting the shared clock
        // without rebasing the other axis rewinds the resumed pan in 3013.
        const camera = cameraSnapshot(this.camera,this.cameraMs);
        if (r.ev==="pauseCamera") {
          delete camera.holdFrames;
          if (r.paused) {
            camera.paused=true;
            if (Number(r.param)>0) camera.holdFrames=Number(r.param);
          } else delete camera.paused;
        } else if (r.ev==="pan") {
          camera.pan={x:Number(r.x),y:Number(r.y),frames:Number(r.frames)};
        } else {
          camera.scale={zoom:Number(r.zoom),frames:Number(r.frames)};
        }
        this.camera = camera;
        this.cameraMs = 0;
        break;
      }
      case "weather":
        this.weather=updateWeather(this.weather,r);
        break;
      case "weatherStop":
        this.weather = null;
        break;
      case "bgm":
      case "se":
      case "seCh":
      case "seChEnd":
      case "bgmStop":
      case "bgmVol":
      case "voice":
        this.sounds.push(r);
        break;
      case "tod":
        this.tod = Number(r.v);
        break;
      case "chroma":
        if (r.v!==0 && r.v!==255) throw new Error("Invalid chroma mode");
        this.chroma=r.v;
        break;
      case "shake":
        this.shake={
          type:Number(r.type??1), direction:Number(r.direction??0), frames:Number(r.frames),
          strength:Number(r.strength), amount:Number(r.amount??32), flags:Number(r.flags??0), wait:r.wait!==false,
        };
        break;
      case "cal":
        this.pendingCal = {
          scene: this.scene,
          y: Number(r.y),
          m: Number(r.m),
          d: Number(r.d),
          dow: Number(r.dow ?? -1),
          mode: r.mode===0 ? 0 : 1,
        };
        break;
      default:
        break;
    }
  }


  /** Keep the cursor on the visible instruction so a save resumes without replaying side effects. */
  step(present = false, skipping = false): Step {
    this.sounds.length = 0;
    if (!present || this.shake?.wait) this.shake=undefined;
    // Advancing through a wait (including a tap to finish it) commits its target.
    this.elapsed=this.exposureMs;
    if (this.waitingForCamera) {
      this.finishCamera();
      this.waitingForCamera=false;
    }
    if (this.waitingForLayers) {
      finishOverlays(this.layers);
      this.waitingForLayers=false;
    }
    if (this.deadline!==undefined) {
      this.clockMs=Math.max(this.clockMs??0,this.deadline);
      this.deadline=undefined;
    }
    const state = this.route;
    for (let n = 0; n <= this.events.length; n++) {
      const op = this.events[this.idx];
      const call=this.restored ? undefined : this.interludes?.[this.idx];
      const cues=this.restored ? undefined : this.audioBefore[this.idx];
      const visuals = this.restored ? undefined : this.visuals?.[this.idx];
      this.restored=false;
      for (;;) {
        const cue=cues?.[this.nextAudio];
        if (cue && Number(cue.afterVisual??0)<=this.nextVisual) {
          this.nextAudio++;
          if (cue.ev==="waitSe") {
            if (present) return {kind:"wait",ms:0,se:Number(cue.ch)};
          } else this.sounds.push(cue);
          continue;
        }
        if (!visuals || this.nextVisual>=visuals.length) break;
        const r=visuals[this.nextVisual++];
        if (r.ev==="windowClose") {
          if (!present) continue;
          // WR yields once and fades alongside the next instruction.
          // NB with wait=1 polls until the novel backing layer is gone.
          const frames=r.frames===-1 ? 15 : r.frames===-2 ? 30 : Number(r.frames);
          return {kind:"wait",ms:r.wait ? frames*1000/60 : 0,close:{novel:!!r.novel,frames}};
        }
        if (r.ev==="waitCamera") {
          // A legacy indefinite pause has no countdown to poll.
          if (this.camera.paused && this.camera.holdFrames===undefined) continue;
          const frames=Math.max(this.camera.pan?.frames??0,this.camera.scale?.frames??0);
          if (!frames && this.camera.paused) continue;
          const held=Math.max(0,(this.camera.holdFrames??0)-1);
          const ms=(frames+held)*1000/60-this.cameraMs;
          if (present && ms>0) {
            this.waitingForCamera=true;
            return {kind:"wait",ms};
          }
          this.finishCamera();
          continue;
        }
        if (r.ev==="timedWait") {
          if (present) return {kind:"wait",ms:Number(r.frames)*1000/60};
          continue;
        }
        if (r.ev==="overlayWait") {
          if (r.release) {
            this.exposure=128;
            this.releaseFrames=Number(r.release);
            this.exposureMs=present ? Number(r.release)*1000/60 : 0;
            this.elapsed=0;
          }
          if (present) {
            this.waitingForLayers=true;
            return {kind:"wait",ms:Number(r.frames)*1000/60};
          }
          finishOverlays(this.layers);
          continue;
        }
        if (r.ev==="clock") {
          this.clockMs=0;
          continue;
        }
        if (r.ev==="sync") {
          // Absolute deadlines must include time spent reading. An older save
          // may have no anchor, so never impose a whole song's wait on load.
          const target=Number(r.ms);
          if (this.clockMs!==undefined && target>this.clockMs) {
            if (present) {
              this.deadline=target;
              return {kind:"wait",ms:target-this.clockMs,sync:true};
            }
            this.clockMs=target;
          }
          continue;
        }
        if (r.ev!=="flash" && r.ev!=="exposure") {
          if (r.ev==="shake" && !present) continue;
          this.applyRec(r);
          if (r.ev==="overlay" && r.wait && r.timerMs) {
            if (present) {
              this.waitingForLayers=true;
              return {kind:"wait",ms:Number(r.timerMs),plate:true};
            }
            finishOverlays(this.layers);
          }
          if (r.ev==="shake" && this.shake?.wait)
            return {kind:"wait",ms:this.shake.frames*1000/60,shake:true};
          if (present && r.ev==="spr" && this.bgFadeMs>0)
            return {kind:"wait",ms:this.bgFadeMs,actor:true};
          if (present && r.ev==="img" && r.wait!==false)
            return {kind:"wait",ms:this.bgFadeMs,plate:true};
          continue;
        }
        // Opcode 152 releases the flash to neutral, including after a 153
        // white hold across a background swap. Consecutive flashes are distinct.
        const target=Number(r.value);
        this.releaseFrames=0;
        this.lighting=r.ev==="flash"
          ? {from:this.exposure,target:r.rgb as ExposureRGB,attack:Number(r.attack),release:Number(r.frames)}
          : {from:this.exposure,target:[target,target,target],attack:Number(r.frames),release:null};
        this.exposure=r.ev==="flash" ? 128 : target;
        this.exposureMs=present ? exposureFrames(this.lighting)*1000/60 : 0;
        this.elapsed=0;
        if (this.exposureMs) return {kind:"wait",ms:this.exposureMs};
      }
      // All five shared PCs put their cues before CATCH2/3 in LSCR:
      // ReleaseBmp, FB or VoiceStop. Keep both prefix cursors across the
      // child wait so returning (or skipping it) cannot replay those cues.
      if (this.resumeCall) {
        this.resumeCall = false;
        if (call?.script === "catch") this.sounds.push({ev:"seChEnd",ch:3,fade:60});
      } else if (call) {
        // CATCH replaces the underlying plate with B(0), including on a
        // skip. Otherwise 1001's incoming white plate leaks into 1002.
        if (call.script==="catch") {
          this.applyRec({ev:"img",clear:true,sprClear:true,transition:1,fade:0});
          this.exposure=128;
        }
        if (present) {
          this.resumeCall = true;
          // CATCH2/3 execute Wait(60) followed by the return tick.
          if (call.script !== "catch") return {kind:"wait",ms:61*1000/60};
          const {frames}=interludePlan(call.label);
          return {kind:"wait", ms:frames*1000/60,card:call.label};
        }
      }
      this.nextAudio=0;
      this.nextVisual=0;
      if (!op) return { kind: "end" };
      switch (op.t) {
        case "line": {
          const text = cleanText(this.tokens[op.token]);
          if (!text) break;
          const speaker = cleanText(this.tokens[this.speaker]) || null;
          return { kind: "line", text, speaker };
        }
        case "speaker": this.speaker = op.token; break;
        case "filter": this.filter = this.tokens[op.token].replace(/\.amp$/i, "") || null; break;
        case "effect":
          if (present && op.rec.ev === "wait" && Number(op.rec.frames)>0) {
            this.idx++;
            return {kind:"wait", ms:Number(op.rec.frames)*1000/60};
          }
          if (present && op.rec.ev === "waitVoice") {
            this.idx++;
            return {kind:"wait", ms:0, channel:Number(op.rec.ch ?? 0)};
          }
          if (op.rec.ev==="shake" && !present) break;
          this.applyRec(op.rec);
          // CAL mode 0 updates the date without presenting a card. Mode 1
          // waits for the complete animation before the next script event.
          if (present && op.rec.ev==="cal" && this.pendingCal?.mode===1) {
            this.idx++;
            return {kind:"wait",ms:calendarFrames*1000/60,calendar:this.pendingCal};
          }
          if (op.rec.ev==="shake" && this.shake?.wait) {
            this.idx++;
            return {kind:"wait",ms:this.shake.frames*1000/60,shake:true};
          }
          if (present && op.rec.ev==="spr" && this.bgFadeMs>0) {
            this.idx++;
            return {kind:"wait",ms:this.bgFadeMs,actor:true};
          }
          if (present && op.rec.ev==="img" && op.rec.wait!==false) {
            this.idx++;
            return {kind:"wait",ms:this.bgFadeMs,plate:true};
          }
          break;
        case "movie": return { kind: "movie", id: op.id };
        case "branch":
          if (!(skipping && this.skipBranches?.includes(this.idx)) &&
              (op.test === undefined || !evaluate(op.test, state))) {
            this.idx = op.to;
            continue;
          }
          break;
        case "set":
          state.g[op.key] = (op.add ? state.g[op.key] : 0) + evaluate(op.value, state);
          break;
        case "flag": {
          const key = evaluate(op.key, state);
          if (op.value && !state.flags.includes(key)) state.flags.push(key);
          if (!op.value) state.flags = state.flags.filter(f => f !== key);
          break;
        }
        case "choice": {
          // The client draws locked rows too. Keep one-based script values
          // separate from the dense list used by input and route traversal.
          const options: Choice[] = [];
          const rows = op.options.map((o, i) => {
            const label = cleanText(this.tokens[o.token]);
            const prefix = label.match(/^[０-９0-9]+[．.]\s*/)?.[0] ?? "";
            const choice = { text: label.slice(prefix.length), value: i + 1 };
            if (available(o, state)) options.push(choice);
            return { choice, prefix };
          });
          if (!options.length) throw new Error("No available option at " + this.scene + "/" + this.idx);
          return { kind: "choice", options, rows };
        }
        case "decrement": state.pick--; break;
        case "call":
          state.stack.push({ scene: this.scene, idx: this.idx + 1, pick: state.pick });
          state.pick = 0;
          return { kind: "goto", target: op.scene, label: op.label };
        case "goto":
          state.pick = 0;
          state.stack = [];
          return { kind: "goto", target: op.scene, label: op.label };
        case "return": {
          const frame = state.stack.pop();
          if (!frame) return { kind: "end" };
          state.pick = frame.pick;
          return { kind: "goto", target: frame.scene, idx: frame.idx };
        }
        case "end": return { kind: "end" };
      }
      this.idx++;
    }
    throw new Error("Unbounded scenario loop in " + this.scene);
  }

  choose(value: number) {
    const op = this.events[this.idx];
    if (op?.t !== "choice" || !op.options[value-1] || !available(op.options[value-1], this.route))
      throw new Error("Invalid choice");
    this.route.pick = value;
    this.idx++;
  }

  afterLine() {
    this.shake=undefined;
    this.paragraph = 0;
    this.paragraphs = 1;
    if (this.events[this.idx]?.t === "line") this.idx++;
  }

  afterParagraph() {
    if (this.paragraph+1>=this.paragraphs) return this.afterLine();
    this.paragraph++;
    // A click inside one text instruction must not retrigger its effects.
    this.restored=true;
  }

  afterMovie() {
    if (this.events[this.idx]?.t === "movie") this.idx++;
  }
}
