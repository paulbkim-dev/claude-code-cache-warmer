import { expect, test } from "claude-code/testing";

import {
  MINUTE,
  OPUS,
  SESSION_ID,
  START,
  mountPane,
  near,
  start,
  toggle,
  turnUsage,
  world,
} from "./world";

const clear = {
  reason: "clear",
  sessionId: "s1",
  resume: { id: "s1" },
} as const;

test("each menu item opens its page, Back returns to the menu, and reopening starts there", async ($, on) => {
  world(on, { HOME: "/home/t" });
  await start($);
  await toggle($);
  const pane = await mountPane($, "terminal");
  expect(
    await pane.find({
      text: "github.com/paulbkim-dev/claude-code-cache-warmer",
    }),
  ).toBeDefined();
  expect(await pane.find({ type: "Link" })).toBeUndefined();
  for (const [key, title] of [
    ["config", "Configuration"],
    ["analytics", "Analytics"],
  ] as const) {
    await pane.press({ key: `menu:${key}` });
    expect(await pane.find({ text: title })).toBeDefined();
    expect(await pane.find({ key: "back" })).toMatchObject({
      props: { plain: true, autoFocus: true },
    });
    await pane.press({ key: "back" });
    expect(await pane.find({ text: "Cache Warmer" })).toBeDefined();
  }
  await pane.press({ key: "menu:config" });
  await toggle($);
  await toggle($);
  expect(await pane.find({ key: "menu:config" })).toMatchObject({
    props: { autoFocus: true },
  });
  await pane.unmount();
});

test(
  "the idle limit stops warming after that many idle refreshes; + raises it",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, configSets, forks, prompt } = world(on);
    await start($);
    await prompt($, "t1");
    await clock.advance(60 * MINUTE);
    expect(forks).toHaveLength(5);
    const pane = await mountPane($, "terminal");
    expect(
      await pane.find({ text: /^Stopped: 5 idle refreshes reached\./ }),
    ).toBeDefined();
    await pane.press({ key: "menu:config" });
    // 5 * 4m30s + 5m, and 5 * 54m + 1h.
    expect(await pane.find({ text: "  covers 27m30s idle" })).toBeDefined();
    expect(await pane.find({ text: "  covers 5h30m idle" })).toBeDefined();
    await pane.press({ key: "idle:5m:+" });
    expect(configSets).toEqual([{ key: "cache-warmer.idle5m", value: 6 }]);
    expect(await pane.find({ text: "  covers 32m idle" })).toBeDefined();
    await pane.unmount();
    await prompt($, "t2");
    await clock.advance(60 * MINUTE);
    expect(forks).toHaveLength(11);
  },
);

test(
  "the Global default lifetime saves even when locked; this session follows only while unlocked",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { configSets, envSets, prompt } = world(on);
    on("session.end", (_, e) => ({ sessionId: e.sessionId }));
    await start($);
    await prompt($, "t1");
    const pane = await mountPane($, "terminal");
    await pane.press({ key: "menu:config" });
    await pane.press({ key: "toggle:default" });
    expect(configSets).toEqual([{ key: "cache-warmer.ttl", value: "1h" }]);
    expect(await pane.find({ key: "toggle:default" })).toMatchObject({
      props: { label: "○ 5m  ● 1h" },
    });
    expect(
      await pane.find({ text: /^Enter switches a setting\./ }),
    ).toBeDefined();
    // /config saves it too, without the refusal 0.5 gave.
    const answer = await $.config.set({
      key: "cache-warmer.ttl",
      value: "5m",
      previous: "1h",
      provider: { plugin: "cache-warmer", tier: "user" },
      origin: { kind: "composer" },
    });
    expect(answer.deny).toBeUndefined();
    expect(await pane.find({ key: "toggle:default" })).toMatchObject({
      props: { label: "● 5m  ○ 1h" },
    });
    expect(envSets).toEqual([["CLAUDE_CODE_PROMPT_CACHE_TTL", "5m"]]);
    // /clear starts a new session, which takes the saved default; unlocked, a new default applies at once.
    await pane.press({ key: "toggle:default" });
    expect(envSets).toEqual([["CLAUDE_CODE_PROMPT_CACHE_TTL", "5m"]]);
    await $.session.end(clear);
    expect(envSets).toEqual([
      ["CLAUDE_CODE_PROMPT_CACHE_TTL", "5m"],
      ["CLAUDE_CODE_PROMPT_CACHE_TTL", "1h"],
    ]);
    await pane.press({ key: "toggle:default" });
    expect(envSets.at(-1)).toEqual(["CLAUDE_CODE_PROMPT_CACHE_TTL", "5m"]);
    await pane.unmount();
  },
);

