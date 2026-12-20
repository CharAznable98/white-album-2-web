import { useState } from "react";
import { defaultInputs, directions, swipeActions, shortcuts, type InputPrefs, type Shortcut } from "../engine/inputPrefs";
import { actionNames, gestureNames, saveInputPrefs, useInputPrefs } from "./input";
import "./input.css";

const alphabet = Array.from("abcdefghijklmnopqrstuvwxyz");

export function InputSettings({ back, close }: { back: () => void; close: () => void }) {
  const prefs = useInputPrefs();
  const [notice, setNotice] = useState("");
  const save = (next: InputPrefs, message = "") => {
    const ok = saveInputPrefs(next);
    setNotice(ok ? message : "浏览器未能保存，本次修改仅在当前页面生效。");
  };
  const changeKey = (action: Shortcut, key: string) => {
    const conflict = shortcuts.find(other => other !== action && prefs.keys[other] === key);
    const keys = { ...prefs.keys, [action]: key };
    if (conflict) keys[conflict] = prefs.keys[action];
    save({ ...prefs, keys }, conflict ?
      actionNames[conflict] + " 已换为 " + keys[conflict].toUpperCase() + " 键。" : "");
  };
  return <>
    <h2>手势与按键</h2>
    <div className="input-scroll">
      <section aria-label="滑动手势">
        <label className="input-enable">
          启用滑动手势
          <input autoFocus type="checkbox" checked={prefs.enabled}
            onChange={e => save({ ...prefs, enabled: e.currentTarget.checked })} />
        </label>
        {directions.map(dir => <label key={dir}>
          {gestureNames[dir]}
          <select disabled={!prefs.enabled} value={prefs.swipe[dir]} onChange={e =>
            save({ ...prefs, swipe: { ...prefs.swipe, [dir]: e.currentTarget.value } })}>
            {swipeActions.map(action => <option key={action} value={action}>{actionNames[action]}</option>)}
          </select>
        </label>)}
      </section>
      <section aria-label="阅读快捷键">
        <h3>阅读快捷键</h3>
        {shortcuts.map(action => <label key={action}>
          {actionNames[action]}
          <select value={prefs.keys[action]} onChange={e => changeKey(action, e.currentTarget.value)}>
            {alphabet.map(key => <option key={key} value={key}>{key.toUpperCase()}</option>)}
          </select>
        </label>)}
      </section>
    </div>
    <div role="status" className="input-notice">{notice}</div>
    <footer className="row input-footer">
      <button onClick={back}>返回设定</button>
      <button onClick={() => save(defaultInputs, "手势与按键已重置。")}>重置操作</button>
      <button onClick={close}>关闭</button>
    </footer>
  </>;
}
