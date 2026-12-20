import { controlsIn } from "./focus";
import { getInputPrefs } from "./input";

type Command = "confirm" | "cancel" | "menu" | "log" | "hide" | "help" | "next" | "prev" | "left" | "right"
  | "auto" | "pageUp" | "pageDown" | "dpadUp" | "dpadDown";

const padButtons: [number, Command][] = [
  [1,"cancel"], [9,"menu"], [8,"help"], [3,"hide"], [2,"log"],
  [4,"auto"], [6,"pageUp"], [7,"pageDown"],
  [12,"dpadUp"], [13,"dpadDown"], [14,"left"], [15,"right"], [0,"confirm"],
];

function held(pad: Gamepad, wasActive: boolean) {
  const keys = new Set<Command>();
  for (const [index, command] of padButtons) {
    if (pad.buttons[index]?.pressed) keys.add(command);
  }
  const x = pad.axes[0] || 0;
  const y = pad.axes[1] || 0;
  // The stick has to return to the inner dead zone before another move.
  if (Math.max(Math.abs(x), Math.abs(y)) >= (wasActive ? .32 : .62)) {
    if (Math.abs(x) > Math.abs(y)) keys.add(x > 0 ? "right" : "left");
    else keys.add(y > 0 ? "next" : "prev");
  }
  return keys;
}

function listenForPad(perform: (command: Command) => void) {
  if (!navigator.getGamepads) return () => {};
  const active = new Map<number, boolean>();
  let frame = 0;
  function read() {
    frame = 0;
    if (document.hidden) return;
    let pads;
    try {
      pads = navigator.getGamepads();
    } catch {
      return; // Gamepad permission may be disabled in an embedded player.
    }
    let connected = false;
    let action: Command | undefined;
    for (const pad of pads) {
      if (!pad?.connected || pad.mapping !== "standard") continue;
      connected = true;
      const wasActive = active.get(pad.index);
      const commands = held(pad, !!wasActive);
      active.set(pad.index, commands.size > 0);
      // New, reconnected or refocused pads must first be sampled at rest.
      // Chords never confirm a choice and a long press never crosses screens.
      if (!action && wasActive === false && commands.size === 1) {
        action = [...commands][0];
      }
    }
    if (action && document.hasFocus()) perform(action);
    if (connected) frame = requestAnimationFrame(read);
  }
  const start = () => {
    if (!frame && !document.hidden) frame = requestAnimationFrame(read);
  };
  const reset = () => { active.clear(); start(); };
  start();
  window.addEventListener("gamepadconnected", reset);
  window.addEventListener("gamepaddisconnected", reset);
  window.addEventListener("blur", reset);
  document.addEventListener("visibilitychange", reset);
  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("gamepadconnected", reset);
    window.removeEventListener("gamepaddisconnected", reset);
    window.removeEventListener("blur", reset);
    document.removeEventListener("visibilitychange", reset);
  };
}

const directions: Record<string, Command> = {
  ArrowUp: "prev", ArrowDown: "next", ArrowLeft: "left", ArrowRight: "right",
};

function currentLayer() {
  const status = document.querySelector<HTMLElement>(".scene-status[open]");
  if (status) return status;
  const overlays = document.querySelectorAll<HTMLElement>(".overlay, .controls-guide[open]");
  const top = overlays[overlays.length - 1];
  return top?.querySelector<HTMLElement>(".album-photo") ?? top ?? document.querySelector<HTMLElement>(".title-wrap .menu");
}

function moveFocus(layer: HTMLElement, command: Command) {
  const el = document.activeElement;
  if ((command === "left" || command === "right") && el instanceof HTMLInputElement &&
    el.type === "range" && layer.contains(el)) {
    if (command === "left") el.stepDown();
    else el.stepUp();
    el.dispatchEvent(new Event("input", {bubbles:true}));
    return;
  }
  if (el instanceof HTMLSelectElement && layer.contains(el) && (command === "left" || command === "right")) {
    el.selectedIndex = (el.selectedIndex + (command === "left" ? -1 : 1) + el.length) % el.length;
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }
  const options = controlsIn(layer).filter(el => !(el instanceof HTMLIFrameElement));
  if (!options.length) return;
  const i = options.findIndex(item => item === el);
  const d = command === "next" || command === "right" ? 1 : -1;
  const next = options[i === -1 ? (d === 1 ? 0 : options.length-1) : (i + d + options.length) % options.length];
  next.focus({preventScroll:true});
  next.scrollIntoView({block:"nearest",inline:"nearest"});
}

// Reuse the same scene handlers, choice guards and modal close logic that
// receive keyboard input. Native activation is used for focused controls.
function key(key: string) {
  window.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable:true }));
}

// Use the non-selecting page command even if a branch appears before the
// next paint. A stick deflection is for focus movement only.
function readingDirection(direction: Command) {
  if (direction!=="prev" && direction!=="next") return false;
  if (!document.querySelector(".reading-layer:not(.hidden-dialogue) .dialogue:not([aria-hidden=true])")) return false;
  key(direction==="prev" ? getInputPrefs().keys.log : "PageDown");
  return true;
}

