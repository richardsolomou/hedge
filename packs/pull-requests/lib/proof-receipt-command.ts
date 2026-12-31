import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stringSetting } from "../../base/lib/settings.ts";
import { covers } from "./decision-ledger.ts";
import { decisionLedger } from "./decision-store.ts";
import { readPullRequest, type PullRequest } from "./pr-ci.ts";
import { receiptOf, prDirectory, readDecisions, readJson, recordReceipt, reviewRecords, writeJson, type ProofIdentity } from "./proof.ts";
import { displayEntry, readDisplay, readNotChecked, recordNotChecked } from "./proof-display.ts";
import { receiptSummary, type GateContext } from "./proof-gate.ts";
import { readPlan } from "./proof-panel.ts";
import { checkPlacement, GuardRefusal, keepBody, placeReceipt, receiptHash, renderSection, screenshotFiles, withLink, type ReceiptReview } from "./proof-receipt.ts";
import { fitPage, gatherPage, PageTooLarge, renderPage } from "./proof-receipt-page.ts";
import { handlerPublisher, type Published, type PublishRequest } from "./proof-receipt-publisher.ts";
import { reviewDisplay } from "./proof-review-display.ts";
import { publishLedger } from "./proof-artifacts.ts";
import { ledgerRoot } from "./proof-store.ts";
import { mergeCardBlock, mergeCardLine, readQuotaFallback, readTimeline } from "./proof-merge-card.ts";

export type ReceiptContext = GateContext & { print: (text: string) => void };

const short = (commit: string) => commit.slice(0, 7);
const publishedPath = (home: string, head: ProofIdentity) => join(prDirectory(home, head), displayEntry, "published-receipt.json");

async function storedArtifact(home: string, head: ProofIdentity) {
  const stored = await readJson<{ url?: unknown; id?: unknown } | undefined>(publishedPath(home, head), undefined);
  return typeof stored?.id === "string" && typeof stored.url === "string" ? { id: stored.id, url: stored.url } : undefined;
}

function readBody(head: ProofIdentity, context: ReceiptContext) {
  const pull = readPullRequest(head, context.run);
  if (!pull.body.trim()) throw new Error(`The body of ${head.repository}#${head.pr} read empty. hedge never writes over a body it could not read: retry, or add text to the body first`);
  return pull;
}

