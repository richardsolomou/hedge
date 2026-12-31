import { readThreadWords, t3UserData, withT3Session, type ThreadWord } from "../../base/lib/t3/index.ts";
import { t3StatePath } from "../../base/lib/prune.ts";
import { hookT3, retryT3Timeout, type T3Clock } from "./mode.ts";

export type { ThreadWord };
export type HeardAnswer = { thread: string; message: string; words: string; answered: string; at: string; source: ThreadWord["source"]; here?: true; asked?: true; after?: string; later?: ThreadWord[] };
export type ThreadWords = (thread: string) => Promise<ThreadWord[]>;

export { normalized } from "./decision-ledger.ts";

export const t3ThreadWords = (home: string, latestOnly = false, limits = hookT3, clock?: T3Clock, asks?: (text: string) => boolean): ThreadWords => (thread) =>
  retryT3Timeout(limits, (steps) => withT3Session((client) => readThreadWords(client, thread, t3StatePath(t3UserData(home)), latestOnly, asks), { home, ...steps, revokeFailed: () => {} }), clock)
    .catch((error: Error) => { throw new Error(`Cannot read T3 thread ${thread} (${error.message})`); });
