import { expect, test } from "claude-code/testing";

import {
  OPUS,
  SONNET,
  MINUTE,
  START,
  turnUsage,
  world,
  start,
  mountPane,
  mountBand,
  toggle,
} from "./world";

test(
  "a response schedules a fork at 90% of the lifetime; the band shows its lifetime, cost and saving, holds still while idle and goes at the next prompt",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { appended, blits, clock, envSets, forks, logged, prompt } =
      world(on);
    await start($);
    expect(envSets).toEqual([["CLAUDE_CODE_PROMPT_CACHE_TTL", "5m"]]);
    await prompt($, "t1");
    await clock.advance(270_000 - 1);
    expect(forks).toHaveLength(0);
    await clock.advance(1);
    expect(forks).toHaveLength(1);
    expect(forks[0]).toMatch(/^\[cache-warmer\] /);
    const band = await mountBand($);
    expect(
      (await band.find({ type: "Text", text: /^☕ cache warmer / }))?.text,
    ).toBe(
      "☕ cache warmer 5m every 4m30s · Cache warmed · read 200.0k · $0.04 · saves $0.92 vs rewrite",
    );
    expect(await band.find({ type: "Raster" })).toBeDefined();
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatch(/^☕ 5m · Cache warmed · /);
    expect(logged).toEqual([]);
    await clock.advance(5000);
    expect(
      (await band.find({ type: "Text", text: /^☕ cache warmer / }))?.text,
    ).toMatch(/· Cache warmed ·/);
    expect(await band.find({ type: "Raster" })).toBeDefined();
    const painted = blits.length;
    await clock.advance(1000);
    expect(blits).toHaveLength(painted);
    await clock.advance(264_000);
    expect(forks).toHaveLength(2);
    await prompt($, "t2");
    expect(
      await band.find({ type: "Text", text: /^☕ cache warmer / }),
    ).toBeUndefined();
    expect(await band.find({ text: "engine band" })).toBeDefined();
    await band.unmount();
  },
);

test(
  "idle warming stops after five idle refreshes; a prompt within their reach counts as kept",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, forks, opened, panes, prompt } = world(on);
    await start($);
    await prompt($, "t1");
    // Refreshes at 4m30s intervals; the fifth, at 22m30s, reaches the default idle limit.
    await clock.advance(25 * MINUTE);
    expect(forks).toHaveLength(5);
    // Its warning holds until the next prompt, with the cache's expiry 5m after it.
    const band = await mountBand($);
    const expiresAt = new Date(START + 27.5 * MINUTE)
      .toTimeString()
      .slice(0, 5);
    expect(
      (await band.find({ type: "Text", text: /^☕ cache warmer / }))?.text,
    ).toBe(
      `☕ cache warmer 5m every 4m30s · Warming stopped · all 5 idle refreshes used · cache expires at ${expiresAt}`,
    );
    await band.unmount();
    await toggle($);
    const stopped = await mountPane($, "terminal");
    expect(
      await stopped.find({
        text: "Stopped: 5 idle refreshes reached. The next prompt restarts warming.",
      }),
    ).toBeDefined();
    await stopped.unmount();
    await toggle($);
    await prompt($, "t2", turnUsage(OPUS, 200_000, 50));
    expect((await toggle($)).text).toBe("Cache warmer opened.");
    expect(opened.at(-1)).toEqual({
      id: "cache-warmer",
      title: "Cache warmer",
      rows: 14,
      focus: true,
      closeOnEscape: true,
    });
    for (const surface of ["terminal", "desktop"] as const) {
      const pane = await mountPane($, surface);
      expect(
        await pane.find({
          text: /^Next refresh in 4m30s · idle · expected saving \$0\.10$/,
        }),
      ).toBeDefined();
      await pane.press({ key: "menu:analytics" });
      // Five refreshes cost 5 * $0.043852; the kept prompt read 200k tokens, a $0.96 rewrite avoided.
      for (const row of [
        /^Refreshes +5 +5$/,
        /^Warming fee +\$0\.22 +\$0\.22$/,
        /^Prompts kept +1 +1$/,
        /^Rewrites avoided +\$0\.96 +\$0\.96$/,
        /^Net saved +\$0\.74 +\$0\.74$/,
      ])
        expect(await pane.find({ text: row })).toBeDefined();
      await pane.press({ key: "back" });
      await pane.unmount();
    }
    // A pane that lost the keyboard takes it back instead of closing.
    panes.set("cache-warmer", false);
    expect((await toggle($)).text).toBe("Cache warmer focused.");
    expect(opened.at(-1)).toMatchObject({ focus: true });
    expect((await toggle($)).text).toBe("Cache warmer closed.");
    expect(panes.size).toBe(0);
  },
);

