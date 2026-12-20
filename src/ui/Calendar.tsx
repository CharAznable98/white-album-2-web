import { useEffect, useState } from "react";
import { calendarFace, digits, weekdays, type CalendarCard } from "../engine/calendar";
import "./calendar.css";

interface Props {
  card:CalendarCard;
  compact?:boolean;
  reduced?:boolean;
}

// The ten numeral cells are 40px wide. Cell 10 is empty, the final 32px
// contain the separator. Keep the source pixels on a shared SVG grid.
function DateStrip({date,weekday}:{date:string;weekday?:number}) {
  const width=weekday===undefined ? 384 : 504;
  let x=0;
  return (
    <svg viewBox={"0 0 "+width+" 48"} aria-hidden="true" className="story-date-strip">
      {[...date].map((char,i)=>{
        const slash=char==="/", size=slash ? 32 : 40;
        const left=x, source=slash ? 440 : Number(char)*40;
        x+=size;
        return <svg key={i} x={left} width={size} height="48" viewBox={source+" 0 "+size+" 48"}>
          <image href={digits} width="472" height="48" />
        </svg>;
      })}
      {weekday!==undefined &&
        <svg x="400" y="8" width="104" height="32" viewBox={weekday*104+" 0 104 32"}>
          <image href={weekdays} width="728" height="32" />
        </svg>}
    </svg>
  );
}

export function Calendar({card,compact,reduced}:Props) {
  const face=calendarFace(card);
  const [ready,setReady]=useState(false);
  useEffect(()=>{
    let active=true;
    const loaders=[digits,weekdays].map(url=>{
      const image=new Image();
      image.src=url;
      return image.decode();
    });
    Promise.all(loaders).then(()=>{ if(active) setReady(true); },()=>{});
    return ()=>{active=false;};
  },[]);
  // Mode 0 usually goes straight into dialogue. Its compact treatment is
  // inferred. A running line also takes priority over either intertitle.
  const small=compact || card.mode===0;
  return (
    <div key={card.scene+face.date} role="status" className="story-date"
      data-compact={small} data-reduced={!!reduced}>
      <div className="story-date-plate" style={small ? undefined : {backgroundImage:"url("+face.background+")"}}>
        <div className="story-date-print">
          <span className={ready ? "story-date-accessible" : undefined}>{face.label}</span>
          {ready && <DateStrip date={face.date} weekday={face.weekday} />}
        </div>
      </div>
    </div>
  );
}
