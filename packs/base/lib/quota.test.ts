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

const lone = 5 * 60_000;

function switchingWatch() {
  const stalls: string[] = [];
  const watch = quotaWatch(lone, (line) => stalls.push(line), 15_000);
  return { watch, stalls, stdout: watch.stream(), stderr: watch.stream() };
}

function withFakeTimers(check: () => void) {
  jest.useFakeTimers();
  try { check(); } finally { jest.useRealTimers(); }
}

test.each([
  "Reconnecting... 1/5 (unexpected status 429 Too Many Requests)",
  "ERROR: Reconnecting... 1/5 (usage_limit_reached)",
  "ERROR: Reconnecting... 1/5 (model_cooldown)",
])("a call that can switch keeps running past 15 s after one quota line, since Codex may think in silence, and stops after the 5 minute grace (%s)", (line) => withFakeTimers(() => {
  const { stalls, stderr } = switchingWatch();
  stderr.observe(`${line}\n`);
  jest.advanceTimersByTime(lone - 1);
  expect(stalls).toEqual([]);
  jest.advanceTimersByTime(1);
  expect(stalls).toEqual([line]);
}));

test("a second quota line stops a call that can switch 15 s later, also with a log line between them", () => withFakeTimers(() => {
  const { stalls, stdout, stderr } = switchingWatch();
  stderr.observe("Reconnecting... 1/5 (unexpected status 429 Too Many Requests)\n");
  stdout.observe("thinking\n");
  jest.advanceTimersByTime(60_000);
  stderr.observe("Reconnecting... 2/5 (unexpected status 429 Too Many Requests)\n");
  jest.advanceTimersByTime(14_999);
  expect(stalls).toEqual([]);
  jest.advanceTimersByTime(1);
  expect(stalls).toEqual(["Reconnecting... 2/5 (unexpected status 429 Too Many Requests)"]);
}));

test("spent retries stop a call that can switch within 15 s", () => withFakeTimers(() => {
  const { stalls, stderr } = switchingWatch();
  stderr.observe("ERROR: exceeded retry limit, last status: 429 Too Many Requests\n");
  jest.advanceTimersByTime(15_000);
  expect(stalls).toEqual(["ERROR: exceeded retry limit, last status: 429 Too Many Requests"]);
}));

test("a bare reconnect line never stops a call, whether it can switch or not, and usage_limit_reached is a quota line only for a call that can switch", () => withFakeTimers(() => {
  const { stalls, stderr } = switchingWatch();
  stderr.observe("ERROR: Reconnecting... 1/5\n");
  jest.advanceTimersByTime(20 * 60_000);
  expect(stalls).toEqual([]);
  expect(quotaLine("ERROR: Reconnecting... 1/5 (usage_limit_reached)")).toBeUndefined();
  expect(quotaLine("ERROR: Reconnecting... 1/5 (usage_limit_reached)", false, true)).toBeDefined();
}));
