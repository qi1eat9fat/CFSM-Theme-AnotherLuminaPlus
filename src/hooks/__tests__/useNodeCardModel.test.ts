import { describe, expect, it } from "vitest";
import { buildLivePingChips, shouldRenderHomepagePingBars } from "@/hooks/useNodeCardModel";
import { DEFAULT_CARRIER_NAMES, PING_TIMEOUT_VALUE } from "@/services/cfsm/mappers";
import { EMPTY_CARRIER_PING } from "@/types/cfsm";
import {
  DEFAULT_PING_LATENCY_COLORS,
  DEFAULT_PING_LATENCY_THRESHOLDS,
} from "@/utils/themeSettings";

describe("homepage ping bar visibility", () => {
  it("keeps simulated ping bars visible without a real task binding", () => {
    expect(shouldRenderHomepagePingBars(false, true)).toBe(true);
    expect(shouldRenderHomepagePingBars(false, false)).toBe(false);
    expect(shouldRenderHomepagePingBars(true, false)).toBe(true);
  });
});

describe("buildLivePingChips", () => {
  it("builds up to 4 compact live ping chips for enabled lines with custom names and timeout", () => {
    const chips = buildLivePingChips({
      enabledTaskIds: [2, 3, 5, 6, 7],
      ping: {
        ...EMPTY_CARRIER_PING,
        cu: 28,
        lossCu: 0,
        cm: PING_TIMEOUT_VALUE,
        lossCm: 100,
        node_1: 145,
        lossNode1: 2.5,
        node_2: null,
      },
      online: true,
      carrierNames: { ...DEFAULT_CARRIER_NAMES, node_1: "香港 BGP" },
      latencyThresholds: DEFAULT_PING_LATENCY_THRESHOLDS,
      latencyColors: DEFAULT_PING_LATENCY_COLORS,
    });

    expect(chips).toHaveLength(4);
    expect(chips[0]).toMatchObject({
      taskId: 2,
      taskName: "联通",
      value: 28,
      isTimeout: false,
      color: DEFAULT_PING_LATENCY_COLORS.excellent,
    });
    expect(chips[1]).toMatchObject({
      taskId: 3,
      taskName: "移动",
      value: null,
      isTimeout: true,
      color: DEFAULT_PING_LATENCY_COLORS.critical,
    });
    expect(chips[2]).toMatchObject({
      taskId: 5,
      taskName: "香港 BGP",
      value: 145,
      isTimeout: false,
      color: DEFAULT_PING_LATENCY_COLORS.moderate,
    });
    expect(chips[3]).toMatchObject({
      taskId: 6,
      value: null,
      isTimeout: false,
      color: "var(--text-tertiary)",
    });
  });

  it("hides live values while a node is offline", () => {
    const chips = buildLivePingChips({
      enabledTaskIds: [1],
      ping: { ...EMPTY_CARRIER_PING, ct: 25 },
      online: false,
      carrierNames: DEFAULT_CARRIER_NAMES,
      latencyThresholds: DEFAULT_PING_LATENCY_THRESHOLDS,
      latencyColors: DEFAULT_PING_LATENCY_COLORS,
    });

    expect(chips).toHaveLength(1);
    expect(chips[0]?.value).toBeNull();
    expect(chips[0]?.isTimeout).toBe(false);
  });
});
