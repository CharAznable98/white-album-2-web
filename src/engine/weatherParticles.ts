import { bgUrl, getImage, type Manifest } from "./manifest.ts";
import { flightHeader, flightStride, readFlight, weatherSheets, type Weather } from "./weather.ts";

type Pass = "all" | "back" | "front" | "copyBack";
const cells = [128,32,16];
// Constants at 0x4a2288 and 0x4a22f0. Only the spiral converts degrees.
const radialDivisor=3.141592, radians=Math.fround(Math.PI/180);
// Client sine table (0x4a5b28), 256 samples, fixed point with 12 fraction bits.
const wave = Array.from({length:256}, (_,i)=>Math.trunc(4096*Math.sin(i*Math.PI/128))/4096);
const approach = (a:number,b:number)=>a+Math.sign(b-a)*Math.min(1,Math.abs(b-a));

class Particle {
  age=0; type=0;
  x=0; y=0; originX=0; speedX=0; speedY=0;
  radius=0; factor=0; angle=0; phase=0; scale=1; delta=0;
  size=0; alpha=255; cell=0;
}

/** Scripted particle kinds used by the story. Kind 0 uses a separate rain movie.
 * Distances are in 1280x720 stage units. Step the simulation on whole native
 * ticks so that refresh rate never changes spawn frequency or acceleration.
 */
export class WeatherParticles {
  private kind=-1;
  private ticks=0;
  private remainder=0;
  private vx=0;
  private vy=0;
  private depth=0;
  private variant=0;
  private items:Particle[]=[];
  private random?:()=>number;
  private roll?:number;

  constructor(random?:()=>number) { this.random=random; }
  get active() { return this.items.length>0; }
  get initialized() { return this.kind!==-1; }
  get live() { return this.items.length; }
  reset() {
    this.kind=-1;
    this.roll=undefined;
    this.ticks=this.remainder=this.items.length=0;
  }

  private int(n:number) {
    if(this.random) return Math.floor(this.random()*n);
    // A private random stream lets future replacement flakes follow the
    // same paths after loading, independent of other effects or UI actions.
    this.roll=this.roll===undefined ? Math.floor(Math.random()*2**32)
      : (Math.imul(1664525,this.roll)+1013904223)>>>0;
    return Math.floor(this.roll*n/2**32);
  }
  private speed(level:number) { return Math.fround((1+this.int(100*level)/100)*.5); }

  private seed(p:Particle,filled:boolean) {
    if (this.kind===1) {
      // Initial placement rolls size first, new arrivals roll it after x,y.
      if (filled) p.type=this.int(20)===0?0:1+this.int(2);
      p.x=this.int(1280);
      p.y=filled?this.int(720):-40-this.int(100);
      if (!filled) p.type=this.int(20)===0?0:1+this.int(2);
      p.speedX=p.type===0?8:this.speed(3-p.type);
      p.speedY=p.type===0?8:this.speed(3-p.type);
      p.size=cells[p.type];
      p.age=this.int(256);
    } else if (this.kind===3) {
      // 0x407190. Title masks skip the near (0x200) and middle (0x400)
      // bands. Regular story snow keeps the full depth distribution.
      const band=this.int(32);
      const dense=!!(this.variant&0x800);
      if (band===0 && !(this.variant&0x200)) {
        p.type=this.int(16);
        // The first two speed rolls are overwritten for large flakes.
        this.int(100*(64-p.type));
        this.int(100*(64-p.type));
        p.speedX=10+this.int(8);
        p.speedY=10+this.int(8);
      } else if (band<=2 && !(this.variant&0x400)) {
        p.type=192+this.int(48);
        p.speedX=5+this.int(4);
        p.speedY=5+this.int(4);
      } else if (dense) {
        // 0x4073ea. The native draw sets alternate UVs at 0x408eed,
        // then overwrites them with the soft tile at 0x408f0d.
        this.int(4);
        p.type=248+this.int(8);
        p.speedX=1+this.int(3);
        p.speedY=(513-2*p.type+this.int(3))*.5;
      } else {
        p.type=248+this.int(8);
        p.speedX=this.speed(256-p.type);
        p.speedY=this.speed(256-p.type);
      }
      const pad=2*(256-p.type);
      p.x=this.int(1280+2*pad)-pad;
      p.originX=p.x;
      p.y=(filled?this.int(720+2*pad):-this.int(100))-pad;
      p.age=this.int(256);
      p.alpha=dense?192:p.type<=16?32:p.type<=240?128:32+8*(256-p.type);
      p.size=(257-p.type)*(p.type>240 && !dense?4:2);
    } else {
      // 0x4075a0. Kind 6 pre-ages the scale with twice the normal acceleration.
      p.type=this.int(4);
      p.angle=Math.fround(this.int(360)/radialDivisor);
      p.radius=100+this.int(filled?1300:100);
      p.age=filled?this.int(360):0;
      if (filled) this.int(360); // unused scale roll at 0x407630
      const k=this.int(30)/10-1;
      p.factor=Math.fround(k<0?Math.min(-.4,k):Math.max(.4,k));
      p.phase=this.int(360);
      p.speedX=this.speed(4-p.type);
      p.delta=0;
      p.scale=1;
      if (this.kind===6) {
        const accel=this.vy*(p.type+2)/10000;
        for (let tick=0;tick<p.age;tick++) {
          p.delta=Math.fround(p.delta+accel);
          p.scale=Math.fround(p.scale+p.delta);
        }
      }
    }
  }

