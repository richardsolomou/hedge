import { expect, jest, test } from "bun:test";
import { quotaLine, quotaWatch } from "./quota.ts";

const quota = "API Error: 429 Too Many Requests\n";
const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

function watching() {
  const stalls: string[] = [];
  const watch = quotaWatch(0, (line) => stalls.push(line));
  return { watch, stalls, stdout: watch.stream(), stderr: watch.stream() };
}

test("a stream that closes on an unfinished line does not count it as new progress after quota lines", async () => {
  const { watch, stalls, stdout, stderr } = watching();
  stdout.observe("reviewing file ");
  stderr.observe(quota + quota);
  stdout.end();
  await nextTick();
  expect(stalls).toEqual(["API Error: 429 Too Many Requests"]);
  expect(watch.waiting()).toBe("API Error: 429 Too Many Requests");
});

test("an unfinished line on another stream between two quota lines breaks the streak", async () => {
  const { watch, stalls, stdout, stderr } = watching();
  stderr.observe(quota);
  stdout.observe("reviewing file ");
  stderr.observe(quota);
  await nextTick();
  expect(stalls).toEqual([]);
  stderr.observe(quota);
  await nextTick();
  expect(stalls).toEqual(["API Error: 429 Too Many Requests"]);
  watch.stop();
});

test("a reconnect line is quota only when it names quota or follows a quota line, because Codex reconnects on any dropped stream", async () => {
  expect(quotaLine("ERROR: Reconnecting... 1/5")).toBeUndefined();
  expect(quotaLine("Reconnecting... 5/5 (stream disconnected before completion: unexpected EOF)")).toBeUndefined();
  expect(quotaLine("Reconnecting... 3/5 (stream disconnected before completion: 429 Too Many Requests)")).toBeDefined();
  expect(quotaLine("ERROR: Reconnecting... 2/5", true)).toBe("ERROR: Reconnecting... 2/5");

  const dropped = watching();
  dropped.stderr.observe("ERROR: Reconnecting... 1/5\nERROR: Reconnecting... 2/5\n");
  await nextTick();
  expect(dropped.stalls).toEqual([]);
  expect(dropped.watch.waiting()).toBeUndefined();

  const spent = watching();
  spent.stderr.observe(quota + "ERROR: Reconnecting... 1/5\n");
  await nextTick();
  expect(spent.stalls).toEqual(["ERROR: Reconnecting... 1/5"]);
});

test("one line that says Codex spent its retries on quota starts the grace, and output after it cancels the grace", () => {
  jest.useFakeTimers();
  try {
    const spent = "Reconnecting... 1/5 (exceeded retry limit, last status: 429 Too Many Requests)\n";
    const stalls: string[] = [];
    const waiting = quotaWatch(1_000, (line) => stalls.push(line));
    waiting.stream().observe(spent);
    jest.advanceTimersByTime(1_000);
    expect(stalls).toEqual(["Reconnecting... 1/5 (exceeded retry limit, last status: 429 Too Many Requests)"]);

    const recovered: string[] = [];
    const recovering = quotaWatch(1_000, (line) => recovered.push(line));
    const stdout = recovering.stream();
    stdout.observe(spent);
    jest.advanceTimersByTime(999);
    stdout.observe("reading the diff\n");
    jest.advanceTimersByTime(1_000);
    expect(recovered).toEqual([]);
    expect(recovering.waiting()).toBeUndefined();
  } finally {
    jest.useRealTimers();
  }
});

const grace = 5 * 60_000;
const short = 15_000;
const q = "Reconnecting... 1/5 (unexpected status 429 Too Many Requests)";
const spentRetries = "ERROR: exceeded retry limit, last status: 429 Too Many Requests";
// "item" is model output on stdout, such as a completed item; "log" is a log line on stderr.
type Step = "item" | "log" | string;

