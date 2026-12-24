import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { inflateSync } from "node:zlib";
import type { LoadedPack, PackManifest } from "../src/pack/types.ts";
import { tempDirs } from "../src/testing/git.ts";
import { spawnAsync } from "../src/testing/spawn.ts";
import { packFlows } from "../page/flows.ts";
import { logoMark } from "../page/logo.ts";
import { firstStart, installLine, installPrompt, macLine, promptData, startPrompt, toggleSelected, type PageData, type PromptData } from "../page/model.ts";
import { buildSite, pageData, type SiteFiles } from "./build-page.ts";
import { parseChangelogEntry, type ChangelogEntry, type ChangelogHighlight, type ChangelogScene } from "../page/changelog.ts";
import { withLessons } from "../src/testing/lessons.ts";
import { closePages, isShown, parsePage, readText, textBetween } from "../src/testing/page-dom.ts";
import type { Element, HTMLInputElement } from "happy-dom";

const root = join(import.meta.dir, "..");
const temp = tempDirs();
afterEach(() => temp.cleanup());
afterAll(closePages);

const teamPack = (manifest: Partial<PackManifest> = {}): LoadedPack => ({
  dir: "/team/packs/acme",
  manifest: {
    schema: 1,
    name: "posthog",
    summary: "A team pack.",
    audience: "posthog",
    workflows: [
      { id: "team-devbox", name: "Team devbox", sentence: "Setup makes a team devbox.", needs: ["posthog-org"], default: true, settings: ["posthog.region"] },
    ],
    settings: [{ key: "posthog.region", question: "Which region?", type: "choice", default: "us", ask: "setup", choices: [{ value: "us", label: "US" }, { value: "eu", label: "EU" }] }],
    ...manifest,
  },
});

let data: PageData;
let files: SiteFiles;
beforeAll(async () => {
  data = await pageData({ audience: "public" });
  files = await buildSite({ ...withLessons(), audience: "public" });
});