  private spawn(filled:boolean) {
    const p=new Particle();
    this.seed(p,filled);
    this.items.push(p);
  }

  flight() {
    if (this.variant || !this.initialized) return;
    const stride=flightStride(this.kind);
    const data=new DataView(new ArrayBuffer(flightHeader+stride*this.live));
    data.setUint8(0,16|this.kind);
    data.setInt8(1,this.vx);
    data.setInt8(2,this.vy);
    data.setUint32(4,this.ticks,true);
    this.roll??=Math.floor(Math.random()*2**32);
    data.setUint32(8,this.roll,true);
    data.setFloat64(12,this.remainder,true);
    let i=flightHeader;
    for(const p of this.items) {
      if (this.kind===4 || this.kind===6) {
        // Both radial effects truncate to integer stage coordinates.
        data.setInt16(i,p.x,true);
        data.setInt16(i+2,p.y,true);
        data.setUint8(i+4,p.type);
        data.setFloat32(i+5,p.phase,true);
        data.setUint32(i+9,p.age,true);
        if(this.kind===4) {
          data.setFloat32(i+13,p.radius,true);
          data.setFloat32(i+17,p.angle,true);
          data.setFloat32(i+21,p.factor,true);
        } else {
          data.setFloat32(i+13,p.scale,true);
          data.setFloat32(i+17,p.delta,true);
          data.setUint16(i+21,Math.round(p.speedX*200),true);
        }
        i+=stride;
        continue;
      }
      data.setFloat32(i,p.x,true);
      data.setFloat32(i+4,p.y,true);
      // All velocities are generated in multiples of 1/200.
      data.setUint16(i+8,Math.round(p.speedX*200),true);
      data.setUint16(i+10,Math.round(p.speedY*200),true);
      data.setUint8(i+12,p.type);
      // Snow only needs the sine-table phase. Petals also use a 24-cell
      // atlas held for 2, 3 or 4 ticks, with combined period 2304.
      if (this.kind===1) data.setUint16(i+13,p.age%2304,true);
      else data.setUint8(i+13,p.age&255);
      i+=stride;
    }
    return btoa(String.fromCharCode(...new Uint8Array(data.buffer)));
  }

