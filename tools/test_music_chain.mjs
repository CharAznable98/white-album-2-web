// Exercise the player's actual prefix callbacks, audio clock and save path.
// Inject only the buffer provider and Web Audio nodes. No network or device.
import assert from "node:assert/strict";
import {mock} from "node:test";
import {audio} from "../src/engine/audio.ts";
import {captureSound,validSoundState} from "../src/engine/sound.ts";

const url="assets/audio/bgm/root/bgm00012.ogg";
const tail="assets/audio/bgm/root/bgm00013.ogg";
const replacement="assets/audio/bgm/root/bgm00004.ogg";
const digest="A".repeat(43)+"=";
const intro={bytes:349486,sha256:digest,lead:20,quick:{bytes:170000,sha256:digest},
  resumes:[{bytes:524433,sha256:digest,lead:32},{bytes:941298,sha256:digest,lead:60}]};
const close=(actual,expected)=>assert(Math.abs(actual-expected)<1e-8,actual+" != "+expected);
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const clip=(id,duration,numberOfChannels=2)=>({id,duration,numberOfChannels});
let passed=0;

async function scenario(title,run,{single=false,saved,rate=48000}={}) {
  const end=single?undefined:tail;
  const state={bgm:{url,tail:end,loop:true,vol:1}};
  const nodes=[],requests=[],decodes=[];
  const full=Promise.withResolvers();
  const ctx={
    currentTime:0,state:"running",sampleRate:rate,
    createGain:()=>({connect(){},disconnect(){},gain:{
      value:0,cancelScheduledValues(){},setValueAtTime(v){this.value=v;},linearRampToValueAtTime(){},
    }}),
    createBufferSource(){
      const node={
        connect(){},disconnect(){},
        start(when,offset,length){Object.assign(this,{when,offset,length});nodes.push(this);},
        stop(at){this.stopped=true;this.stopAt=at;},
      };
      return node;
    },
    decodeAudioData(){
      const gate=Promise.withResolvers();
      decodes.push(gate);
      return gate.promise;
    },
  };
  audio.ctx=ctx;
  audio.buses={bgm:{}};
  audio.configureMusic(undefined,{[url]:intro,[tail]:{...intro,lead:undefined}});
  let signal,hint;
  audio.buffer=async(path,stop,_,music)=>{
    requests.push(path);
    if (path===replacement) return clip("replacement",76);
    if (path===tail && !saved?.part) return clip("loop",97);
    signal=stop;
    hint=music;
    await full.promise;
    stop.throwIfAborted();
    return clip("whole",saved?.part?97:101);
  };
  mock.timers.enable({apis:["setTimeout"]});
  let wallMs=0;
  const wall=mock.method(performance,"now",()=>wallMs);
  const playing=audio.playBgm(url,0,end,true,1,saved);
  const finish=()=>{full.resolve();return playing;};
  const tick=async ms=>{
    ctx.currentTime+=ms/1000;
    wallMs+=ms;
    mock.timers.tick(ms);
    await flush();
  };
  const offer=until=>{
    const previous=decodes.length;
    const pending=hint.offer(new ArrayBuffer(1),until);
    assert.equal(decodes.length,previous+1,"expected prefix decode");
    const gate=decodes.at(-1);
    return {
      resolve(duration=until+4,channels=2){gate.resolve(clip(until,duration,channels));return pending;},
      async reject(){gate.reject(new Error("unsupported cut"));await assert.rejects(pending,/unsupported cut/);},
    };
  };
  const cursor=(seconds,part=0)=>{
    const copy=JSON.parse(JSON.stringify(captureSound(state)));
    assert(validSoundState(copy));
    assert.equal(copy.bgm.position.part,part);
    close(copy.bgm.position.seconds,seconds);
    assert(!("position" in state.bgm),"capture mutated the playing cue");
    return copy.bgm.position;
  };
  try {
    await run({ctx,nodes,requests,decodes,signal,hint,offer,cursor,finish,tick});
    passed++;
  } catch (error) {
    throw new Error(title,{cause:error});
  } finally {
    audio.stopAll();
    await finish();
    wall.mock.restore();
    mock.timers.reset();
  }
}

