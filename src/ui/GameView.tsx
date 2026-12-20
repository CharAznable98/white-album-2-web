import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReadingMenu, type MenuEntry } from "./ReadingMenu";
import { ReadingToolbar } from "./ReadingToolbar";
import { setReaderScene } from "./browserBack";
import { HistoryPanel } from "./HistoryPanel";
import { Calendar } from "./Calendar";
import { calendarFiles } from "../engine/calendar";
import { CalendarLayer } from "../engine/calendarLayer";
import { usePortrait } from "./portrait";
import { useInputPrefs } from "./input";
import { ReadingLayer, type ReadingHandle, type ReaderLine, type ReaderRow, type ReaderChoice as ChoiceUi } from "./ReadingLayer";
import { Runner, type Step } from "../engine/runner";
import { restoreCast, restoredPlate } from "../engine/cast";
import type { HeldWindow } from "./WindowPlate";
import { SceneLibrary } from "../engine/scenes";
import { SceneStatus, type SceneRequest } from "./SceneStatus";
import { StoryMovie } from "./StoryMovie";
import { useAutoRead } from "./useAutoRead";
import { LoadIndicator } from "./LoadIndicator";
import { beginLoad, clearLoads, recentFailures } from "../engine/loadStatus";
import { RevealClock } from "../engine/text";
import { bindReading, finishReading, hasRead, passage } from "../engine/reading";
import { audio } from "../engine/audio";
import { newRoute, type Route } from "../engine/flow";
import { assetScope, movieUrl, sceneryPreview, scriptScope, voiceUrl } from "../engine/manifest";
import { upcomingVoice } from "../engine/voicePacks";
import { castAfterDialogue, correctedStems, entryPlate, frameAfterWait, indexedPlate, nextCalendar, nextWipe, permitsPreload, permitsConstrainedPreload, savedFrame, upcomingImage, upcomingScene, voicedChapterExit, watchPreload } from "../engine/lookahead";
import { ChapterHandoff } from "../engine/chapterHandoff";
import { MovieHandoff } from "../engine/movieHandoff";
import { FrameImages, cachedImage, getImage, interimPlate, preloadImage, prepareSavedFrame, prepareSavedPreview } from "../engine/imageCache";
import { quickScenery, rememberQuickScenery } from "./quickScenery";
import { Stage } from "../engine/stage";
import { bindGallery } from "../engine/gallery";
import { layerTimes } from "../engine/overlays";
import { paintExposure } from "../engine/exposure";
import { InterludeLayer } from "../engine/interlude";
import { captureSound, refreshSavedMusic, playEvents, prepareRestore, restoreSound, type SoundState } from "../engine/sound";
import { packHistory, unpackHistory } from "../engine/rewind";
import type { Manifest } from "../engine/manifest";

import { cursorAt, gameFlags, progressSession, readAuto, readQuick, rememberTab, resumeIndex, resumeSpeaker, validateReturnStack, unlock, type HistoryLine, type SaveBlob,
  writeAuto, writeCheckpoint, writeQuick, writeSave, type Settings } from "../engine/store";
import { noteChoice, noteSelection } from "../engine/journey";
import { clearPendingChoice, rememberChoice, type PendingChoice } from "../engine/pendingChoice";

interface Props {
  manifest: Manifest;
  prepared?:SceneLibrary;
  scope: string;
  startScene: string;
  startIdx?: number;
  /** saved sprites/bg/filter state to restore on resume */
  startBlob?: SaveBlob | null;
  startSelection?:PendingChoice;
  settings: Settings;
  onExit: () => void;
  onSettings: () => void;
}

const W = 1280;
const H = 720;
// Translations of the same passage can have different inline click stops.
type PassagePositions = Map<string, {paragraph:number; readOffset?:number}>;
/** render the canvas at device pixel ratio (capped) for crisp hi-DPI text */
const DPR = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;