test(
  "a request that cached nothing, as with prompt caching off, gets no refresh, and the pane says why",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, forks, prompt } = world(on);
    await start($);
    await prompt($, "t1", { ...turnUsage(OPUS, 0, 0), input_tokens: 200_000 });
    await clock.advance(30 * MINUTE);
    expect(forks).toHaveLength(0);
    const pane = await mountPane($, "terminal");
    expect(
      await pane.find({ text: /^Stopped: the last request cached nothing\./ }),
    ).toBeDefined();
    await pane.unmount();
  },
);

test(
  "a small running prompt is not worth a refresh, and the pane says why",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, forks, prompt } = world(on);
    await start($);
    await prompt($, "t1", turnUsage(SONNET, 19_000, 1000));
    await clock.advance(10 * MINUTE);
    expect(forks).toHaveLength(0);
    const pane = await mountPane($, "terminal");
    expect(
      await pane.find({
        text: /^Stopped: 20\.0k tokens is below the 22\.6k break-even on claude-sonnet-5-5 at 5m \(run\)\./,
      }),
    ).toBeDefined();
    await pane.unmount();
  },
);

test(
  "a refresh that found the cache expired stops warming until the next prompt, even when the turn ends",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, forks, replies } = world(on);
    await start($);
    replies.push({
      isAnswered: true,
      text: "ok",
      usage: {
        input_tokens: 16,
        output_tokens: 4,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 200_000,
      },
    });
    await $.turn.start({ text: "x", turnId: "t1" });
    for await (const _ of $.turn.step({
      turnId: "t1",
      index: 0,
      model: OPUS,
      messageCount: 1,
    })) {
      // drain the stream
    }
    await clock.advance(270_000);
    expect(forks).toHaveLength(1);
    await $.turn.complete({
      answer: "ACK",
      durationMs: 5,
      isAborted: false,
      turnId: "t1",
      reason: "answer",
    });
    await clock.advance(10 * MINUTE);
    expect(forks).toHaveLength(1);
    const pane = await mountPane($, "terminal");
    expect(
      await pane.find({ text: /^Stopped: cache had expired\./ }),
    ).toBeDefined();
    await pane.unmount();
  },
);

test(
  "a refresh the API refused names the error and its status in the band",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, prompt, replies } = world(on);
    await start($);
    replies.push({
      isAnswered: false,
      reason: "api-error",
      status: 429,
      error: "rate_limit",
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    });
    await prompt($, "t1");
    await clock.advance(270_000);
    const band = await mountBand($);
    expect(
      (await band.find({ type: "Text", text: /^☕ cache warmer / }))?.text,
    ).toBe(
      "☕ cache warmer 5m every 4m30s · Cache refresh failed · rate_limit 429 · read 0 · $0.00",
    );
    await band.unmount();
  },
);

test(
  "a turn that ends while a refresh settles waits for it instead of forking again",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, forks, holdStoreSet } = world(on);
    await start($);
    let release: () => void = () => undefined;
    holdStoreSet(
      () =>
        new Promise((resolve) => {
          release = () => resolve();
        }),
    );
    await $.turn.start({ text: "x", turnId: "t1" });
    for await (const _ of $.turn.step({
      turnId: "t1",
      index: 0,
      model: OPUS,
      messageCount: 1,
    })) {
      // drain the stream
    }
    // The refresh's fork answered; recording it waits on the held store write.
    await clock.advance(270_000);
    expect(forks).toHaveLength(1);
    await $.turn.complete({
      answer: "ACK",
      durationMs: 5,
      isAborted: false,
      turnId: "t1",
      reason: "answer",
    });
    await clock.advance(1);
    expect(forks).toHaveLength(1);
    release();
    await clock.advance(270_000);
    expect(forks).toHaveLength(2);
  },
);

test(
  "a failed all-time save is logged, and warming and later saves go on",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, forks, holdStoreSet, logged, prompt, stored } = world(on);
    await start($);
    await prompt($, "t1");
    holdStoreSet(() => Promise.reject(new Error("store write failed")));
    await clock.advance(270_000);
    expect(
      logged.some((line) =>
        line.startsWith("Cache warmer could not save its all-time totals: "),
      ),
    ).toBe(true);
    await clock.advance(270_000);
    expect(forks).toHaveLength(2);
    expect(stored.get("allTime")).toMatchObject({ refreshes: 1 });
  },
);

