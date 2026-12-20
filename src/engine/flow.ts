/** Postfix LSCR expressions are converted to trees during extraction. */
export type Expr = number | ["pick"] | ["g" | "flag", number] |
  ["eq" | "lt" | "gt" | "ge" | "or" | "add", Expr, Expr];

export interface Route {
  /** An early Coda preview must not mark a normal playthrough as cleared. */
  preview?: boolean;
  /** Last actually selected decision, independent of the interpreter's volatile pick register. */
  trail?: { id: string; value: number };
  g: number[];
  pick: number;
  flags: number[];
  stack: { scene: string; idx: number; pick: number }[];
}

export function newRoute(flags: number[] = []): Route {
  return { g: Array(29).fill(0), pick: 0, flags: [...flags], stack: [] };
}

export function evaluate(x: Expr, state: Route): number {
  if (typeof x === "number") return x;
  switch (x[0]) {
    case "pick": return state.pick;
    case "g": return state.g[x[1]] ?? 0;
    case "flag": return +state.flags.includes(x[1]);
    case "eq": return +(evaluate(x[1], state) === evaluate(x[2], state));
    case "lt": return +(evaluate(x[1], state) < evaluate(x[2], state));
    case "gt": return +(evaluate(x[1], state) > evaluate(x[2], state));
    case "ge": return +(evaluate(x[1], state) >= evaluate(x[2], state));
    case "or": return +(!!evaluate(x[1], state) || !!evaluate(x[2], state));
    case "add": return evaluate(x[1], state) + evaluate(x[2], state);
  }
}

export interface Option { token: number; lock: Expr; flag: number }
export function available(o: Option, state: Route) {
  // Flag 99 is the sentinel for a condition without a persistent unlock.
  return o.flag === 99 ? !evaluate(o.lock, state) : state.flags.includes(o.flag);
}

export type Instruction =
  | { t: "line" | "speaker" | "filter"; token: number }
  | { t: "effect"; rec: { ev: string; [key: string]: unknown } }
  | { t: "movie"; id: number }
  | { t: "choice"; options: Option[] }
  | { t: "branch"; to: number; test?: Expr }
  | { t: "set"; key: number; value: Expr; add: boolean }
  | { t: "flag"; key: Expr; value: number }
  | { t: "goto" | "call"; scene: string; label: number }
  | { t: "decrement" | "return" | "end" };

export type Interlude = { script:"catch"|"catch2"|"catch3"; label:0|1|100|101|102 };
export interface Scenario {
  entry: Record<number, number>;
  ops: Instruction[];
  inserted?: number[];
  deadlines?: Record<number, number>;
  demoLines?: number[];
  skipBranches?: number[];
  pages?: Record<number, {novel:boolean; before:number[]}>;
  visuals?: Record<number, import("./types").BnrRec[]>;
  audioBefore?: Record<number, import("./types").BnrRec[]>;
  interludes?: Record<number, Interlude>;
}