export default function GameView(props: Props) {
  const { manifest, settings, onExit, onSettings } = props;
  const [profile]=useState(progressSession);
  useEffect(()=>bindGallery(profile),[profile]);
  useEffect(()=>bindReading(profile),[profile]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runnerRef = useRef<Runner | null>(null);
  const revealRef = useRef(0);
  const lineRef = useRef<ReaderLine | null>(null);
  const clockRef = useRef<RevealClock | null>(null);
  const choicesRef = useRef<ChoiceUi[]>([]);
  const [choiceRows,setChoiceRows] = useState<ReaderRow[]>([]);
  const movieRef = useRef<string[] | null>(null);
  const [movieParts, setMovieParts] = useState<string[] | null>(null);
  const [buffering,setBuffering]=useState<string|null>(null);
  const skipOnRef = useRef(false);
  const stageRef = useRef<Stage | null>(null);
  const frameImages=useMemo(()=>new FrameImages(),[]);
  const firstRestore=useRef<{runner:Runner;local?:ReturnType<typeof quickScenery>|null}>();
  const stageTime=useRef(0);
  const redraw = useRef(true);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const readingRef = useRef<ReadingHandle>(null);
  const [hidden, setHidden] = useState(false);
  // honor prefers-reduced-motion: show lines in full, no typewriter crawl
  const [motion] = useState(()=>window.matchMedia?.("(prefers-reduced-motion: reduce)"));
  const reducedRef = useRef(!!motion?.matches);
  const [movieIdx, setMovieIdx] = useState(0);
  const [, force] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuEntry, setMenuEntry] = useState<MenuEntry>("menu");
  const openMenu = (entry:MenuEntry="menu") => {
    setMenuEntry(entry);
    setBacklog(null);
    setMenuOpen(true);
  };
  const [toast, setToast] = useState<string | null>(null);
  const [backlog, setBacklog] = useState<HistoryLine[] | null>(null);
  const [calCard, setCalCard] = useState<Runner["pendingCal"]>(null);
  const [isFs, setIsFs] = useState(false);
  const [endCard, setEndCard] = useState<string | null>(null);
  const [liveText, setLiveText] = useState("");
  const closeMenu = () => {
    setMenuEntry("menu");
    setMenuOpen(false);
    // drop focus back to <body> so the next Space advances the line instead
    // of re-opening the menu (focused button would own the keystroke)
    requestAnimationFrame(() => {
      const el = document.activeElement;
      if (el instanceof HTMLButtonElement && !el.closest(".overlay, dialog")) el.blur();
    });
  };
  const moviePartsRef = useRef<string[] | null>(null);
  const movieIdxRef = useRef(0);
  moviePartsRef.current = movieParts;
  movieIdxRef.current = movieIdx;
  const backlogRef = useRef(false);
  backlogRef.current = backlog !== null;
  const menuOpenRef = useRef(false);
  menuOpenRef.current = menuOpen;
  const histRef = useRef<HistoryLine[]>([]);
  const rewind = useRef(new WeakMap<HistoryLine, SaveBlob>());
  const currentStop = useRef<SaveBlob | null>(props.startSelection ? props.startBlob??null : null);
  const replayChoice=useRef(props.startSelection);
  const pendingChoice=useRef(!!props.startSelection);
  const resumeOffset=useRef<number>();
  const passagePositions=useRef<PassagePositions>();
  const preserveAuto = useRef(true);
  const autoFailed = useRef(false);
  const [autoOn, setAutoOn] = useState(false);
  const [skipOn, setSkipOn] = useState(false);
  const sceneRef = useRef(props.startScene);
  const {sample,field}=usePortrait(canvasRef,!hidden && settings.windowStyle==="modern" &&
    sceneRef.current<"5000" && !movieParts);
  const loading = useRef(false);
  const requestId = useRef(0);
  const pending = useRef<AbortController|null>(null);
  const restoringFrame=useRef<AbortController>();
  const library=useMemo(()=>props.prepared ?? new SceneLibrary(manifest),[manifest,props.prepared]);
  const artworkHint = useRef<{controller:AbortController;url:string}>();
  const warmArtwork=(url:string,chapter:boolean)=>{
    if (artworkHint.current?.url===url && !artworkHint.current.controller.signal.aborted) return;
    artworkHint.current?.controller.abort();
    const controller=new AbortController();
    artworkHint.current=preloadImage(url,controller.signal,chapter?"chapter":"speculative")
      ? {url,controller} : undefined;
  };
  const logoHint=useRef<AbortController>();
  const movieHandoff=useMemo(()=>new MovieHandoff(),[]);
  const onMovieBuffered=useCallback((ready:boolean,remainingMs?:number)=>{
    const r=runnerRef.current;
    if (!r || loading.current || !movieRef.current || movieIdx!==movieRef.current.length-1) return;
    if (!ready || skipOnRef.current || reducedRef.current || menuOpenRef.current || backlogRef.current)
      movieHandoff.cancel();
    else void movieHandoff.prepare(manifest,r,true,remainingMs);
  },[manifest,movieIdx,movieHandoff]);
  const chapter=useMemo(()=>new ChapterHandoff(manifest,library),[manifest,library]);
  const canWarm=()=>!skipOnRef.current && !menuOpenRef.current && !backlogRef.current;
  const [request,setRequest] = useState<SceneRequest|null>(null);
  const activeScope = useRef("");
  const waitFrame = useRef<number | null>(null);
  const lastWaitFrame = useRef(0);
  const interlude = useRef<InterludeLayer | CalendarLayer | null>(null);
  const sound = useRef<SoundState>({});
  const hlRef = useRef(0);
  const advanceRef = useRef<(highlight?:number) => void>(() => {});
  const shownMs=useRef(0);
  const heldWindow=useRef<HeldWindow>();
  const timedPaused=useRef(false);

  useEffect(()=>{
    if (!motion) return;
    const changed=()=>{
      reducedRef.current=motion.matches;
      if (motion.matches && lineRef.current) {
        revealRef.current=lineRef.current.textLen;
        clockRef.current=null;
      }
      redraw.current=true;
      force(n=>n+1);
    };
    motion.addEventListener("change",changed);
    return ()=>motion.removeEventListener("change",changed);
  },[motion]);

  const draw = useCallback(() => {
    const cv = canvasRef.current;
    const runner = runnerRef.current;
    if (!cv || !runner || pending.current) return;
    if (!redraw.current && waitFrame.current===null && !stageRef.current?.needsRedraw &&
        !interlude.current) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    redraw.current=false;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.save();
    const ascp = assetScope(manifest, sceneRef.current);
    const stage = stageRef.current ??= new Stage((r,url)=>
      (audio.prioritizingIntro || movieHandoff.prioritizeEffect(r,url)) && permitsConstrainedPreload());
    const bgUrls=frameImages.draw(()=>{
      const bgUrls = stage.draw(ctx, runner, manifest, ascp, !reducedRef.current && !skipOnRef.current,stageTime.current);
      if (firstRestore.current?.runner===runner) {
        if (stage.frameReady) firstRestore.current=undefined;
        else {
          // During a normal transition keep the outgoing frame. A slot load
          // can come from a completely different route: never leave those
          // characters behind the new dialogue when one transfer stalls.
          ctx.clearRect(0,0,W,H);
          const preview=sceneryPreview(manifest,runner.scene,runner.bg??runner.bgStems?.[0]??"");
          if (preview && preview.original===bgUrls[0]) {
            const restore=firstRestore.current;
            const ready=cachedImage(preview.original) || cachedImage(preview.url) ||
              (preview.url!==preview.original && (permitsPreload() || permitsConstrainedPreload()) &&
                (manifest.losslessPlates?.includes(preview.original) ? interimPlate(preview.original) : getImage(preview.url)));
            if (!ready && restore.local===undefined) restore.local=quickScenery(manifest,preview.original) ?? null;
            const plate=ready || (restore.local?.original===preview.original && restore.local.canvas);
            if (plate) {
              ctx.drawImage(plate,0,0,W,H);
              paintExposure(ctx,runner.light(!reducedRef.current && !skipOnRef.current));
            }
          }
        }
      }
      interlude.current?.draw(ctx);
      return bgUrls;
    });
    const [dx,dy]=stage.messageOffset;
    const surface=cv.parentElement!;
    if (dx || dy) {
      // The canvas uses object-fit:contain. The reading layer also covers
      // the letterbox, so its own width is not the coordinate scale.
      const scale=Math.min(cv.clientWidth/W,cv.clientHeight/H);
      surface.style.setProperty("--shake-offset",dx*scale+"px "+dy*scale+"px");
    } else if (surface.style.getPropertyValue("--shake-offset")) {
      surface.style.removeProperty("--shake-offset");
    }
    // text box and choice controls live in a separate, resolution-independent layer.
    const choices = choicesRef.current;
    ctx.restore();
    sample();
    // test hook: lets the headless acceptance run detect and click choices
    (window as unknown as { __wa2?: unknown }).__wa2 = {
      options: choices.map(c => c.text),
      choices: choices.length,
      get rects() { return readingRef.current?.rects() ?? []; },
      get hover() {
        return choices.length ? hlRef.current : -1;
      },
      scene: sceneRef.current,
      get lang() { return settingsRef.current.lang; },
      get deadline() { return runner.dialogueDeadline; },
      get clockMs() { return runner.clockMs; },
      get layerMs() { return runner.layerMs; },
      get truncated() { return readingRef.current?.hasMore() ?? false; },
      line: lineRef.current?.excerpt.slice(0, 16) ?? null,
      paragraph: runner.paragraph,
      paragraphs: runner.paragraphs,
      get reveal() { return Math.floor(revealRef.current); },
      textLen: lineRef.current?.textLen ?? 0,
      get movie() {
        const mp = moviePartsRef.current;
        return mp ? [movieIdxRef.current, mp.length] : null;
      },
      bg: runner.bg,
      stems: runner.bgStems,
      bgUrls,
      ascp,
      get voice() {
        return audio.lastVoice;
      },
      get voicePlays() {
        return audio.voicePlays;
      },
      get sePlays() {
        return audio.sePlays;
      },
      get idx() {
        return runnerRef.current?.idx ?? -1;
      },
      get startIdx() {
        return props.startIdx;
      },
      get sprCount() {
        return Object.keys(runnerRef.current?.sprites ?? {}).length;
      },
      get sprKeys() {
        return Object.keys(runnerRef.current?.sprites ?? {});
      },
      get evs() {
        return (runnerRef.current?.events ?? []).slice(0, 5).map((e) => e.t);
      },
      get bgFading() {
        return stage.fading;
      },
      get choiceFading() {
        return readingRef.current?.fading() ?? false;
      },
      get audioState() {
        return audio.state();
      },
    };
  }, [manifest, props.scope]);

  // typewriter + render loop
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const cv=canvasRef.current;
    const resetTime = () => {
      // A suspended tab can receive no wait frames at all while hidden.
      // Resume both the stage and a pending scripted fade from this point.
      last=performance.now();
      lastWaitFrame.current=last;
      redraw.current=true;
    };
    document.addEventListener("visibilitychange",resetTime);
    const restored=()=>{
      stageRef.current?.restoreSurface();
      resetTime();
    };
    cv?.addEventListener("contextrestored",restored);
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      // The music continues under the menu. A hidden tab suspends Web Audio.
      const runner=runnerRef.current;
      if (!loading.current && !document.hidden && runner?.clockMs!==undefined &&
          !audio.waitingForEnsemble)
        runner.tick(Math.max(0,dt*1000));
      const line = lineRef.current;
      const reading=line && !loading.current && !document.hidden && !menuOpenRef.current &&
        !backlogRef.current && !hidden && !document.querySelector(".overlay,dialog[open]");
      if (line && reading && clockRef.current) {
        const next = clockRef.current.tick(revealRef.current,Math.min(dt,.12),settings.textSpeed);
        revealRef.current = Math.min(next,line.textLen);
        if (next >= line.textLen && !clockRef.current.paused) clockRef.current=null;
      }
      if (line) readingRef.current?.reveal(Math.floor(revealRef.current));
      if (reading && line && runner?.pacing &&
          settingsRef.current.timedDialogue && !reducedRef.current && !timedPaused.current &&
          !skipOnRef.current && waitFrame.current===null) {
        // Never consume an unread overflow page or run through a whole song
        // in one burst after a slow load, menu visit or late save restoration.
        shownMs.current+=Math.max(0,Math.min(120,dt*1000));
        if (!audio.waitingForEnsemble && runner.demoReady(shownMs.current,audio.voicePlaying()) &&
            !clockRef.current && !readingRef.current?.hasMore()) {
          finishReading(runner,true);
          advanceRef.current();
        }
      }
      // Unlike the absolute music timer, the scene clock pauses in menus.
      // Sample the layers at the time that will be recorded by a manual save.
      const stage=stageRef.current;
      const pendingArt=stage?.loadingLayers || stage?.loadingPlate;
      const paused=loading.current || document.hidden || menuOpenRef.current || backlogRef.current ||
        !!document.querySelector(".overlay, .controls-guide[open]");
      if (!paused) {
        const ms=Math.min(100,Math.max(0,dt*1000));
        stageTime.current+=ms;
        readingRef.current?.tickWindow(ms);
        if (runner?.tickCameraHold(ms)) redraw.current=true;
        if (runner && !redraw.current && !reducedRef.current && !skipOnRef.current &&
            stage?.hasLayers) runner.layerMs+=ms;
      }
      if (!paused || pendingArt || redraw.current) draw();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange",resetTime);
      cv?.removeEventListener("contextrestored",restored);
    };
  }, [draw, settings.textSpeed, hidden]);

  const snapshot = (runner: Runner, label: string, displayed=true): SaveBlob => ({
    sound: captureSound(sound.current),
    clockMs: runner.clockMs,
    layerTimes: layerTimes(runner.layers,runner.layerMs),
    paragraph: runner.paragraph || undefined,
    readOffset: displayed && lineRef.current?.novel ? lineRef.current.readOffset : undefined,
    exposure: runner.exposure,
    version: 1, cursor: cursorAt(runner.events[runner.idx]),
    scene: runner.scene, scope: activeScope.current, idx: runner.idx,
    positions: { ...runner.positions },
    weather: stageRef.current?.weatherSnapshot(runner) ?? (runner.weather ? { ...runner.weather } : null),
    spriteStyle: structuredClone(runner.spriteStyle),
    camera: stageRef.current?.snapshot(runner) ?? structuredClone(runner.camera),
    zoom: runner.camera.zoom, offsetY: -runner.camera.y,
    // The active line will be appended once when stepping the restored cursor.
    history: packHistory(histRef.current, rewind.current, displayed && runner.events[runner.idx]?.t === "line"),
    route: structuredClone(runner.route), speaker: runner.speaker, tod: runner.tod, chroma: runner.chroma,
    sprites: { ...runner.sprites }, bg: runner.bg, bgStems: runner.bgStems, filter: runner.filter,
    label: label.slice(0, 48), at: new Date().toISOString(),
  });

  useEffect(() => {
    const saveTab = () => {
      // A queued fast-forward tick can run even after the page is hidden.
      skipOnRef.current=false;
      setSkipOn(false);
      if (profile!==progressSession()) return rememberTab(null);
      const saved=currentStop.current;
      const r=runnerRef.current;
      if (saved && r && saved.scene===r.scene && saved.idx===r.idx)
        rememberTab({...refreshSavedMusic(saved)!,clockMs:r.clockMs,
          weather:stageRef.current?.weatherSnapshot(r)??saved.weather,
          camera:stageRef.current?.snapshot(r)??saved.camera,
          layerTimes:layerTimes(r.layers,r.layerMs),
          readOffset:lineRef.current?.novel ? readingRef.current?.readOffset()??saved.readOffset : undefined});
      else rememberTab(saved);
    };
    // On mobile, backgrounding may be the last notification before discard.
    const background=()=>{if (document.hidden) saveTab();};
    document.addEventListener("visibilitychange",background);
    window.addEventListener("pagehide", saveTab);
    return () => {
      document.removeEventListener("visibilitychange",background);
      window.removeEventListener("pagehide", saveTab);
    };
  }, []);

  const finishChoice = () => {
    if (pendingChoice.current) {
      clearPendingChoice();
      replayChoice.current=undefined;
      pendingChoice.current=false;
    }
  };

  const autosave = (blob: SaveBlob) => {
    finishChoice();
    currentStop.current = blob;
    // A new scene may open with a long animation and no resumable cursor.
    // Until this first stop, reload must still identify the previous save.
    setReaderScene(blob.scene);
    const success = profile===progressSession() && writeAuto(blob, preserveAuto.current);
    if (success) preserveAuto.current = false;
    if (!success && !autoFailed.current) setToast("自动存档失败，请检查浏览器存储空间或权限");
    autoFailed.current = !success;
  };

  const loadScene = useCallback(async (
    id: string, blob?: SaveBlob | null, transition?: { route: Route; idx?: number; label?: number; chroma: Runner["chroma"] },
    highlight?:number, positions?:PassagePositions,
  ) => {
    const ticket = ++requestId.current;
    setBuffering(null);
    chapter.enter(id,!!blob);
    movieHandoff.cancel();
    audio.cancelEffectPreloads();
    audio.cancelSongPreload();
    logoHint.current?.abort();
    artworkHint.current?.controller.abort();
    audio.cancelLookahead();
    pending.current?.abort();
    restoringFrame.current?.abort();
    const controller = pending.current = new AbortController();
    if (waitFrame.current !== null) cancelAnimationFrame(waitFrame.current);
    waitFrame.current = null;
    loading.current = true;
    setRequest(null);
    const sceneLoad=beginLoad("script",id);
    // Keep the previous frame readable on short transitions. Only a
    // sustained stall needs a modal dialog with an exit action.
    const slow = setTimeout(()=>setRequest({id}),2500);
    const timeout = setTimeout(()=>controller.abort(),15000);
    const clear = () => { clearTimeout(slow); clearTimeout(timeout);sceneLoad.finish(); };
    controller.signal.addEventListener("abort",clear,{once:true});
    // Rebuild the recorded option in the language the player selected it
    // in. A language change during the wait applies to the following stop.
    const scope = replayChoice.current && blob && blob===currentStop.current
      ? blob.scope : scriptScope(manifest, id, settingsRef.current.lang);
    let checkingSave=false;
    try {
      const pendingData=library.load(id,scope,controller.signal);
      const first=!blob ? indexedPlate(manifest,{scene:id,label:transition?.label,idx:transition?.idx},reducedRef.current) : undefined;
      if (first && canWarm()) chapter.entry(id,first);
      const restoring=blob?.route && !transition && permitsPreload();
      const prepared=restoring ? prepareRestore(blob.sound,controller.signal) : undefined;
      const saved=blob?.route && !transition ? savedFrame(manifest,blob) : undefined;
      const frame=restoring ? saved : undefined;
      if (saved?.size) frameImages.discardExcept(saved);
      if (saved?.size) restoringFrame.current=controller;
      if (frame?.size) prepareSavedFrame(frame,controller.signal);
      // Fetch the matching thumbnail alongside the script, never ahead of
      // the player's choice. A 3G entry preview already serves this role.
      const compactRestore=saved?.size && manifest.savePreviews && permitsConstrainedPreload();
      if (saved && compactRestore) void prepareSavedPreview(saved,controller.signal);
      const preview=saved && blob && sceneryPreview(manifest,id,blob.bg??blob.bgStems?.[0]??"");
      const cold=preview && saved?.has(preview.original) && !cachedImage(preview.original) && !cachedImage(preview.url);
      if (cold && preview.original!==preview.url &&
          (restoring || (compactRestore && !manifest.losslessPlates?.includes(preview.original))))
        preloadImage(preview.url,controller.signal,"chapter");
      // A usable script is sufficient to resume reading. The stage
      // adopts the outstanding image transfers on its first frame.
      const data=await pendingData;
      controller.signal.throwIfAborted();
      const {txt,program}=data;
      if (ticket !== requestId.current) return;
      const runner = new Runner();
      const route = structuredClone(transition?.route ?? blob?.route ?? newRoute());
      // The native 2033 → 3001 transition sets flag 21 before leaving CC.
      // Direct entry without it must not unlock flag 5 for unrelated saves.
      if (!transition && /^3/.test(id) && !route.flags.includes(21) && !gameFlags().includes(21)) {
        route.preview = true;
      }
      // Keep the exact conditions under which the choice was offered,
      // without losing newer global unlocks from another tab on disk.
      const flags=gameFlags();
      if (!pendingChoice.current) route.flags = [...new Set([...route.flags, ...flags])];
      if (!transition && route.preview) setToast("终章预览 · 本次通关标记仅保存在此路线中");
      checkingSave=!!blob?.route;
      runner.load(id, txt, program, route, blob?.route ? resumeIndex(blob, program) : transition?.idx, transition?.label);
      if (blob?.route && (route.stack.length || __RETURN_SITES__[id])) {
        await validateReturnStack(blob,route,program,runner.idx,async(callee,caller)=>
          (__RETURN_SITES__[callee]??[]).filter(site=>site.scene===caller));
        controller.signal.throwIfAborted();
        if (ticket!==requestId.current) return;
      }
      checkingSave=false;
      // SLoad and SCall inherit 171. Starting from the title resets to 256.
      if (transition) runner.chroma=transition.chroma;
      // Loading a slot written in another language starts a fresh set of
      // positions. Keep its original stop before the translation clamps it.
      if (!positions && blob?.route && blob.scope!==scope && runner.idx===blob.idx && program.pages?.[runner.idx]?.novel)
        positions=new Map([[blob.scope,{paragraph:blob.paragraph??0,readOffset:blob.readOffset}]]);
      const position=positions?.get(scope) ?? (blob?.scope===scope ? blob : undefined);
      resumeOffset.current=blob?.route && runner.idx===blob.idx ? position?.readOffset : undefined;
      if (!transition) {
        histRef.current = unpackHistory(blob?.history, rewind.current);
        preserveAuto.current = true;
        setSkipOn(false);
        skipOnRef.current = false;
        setAutoOn(false);
        setCalCard(null);
      }
      if (blob?.route) {
        runner.restoreStop(blob.clockMs,blob.layerTimes,blob.exposure);
        runner.paragraph = position?.paragraph ?? blob.paragraph ?? 0;
        restoreCast(runner,program,runner.idx,blob);
        runner.camera = structuredClone(blob.camera ?? {x:0, y:-(blob.offsetY ?? 0), zoom:blob.zoom ?? 1});
        runner.weather = blob.weather ? { ...blob.weather } : null;
        runner.speaker = resumeSpeaker(blob,program,runner.idx);
        runner.bg = blob.bg;
        runner.bgStems = correctedStems(id,blob.tod,restoredPlate(program,runner.idx,runner.route.pick,blob.bgStems));
        runner.filter = blob.filter;
        // Old saves did not distinguish untouched color from explicit 255.
        runner.chroma = blob.chroma ?? (blob.filter?.toLowerCase()==="sepia" ? 0 : 256);
        runner.tod = blob.tod ?? null;
      } else if (blob) {
        setToast("旧存档缺少分支记录，已从本场景开头载入");
      }
      if (!transition) sound.current = restoreSound(blob?.sound,prepared);
      interlude.current?.dispose();
      interlude.current = null;
      setEndCard(null);
      runnerRef.current = runner;
      firstRestore.current=blob?.route ? {runner} : undefined;
      library.commit(data);
      if (!blob && !first && canWarm())
        chapter.entry(id,entryPlate(manifest,{scene:id,idx:runner.idx},program,reducedRef.current));
      activeScope.current = scope;
      sceneRef.current = id;
      document.title = `${id < "2001" ? "IC 章" : id < "3001" ? "CC 章" : id < "5000" ? "Coda 章" : "追加小说"} · WHITE ALBUM 2 ～closing chapter～`;
      lineRef.current = null;
      passagePositions.current=positions;
      heldWindow.current=undefined;
      choicesRef.current = [];
      setHidden(false);
      movieRef.current = null;
      setMovieParts(null);
      setRequest(null);
      loading.current = false;
      advanceRef.current(highlight);
      return true;
    } catch (err) {
      if (ticket !== requestId.current) return;
      const timedOut=controller.signal.aborted;
      controller.abort();
      chapter.cancel();
      console.warn("Scene load failed",id,err);
      loading.current = true;
      skipOnRef.current = false;
      setSkipOn(false);
      setAutoOn(false);
      if (checkingSave && !timedOut) {
        setRequest({id,invalidSave:true});
        return;
      }
      setRequest({id,offline:!navigator.onLine,timedOut,retry:()=>{
        if (ticket===requestId.current) void loadScene(id,blob,transition,highlight,positions);
      }});
    } finally {
      clear();
      if (pending.current===controller) pending.current=null;
    }
  }, [manifest,library]);

  useEffect(() => {
    const debug=window as unknown as {__wa2Load?:unknown;__wa2Audio?:unknown;__wa2?:unknown};
    debug.__wa2Load = (id: string) => loadScene(id);
    debug.__wa2Audio = audio;
    return ()=>{
      delete debug.__wa2Load;
      delete debug.__wa2Audio;
      delete debug.__wa2;
    };
  }, [loadScene]);

  useEffect(() => {
    skipOnRef.current = skipOn;
  }, [skipOn]);

  const waitingForArt=useRef(false);
  const chapterPause=useRef(false);
  const waitForScene = ({ms,channel,se,sync,close,actor,plate,shake,card}:Extract<Step,{kind:"wait"}>) => {
    const runner=runnerRef.current!;
    const previous=runner.events[runner.idx-1];
    const pause=previous?.t==="effect" && previous.rec.ev==="wait";
    if (pause && !skipOnRef.current && !reducedRef.current && !menuOpenRef.current && !backlogRef.current)
      void movieHandoff.prepare(manifest,runner,false);
    if (plate && ms>=1000 && !reducedRef.current && canWarm() && permitsConstrainedPreload())
      movieHandoff.afterClear(manifest,runner);
    let next=card!==undefined || pause ? upcomingScene(runner,true) : undefined;
    let shot=pause && !next && card===undefined && ms>=3000 && !reducedRef.current
      ? frameAfterWait(manifest,runner) : undefined;
    let cardDestination=card!==undefined ? next?.scene : undefined;
    const logo=runner.pendingInterlude;
    let cardLabel=next && pause && card===undefined ? runner.chapterCard : undefined;
    chapterPause.current=!!(next && pause && logo?.script==="catch" && !actor && !plate && !sync && !close);
    let visibleMs=0;
    waitingForArt.current=!!(actor || plate);
    const deadline = (runnerRef.current?.clockMs??0)+ms;
    const line=lineRef.current;
    const lastWindow=heldWindow.current;
    if (close && (line || lastWindow)) {
      heldWindow.current=close.frames ? {...close,height:readingRef.current?.height()??0} : undefined;
    } else if ((actor || shake) && line) {
      heldWindow.current={novel:line.novel,height:readingRef.current?.height()??0};
    }
    if (!sync) lineRef.current = null;
    force(n => n+1);
    lastWaitFrame.current=performance.now();
    const frame = (now: number) => {
      const paused = document.hidden || menuOpenRef.current || backlogRef.current ||
        document.querySelector(".overlay, .controls-guide[open]");
      if (!paused) {
        // In 1008 the opening two Wait(60) calls precede StartTimer.
        // Count those beats from playback, with the same bounded grace
        // as the absolute music clock. Taps can still dismiss each wait.
        const dt=pause && audio.waitingForConcert ? 0 : Math.max(0,Math.min(100,now-lastWaitFrame.current));
        visibleMs+=dt;
        const limited=!reducedRef.current && permitsConstrainedPreload();
        if (limited && plate && movieHandoff.awaitingCue && canWarm() && ms>350) {
          const mask=movieHandoff.duringWipe(runner);
          if (mask) warmArtwork(mask,true);
        }
        // Let the current shot and its sound start first. Count visible
        // time only. A tap that skips this wait never starts a timer.
        if (shot && visibleMs>=(limited ? 1800 : 450) && ms>600 && canWarm() &&
            !reducedRef.current && (limited || permitsPreload()) && !audio.effectStarting) {
          chapter.nextShot(shot);
          shot=undefined;
        }
        // A new plate can halve the bandwidth just as the first audio
        // blocks start. Yield to the current cue, bounded by half the
        // shortest card so a stalled request cannot block incoming art.
        const waitingForCue=limited && card!==undefined &&
          visibleMs<5000 && audio.effectLoading(3);
        if (next && !waitingForCue && visibleMs>=(limited && card===undefined ? 0 : 200) &&
            canWarm() && (permitsPreload() || limited)) {
          chapter.prepare(next,scriptScope(manifest,next.scene,settingsRef.current.lang),
            reducedRef.current,card!==undefined ? "card" : "pause");
          next=undefined;
        }
        // A second tap can skip the entire logo. On 3G leave the first
        // half second to the small files both paths actually need.
        if (cardLabel!==undefined && !next && canWarm() && !reducedRef.current &&
            (permitsPreload() || (permitsConstrainedPreload() && (!chapterPause.current || visibleMs>=500)))) {
          if (!logoHint.current || logoHint.current.signal.aborted) {
            logoHint.current=new AbortController();
            void InterludeLayer.prepareCard(cardLabel,manifest,assetScope(manifest,runner.scene),logoHint.current.signal);
          }
          cardLabel=undefined;
        }
        // Once the actual card is on screen, use the quiet part of its
        // animation. Don't compete with the logo, plate or opening sound.
        if (cardDestination && !waitingForCue && visibleMs>=2500 && !skipOnRef.current && !reducedRef.current) {
          chapter.cast(cardDestination);
          cardDestination=undefined;
        }
        ms = sync ? deadline-(runnerRef.current?.clockMs??0) : ms-dt;
        if (runnerRef.current) runnerRef.current.elapsed+=dt;
        const effect=interlude.current?.advance(dt);
        if (effect!==undefined && runnerRef.current) {
          playEvents(manifest,assetScope(manifest,runnerRef.current.scene),sound.current,
            [{ev:"seCh",ch:3,id:effect,loop:0,vol:255}],skipOnRef.current);
          logoHint.current?.abort();
        }
      }
      lastWaitFrame.current=now;
      const soundPending = (channel !== undefined && audio.voiceBusy(channel)) ||
        (se !== undefined && audio.effectBusy(se));
      if (paused || (!skipOnRef.current && (ms>0 || soundPending))) {
        waitFrame.current = requestAnimationFrame(frame);
        return;
      }
      waitFrame.current = null;
      interlude.current?.dispose();
      interlude.current = null;
      advanceRef.current();
    };
    waitFrame.current = requestAnimationFrame(frame);
  };

  const commitChoice=useCallback((runner:Runner,c:ChoiceUi)=>{
    runner.choose(c.value);
    choicesRef.current = [];
    hlRef.current = 0;
    histRef.current.push({ speaker: null, text: `▶ ${c.text}` });
    const previous = currentStop.current;
    if (previous?.cursor?.kind === "choice")
      rewind.current.set(histRef.current[histRef.current.length - 1], { ...previous, history: undefined });
    if (histRef.current.length > 300) histRef.current.shift();
    force((v) => v + 1);
  },[]);

  const advanceLoop = useCallback(
    (highlight?:number,finishChapterPause=false) => {
      if (loading.current) return;
      redraw.current=true;
      // A real advance ends this bookmark's lifetime, even when the next
      // paragraph shares the same script index. Loads have cleared lineRef.
      if (lineRef.current) passagePositions.current=undefined;
      if (lineRef.current && !sound.current.voice0?.loop) {
        audio.leaveVoiceLine();
        delete sound.current.voice0;
      }
      const runner = runnerRef.current;
      if (!runner) return;
      for (let guard = 0; guard < 400; guard += 1) {
        let skip = skipOnRef.current;
        // A second tap in the silence immediately before a chapter card
        // finishes that transition. Never enter skip mode or skip a line.
        const step = runner.step(!skip && !reducedRef.current && !finishChapterPause,skip);
        const parsed = step.kind==="line" ? passage(runner) : null;
        if (skip && !settingsRef.current.skipUnread &&
            (step.kind === "movie" || (step.kind === "line" && !hasRead(runner)))) {
          skip = skipOnRef.current = false;
          setSkipOn(false);
          setToast(step.kind === "movie" ? "已停在影片前" : "已停在未读剧情");
        }
        if (!runner.route.preview) unlock(runner.route.flags,profile);
        playEvents(manifest, assetScope(manifest, runner.scene), sound.current, runner.sounds, skip);
        if (step.kind!=="wait") movieHandoff.cancel();
        if (runner.pendingCal) {
          // Reduced motion retains a short static label over the next line.
          setCalCard(reducedRef.current && !skip && runner.pendingCal.mode ? runner.pendingCal : null);
          runner.pendingCal = null;
        }
        if (step.kind === "wait") {
          const upcoming=runner.events[runner.idx];
          if (runner.scene==="1001" && upcoming?.t==="movie" && upcoming.id===1 && !skip) {
            if (permitsPreload(true))
              setBuffering(movieUrl(manifest,upcoming.id*10)?.split("|")[0]??null);
            else if (!reducedRef.current && canWarm() && step.ms>450)
              movieHandoff.prepareOpening(manifest,runner);
          }
          if (step.calendar) {
            interlude.current=frameImages.include(()=>new CalendarLayer(step.calendar!));
          } else if (step.card!==undefined) {
            interlude.current=frameImages.include(()=>new InterludeLayer(step.card!,manifest,assetScope(manifest,runner.scene)));
          }
          waitForScene(step);
          return;
        }
        heldWindow.current=undefined;
        // If the language changed during a wait or an outstanding request,
        // translate this new stop before publishing it to history or autosave.
        if ((step.kind==="line" || (step.kind==="choice" && !replayChoice.current)) &&
            activeScope.current!==scriptScope(manifest,runner.scene,settingsRef.current.lang)) {
          void loadScene(runner.scene,snapshot(runner,"",false),undefined,highlight,passagePositions.current);
          return;
        }
        const lineVoiceUrl = sound.current.voice0?.url ?? null;
        if (step.kind === "line" && parsed) {
          const ev = step;
          shownMs.current=0;
          timedPaused.current=false;
          const readOffset=parsed.novel && resumeOffset.current!==undefined && resumeOffset.current<=parsed.text.length
            ? resumeOffset.current : undefined;
          resumeOffset.current=undefined;
          const immediate=reducedRef.current || readOffset!==undefined;
          clockRef.current = immediate ? null : new RevealClock(parsed.beats);
          lineRef.current = {
            // The next keydown can end skip before React commits this line.
            // Keep its opening transition tied to the script step.
            skipped:skip,
            readOffset,
            runs: parsed.runs,
            start: parsed.start,
            novel: parsed.novel,
            scene: runner.scene,
            paragraph: runner.paragraph,
            paragraphs: runner.paragraphs,
            excerpt: parsed.excerpt,
            text: parsed.text,
            speaker: ev.speaker,
            textLen: parsed.text.length,
          };
          histRef.current.push({
            speaker: ev.speaker,
            text: parsed.excerpt,
            voice: lineVoiceUrl,
          });
          if (histRef.current.length > 300) histRef.current.shift();
          setLiveText(ev.speaker ? `${ev.speaker}：${parsed.excerpt}` : parsed.excerpt);
          const saved = snapshot(runner, parsed.excerpt);
          rewind.current.set(histRef.current[histRef.current.length - 1], { ...saved, history: undefined });
          autosave(saved);
          revealRef.current = immediate ? parsed.text.length : parsed.start;
          force((v) => v + 1);
          return;
        }
        if (step.kind === "choice") {
          const replay=replayChoice.current;
          const before=currentStop.current;
          if (replay && before?.scene===runner.scene && before.idx===runner.idx) {
            replayChoice.current=undefined;
            const option=step.options.find(o=>o.value===replay.value);
            if (option) {
              // The original click already recorded this journey node.
              // Reapply only a still-visible choice, from the prior route.
              runner.route.trail=replay;
              commitChoice(runner,option);
              continue;
            }
          }
          setLiveText(`分支：${step.options.map(o => o.text).join(" · ")}`);
          const decision = snapshot(runner, "分支");
          autosave(decision);
          const seen = profile===progressSession() ? noteChoice(decision) : undefined;
          setChoiceRows(step.rows.map(row=>({...row,seen:!!seen?.has(row.choice.value)})));
          choicesRef.current = step.options;
          setSkipOn(false);
          setAutoOn(false);
          hlRef.current = Math.max(0,step.options.findIndex(o=>o.value===highlight));
          lineRef.current = null;
          force((x) => x + 1);
          return;
        }
        if (step.kind === "movie") {
          setBuffering(null);
          const url = movieUrl(manifest, step.id * 10);
          const parts = url ? url.split("|") : [];
          if (skipOnRef.current || !parts.length) {
            runner.afterMovie();
            continue;
          }
          autosave(snapshot(runner, "影片"));
          movieRef.current = parts;
          setMovieParts(parts.length ? parts : null);
          setMovieIdx(0);
          lineRef.current = null;
          choicesRef.current = [];
          setLiveText(parts.length ? "影片播放中：点击跳过" : "");
          return;
        }
        if (step.kind === "goto") {
          void loadScene(step.target, null, { route: runner.route, idx: step.idx, label: step.label, chroma: runner.chroma });
          return;
        }
        const names: Record<string, string> = {
          "2025": "CC NORMAL END", "2322": "小春线 END",
          "2412": "千晶 TRUE END", "2413": "千晶 NORMAL END",
          "2517": "麻理线 END", "3024": "终章 NORMAL END",
          "3111": "和纱 TRUE END", "3211": "雪菜 TRUE END", "3909": "终章 · 浮气 END",
        };
        lineRef.current = null;
        loading.current = true;
        setEndCard(names[sceneRef.current] ?? "END");
        const ticket = requestId.current;
        setTimeout(() => { if (ticket === requestId.current) onExit(); }, 1800);
        return;
      }
    },
    [loadScene, manifest, onExit, props.scope,commitChoice],
  );

  advanceRef.current = advanceLoop;

  // A normal advance may spend several frames on cues before the stage
  // asks for its image. Keep that transfer alive for the stage to adopt.
  const visibleLine=lineRef.current;
  const reducedMotion=motion?.matches;
  const dateHint=waitFrame.current!==null && runnerRef.current ? nextCalendar(runnerRef.current) : undefined;
  const dateScene=sceneRef.current;
  useEffect(()=>{
    if (!dateHint || skipOn || reducedMotion || menuOpen || backlog || loading.current ||
        (!permitsPreload() && !permitsConstrainedPreload())) return;
    const controller=new AbortController();
    const files=calendarFiles(dateScene,dateHint==="weekday");
    // On 3G give the tiny type sheets first use of the connection. The
    // actual card claims the same transfers before this effect cleans up.
    if (!permitsPreload()) files.pop();
    for (const url of files) preloadImage(url,controller.signal,"chapter");
    return watchPreload(()=>controller.abort());
  },[dateHint,dateScene,skipOn,reducedMotion,menuOpen,backlog]);
  const timedSkyHint=useRef<AbortController>();
  useEffect(()=>{
    const r=runnerRef.current,voice=sound.current.voice0;
    if (!visibleLine || !r || !voice || voice.loop || skipOn || menuOpen || backlog ||
        hidden || reducedMotion || (!permitsConstrainedPreload() && !permitsPreload())) return;
    const dest=permitsConstrainedPreload() ? voicedChapterExit(r) : undefined;
    const cast=dest ? undefined : castAfterDialogue(manifest,r);
    if (!dest && !cast) return;
    let frame=0;
    const listen=()=>{
      if (runnerRef.current!==r || lineRef.current!==visibleLine || voice!==sound.current.voice0 ||
          loading.current || !canWarm() || reducedRef.current ||
          (!permitsConstrainedPreload() && !(cast && permitsPreload())) ||
          !audio.voiceBusy()) return;
      const timing=audio.voiceWindow(voice.url);
      if (dest && timing && timing.remaining<7) return;
      const stage=stageRef.current;
      if (!timing || timing.elapsed<.3 || cast && !audio.voicesReady(cast.voices) ||
          audio.effectStarting || !stage || redraw.current ||
          stage.loadingPlate || stage.loadingLayers) {
        frame=requestAnimationFrame(listen);
        return;
      }
      if (dest) chapter.voicedExit(dest);
      else if (cast) chapter.nextShot(cast.urls);
    };
    frame=requestAnimationFrame(listen);
    return ()=>cancelAnimationFrame(frame);
  },[manifest,chapter,visibleLine,skipOn,menuOpen,backlog,hidden,reducedMotion]);
  useEffect(()=>{
    const cancel=()=>{
      artworkHint.current?.controller.abort();
      // Chromium also signals minor changes to RTT on the same 3G link.
      // Keep the movie's transfer if it is still eligible.
      if ((!movieRef.current && !movieHandoff.awaitingCue) || !permitsConstrainedPreload()) movieHandoff.cancel();
      audio.cancelLookahead();
      if (!chapter.constrained) {
        // The timed sky starts before ChapterHandoff owns the next scene.
        if (logoHint.current!==timedSkyHint.current || !permitsConstrainedPreload())
          logoHint.current?.abort();
        library.cancelPending();
        chapter.cancel();
      }
      setBuffering(null);
    };
    return watchPreload(cancel,()=>setBuffering(null));
  },[library,chapter]);
  useEffect(()=>{
    // In 1003 the last six seconds of subtitles already count as the
    // script's WAIT. Prepare just the sky, never the next chapter here.
    const r=runnerRef.current;
    if (!visibleLine || !r || r.pacing!=="hold" || !settings.timedDialogue || reducedMotion ||
        skipOn || menuOpen || backlog || hidden || !upcomingScene(r)) return;
    const label=r.chapterCard;
    if (label===undefined || label<100 || !permitsConstrainedPreload()) return;
    let frame=0;
    const settle=()=>{
      if (lineRef.current!==visibleLine || runnerRef.current!==r || loading.current ||
          !canWarm() || !permitsConstrainedPreload() || timedPaused.current || reducedRef.current) return;
      const stage=stageRef.current;
      if (shownMs.current<900 || !stage || redraw.current || stage.loadingPlate || stage.loadingLayers) {
        frame=requestAnimationFrame(settle);
        return;
      }
      if (logoHint.current && !logoHint.current.signal.aborted) return;
      const controller=new AbortController();
      logoHint.current=timedSkyHint.current=controller;
      void InterludeLayer.prepareCard(label,manifest,assetScope(manifest,r.scene),controller.signal);
    };
    frame=requestAnimationFrame(settle);
    return ()=>{
      cancelAnimationFrame(frame);
      // The following wait adopts this same controller on normal advance.
      if (lineRef.current===visibleLine) timedSkyHint.current?.abort();
    };
  },[visibleLine,manifest,settings.timedDialogue,reducedMotion,skipOn,menuOpen,backlog,hidden]);
  useEffect(()=>{
    const r=runnerRef.current;
    if (skipOn || menuOpen || backlog || loading.current) {
      artworkHint.current?.controller.abort();
      if (skipOn || menuOpen || backlog) {
        chapter.cancel();
        logoHint.current?.abort();
        movieHandoff.cancel();
      }
      library.cancelPending();
      return;
    }
    if (!visibleLine || !r || hidden) return;
    const wipe=!reducedMotion && nextWipe(manifest,r);
    const eligible=()=>permitsPreload() || !!wipe && permitsConstrainedPreload();
    if (!eligible()) return;
    // An earlier prediction already shares the measured link with the
    // effect. Reserve bytes only for a transfer that has yet to start.
    if (wipe && audio.effectStarting &&
        (artworkHint.current?.url!==wipe || artworkHint.current.controller.signal.aborted)) audio.anticipateWipe();
    const current=()=>!loading.current && !skipOnRef.current && !menuOpenRef.current &&
      !backlogRef.current && lineRef.current===visibleLine && runnerRef.current===r && eligible();
    const painted=()=>stageRef.current && !redraw.current && !stageRef.current.loadingPlate &&
      !stageRef.current.loadingLayers;
    const voice=!wipe && manifest.voicePacks && voiceUrl(upcomingVoice(r.events,r.idx));
    const url=wipe || upcomingImage(manifest,r);
    const scene=!wipe && upcomingScene(r);
    if (!voice && !url && !scene) return;
    let voiceTimer:number|undefined, artTimer:number|undefined, sceneTimer:number|undefined;
    const hint=()=>{
      if (!url || !current() || !painted()) return;
      // Don't add a third large download while a sound and an intro
      // are trading bandwidth. The stage can still claim the image.
      if (wipe ? audio.effectStarting : audio.sharingAudio) {
        artTimer=window.setTimeout(hint,300);
        return;
      }
      warmArtwork(url,!!wipe);
    };
    // On a cold connection the current frame may take longer than the
    // entire delay. Start counting only after its textures are available.
    const settle=()=>{
      if (!current()) return;
      if (!painted()) { frame=requestAnimationFrame(settle); return; }
      if (voice) voiceTimer=window.setTimeout(()=>{if (current() && painted()) audio.preloadVoice(voice);},450);
      if (url) artTimer=window.setTimeout(hint,600);
      if (scene) sceneTimer=window.setTimeout(()=>{
        if (current() && painted()) chapter.prepare(scene,scriptScope(manifest,scene.scene,settingsRef.current.lang),
          reducedRef.current,"reading");
      },500);
    };
    let frame=requestAnimationFrame(settle);
    return ()=>{
      cancelAnimationFrame(frame);
      clearTimeout(voiceTimer);
      clearTimeout(artTimer);
      clearTimeout(sceneTimer);
      audio.cancelLookahead();
    };
  },[manifest,library,visibleLine,skipOn,menuOpen,backlog,hidden,reducedMotion]);

  useEffect(() => {
    if (!audio.ensure()) setToast("当前浏览器不支持 Web Audio，剧情将静音播放");
    const diagnostics=window as Window & {__wa2LoadFailures?:typeof recentFailures};
    diagnostics.__wa2LoadFailures=recentFailures;
    void loadScene(props.startScene, props.startBlob);
    return () => {
      requestId.current++;
      movieHandoff.cancel();
      chapter.cancel();
      artworkHint.current?.controller.abort();
      logoHint.current?.abort();
      library.cancelPending();
      frameImages.discardExcept();
      stageRef.current?.dispose();
      interlude.current?.dispose();
      delete diagnostics.__wa2LoadFailures;
      clearLoads();
      pending.current?.abort();
      restoringFrame.current?.abort();
      if (waitFrame.current !== null) cancelAnimationFrame(waitFrame.current);
      waitFrame.current = null;
      audio.stopAll();
    };
  }, [props.startScene, props.startBlob, loadScene]);

  // Never turn an in-flight wait or movie into a dialogue save. Apply a
  // pending language change on the next stable line or choice.
  useEffect(() => {
    const runner = runnerRef.current;
    if (runner && !loading.current && waitFrame.current===null && !movieRef.current &&
        activeScope.current!==scriptScope(manifest,runner.scene,settings.lang)) {
      const positions:PassagePositions|undefined=lineRef.current?.novel
        ? passagePositions.current ?? new Map() : undefined;
      positions?.set(activeScope.current,{
        paragraph:runner.paragraph,
        readOffset:readingRef.current?.readOffset() ?? currentStop.current?.readOffset,
      });
      void loadScene(runner.scene,snapshot(runner,""),undefined,choicesRef.current[hlRef.current]?.value,positions);
    }
  });

  const pickChoice = (c: ChoiceUi) => {
    const runner = runnerRef.current;
    if (loading.current || !runner || !choicesRef.current.includes(c)) return;
    const previous=currentStop.current;
    if (profile===progressSession()) noteSelection(runner.route,previous,c);
    commitChoice(runner,c);
    advanceLoop();
    // Most choices immediately reach another stop. Only a wait or a
    // pending scene change needs a receipt for the reload window.
    if (currentStop.current===previous && profile===progressSession())
      pendingChoice.current=rememberChoice(manifest,previous,runner.route.trail);
  };

  const advanceStep = () => {
    if (waitFrame.current !== null && !loading.current) {
      cancelAnimationFrame(waitFrame.current);
      waitFrame.current = null;
      if (interlude.current || chapterPause.current) logoHint.current?.abort();
      interlude.current?.dispose();
      interlude.current = null;
      // A tap completes the blocking novel fade. Ordinary WR runs in
      // parallel with the following scene and keeps its own duration.
      if (waitingForArt.current || stageRef.current?.loadingPlate)
        stageRef.current?.finishTransition(runnerRef.current ?? undefined);
      if (heldWindow.current?.novel && heldWindow.current.frames!==undefined)
        heldWindow.current=undefined;
      advanceLoop(undefined,chapterPause.current);
      return;
    }
    if (loading.current || !lineRef.current) return;
    const runner = runnerRef.current;
    if (!runner) return;
    const line = lineRef.current;
    if (line && revealRef.current < line.textLen) {
      revealRef.current = line.textLen;
      clockRef.current = null;
      return;
    }
    if (readingRef.current?.page()) return;
    finishReading(runner);
    advanceLoop();
  };

  const toggleDialogue = () => {
    if (!lineRef.current || movieRef.current || choicesRef.current.length) return;
    setAutoOn(false);
    setSkipOn(false);
    setHidden(v => !v);
  };
  const continueReading = () => {
    if (hidden) setHidden(false);
    else if (autoOn || skipOn) {
      setAutoOn(false);
      setSkipOn(false);
    } else advanceStep();
  };
  const toggleAuto = () => {
    if (choicesRef.current.length) return;
    timedPaused.current=false;
    setSkipOn(false);
    setAutoOn(v => !v);
  };
  const toggleSkip = () => {
    if (choicesRef.current.length) return;
    const runner = runnerRef.current;
    if (!skipOnRef.current && !settingsRef.current.skipUnread && runner && !hasRead(runner)) {
      setToast("未读剧情已保护，可在设定中允许跳过");
      return;
    }
    setAutoOn(false);
    setSkipOn(v => !v);
  };

  // keyboard: galgame convention — space/enter advances, arrows pick choices, Esc menus
  const { keys } = useInputPrefs();
  const keyFns = useRef({ pick: pickChoice, adv: continueReading, hidden, quick, previousPage });
  keyFns.current = { pick: pickChoice, adv: continueReading, hidden, quick, previousPage };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (loading.current || movieRef.current) return;
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented) return;
      if (e.key !== "Escape" && e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.matches("select,input,textarea"))) return;
      const key = e.key.toLowerCase();
      if (keyFns.current.hidden) {
        if (key === keys.hide || [" ", "Enter", "Escape", "ArrowRight"].includes(e.key)) {
          e.preventDefault();
          setHidden(false);
        }
        return;
      }
      if (e.key !== "Escape" && (menuOpenRef.current || backlogRef.current ||
        document.querySelector(".overlay, .controls-guide[open]")) && !(backlogRef.current && key === keys.log)) return;
      if (key === keys.log) {
        e.preventDefault();
        setBacklog((b) => (b ? null : histRef.current.slice(-200).reverse()));
        return;
      }
      if (key === keys.quickSave || key === keys.quickLoad) {
        e.preventDefault();
        keyFns.current.quick(key===keys.quickSave ? "save" : "load");
        return;
      }
      const choices = choicesRef.current;
      const fns = keyFns.current;
      if (!fns) return;
      if (e.key==="PageUp") {
        e.preventDefault();
        fns.previousPage();
        return;
      }
      // A paging command must never select a route.
      if (e.key==="PageDown" && choices.length) { e.preventDefault(); return; }
      // A prompt can appear between two presses of the reading arrow,
      // before any choice has focus. Direction keys only move the highlight.
      if (choices.length && ["ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(e.key)) {
        e.preventDefault();
        const d = e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 1;
        hlRef.current = (hlRef.current + d + choices.length) % choices.length;
        readingRef.current?.focusChoice(hlRef.current);
        force((v) => v + 1);
        return;
      }
      // a focused button (modal dialogs autofocus their primary action)
      // owns Enter/Space natively — don't swallow it as a line advance
      const onButton =
        e.target instanceof HTMLElement && e.target.tagName === "BUTTON";
      if (
        onButton &&
        (e.key === " " || e.key === "Enter" || e.key === "ArrowRight" || e.key === "PageDown")
      )
        return;
      if (e.key === " " || e.key === "Enter" || e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        if (choices.length) fns.pick(choices[hlRef.current] ?? choices[0]);
        else fns.adv();
      } else if (key === keys.fullscreen) {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen();
      } else if (key === keys.auto) {
        toggleAuto();
      } else if (key === keys.hide) {
        toggleDialogue();
      } else if (key === keys.skip) {
        toggleSkip();
      } else if (e.key === "Escape") {
        // Esc closes the backlog first, then toggles the menu — but leaves
        // App-level overlays (settings/manual) to their own Esc
        const foreign = Array.from(document.querySelectorAll(".overlay")).some(
          (el) =>
            !el.classList.contains("menu-overlay") &&
            !el.classList.contains("backlog-overlay"),
        );
        if (foreign) return;
        if (backlogRef.current) setBacklog(null);
        else if (menuOpenRef.current) closeMenu();
        else openMenu();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keys]);

  // Closing a menu or returning from the background starts a fresh interval.
  useAutoRead(autoOn && !hidden && !menuOpen && !backlog && !request && !movieParts && !endCard,
    settings.autoDelay, () => {
      const runner = runnerRef.current;
      if (
        !runner || loading.current ||
        movieRef.current !== null ||
        choicesRef.current.length ||
        backlogRef.current ||
        menuOpenRef.current
      )
        return;
      // bnr wait records pause auto-mode for their authored beat
      if (waitFrame.current !== null || audio.voicePlaying() || document.hidden) return;
      if (runner.pacing && settingsRef.current.timedDialogue && !reducedRef.current) return;
      const line = lineRef.current;
      if (clockRef.current || (line && revealRef.current < line.textLen)) return;
      if (line && readingRef.current?.page()) return;
      if (line) {
        finishReading(runner);
        advanceLoop();
      }
    });

  // skip mode
  useEffect(() => {
    if (!skipOn) return;
    const t = setInterval(() => {
      if (!skipOnRef.current || document.hidden || document.querySelector(".controls-guide[open]")) return;
      const runner = runnerRef.current;
      if (
        !runner || loading.current ||
        movieRef.current !== null ||
        choicesRef.current.length ||
        backlogRef.current ||
        menuOpenRef.current
      )
        return;
      const line = lineRef.current;
      if (line) {
        revealRef.current = line.textLen;
        if (!settingsRef.current.skipUnread && !hasRead(runner)) {
          setSkipOn(false);
          return;
        }
        finishReading(runner);
        advanceLoop();
      }
    }, 160);
    return () => clearInterval(t);
  }, [skipOn, advanceLoop]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 1400);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!calCard) return;
    const t = setTimeout(() => setCalCard(null), 2200);
    return () => clearTimeout(t);
  }, [calCard]);

  useEffect(() => {
    const onFs = () => setIsFs(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const savePoint = () => {
    const runner = runnerRef.current;
    if (!runner || loading.current || waitFrame.current!==null || endCard || !cursorAt(runner.events[runner.idx])) {
      setToast("请等场景载入完成后再存档");
      return;
    }
    const save=snapshot(runner, lineRef.current?.excerpt ?? (choicesRef.current.length ? "分支" : "影片"));
    if (lineRef.current?.novel) save.readOffset=readingRef.current?.readOffset()??currentStop.current?.readOffset;
    return save;
  };

  const doSave = (slot: number) => {
    const save=savePoint();
    if (!save) return;
    const ok = writeSave(slot,save);
    setToast(ok ? "已存档" : "存档失败，请检查浏览器存储空间或权限");
    force(v => v + 1);
  };

  function quick(action:"save"|"load") {
    const point=savePoint();
    if (!point) return;
    if (action==="save") {
      const ok=writeQuick(point);
      if (ok) rememberQuickScenery(manifest,point);
      setToast(ok ? "已快速存档" : "快速存档失败，请检查存储空间和权限");
      return;
    }
    const saved=readQuick();
    if (!saved) return setToast("暂无可用的快速存档");
    // The latest autosave can belong to another tab, or point at the same
    // paragraph with a different scroll position. Preserve this tab first.
    if (!writeCheckpoint(point)) return setToast("无法备份当前进度，已取消快速读档");
    restore(saved,true);
  }

  function previousPage() {
    if (waitFrame.current!==null || (!lineRef.current && !choicesRef.current.length)) return;
    setAutoOn(false);
    setSkipOn(false);
    skipOnRef.current=false;
    timedPaused.current=true;
    if (lineRef.current && readingRef.current?.previousPage()) return;
    const history=histRef.current;
    const index=history.length-(lineRef.current ? 2 : 1);
    const point=index>=0 && rewind.current.get(history[index]);
    if (!point) {
      setToast(index<0 ? "已到本次阅读的开头" : "此处没有可恢复的进度");
      return;
    }
    rewindTo(history[index],point);
  }

  function rewindTo(line:HistoryLine, point:SaveBlob) {
    const index=histRef.current.indexOf(line);
    if (index!==-1) restore({...point,history:histRef.current.slice(Math.max(0,index-199),index)});
  }

  const restore = (blob: SaveBlob, fromQuick=false) => {
    finishChoice();
    closeMenu();
    setBacklog(null);
    setHidden(false);
    void loadScene(blob.scene,blob).then(loaded=>{
      if (loaded && fromQuick && !autoFailed.current) setToast("已快速读档，原进度可在「自动与备份」找回");
    });
  };

  const videoUrl = movieParts ? movieParts[movieIdx] ?? null : null;
  const movieSource=videoUrl ?? buffering;

  // movies carry their own audio: dip the music bus underneath them
  useEffect(() => {
    audio.setBgmDuck(videoUrl !== null);
    return () => audio.setBgmDuck(false);
  }, [videoUrl]);


  return (
    <div className="stage" style={field ? {
      "--reading-scale":Math.max(1,settings.textSize*settings.lineSpacing/10000)
    } as React.CSSProperties : undefined}>
      {request && <SceneStatus request={request} exit={onExit} />}
      <LoadIndicator hidden={!!request || menuOpen || !!backlog || !!endCard || skipOn} />
      <canvas
        ref={canvasRef}
        width={W * DPR}
        height={H * DPR}
        role="img"
        aria-label={`游戏画面：点击或按空格继续，↑↓ 选择分支，${keys.log.toUpperCase()} 打开历史`}
      />
      {field}
      <ReadingLayer
        ref={readingRef}
        onReadOffset={(line,offset)=>{
          const saved=currentStop.current;
          if (!saved || line!==lineRef.current || !line.novel || saved.readOffset===offset ||
              loading.current || waitFrame.current!==null || offset>line.textLen) return;
          const next={...saved,readOffset:offset};
          currentStop.current=next;
          const entry=histRef.current[histRef.current.length-1];
          if (entry) rewind.current.set(entry,{...next,history:undefined});
          // A later stop in another tab owns its own automatic slot.
          if (readAuto()?.at===saved.at && (profile!==progressSession() || !writeAuto(next))) setToast("阅读位置未保存，请检查存储空间");
        }}
        held={heldWindow.current}
        animated={!reducedRef.current && !skipOn && !lineRef.current?.skipped}
        line={lineRef.current}
        choices={choicesRef.current}
        rows={choiceRows}
        selected={hlRef.current}
        typography={settings}
        hidden={hidden}
        blocked={!!request || menuOpen || !!backlog || !!videoUrl || !!endCard}
        onHighlight={index => {
          if (hlRef.current === index) return;
          hlRef.current = index;
          force(v => v + 1);
        }}
        onPick={pickChoice}
        onReplay={sound.current.voice0?.url ? () => {
          const clip = sound.current.voice0;
          if (!clip) return;
          timedPaused.current=true;
          setAutoOn(false);
          setSkipOn(false);
          void audio.playVoice(clip.url,0,false,clip.vol);
        } : undefined}
        onAdvance={continueReading}
        onInterrupt={autoOn || skipOn ? continueReading : undefined}
        onHistory={() => setBacklog(histRef.current.slice(-200).reverse())}
        onHide={toggleDialogue}
        onMenu={() => openMenu()}
      />
      {movieSource && <StoryMovie key={movieSource} src={movieSource} inactive={!videoUrl} quality={settings.movieQuality} onBuffered={onMovieBuffered} onFinish={()=>{
        if (!movieRef.current || loading.current) return;
        if (movieParts && movieIdx+1<movieParts.length) {
          setMovieIdx(movieIdx+1);
          return;
        }
        movieRef.current=null;
        setMovieParts(null);
        runnerRef.current?.afterMovie();
        advanceLoop();
      }} />}
      <ReadingToolbar hidden={hidden || menuOpen || !!backlog || !!endCard || !!interlude.current || !!videoUrl}
        dialogue={!!(lineRef.current || heldWindow.current) && !choicesRef.current.length}
        mode={autoOn ? "自动" : skipOn ? "跳过" : undefined}>
        {wideStrip => <>
          {wideStrip && <>
            <button data-tool="qsave" aria-label="快速存档" title={`快速存档 (${keys.quickSave.toUpperCase()})`}
              onClick={e=>{e.currentTarget.blur();quick("save");}}><span>快存</span></button>
            <button data-tool="qload" aria-label="快速读档" title={`快速读档 (${keys.quickLoad.toUpperCase()})`}
              onClick={e=>{e.currentTarget.blur();quick("load");}}><span>快读</span></button>
            <button data-tool="menu" aria-label="菜单" title="菜单 (Esc)" onClick={()=>openMenu()}><span>菜单</span></button>
            <button data-tool="save" aria-label="存档" title="存档" onClick={()=>openMenu("save")}><span>存档</span></button>
            <button data-tool="load" aria-label="读档" title="读档" onClick={()=>openMenu("load")}><span>读档</span></button>
          </>}
          <button
            data-tool="history"
            title={`历史 (${keys.log.toUpperCase()})`}
            aria-label="阅读历史"
            onClick={() => setBacklog(histRef.current.slice(-200).reverse())}
          >
            <span>历史</span>
          </button>
          <button
            data-tool="auto" aria-label="自动" title={`自动 (${keys.auto.toUpperCase()})`}
            disabled={!!choicesRef.current.length}
            className={autoOn ? "on" : undefined}
            aria-pressed={autoOn}
            onClick={(e) => {
              // don't park focus here: Space must keep advancing lines
              e.currentTarget.blur();
              toggleAuto();
            }}
          >
            <span>自动</span>
          </button>
          <button
            data-tool="skip" aria-label="跳过" title={`跳过 (${keys.skip.toUpperCase()})`}
            disabled={!!choicesRef.current.length}
            className={skipOn ? "on" : undefined}
            aria-pressed={skipOn}
            onClick={(e) => {
              e.currentTarget.blur();
              toggleSkip();
            }}
          >
            <span>跳过</span>
          </button>
          <button
            data-tool="hide"
            title={`隐藏对话 (${keys.hide.toUpperCase()})`}
            aria-label="隐藏对话"
            disabled={!lineRef.current}
            onClick={e => { e.currentTarget.blur(); toggleDialogue(); }}
          >
            <span>隐藏</span>
          </button>
          {!wideStrip && <button data-tool="menu" aria-label="菜单" title="菜单 (Esc)"
            onClick={()=>openMenu()}><span>菜单</span></button>}
        </>}
      </ReadingToolbar>
      {menuOpen && <ReadingMenu entry={menuEntry} close={closeMenu} scenes={manifest.scripts.root} current={currentStop.current}
        save={doSave} load={restore} quick={quick} settings={onSettings} exit={onExit}
        isFs={isFs}
        log={()=>{ setBacklog(histRef.current.slice(-200).reverse()); closeMenu(); }} />}
      {backlog && <HistoryPanel lines={backlog} current={lineRef.current ? backlog[0] : undefined}
        points={rewind.current} settings={settings} close={()=>setBacklog(null)}
        onRewind={rewindTo} />}
      {interlude.current instanceof CalendarLayer && <span className="sr-only" role="status">{interlude.current.stamp}</span>}
      {calCard && <Calendar card={calCard} compact={!!lineRef.current || !!choicesRef.current.length}
        reduced={reducedRef.current} />}
      <div className="sr-only" aria-live="polite">
        {liveText}
      </div>
      {endCard && (
        <div
          className="endcard"
          role="status"
          onPointerDown={() => onExit()}
          title="点击返回标题"
        >
          <b>～ {endCard} ～</b>
        </div>
      )}
      {toast && !backlog && <div role="status" className="toast">{toast}</div>}
    </div>
  );
}

