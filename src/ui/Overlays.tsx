import { useEffect, useRef, useState } from "react";
import { readingStyle } from "./ReadingLayer";
import { audio } from "../engine/audio";
import { soundUrl, voiceUrl, type Manifest } from "../engine/manifest";
import { DEFAULT_SETTINGS, type Settings } from "../engine/store";
import { trapTab } from "./focus";
import { InputSettings } from "./InputSettings";
import { performers } from "../engine/voiceMix";

type RangeKey = "textSize" | "lineSpacing" | "dialogOpacity" | "bgm" | "voice" | "se" | "textSpeed" | "autoDelay";

function SettingRange({ setting, label, bounds, value, set, show, id = "setting-" + setting }: {
  setting: RangeKey;
  label: string;
  bounds: [number, number, number];
  value: Settings;
  set: (change: Partial<Settings>) => void;
  show: (n: number) => string;
  id?: string;
}) {
  const [min, max, step] = bounds;
  const display = show(value[setting]);
  return <div className="slider">
    <label htmlFor={id}>{label}</label>
    <input type="range" id={id} min={min} max={max} step={step} value={value[setting]}
      aria-valuetext={display}
      onChange={e => set({ [setting]: e.currentTarget.valueAsNumber })} />
    <output htmlFor={id}>{display}</output>
  </div>;
}

const percent = (n: number) => n + "%";
const volume = (n: number) => percent(Math.round(n * 100));

export function SettingsPanel(props: { manifest: Manifest | null; settings: Settings; onChange: (s: Settings) => void; onClose: () => void }) {
  const [inputs, setInputs] = useState(false);
  const openInputs = useRef<HTMLButtonElement>(null);
  const back = () => {
    setInputs(false);
    requestAnimationFrame(() => openInputs.current?.focus());
  };
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { panel.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.onClose]);
  const s = props.settings;
  const set = (patch: Partial<Settings>) => {
    const next = { ...s, ...patch };
    props.onChange(next);
    audio.volumes = { bgm: next.bgm, se: next.se, voice: next.voice };
    audio.applyVolumes();
  };
  const controls = { value: s, set };
  return (
    <div className="overlay" onClick={props.onClose} onKeyDown={trapTab}>
      <div className="panel settings-panel" role="dialog" aria-modal="true" aria-label="设定"
        ref={panel} tabIndex={-1} onClick={e => e.stopPropagation()}>
        {inputs ? <InputSettings back={back} close={props.onClose} /> : <>
        <h2>设定</h2>
        <div className="settings-scroll">
          <section aria-label="阅读外观">
            <div className={"reading-preview"+(s.windowStyle==="classic"?" classic-window":"")} role="group" aria-label="阅读预览"
              style={{ ...readingStyle(s), backgroundImage: 'url("'+(props.manifest?.titleAssets?.root ?? 'assets/bgs/root/T0000.png')+'")' }}>
              <div className="preview-card">
                <div className="window-plate" aria-hidden="true"/>
                {s.lang === "jp" ? "「あ…」\nとうとう、降ってきた。" : "「啊…」\n终于，还是下起来了。"}
              </div>
            </div>
            <div className="slider" role="group" aria-label="阅读样式">
              <span>样式</span>
              <div className="tabs">
                <button aria-pressed={s.windowStyle==="modern"} onClick={()=>set({windowStyle:"modern"})}>现代</button>
                <button aria-pressed={s.windowStyle==="classic"} onClick={()=>set({windowStyle:"classic"})}>原版</button>
              </div>
            </div>
            <SettingRange {...controls} setting="textSize" id="reading-size" label="阅读字号" bounds={[90,150,5]} show={percent} />
            <div className="slider" role="group" aria-label="阅读字体">
              <span>字体</span>
              <div className="tabs">
                <button aria-pressed={s.fontFamily === "sans"} onClick={() => set({fontFamily:"sans"})}>系统黑体</button>
                <button aria-pressed={s.fontFamily === "serif"} onClick={() => set({fontFamily:"serif"})}>宋体</button>
              </div>
            </div>
            <SettingRange {...controls} setting="lineSpacing" label="正文行距" bounds={[90,150,5]} show={percent} />
            <SettingRange {...controls} setting="dialogOpacity" label="不透明度" bounds={[40,100,5]} show={percent} />

            <div className="slider" role="group" aria-label="文本语言">
              <span>文本</span>
              <div className="tabs">
                <button aria-pressed={s.lang === "cn"} onClick={() => set({lang:"cn"})}>中文</button>
                <button aria-pressed={s.lang === "jp"} onClick={() => set({lang:"jp"})}>日本語</button>
              </div>
            </div>
          </section>
          <section aria-label="播放">
            <h3>播放</h3>
            <SettingRange {...controls} setting="textSpeed" label="文字速度" bounds={[4,48,2]} show={n => n + " 字/秒"} />
            <SettingRange {...controls} setting="autoDelay" label="自动间隔" bounds={[400,3000,100]} show={n => n / 1000 + " 秒"} />
            <div className="slider">
              <label htmlFor="timed-dialogue">跟随演出节奏</label>
              <input type="checkbox" id="timed-dialogue" checked={s.timedDialogue}
                onChange={e=>set({timedDialogue:e.currentTarget.checked})} />
            </div>

            <div className="slider">
              <label htmlFor="skip-unread">允许跳过未读剧情</label>
              <input type="checkbox" id="skip-unread" checked={s.skipUnread}
                onChange={e => set({skipUnread:e.currentTarget.checked})} />
            </div>
            {Object.keys(__FILMS__).length>0 && <>
              <div className="slider" role="group" aria-label="剧情影片画质">
                <span>影片</span>
                <div className="tabs">
                  {(["auto","high","standard"] as const).map(mode=>
                    <button key={mode} aria-pressed={s.movieQuality===mode}
                      onClick={()=>set({movieQuality:mode})}>
                      {{auto:"自动",high:"高清",standard:"省流"}[mode]}
                    </button>)}
                </div>
              </div>

            </>}
            <h3>声音</h3>
            {!audio.supported && <p role="status" className="dim">当前浏览器不支持 Web Audio，剧情语音、音乐与音效不可用。</p>}
            <SettingRange {...controls} setting="bgm" label="BGM" bounds={[0,1,.05]} show={volume} />
            <SettingRange {...controls} setting="voice" label="语音" bounds={[0,1,.05]} show={volume} />
            <SettingRange {...controls} setting="se" label="音效" bounds={[0,1,.05]} show={volume} />
            <div className="row">
              <button disabled={!audio.supported} onClick={() => {
                const url = props.manifest && soundUrl(props.manifest, "root", 8159);
                if (url) void audio.playSe(url);
              }}>
                试听音效
              </button>
              <button disabled={!audio.supported} onClick={() => {
                const url = voiceUrl(props.manifest?.sound.sample);
                if (url) void audio.playVoice(url);
              }}>
                试听语音
              </button>
            </div>
            <details className="voice-mixer">
              <summary>分角色音量</summary>

              {performers.map(([id,name])=>{
                const level=s.voiceMix[id]??1;
                const input="voice-role-"+id;
                return <div className="slider" key={id}>
                  <label htmlFor={input}>{name}</label>
                  <input type="range" id={input} min="0" max="1" step=".05" value={level}
                    aria-valuetext={volume(level)} onChange={e=>{
                      const next={...s.voiceMix};
                      if (e.currentTarget.valueAsNumber===1) delete next[id];
                      else next[id]=e.currentTarget.valueAsNumber;
                      set({voiceMix:next});
                    }} />
                  <output htmlFor={input}>{volume(level)}</output>
                </div>;
              })}
              <button onClick={()=>set({voiceMix:{}})}>重置角色音量</button>
            </details>
          </section>
        </div>
        <footer className="row input-footer">
          <button ref={openInputs} onClick={() => setInputs(true)}>手势与按键</button>
          <button onClick={() => set(DEFAULT_SETTINGS)}>恢复默认</button>
          <button onClick={props.onClose}>关闭</button>
        </footer>
        </>}
      </div>
    </div>
  );
}