export function installControls(openGuide: () => void) {
  function guideKey() {
    const layer = currentLayer();
    if (layer?.classList.contains("controls-guide")) {
      (layer as HTMLDialogElement).close();
    } else if (!layer || layer.matches(".menu, .menu-overlay")) {
      openGuide();
    }
  }

  const stopPad = listenForPad(input => {
    document.body.classList.add("using-pad");
    const layer = currentLayer();
    const command=input==="dpadUp" ? "prev" : input==="dpadDown" ? "next" : input;
    if (command === "help") return guideKey();
    if (command==="auto" || command==="pageUp" || command==="pageDown") {
      if (!layer && document.querySelector(".reading-layer:not(.hidden-dialogue) :is(.dialogue,.story-choices):not([aria-hidden=true])"))
        key(command==="auto" ? getInputPrefs().keys.auto : command==="pageUp" ? "PageUp" : "PageDown");
      return;
    }
    if (layer) {
      if (command === "cancel" || command === "menu" ||
        (command === "log" && layer.classList.contains("backlog-overlay"))) {
        if (layer.classList.contains("controls-guide")) (layer as HTMLDialogElement).close();
        else if (layer.classList.contains("scene-status")) layer.querySelector<HTMLButtonElement>(".scene-exit")?.click();
        else if (!layer.classList.contains("menu")) key("Escape");
      } else if (command === "confirm") {
        const el = document.activeElement;
        if (el instanceof HTMLElement && layer.contains(el)) el.click();
        else if (layer.classList.contains("menu")) layer.querySelector("button")?.click();
        else moveFocus(layer, "next");
      } else if (["prev","next","left","right"].includes(command)) {
        if (layer.classList.contains("controls-guide")) {
          const panel = layer.querySelector(".panel");
          if (panel) panel.scrollTop += panel.clientHeight * (["next","right"].includes(command) ? .7 : -.7);
        } else moveFocus(layer, command);
      }
      return;
    }
    if (!document.querySelector(".stage")) return;
    const movie = document.querySelector<HTMLElement>(".videohole");
    if (command === "menu" || command === "cancel") key("Escape");
    else if (command === "confirm") {
      if (movie) movie.click();
      else key("Enter");
    } else if (command === "log") key(getInputPrefs().keys.log);
    else if (command === "hide") key(getInputPrefs().keys.hide);
    else if (document.querySelector(".story-choices")) key(["next","right"].includes(command) ? "ArrowDown" : "ArrowUp");
    else if (input==="dpadUp" || input==="dpadDown") readingDirection(command);
  });

  function keyboard(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const el = event.target;
    const layer = currentLayer();
    const arrow = directions[event.key];
    const editable = el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && !["checkbox","range"].includes(el.type));
    if (editable && event.key !== "Escape") return;
    if (event.repeat && (arrow || [" ", "Enter", "Escape", "F1"].includes(event.key))) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === "F1" || event.key === "?") {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) guideKey();
    } else if (layer?.classList.contains("controls-guide")) {
      if (event.key === "Escape") {
        event.preventDefault();
        (layer as HTMLDialogElement).close();
      }
      // Keep other keys in the native dialog (Tab, scrolling, close button).
      if (!["Tab", "Enter", " "].includes(event.key)) event.stopPropagation();
    } else if (layer && arrow && !layer.classList.contains("album-photo")) {
      if (el instanceof HTMLInputElement && el.type === "range" && ["left","right"].includes(arrow)) return;
      event.preventDefault();
      event.stopPropagation();
      moveFocus(layer, arrow);
    } else if (!layer && arrow && !event.defaultPrevented && !event.shiftKey &&
        el instanceof HTMLElement && !el.isContentEditable && !el.matches("input,textarea,select") &&
        readingDirection(arrow)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  const pointer = () => document.body.classList.remove("using-pad");
  function context(event: MouseEvent) {
    if (event.button !== 2 || !(event.target instanceof Element)) return;
    const layer = currentLayer();
    if (layer?.classList.contains("backlog-overlay")) {
      event.preventDefault();
      key("Escape");
    } else if (!layer && event.target.closest(".reading-layer:not(.hidden-dialogue)")) {
      event.preventDefault();
      key(getInputPrefs().keys.log);
    }
  }
  function wheel(event: WheelEvent) {
    if (event.ctrlKey || event.metaKey || event.deltaY >= 0 || Math.abs(event.deltaX) > -event.deltaY ||
        !(event.target instanceof Element) || !event.target.closest(".reading-layer:not(.hidden-dialogue)") ||
        currentLayer()) return;
    const scroll = event.target.closest(".dialogue-body, .story-choices");
    if (scroll && scroll.scrollTop > 0) return;
    event.preventDefault();
    key(getInputPrefs().keys.log);
  }
  window.addEventListener("keydown", keyboard, true);
  window.addEventListener("pointerdown", pointer, true);
  window.addEventListener("contextmenu", context);
  window.addEventListener("wheel", wheel, {passive:false});
  return () => {
    stopPad();
    pointer();
    window.removeEventListener("keydown", keyboard, true);
    window.removeEventListener("pointerdown", pointer, true);
    window.removeEventListener("contextmenu", context);
    window.removeEventListener("wheel", wheel);
  };
}
