const quotaText = /are cooling down|rate_limit_error|rate limit reached|usage limit|model_cooldown|\b429\b|too many requests/i;

// A call that can switch to another model also counts Codex's bare usage_limit_reached code.
export const isQuotaError = (text: string, switching = false) => quotaText.test(text) || (switching && /usage_limit_reached/i.test(text));

const modelCliLine = /^\s*(?:error:?\s*)?(?:reconnecting\.\.\.\s*\d+\/\d+|exceeded retry limit|stream (?:error|disconnected)|api error:|all credentials for model)/i;
const reconnecting = /reconnecting\.\.\./i;
const retriesSpent = /exceeded retry limit/i;

export function quotaLine(line: string, afterQuota = false, switching = false) {
  if (!modelCliLine.test(line)) return undefined;
  return isQuotaError(line, switching) || (afterQuota && reconnecting.test(line)) ? line.replace(/\s+/g, " ").trim().slice(0, 200) : undefined;
}

export const quotaGraceMs = 5 * 60_000;

export type StallKind = "quota" | "reconnect";
// A call that can switch stalls sooner: on the first quota line, at once after spent retries, and after a quiet bare reconnect.
export type Switching = { quotaMs: number; reconnectMs: number };

export function quotaWatch(graceMs: number, exhausted: (line: string, kind: StallKind) => void, switching?: Switching) {
  let streak = 0;
  let waiting: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timing: StallKind | undefined;
  const movedSinceQuota = new Set<object>();
  const stop = () => { clearTimeout(timer); timer = undefined; timing = undefined; };
  const progress = () => { waiting = undefined; stop(); };
  const start = (line: string, kind: StallKind, ms: number) => { stop(); timing = kind; timer = setTimeout(() => exhausted(line, kind), ms); };
  const complete = (line: string, from: object, canStall: boolean) => {
    if (!line.trim()) return;
    const quota = quotaLine(line, waiting !== undefined, switching !== undefined);
    if (quota === undefined) {
      streak = 0; movedSinceQuota.clear(); progress();
      if (switching && canStall && modelCliLine.test(line) && reconnecting.test(line)) start(line.replace(/\s+/g, " ").trim().slice(0, 200), "reconnect", switching.reconnectMs);
      return;
    }
    if ([...movedSinceQuota].some((stream) => stream !== from)) streak = 0;
    movedSinceQuota.clear();
    waiting = quota;
    streak += 1;
    if (!canStall) return;
    if (!switching) { if (streak >= 2 || retriesSpent.test(quota)) timer ??= setTimeout(() => exhausted(quota, "quota"), graceMs); return; }
    if (retriesSpent.test(quota)) start(quota, "quota", 0);
    else if (timing !== "quota") start(quota, "quota", switching.quotaMs);
  };
  const stream = () => {
    const self = {};
    let partial = "";
    return {
      observe(chunk: string) {
        const lines = (partial + chunk).split(/\r\n|\r|\n/);
        partial = lines.pop() ?? "";
        for (const line of lines) complete(line, self, true);
        if ((lines.length ? partial : chunk).trim()) { movedSinceQuota.add(self); progress(); }
      },
      end() { if (quotaLine(partial, waiting !== undefined, switching !== undefined)) complete(partial, self, false); partial = ""; },
    };
  };
  return { stream, waiting: () => waiting, stop, quotaPending: () => timing === "quota" };
}