test(
  "a subagent's turn that starts while the session is idle keeps the idle limit",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, forks, prompt } = world(on);
    await start($);
    await prompt($, "t1");
    await $.turn.start({ text: "x", turnId: "sub", agentId: "a1" });
    await clock.advance(60 * MINUTE);
    expect(forks).toHaveLength(5);
  },
);

test(
  "a fork the engine refuses to send stops warming and says why",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, forks, prompt, replies } = world(on);
    await start($);
    replies.push(new Error("model claude-opus-5-5 is blocked"));
    await prompt($, "t1");
    await clock.advance(30 * MINUTE);
    expect(forks).toHaveLength(1);
    const band = await mountBand($);
    expect(
      (await band.find({ type: "Text", text: /^☕ cache warmer / }))?.text,
    ).toBe(
      "☕ cache warmer 5m every 4m30s · Cache refresh refused · cache-warmer: $.model.fork: model claude-opus-5-5 is blocked",
    );
    await band.unmount();
    const pane = await mountPane($, "terminal");
    expect(
      await pane.find({
        text: /^Stopped: refresh refused: cache-warmer: \$\.model\.fork: model claude-opus-5-5 is blocked\./,
      }),
    ).toBeDefined();
    await pane.unmount();
  },
);

test(
  "finishing a turn cancels warming when the prompt only qualifies during the run",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, forks, prompt } = world(on);
    await start($);
    await prompt($, "t1", turnUsage(SONNET, 149_000, 1000));
    const pane = await mountPane($, "terminal");
    expect(await pane.find({
      text: /^Stopped: 150\.0k tokens.*200\.0k break-even.*\(idle\)/,
    })).toBeDefined();
    await pane.unmount();
    await clock.advance(10 * MINUTE);
    expect(forks).toHaveLength(0);
  },
);

for (const operation of ["read", "write"] as const) {
  test(
    `a failed initial all-time ${operation} keeps warming and later saves working`,
    { options: { ttl: "5m" } },
    async ($, on) => {
      const { clock, failStoreGet, forks, holdStoreSet, logged, prompt, stored } = world(on);
      if (operation === "write") {
        holdStoreSet(() => Promise.reject(new Error("fixture store write failed")));
      } else {
        failStoreGet("fixture store read failed");
        stored.set("allTime", { since: START, refreshes: 5 });
      }
      await start($);
      const pane = await mountPane($, "terminal");
      await pane.press({ key: "menu:analytics" });
      if (operation === "read") {
        expect(await pane.find({ text: "All-time totals unavailable" })).toBeDefined();
        expect(await pane.find({ text: /^All time since/ })).toBeUndefined();
        expect(await pane.find({ text: /^Refreshes +0 +—$/ })).toBeDefined();
      }
      await prompt($, "t1");
      expect(logged.some((line) => line.includes(`fixture store ${operation} failed`))).toBe(true);
      await clock.advance(270_000);
      expect(forks).toHaveLength(1);
      expect(stored.get("allTime")).toMatchObject({ refreshes: operation === "read" ? 6 : 1 });
      expect(await pane.find({ text: "All-time totals unavailable" })).toBeUndefined();
      expect(await pane.find({ text: /^All time since/ })).toBeDefined();
      if (operation === "read")
        expect(await pane.find({ text: /^Refreshes +1 +6$/ })).toBeDefined();
      await pane.unmount();
    },
  );
}

for (const invalidated of ["deadline", "clear", "idle limit"] as const) {
  test(
    `a stalled notice cannot dispatch a fork after ${invalidated}`,
    { options: { ttl: "5m" } },
    async ($, on) => {
      const { clock, forks, holdConfigList, prompt } = world(on);
      on("session.end", (_, e) => ({ sessionId: e.sessionId }));
      const setLimit = (value: number, previous: number) => $.config.set({
        key: "cache-warmer.idle5m",
        value,
        previous,
        provider: { plugin: "cache-warmer", tier: "user" },
        origin: { kind: "composer" },
      });
      await start($);
      await prompt($, "t1");
      let release: () => void = () => undefined;
      let isHeld = false;
      holdConfigList(() => new Promise<void>((resolve) => {
        isHeld = true;
        release = resolve;
      }));
      await clock.advance(270_000);
      expect(isHeld).toBe(true);
      expect(forks).toHaveLength(0);
      if (invalidated === "clear")
        await $.session.end({ reason: "clear", sessionId: "s1", resume: { id: "s1" } });
      else if (invalidated === "idle limit")
        await setLimit(0, 5);
      else
        await clock.advance(16_000);
      release();
      await clock.advance(1);
      expect(forks).toHaveLength(0);
      const band = await mountBand($);
      expect(await band.find({ text: /Refreshing cache/ })).toBeUndefined();
      await band.unmount();
      if (invalidated === "idle limit") await setLimit(5, 0);
      await prompt($, "t2");
      await clock.advance(270_000);
      expect(forks).toHaveLength(1);
    },
  );
}

