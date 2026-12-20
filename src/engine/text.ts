export type TextRun = {start:number; end:number; ruby?:string; size?:number};
export type Beat = {at:number; frames:number};

/** Keep word positions in the plain-text string used by history and assistive technology. */
export function dialogue(source:string, preserveIndent=false) {
  const runs:TextRun[]=[];
  const beats:Beat[]=[];
  let size:number|undefined;
  let text="";
  const append=(part:string,ruby?:string)=>{
    const start=text.length;
    text+=part;
    if ((size || ruby) && part) runs.push({start,end:text.length,size,ruby});
  };
  const safe=source.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g,"");
  const raw=preserveIndent ? safe.replace(/^\n+/,"").trimEnd() : safe.trim();
  const tags=/<R([^>|]+)\|([^>]*)>|<[Ww](\d+)>|<([FS])(\d+)|[<>]|\\k/g;
  let offset=0;
  for (const match of raw.matchAll(tags)) {
    append(raw.slice(offset,match.index));
    offset=match.index!+match[0].length;
    if (match[1]) append(match[1]+"（"+match[2]+"）",match[2]);
    else if (match[3]) beats.push({at:text.length,frames:Number(match[3])});
    else if (match[4]==="F") size=Number(match[5]);
    else if (match[0]===">") size=undefined;
  }
  append(raw.slice(offset));
  return {text,runs,beats};
}

export function cleanText(s:string):string {
  return dialogue(s).text.trim();
}

/** A wait consumes elapsed time once. A user reveal bypasses the remaining waits. */
export class RevealClock {
  private next=0;
  private remaining=0;
  private beats:Beat[];
  constructor(beats:Beat[]) { this.beats=beats; }
  get paused(){ return this.remaining>0 || this.next<this.beats.length; }
  tick(pos:number,seconds:number,speed:number) {
    while (seconds>0) {
      if (this.remaining>0) {
        const used=Math.min(this.remaining,seconds);
        this.remaining-=used;
        seconds-=used;
        continue;
      }
      const beat=this.beats[this.next];
      if (!beat || pos+seconds*speed<beat.at) return pos+seconds*speed;
      seconds-=Math.max(0,beat.at-pos)/speed;
      pos=beat.at;
      this.remaining=beat.frames/60;
      this.next++;
    }
    return pos;
  }
}