function timeline(nodes,expected) {
  assert.equal(nodes.length,expected.length);
  for (const [index,[id,when,offset,length,loop=false]] of expected.entries()) {
    const node=nodes[index];
    assert.deepEqual([node.buffer.id,node.offset,node.length,node.loop],[id,offset,length,loop]);
    close(node.when,when);
  }
}

let snapshot;
for (const cut of [8,20]) {
  for (const single of [false,true]) {
    await scenario(cut+" -> 32 -> full",async({nodes,ctx,requests,offer,cursor,finish,hint,decodes})=>{
      assert.equal(hint.lead,20);
      await offer(cut).resolve();
      const at=nodes[0].when;
      close(at,Math.ceil(.025*ctx.sampleRate)/ctx.sampleRate);
      cursor(0);
      ctx.currentTime=at+1.125;
      cursor(1.125);
      audio.level("bgm",.37,0);
      await offer(32).resolve();
      assert.equal(audio.state().active[0].level,.37,"extension restarted volume");
      await hint.offer(new ArrayBuffer(1),cut);
      await hint.offer(new ArrayBuffer(1),32);
      assert.equal(decodes.length,2,"redundant prefix must not decode");
      ctx.currentTime=at+cut;
      nodes[0].onended();
      cursor(cut);
      ctx.currentTime=at+23.675;
      snapshot=cursor(23.675);
      await finish();
      cursor(23.675);
      assert.equal(audio.state().active[0].level,.37);
      const expected=[[cut,at,0,cut],[32,at+cut,cut,32-cut],["whole",at+32,32,undefined,single]];
      if (!single) expected.push(["loop",at+101,0,undefined,true]);
      timeline(nodes,expected);
      assert.deepEqual(requests,single?[url]:[url,tail]);
      ctx.currentTime=at+32;
      nodes[1].onended();
      cursor(32);
      ctx.currentTime=at+101.25;
      cursor(.25,single?0:1);
    },{single,rate:single?44100:48000});
  }
  await scenario("out-of-order decode "+cut,async({nodes,offer,finish,cursor,ctx})=>{
    const slow=offer(cut),fast=offer(32);
    await fast.resolve();
    await slow.resolve();
    ctx.currentTime=11.025;
    cursor(11);
    await finish();
    timeline(nodes,[[32,.025,0,32],["whole",32.025,32],["loop",101.025,0,undefined,true]]);
  });
  await scenario("complete song beats extension "+cut,async({nodes,offer,finish})=>{
    await offer(cut).resolve();
    const pending=offer(32);
    await finish();
    await pending.resolve();
    timeline(nodes,[[cut,.025,0,cut],["whole",cut+.025,cut],["loop",101.025,0,undefined,true]]);
  });
}

