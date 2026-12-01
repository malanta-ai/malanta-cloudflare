// Cloudflare Workflow class for the feed load: a durable wrapper around runLoad (load.js), which holds the
// logic: full and delta reads of Malanta's TAXII server, progressive publishing, and restart on a feed rebuild.
import { WorkflowEntrypoint } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { runLoad } from "./load.js";

export class FeedLoad extends WorkflowEntrypoint {
  async run(event, step) {
    return runLoad(step, this.env, event.payload || {}, { permanent: (m) => new NonRetryableError(m) });
  }
}
