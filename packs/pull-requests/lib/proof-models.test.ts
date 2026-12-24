import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelRow } from "../../base/lib/models.ts";
import { askModel, askModelOrClaude, isQuotaExhausted, quotaFallbackMark, sameFamilyRow, switchLimits, type Role } from "./proof-models.ts";
import { independenceOf } from "./proof-review.ts";

const row: ModelRow = { role: "review", work: "Review", provider: "claude", model: "review-model", effort: "high" };

test("a row of a T3 provider that has no CLI here fails with a cause that names the row", async () => {
  const neon = { ...row, provider: "antigravity", model: "gemini-4-neon" };
  expect(await askModel("reviewer", neon, { prompt: "Review it", cwd: tmpdir() }, { PATH: process.env.PATH }, 10_000)).toEqual({
    ok: false, cause: "hedge proof runs its models with the claude or codex CLI, and the review row names provider antigravity. Give that row a Claude or Codex model.", model: "gemini-4-neon",
  });
});

test.each<[Role, string]>([["judge", "HEDGE_PROOF_JUDGE"], ["reviewer", "HEDGE_PROOF_REVIEWER"]])(
  "a %s session starts without the lane's T3 thread id, and the lane keeps it",
  async (role, command) => {
    const env = { PATH: process.env.PATH, T3CODE_THREAD_ID: "mcp:lane", [command]: 'cat >/dev/null; echo "thread=${T3CODE_THREAD_ID:-none}"' };
    expect(await askModel(role, row, { prompt: "Judge it", cwd: tmpdir() }, env, 10_000)).toMatchObject({ ok: true, text: "thread=none" });
    expect(env.T3CODE_THREAD_ID).toBe("mcp:lane");
  },
);