const pagesOf = (site: SiteFiles) => Object.entries(site).flatMap(([path, content]) => (path.endsWith(".html") ? [[path, content as string] as const] : []));
const page = (path: string, site = files) => site[path] as string;
const unescaped = (html: string) => html.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
const visibleText = (html: string) => unescaped(html.replace(/<script[\s\S]*?<\/script>|<svg[\s\S]*?<\/svg>|<head>[\s\S]*?<\/head>/g, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
const promptOn = (html: string, id: string) => unescaped(html.match(new RegExp(`<pre id="${id}-text"[^>]*>([\\s\\S]*?)</pre>`))![1]!.replace(/<[^>]+>/g, ""));
const t3LinkOn = (html: string, id: string) => unescaped(html.match(new RegExp(`<a class="btn btn-ghost" id="${id}-t3" href="([^"]*)"`))![1]!);
const carried = (html: string) => JSON.parse(html.match(/<script id="hedge-data" type="application\/json">([\s\S]*?)<\/script>/)![1]!) as PromptData;
const boxOf = (html: string) => html.match(/<section class="box">[\s\S]*?<\/section>/)![0];
const stepOf = (html: string, id: string) => html.match(new RegExp(`<li class="step" id="${id}">[\\s\\S]*?</li>\\s*(?=<li class="step"|</ol>)`))![0];
const siteOrigin = "https://site.test";
const rendered = (path: string, colorScheme: "light" | "dark" = "light") => parsePage(page(path), `${siteOrigin}/${path}`, colorScheme);
const heroOf = (path: string) => rendered(path).document.getElementById("start")!;
const labelled = (root: Element, label: string) => root.querySelector(`[aria-label="${label}"]`)!;
const linksOf = (path: string, root: Element) =>
  [...root.querySelectorAll("a[href]")].map((link) => {
    const url = new URL(link.getAttribute("href")!, `${siteOrigin}/${path}`);
    const file = url.pathname.slice(1);
    return [readText(link), url.origin === siteOrigin ? `${file === "" || file.endsWith("/") ? `${file}index.html` : file}${url.hash}` : url.href];
  });
const opensDetails = (target: string) => {
  const [path, id] = target.split("#");
  return rendered(path!).document.getElementById(id!)?.tagName === "DETAILS";
};

function localTargets(path: string, html: string) {
  const links = [...html.matchAll(/\s(?:href|src|srcset)=(?:"([^"]*)"|'([^']*)')/g)].map((match) => unescaped(match[1] ?? match[2]!));
  return links
    .filter((link) => !/^(https?:|data:|#)/.test(link))
    .map((link) => {
      const target = posix.join(posix.dirname(path), link.replace(/#.*$/, ""));
      return target === "." || target === "./" ? "index.html" : target.endsWith("/") ? `${target}index.html` : target;
    });
}

describe("the site build", () => {
  test("writes one page for the landing, one for the start route, one for the packs, one for every pack, one for extending, one for Slack, one for the FAQ, one for the changelog, one for the lessons, and one for every lesson", () => {
    expect(pagesOf(files).map(([path]) => path)).toEqual(["index.html", "start/index.html", "packs/index.html", ...data.packs.map((pack) => `packs/${pack.name}/index.html`), "extend/index.html", "slack/index.html", "faq/index.html", "changelog/index.html", "learn/index.html", "learn/tour/index.html"]);
    expect(data.packs.map((pack) => pack.name)).toEqual(["base", "pull-requests", "orchestration", "communication", "memory", "guards", "posthog-self-driving", "hub", "mcp-gateway", "slack", "incident-io", "coder"]);
  });

  test("every link and asset on every page leads to a file of the site, from any folder the site is served under", () => {
    for (const [path, html] of pagesOf(files)) {
      const targets = localTargets(path, html);
      expect([path, targets.filter((target) => !(target in files))]).toEqual([path, []]);
      expect([path, targets.length > 5]).toEqual([path, true]);
      expect([path, html.match(/\s(?:href|src|srcset)="\/[^"]*"/g)]).toEqual([path, null]);
    }
  });

  test("no page asks the site for a script or stylesheet file", () => {
    expect(Object.keys(files).filter((path) => /\.(js|css)$/.test(path))).toEqual([]);
    for (const [path, html] of pagesOf(files)) {
      expect([path, localTargets(path, html).filter((target) => /\.(js|css)$/.test(target))]).toEqual([path, []]);
      expect([path, html.match(/<script\b[^>]*\bsrc=|<link rel="stylesheet" href="(?!https:)/g)]).toEqual([path, null]);
    }
  });

  test("the landing page leads with a build, a setup link and the first lesson when available", () => {
    const hero = heroOf("index.html");
    const heading = hero.querySelector("h1")!;
    const wordsOf = (element: Element) => element.textContent.replace(/\s+/g, " ").trim();
    expect(wordsOf(heading)).toBe("Build what’s next.");
    expect(wordsOf(heading.querySelector("mark")!)).toBe("next.");
    const window = rendered("index.html");
    const shownHero = window.document.getElementById("start")!;
    const shownHeading = shownHero.querySelector("h1")!;
    const before = [...shownHero.querySelectorAll("*")].filter((element) => !element.contains(shownHeading) && shownHeading.compareDocumentPosition(element) & element.DOCUMENT_POSITION_PRECEDING && isShown(window, element) && readText(element) !== "");
    expect(before.map(readText)).toEqual([]);
    expect(visibleText(page("index.html"))).not.toMatch(/the harness for/i);
    const highlight = (colorScheme: "light" | "dark") => {
      const window = rendered("index.html", colorScheme);
      const style = window.getComputedStyle(window.document.querySelector("#start h1 mark")!);
      const yellow = window.getComputedStyle(window.document.documentElement).getPropertyValue("--yellow").trim();
      return [yellow.length > 0, style.backgroundImage.includes(yellow), style.color === yellow];
    };
    expect([highlight("light"), highlight("dark")]).toEqual([[true, true, false], [true, false, true]]);
    expect(textBetween(hero, heading, labelled(hero, "How a change ships with Hedge"))).toBe("Give Claude Code or Codex a task. Hedge brings you a pull request with test results and a second model’s review. Get started Watch the tour · 3 min");
    expect(linksOf("index.html", hero.querySelector(".cta")!)).toEqual([["Get started", "start/index.html"], ["Watch the tour · 3 min", "index.html#watch"]]);
    expect(hero.ownerDocument.querySelectorAll("[id=start]")).toHaveLength(1);
  });

  test("no page says that Hedge runs only in the cloud or not on the Mac, in its text, its title, or its description", () => {
    for (const [path, html] of pagesOf(files)) expect([path, `${html.match(/<head>[\s\S]*?<\/head>/)![0]} ${visibleText(html)}`.match(/in the cloud|not on your Mac|not on my Mac|cloud boxes|a hub and a node/gi)]).toEqual([path, null]);
  });

  test("the landing title matches the headline and the shared footer keeps the tagline", () => {
    expect(page("index.html")).toContain("<title>Hedge · Build what’s next with Claude Code and Codex</title>");
    for (const [path, html] of pagesOf(files)) expect([path, visibleText(html.match(/<footer[\s\S]*?<\/footer>/)![0])]).toEqual([path, expect.stringContaining("Turn Claude Code and Codex into a team that ships.")]);
  });

  test("a stage of four hedgehogs shows the shipping loop in order, each with a shown picture and a bubble", () => {
    const window = rendered("index.html");
    const stage = labelled(window.document.getElementById("start")!, "How a change ships with Hedge");
    const steps = [...stage.querySelectorAll("li")].filter((step) => step.getAttribute("aria-hidden") !== "true");
    expect(steps.map(readText)).toEqual(["/build save my filters 1 Set the brief", "They survive a reload. 2 Build and test", "Can anyone open them? 3 Review the code", "Only you. Tests pass. 4 You decide"]);
    const pictures = steps.map((step) => [...step.querySelectorAll("img")]);
    expect(pictures.map((images) => images.length)).toEqual([1, 1, 1, 1]);
    const transparent = (element: Element): boolean => Number(window.getComputedStyle(element).opacity || "1") === 0 || (element.parentElement !== null && transparent(element.parentElement));
    expect(pictures.flat().filter((image) => !isShown(window, image) || transparent(image)).map((image) => image.getAttribute("src"))).toEqual([]);
    const sources = pictures.flat().map((image) => new URL(image.getAttribute("src")!, `${siteOrigin}/index.html`));
    expect(sources.filter((url) => url.origin !== siteOrigin || !url.pathname.startsWith("/assets/art/") || !(url.pathname.slice(1) in files)).map(String)).toEqual([]);
  });

  test("a bar says where Hedge runs, and links your Mac, multiple machines, and the hub to where each is set up", () => {
    const bar = labelled(rendered("index.html").document.getElementById("main")!, "Runs where you want");
    expect(linksOf("index.html", bar)).toEqual([["Your Mac", "start/index.html"], ["Multiple machines", "start/index.html#linux"], ["Always-on hub", "packs/hub/index.html"]]);
    const places = [...bar.querySelectorAll(".place")].map(readText);
    expect(["Start here with one prompt.", "Add a Linux devbox.", "Links machines, keeps secrets."].map((line, index) => places[index]!.includes(line))).toEqual([true, true, true]);
    expect(opensDetails("start/index.html#linux")).toBe(true);
  });

  test("an info button beside the multiple machines link, outside it, holds a hidden note that Hedge grows to any computer while your Mac sleeps", () => {
    const window = rendered("index.html");
    const bar = labelled(window.document.getElementById("main")!, "Runs where you want");
    const buttons = [...bar.querySelectorAll("button")];
    expect(buttons.map((button) => [button.getAttribute("aria-label"), button.closest("a")])).toEqual([["More about multiple machines", null]]);
    const note = window.document.getElementById(buttons[0]!.getAttribute("aria-controls")!)!;
    const link = [...bar.querySelectorAll("a")].find((anchor) => anchor.getAttribute("aria-describedby") === note.id)!;
    expect([readText(link), note.closest("a"), isShown(window, note)]).toEqual(["Multiple machines", null, false]);
    expect(readText(note)).toBe("Hedge grows to any computer that you reach over SSH, such as a cloud VM, a dev server, or a box at home. Your agents keep working there while your Mac sleeps. Linux machines work today, and Macs come next.");
  });

  test("the start route links back to the bar, and an old link to how Hedge grows still lands on it", () => {
    const bar = labelled(rendered("index.html").document.getElementById("main")!, "Runs where you want");
    expect([bar.tagName, bar.id]).toEqual(["NAV", "grow"]);
    expect(linksOf("start/index.html", rendered("start/index.html").document.getElementById("how-it-works")!).filter(([, target]) => target!.startsWith("index.html"))).toEqual([["Where Hedge runs", "index.html#grow"]]);
  });

  test("the landing page says nothing is not live yet, and the pages that set up a Linux VM and a hub name what is not live yet", () => {
    expect(visibleText(page("index.html"))).not.toMatch(/not live|not built/i);
    expect(visibleText(stepOf(page("start/index.html"), "how-it-works"))).toContain("Adding a Mac over SSH is not live yet.");
    expect(visibleText(page("packs/hub/index.html"))).toContain("A Mac cannot be the hub yet, and you cannot move the hub to another machine yet.");
  });

  test("the homepage separates the optional Inbox workflow from Base and links each pack", () => {
    const landing = rendered("index.html").document;
    const inbox = landing.getElementById("inbox")!;
    expect(readText(inbox)).toContain("Optional PostHog pack");
    expect(readText(inbox)).toContain("Choose which reports to fix by project and priority.");
    expect(readText(inbox)).not.toContain("Inbox folders");
    expect(readText(inbox)).toContain("draft pull request");
    expect(linksOf("index.html", inbox)).toEqual([["Explore the PostHog pack", "packs/posthog-self-driving/index.html"]]);
    const setup = landing.getElementById("setup")!;
    expect(linksOf("index.html", setup).slice(0, 4)).toEqual([["Base", "packs/base/index.html"], ["Hub", "packs/hub/index.html"], ["Compute", "packs/coder/index.html"], ["Browse the packs", "packs/index.html"]]);
  });

  test("the landing page ends with one line and a Get started button to the start route", () => {
    const window = rendered("index.html");
    const document = window.document;
    const heading = [...document.querySelectorAll("main h2")].find((title) => readText(title) === "Start your Hedge with one prompt.")!;
    const last = heading.closest("section")!;
    expect(textBetween(document.querySelector("main")!, last)).toBe("");
    expect([...last.querySelectorAll("a")].map((link) => isShown(window, link))).toEqual([true]);
    expect(textBetween(last, heading)).toBe("Download T3 Code, paste one prompt, and your agent sets up the rest. Get started");
    expect(linksOf("index.html", last)).toEqual([["Get started", "start/index.html"]]);
  });

  test("the landing page plays the first lesson in place, with its poster and English captions, and links its page and all lessons", () => {
    const band = page("index.html").match(/<section class="band band-ink" id="watch"[\s\S]*?<\/section>/)![0];
    expect(visibleText(band.match(/<header[\s\S]*?<\/header>/)![0]).trim()).toStartWith("See how Hedge works · 3 min The tour");
    const video = attributesOf(band.match(/<video\b[^>]*>/)![0]);
    expect([video.src, video.poster, video.controls, video.autoplay]).toEqual(["./assets/lessons/tour.mp4", "./assets/lessons/tour.jpg", true, undefined]);
    expect(attributesOf(band.match(/<track\b[^>]*>/)![0])).toMatchObject({ kind: "captions", srclang: "en", src: "./assets/lessons/tour.vtt", default: true });
    expect(localTargets("index.html", band).filter((target) => target.startsWith("learn/"))).toEqual(["learn/tour/index.html", "learn/index.html"]);
  });

  test("a build without the lesson media leaves out the lesson band and the lesson in step 3, and every link still leads to a file of the site", async () => {
    const plain = await buildSite({ audience: "public", lessons: [] });
    expect(page("index.html", plain)).not.toContain('href="#watch"');
    expect(page("index.html", plain)).not.toMatch(/id="watch"|<video|assets\/lessons\//);
    expect(stepOf(page("start/index.html", plain), "how-it-works")).not.toContain("<video");
    expect(visibleText(stepOf(page("start/index.html", plain), "prompt"))).toContain("Read how Hedge works while setup runs.");
    expect(visibleText(stepOf(page("start/index.html", plain), "how-it-works"))).toContain("Read this while it runs");
    expect(visibleText(page("start/index.html", plain))).not.toMatch(/\bWatch\b/);
    for (const [path, html] of pagesOf(plain)) expect([path, localTargets(path, html).filter((target) => !(target in plain))]).toEqual([path, []]);
  });

  test("every Get started link leads to the start route", () => {
    for (const [path, html] of pagesOf(files)) {
      const targets = [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>(?:No Hedge yet\? )?Get started/g)].map((match) => posix.join(posix.dirname(path), match[1]!));
      expect([path, targets.length > 0, targets.filter((target) => target !== "start/")]).toEqual([path, true, []]);
    }
  });

  test("the start route has three steps in order, Download T3 Code, the packs and the start prompt, and How Hedge works with the first lesson", () => {
    const html = page("start/index.html");
    expect([...html.matchAll(/<li class="step" id="([^"]+)">\s*<h2 class="step-title"[^>]*>([^<]+)<\/h2>/g)].map((match) => [match[1], match[2]])).toEqual([
      ["download", "Download T3 Code"],
      ["prompt", "Pick your packs, and paste the prompt"],
      ["how-it-works", "How Hedge works"],
    ]);
    expect(stepOf(html, "download")).toContain('href="https://t3.codes"');
    expect(attributesOf(stepOf(html, "how-it-works").match(/<video\b[^>]*>/)![0]).src).toBe("../assets/lessons/tour.mp4");
    expect(visibleText(stepOf(html, "download"))).toContain("Starting on a Linux VM instead? Install it there with one line");
    expect(stepOf(html, "download")).toContain('<a href="#linux">Install it there with one line</a>');
    expect(visibleText(stepOf(html, "how-it-works"))).toContain("Setup ends with a first prompt: your agent gives it to you in T3 Code, or the terminal of your Linux VM shows it. Start a new thread in a project of yours, and paste it.");
    expect(visibleText(html)).not.toContain("/build");
  });

  test("step 2 of the start route offers the packs of the first setup on your Mac, each switch on, and no hub", () => {
    const html = page("start/index.html");
    const box = boxOf(stepOf(html, "prompt"));
    expect(visibleText(box.match(/<span class="box-name">[^<]*<\/span>/)![0]).trim()).toBe("Your Mac");
    const switches = [...box.matchAll(/<input type="checkbox" role="switch" class="switch" name="([^"]+)"[^>]*?( checked)?>/g)].map((match) => [match[1], Boolean(match[2])]);
    expect(switches).toEqual(["pull-requests", "orchestration", "communication", "memory", "guards"].map((pack) => [`start:${pack}`, true]));
    expect(visibleText(box)).not.toMatch(/\bHub\b/);
    expect(localTargets("start/index.html", box)).toContain("packs/index.html");
  });

  test("step 2 of the start route shows the Mac start prompt after the packs, with a link that opens it in T3 Code, and both move on to step 3", () => {
    const html = page("start/index.html");
    const prompt = startPrompt(data, firstStart);
    expect(prompt.split("\n")[1]).toBe(macLine);
    expect(promptOn(html, "start")).toBe(prompt);
    expect(t3LinkOn(html, "start")).toBe(`https://app.t3.codes/new?prompt=${encodeURIComponent(prompt)}`);
    expect(html.indexOf('id="start-text"')).toBeGreaterThan(html.lastIndexOf('class="box"'));
    expect(stepOf(html, "prompt")).toContain('<button type="button" class="btn btn-yellow" data-copy="start-text" data-next="how-it-works">Copy prompt</button>');
    expect(startPrompt(carried(html), { off: ["communication"] })).toBe(startPrompt(data, { off: ["communication"] }));
  });

  test("step 2 of the start route offers a Linux VM instead, with the one line that installs Hedge there and what the machine needs", () => {
    const linux = stepOf(page("start/index.html"), "prompt").match(/<details class="by-hand" id="linux">[\s\S]*?<\/details>/)![0];
    expect(visibleText(linux.match(/<summary>[\s\S]*?<\/summary>/)![0]).trim()).toBe("Start on a Linux VM instead");
    expect(visibleText(linux)).toContain("It needs x86_64 or arm64, systemd with lingering on, a user that is not root, and curl, git, tar, sha256sum, and python3.");
    expect(unescaped(linux.match(/<pre id="by-hand-text"[^>]*>([\s\S]*?)<\/pre>/)![1]!)).toBe(installLine(data.engineRepo));
    expect(installLine(data.engineRepo)).toBe(readFileSync(join(root, "README.md"), "utf8").match(/```sh\n(curl -fsSL [^\n]+get\.sh \| sh)\n```/)![1]!);
  });

  test("the start route offers Base and leaves the other packs for later", () => {
    const html = page("start/index.html");
    const box = visibleText(boxOf(stepOf(html, "prompt")));
    expect(box).toContain("Base included");
    expect(box).not.toMatch(/\b(PostHog|Hub|Compute|Slack)\b/);
    expect(box).toContain("Guards");
    expect(visibleText(stepOf(html, "how-it-works"))).toContain("Add PostHog, Hub or Compute when you need them.");
  });

  test("the lessons page describes what the lessons teach, without the hub and the nodes", () => {
    expect(page("learn/index.html")).toContain('<meta name="description" content="Video lessons that show how Hedge works: packs, your profile, building features, and shipping safely. Each lesson has its full text.">');
  });

  test("the public catalog keeps features inside their packs and preserves their install names", async () => {
    const choices = (html: string) => {
      const { document } = parsePage(html, "https://hedge.test/packs/");
      return [...document.querySelectorAll(".pack-card")].map((card) => [
        card.querySelector(".pack-name")!.textContent,
        [...card.querySelectorAll("input")].map((input) => input.value),
      ]);
    };
    expect(choices(page("packs/index.html"))).toEqual([
      ["Base", ["pull-requests", "orchestration", "communication", "memory", "guards"]],
      ["PostHog", ["posthog-self-driving"]],
      ["Hub", ["hub", "mcp-gateway", "slack", "incident-io"]],
      ["Compute", ["coder"]],
    ]);
    const hub = page("packs/hub/index.html");
    expect([visibleText(hub).includes("You add nothing"), visibleText(hub).includes("Add to your Hedge")]).toEqual([false, true]);
    const copied = promptOn(hub, "install");
    expect(hub).toContain('<button type="button" class="btn btn-yellow" data-copy="install-text">Copy prompt</button>');
    expect([copied.split("\n")[0], copied.match(/^ {3}(hedge packs .*)$/m)?.[1], new URL(t3LinkOn(hub, "install")).searchParams.get("prompt")]).toEqual(["Add this Hedge pack to my setup with me: Hub.", "hedge packs --add hub", copied]);
    expect(Object.keys(files)).not.toContain("packs/integrations/index.html");
    const team = await buildSite({ ...withLessons(), audience: "posthog", team: [teamPack()] });
    expect(choices(page("packs/index.html", team)).at(-1)).toEqual(["Posthog", ["posthog"]]);
  });

  test("the packs page lets a visitor select every pack but Base, and links each pack's own page", () => {
    const html = page("packs/index.html");
    expect(html).toContain("<h1>Choose packs for your <mark>Hedge</mark>.</h1>");
    expect([...html.matchAll(/<input class="sr" type="checkbox" name="pack" id="pick-[^"]+" value="([^"]+)">/g)].map((match) => match[1])).toEqual(data.packs.filter((pack) => !pack.always).map((pack) => pack.name));
    expect(localTargets("packs/index.html", html).filter((target) => /^packs\/.+\//.test(target))).toEqual(data.packs.map((pack) => `packs/${pack.name}/index.html`));
    const everyPack = data.packs.reduce((selected, pack) => (selected.includes(pack.name) ? selected : toggleSelected(data, selected, pack.name)), [] as string[]);
    expect(installPrompt(carried(html), everyPack)).toBe(installPrompt(data, everyPack));
    expect(html).toContain('<button type="button" class="btn btn-yellow" data-copy="install-text">Copy prompt</button>');
    expect(html).toContain('id="install-t3"');
  });

  test("each pack and feature says where it runs on the picker and on its own page", () => {
    const whereOf = (html: string) => [...html.matchAll(/<span class="tag where">([^<]*)<\/span>/g)].map((match) => unescaped(match[1]!));
    const hubOnly = ["slack", "incident-io", "mcp-gateway", "hub"];
    const expected = data.packs.map((pack) => [pack.name, [hubOnly.includes(pack.name) ? "Needs an always-on Linux hub" : "Mac & Linux"]]);
    expect(data.packs.map((pack) => [pack.name, whereOf(page(`packs/${pack.name}/index.html`))])).toEqual(expected);
    expect(page("packs/index.html").split(/<div class="pack-(?:face|feature)">/).slice(1).map((card) => [card.match(/<a class="more" href="([a-z-]+)\/"/)![1], whereOf(card)])).toEqual(expected);
    const cardLines = [...page("packs/index.html").matchAll(/<p class="pack-line">([^<]*)<\/p>/g)].map((match) => unescaped(match[1]!));
    const flowSteps = data.packs.flatMap((pack) => [...(page(`packs/${pack.name}/index.html`).match(/<ol class="flow" id="flow-steps">[\s\S]*?<\/ol>/)?.[0] ?? "").matchAll(/<span class="flow-step">([^<]*)<\/span>/g)].map((match) => unescaped(match[1]!)));
    expect([cardLines.length, flowSteps.length]).toEqual([data.packs.length, data.packs.flatMap((pack) => packFlows[pack.name] ?? []).length]);
    expect([...cardLines, ...flowSteps].filter((words) => /\bbox(es)?\b/i.test(words))).toEqual([]);
    for (const [path, html] of pagesOf(files)) expect([path, visibleText(html).match(/Needs a hub\b/g)]).toEqual([path, null]);
  });

  test("each pack's page carries the prompt that adds that pack and the packs it requires, in its copy box and its T3 Code link", () => {
    const commands: Record<string, string> = {
      "pull-requests": "hedge packs --add pull-requests",
      orchestration: "hedge packs --add pull-requests --add orchestration",
      communication: "hedge packs --add communication",
      memory: "hedge packs --add memory",
      guards: "hedge packs --add guards",
      "posthog-self-driving": "hedge packs --add posthog-self-driving",
      hub: "hedge packs --add hub",
      "mcp-gateway": "hedge packs --add mcp-gateway",
      slack: "hedge packs --add slack",
      "incident-io": "hedge packs --add incident-io",
      coder: "hedge packs --add coder",
    };
    expect(data.packs.filter((pack) => pack.name !== "base").map((pack) => pack.name)).toEqual(Object.keys(commands));
    for (const [name, command] of Object.entries(commands)) {
      const html = page(`packs/${name}/index.html`);
      const copied = promptOn(html, "install");
      expect([name, copied.match(/^ {3}(hedge packs .*)$/m)?.[1], new URL(t3LinkOn(html, "install")).searchParams.get("prompt")]).toEqual([name, command, copied]);
      expect(html).toContain(`data-select="${name}"`);
      expect(visibleText(html)).toContain(data.packs.find((pack) => pack.name === name)!.summary);
    }
    const base = page("packs/base/index.html");
    expect(base).toContain("Every Hedge has this pack. You add nothing.");
    expect(base).not.toContain('id="install-text"');
  });

  test("a pack's page says when each setting is needed: on add, with another pack, with an optional workflow, to turn a workflow on, or never", async () => {
    const workflows = [
      { id: "acme-core", name: "Acme core", sentence: "Core runs.", default: true, settings: ["acme.token"] },
      { id: "acme-hubbed", name: "Acme on the hub", sentence: "Hub runs.", default: true, needs: ["hub" as const], settings: ["acme.relay"] },
      { id: "acme-extra", name: "Acme extra", sentence: "Extra runs.", default: false, settings: ["acme.zone"] },
      { id: "acme-deep", name: "Acme deep", sentence: "Deep runs.", default: false, settings: ["acme.depth"] },
      { id: "acme-gated", name: "Acme gated", sentence: "Gated runs.", default: false, settings: ["acme.region"], offUntilSet: ["acme.region"] },
    ];
    const settings: PackManifest["settings"] = [
      { key: "acme.token", question: "Which token?", type: "string" },
      { key: "acme.relay", question: "Which relay?", type: "string" },
      { key: "acme.zone", question: "Which zone?", type: "string" },
      { key: "acme.depth", question: "Which depth?", type: "string" },
      { key: "acme.region", question: "Which region?", type: "string" },
      { key: "acme.color", question: "Which color?", type: "string", default: "blue" },
      { key: "acme.host", question: "Which host?", type: "string", optional: true, ask: "never" },
    ];
    const built = await buildSite({ ...withLessons(), audience: "posthog", team: [teamPack({ name: "acme", title: "Acme", audience: undefined, workflows, settings })] });
    const shown = (path: string, site = files) => {
      const document = parsePage(page(path, site), `${siteOrigin}/${path}`).document;
      const notes = [...document.querySelectorAll(".fact.settings li")].map((item) => [item.querySelector("code")!.textContent, [...item.querySelectorAll(".muted")].map((note) => note.textContent).join(" | ")]);
      return [readText(document.querySelector(".fact.settings summary")!), readText(document.querySelectorAll(".add-steps li")[2]!), notes] as const;
    };
    expect(shown("packs/acme/index.html", built)).toEqual([
      "Settings 7 settings: 1 required when you add the pack, 1 required while the Hub pack is on, 2 required across optional workflows, 1 needed to turn on an optional workflow, 2 optional",
      "Your agent asks for 1 setting and syncs Acme to every machine.",
      [
        ["acme.token", "Required when you add the pack"],
        ["acme.relay", "Required while the Hub pack is on"],
        ["acme.zone", "Required when you turn on Acme extra"],
        ["acme.depth", "Required when you turn on Acme deep"],
        ["acme.region", "Acme gated stays off until it is set"],
        ["acme.color", "Default: blue"],
        ["acme.host", "Optional"],
      ],
    ]);
    expect(shown("packs/coder/index.html")).toEqual([
      "Settings 2 settings: 1 required while the Hub pack is on, 1 required by an optional workflow",
      "Your agent sets up Compute with you and syncs it to every machine.",
      [["hub.coderUrl", "Required while the Hub pack is on"], ["hub.boxTemplate", "Required when you turn on Boxes in the Hub pack"]],
    ]);
    const slack = shown("packs/slack/index.html");
    expect(slack.slice(0, 2)).toEqual(["Settings 17 settings: 1 required when you add the pack, 1 needed to turn on an optional workflow, 15 optional", "Your agent sets up Slack with you and syncs it to every machine."]);
    expect(slack[2].find(([key]) => key === "slack.pagerTimeZone")).toEqual(["slack.pagerTimeZone", "Page you for an urgent Slack mention stays off until it is set"]);
    expect(shown("packs/guards/index.html").slice(0, 2)).toEqual(["Settings 7 optional settings", "Your agent sets up Guards with you and syncs it to every machine."]);
    const memory = shown("packs/memory/index.html");
    expect(memory[0]).toBe("Settings 7 settings: 1 set automatically during setup, 1 needed to turn on a workflow, 5 optional");
    expect(memory[2].find(([key]) => key === "memory.repo")).toEqual(["memory.repo", "Default: from your context repo | Set automatically during setup"]);
    expect(shown("packs/pull-requests/index.html")[0]).toBe("Settings 19 settings: 3 required across optional workflows, 16 optional");
    const htmlTitle = await buildSite({
      ...withLessons(),
      audience: "posthog",
      team: [
        teamPack({ name: "base-x", title: "Base X", audience: undefined, settings: [{ key: "basex.key", question: "Key?", type: "string" }] }),
        teamPack({ name: "evil", title: "<img src=x onerror=alert(1)>", audience: undefined, workflows: [{ id: "evil-on", name: "Evil", sentence: "Runs.", default: true, settings: ["basex.key"] }] }),
      ],
    });
    const baseXHtml = page("packs/base-x/index.html", htmlTitle);
    const baseXSummary = parsePage(baseXHtml, `${siteOrigin}/packs/base-x/index.html`).document.querySelector(".fact.settings summary")!;
    expect(baseXSummary.querySelector("img")).toBeNull();
    expect(readText(baseXSummary)).toContain("1 setting required while the <img src=x onerror=alert(1)> pack is on");
    expect(baseXHtml).not.toContain("<img src=x onerror=alert(1)>");
    expect(baseXHtml).toContain("&#60;img src=x onerror=alert(1)&#62;");
    for (const pack of data.packs) expect([pack.name, visibleText(page(`packs/${pack.name}/index.html`))]).not.toEqual([pack.name, expect.stringMatching(/asks no setting|that your agent asks about/)]);
  });

  test("each pack's page shows its workflows, its cost, its risk, and its settings", () => {
    for (const pack of data.packs) {
      const text = visibleText(page(`packs/${pack.name}/index.html`)).replaceAll("`", "");
      const shown = (words: string) => [pack.name, text.includes(words.replaceAll("`", "").replace(/\s+/g, " ")) ? "shown" : words];
      for (const workflow of pack.workflows) expect(shown(workflow.name)).toEqual([pack.name, "shown"]);
      for (const words of [pack.cost, pack.risk]) if (words) expect(shown(words)).toEqual([pack.name, "shown"]);
      for (const setting of pack.settings) expect(shown(setting.key)).toEqual([pack.name, "shown"]);
    }
  });

  test("the public build names no item of a private team pack, and credits PostHog for the hedgehogs and the logo", async () => {
    for (const [path, html] of pagesOf(files)) expect([path, html.match(/hogli|stamphog|reviewhog/gi)]).toEqual([path, null]);
    expect(data.teamPacks).toEqual([]);
    for (const [path, html] of pagesOf(files)) {
      expect([path, html.includes('alt="PostHog"')]).toEqual([path, true]);
      expect([path, visibleText(html).includes("The hedgehogs and the PostHog logo belong to PostHog.")]).toEqual([path, true]);
    }
  });

  test("the four packs show the same art as their pages, and team packs get their own", async () => {
    const iconOf = (html: string) => html.match(/<span class="icon [^"]*">([\s\S]*?)<\/span>/)![1]!.replace(/(\.\.\/)+assets\//g, "assets/");
    const hogOf = (html: string) => html.match(/<div class="stage tone-\w+"><img src="[^"]*assets\/art\/([\w.-]+)"/)![1]!;
    const cardsOf = (html: string) => html.split('<li class="pack-card').slice(1);
    const cards = cardsOf(page("packs/index.html"));
    expect(cards).toHaveLength(4);
    expect(new Set(cards.map(iconOf)).size).toBe(cards.length);
    expect(new Set(cards.map(hogOf)).size).toBe(cards.length);
    data.packs.filter((pack) => ["base", "posthog-self-driving", "hub", "coder"].includes(pack.name)).forEach((pack, index) => {
      const own = page(`packs/${pack.name}/index.html`);
      expect([pack.name, iconOf(own.slice(own.indexOf("<h1"))), hogOf(own)]).toEqual([pack.name, iconOf(cards[index]!), hogOf(cards[index]!)]);
    });
    const team = await buildSite({ ...withLessons(), audience: "posthog", team: [teamPack({ name: "acme", audience: undefined, workflows: [], settings: [] })] });
    const teamCard = cardsOf(page("packs/index.html", team)).at(-1)!;
    expect(teamCard).toContain('value="acme"');
    expect(cards.map(iconOf)).not.toContain(iconOf(teamCard));
    expect(cards.map(hogOf)).not.toContain(hogOf(teamCard));
  });

  test("a build ships each picture its pages show, unchanged, and no other picture", async () => {
    const artDir = join(root, "page/art");
    const team = await buildSite({ ...withLessons(), audience: "posthog", team: [teamPack()] });
    for (const site of [files, team]) {
      const shipped = Object.keys(site).filter((path) => path.startsWith("assets/art/"));
      const shown = new Set(pagesOf(site).flatMap(([path, html]) => localTargets(path, html)));
      expect(shipped.filter((path) => !shown.has(path))).toEqual([]);
      for (const path of shipped) expect([path, Buffer.from(site[path]!).equals(readFileSync(join(artDir, posix.basename(path))))]).toEqual([path, true]);
    }
    expect(Object.keys(files)).not.toContain("assets/art/heart-hog.png");
    expect(Object.keys(team)).toContain("assets/art/heart-hog.png");
  });

  test("the credits name the source of every picture in the art folder, and the folder holds no picture that no build shows but the ones kept for a later page", async () => {
    const artDir = join(root, "page/art");
    const keptUnshown = ["hospital-hog.png", "sleeping-hog.png", "surprised-hog.png"];
    const held = readdirSync(artDir).filter((name) => !name.endsWith(".md") && name !== "LICENSE");
    const credits = readFileSync(join(artDir, "README.md"), "utf8");
    expect(held.filter((name) => !new RegExp(`^\\| \`${name}\` \\| \`[^\`]+/${name}\` \\| \`[0-9a-f]{40}\` \\|$`, "m").test(credits))).toEqual([]);
    expect(readFileSync(join(artDir, "LICENSE"), "utf8")).toStartWith("Copyright (c) 2020-2026 PostHog Inc.");
    const team = await buildSite({ ...withLessons(), audience: "posthog", team: [teamPack()] });
    expect(held.filter((name) => !(`assets/art/${name}` in team)).toSorted()).toEqual(keptUnshown);
    expect(held.length).toBeGreaterThan(15);
  });

  const videoPacks = ["hub", "pull-requests", "orchestration", "memory", "slack"];
  const attributesOf = (tag: string): Record<string, string | true | undefined> => Object.fromEntries([...tag.matchAll(/\s([a-z-]+)(?:=(?:"([^"]*)"|'([^']*)'))?/g)].map((match) => [match[1]!, (match[2] ?? match[3]) === undefined || (match[2] ?? match[3]) === "" || (match[2] ?? match[3]) === match[1] ? true : match[2] ?? match[3]]));
  const describedBy = (html: string, tag: string) => String(attributesOf(tag)["aria-describedby"] ?? "").split(" ").map((id) => visibleText(html.match(new RegExp(`<(\\w+)[^>]* id="${id}"[^>]*>([\\s\\S]*?)</\\1>`))?.[2] ?? "").trim());

  test("the packs page shows a Watch button on the card of each pack with a video, and no other, and has one large player", () => {
    const html = page("packs/index.html");
    const cards = html.split(/<div class="pack-(?:face|feature)">/).slice(1);
    const watched = cards.flatMap((card) => {
      const buttons = [...card.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map((button) => visibleText(button[2]!).trim());
      const watch = buttons.filter((label) => label.startsWith("Watch"));
      return watch.length ? [[card.match(/<a class="more" href="([a-z-]+)\/"/)![1], ...watch.flat()]] : [];
    });
    expect(watched).toEqual([
      ["pull-requests", "Watch · 29 s"],
      ["orchestration", "Watch · 30 s"],
      ["memory", "Watch · 29 s"],
      ["hub", "Watch · 29 s"],
      ["slack", "Watch · 20 s"],
    ]);
    expect(html.match(/<dialog\b/g)).toHaveLength(1);
    expect(html.match(/<video\b/g)).toHaveLength(1);
    const player = attributesOf(html.match(/<dialog\b[\s\S]*?<\/dialog>/)![0].match(/<video\b[^>]*>/)![0]);
    expect([player.muted, player.loop, player.playsinline, player.controls, player.preload, player.autoplay]).toEqual([true, true, true, true, "none", undefined]);
  });

  test("a pack's page with a video shows it above How it works, with its poster, described by the page's own text, and no other page has a video", () => {
    for (const pack of data.packs) {
      const html = page(`packs/${pack.name}/index.html`);
      const tags = html.match(/<video\b[^>]*>/g);
      if (!videoPacks.includes(pack.name)) {
        expect([pack.name, tags]).toEqual([pack.name, null]);
        continue;
      }
      expect([pack.name, tags!.length]).toEqual([pack.name, 1]);
      const video = attributesOf(tags![0]!);
      expect([pack.name, video.src, video.poster, video.muted, video.loop, video.playsinline, video.controls, video.preload, video.autoplay]).toEqual([
        pack.name,
        `../../assets/video/${pack.name}.mp4`,
        `../../assets/video/${pack.name}.jpg`,
        true,
        true,
        true,
        true,
        "none",
        undefined,
      ]);
      const [summary, steps] = describedBy(html, tags![0]!);
      const lists = [...html.matchAll(/<ol class="flow"[^>]*>([\s\S]*?)<\/ol>/g)].map((list) => visibleText(list[1]!).trim());
      expect([pack.name, lists.length, summary, steps]).toEqual([pack.name, 1, pack.summary, lists[0]]);
      const after = html.slice(html.indexOf("<video"));
      expect([pack.name, /^How it works\b/.test(visibleText(after).trim())]).toEqual([pack.name, true]);
    }
    for (const path of ["index.html", "start/index.html"]) expect([path, page(path).match(/assets\/video\//)]).toEqual([path, null]);
  });

  test("a build ships each video and poster its pages show, unchanged, and a pack without a video adds no file", async () => {
    const videoDir = join(root, "page/video");
    const team = await buildSite({ ...withLessons(), audience: "posthog", team: [teamPack()] });
    const expected = videoPacks.flatMap((name) => [`assets/video/${name}.jpg`, `assets/video/${name}.mp4`]).toSorted();
    for (const site of [files, team]) {
      const shipped = Object.keys(site).filter((path) => path.startsWith("assets/video/"));
      expect(shipped.toSorted()).toEqual(expected);
      for (const path of shipped) expect([path, Buffer.from(site[path]!).equals(readFileSync(join(videoDir, posix.basename(path))))]).toEqual([path, true]);
    }
  });

  const rgbaPngPixels = (bytes: Uint8Array) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    const chunks: Uint8Array[] = [];
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const length = view.getUint32(offset);
      const kind = Buffer.from(bytes.subarray(offset + 4, offset + 8)).toString("ascii");
      if (kind === "IDAT") chunks.push(bytes.subarray(offset + 8, offset + 8 + length));
      offset += 12 + length;
      if (kind === "IEND") break;
    }
    const raw = inflateSync(Buffer.concat(chunks));
    const stride = width * 4;
    const pixels = new Uint8Array(height * stride);
    const paeth = (a: number, b: number, c: number) => {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    };
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (stride + 1)]!;
      const row = y * stride;
      const prev = row - stride;
      for (let x = 0; x < stride; x++) {
        const value = raw[y * (stride + 1) + 1 + x]!;
        const left = x >= 4 ? pixels[row + x - 4]! : 0;
        const up = y > 0 ? pixels[prev + x]! : 0;
        const upLeft = y > 0 && x >= 4 ? pixels[prev + x - 4]! : 0;
        const predictor = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, upLeft);
        pixels[row + x] = (value + predictor) & 0xff;
      }
    }
    return { width, height, alphaAt: (x: number, y: number) => pixels[(y * width + x) * 4 + 3]! };
  };

  test("a build ships the downloadable :hedge: Slack emoji PNG unchanged and links it as a step on both Slack pages", async () => {
    const source = readFileSync(join(root, "page/emoji/hedge.png"));
    const header = new DataView(source.buffer, source.byteOffset, source.byteLength);
    expect([source.subarray(0, 8).toString("hex"), header.getUint32(16), header.getUint32(20), source[24], source[25]]).toEqual(["89504e470d0a1a0a", 128, 128, 8, 6]);
    const decoded = rgbaPngPixels(source);
    expect([
      decoded.alphaAt(0, 0),
      decoded.alphaAt(127, 0),
      decoded.alphaAt(0, 127),
      decoded.alphaAt(127, 127),
      decoded.alphaAt(64, 64),
    ]).toEqual([0, 0, 0, 0, 255]);
    const team = await buildSite({ ...withLessons(), audience: "posthog", team: [teamPack()] });
    for (const site of [files, team]) {
      const shipped = Object.keys(site).filter((path) => path.startsWith("assets/emoji/"));
      expect(shipped).toEqual(["assets/emoji/hedge.png"]);
      expect(Buffer.from(site["assets/emoji/hedge.png"]!).equals(source)).toBe(true);
    }
    for (const [route, expectedSrc] of [
      ["slack/index.html", "../assets/emoji/hedge.png"],
      ["packs/slack/index.html", "../../assets/emoji/hedge.png"],
    ] as const) {
      const document = rendered(route).document;
      const section = document.getElementById("emoji")!;
      expect([route, section.tagName, readText(section.querySelector("h2")!)]).toEqual([route, "SECTION", "Add the :hedge: emoji to Slack"]);
      const preview = section.querySelector("img.emoji-preview")!;
      expect([route, preview.getAttribute("src"), preview.getAttribute("alt")]).toEqual([route, expectedSrc, "Hedge Slack emoji"]);
      const download = section.querySelector("a[download]")!;
      expect([route, download.getAttribute("href"), download.getAttribute("download"), readText(download), download.hasAttribute("data-event")]).toEqual([route, expectedSrc, "hedge.png", "Download hedge.png", false]);
      const steps = [...section.querySelectorAll("ol li")].map(readText);
      expect(steps).toHaveLength(4);
      expect(steps[1]).toContain("Add Emoji");
      expect(steps[1]).toContain("workspace owner or admin");
      expect(steps[2]).toContain("name it hedge");
      expect(steps[3]).toContain("hedge set slack.emoji=hedge");
    }
    expect(rendered("packs/hub/index.html").document.getElementById("emoji")).toBeNull();
  });

  test("a pack's page shows how the pack works in three to five short steps", () => {
    const flows = data.packs.flatMap((pack) => {
      const flow = page(`packs/${pack.name}/index.html`).match(/<ol class="flow"[^>]*>([\s\S]*?)<\/ol>/)?.[1];
      return flow ? [[pack.name, [...flow.matchAll(/<span class="flow-step">([^<]+)<\/span>/g)].map((match) => unescaped(match[1]!))] as const] : [];
    });
    expect(flows.map(([name]) => name)).toEqual(expect.arrayContaining(["pull-requests", "orchestration", "memory"]));
    for (const [name, steps] of flows) {
      expect([name, steps.length >= 3 && steps.length <= 5]).toEqual([name, true]);
      expect([name, steps.filter((step) => step.split(" ").length > 7)]).toEqual([name, []]);
    }
  });

  test("every page, its tab icon, and the README carry the same Hedge logo", () => {
    for (const [path, html] of pagesOf(files)) {
      expect([path, html.includes(`<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(logoMark)}">`)]).toEqual([path, true]);
      expect([path, html.split(logoMark).length]).toEqual([path, 3]);
    }
    expect(readFileSync(join(root, "docs", "hedge-logo.svg"), "utf8").trim()).toBe(logoMark);
    expect(readFileSync(join(root, "README.md"), "utf8")).toContain('src="docs/hedge-logo.svg"');
  });

  test("the public build refuses a private pack source", async () => {
    expect(pageData({ audience: "public", team: [teamPack()] })).rejects.toThrow("no pack from a private source");
    expect(buildSite({ ...withLessons(), audience: "public", team: [teamPack()] })).rejects.toThrow("no pack from a private source");
  });

  test("a team build puts the team pack in the box of the start route and in the first setup, and gives it a page", async () => {
    const team = [teamPack({ title: "PostHog" })];
    const teamData = await pageData({ audience: "posthog", team });
    const site = await buildSite({ ...withLessons(), audience: "posthog", team });
    expect(teamData.teamPacks).toEqual(["posthog"]);
    expect(startPrompt(teamData, firstStart)).toContain("- Packs on the first setup: pull-requests, orchestration, communication, memory, guards, posthog\n");
    expect(startPrompt(teamData, { off: teamData.startPacks })).toContain("- Packs on the first setup: posthog\n");
    const start = page("start/index.html", site);
    expect(promptOn(start, "start")).toBe(startPrompt(teamData, firstStart));
    expect(visibleText(boxOf(start))).toContain("PostHog A team pack. Your team's pack");
    expect(boxOf(start)).not.toContain('name="start:posthog"');
    expect(visibleText(page("packs/posthog/index.html", site))).toContain("Team devbox");
    expect(promptOn(page("packs/posthog/index.html", site), "install")).toContain("hedge packs --add posthog");
    expect(teamData.packs.flatMap((pack) => pack.workflows).map((workflow) => workflow.id)).toContain("previews");
    for (const [path, html] of pagesOf(site)) expect([path, localTargets(path, html).filter((target) => !(target in site))]).toEqual([path, []]);
  });

  test("a team pack that requires the Coder pack puts Coder in the first setup beside it", async () => {
    const teamData = await pageData({ audience: "posthog", team: [teamPack({ title: "PostHog", requires: ["coder"] })] });
    expect(startPrompt(teamData, firstStart)).toContain("- Packs on the first setup: pull-requests, orchestration, communication, memory, guards, coder, posthog\n");
    expect(startPrompt(teamData, { off: teamData.startPacks })).toContain("- Packs on the first setup: coder, posthog\n");
    const withHub = await pageData({ audience: "posthog", team: [teamPack({ title: "PostHog", requires: ["coder", "hub"] })] });
    expect(startPrompt(withHub, { off: withHub.startPacks })).toContain("- Packs on the first setup: coder, posthog\n- Packs once the hub runs: hub");
  });

  test("a team pack that requires recovery, the Hub pack's old name, is left out with recovery when no hub is named", async () => {
    const teamData = await pageData({ audience: "posthog", team: [teamPack({ title: "PostHog", requires: ["recovery"] })] });
    expect(installPrompt(teamData, ["posthog"])).toContain("leave recovery and PostHog out of every command of this prompt");
  });

  test("a team pack that requires a hidden, an old or an unknown pack builds, and a hidden team pack stays off the site", async () => {
    const team = [teamPack({ title: "PostHog", requires: ["integrations", "context-library", "gone"] }), teamPack({ name: "quiet", onSite: false, workflows: [], settings: [] })];
    const teamData = await pageData({ audience: "posthog", team });
    const site = await buildSite({ ...withLessons(), audience: "posthog", team });
    expect(teamData.teamPacks).toEqual(["posthog"]);
    expect(visibleText(page("packs/index.html", site))).toContain("Adds integrations Adds context-library Adds gone");
    expect(promptOn(page("packs/posthog/index.html", site), "install")).toContain("hedge packs --add integrations --add context-library --add gone --add posthog\n");
    expect(Object.keys(site)).not.toContain("packs/quiet/index.html");
  });

  test("a team build shows a pack by its title, and by its capitalised name without one", async () => {
    const teamData = await pageData({ audience: "posthog", team: [teamPack({ title: "PostHog" }), teamPack({ name: "acme", audience: undefined, workflows: [], settings: [] })] });
    expect(teamData.packs.filter((pack) => pack.name === "posthog" || pack.name === "acme").map((pack) => pack.title)).toEqual(["PostHog", "Acme"]);
  });

  test("a workflow that needs a team pack shows only when that pack is in the build, and so do the settings only it lists", async () => {
    const boxes = { id: "team-boxes", name: "Team boxes", sentence: "Heavy work runs on a box.", needs: ["hub" as const, "posthog-org" as const], default: true, settings: ["acme.template"] };
    const acme = (name: string) => teamPack({ name, audience: undefined, workflows: [boxes], settings: [{ key: "acme.template", question: "Which template?", type: "string" }] });
    const ids = (shown: PageData) => shown.packs.flatMap((pack) => pack.workflows).map((workflow) => workflow.id);
    const keys = (shown: PageData) => shown.packs.flatMap((pack) => pack.settings).map((setting) => setting.key);
    const withTeam = await pageData({ audience: "posthog", team: [acme("posthog")] });
    expect(ids(withTeam)).toContain("team-boxes");
    expect(keys(withTeam)).toContain("acme.template");
    const without = await pageData({ audience: "posthog", team: [acme("acme")] });
    expect(ids(without)).not.toContain("team-boxes");
    expect(keys(without)).not.toContain("acme.template");
  });

  test("the public build shows Boxes on the Hub pack's page as needing the Coder pack, and the Coder settings on the Coder pack's page", () => {
    const hubPage = visibleText(page("packs/hub/index.html"));
    const coderPage = visibleText(page("packs/coder/index.html"));
    expect(hubPage).toContain("Boxes Off until you turn it on Needs Coder");
    expect(hubPage).not.toContain("hub.coderUrl");
    expect(coderPage).toContain("Devbox Coder tokens On with the pack Needs the Hub pack");
    expect(coderPage).toContain("2 settings: 1 required while the Hub pack is on, 1 required by an optional workflow hub.coderUrl What is the address of your Coder deployment");
    expect(coderPage).toContain("hub.boxTemplate Which Coder template do new boxes start from?");
  });

  test("the README's overview picture says in its alt text what the picture's own description says", () => {
    const description = readFileSync(join(root, "docs", "hedge.svg"), "utf8").match(/<desc[^>]*>([^<]+)<\/desc>/)![1]!;
    expect(description.length).toBeGreaterThan(40);
    expect(readFileSync(join(root, "README.md"), "utf8")).toContain(`alt="${description}"`);
  });

  test("every page's top bar names Learn, Packs, Extend, Changelog, FAQ, GitHub, and Get started in that order, and marks only the page it is on", async () => {
    const plain = await buildSite({ audience: "public", lessons: [] });
    const navOf = (site: SiteFiles, path: string) => {
      const nav = parsePage(page(path, site), `${siteOrigin}/${path}`).document.querySelector('header nav[aria-label="Site"]')!;
      return [linksOf(path, nav), [...nav.querySelectorAll('[aria-current="page"]')].map(readText)];
    };
    const marked: Record<string, string[]> = { "extend/index.html": ["Extend"], "packs/index.html": ["Packs"], "packs/memory/index.html": ["Packs"], "start/index.html": ["Get started"], "learn/index.html": ["Learn"], "index.html": [], "slack/index.html": [], "changelog/index.html": ["Changelog"], "faq/index.html": ["FAQ"] };
    for (const [path] of pagesOf(files)) {
      const [links, current] = navOf(files, path);
      expect([path, links]).toEqual([path, [["Learn", "learn/index.html"], ["Packs", "packs/index.html"], ["Extend", "extend/index.html"], ["Changelog", "changelog/index.html"], ["FAQ", "faq/index.html"], ["GitHub", `https://github.com/${data.engineRepo}`], ["Get started", "start/index.html"]]]);
      if (marked[path]) expect([path, current]).toEqual([path, marked[path]]);
    }
    expect(navOf(plain, "extend/index.html")[0]!.map(([label]) => label)).toEqual(["Packs", "Extend", "Changelog", "FAQ", "GitHub", "Get started"]);
    for (const [path, html] of pagesOf(files)) expect([path, linksOf(path, rendered(path).document.querySelector("footer nav")!).map(([label]) => label)]).toEqual([path, ["Get started", "Learn", "Packs", "Extend", "Changelog", "FAQ", "GitHub", "Set it up by hand"]]);
  });

  test("the packs page leads to the extend route from its first screen and from its last band", () => {
    const document = rendered("packs/index.html").document;
    const hero = document.querySelector(".packs-hero")!;
    expect(linksOf("packs/index.html", hero.querySelector(".packs-hero-extend")!)).toEqual([["Add or build a pack", "extend/index.html"]]);
    const last = [...document.querySelectorAll("main > section")].at(-1)!;
    expect([readText(last.querySelector("h2")!), linksOf("packs/index.html", last)]).toEqual(["Need a pack that is not here?", [["Add or build a pack", "extend/index.html"]]]);
  });

  test("the extend route builds for the public and the team audience, with the add-pack builder, the five steps of the source gate, and the build-a-pack prompt", async () => {
    const team = await buildSite({ ...withLessons(), audience: "posthog", team: [teamPack()] });
    for (const site of [files, team]) {
      const html = page("extend/index.html", site);
      const document = parsePage(html, `${siteOrigin}/extend/index.html`).document;
      expect(document.querySelector("h1")!.textContent.replace(/\s+/g, " ").trim()).toBe("Add or build a pack.");
      expect(linksOf("extend/index.html", document.querySelector(".extend-hero .cta")!)).toEqual([["Add a custom pack", "extend/index.html#add"], ["Build a pack", "extend/index.html#build"]]);
      expect(["add", "gate", "build"].map((id) => document.getElementById(id)?.tagName)).toEqual(["SECTION", "SECTION", "SECTION"]);
      expect([...document.querySelectorAll("#source-form label")].map(readText)).toEqual(["Repository", "Commit SHA optional"]);
      expect(document.getElementById("source-form")!.getAttribute("data-share")).toBe("https://posthog.github.io/hedge/extend/");
      expect([...document.querySelectorAll(".gate-steps h3")].map(readText)).toEqual(["Fetch without running code", "Build the capability card", "Audit it with AI", "Ask you on a question card", "Turn it on"]);
      expect(readText(document.getElementById("gate")!)).toContain("approved-sources.jsonl");
      const finale = readText([...document.querySelectorAll("main > section")].at(-1)!.querySelector(".lead")!);
      expect(finale).toBe(site === team ? "Every pack on the Packs page comes with the engine or your team's own pack source, so it skips the source gate." : "Every pack on the Packs page comes with the engine, so it skips the source gate.");
      expect(visibleText(html)).not.toContain("—");
      expect(`${document.title} ${document.querySelector('meta[name="description"]')!.getAttribute("content")}`).not.toContain("—");
    }
  });

  test("the source gate says that approval records a commit and a second ask turns it on, that the AI audit needs Claude, that no ref takes the default branch, and that a removal lands at each machine's next apply", () => {
    const flat = (node: Element) => node.textContent!.replace(/\s+/g, " ").trim();
    const steps = [...rendered("extend/index.html").document.querySelectorAll(".gate-steps li p")].map(flat);
    expect(steps[0]).toContain("Without --ref, it takes the newest commit on the remote's default branch.");
    expect(steps[2]).toContain("Hedge has no confined Codex runner yet, so a Codex audit ends incomplete.");
    expect(steps[2]).not.toContain("Claude or Codex");
    expect(steps[3]).toContain("The approval turns nothing on.");
    expect(steps[4]).toContain("Your agent asks you again first, because turning it on runs the source's setup.");
    expect(steps[4]).toContain("each machine removes what the source set up on its next hedge apply after it receives the removal.");
    const contract = flat(rendered("extend/index.html").document.querySelector(".contract")!);
    expect(contract).toContain("every file has no executable bit and is .md, .markdown, .txt, an image (.png, .gif, .webp, .jpg, .jpeg), LICENSE, NOTICE, COPYING, .gitignore, .gitattributes, or packs/<name>/pack.json.");
    expect(contract).toContain("A commands/ folder of only Markdown stays content-only.");
  });

  test("the Slack route says what the Hedge app does, and gives two paths: a pair prompt with its T3 Code link and plain steps for a person who uses Hedge, and the install page for one who does not", () => {
    const html = page("slack/index.html");
    const document = rendered("slack/index.html").document;
    expect(document.querySelector("h1")!.textContent.replace(/\s+/g, " ").trim()).toBe("Hedge in Slack.");
    expect(linksOf("slack/index.html", document.querySelector(".slack-hero .cta")!)).toEqual([["I use Hedge", "slack/index.html#pair-hub"], ["What is Hedge?", "slack/index.html#what"]]);
    expect([...document.querySelectorAll("#marks .fact h3")].map(readText)).toEqual(["Start a thread", "Choose an open thread", "Forward a message", "Save a thread", "Private by default", "Visible replies when you want them"]);
    const marks = readText(document.getElementById("marks")!);
    for (const words of ["Mention @Hedge in a message, or react to a message with your trigger emoji.", "Start new thread button, set slack.forwardStarts", "without a Slack confirmation. To request a Slack reply, ask later in the new T3 Code thread.", "With the context library of the Memory pack on, react with your capture emoji", "only you see its replies", "Home tab of the Hedge app in Slack and turn on visible replies"]) expect([words, marks.includes(words)]).toEqual([words, true]);
    const prompt = promptOn(html, "pair");
    expect(prompt).toBe("Pair my Hedge hub with the shared @Hedge Slack app.\nFirst run `hedge update` on my hub, so it takes the pairing code that Slack's page shows.\nThen follow the Slack pack's slack-pair skill: run `hedge slack-trigger pair` on my hub, and ask me for the pairing code from Slack's page on a secret card.\nThen run `hedge slack-trigger check` on the hub, and tell me what it says.");
    const t3 = new URL(t3LinkOn(html, "pair"));
    expect([t3.origin + t3.pathname, t3.searchParams.get("prompt")]).toEqual(["https://app.t3.codes/new", prompt]);
    expect(document.querySelector('#pair button[data-copy="pair-text"]')?.textContent).toBe("Copy prompt");
    expect([...document.querySelectorAll("#pair-hub .pair-steps li")].map((step) => step.textContent.replace(/\s+/g, " ").trim())).toEqual([
      "On your hub, run hedge slack-trigger pair.",
      "Open the link it shows, and sign in to Slack as yourself. The link lasts 10 minutes.",
      "The page shows a pairing code. Copy it and paste it into the terminal.",
      "Run hedge slack-trigger check to check the pairing.",
    ]);
    expect(linksOf("slack/index.html", document.querySelector("#pair-hub .band-head")!)).toEqual([["set up the Slack pack", "packs/slack/index.html"]]);
    const said = `${readText(document.querySelector(".slack-hero .lead")!)} ${document.querySelector('meta[name="description"]')!.getAttribute("content")}`;
    expect([said.match(/saves the Slack thread to your context library/g)?.length, /saves? a T3 Code thread/.test(said)]).toEqual([2, false]);
    expect([readText(document.querySelector("#what h2")!), linksOf("slack/index.html", document.getElementById("what")!)]).toEqual(["What is Hedge?", [["Install Hedge", "index.html"]]]);
    expect([...document.querySelectorAll("a[href]")].map((link) => link.getAttribute("href")!).filter((href) => href.includes("utm_"))).toEqual([]);
    expect(visibleText(html)).not.toContain("—");
  });

  test("no page repeats an element id", () => {
    for (const [path] of pagesOf(files)) {
      const ids = [...rendered(path).document.querySelectorAll("[id]")].map((element) => element.id);
      expect([path, ids.filter((id, index) => ids.indexOf(id) !== index)]).toEqual([path, []]);
    }
  });

  test("with no script, the add-pack prompt shows only its template, its copy buttons are off, and its T3 Code link leads nowhere", () => {
    const document = rendered("extend/index.html").document;
    expect(readText(document.getElementById("source-text")!)).toBe("/hedge add pack <owner/repo>");
    expect([...document.querySelectorAll('[data-copy="source-text"], [data-copy="share-text"], [data-copy="readme-text"]')].map((button) => button.hasAttribute("disabled"))).toEqual([true, true, true]);
    const t3 = document.getElementById("source-t3")!;
    expect([t3.hasAttribute("href"), t3.getAttribute("aria-disabled")]).toEqual([false, "true"]);
  });

  test("the build-a-pack prompt points the agent at the pack guide, the schema, and the starter pack, and has it run hedge source validate, in its copy box and its T3 Code link", () => {
    const html = page("extend/index.html");
    const prompt = promptOn(html, "author");
    expect(prompt.split("\n")[0]).toBe(`Build a Hedge pack with me. Read https://raw.githubusercontent.com/${data.engineRepo}/main/docs/packs.md and follow it.`);
    for (const words of [`https://raw.githubusercontent.com/${data.engineRepo}/main/docs/pack.schema.json`, `https://github.com/${data.engineRepo}/tree/main/examples/starter-pack`, "`hedge source validate <dir>`", "mcpServers.<name>", "mcp_servers.<name>", "providerInstances.<id>", "https://posthog.github.io/hedge/extend/?repo=<owner/repo>&ref=<sha>"]) expect([words, prompt.includes(words)]).toEqual([words, true]);
    expect(new URL(t3LinkOn(html, "author")).searchParams.get("prompt")).toBe(prompt);
    const docs = rendered("extend/index.html").document.querySelector(".doc-links")!;
    expect(linksOf("extend/index.html", docs).map(([, href]) => href)).toEqual([
      `https://github.com/${data.engineRepo}/blob/main/docs/packs.md`,
      `https://github.com/${data.engineRepo}/blob/main/docs/pack.schema.json`,
      `https://github.com/${data.engineRepo}/tree/main/examples/starter-pack`,
      `https://github.com/${data.engineRepo}/blob/main/docs/adr/0002-custom-packs-and-source-gate.md`,
    ]);
  });

  test("the command line writes the site for a pack source into the folder of --out, and refuses a single HTML file", async () => {
    const source = temp.make("source-");
    mkdirSync(join(source, "packs", "posthog"), { recursive: true });
    writeFileSync(join(source, "packs", "posthog", "pack.json"), JSON.stringify(teamPack().manifest));
    const out = join(temp.make("out-"), "site");
    const run = await spawnAsync(["bun", join(root, "scripts/build-page.ts"), "--audience", "posthog", "--source", source, "--out", out], { cwd: root });
    expect([run.exitCode, run.stderr]).toEqual([0, ""]);
    const written = readFileSync(join(out, "start/index.html"), "utf8");
    expect(visibleText(boxOf(stepOf(written, "prompt")))).toContain("Posthog");
    expect(promptOn(written, "start")).toContain("- Packs on the first setup: pull-requests, orchestration, communication, memory, guards, posthog");
    for (const path of ["packs/index.html", "packs/posthog/index.html", "assets/art/posthog-logo-light.svg", "assets/art/heart-hog.png"]) expect([path, existsSync(join(out, path))]).toEqual([path, true]);
    const single = await spawnAsync(["bun", join(root, "scripts/build-page.ts"), "--out", join(out, "index.html")], { cwd: root });
    expect([single.exitCode, single.stderr.trim()]).toEqual([2, "build-page: --out takes a directory. The site has one HTML file for each route"]);
  });

});

describe("the changelog route", () => {
  const release = (date: string, title: string, highlights: ChangelogHighlight[], fixes?: ChangelogEntry["fixes"]): ChangelogEntry => ({ date, throughCommit: "0123456789abcdef0123456789abcdef01234567", title, summary: "A short summary.", hog: "desk-hog.png", highlights, ...(fixes ? { fixes } : {}) });
  const slack: ChangelogHighlight = { slug: "slack", tag: "Slack", title: "Tag @Hedge in Slack", summary: "Your hub posts *live updates* back.", bullets: ["Run `hedge slack-trigger check`."], hog: "phone-pair-hogs.png", prs: [12, 34], link: { label: "Pair your hub", to: "slack/" }, command: "/slack-pair" };
  const sliders: ChangelogHighlight = { slug: "sliders", tag: "Control", title: "Two controls", summary: "Mode and effort.", hog: "robot-hog.png", prs: [56], link: { label: "See how Hedge works", to: "learn/", fallbackTo: "start/#how-it-works" } };
  const named = (slug: string): ChangelogHighlight => ({ ...slack, slug, title: `The ${slug} card` });
  const older = release("2026-12-08", "The older release", [slack, sliders]);
  const edges = release("2026-11-24", "Slugs that look like other ids", [named("h"), named("fixes"), named("slack"), named("slack-h")], [{ text: "A fix.", prs: [78] }]);
  const fixture = [older, release("2026-12-22", "The newer release", [{ ...slack, title: "Slack again" }]), edges];
  let threeReleases: SiteFiles;
  let oneRelease: SiteFiles;
  beforeAll(async () => {
    [threeReleases, oneRelease] = await Promise.all([buildSite({ ...withLessons(), audience: "public", changelog: fixture }), buildSite({ audience: "public", lessons: [], changelog: [older] })]);
  });
  const documentOf = (site: SiteFiles) => parsePage(page("changelog/index.html", site), `${siteOrigin}/changelog/index.html`).document;

  test("the route says what is new in Hedge, links the full CHANGELOG.md on GitHub, and shows each curated highlight of the first release", () => {
    const document = rendered("changelog/index.html").document;
    expect(document.title).toBe("PostHog Hedge changelog: major updates and fixes");
    expect(document.querySelector("h1")!.textContent.replace(/\s+/g, " ").trim()).toBe("What's new in Hedge.");
    expect(linksOf("changelog/index.html", document.querySelector(".cl-hero .cta")!)).toEqual([["Every change in CHANGELOG.md", `https://github.com/${data.engineRepo}/blob/main/CHANGELOG.md`]]);
    const first = document.getElementById("2026-12-08")!;
    expect(readText(first.querySelector(".cl-cover .cl-pill")!)).toBe("2026-12-08 · Dec 8, 2026 · 8 highlights");
    expect([...first.querySelectorAll(".cl-card h3")].map(readText)).toEqual(["Tag @Hedge in Slack", "Starts on your Mac. Grows over SSH.", "Two controls. You set the pace.", "Review rounds end", "One thread. A whole stack of PRs.", "See what each PR costs", "Bring your own packs", "New homepage. Better lessons."]);
    expect(linksOf("changelog/index.html", first.querySelector(".cl-cover nav")!).map(([, target]) => target)).toEqual([...first.querySelectorAll(".cl-card")].map((card) => `changelog/index.html#${card.id}`));
    expect(linksOf("changelog/index.html", document.getElementById("2026-12-08-learn")!).find(([label]) => label === "See how Hedge works")).toEqual(["See how Hedge works", "learn/index.html"]);
    expect([...first.querySelectorAll(".cl-fixes li")].map((fix) => [...fix.querySelectorAll("a")].map(readText))).toEqual([["#386", "#387"], ["#495", "#611"], ["#574"], ["#646"]]);
  });

  test("one release shows no release bar", () => {
    const document = documentOf(oneRelease);
    expect([[...document.querySelectorAll("article.cl-release")].map((article) => article.id), document.querySelector('nav[aria-label="Releases"]')]).toEqual([["2026-12-08"], null]);
  });

  test("releases show newest first behind a release bar, and the same slug in two releases gets a date-prefixed anchor of its own", () => {
    const document = documentOf(threeReleases);
    expect([...document.querySelectorAll("article.cl-release")].map((article) => article.id)).toEqual(["2026-12-22", "2026-12-08", "2026-11-24"]);
    expect(linksOf("changelog/index.html", document.querySelector('nav[aria-label="Releases"]')!)).toEqual([["Dec 22, 2026", "changelog/index.html#2026-12-22"], ["Dec 8, 2026", "changelog/index.html#2026-12-08"], ["Nov 24, 2026", "changelog/index.html#2026-11-24"]]);
    const cards = [...document.querySelectorAll(".cl-card")].filter((card) => !card.id.startsWith("2026-11-24"));
    expect(cards.map((card) => card.id)).toEqual(["2026-12-22-slack", "2026-12-08-slack", "2026-12-08-sliders"]);
    expect(cards.map((card) => [card.querySelector(".cl-anchor")!.getAttribute("href"), card.querySelector(".cl-anchor")!.getAttribute("aria-label")])).toEqual([["#2026-12-22-slack", "Link to Slack again"], ["#2026-12-08-slack", "Link to Tag @Hedge in Slack"], ["#2026-12-08-sliders", "Link to Two controls"]]);
    expect(localTargets("changelog/index.html", page("changelog/index.html", threeReleases)).filter((target) => !(target in threeReleases))).toEqual([]);
  });

  test("slugs that look like the ids of headings and fixes repeat no id, and each card keeps its public anchor", () => {
    const document = documentOf(threeReleases);
    const ids = [...document.querySelectorAll("[id]")].map((element) => element.id);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
    expect(["2026-11-24-h", "2026-11-24-fixes", "2026-11-24-slack", "2026-11-24-slack-h"].map((id) => readText(document.getElementById(id)!.querySelector("h3")!))).toEqual(["The h card", "The fixes card", "The slack card", "The slack-h card"]);
    expect(readText(document.getElementById("2026-11-24")!.querySelector(".cl-fixes h3")!)).toBe("Notable fixes");
  });

  test("a card shows its command as plain code with no copy button, its emphasis, and its pull requests behind a disclosure", () => {
    const document = documentOf(threeReleases);
    const card = document.getElementById("2026-12-08-slack")!;
    expect([...document.querySelectorAll("main button")].map(readText)).toEqual([]);
    expect(readText(card.querySelector("code.cl-cmd")!)).toBe("/slack-pair");
    expect(card.querySelector(".cl-summary em")!.textContent).toBe("live updates");
    expect(card.querySelector(".cl-bullets code")!.textContent).toBe("hedge slack-trigger check");
    expect(readText(card.querySelector("details.cl-prs summary")!)).toBe("2 PRs");
    expect(linksOf("changelog/index.html", card.querySelector("details.cl-prs")!)).toEqual([["#12", `https://github.com/${data.engineRepo}/pull/12`], ["#34", `https://github.com/${data.engineRepo}/pull/34`]]);
  });

  test("changelog art that no other page uses is copied into assets/art", () => {
    expect(["assets/art/robot-hog.png" in threeReleases, "assets/art/robot-hog.png" in files]).toEqual([true, true]);
    expect(page("changelog/index.html", threeReleases)).toContain('src="../assets/art/robot-hog.png"');
  });

  test("a link to the lessons falls back to its second route when the build has no lessons", () => {
    const linkOf = (site: SiteFiles) => linksOf("changelog/index.html", documentOf(site).getElementById("2026-12-08-sliders")!).find(([label]) => label === "See how Hedge works");
    expect([linkOf(threeReleases), linkOf(oneRelease)]).toEqual([["See how Hedge works", "learn/index.html"], ["See how Hedge works", "start/index.html#how-it-works"]]);
    expect(rendered("start/index.html").document.getElementById("how-it-works")).not.toBeNull();
  });

  test("a link to a page or an anchor the site does not have stops the build", async () => {
    const broken = (to: string) => buildSite({ audience: "public", lessons: [], changelog: [release("2026-12-08", "Broken", [{ ...slack, link: { label: "Nowhere", to } }])] });
    await expect(broken("nowhere/")).rejects.toThrow("changelog/2026-12-08.json: the link of slack leads to no page of the site: nowhere/");
    await expect(broken("start/#no-such-anchor")).rejects.toThrow("changelog/2026-12-08.json: the link of slack leads to no #no-such-anchor on start/index.html");
  });

  test("only the changelog route carries the changelog styles, and with no release the site has no changelog route or link", async () => {
    const window = rendered("changelog/index.html");
    expect(window.getComputedStyle(window.document.querySelector(".cl-card")!).display).toBe("grid");
    const none = await buildSite({ audience: "public", lessons: [], changelog: [] });
    expect([Object.keys(none).some((path) => path.startsWith("changelog/")), Object.values(none).some((content) => typeof content === "string" && content.includes("changelog/"))]).toEqual([false, false]);
  });

  describe("scenes", () => {
    const chat: ChangelogScene = { kind: "chat", channel: "team-web", views: [{ label: "Private", note: "Only you see it.", messages: [{ sender: "Sam", avatar: "S", text: "@Hedge CSV export breaks" }] }, { label: "Visible", messages: [{ sender: "Sam", avatar: "S", text: "@Hedge CSV export breaks" }, { sender: "Hedge", badge: "APP", avatar: "H", tone: "bot", text: "On it.", status: { tone: "ok", text: "PR ready" }, reply: true }] }] };
    const stops: ChangelogScene = { kind: "stops", mode: "sliders", tracks: [{ label: "Mode", hint: "how much", defaultIndex: 1, stops: [{ label: "Supervised", detail: "Asks." }, { label: "Auto", detail: "Decides." }, { label: "Full", detail: "Merges." }] }] };
    const lessons = { to: "learn/tour/", fallbackTo: "start/#how-it-works" };
    const preview: ChangelogScene = { kind: "preview", url: "example.test", headline: "Ship it", cta: { label: "Set up on your Mac", to: "start/" }, cards: [{ eyebrow: "Lesson 1", title: "The tour", link: lessons }] };
    const withScene = (slug: string, scene: ChangelogScene, title = `The ${slug} card`): ChangelogHighlight => ({ ...slack, slug, title, scene });
    const twin = (date: string) => release(date, `Release ${date}`, [withScene("slack", chat), withScene("sliders", stops), withScene("learn", preview)]);
    let twins: SiteFiles;
    let twinsWithoutLessons: SiteFiles;
    beforeAll(async () => {
      [twins, twinsWithoutLessons] = await Promise.all([buildSite({ ...withLessons(), audience: "public", changelog: [twin("2026-12-08"), twin("2026-12-22")] }), buildSite({ audience: "public", lessons: [], changelog: [twin("2026-12-08")] })]);
    });
    const options = (card: Element) => [...card.querySelectorAll("label.cl-sc-opt")];
    const optionOf = (card: Element, label: string) => options(card).find((option) => readText(option) === label)! as unknown as { click: () => void };
    const chosen = (card: Element) => options(card).filter((option) => (option.querySelector("input") as HTMLInputElement).checked).map(readText);

    test("two releases that share the slug slack repeat no id, and a choice in one leaves the other as it was", () => {
      const window = parsePage(page("changelog/index.html", twins), `${siteOrigin}/changelog/index.html`);
      const document = window.document;
      const ids = [...document.querySelectorAll("[id]")].map((element) => element.id);
      expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
      const card = (id: string) => document.getElementById(id)!;
      const shownViews = (id: string) => [...card(id).querySelectorAll(".cl-sc-view")].map((view) => readText(view).length > 0 && isShown(window, view));
      expect([shownViews("2026-12-22-slack"), shownViews("2026-12-08-slack")]).toEqual([[true, false], [true, false]]);
      optionOf(card("2026-12-08-slack"), "Visible").click();
      optionOf(card("2026-12-08-sliders"), "Full").click();
      expect(["2026-12-22-slack", "2026-12-08-slack", "2026-12-22-sliders", "2026-12-08-sliders"].map((id) => chosen(card(id)))).toEqual([["Private"], ["Visible"], ["Auto"], ["Full"]]);
      const sliders = card("2026-12-08-sliders");
      expect([...sliders.querySelectorAll("input")].map((input) => document.getElementById(input.getAttribute("aria-describedby")!)!.textContent)).toEqual(["Asks.", "Decides.", "Merges."]);
    });

    test("a preview links its lesson cards to the lesson when the build has it and to the fallback when it does not, and a broken anchor stops the build", async () => {
      const previewLinks = (site: SiteFiles) => linksOf("changelog/index.html", documentOf(site).querySelector('[id="2026-12-08-learn"] .cl-scene')!);
      expect(previewLinks(twins)).toEqual([["Set up on your Mac", "start/index.html"], ["Lesson 1 The tour", "learn/tour/index.html"]]);
      expect(previewLinks(twinsWithoutLessons)).toEqual([["Set up on your Mac", "start/index.html"], ["Lesson 1 The tour", "start/index.html#how-it-works"]]);
      const broken = (scene: ChangelogScene) => buildSite({ audience: "public", lessons: [], changelog: [release("2026-12-08", "Broken", [withScene("learn", scene)])] });
      await expect(broken({ ...preview, cta: { label: "Go", to: "start/#no-such-anchor" } })).rejects.toThrow("changelog/2026-12-08.json: the link of learn leads to no #no-such-anchor on start/index.html");
      await expect(broken({ ...preview, cards: [{ eyebrow: "Lesson 9", title: "Gone", link: { to: "learn/gone/" } }] })).rejects.toThrow("changelog/2026-12-08.json: the link of learn leads to no page of the site: learn/gone/");
    });

    test("the first release's lesson cards fall back to how it works in a build without those lessons", () => {
      const links = linksOf("changelog/index.html", rendered("changelog/index.html").document.querySelector('[id="2026-12-08-learn"] .cl-scene')!);
      expect(links.map(([, target]) => target)).toEqual(["start/index.html", "start/index.html#how-it-works", "start/index.html#how-it-works", "start/index.html#how-it-works"]);
    });

    test("all six scene kinds escape every text they show, and scenes add no copy button and no script", async () => {
      const bad = '<img src=x onerror="alert(1)">';
      const route = { to: "start/" };
      const scenes = [
        { kind: "chat", channel: bad, views: [{ label: bad, note: bad, messages: [{ sender: bad, badge: bad, avatar: bad, text: bad, status: { tone: "ok", text: bad } }] }, { label: "Two", messages: [{ sender: "Sam", avatar: "S", text: "Hi" }] }] },
        { kind: "nodes", center: { title: bad, sub: bad }, targets: [{ title: bad, sub: bad, detail: bad }, { title: bad, sub: bad, detail: bad }] },
        { kind: "stops", mode: "sliders", tracks: [{ label: bad, hint: bad, defaultIndex: 0, stops: [{ label: bad, detail: bad }, { label: bad, detail: bad }] }] },
        { kind: "stops", mode: "cap", steps: [bad, bad, bad], levels: [{ label: bad, cap: 1, detail: bad }, { label: bad, cap: 2, detail: bad }], defaultIndex: 0, doneLabel: bad, checks: [bad] },
        { kind: "list", prompt: { prefix: bad, text: bad }, rows: [{ title: bad, sub: bad }], modes: [{ label: bad, note: bad, states: [{ tone: "warn", text: bad }] }, { label: bad, note: bad, states: [{ tone: "ok", text: bad }] }], panelLabel: bad },
        { kind: "list", tiles: [{ label: bad, accent: true }], panelLabel: bad, checks: [bad], badge: { tone: "ok", text: bad } },
        { kind: "bars", heading: bad, caption: bad, rows: [{ label: bad, width: 50 }], badge: bad },
        { kind: "preview", url: bad, headline: bad, cta: { label: bad, ...route }, cards: [{ eyebrow: bad, title: bad, link: route }, { eyebrow: bad, title: bad }] },
      ];
      const raw = { throughCommit: "0123456789abcdef0123456789abcdef01234567", title: "Unsafe", summary: "A short summary.", hog: "desk-hog.png", highlights: scenes.map((scene, index) => ({ slug: `s${index}`, tag: "Tag", title: `Card ${index}`, summary: "Summary.", hog: "robot-hog.png", prs: [12], scene })) };
      const site = await buildSite({ audience: "public", lessons: [], changelog: [parseChangelogEntry("2026-12-08", raw)] });
      const document = documentOf(site);
      const shown = [...document.querySelectorAll(".cl-scene")];
      expect(shown.length).toBe(8);
      expect(document.querySelectorAll(".cl-scene img, .cl-scene script, .cl-scene [onerror]").length).toBe(0);
      for (const scene of shown) expect(readText(scene).split(bad).length > 2).toBe(true);
      expect([...document.querySelectorAll("main button, main [data-copy]")].length).toBe(0);
      const scripts = (source: ReturnType<typeof documentOf>) => [...source.querySelectorAll("script")].map((script) => [script.getAttribute("src"), script.textContent]);
      expect(scripts(document)).toEqual(scripts(documentOf(oneRelease)));
    });

    test("a release with a version shows it before its date", async () => {
      const site = await buildSite({ audience: "public", lessons: [], changelog: [{ ...release("2026-12-08", "Tagged", [slack]), version: "v1.2.3" }] });
      expect(readText(documentOf(site).querySelector(".cl-cover .cl-pill")!)).toBe("v1.2.3 2026-12-08 · Dec 8, 2026 · 1 highlight");
    });
  });
});