const pages = [
  ["first", "本作概况"], ["spec", "运行环境"], ["setup", "汉化使用说明"], ["game", "推荐攻略顺序"],
  ["scenario1", "杂志短篇"], ["scenario2", "IC 特典小说"], ["scenario3", "Twinkle Snow 梦想"],
  ["scenario4", "祭典前～二人的24小时"], ["scenario5", "祭典后～雪菜30分钟"],
  ["scenario6", "CC 特典小说"], ["scenario7", "舞台下的物语"], ["scenario8", "一泊二日的凯旋"],
  ["thanks", "汉化人员"],
];

export function ManualView(props: { onClose: () => void; initialPage?: "first" | "thanks" }) {
  const [page, setPage] = useState<string>(props.initialPage ?? "first");
  const index = useRef<HTMLSelectElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.onClose]);
  return (
    <div className="overlay" onKeyDown={trapTab}>
      <div className="panel manual-panel" role="dialog" aria-modal="true" aria-label="手册">
        <header>
          <h2>中文手册</h2>
          <select aria-label="手册目录" ref={index} value={page} onChange={e => setPage(e.target.value)}>
            {pages.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
          </select>
          <button ref={close} autoFocus onClick={props.onClose}>关闭</button>
        </header>
        <iframe
          key={page}
          title="手册正文"
          src={`manual/${page}.htm`}
          onLoad={(e) => {
            // Original pages use fixed 600px tables and images. Adapt each
            // loaded document without rewriting any files from the manual.
            const doc = e.currentTarget.contentDocument;
            if (!doc) return;
            const style = doc.createElement("style");
            style.textContent = `
              html { overflow-wrap:anywhere; overscroll-behavior:contain; }
              body > div { max-width:100%; margin-inline:auto; }
              img { max-width:100%; height:auto; }
              table { width:100%; table-layout:fixed; }
              col, td, th { width:auto; }
              td, th { overflow-wrap:anywhere; white-space:normal; }
              body, td, th, body > div { font-size:16px !important; line-height:1.65; }
            `;
            doc.head.append(style);
            doc.documentElement.lang = "zh-CN";
            // A 24-space signature indent in the original novel is wider
            // than a phone. Shorten decorative indentation in the viewer.
            const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              const value = node.nodeValue;
              if (value && /\u3000{8,}/.test(value)) node.nodeValue = value.replace(/\u3000{8,}/g, "　　");
            }
            doc.querySelectorAll("a[href]").forEach(a => {
              a.setAttribute("target", "_blank");
              a.setAttribute("rel", "noopener noreferrer");
            });
            doc.addEventListener("keydown", event => {
              if (event.key === "Escape") close.current?.click();
              if (event.key !== "Tab") return;
              const links = doc.querySelectorAll("a[href]");
              if (links.length && doc.activeElement !== links[event.shiftKey ? 0 : links.length-1]) return;
              event.preventDefault();
              (event.shiftKey ? close : index).current?.focus();
            });
          }}
        />
      </div>
    </div>
  );
}

export { GalleryView } from "./Gallery";

export function BootScreen() {
  const [dots, setDots] = useState("");
  useEffect(() => {
    const t = setInterval(() => setDots((d) => (d.length >= 3 ? "" : d + ".")), 400);
    return () => clearInterval(t);
  }, []);
  return <div className="boot">载入中{dots}</div>;
}
