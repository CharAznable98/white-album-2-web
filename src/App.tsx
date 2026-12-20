import { Component, useCallback, useEffect, useState, type ReactNode, useRef } from "react";
import { loadManifest, movieUrl, ReleaseMismatch, scriptScope, type Manifest } from "./engine/manifest";
import { startCloud,titleSync,trackReader } from "./engine/cloudSync";
import { SceneLibrary } from "./engine/scenes";
import { registerOffline, retryBoot } from "./engine/bootRecovery";
import { clearPendingChoice, pendingChoice, type PendingChoice } from "./engine/pendingChoice";
import { permitsPreload, watchPreload } from "./engine/lookahead";
import PcmWorker from "./engine/pcm.worker.ts?worker&inline";
import { audio } from "./engine/audio";
import { loadSettings, readAuto, rememberTab, resumeTab, saveSettings, type Settings } from "./engine/store";
import GameView from "./ui/GameView";
import { legacyScene, readerScene, setReaderScene } from "./ui/browserBack";
import Title from "./ui/Title";
import { BootScreen, GalleryView, ManualView, SettingsPanel } from "./ui/Overlays";

type Screen = "boot" | "title" | "game";

/** Keeps a runtime failure inside the game view recoverable instead of white-screening. */
class ErrorBoundary extends Component<{ onReset: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed) {
      return (
        <div className="overlay">
          <div className="panel">
            <h2>画面出现异常，请重新载入</h2>
            <div className="row">
              <button
                onClick={() => {
                  this.setState({ failed: false });
                  this.props.onReset();
                }}
              >
                返回标题
              </button>
              <button onClick={() => window.location.reload()}>刷新页面</button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [screen, setScreen] = useState<Screen>("boot");
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [start, setStart] = useState<{
    selection?:PendingChoice;
    prepared?:SceneLibrary;
    session: number;
    scene: string;
    scope: string;
    idx: number;
    blob?: import("./engine/store").SaveBlob | null;
  } | null>(null);
  const titleLibrary=useRef<SceneLibrary>();
  const prepare=useCallback((id:string)=>{
    if (!manifest || !permitsPreload() || document.querySelector(".startup video")) return;
    const library=titleLibrary.current ??= new SceneLibrary(manifest);
    library.prepare(id,scriptScope(manifest,id,settings.lang));
  },[manifest,settings.lang]);
  useEffect(()=>{
    if (screen!=="title") return;
    return watchPreload(()=>titleLibrary.current?.cancelPending());
  },[screen]);
  const [showSettings, setShowSettings] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [showGallery, setShowGallery] = useState(false);
  /** element that opened the current overlay, for focus restore on close */
  const triggerRef = useRef<HTMLElement | null>(null);
  const openOverlay = (open: () => void) => {
    triggerRef.current = document.activeElement as HTMLElement | null;
    open();
  };
  const closeOverlay = (close: () => void) => {
    close();
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const [bootErr, setBootErr] = useState<string | null>(null);
  const [bootTick, setBootTick] = useState(0);
  const [needsRefresh,setNeedsRefresh]=useState(false);
  useEffect(()=>{
    if (!bootErr || manifest || bootTick!==0) return;
    if (!needsRefresh) return retryBoot(()=>setBootTick(1));
    // Both catalog routes can lag behind the HTML. Give the release
    // probe its first two attempts, then retry this document once.
    // Do not reload a running game or alter its original entry URL.
    const resume=()=>{ if(navigator.onLine!==false) setBootTick(1); };
    const timer=setTimeout(resume,4000);
    window.addEventListener("online",resume,{once:true});
    return ()=>{clearTimeout(timer);window.removeEventListener("online",resume);};
  },[bootErr,manifest,needsRefresh,bootTick]);
  useEffect(() => {
    setBootErr(null);
    loadManifest()
      .then((m) => {
        audio.configureVoicePacks(m.voicePacks,m.audioAliases);
        audio.configureMusic(m.musicBytes,m.musicStarts);
        audio.configureEffects(m.pcmEffects,()=>new PcmWorker(),m.pcmStreams);
        setManifest(m);
        // A fresh navigation to the same address may copy history.state.
        // Only session restoration and browser traversal resume the reader.
        const nav=performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming|undefined;
        const hs = legacyScene() ?? (nav?.type==="reload" || nav?.type==="back_forward" ? readerScene() : null);
        if (hs && /^[1235]\d{3}(?:_\d+)*$/.test(hs) && (m.scripts.root.includes(hs) || m.scripts.ic.includes(hs))) {
          const resume = resumeTab(hs);
          begin(hs, resume?.scope ?? (m.scripts.ic.includes(hs) ? "ic" : "root"), resume?.idx, resume,
            pendingChoice(m,resume));
        } else {
          clearPendingChoice();
          setReaderScene(null);
          setScreen("title");
        }
      })
      .catch((e: unknown) => {
        if (e instanceof ReleaseMismatch) window.dispatchEvent(new Event("wa2-release-mismatch"));
        setNeedsRefresh(e instanceof ReleaseMismatch);
        setBootErr(e instanceof Error ? e.message : String(e));
        setScreen("title");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bootTick]);

  useEffect(() => {
    audio.volumes = { bgm: settings.bgm, se: settings.se, voice: settings.voice };
    audio.configureVoices(manifest?.sound.voiceRoles,settings.voiceMix);
    audio.applyVolumes();
  }, [settings,manifest]);

  // keep <html lang> honest so screen readers pick the right voice
  useEffect(() => {
    document.documentElement.lang = settings.lang === "jp" ? "ja" : "zh-CN";
  }, [settings.lang]);

  // service worker: cache-first so a played session survives offline
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      const prime=()=>{
        const background=document.querySelector<HTMLImageElement>(".title-bg");
        // A force-cache fetch during the first paint could outlive an
        // abandoned title screen. Prime only a title we actually displayed.
        if (background && !background.complete) {
          background.addEventListener("load",()=>{
            if (background.isConnected) prime();
          },{once:true});
        }
        const title=background?.complete && background.naturalWidth ? background.getAttribute("src") : null;
        const scene=readerScene();
        navigator.serviceWorker.controller?.postMessage({
          type:"cache-current-scene",scene,lang:document.documentElement.lang,title,
          logo:document.querySelector(".title-logo")?.getAttribute("src"),
          build:__PAGES__ ? String(__BUILD__) : undefined,
        });
      };
      navigator.serviceWorker.addEventListener("controllerchange",prime);
      const stop=registerOffline(navigator.serviceWorker,`sw.js?v=${__BUILD__}`);
      return ()=>{
        stop();
        navigator.serviceWorker.removeEventListener("controllerchange",prime);
      };
    }
  }, []);

  // battery: pause the audio graph while the tab is hidden
  useEffect(() => {
    let parked=false;
    const onVis = () => {
      if (parked || document.hidden) audio.suspend();
      else audio.resume();
    };
    const hide=()=>{parked=true;onVis();};
    const show=()=>{parked=false;onVis();};
    window.addEventListener("pagehide",hide);
    window.addEventListener("pageshow",show);
    document.addEventListener("visibilitychange", onVis);
    // A restored tab may have been opened without a user gesture.
    const unlock = () => {if (!parked) audio.resume();};
    document.addEventListener("pointerup", unlock, true);
    document.addEventListener("keydown", unlock, true);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide",hide);
      window.removeEventListener("pageshow",show);
      document.removeEventListener("pointerup", unlock, true);
      document.removeEventListener("keydown", unlock, true);
    };
  }, []);