await scenario("complete song beats both decodes",async({nodes,offer,finish})=>{
  const first=offer(8),second=offer(32);
  await finish();
  await second.resolve();
  await first.resolve();
  timeline(nodes,[["whole",0,0],["loop",101,0,undefined,true]]);
});
await scenario("failed first decode still admits the longer cut",async({nodes,offer,finish})=>{
  await offer(8).reject();
  await offer(32).resolve();
  await finish();
  timeline(nodes,[[32,.025,0,32],["whole",32.025,32],["loop",101.025,0,undefined,true]]);
});
for (const mode of ["short","mono","reject"]) {
  await scenario("ignore unsafe extension "+mode,async({nodes,offer,finish})=>{
    await offer(8).resolve();
    const next=offer(32);
    if (mode==="reject") await next.reject();
    else await next.resolve(mode==="short"?32.99:36,mode==="mono"?1:2);
    await finish();
    timeline(nodes,[[8,.025,0,8],["whole",8.025,8],["loop",101.025,0,undefined,true]]);
  });
}
await scenario("stalled bridge and stalled full song",async({nodes,ctx,offer,finish,cursor})=>{
  await offer(8).resolve();
  ctx.currentTime=10;
  nodes[0].onended();
  cursor(8);
  await offer(32).resolve();
  cursor(8);
  ctx.currentTime=11.025;
  cursor(9);
  ctx.currentTime=35;
  nodes[1].onended();
  cursor(32);
  await finish();
  cursor(32);
  ctx.currentTime=36.025;
  cursor(33);
  timeline(nodes,[[8,.025,0,8],[32,10.025,8,24],["whole",35.025,32],["loop",104.025,0,undefined,true]]);
});
await scenario("restore a real bridge cursor",async({ctx,nodes,hint,offer,finish,cursor})=>{
  assert.equal(hint.prefix.lead,60);
  const seek=Math.round(snapshot.seconds*ctx.sampleRate)/ctx.sampleRate;
  close(hint.lead,60-seek);
  await offer(60).resolve();
  cursor(seek);
  const at=nodes[0].when;
  close(nodes[0].stopAt,at+60-seek);
  ctx.currentTime=at+2;
  cursor(seek+2);
  await finish();
  timeline(nodes,[[60,at,seek],["whole",at+60-seek,60],["loop",at+101-seek,0,undefined,true]]);
  ctx.currentTime=at+101-seek+.5;
  cursor(.5,1);
},{saved:snapshot,rate:44100});
for (const action of ["skip","switch","stopAfterBridge"]) {
  await scenario("cancel "+action,async({nodes,signal,offer,finish,requests})=>{
    await offer(8).resolve();
    const pending=offer(32);
    if (action==="stopAfterBridge") await pending.resolve();
    if (action==="skip") audio.stopAll();
    else if (action==="switch") await audio.playBgm(replacement);
    else audio.stopBgmNow();
    assert(signal.aborted);
    if (action!=="stopAfterBridge") await pending.resolve();
    await finish();
    assert.equal(audio.bgmPosition(url,tail),undefined);
    assert.equal(nodes.length,action==="skip"?1:2);
    assert(nodes.filter(node=>node.buffer.id!=="replacement").every(node=>node.stopped));
    assert.deepEqual(requests,action==="switch"?[url,replacement]:[url]);
    if (action==="switch") assert.equal(audio.state().bgm,replacement);
  });
}
await scenario("no first sample before watchdog",async({tick,offer,signal,nodes,finish})=>{
  const late=offer(20);
  await tick(30000);
  assert(signal.aborted);
  await late.resolve();
  await finish();
  assert.equal(nodes.length,0);
});
for (const [cut,extend] of [[8,true],[20,true],[32,false],[20,false],[8,false]]) {
  await scenario("deadline "+cut+(extend?" -> 32":""),async({tick,offer,signal,nodes,finish,cursor})=>{
    await tick(29000);
    await offer(cut).resolve();
    await tick(7000);
    assert(!signal.aborted,"first scheduled sample gets its own timeout");
    if (extend) await offer(32).resolve();
    const thirtyTwo=extend || cut===32;
    await tick(22999);
    assert(!signal.aborted);
    cursor(thirtyTwo?29.974:cut);
    if (thirtyTwo) {
      await tick(1000);
      assert(!signal.aborted,"32 s source cut off at second 30");
      cursor(30.974);
      await tick(4000);
      assert(!signal.aborted);
      cursor(32);
    }
    await tick(1);
    assert(signal.aborted,"deadline must be relative to first playback");
    await finish();
    assert.equal(nodes.length,extend?2:1,"timed-out full song must not schedule");
  });
}
console.log(passed,"music chain cases passed: prefix order, handoffs, saves, late decodes, cancellation and deadlines");