test("a lean Claude judge gets the key helper of the user's settings, and none when the settings have none", async () => {
  const root = mkdtempSync(join(tmpdir(), "hedge-judge-key-"));
  try {
    const home = join(root, "home");
    const bin = join(root, "bin");
    mkdirSync(join(home, ".claude"), { recursive: true });
    mkdirSync(bin);
    writeFileSync(join(bin, "claude"), `#!/usr/bin/env bun
await Bun.stdin.text();
const argv = process.argv.slice(2);
const at = argv.indexOf("--settings");
const settings = at < 0 ? null : JSON.parse(argv[at + 1]!);
console.log(JSON.stringify({ type: "result", is_error: false, result: JSON.stringify({ settings, model: argv[argv.indexOf("--model") + 1], base: process.env.ANTHROPIC_BASE_URL }) }));
`, { mode: 0o755 });
    const env = { HOME: home, PATH: `${bin}:${process.env.PATH}` };
    const seen = async () => {
      const answer = await askModel("judge", row, { prompt: "Reply with the single word ok.", cwd: root }, env, 10_000);
      if (!answer.ok) throw new Error(answer.cause);
      return JSON.parse(answer.text) as { settings: Record<string, unknown> | null; model: string; base?: string };
    };
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ apiKeyHelper: "fake-proxy-key-helper", env: { ANTHROPIC_BASE_URL: "https://hub.example" } }));
    expect(await seen()).toEqual({ settings: { apiKeyHelper: "fake-proxy-key-helper" }, model: "review-model", base: "https://hub.example" });
    const replaced = await askModel("judge", row, { prompt: "Judge it", cwd: root }, { ...env, HEDGE_PROOF_JUDGE: 'cat >/dev/null; echo "judge-override:$*"' }, 10_000);
    expect(replaced).toMatchObject({ ok: true, text: "judge-override:" });
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://hub.example" } }));
    expect(await seen()).toEqual({ settings: null, model: "review-model", base: "https://hub.example" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each<[Role, string]>([["reviewer", "danger-full-access"], ["judge", "danger-full-access"]])(
  "a Codex %s runs with the %s sandbox",
  async (role, sandbox) => {
    const root = mkdtempSync(join(tmpdir(), "hedge-codex-sandbox-"));
    try {
      writeFileSync(join(root, "codex"), `#!/usr/bin/env bun
await Bun.stdin.text();
const argv = process.argv.slice(2);
await Bun.write(argv[argv.indexOf("-o") + 1]!, argv[argv.indexOf("-s") + 1]!);
`, { mode: 0o755 });
      const codex: ModelRow = { ...row, provider: "codex" };
      const answer = await askModel(role, codex, { prompt: "Review it", cwd: root }, { HOME: root, PATH: `${root}:${process.env.PATH}` }, 10_000);
      expect(answer).toMatchObject({ ok: true, text: sandbox });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("a Codex reviewer that spent its retries on a 429 and then waits stops as quota exhausted, not at the time limit", async () => {
  const root = mkdtempSync(join(tmpdir(), "hedge-codex-cooldown-"));
  try {
    writeFileSync(join(root, "codex"), `#!/bin/sh
cat >/dev/null
printf '%s\\n' '{"type":"thread.started","thread_id":"thread-1"}' '{"type":"turn.started"}' '{"type":"error","message":"Reconnecting... 1/5 (exceeded retry limit, last status: 429 Too Many Requests)"}'
exec tail -f /dev/null
`, { mode: 0o755 });
    const codex: ModelRow = { ...row, provider: "codex" };
    const env = { HOME: root, PATH: `${root}:${process.env.PATH}`, HEDGE_PROOF_QUOTA_GRACE_MS: "0" };
    expect(await askModel("reviewer", codex, { prompt: "Review it", cwd: root }, env, 2_000)).toEqual({
      ok: false, model: "review-model", cause: 'quota exhausted: no progress after "Reconnecting... 1/5 (exceeded retry limit, last status: 429 Too Many Requests)"',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a GPT review lens takes the Codex reviewer row, not a row of another T3 provider listed first", () => {
  const antigravity: ModelRow = { role: "review", work: "Review", provider: "antigravity", model: "gemini-4-neon", effort: "high" };
  const codex: ModelRow = { role: "review-codex", work: "Review Claude's code", provider: "codex", model: "gpt-6.2", effort: "high" };
  expect(sameFamilyRow("gpt", { HEDGE_MODELS: JSON.stringify([antigravity, codex]) })).toEqual(codex);
});

test("sameFamilyRow prefers an optional fresh-eyes row matching the author's family", () => {
  const review: ModelRow = { role: "review", work: "Review Claude's code", provider: "codex", model: "gpt-6.1-sol", effort: "high" };
  const reviewCodex: ModelRow = { role: "review-codex", work: "Review GPT's code", provider: "claude", model: "claude-opus-5-5", effort: "high" };
  const freshCodex: ModelRow = { role: "fresh-eyes", work: "Fresh eyes", provider: "codex", model: "gpt-6.3-astra", effort: "high" };
  const freshNonCli: ModelRow = { role: "fresh-eyes", work: "Fresh eyes", provider: "antigravity", model: "gemini-4-neon", effort: "high" };
  const env = { HEDGE_MODELS: JSON.stringify([review, reviewCodex, freshCodex]) };
  expect(sameFamilyRow("gpt", env)).toEqual(freshCodex);
  expect(sameFamilyRow("claude", env)).toEqual(reviewCodex);
  expect(sameFamilyRow("gpt", { HEDGE_MODELS: JSON.stringify([review, reviewCodex, freshNonCli]) })).toEqual(review);
});

const codexRow: ModelRow = { role: "review", work: "Review Claude's code", provider: "codex", model: "codex-model", effort: "high" };
const claudeRow: ModelRow = { role: "review-codex", work: "Review Codex's code", provider: "claude", model: "claude-model", effort: "high" };
const usageLimit = "You've hit your usage limit. Upgrade to Pro or try again later.";

async function withFakeClis(check: (root: string, env: Record<string, string | undefined>, calls: () => string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "hedge-quota-fallback-"));
  try {
    writeFileSync(join(root, "codex"), `#!/bin/sh
echo codex >> "${root}/calls"
cat >/dev/null
printf '{"type":"error","message":"%s"}\\n' "$FAKE_CODEX_ERROR"
exit 1
`, { mode: 0o755 });
    writeFileSync(join(root, "claude"), `#!/bin/sh
echo claude >> "${root}/calls"
cat > "${root}/claude-prompt"
[ -z "$FAKE_CLAUDE_ERROR" ] || { echo "$FAKE_CLAUDE_ERROR" >&2; exit 1; }
echo "claude answer"
`, { mode: 0o755 });
    const env = {
      HOME: root, PATH: `${root}:${process.env.PATH}`, HEDGE_MODELS: JSON.stringify([codexRow, claudeRow]), HEDGE_SETTINGS: JSON.stringify({ "pull-requests.quotaFallback": "on" }),
      HEDGE_PROOF_RETRY_DELAY_MS: "0", HEDGE_PROOF_QUOTA_GRACE_MS: "0", FAKE_CODEX_ERROR: usageLimit,
    };
    await check(root, env, () => { try { return readFileSync(join(root, "calls"), "utf8"); } catch { return ""; } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test.each<[Role, string]>([["reviewer", usageLimit], ["judge", usageLimit], ["reviewer", "exceeded retry limit, last status: 429 Too Many Requests"], ["judge", "stream error: 429 Too Many Requests"], ["reviewer", "usage_limit_reached"], ["judge", "error: usage_limit_reached"]])(
  "with pull-requests.quotaFallback on, a Codex %s that fails on spent quota (%s) runs once on Claude at once, and the answer names Claude and the Codex model",
  async (role, error) => withFakeClis(async (root, env, calls) => {
    expect(await askModelOrClaude(role, codexRow, { prompt: "Review it", cwd: root }, { ...env, FAKE_CODEX_ERROR: error }, 10_000)).toEqual({
      ok: true, text: "claude answer", model: `claude-model (${quotaFallbackMark} codex-model)`,
    });
    expect(calls()).toBe("codex\nclaude\n");
  }),
);

test("a Codex reviewer stalled on quota switches to Claude too", async () => withFakeClis(async (root, env, calls) => {
  writeFileSync(join(root, "codex"), `#!/bin/sh
echo codex >> "${root}/calls"
cat >/dev/null
printf '%s\\n' '{"type":"error","message":"Reconnecting... 1/5 (exceeded retry limit, last status: 429 Too Many Requests)"}'
exec tail -f /dev/null
`, { mode: 0o755 });
  expect(await askModelOrClaude("reviewer", codexRow, { prompt: "Review it", cwd: root }, env, 5_000)).toMatchObject({ ok: true, model: `claude-model (${quotaFallbackMark} codex-model)` });
  expect(calls()).toBe("codex\nclaude\n");
}));

test.each<[string, Record<string, string | undefined>]>([
  ["off", { HEDGE_SETTINGS: JSON.stringify({ "pull-requests.quotaFallback": "off" }) }],
  ["not declared", { HEDGE_SETTINGS: JSON.stringify({}) }],
  ["unreadable outside hedge", { HEDGE_SETTINGS: undefined }],
])("with pull-requests.quotaFallback %s, a Codex quota failure fails exactly as askModel does, with its retry and without Claude", async (_, setting) => withFakeClis(async (root, env, calls) => {
  const plain = await askModel("reviewer", codexRow, { prompt: "Review it", cwd: root }, { ...env, ...setting }, 10_000);
  expect(plain).toEqual({ ok: false, model: "codex-model", cause: `exit 1: ${usageLimit} (after a retry)` });
  expect(await askModelOrClaude("reviewer", codexRow, { prompt: "Review it", cwd: root }, { ...env, ...setting }, 10_000)).toEqual(plain);
  expect(calls()).toBe("codex\n".repeat(4));
}));

test.each(["Segmentation fault at proof.ts line 429", "stream disconnected before completion", "Not logged in"])(
  "a Codex failure that is no quota error (%s) keeps today's retry and never reaches Claude",
  async (error) => withFakeClis(async (root, env, calls) => {
    expect(await askModelOrClaude("judge", codexRow, { prompt: "Judge it", cwd: root }, { ...env, FAKE_CODEX_ERROR: error }, 10_000)).toEqual({ ok: false, model: "codex-model", cause: `exit 1: ${error} (after a retry)` });
    expect(calls()).toBe("codex\ncodex\n");
  }),
);

test.each<[string, Role, Record<string, string>, boolean]>([
  ["a reviewer command", "reviewer", { HEDGE_PROOF_REVIEWER: `cat >/dev/null; echo "${usageLimit}" >&2; exit 1` }, false],
  ["a judge command", "judge", { HEDGE_PROOF_JUDGE: `cat >/dev/null; echo "${usageLimit}" >&2; exit 1` }, false],
  ["an unpinned reviewer model", "reviewer", { HEDGE_PROOF_REVIEWER_MODEL: "override-model" }, false],
  ["an unpinned judge model", "judge", { HEDGE_PROOF_JUDGE_MODEL: "override-model" }, false],
])("an explicit override, %s, keeps the call off Claude", async (_, role, override) => withFakeClis(async (root, env, calls) => {
  const answer = await askModelOrClaude(role, codexRow, { prompt: "Review it", cwd: root }, { ...env, ...override }, 10_000);
  expect(answer).toMatchObject({ ok: false, cause: expect.stringContaining(usageLimit) });
  expect(calls()).not.toContain("claude");
}));

test("a pinned row ignores the _MODEL override, so its quota failure still switches", async () => withFakeClis(async (root, env, calls) => {
  expect(await askModelOrClaude("reviewer", codexRow, { prompt: "Review it", cwd: root }, { ...env, HEDGE_PROOF_REVIEWER_MODEL: "override-model" }, 10_000, true)).toMatchObject({ ok: true, model: `claude-model (${quotaFallbackMark} codex-model)` });
  expect(calls()).toBe("codex\nclaude\n");
}));

test("Claude failing after the switch fails the call plainly, not as spent quota, and names both models", async () => withFakeClis(async (root, env, calls) => {
  const answer = await askModelOrClaude("judge", codexRow, { prompt: "Judge it", cwd: root }, { ...env, FAKE_CLAUDE_ERROR: "rate_limit_error: slow down" }, 10_000);
  expect(answer).toEqual({ ok: false, model: `claude-model (${quotaFallbackMark} codex-model)`, cause: "Claude failed after the Codex quota stop: exit 1: rate_limit_error: slow down (after a retry)" });
  expect(isQuotaExhausted(answer.ok ? undefined : answer.cause)).toBe(false);
  expect(calls()).toBe("codex\nclaude\nclaude\n");
}));

test("with no Claude review row, the quota failure stays and says so", async () => withFakeClis(async (root, env, calls) => {
  expect(await askModelOrClaude("reviewer", codexRow, { prompt: "Review it", cwd: root }, { ...env, HEDGE_MODELS: JSON.stringify([codexRow, { ...claudeRow, role: "lookup" }]) }, 10_000)).toEqual({
    ok: false, model: "codex-model", cause: `exit 1: ${usageLimit}; the model table has no Claude review row to switch to`,
  });
  expect(calls()).toBe("codex\n");
}));

test("a Claude row that hits its own quota never switches: only Codex rows do", async () => withFakeClis(async (root, env, calls) => {
  const answer = await askModelOrClaude("reviewer", claudeRow, { prompt: "Review it", cwd: root }, { ...env, FAKE_CLAUDE_ERROR: usageLimit }, 10_000);
  expect(answer).toEqual({ ok: false, model: "claude-model", cause: `exit 1: ${usageLimit} (after a retry)` });
  expect(calls()).toBe("claude\nclaude\n");
}));

function codexPrinting(root: string, stdout: string[], stderr: string[], then = "exit 1") {
  const lines = (list: string[], to = "") => list.map((line) => `printf '%s\\n' '${line}'${to}`).join("\n");
  writeFileSync(join(root, "codex"), `#!/bin/sh
echo codex >> "${root}/calls"
cat >/dev/null
${lines(stdout)}
${lines(stderr, " >&2")}
${then}
`, { mode: 0o755 });
}

test.each<[string, string[], string[]]>([
  ["a usage-limit warning, then an invalid option", [], ["warning: you are close to your usage limit", "error: unexpected argument --frobnicate found"]],
  ["a warning event, then a dropped stream", ['{"type":"warning","message":"You have used 90% of your usage limit"}', '{"type":"error","message":"stream disconnected before completion: error decoding response body"}'], []],
  ["a tool log line that says too many requests, then Not logged in", [], ["tool curl: 429 Too Many Requests from example.test", "Not logged in"]],
])("only the final error line counts: %s keeps the retry and never reaches Claude", async (_, stdout, stderr) => withFakeClis(async (root, env, calls) => {
  codexPrinting(root, stdout, stderr);
  const answer = await askModelOrClaude("reviewer", codexRow, { prompt: "Review it", cwd: root }, env, 10_000);
  expect(answer).toMatchObject({ ok: false, model: "codex-model", cause: expect.stringMatching(/\(after a retry\)$/) });
  expect(answer).not.toHaveProperty("stop");
  expect(calls()).toBe("codex\ncodex\n");
}));

const hang = "exec tail -f /dev/null";
const reconnect429 = "ERROR: Reconnecting... 1/5 (unexpected status 429 Too Many Requests)";

test.each<[string, string[]]>([
  ["one reconnect line that names a 429", [reconnect429]],
  ["one reconnect line with usage_limit_reached", ["ERROR: Reconnecting... 1/5 (usage_limit_reached)"]],
  ["one reconnect line with model_cooldown", ["ERROR: Reconnecting... 1/5 (model_cooldown)"]],
  ["two quota reconnect lines with a log line between", [reconnect429, "INFO codex_core: retrying the turn", "ERROR: Reconnecting... 2/5 (unexpected status 429 Too Many Requests)"]],
])("a Codex call that hangs after %s switches to Claude as quota, long before its limit", async (_, stderr) => withFakeClis(async (root, env, calls) => {
  codexPrinting(root, [], stderr, hang);
  const started = Date.now();
  expect(await askModelOrClaude("judge", codexRow, { prompt: "Judge it", cwd: root }, { ...env, HEDGE_PROOF_QUOTA_GRACE_MS: "50" }, 3_000)).toMatchObject({ ok: true, model: `claude-model (${quotaFallbackMark} codex-model)` });
  expect(Date.now() - started).toBeLessThan(2_500);
  expect(calls()).toBe("codex\nclaude\n");
}));

test("a Codex call whose limit ends while a quota line waits counts as quota and switches", async () => withFakeClis(async (root, env, calls) => {
  codexPrinting(root, [], [reconnect429], hang);
  expect(await askModelOrClaude("reviewer", codexRow, { prompt: "Review it", cwd: root }, { ...env, HEDGE_PROOF_QUOTA_GRACE_MS: "60000" }, 1_000)).toMatchObject({ ok: true, model: `claude-model (${quotaFallbackMark} codex-model)` });
  expect(calls()).toBe("codex\nclaude\n");
}));

test("a bare reconnect line and silence switches as stalled while reconnecting, not as quota, and names that in the model and in a Claude failure", async () => withFakeClis(async (root, env, calls) => {
  codexPrinting(root, [], ["ERROR: Reconnecting... 1/5"], hang);
  const quick = { ...env, HEDGE_PROOF_RECONNECT_STALL_MS: "50" };
  expect(await askModelOrClaude("reviewer", codexRow, { prompt: "Review it", cwd: root }, quick, 3_000)).toMatchObject({ ok: true, model: "claude-model (after Codex stalled while reconnecting on codex-model)" });
  expect(calls()).toBe("codex\nclaude\n");
  const failed = await askModelOrClaude("reviewer", codexRow, { prompt: "Review it", cwd: root }, { ...quick, FAKE_CLAUDE_ERROR: "boom" }, 3_000);
  expect(failed).toEqual({ ok: false, model: "claude-model (after Codex stalled while reconnecting on codex-model)", cause: "Claude failed after Codex stalled while reconnecting: exit 1: boom (after a retry)" });
  expect(isQuotaExhausted(failed.ok ? undefined : failed.cause)).toBe(false);
}));

test("a call that can switch waits at most 15 s after a quota line and 2 min after a bare reconnect line", () => {
  expect(switchLimits({})).toEqual({ quotaMs: 15_000, reconnectMs: 120_000 });
  expect(switchLimits({ HEDGE_PROOF_QUOTA_GRACE_MS: "5000", HEDGE_PROOF_RECONNECT_STALL_MS: "50" })).toEqual({ quotaMs: 5_000, reconnectMs: 50 });
  expect(switchLimits({ HEDGE_PROOF_QUOTA_GRACE_MS: "600000", HEDGE_PROOF_RECONNECT_STALL_MS: "soon" })).toEqual({ quotaMs: 15_000, reconnectMs: 120_000 });
});

test.each<["claude" | "gpt", string]>([["claude", independenceOf(false)], ["gpt", independenceOf(true)]])(
  "with a %s author, the Claude stand-in is told its family truthfully",
  async (author, wording) => withFakeClis(async (root, env) => {
    const prompt = `You review a pull request as an independent reviewer ${independenceOf(true)}. Work read-only.`;
    expect(await askModelOrClaude("reviewer", codexRow, { prompt, cwd: root }, env, 10_000, false, author)).toMatchObject({ ok: true });
    expect(readFileSync(join(root, "claude-prompt"), "utf8")).toContain(`independent reviewer ${wording}. Work read-only.`);
  }),
);