  private restore(data:DataView) {
    this.vx=data.getInt8(1);
    this.vy=data.getInt8(2);
    this.ticks=data.getUint32(4,true);
    this.roll=data.getUint32(8,true);
    this.remainder=data.getFloat64(12,true);
    for(let i=flightHeader;i<data.byteLength;i+=flightStride(this.kind)) {
      const p=new Particle();
      this.items.push(p);
      if(this.kind===4 || this.kind===6) {
        p.x=data.getInt16(i,true);
        p.y=data.getInt16(i+2,true);
        p.type=data.getUint8(i+4);
        p.phase=data.getFloat32(i+5,true);
        p.age=data.getUint32(i+9,true);
        if(this.kind===4) {
          p.radius=data.getFloat32(i+13,true);
          p.angle=data.getFloat32(i+17,true);
          p.factor=data.getFloat32(i+21,true);
        } else {
          p.scale=data.getFloat32(i+13,true);
          p.delta=data.getFloat32(i+17,true);
          p.speedX=Math.fround(data.getUint16(i+21,true)/200);
        }
        this.radialSize(p);
        continue;
      }
      p.x=data.getFloat32(i,true);
      p.y=data.getFloat32(i+4,true);
      p.speedX=Math.fround(data.getUint16(i+8,true)/200);
      p.speedY=Math.fround(data.getUint16(i+10,true)/200);
      p.type=data.getUint8(i+12);
      if (this.kind===1) {
        p.age=data.getUint16(i+13,true);
        p.cell=Math.floor((p.age+2303)/(4-p.type))%24;
        p.size=cells[p.type];
      } else {
        p.age=data.getUint8(i+13);
        p.alpha=p.type<=16?32:p.type<=240?128:32+8*(256-p.type);
        p.size=(257-p.type)*(p.type>240?4:2);
      }
    }
  }

  private radialSize(p:Particle) {
    if(this.kind===4) {
      const r=p.radius;
      p.alpha=r<450?(r-200)*.5:r<1300?Math.max(32,125-(r-450)/4):32*(1400-r)/100;
      p.size=(5-p.type)*r/200/Math.abs(p.factor);
    } else {
      const d=p.scale*this.vy;
      p.alpha=Math.min(200,d<450?d-30:200-(d-450)/5);
      p.size=(5-p.type)*Math.max(1,p.scale)/4;
    }
  }

  private place(p:Particle,x:number,y:number) {
    const wobble=p.age*this.depth/100;
    p.x=Math.trunc(Math.trunc(x)+wave[p.age&255]*wobble);
    p.y=Math.trunc(Math.trunc(y)+wave[(p.age+64)&255]*wobble);
  }

  private move(p:Particle,retiring:boolean) {
    const cos=wave[(p.age+64)&255];
    if (this.kind===1) { // 0x4092ee
      p.x=Math.fround(p.x+p.speedX*(cos+this.vx/10));
      p.y=Math.fround(p.y+p.speedY*this.vy/10);
      if (retiring && (p.y>720 || p.x>=1280 || p.x< -32)) return false;
      if (p.y>720) p.y-=752;
      if (p.x>=1280) p.x-=1312;
      if (p.x< -32) p.x+=1312;
      p.cell=Math.floor(p.age/(4-p.type))%24;
    } else if (this.kind===3) { // 0x4089c5
      // Dense title snow drifts out from the initial x (0x40894a).
      const drift=this.variant&0x800 ? (p.originX-640)*(257-p.type)/5120 : 0;
      p.x=Math.fround(p.x+drift+p.speedX*(cos*this.vy/40+this.vx/10));
      p.y=Math.fround(p.y+p.speedY*this.vy/10);
      if (p.y>720) {
        if (retiring) return false;
        this.seed(p,false);
      }
      const width=1280+2*(256-p.type);
      if (p.x>=width || p.x< -4*(256-p.type)) {
        if (retiring) return false;
        if (this.variant&0x800) this.seed(p,false);
        else p.x+=p.x>=width?-width:width;
      }
    } else if (this.kind===4) { // 0x407acd: outward drift
      p.phase=p.phase>=360?0:Math.fround(p.phase+.2);
      p.radius=Math.fround(p.radius+(p.radius+100+this.vy)/400);
      if (p.radius>=1400) {
        if (retiring) return false;
        this.seed(p,false);
        p.radius=100+this.int(100); // separate replacement roll at 0x407b4d
      }
      const r=p.radius, a=p.angle+Math.sin(p.phase/radialDivisor)/(r*.5+1);
      this.place(p,640+Math.cos(a)*r*p.factor,360+Math.sin(a)*r*p.factor);
      this.radialSize(p);
    } else { // 0x407f77: accelerated spiral. Only slots below count are drawn.
      if (retiring) return false;
      p.phase=p.phase>=360?0:Math.fround(p.phase+(2+p.type)*this.vx/100);
      // Unlike kind 4, this path ignores the initial angle and radius.
      const a=Math.fround(Math.fround(p.phase+p.speedX*p.age*this.vx/50)%360*radians);
      const r=p.scale*this.vy*.5, pad=300+2*this.depth;
      this.place(p,640-Math.fround(Math.cos(a))*r,360+Math.fround(Math.sin(a))*r);
      if (p.x< -pad || p.x>=1280+pad || p.y< -pad || p.y>=720+pad) return false;
      p.delta=Math.fround(p.delta+(2+p.type)*this.vy/20000);
      p.scale=Math.fround(p.scale+p.delta);
      this.radialSize(p);
    }
    p.age++;
    return true;
  }

