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

// A call that can switch to another model stops sooner: switchMs after spent retries or a second quota line, and after
// the grace for a lone quota line, which a recovered call that then thinks in silence also prints. Output on a stream
// that is not a log stream, such as a completed item, restarts the count; a log line on a log stream does not.
export function quotaWatch(graceMs: number, exhausted: (line: string) => void, switchMs?: number) {
  let streak = 0;
  let seen = 0;
  let waiting: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let short = false;
  const movedSinceQuota = new Set<object>();
  const stop = () => { clearTimeout(timer); timer = undefined; short = false; };
  const progress = () => { waiting = undefined; stop(); };
  const complete = (line: string, from: object, canStall: boolean, logs: boolean) => {
    if (!line.trim()) return;
    const quota = quotaLine(line, waiting !== undefined, switchMs !== undefined);
    if (quota === undefined) { streak = 0; if (!logs) seen = 0; movedSinceQuota.clear(); return progress(); }
    if ([...movedSinceQuota].some((stream) => stream !== from)) streak = 0;
    movedSinceQuota.clear();
    waiting = quota;
    streak += 1;
    seen += 1;
    if (!canStall) return;
    if (switchMs === undefined) { if (streak >= 2 || retriesSpent.test(quota)) timer ??= setTimeout(() => exhausted(quota), graceMs); return; }
    if (seen < 2 && !retriesSpent.test(quota)) { timer ??= setTimeout(() => exhausted(quota), graceMs); return; }
    if (!short) { stop(); short = true; timer = setTimeout(() => exhausted(quota), switchMs); }
  };
  const stream = (logs = false) => {
    const self = {};
    let partial = "";
    return {
      observe(chunk: string) {
        const lines = (partial + chunk).split(/\r\n|\r|\n/);
        partial = lines.pop() ?? "";
        for (const line of lines) complete(line, self, true, logs);
        if ((lines.length ? partial : chunk).trim()) { movedSinceQuota.add(self); progress(); }
      },
      end() { if (quotaLine(partial, waiting !== undefined, switchMs !== undefined)) complete(partial, self, false, logs); partial = ""; },
    };
  };
  return { stream, waiting: () => waiting, stop };
}