  const begin = useCallback(
    (
      scene: string,
      scope: string,
      idx = 0,
      blob?: import("./engine/store").SaveBlob | null,
      selection?:PendingChoice,
    ) => {
      audio.ensure();
      audio.resume();
      if (!selection) clearPendingChoice();
      setReaderScene(scene);
      const prepared=titleLibrary.current;
      titleLibrary.current=undefined;
      setStart(prev => ({ scene, scope, idx, blob, prepared, selection, session:(prev?.session ?? 0)+1 }));
      setScreen("game");
    },
    [],
  );


  const exit=useCallback(()=>{
    clearPendingChoice();
    rememberTab(null);
    setReaderScene(null);
    setScreen("title");
  },[]);

  const [profileKey,setProfileKey]=useState(0);
  useEffect(()=>{
    if (!manifest) return;
    const reset=()=>{
      setSettings(loadSettings());
      setProfileKey(k=>k+1);
      setShowSettings(false);setShowGallery(false);setShowManual(false);
      exit();
    };
    window.addEventListener("wa2-cloud-restored",reset);
    const stop=startCloud(manifest.scripts.root);
    return ()=>{stop();window.removeEventListener("wa2-cloud-restored",reset);};
  },[manifest,exit]);
  useEffect(()=>{
    if(screen==="game") return trackReader();
    if(screen==="title") titleSync();
  },[screen]);