  private advance(w:Weather,dt:number) {
    const count=Math.max(0,Math.min(400,Math.trunc(w.count)));
    if (this.kind!==w.kind || this.variant!==(w.variant??0)) {
      this.reset();
      if (![1,3,4,6].includes(w.kind)) return;
      this.kind=w.kind;
      this.variant=w.variant??0;
      this.vx=w.sx;
      this.vy=w.sy;
      this.depth=w.depth??0;
      const saved=w.flight && readFlight(w);
      if (saved) return this.restore(saved);
      // A changed target can be below the number still in flight.
      if (w.live!==undefined) dt=0;
      const n=w.live??(w.filled?Math.floor(count*4/5):0);
      for (let i=0;i<Math.min(400,n);i++) this.spawn(true);
    }
    // 0x407870. SetWeather starts with an empty or 4/5 full field.
    const interval=Math.max(4,Math.trunc(100/Math.sqrt(Math.max(1,count))));
    this.remainder+=Number.isFinite(dt)?Math.max(0,dt):0;
    // Include frame one in a prefilled still or fractional first render.
    // The negative remainder in that case keeps the following ticks aligned.
    while (this.remainder>=1-1e-9 || (!this.ticks && this.active)) {
      this.remainder--;
      this.vx=approach(this.vx,w.sx);
      this.vy=approach(this.vy,w.sy);
      if (++this.ticks%interval===0 && this.items.length<count) this.spawn(false);
      let live=0;
      for (const p of this.items) {
        if (this.move(p,live>=count)) this.items[live++]=p;
      }
      this.items.length=live;
    }
  }

  // A retained second target samples the same particle positions. Unlike
  // a zero-duration first render, a replay must never initialize or tick.
  draw(ctx:CanvasRenderingContext2D,w:Weather,dt:number,m:Manifest,scope:string,pass:Pass="all") {
    if (pass==="copyBack") pass="back";
    else if (pass!=="front") this.advance(w,dt);
    if (!this.active) return;
    const image=(name:string)=>{
      const url=bgUrl(m,scope,name);
      return url && getImage(url);
    };
    const sheets=weatherSheets(this.kind).map(image);
    const alpha=ctx.globalAlpha;
    // Layers 1 and 10 still occlude each other in a scene with no actors.
    const passes=pass==="all" && !w.persistent && (this.kind===1 || this.kind===3)
      ? ["back","front"] : [pass];
    for (const side of passes)
    for (const p of this.items) {
      const back=this.kind===1?!w.persistent && p.type===2:
        this.kind===3?!w.persistent && p.type>240:w.persistent && w.layer===0;
      if (side!=="all" && (side==="back")!==!!back) continue;
      const x=Math.trunc(p.x),y=Math.trunc(p.y),s=p.size;
      if (p.alpha<1 || x>=1280 || y>=720 || x+s<=0 || y+s<=0) continue;
      const sheet=sheets[this.kind===1?p.type:0];
      if (!sheet) continue;
      // 0x43b4b0 clamps the vertex alpha to a byte.
      ctx.globalAlpha=alpha*Math.min(255,Math.trunc(p.alpha))/255;
      if (this.kind===1) ctx.drawImage(sheet,p.cell%12*s,Math.floor(p.cell/12)*s,s,s,x,y,s,s);
      else ctx.drawImage(sheet,0,32,32,32,x,y,s,s);
    }
    ctx.globalAlpha=alpha;
  }
}