// switchMs: the switch timer of a call that can switch, undefined with the setting off. The steps come at once; stops: ms after them, or never.
test.each<[string, number | undefined, Step[], number | "never", number?]>([
  ["a lone quota line waits the grace", short, [q], grace],
  ["two quota lines in a row", short, [q, q], short],
  ["two quota lines with only log lines between", short, [q, "log", "log", q], short],
  ["a quota line after a bare reconnect counts as the second", short, [q, "ERROR: Reconnecting... 2/5"], short],
  ["model output before a lone quota line", short, ["item", q], grace],
  ["model output between two quota lines restarts the count", short, [q, "item", "item", q], grace],
  ["a third quota line with no output since the second", short, [q, "item", q, q], short],
  ["a third quota line after log lines since the second", short, [q, "item", q, "log", q], short],
  ["model output after a lone quota line", short, [q, "item"], "never"],
  ["model output after two quota lines", short, [q, q, "item"], "never"],
  ["a log line after two quota lines, and then silence", short, [q, q, "log"], "never"],
  ["spent retries alone", short, [spentRetries], short],
  ["spent retries after model output", short, ["item", q, "item", spentRetries], short],
  ["spent retries after two quota lines", short, [q, q, spentRetries], short],
  ["model output after spent retries", short, [spentRetries, "item"], "never"],
  ["a bare reconnect line", short, ["ERROR: Reconnecting... 1/5"], "never"],
  ["a grace of 0 stops at the first quota line", 0, [q], 0, 0],
  ["setting off: a lone quota line", undefined, [q], "never"],
  ["setting off: two quota lines in a row", undefined, [q, q], grace],
  ["setting off: two quota lines with a log line between", undefined, [q, "log", q], "never"],
  ["setting off: spent retries", undefined, [spentRetries], grace],
])("the quota watch: %s", (_, switchMs, steps, stops, graceMs = grace) => {
  jest.useFakeTimers();
  try {
    const stalls: string[] = [];
    const watch = quotaWatch(graceMs, (line) => stalls.push(line), switchMs);
    const stdout = watch.stream();
    const stderr = watch.stream(true);
    for (const step of steps) {
      if (step === "item") stdout.observe('{"type":"item.completed"}\n');
      else if (step === "log") stderr.observe("2026-12-24T18:00:00Z INFO codex_core: retrying the turn\n");
      else stderr.observe(`${step}\n`);
    }
    if (stops === "never") {
      jest.advanceTimersByTime(20 * 60_000);
      expect(stalls).toEqual([]);
    } else {
      if (stops > 0) {
        jest.advanceTimersByTime(stops - 1);
        expect(stalls).toEqual([]);
      }
      jest.advanceTimersByTime(stops > 0 ? 1 : 0);
      expect(stalls).toHaveLength(1);
    }
    watch.stop();
  } finally {
    jest.useRealTimers();
  }
});

test("usage_limit_reached is a quota line only for a call that can switch", () => {
  expect(quotaLine("ERROR: Reconnecting... 1/5 (usage_limit_reached)")).toBeUndefined();
  expect(quotaLine("ERROR: Reconnecting... 1/5 (usage_limit_reached)", false, true)).toBeDefined();
});

test("a recovered call that is silent 60 s after its second, unrelated short rate limit keeps running", () => {
  jest.useFakeTimers();
  try {
    const stalls: string[] = [];
    const watch = quotaWatch(grace, (line) => stalls.push(line), short);
    const stdout = watch.stream();
    const stderr = watch.stream(true);
    stderr.observe(`${q}\n`);
    jest.advanceTimersByTime(5_000);
    stdout.observe('{"type":"item.completed"}\n{"type":"item.completed"}\n');
    jest.advanceTimersByTime(10 * 60_000);
    stderr.observe(`${q}\n`);
    jest.advanceTimersByTime(60_000);
    expect(stalls).toEqual([]);
    stderr.observe(`${q}\n`);
    jest.advanceTimersByTime(short);
    expect(stalls).toEqual([q]);
  } finally {
    jest.useRealTimers();
  }
});