test(
  "analytics credit a kept prompt with the tokens it read, count unkept and forgotten fees, and add $.store's all-time totals",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const since = Date.UTC(2026, 8, 1);
    const { clock, prompt, stored } = world(on, {}, [], {
      allTime: {
        since,
        refreshes: 10,
        costUsd: 1,
        wastedUsd: 0.25,
        kept: 2,
        keptUsd: 3,
      },
    });
    on("session.end", (_, e) => ({ sessionId: e.sessionId }));
    await start($);
    await prompt($, "t1");
    // One refresh at 4m30s; the prompt at 4m40s came within the lifetime, so its fee is wasted.
    await clock.advance(280_000);
    await prompt($, "t2");
    // Refreshes at 9m10s and 13m40s; the prompt at 14m40s reads 150k tokens: 150k * ($5 - $0.20) / 1M.
    await clock.advance(10 * MINUTE);
    await prompt($, "t3", turnUsage(OPUS, 150_000, 50_000));
    const pane = await mountPane($, "terminal");
    await pane.press({ key: "menu:analytics" });
    for (const row of [
      /^ +This session +All time$/,
      /^Refreshes +3 +13$/,
      /^Warming fee +\$0\.13 +\$1\.13$/,
      /^ {2}no kept prompt +\$0\.04 +\$0\.29$/,
      /^Prompts kept +1 +3$/,
      /^Rewrites avoided +\$0\.72 +\$3\.72$/,
      /^Net saved +\$0\.59 +\$2\.59$/,
    ])
      expect(await pane.find({ text: row })).toBeDefined();
    expect(
      await pane.find({ text: "All time since 2026-09-01" }),
    ).toBeDefined();
    // A refresh and then /clear: no prompt will judge that chain, so its fee is wasted now.
    await clock.advance(270_000);
    await $.session.end(clear);
    expect(
      await pane.find({ text: /^ {2}no kept prompt +\$0\.09 +\$0\.34$/ }),
    ).toBeDefined();
    expect(stored.get("allTime")).toMatchObject({
      since,
      refreshes: 14,
      kept: 3,
    });
    await pane.unmount();
  },
);

test("analytics at 1h compare with a 5m cache: a gap the 1h cache bridged counts, its write premium is charged, and a kept prompt avoided a 5m rewrite", async ($, on) => {
  const since = Date.UTC(2026, 8, 1);
  // Totals saved before 0.14 have no bridged or premium fields; they count from zero.
  const { clock, prompt } = world(on, {}, [], {
    allTime: {
      since,
      refreshes: 0,
      costUsd: 0,
      wastedUsd: 0,
      kept: 0,
      keptUsd: 0,
    },
  });
  await start($);
  // Each request writes 1k tokens at 1h: 1k * ($8 - $5) / 1M = $0.003 over a 5m write, three times.
  await prompt($, "t1");
  // 30 minutes later, before the 54m refresh: a 5m cache would have expired, so 199k * ($5 - $0.20) / 1M is bridged.
  await clock.advance(30 * MINUTE);
  await prompt($, "t2");
  // One refresh at 54m keeps the cache for the prompt at 61m, which avoids the same $0.9552 at the 5m price.
  await clock.advance(61 * MINUTE);
  await prompt($, "t3");
  const pane = await mountPane($, "terminal");
  await pane.press({ key: "menu:analytics" });
  for (const row of [
    /^Refreshes +1 +1$/,
    /^Prompts kept +1 +1$/,
    /^Rewrites avoided +\$0\.96 +\$0\.96$/,
    /^1h gaps bridged +\$0\.96 +\$0\.96$/,
    /^1h write premium +\$0\.0090 +\$0\.0090$/,
    // $0.9552 + $0.9552 - $0.0439 fee - $0.009 premium.
    /^Net saved +\$1\.86 +\$1\.86$/,
  ])
    expect(await pane.find({ text: row })).toBeDefined();
  await pane.unmount();
});

