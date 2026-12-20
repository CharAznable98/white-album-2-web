import {imageFailure,retryImage} from "./imageCache.ts";
import {beginLoad} from "./loadStatus.ts";

// The date and chapter cards share the frame cache. A slow sheet can be
// retried while this particular card is visible, never after it is skipped.
export class CardLoad {
  private status?:ReturnType<typeof beginLoad>;
  private failed?:string;

  dispose() {
    this.status?.finish();
    this.status=undefined;
    this.failed=undefined;
  }

  track(urls:(string|null)[],images:(HTMLImageElement|null|undefined)[]) {
    const pending=urls.filter((url,i):url is string=>!!url && !images[i]);
    const failed=pending.find(path=>imageFailure(path));
    if (!pending.length || this.failed!==failed) this.dispose();
    if (pending.length) {
      const task=this.status??=beginLoad("image",failed??pending[0]);
      const total=urls.filter(Boolean).length;
      if (failed) {
        this.failed=failed;
        task.fail(imageFailure(failed)!,()=>{
          if (this.status!==task) return;
          for (const path of pending) retryImage(path);
          this.dispose();
        });
      } else if (total>1) task.progress(total-pending.length,total);
    }
    return pending.length>0;
  }
}