for (const overlap of ["another clear", "a new prompt"] as const) {
  test(
    `a clear overlapped by ${overlap} accounts for the detached fee once`,
    { options: { ttl: "5m" } },
    async ($, on) => {
      const { clock, envSets, forks, holdStoreSet, prompt, stored } = world(on);
      on("session.end", (_, e) => ({ sessionId: e.sessionId }));
      await start($);
      await prompt($, "t1");
      await clock.advance(270_000);
      if (overlap === "a new prompt") {
        await $.config.set({
          key: "cache-warmer.ttl",
          value: "1h",
          previous: "5m",
          provider: { plugin: "cache-warmer", tier: "user" },
          origin: { kind: "composer" },
        });
      }
      let entered: () => void = () => undefined;
      const writing = new Promise<void>((resolve) => { entered = resolve; });
      let release: () => void = () => undefined;
      holdStoreSet(() => new Promise<void>((resolve) => {
        release = resolve;
        entered();
      }));
      const clear = { reason: "clear", sessionId: "s1", resume: { id: "s1" } } as const;
      const first = $.session.end(clear);
      await writing;
      const second = overlap === "another clear" ? $.session.end(clear) : prompt($, "t2");
      await clock.advance(1);
      release();
      await Promise.all([first, second]);
      if (overlap === "a new prompt") {
        expect(envSets.at(-1)).toEqual(["CLAUDE_CODE_PROMPT_CACHE_TTL", "1h"]);
        const pane = await mountPane($, "terminal");
        expect(await pane.find({ text: /^Next refresh in 54m · idle/ })).toBeDefined();
        await pane.press({ key: "menu:config" });
        expect(await pane.find({ text: /^  locked: \/clear or a new session unlocks it$/ })).toBeDefined();
        expect(await pane.find({ key: "toggle:ttl" })).toBeUndefined();
        await pane.unmount();
        await clock.advance(54 * MINUTE);
        expect(forks).toHaveLength(2);
      } else {
        await clock.advance(270_000);
        expect(forks).toHaveLength(1);
      }
      expect(stored.get("allTime")).toMatchObject({ wastedUsd: 0.043852 });
    },
  );
}


for (const [stalled, invalidated] of [
  ["warming", "deadline"],
  ["warming", "idle limit"],
  ["idleLimits", "idle limit"],
] as const) {
  test(
    `a stalled ${stalled} read cannot dispatch a fork after ${invalidated}`,
    { options: { ttl: "5m" } },
    async ($, on) => {
      const { clock, forks, holdConfigList, prompt } = world(on);
      let holdRead = false;
      let isHeld = false;
      let release: () => void = () => undefined;
      on("state.get", async (_, e, next) => {
        const snapshot = await next(e);
        if (e.key === stalled && holdRead) {
          holdRead = false;
          await new Promise<void>((resolve) => {
            isHeld = true;
            release = resolve;
          });
        }
        return snapshot;
      });
      await start($);
      await prompt($, "t1");
      holdConfigList(async () => { holdRead = true; });
      await clock.advance(270_000);
      expect(isHeld).toBe(true);
      if (invalidated === "idle limit") {
        await $.config.set({
          key: "cache-warmer.idle5m",
          value: 0,
          previous: 5,
          provider: { plugin: "cache-warmer", tier: "user" },
          origin: { kind: "composer" },
        });
      } else {
        await clock.advance(16_000);
      }
      release();
      await clock.advance(1);
      expect(forks).toHaveLength(0);
    },
  );
}


test(
  "a clear that cannot set the lifetime still accounts for its detached fee",
  { options: { ttl: "5m" } },
  async ($, on) => {
    const { clock, failEnvSet, forks, prompt, stored } = world(on);
    on("session.end", (_, e) => ({ sessionId: e.sessionId }));
    await start($);
    await prompt($, "t1");
    await clock.advance(270_000);
    failEnvSet("fixture lifetime update denied");
    await $.session.end({ reason: "clear", sessionId: "s1", resume: { id: "s1" } });
    expect(stored.get("allTime")).toMatchObject({ wastedUsd: 0.043852 });
    const pane = await mountPane($, "terminal");
    expect(await pane.find({ text: /^Stopped: conversation cleared\./ })).toBeDefined();
    await pane.unmount();
    await prompt($, "t2");
    await clock.advance(270_000);
    expect(forks).toHaveLength(2);
  },
);
