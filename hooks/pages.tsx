import type { ElementTable } from "claude-code";

import type { Totals } from "../types";
import type { Mascot, PaneActions, PaneData } from "./pane";
import { headerOf, mainPageOf, statusTextOf, tableOf } from "./pane";
import {
  MIN_SAVINGS_USD,
  PRICES_AS_OF,
  delayOf,
  formatDuration,
  formatUsd,
  idleSpanOf,
  netSavedOf,
} from "./warmer";

const TTLS = ["5m", "1h"] as const;
const BAND_STYLES = ["default", "simplified", "off"] as const;

// One button for a choice among a few options: it marks the current option and a press picks the next.
const toggleOf = <T extends string>(
  { Button }: ElementTable,
  key: string,
  options: readonly T[],
  current: T,
  choose: (value: T) => void,
) => (
  <Button
    key={`toggle:${key}`}
    label={options
      .map((value) => `${value === current ? "●" : "○"} ${value}`)
      .join("  ")}
    onPress={() =>
      choose(
        options[(options.indexOf(current) + 1) % options.length] ?? current,
      )
    }
  />
);

const LABELS = {
  ttl: "Lifetime",
  default: "Default lifetime",
  band: "Refresh band",
  "5m": "Idle refreshes, 5m",
  "1h": "Idle refreshes, 1h",
};
const LABEL_WIDTH = Math.max(
  ...Object.values(LABELS).map((label) => label.length),
);

// This session's settings, then the defaults new sessions start with.
const configPageOf = (
  elements: ElementTable,
  data: PaneData,
  actions: PaneActions,
) => {
  const { Box, Text, Button } = elements;
  const { chosen, saved, limits, bandStyle, isForced, isLocked, state, at } =
    data;
  const effective = isForced ? "5m" : chosen;
  const status = statusTextOf(state, at);
  const label = (text: string) => (
    <Text>{`${text.padEnd(LABEL_WIDTH)}  `}</Text>
  );
  return (
    <Box flexDirection="column">
      {headerOf(elements, "Configuration", actions.open)}
      <Text key="session" bold>
        This session
      </Text>
      <Box key="ttl" flexDirection="row">
        {label(LABELS.ttl)}
        {isLocked ? (
          <Text bold>{chosen}</Text>
        ) : (
          toggleOf(elements, "ttl", TTLS, chosen, actions.chooseSession)
        )}
        {isLocked && (
          <Text dimColor>{"  locked: /clear or a new session unlocks it"}</Text>
        )}
      </Box>
      <Text key="interval" dimColor>
        {`Refreshes every ${formatDuration(delayOf(effective))} · idle limit ${limits[effective]} refreshes`}
      </Text>
      {status && (
        <Text key="status" dimColor>
          {status}
        </Text>
      )}
      {isForced && (
        <Text key="forced" color="yellow">
          {`FORCE_PROMPT_CACHING_5M overrides ${chosen}; the cache lives 5m.`}
        </Text>
      )}
      <Box key="defaults" marginTop={1}>
        <Text bold>Global</Text>
      </Box>
      <Box key="default" flexDirection="row">
        {label(LABELS.default)}
        {toggleOf(elements, "default", TTLS, saved, actions.chooseDefault)}
      </Box>
      <Box key="band" flexDirection="row">
        {label(LABELS.band)}
        {toggleOf(elements, "band", BAND_STYLES, bandStyle, actions.setBand)}
      </Box>
      {TTLS.map((ttl) => (
        <Box key={`idle:${ttl}`} flexDirection="row">
          {label(LABELS[ttl])}
          <Button
            key={`idle:${ttl}:-`}
            label="−"
            onPress={() => actions.setLimit(ttl, limits[ttl] - 1)}
          />
          <Text>{String(limits[ttl]).padStart(3).padEnd(4)}</Text>
          <Button
            key={`idle:${ttl}:+`}
            label="+"
            onPress={() => actions.setLimit(ttl, limits[ttl] + 1)}
          />
          <Text dimColor>
            {`  covers ${formatDuration(idleSpanOf(limits[ttl], ttl))} idle`}
          </Text>
        </Box>
      ))}
      <Text key="note" dimColor>
        {`Enter switches a setting. Each refresh still needs Pi's ${formatUsd(MIN_SAVINGS_USD)} expected saving.`}
      </Text>
    </Box>
  );
};

const ANALYTICS_ROWS: [label: string, valueOf: (totals: Totals) => string][] = [
  ["Refreshes", (totals) => String(totals.refreshes)],
  ["Warming fee", (totals) => formatUsd(totals.costUsd)],
  ["  no kept prompt", (totals) => formatUsd(totals.wastedUsd)],
  ["Prompts kept", (totals) => String(totals.kept)],
  ["Rewrites avoided", (totals) => formatUsd(totals.keptUsd)],
  ["1h gaps bridged", (totals) => formatUsd(totals.bridgedUsd)],
  ["1h write premium", (totals) => formatUsd(totals.premiumUsd)],
  ["Net saved", (totals) => formatUsd(netSavedOf(totals))],
];

const BASIS_LINES = [
  "Compared with Claude Code's 5-minute cache and no refreshes.",
  "A prompt is kept when it reads the cache after the point where, without refreshes, it would have expired; a 1h gap is bridged when it reads a 1h cache after five minutes with no refresh.",
  `Avoided and bridged = cached tokens read × (5m write − read price); premium = 1h cache writes × (1h − 5m write price). API list prices (${PRICES_AS_OF}).`,
];

const analyticsPageOf = (
  elements: ElementTable,
  { totals, allTime }: PaneData,
  actions: PaneActions,
) => {
  const { Box, Text } = elements;
  const lines = tableOf(
    [
      ["", "This session", "All time"],
      ...ANALYTICS_ROWS.map(([label, valueOf]) => [
        label,
        valueOf(totals),
        allTime ? valueOf(allTime) : "—",
      ]),
    ],
    [true, false, false],
  );
  return (
    <Box flexDirection="column">
      {headerOf(elements, "Analytics", actions.open)}
      {lines.map((line, index) => (
        <Text
          key={`row:${index}`}
          wrap="truncate-end"
          dimColor={index === 0}
          bold={index === lines.length - 1}
        >
          {line}
        </Text>
      ))}
      <Text key="since" dimColor>
        {allTime
          ? `All time since ${new Date(allTime.since).toISOString().slice(0, 10)}`
          : "All-time totals unavailable"}
      </Text>
      {BASIS_LINES.map((line, index) => (
        <Text key={`basis:${index}`} dimColor>
          {line}
        </Text>
      ))}
    </Box>
  );
};

export const paneOf = (
  elements: ElementTable,
  data: PaneData,
  actions: PaneActions,
  mascot?: Mascot,
) => {
  if (data.page === "config") return configPageOf(elements, data, actions);
  if (data.page === "analytics")
    return analyticsPageOf(elements, data, actions);
  return mainPageOf(elements, data, actions, mascot);
};
