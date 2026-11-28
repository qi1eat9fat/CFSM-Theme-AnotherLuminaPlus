// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { buildSiteThemeOptions } from "@/hooks/useSiteThemeOptions";
import { EMPTY_PING_LINE_OVERRIDES_BY_NODE } from "@/utils/pingLineOverrides";

const base = {
  siteSettings: undefined,
  preferredAppearance: undefined,
  localSettings: {},
  localLineOverrides: EMPTY_PING_LINE_OVERRIDES_BY_NODE,
};

describe("buildSiteThemeOptions", () => {
  it("keeps the backend's default appearance when no theme setting names one", () => {
    // 取色器的「保存到后端」曾把「跟随系统」写进站点配置，后台设的深色对所有访客失效。
    expect(buildSiteThemeOptions({ ...base, preferredAppearance: "dark" }).defaultAppearance).toBe(
      "dark",
    );
    expect(
      buildSiteThemeOptions({
        ...base,
        preferredAppearance: "dark",
        localSettings: { defaultAppearance: "light" },
      }).defaultAppearance,
    ).toBe("light");
  });

  it("carries the line switches made on cards", () => {
    const snapshot = buildSiteThemeOptions({
      ...base,
      localLineOverrides: { "node-a": { "0": 5 } },
    });

    expect(snapshot.homepagePingLineOverrides).toEqual({ "node-a": { "0": 5 } });
  });

  it("layers site, local and draft settings, with colours merged one by one", () => {
    const snapshot = buildSiteThemeOptions({
      ...base,
      siteSettings: { desktopNodeViewMode: "list", metricColors: { cpu: "#111111", disk: "#222222" } },
      localSettings: { desktopNodeViewMode: "compact", metricColors: { cpu: "#333333" } },
      draftSettings: { desktopNodeViewMode: "large" },
    });

    expect(snapshot.desktopNodeViewMode).toBe("large");
    expect(snapshot.metricColors).toEqual({ cpu: "#333333", disk: "#222222" });
  });

  it("preserves CF-Server-Monitor's three_net_panel_count and clips line overrides to it", () => {
    const snapshot = buildSiteThemeOptions({
      ...base,
      siteSettings: { three_net_panel_count: 4 },
      localLineOverrides: { "node-a": { "0": 5, "3": 6, "4": 7 } },
    });

    expect(snapshot.three_net_panel_count).toBe(4);
    expect(snapshot.homepagePingLineOverrides).toEqual({ "node-a": { "0": 5, "3": 6 } });

    const hiddenSnapshot = buildSiteThemeOptions({
      ...base,
      siteSettings: { three_net_panel_count: 0 },
      localLineOverrides: { "node-a": { "0": 5 } },
    });
    expect(hiddenSnapshot.three_net_panel_count).toBe(0);
    expect(hiddenSnapshot.homepagePingLineOverrides).toEqual({});
  });
});