async function writeBody(head: ProofIdentity, body: string, context: ReceiptContext) {
  const directory = await mkdtemp(join(tmpdir(), "hedge-receipt-"));
  try {
    const input = join(directory, "body.json");
    await writeFile(input, JSON.stringify({ body }), { mode: 0o600 });
    const result = context.run(["gh", "api", `repos/${head.repository}/pulls/${head.pr}`, "--method", "PATCH", "--input", input]);
    if (result.code !== 0) throw new Error(`GitHub refused the body write of ${head.repository}#${head.pr} (${result.stderr.trim().split("\n")[0] || `exit ${result.code}`}). Run the receipt again`);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

async function receiptReviews(head: ProofIdentity, home: string): Promise<ReceiptReview[]> {
  return Promise.all(reviewDisplay(await reviewRecords(home, head)).map(async (review) => {
    const plan = await readPlan(review.directory);
    return plan?.lenses.length ? { ...review, lenses: plan.lenses } : review;
  }));
}

export async function runReceipt(head: ProofIdentity, items: string[] | undefined, context: ReceiptContext, flags: Set<string>) {
  const { home, env, print } = context;
  const first: PullRequest = readBody(head, context);
  if (first.head !== head.commit) throw new Error(`${short(head.commit)} is not the PR's head on GitHub (${short(first.head) || "none"}); push it, then run the receipt again`);
  const ledger = decisionLedger(home, env);
  const decisions = await readDecisions(ledger);
  if (!Array.isArray(decisions)) { print(`receipt: the decision ledger cannot be read (${decisions.unreachable}); nothing written`); return 3; }
  const heading = stringSetting("pull-requests.receiptHeading", env);
  checkPlacement(first.body, heading);
  const { summary, gated } = await receiptSummary(head, first, ledger, context);
  const passed = gated && summary.code === 0;
  if (first.state === "merged" && !passed) {
    const at = `--repo ${head.repository} --pr ${head.pr} --commit ${head.commit}`;
    print(`receipt: ${head.repository}#${head.pr} is merged and no landed gate passed at ${short(head.commit)} in this machine's proof store, so hedge wrote nothing and the PR body keeps the receipt it has. To read the proof, run hedge proof path ${at}: it only prints the directory of the evidence. To refresh the receipt, run hedge proof gate --landed ${at} on the machine that holds the proof until it passes, then the receipt again`);
    return 2;
  }
  const display = await readDisplay(home, head);
  const notChecked = items ?? await readNotChecked(home, head);
  const covered = decisions.filter((decision) => covers(decision, head));
  const reviews = await receiptReviews(head, home);
  const timeline = readTimeline(head, first, context.run);
  const switched = passed ? await readQuotaFallback(home, head, summary.judge.model) : undefined;
  const card = passed ? mergeCardBlock({ summary, body: first.body, fallback: switched }) : undefined;
  const done = (line: string) => {
    if (passed) print(mergeCardLine({ ref: head, summary, body: first.body, timeline, fallback: switched }, context.now?.() ?? new Date()));
    print(line);
    return 0;
  };
  let rendered: ReturnType<typeof renderSection>;
  try {
    rendered = renderSection({ summary, gated, display, notChecked, reviews, screenshots: await screenshotFiles(summary), ...card ? { card } : {} });
  } catch (error) { if (error instanceof GuardRefusal) { print(error.message); return 2; } throw error; }
  for (const warning of rendered.warnings) print(warning);
  const check = (body: string) => {
    const current = readBody(head, context);
    if (current.head !== first.head || current.baseSha !== first.baseSha || current.base !== first.base || current.state !== first.state) {
      throw new Error("The PR revision or merge state changed. Run the receipt again");
    }
    if (current.body !== body) throw new Error(body === first.body ? "The PR body changed while hedge built the receipt. Run the receipt again" : "The PR body reads back different from the one hedge wrote. Check the body by hand, then run the receipt again");
  };
  const update = async (intended: string) => {
    check(first.body);
    if (intended === first.body) return false;
    await writeBody(head, intended, context);
    check(intended);
    return true;
  };
  const directory = join(prDirectory(home, head), displayEntry);
  const githubChoice = join(ledgerRoot(home), head.repository.toLowerCase(), "receipts", `${head.pr}.json`);
  const selected = await readJson<{ walkthrough?: boolean; bodyOnly?: boolean } | undefined>(githubChoice, undefined);
  if (flags.size || selected) {
    const walkthrough = flags.has("--walkthrough") || selected?.walkthrough === true;
    const hash = receiptHash(rendered.section, "");
    const place = (section: string) => keepBody(first.body, placeReceipt(first.body, { head: head.commit, hash, section }, heading));
    const body = place(rendered.section);
    const bodyOnly = flags.has("--body-only") || !flags.size && selected?.bodyOnly;
    if (flags.size) await writeJson(githubChoice, bodyOnly ? { bodyOnly } : { walkthrough });
    if (items) await recordNotChecked(home, head, items);
    if (bodyOnly) {
      const changed = await update(body);
      await recordReceipt(home, head, `https://github.com/${head.repository}/pull/${head.pr}`);
      return done(changed ? `receipt written at ${short(head.commit)}` : "receipt current");
    }
    await mkdir(directory, { recursive: true, mode: 0o700 });
    let published;
    try { published = await publishLedger({ head, pull: first, section: rendered.section, summary, gated, reviews, walkthrough, directory }, context, () => check(first.body)); }
    catch (error) { print(`${(error as Error).message}. Retry or use --body-only to skip uploads.`); return 1; }
    const changed = await update(place(`${rendered.section}\n\n${published.links}`));
    await recordReceipt(home, head, published.url);
    return done(changed ? `receipt written at ${short(head.commit)}: ${published.url}` : "receipt current");
  }
  const title = `Proof receipt: ${head.repository}#${head.pr}`;
  const publish = handlerPublisher(env);
  const previous = await storedArtifact(home, head);
  const page = await gatherPage(home, head, { summary, title: first.title, decisions: covered, display, notChecked, reviews });
  let request: PublishRequest | undefined;
  if (publish) {
    try { request = fitPage(page, { repository: head.repository, pr: head.pr, title, ...previous ? { previous } : {} }); }
    catch (error) { if (error instanceof PageTooLarge) { print(error.message); return 1; } throw error; }
  }
  const content = request?.page ?? renderPage(page);
  const hash = receiptHash(rendered.section, content);
  const local = join(prDirectory(home, head), displayEntry, "receipt.md");
  const saveLocal = async () => {
    await mkdir(dirname(local), { recursive: true, mode: 0o700 });
    await writeFile(local, content, { mode: 0o600 });
    print(`receipt page: ${local}`);
  };
  const recordBody = async () => { if (!publish && !await receiptOf(home, head)) await recordReceipt(home, head, `https://github.com/${head.repository}/pull/${head.pr}`); };
  const place = (url: string | undefined) => placeReceipt(first.body, { head: head.commit, hash, section: url ? withLink(rendered.section, url) : rendered.section }, heading);
  if ((!publish || previous) && place(publish && previous?.url) === first.body) {
    if (!publish && await readFile(local, "utf8").catch(() => undefined) !== content) await saveLocal();
    if (items) await recordNotChecked(home, head, items);
    await recordBody();
    return done("receipt current");
  }
  let published: Published | undefined;
  if (publish && request) {
    try { published = await publish(request); }
    catch (error) { print((error as Error).message); return 1; }
    await writeJson(publishedPath(home, head), published);
    await recordReceipt(home, head, published.url);
  } else await saveLocal();
  const intended = keepBody(first.body, place(published?.url));
  await update(intended);
  if (items) await recordNotChecked(home, head, items);
  await recordBody();
  return done(`receipt written at ${short(head.commit)}${published ? `: ${published.url}` : ""}`);
}
