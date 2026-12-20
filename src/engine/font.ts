/** Bitmap glyph font: code -> atlas position -> canvas rendering. */

export interface FontData {
  atlas: HTMLCanvasElement;
  posOf: Record<string, number>; // code hex -> pos
  charPos: Record<string, number>; // char -> pos (inverted at load)
}

const CELL = 24;
const COLS = 80;

/**
 * Glyph atlas TGA is 8bpp grayscale with a mid-gray cell background; the
 * engine draws bright ink on the dark message box. Re-map: alpha from
 * luminance, ink recolored white.
 */
function remapAtlas(img: HTMLImageElement): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = img.naturalWidth;
  cv.height = img.naturalHeight;
  const ctx = cv.getContext("2d")!;
  ctx.drawImage(img, 0, 0);
  const im = ctx.getImageData(0, 0, cv.width, cv.height);
  const d = im.data;
  for (let i = 0; i < d.length; i += 4) {
    // light ink on dark cell background; keep anti-aliased edges via alpha
    const lum = Math.max(d[i], d[i + 1], d[i + 2]);
    const t = (lum - 40) / 180;
    if (t > 0) {
      const a = t > 1 ? 255 : Math.round(t * 255);
      d[i] = 244;
      d[i + 1] = 240;
      d[i + 2] = 246;
      d[i + 3] = a;
    } else {
      d[i + 3] = 0;
    }
  }
  ctx.putImageData(im, 0, 0);
  return cv;
}

let sjisDecoder: TextDecoder | null = null;
for (const label of ["cp932", "shift-jis"]) {
  try {
    sjisDecoder = new TextDecoder(label);
    break;
  } catch {
    /* unsupported label: try next */
  }
}

export async function loadFont(atlasUrl: string, mapUrl: string): Promise<FontData> {
  const [img, map] = await Promise.all([
    loadImage(atlasUrl),
    fetch(mapUrl).then((r) => r.json()) as Promise<Record<string, number>>,
  ]);
  // invert code -> pos into char -> pos so UTF-8 text can pick glyphs
  const charPos: Record<string, number> = {};
  for (const [codeHex, pos] of Object.entries(map)) {
    const code = parseInt(codeHex, 16);
    if (sjisDecoder) {
      const ch = sjisDecoder.decode(new Uint8Array([(code >> 8) & 0xff, code & 0xff]));
      if (ch && charPos[ch] === undefined) charPos[ch] = pos;
    }
  }
  return { atlas: remapAtlas(img), posOf: map, charPos };
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = rej;
    im.src = src;
  });
}

export type TextItem =
  | { kind: "glyph"; pos: number }
  | { kind: "text"; s: string }
  | { kind: "nl" };

/** Walk UTF-8 script text: glyph items (atlas pos) + ascii runs; markup stripped. */
export function tokenizeText(s: string, charPos: Record<string, number>): TextItem[] {
  const out: TextItem[] = [];
  let ascii = "";
  const flush = () => {
    if (ascii) {
      out.push({ kind: "text", s: ascii });
      ascii = "";
    }
  };
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === "<") {
      const j = s.indexOf(">", i);
      i = j < 0 ? s.length : j;
      continue;
    }
    if (c === "[") {
      const j = s.indexOf("]", i);
      i = j < 0 ? s.length : j;
      continue;
    }
    if (c === "\n") {
      flush();
      out.push({ kind: "nl" });
      continue;
    }
    if (c <= "~") {
      ascii += c;
      continue;
    }
    const pos = charPos[c];
    if (pos === undefined) {
      ascii += c;
      continue;
    }
    flush();
    out.push({ kind: "glyph", pos });
  }
  flush();
  return out;
}

export function drawGlyph(
  ctx: CanvasRenderingContext2D,
  font: FontData,
  pos: number,
  x: number,
  y: number,
  scale: number,
): void {
  const sx = (pos % COLS) * CELL;
  const sy = Math.floor(pos / COLS) * CELL;
  ctx.drawImage(font.atlas, sx, sy, CELL, CELL, x, y, CELL * scale, CELL * scale);
}

export interface DrawResult {
  lines: number;
  endY: number;
}

/**
 * Draw tokenized text wrapped at maxWidth (px). Returns line count and end Y.
 * `progress` limits how many items are drawn (typewriter effect); -1 = all.
 */
export function drawTokens(
  ctx: CanvasRenderingContext2D,
  font: FontData,
  items: TextItem[],
  x: number,
  y0: number,
  scale: number,
  maxWidth: number,
  progress = -1,
): DrawResult {
  const lineH = CELL * scale * 1.28;
  ctx.font = `${Math.round(CELL * scale)}px sans-serif`;
  ctx.textBaseline = "top";
  let cx = x;
  let y = y0;
  let lines = 1;
  let seen = 0;
  for (const it of items) {
    if (progress >= 0 && seen++ >= progress) break;
    if (it.kind === "nl") {
      y += lineH;
      cx = x;
      lines += 1;
      continue;
    }
    const w = it.kind === "glyph" ? CELL * scale : ctx.measureText(it.s).width;
    if (cx + w > x + maxWidth && cx > x) {
      y += lineH;
      cx = x;
      lines += 1;
    }
    if (it.kind === "glyph") drawGlyph(ctx, font, it.pos, cx, y, scale);
    else ctx.fillText(it.s, cx, y + 2);
    cx += w;
  }
  return { lines, endY: y + lineH };
}