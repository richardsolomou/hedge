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

const switching = { quotaMs: 15_000, reconnectMs: 120_000 };

function switchingWatch(timings = switching) {
  const stalls: string[] = [];
  const watch = quotaWatch(5 * 60_000, (line, kind) => stalls.push(`${kind}: ${line}`), timings);
  return { watch, stalls, stdout: watch.stream(), stderr: watch.stream() };
}

function withFakeTimers(check: () => void) {
  jest.useFakeTimers();
  try { check(); } finally { jest.useRealTimers(); }
}

test.each([
  "Reconnecting... 1/5 (unexpected status 429 Too Many Requests)",
  "ERROR: Reconnecting... 1/5 (unexpected status 429: usage_limit_reached)",
  "ERROR: Reconnecting... 1/5 (usage_limit_reached)",
  "ERROR: Reconnecting... 1/5 (model_cooldown)",
])("a call that can switch stalls on quota 15 s after one quota line and silence (%s)", (line) => withFakeTimers(() => {
  const { watch, stalls, stderr } = switchingWatch();
  stderr.observe(`${line}\n`);
  jest.advanceTimersByTime(14_999);
  expect(stalls).toEqual([]);
  jest.advanceTimersByTime(1);
  expect(stalls).toEqual([`quota: ${line}`]);
  expect(watch.quotaPending()).toBe(true);
}));

test("without the switch, one quota line and silence still waits as before, and a bare usage_limit_reached is no quota line", () => withFakeTimers(() => {
  const stalls: string[] = [];
  const watch = quotaWatch(5 * 60_000, (line) => stalls.push(line));
  watch.stream().observe("Reconnecting... 1/5 (unexpected status 429 Too Many Requests)\n");
  jest.advanceTimersByTime(20 * 60_000);
  expect(stalls).toEqual([]);
  expect(watch.quotaPending()).toBe(false);
  expect(quotaLine("ERROR: Reconnecting... 1/5 (usage_limit_reached)")).toBeUndefined();
  expect(quotaLine("ERROR: Reconnecting... 1/5 (usage_limit_reached)", false, true)).toBeDefined();
}));

test("the switch timer starts on the first quota line: a second quota line does not restart it", () => withFakeTimers(() => {
  const { stalls, stderr } = switchingWatch();
  stderr.observe("Reconnecting... 1/5 (unexpected status 429 Too Many Requests)\n");
  jest.advanceTimersByTime(10_000);
  stderr.observe("Reconnecting... 2/5 (unexpected status 429 Too Many Requests)\n");
  jest.advanceTimersByTime(5_000);
  expect(stalls).toEqual(["quota: Reconnecting... 1/5 (unexpected status 429 Too Many Requests)"]);
}));

test("two quota lines with a log line between them still stall a call that can switch", () => withFakeTimers(() => {
  const { stalls, stdout, stderr } = switchingWatch();
  stderr.observe("Reconnecting... 1/5 (unexpected status 429 Too Many Requests)\n");
  stdout.observe("thinking\n");
  stderr.observe("Reconnecting... 2/5 (unexpected status 429 Too Many Requests)\n");
  jest.advanceTimersByTime(15_000);
  expect(stalls).toEqual(["quota: Reconnecting... 2/5 (unexpected status 429 Too Many Requests)"]);
}));

test("spent retries stall a call that can switch at once, with no grace", () => withFakeTimers(() => {
  const { stalls, stderr } = switchingWatch();
  stderr.observe("ERROR: exceeded retry limit, last status: 429 Too Many Requests\n");
  jest.advanceTimersByTime(0);
  expect(stalls).toEqual(["quota: ERROR: exceeded retry limit, last status: 429 Too Many Requests"]);
}));

test("a bare reconnect line stalls a call that can switch after 2 quiet minutes as a reconnect stall, not quota, and output cancels it", () => withFakeTimers(() => {
  const { watch, stalls, stdout, stderr } = switchingWatch();
  stderr.observe("ERROR: Reconnecting... 1/5\n");
  jest.advanceTimersByTime(60_000);
  stdout.observe("reading the diff\n");
  jest.advanceTimersByTime(120_000);
  expect(stalls).toEqual([]);
  stderr.observe("ERROR: Reconnecting... 2/5\n");
  jest.advanceTimersByTime(119_999);
  expect(stalls).toEqual([]);
  expect(watch.quotaPending()).toBe(false);
  jest.advanceTimersByTime(1);
  expect(stalls).toEqual(["reconnect: ERROR: Reconnecting... 2/5"]);
}));

test("without the switch, a bare reconnect line never stalls", () => withFakeTimers(() => {
  const stalls: string[] = [];
  const watch = quotaWatch(0, (line) => stalls.push(line));
  watch.stream().observe("ERROR: Reconnecting... 1/5\n");
  jest.advanceTimersByTime(20 * 60_000);
  expect(stalls).toEqual([]);
}));
