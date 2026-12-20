export interface CalendarCard {
  scene:string;
  y:number;
  m:number;
  d:number;
  dow:number;
  mode:0|1;
}

// Native calendar updater, one tick per 60 Hz frame. The last tick
// removes the graphic objects before the script resumes.
export const calendarFrames=181;

export function calendarPose(frame:number) {
  const n=Math.max(0,Math.floor(frame));
  const alpha=(value:number)=>Math.min(255,Math.max(0,value))/255;
  const exit=Math.max(0,n-120);
  return {
    x:276-Math.floor(n/2),
    y:176,
    plate:alpha(n<30 ? Math.floor(n*256/30) : 256-Math.floor(exit*256/60)),
    ink:alpha(256-Math.floor(exit*512/60)),
    length:Math.min(1280,Math.max(0,Math.floor((n-30)*1280/30))),
    offset:Math.floor(exit*1280/30),
  };
}

const asset = (id:string) => "assets/bgs/root/calender_"+id+".png";
export const digits = asset("10");
export const weekdays = asset("11");

export const calendarBackground=(scene:string)=>asset(scene.startsWith("3") ? "01" : "00");

export function calendarFiles(scene:string,weekday:boolean) {
  return weekday ? [digits,weekdays,calendarBackground(scene)] : [digits,calendarBackground(scene)];
}

export function calendarFace(card:CalendarCard) {
  const {scene,y,m,d,dow} = card;
  // LSCR 2029 literally says 201 between 2011/01/27 and 2011/02/02.
  // Keep the source untouched and repair only this one displayed date.
  const year=scene==="2029" && y===201 && m===1 && d===29 ? 2011 : y;
  const date=[year,m,d].map(n=>String(n).padStart(2,"0")).join("/");
  // Four chapters explicitly use 2013/02/29. Never normalize the displayed
  // date via Date. UTC arithmetic here only supplies a weekday for -1.
  // March's scripted overrides (6, 0) include the story's extra February day.
  // 7 has no matching cell in the 7-column sheet.
  const day=dow===-1 ? new Date(Date.UTC(year,m-1,d)).getUTCDay() : dow;
  const weekday=day>=0 && day<7 ? day : undefined;
  const label=year+"年"+m+"月"+d+"日"+(weekday===undefined ? "" : " 星期"+"日一二三四五六"[weekday]);
  return {date,weekday,label,background:calendarBackground(scene)};
}