test(
  "the Debug mode item toggles in place; while on, a JSON line per refresh and per stop goes to the session's log",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, files, prompt, writes } = world(on, { HOME: "/home/t" });
    on("session.end", (_, e) => ({ sessionId: e.sessionId }));
    await start($);
    await prompt($, "t1");
    await clock.advance(270_000);
    expect(writes).toHaveLength(0);
    const path = `/home/t/.claude/cache-warmer/debug/${SESSION_ID}.jsonl`;
    const pane = await mountPane($, "terminal");
    await pane.press({ key: "menu:debug" });
    expect(await pane.find({ text: "› Debug mode · on" })).toBeDefined();
    expect(await pane.find({ key: "back" })).toBeUndefined();
    expect(await pane.find({ text: `Log: ${path}` })).toBeDefined();
    await clock.advance(270_000);
    await $.session.end(clear);
    expect(writes.map((one) => one.path)).toEqual([path, path]);
    const lines = (files.get(path) ?? "").trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    const [refresh, stop] = lines.map((line) => JSON.parse(line));
    expect(refresh).toMatchObject({
      at: new Date(START + 540_000).toISOString(),
      model: OPUS,
      result: "warmed",
      phase: "idle",
      ttl: "5m",
      usage: { cacheRead: 199_990, cacheWrite: 30, output: 182 },
    });
    near(refresh.costUsd, 0.043852);
    expect(stop).toEqual({
      at: new Date(START + 540_000).toISOString(),
      reason: "conversation cleared",
    });
    await pane.press({ key: "menu:debug" });
    expect(await pane.find({ text: "› Debug mode · off" })).toBeDefined();
    expect(await pane.find({ text: /^Log: / })).toBeUndefined();
    await pane.unmount();
  },
);

test(
  "the debug table under the menu keeps the newest rows that fit the pane, aligned in columns",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, forks, prompt } = world(on, { CLAUDE_CONFIG_DIR: "/c" });
    await start($);
    await prompt($, "t1");
    await clock.advance(30 * MINUTE);
    expect(forks).toHaveLength(5);
    const rowsIn = async (pane: Awaited<ReturnType<typeof mountPane>>) =>
      (await pane.findAll({ type: "Text", text: /  warmed  / })).map(
        (one) => one.text,
      );
    // The menu's six rows, the repository's two, the stop reason's two, the log path and the column names leave three of 15; Clawd would need eight.
    const narrow = await mountPane($, "terminal", {
      columns: 40,
      bodyRows: 15,
    });
    await narrow.press({ key: "menu:debug" });
    expect(
      await narrow.find({
        text: /^ {3}ago {2}result {4}read {2}write {2}out {3}cost {2}saves$/,
      }),
    ).toBeDefined();
    expect(await rowsIn(narrow)).toEqual([
      "16m30s  warmed  200.0k     30  182  $0.04  $0.92",
      "   12m  warmed  200.0k     30  182  $0.04  $0.92",
      " 7m30s  warmed  200.0k     30  182  $0.04  $0.92",
    ]);
    await narrow.unmount();
    const none = await mountPane($, "terminal", { columns: 40, bodyRows: 11 });
    expect(
      await none.find({ text: "Log: /c/cache-warmer/debug/s-test.jsonl" }),
    ).toBeDefined();
    expect(await rowsIn(none)).toHaveLength(0);
    await none.unmount();
  },
);

test(
  "a refresh that settles while a prompt runs starts the new chain, and any session ending settles its fee",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, prompt, stored } = world(on);
    on("session.end", (_, e) => ({ sessionId: e.sessionId }));
    await start($);
    await prompt($, "t1");
    await clock.advance(6 * MINUTE);
    await $.turn.start({ text: "x", turnId: "t2" });
    for await (const _ of $.turn.step({
      turnId: "t2",
      index: 0,
      model: OPUS,
      messageCount: 1,
    }))
      // The 9m refresh lands while the 6m request runs; that prompt keeps the 4m30s chain.
      await clock.advance(4 * MINUTE);
    await $.session.end({
      reason: "prompt_input_exit",
      sessionId: "s1",
      resume: { id: "s1" },
    });
    expect(stored.get("allTime")).toMatchObject({ refreshes: 2, kept: 1 });
    // SAFETY: the mod stores an AllTime under allTime, as the match above checks.
    near((stored.get("allTime") as { wastedUsd: number }).wastedUsd, 0.043852);
  },
);

