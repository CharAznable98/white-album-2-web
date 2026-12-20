import { previewFast } from "./preview_fast.mjs";
import { spawn } from "node:child_process";

const jobs=Number(process.env.WA2_UI_WORKERS??1);
if(!Number.isInteger(jobs) || jobs<1 || jobs>4) throw new Error("WA2_UI_WORKERS must be 1, 2, 3 or 4");
const server = process.env.BASE ? null : await previewFast(0);
try {
  const BASE=process.env.BASE ?? "http://127.0.0.1:"+server.httpServer.address().port+"/";
  const suites=[
    "port_credits","story_ui","choice_rows","choice_reflow","storage_ui","profile_ui","progress_tabs_ui","rewind_ui","journey_ui",
    "reading","portrait","typography","controls","inputs","panels","extras",
    "visuals","startup","gallery","interludes_ui","audio_ui","bgm_resume","audio_interrupt",
    "timing_ui","novel_ui","codec_ui","recovery","idle","motion",
    "manual_saves_ui","save_reflow","reader_background","history","flowchart","ensemble_ui","demo_ui",
    "window_ui","classic_window","cast_ui","reading_rotate","shake_ui","weather_ui","weather_saves",
    "scene_preload","entry_plate","wait_frame","movie_preload","movie_wipe","movie_recovery",
    "save_preload","restore_preload","cast_order",
    "overlay_ui","exposure_ui","reading_resume","stage_wipes","history_rotate","history_handoff","history_browse","weather_delivery",
    "gallery_mobile","image_preload","bgm_prefetch","reading_gestures","stage_tone","quick_save",
    "pending_choice","browser_back","desktop_reading","mobile_clearance","camera_pixels",
    "stage_delayed","touch_handoff","logo_cancel","directional_reading","movie_touch","movie_handoff","timed_chapter","family_scene","concert_ui","menu_handoff","window_resume","voice_handoff","return_load","journey_location","route_plates","calendar_scene",
  ];
  const queue=suites.slice();
  const failed=[];
  async function worker(){
    while(queue.length){
      const suite=queue.shift();
      console.log("Running",suite);
      await new Promise((resolve,reject)=>{
        const child=spawn(process.execPath,["tools/test_"+suite+".mjs",...(["weather_saves","route_plates"].includes(suite)?["--browser"]:[])],{
          stdio:"inherit",env:{...process.env,BASE},windowsHide:true
        });
        child.on("error",reject);
        child.on("exit",code=>code===0?resolve():reject(new Error(suite+" exited "+code)));
      }).catch(error=>{
        // Drain the other suites so a failure never closes their shared server.
        failed.push(error);
        console.error(error.message);
      });
    }
  }
  await Promise.all(Array.from({length:jobs},worker));
  if(failed.length) throw new AggregateError(failed,failed.length+" UI suite(s) failed");
  console.log("Passed",suites.length,"UI suites with",jobs,"worker(s)");
} finally {
  await server?.close();
}