  // Old bookmarks remain valid. Adjacent legacy entries can have the
  // same visible address after the incoming fragment has been consumed.
  useEffect(() => {
    if (!manifest) return;
    const navigate = (event:Event) => {
      const id = event.type==="hashchange" ? legacyScene() : (event as CustomEvent).detail;
      if (id===null) return exit();
      if (typeof id!=="string") return;
      if (manifest.scripts.ic.includes(id)) begin(id,"ic");
      else if (manifest.scripts.root.includes(id)) begin(id,"root");
      else setReaderScene(readerScene());
    };
    window.addEventListener("hashchange",navigate);
    window.addEventListener("wa2-traverse",navigate);
    return () => {
      window.removeEventListener("hashchange",navigate);
      window.removeEventListener("wa2-traverse",navigate);
    };
  }, [manifest, begin, exit]);

  if (bootErr && !manifest)
    return (
      <div className="overlay">
        <div className="panel" role="alertdialog" aria-modal="true" aria-label="载入失败">
          <h2>载入失败</h2>
          <p className="dim">{bootErr}</p>
          <div className="row">
            <button autoFocus onClick={() => needsRefresh ? location.reload() : setBootTick((t) => t + 1)}>
              {needsRefresh ? "刷新页面" : "重试"}
            </button>
          </div>
        </div>
      </div>
    );
  if (screen === "boot" || !manifest) return <BootScreen />;

  return (
    <div className="app">
      {screen === "title" && (
        <Title profileKey={profileKey}
          titleAssets={manifest.titleAssets}
          lang={settings.lang}
          scenes={manifest.scripts.root}
          startup={movieUrl(manifest, 0)}
          firstVisit={!start}
          onPrepare={prepare}
          onNew={() => begin("1001", "root")}
          onContinue={(s) => begin(s.scene, s.scope, s.idx, s)}
          onChapter={(sc) => begin(sc, sc < "2001" ? "ic" : "root")}
          onGallery={() => openOverlay(() => setShowGallery(true))}
          onExtra={(sc) => begin(sc, "root")}
          onAuto={() => {
            const s = readAuto();
            if (s) begin(s.scene, s.scope, s.idx, s);
          }}
          onSettings={() => openOverlay(() => setShowSettings(true))}
          onManual={() => openOverlay(() => setShowManual(true))}
        />
      )}
      {screen === "game" && start && (
        <ErrorBoundary onReset={exit}>
          <GameView
            key={start.session}
            prepared={start.prepared}
            manifest={manifest}
            scope={start.scope}
            startScene={start.scene}
            startIdx={start.idx}
            startBlob={start.blob}
            startSelection={start.selection}
            settings={settings}
            onExit={exit}
            onSettings={() => openOverlay(() => setShowSettings(true))}
          />
        </ErrorBoundary>
      )}
      {showGallery && manifest && (
        <GalleryView
          manifest={manifest}
          onClose={() => closeOverlay(() => setShowGallery(false))}
        />
      )}
      {showSettings && (
        <SettingsPanel
          manifest={manifest}
          settings={settings}
          onChange={(s) => {
            setSettings(s);
            saveSettings(s);
          }}
          onClose={() => closeOverlay(() => setShowSettings(false))}
        />
      )}
      {showManual && <ManualView onClose={() => closeOverlay(() => setShowManual(false))} />}
    </div>
  );
}