test(
  "an idle limit set through /config applies to the refresh already scheduled",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, forks, prompt } = world(on);
    await start($);
    await prompt($, "t1");
    await $.config.set({
      key: "cache-warmer.idle5m",
      value: 0,
      previous: 5,
      provider: { plugin: "cache-warmer", tier: "user" },
      origin: { kind: "composer" },
    });
    await clock.advance(10 * MINUTE);
    expect(forks).toHaveLength(0);
  },
);

test("debug mode can be turned off when the debug log directory is unavailable", async ($, on) => {
  world(on);
  await start($);
  const pane = await mountPane($, "terminal");
  await pane.press({ key: "menu:debug" });
  expect(await pane.find({ text: "Log: unavailable" })).toBeDefined();
  await pane.press({ key: "menu:debug" });
  expect(await pane.find({ text: "› Debug mode · off" })).toBeDefined();
  expect(await pane.find({ text: "Log: unavailable" })).toBeUndefined();
  await pane.unmount();
});

test("bridged savings use the whole prompt's price tier and credit only tokens read", async ($, on) => {
  const { clock, prompt, stored } = world(on);
  await start($);
  await prompt($, "t1", turnUsage("claude-haiku-5-5", 90_000, 20_000));
  await clock.advance(30 * MINUTE);
  await prompt($, "t2", turnUsage("claude-haiku-5-5", 90_000, 20_000));
  // $0.625 write - $0.05 read per million in the long tier.
  near((stored.get("allTime") as { bridgedUsd: number })?.bridgedUsd, 0.05175);
});

test("kept savings use the whole prompt's price tier and credit only tokens read", { options: { ttl: "5m" } }, async ($, on) => {
  const { clock, prompt, stored, replies, forks, setTurnUsage } = world(on);
  const haiku = turnUsage("claude-haiku-5-5", 90_000, 20_000);
  await start($);
  replies.push({ isAnswered: true, text: "ok", usage: {
    input_tokens: 0, output_tokens: 5,
    cache_read_input_tokens: 110_000, cache_creation_input_tokens: 0,
  } });
  await $.turn.start({ text: "x", turnId: "t1" });
  setTurnUsage(haiku);
  for await (const _ of $.turn.step({ turnId: "t1", index: 0, model: haiku.model, messageCount: 1 })) {}
  await clock.advance(6 * MINUTE);
  expect(forks).toHaveLength(1);
  await prompt($, "t2", haiku);
  expect(stored.get("allTime")).toMatchObject({ kept: 1 });
  near((stored.get("allTime") as { keptUsd: number })?.keptUsd, 0.05175);
});

test(
  "a fork waits for the replacement anchor write before dispatching",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, forks, prompt, stored } = world(on);
    on("session.end", (_, e) => ({ sessionId: e.sessionId }));
    let release: () => void = () => undefined;
    let isHeld = false;
    let heldOnce = false;
    const secondAt = START + 6 * MINUTE;
    on("state.set", async (_, e, next) => {
      const value = e.value;
      if (e.key === "warming" && value && typeof value === "object" && "anchor" in value) {
        const { anchor } = value;
        if (
          anchor && typeof anchor === "object" && "at" in anchor &&
          anchor.at === secondAt && !heldOnce
        ) {
          heldOnce = true;
          await new Promise<void>((resolve) => {
            isHeld = true;
            release = resolve;
          });
        }
      }
      return next(e);
    });
    await start($);
    await prompt($, "t1");
    await clock.advance(6 * MINUTE);
    const second = prompt($, "t2");
    await clock.advance(0);
    expect(isHeld).toBe(true);
    await clock.advance(3 * MINUTE);
    expect(forks).toHaveLength(1);
    release();
    await second;
    await clock.advance(90_000 - 1);
    expect(forks).toHaveLength(1);
    await clock.advance(1);
    expect(forks).toHaveLength(2);
    await $.session.end({
      reason: "prompt_input_exit",
      sessionId: "s1",
      resume: { id: "s1" },
    });
    const allTime = stored.get("allTime");
    expect(allTime).toMatchObject({ refreshes: 2, kept: 1 });
    near((allTime as { wastedUsd: number }).wastedUsd, 0.043852);
  },
);
