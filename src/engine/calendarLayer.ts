import {calendarFace,calendarPose,calendarFiles,type CalendarCard} from "./calendar.ts";
import {CardLoad} from "./cardLoad.ts";
import {getImage} from "./imageCache.ts";

// The two date sheets and the background share one script clock. When
// the network is late, the local date stays readable at the current pose.
export class CalendarLayer {
  private readonly load=new CardLoad();
  private readonly face:ReturnType<typeof calendarFace>;
  private readonly urls:string[];
  private elapsed=0;
  readonly stamp:string;
  constructor(card:CalendarCard) {
    this.face=calendarFace(card);
    this.stamp=this.face.label;
    this.urls=calendarFiles(card.scene,this.face.weekday!==undefined);
    for (const path of this.urls) getImage(path);
  }
  advance(ms:number):undefined {this.elapsed+=ms;}
  dispose() {this.load.dispose();}
  get frame() {return Math.floor(this.elapsed*60/1000+1e-7);}
  draw(ctx:CanvasRenderingContext2D) {
    const sheets=this.urls.map(getImage);
    this.load.track(this.urls,sheets);
    const back=sheets[sheets.length-1];
    const pose=calendarPose(this.frame);
    const {weekday,date}=this.face;
    ctx.save();
    ctx.globalAlpha=pose.plate;
    if (back) ctx.drawImage(back,0,0,1280,720);
    else {
      ctx.fillStyle="#ecf7ff";
      ctx.fillRect(0,0,1280,720);
    }
    // The rules have independent geometry. Both extend at the speed of
    // the horizontal rule, then move off the right and bottom edges.
    if (pose.length && pose.offset<1280) {
      ctx.globalAlpha=128/255;
      ctx.fillStyle="rgb(42,74,166)";
      ctx.fillRect(167,pose.offset,1,pose.length);
      ctx.fillRect(pose.offset,235,pose.length,1);
    }
    ctx.globalAlpha=pose.ink;
    const {x,y}=pose;
    const sheet=sheets[0];
    if (sheet && (weekday===undefined || sheets[1])) {
      const digit=(value:number,dx:number)=>ctx.drawImage(sheet,value*40,0,40,48,x+dx,y,40,48);
      const [,month,day]=date.split("/").map(Number);
      if (month>=10) digit(Math.floor(month/10),0);
      digit(month%10,40);
      ctx.drawImage(sheet,440,0,32,48,x+80,y,32,48);
      digit(day<10 ? day : Math.floor(day/10),112);
      if (day>=10) digit(day%10,152);
      if (weekday!==undefined) ctx.drawImage(sheets[1]!,weekday*104,0,104,32,x+200,y+16,104,32);
    } else {
      ctx.fillStyle="#1c3862";
      ctx.font="italic 40px Georgia, serif";
      ctx.fillText(this.stamp.split("年")[1],x,y+41);
    }
    ctx.restore();
  }
}
