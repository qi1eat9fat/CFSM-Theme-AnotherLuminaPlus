import { Component, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  CircleDollarSign,
} from "lucide-react";
import { StatMetricIcon } from "../ui/StatMetricIcon";
import { DraggableCostBall } from "@/components/node/DraggableCostBall";
import { ClusterHeatmap } from "./ClusterHeatmap";
import { useAuth } from "@/hooks/useAuth";
import { getLocalThemeSettings, saveLocalThemeSettings } from "@/services/themeSettingsStore";
import {
  useAllNodeMeta,
  useHomeNodeSummaries,
  useNodeOnlineSummaries,
  useNodeStoreStatus,
} from "@/hooks/useNode";
import { useHomepagePingOverview } from "@/hooks/usePingOverview";
import { usePublicConfig } from "@/hooks/usePublicConfig";
import { useThemeSettings } from "@/hooks/useThemeSettings";
import { useViewMode } from "@/hooks/useViewMode";
import { usePriceVisibility } from "@/hooks/usePriceVisibility";
import type { HomeNodeSummary } from "@/services/wsStore";
import { calculateCostSummary, getExchangeRates } from "@/utils/cost";
import { useHiddenNodeUuids } from "@/hooks/useVisibleNodes";
import {
  getHomeGroupLabel,
  getHomeGroupOptions,
  getHomeRegionOptions,
  HOME_ALL_GROUP,
  HOME_ALL_REGION,
  mergeHomeRegionOrder,
  sortHomeGroupOptions,
} from "@/utils/homeNodes";
import { getDisplayRegionCode } from "@/utils/geo";
import { useHomeSort } from "@/hooks/useHomeSort";
import { useHomeNodeOrder } from "@/hooks/useHomeNodeOrder";
import { useHourlyClock } from "@/hooks/useClock";
import { useSlidingIndicator } from "@/hooks/useSlidingIndicator";
import { clsx } from "clsx";
import { preloadAssetsPage } from "@/services/assetsPageLoader";
import { HomeSortControl } from "./HomeSortControl";
import {
  getOverviewRating,
  type OverviewRating,
} from "@/utils/overviewRating";
import { CompactNodeCard } from "./CompactNodeCard";
import { MiniNodeCard } from "./MiniNodeCard";
import { NodeCard } from "./NodeCard";
import { OverviewTrafficChart } from "./OverviewTrafficChart";
import { NodeListView } from "./NodeListView";
import { RegionTabs } from "./RegionTabs";
import { RenewalReminder } from "./RenewalReminder";
import type { NodeViewMode, ClusterOverviewMode, MatrixColorTheme, MatrixBootEffect } from "@/utils/themeSettings";
import { getRenewalReminders, type RenewalReminderSource } from "@/utils/renewalReminder";
import { DotMatrixGlobe } from "./DotMatrixGlobe";
import { t, useLang } from "@/i18n";

class GlobeErrorBoundary extends Component<
  { onError: () => void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onError();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

// 卡片视图网格密度；列表档由独立组件布局。
const GRID_LAYOUT: Record<NodeViewMode, { className: string; minColumnWidth: number }> = {
  large: { className: "grid gap-3", minColumnWidth: 300 },
  compact: { className: "grid gap-2.5", minColumnWidth: 280 },
  mini: { className: "grid gap-2.5", minColumnWidth: 260 },
  // 占位以满足 Record 穷尽。
  list: { className: "", minColumnWidth: 0 },
};

type MiniGridStyle = CSSProperties & { "--mini-card-min-width": string };

// 标准 UUID 不含逗号，可安全拼成稳定签名。
const UUID_KEY_SEPARATOR = ",";
const EMPTY_REGION_ORDER: string[] = [];

type IdleCapableWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

interface HomeOverview {
  totalNodes: number;
  onlineNodes: number;
  offlineNodes: number;
  netUp: number;
  netDown: number;
}

function HomeBrand({ siteName }: { siteName: string }) {
  return (
    <header className="home-brand sr-only" aria-label={t("站点名称")}>
      <h1 className="home-brand-title" title={siteName}>
        {siteName}
      </h1>
    </header>
  );
}

function HomeOverviewCards({
  overview,
  costSummary,
  costLoading,
  showOverviewRatings,
  showBandwidthRating,
  bandwidthRatingLabels,
  showAssetRating,
  assetRatingLabels,
  showDetailButton,
  showAssetCard,
  showEarthGlobe,
  renewalReminderDays,
  renewalNodes,
  dense,
  visibleNodes,
  nameByUuid,
  clusterOverviewMode = "classic",
  matrixColorTheme = "default",
  matrixMockFill = false,
  matrixBootAnimation = true,
  matrixBootEffect = "laser-scan",
  matrixCustomPattern = null,
}: {
  overview: HomeOverview;
  costSummary: { remainingCny: number; totalOriginalPriceCny?: number } | null;
  costLoading: boolean;
  dense: boolean;
  showOverviewRatings: boolean;
  showBandwidthRating: boolean;
  bandwidthRatingLabels: string;
  showAssetRating: boolean;
  assetRatingLabels: string;
  showDetailButton: boolean;
  showAssetCard: boolean;
  showEarthGlobe: boolean;
  renewalReminderDays: number;
  renewalNodes: RenewalReminderSource[];
  visibleNodes: HomeNodeSummary[];
  nameByUuid: Map<string, string>;
  clusterOverviewMode?: ClusterOverviewMode;
  matrixColorTheme?: MatrixColorTheme;
  matrixMockFill?: boolean;
  matrixBootAnimation?: boolean;
  matrixBootEffect?: MatrixBootEffect;
  matrixCustomPattern?: number[] | null;
}) {
  const [renewalPopoverOpen, setRenewalPopoverOpen] = useState(false);
  const [globeUnavailable, setGlobeUnavailable] = useState(false);
  const handleGlobeUnavailable = useCallback(() => setGlobeUnavailable(true), []);
  const renderEarthGlobe = showEarthGlobe && !globeUnavailable;

  const onlinePct =
    overview.totalNodes > 0 ? (overview.onlineNodes / overview.totalNodes) * 100 : 0;
  const { isPriceVisible } = usePriceVisibility();
  const renderAssetValue = () => {
    if (!isPriceVisible) return t("保密");
    if (!costSummary) return costLoading ? t("计算中") : "—";
    const totalOriginal = costSummary.totalOriginalPriceCny ?? 0;
    if (totalOriginal > 0 || costSummary.remainingCny > 0) {
      return (
        <>
          <span>¥{Math.round(costSummary.remainingCny).toLocaleString("zh-CN")}</span>
          <em className="mao-stat-slash-total"> / ¥{Math.round(totalOriginal).toLocaleString("zh-CN")}</em>
        </>
      );
    }
    return "—";
  };

  const bandwidthRating =
    showOverviewRatings && showBandwidthRating
      ? getOverviewRating({
        kind: "bandwidth",
        value: overview.netUp + overview.netDown,
        customLabels: bandwidthRatingLabels,
      })
      : null;

  const assetRating =
    isPriceVisible && showOverviewRatings && showAssetRating && costSummary
      ? getOverviewRating({
        kind: "asset",
        value: costSummary.remainingCny,
        customLabels: assetRatingLabels,
      })
      : null;

  const renderRating = (rating: OverviewRating | null) =>
    rating ? (
      <span className="overview-card-rating" data-rating-level={rating.level} title={t(rating.label)}>
        {t(rating.label)}
      </span>
    ) : null;

  const isAllHealthy = overview.offlineNodes === 0 && overview.totalNodes > 0;
  const renewalReminders = getRenewalReminders(renewalNodes, Date.now(), {
    requireOnlineForExpired: true,
  });
  const renewalCount = renewalReminders.length;

  const statusPill = (
    <span className={`mao-status-pill ${isAllHealthy ? "is-healthy" : "is-warning"}`}>
      <span className="mao-status-dot" />
      {isAllHealthy ? t("状态健康") : overview.totalNodes === 0 ? t("未连接") : t("存在离线 ({n})", { n: overview.offlineNodes })}
    </span>
  );

  const bandwidthBadge = bandwidthRating ? (
    <span
      className="overview-card-rating is-bandwidth-badge"
      data-rating-level={bandwidthRating.level}
      title={t("全站实时带宽评级: {label}", { label: t(bandwidthRating.label) })}
    >
      <span className="mao-status-dot" />
      {t(bandwidthRating.label)}
    </span>
  ) : null;

  return (
    <section
      className={clsx(
        "mao-dashboard-hero home-overview",
        dense && "is-dense",
        renderEarthGlobe && "has-earth-globe",
      )}
      aria-label={t("首页总览")}
      data-palette={matrixColorTheme || "default"}
    >
      {/* 左栏（方案 B 纯数据仪表盘：上排资产总值 + 在线率进度条；下排实时上下行曲线 / 机架矩阵） */}
      <div className="mao-hero-left">
        <div className={clsx("mao-hero-top", showAssetCard && "has-asset-card")}>
          {showAssetCard && (
            <div
              className={`mao-stat-card mao-hero-asset-card${renewalPopoverOpen ? " is-popover-open" : ""}`}
              data-metric="asset"
            >
              <div className="mao-stat-head">
                <div className="mao-stat-title-wrap">
                  <StatMetricIcon metric="asset" icon={CircleDollarSign} />
                  <span className="mao-stat-label">{t("资产总值")}</span>
                </div>
                {showDetailButton && (
                  <RenewalReminder
                    nodes={renewalNodes}
                    warningDays={renewalReminderDays}
                    onOpenChange={setRenewalPopoverOpen}
                  >
                    <Link
                      to="/assets"
                      className="overview-card-action mao-stat-action"
                      aria-label={t("打开资产统计页")}
                      title={renewalCount > 0 ? t("{n} 台设备即将到期", { n: renewalCount }) : t("资产统计")}
                    >
                      <CircleDollarSign size={14} className={renewalCount > 0 ? "text-(--status-warning)" : ""} />
                    </Link>
                  </RenewalReminder>
                )}
              </div>
              <div className="mao-stat-value">
                {renderAssetValue()}
              </div>
              <div className="mao-stat-footer">
                <span className="mao-stat-caption">
                  {!isPriceVisible ? t("仅管理员可见") : t("实时汇率折算")}
                </span>
                {renderRating(assetRating)}
              </div>
            </div>
          )}

          {/* 在线率与状态条独立卡片 */}
          <div
            className="mao-stat-card mao-hero-online-card"
            data-palette={matrixColorTheme || "default"}
          >
            <div className="mao-progress-section-header">
              <div className="flex items-baseline gap-1.5 min-w-0">
                <span className="mao-progress-big-num">{onlinePct.toFixed(0)}%</span>
                <span className="mao-progress-unit-label">{t("在线率")}</span>
              </div>
              {statusPill}
            </div>
            {overview.totalNodes >= 51 ? (
              <div
                className="mao-seamless-progress"
                role="progressbar"
                aria-valuenow={Math.round(onlinePct)}
                aria-valuemin={0}
                aria-valuemax={100}
                title={t("在线: {online} 台 ({pct}%) · 离线: {offline} 台", { online: overview.onlineNodes, pct: onlinePct.toFixed(1), offline: overview.offlineNodes })}
              >
                <div
                  className="mao-seamless-segment is-online"
                  style={{ width: `${onlinePct}%` }}
                />
                {overview.offlineNodes > 0 && (
                  <div
                    className="mao-seamless-segment is-offline"
                    style={{
                      width: `${(overview.offlineNodes / overview.totalNodes) * 100}%`,
                    }}
                  />
                )}
              </div>
            ) : (
              <div className="mao-node-blocks" role="presentation">
                {overview.totalNodes > 0 ? (
                  Array.from({ length: overview.totalNodes }, (_, i) => {
                    const isOnline = i < overview.onlineNodes;
                    const isOffline = i >= overview.totalNodes - overview.offlineNodes;
                    const statusClass = isOnline
                      ? "is-online"
                      : isOffline
                        ? "is-offline"
                        : "is-unknown";
                    return (
                      <span
                        key={i}
                        className={`mao-node-block ${statusClass}`}
                        title={t("服务器 {n}: {status}", { n: i + 1, status: isOnline ? t("在线") : isOffline ? t("离线") : t("未知") })}
                      />
                    );
                  })
                ) : (
                  <span className="mao-node-block is-unknown" />
                )}
              </div>
            )}
            <div className="mao-progress-section-footer">
              <span>{t("在线 {n} 台", { n: overview.onlineNodes })}</span>
              <span>{t("总计 {n} 台", { n: overview.totalNodes })}</span>
            </div>
          </div>
        </div>

        {/* 左下：集群实时网络折线图 / 机架矩阵 */}
        <div className="mao-hero-side">
          <div
            className="mao-progress-container mao-hero-traffic-card"
            data-palette={matrixColorTheme || "default"}
          >
            {clusterOverviewMode === "classic" ? (
              <OverviewTrafficChart
                bare
                netUp={overview.netUp}
                netDown={overview.netDown}
                headerLead={
                  <span className="mao-progress-title mao-hero-traffic-label">
                    <Activity size={14} className="text-(--text-primary)" />
                    <span>{t("集群状态")}</span>
                  </span>
                }
                headerRight={bandwidthBadge}
              />
            ) : (
              <>
                <div className="mao-progress-head">
                  <h3 className="mao-progress-title">
                    <Activity size={14} className="text-(--text-primary)" />
                    <span>{t("集群状态")}</span>
                  </h3>
                  {bandwidthBadge}
                </div>
                <div className="mao-cluster-body-wrap">
                  <div className="mao-cluster-pane">
                    <ClusterHeatmap
                      nodes={visibleNodes}
                      nameByUuid={nameByUuid}
                      onlinePct={onlinePct}
                      onlineNodes={overview.onlineNodes}
                      offlineNodes={overview.offlineNodes}
                      totalNodes={overview.totalNodes}
                      colorTheme={matrixColorTheme}
                      mockFill={matrixMockFill}
                      bootAnimation={matrixBootAnimation}
                      bootEffect={matrixBootEffect}
                      customPattern={matrixCustomPattern}
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* 最右侧：448px 点阵大地球（1:1 复刻 emerald，下半球自然向下溢出到服务器列表下方） */}
      {renderEarthGlobe && (
        <div className="mao-hero-globe">
          <GlobeErrorBoundary onError={handleGlobeUnavailable}>
            <DotMatrixGlobe
              nodes={visibleNodes}
              onUnavailable={handleGlobeUnavailable}
            />
          </GlobeErrorBoundary>
        </div>
      )}
    </section>
  );
}

function GroupTabs({
  groups,
  selectedGroup,
  onSelectGroup,
}: {
  groups: string[];
  selectedGroup: string;
  onSelectGroup: (group: string) => void;
}) {
  // 选中高亮滑过去，和详情页的时间段选择条一致。
  const { rootRef, animated, indicatorStyle } = useSlidingIndicator<HTMLDivElement>([
    groups,
    selectedGroup,
  ]);
  return (
    <div
      ref={rootRef}
      className="home-group-tabs has-indicator"
      role="group"
      aria-label={t("服务器分组")}
    >
      {indicatorStyle && (
        <span
          className={clsx("home-group-tabs-indicator", animated && "is-animated")}
          style={indicatorStyle}
          aria-hidden
        />
      )}
      <button
        type="button"
        aria-pressed={selectedGroup === HOME_ALL_GROUP}
        data-active={selectedGroup === HOME_ALL_GROUP ? "true" : "false"}
        onClick={() => onSelectGroup(HOME_ALL_GROUP)}
      >
        {t("全部")}
      </button>
      {groups.map((group) => (
        <button
          key={group}
          type="button"
          aria-pressed={selectedGroup === group}
          data-active={selectedGroup === group ? "true" : "false"}
          onClick={() => onSelectGroup(group)}
          title={group}
        >
          {group}
        </button>
      ))}
    </div>
  );
}

export function NodeGrid() {
  const now = useHourlyClock();
  const nodes = useHomeNodeSummaries();
  const nodeOnlineSummaries = useNodeOnlineSummaries();
  const allMeta = useAllNodeMeta();
  const { hydrated: storeHydrated, nodeInfoError } = useNodeStoreStatus();
  const { data: me } = useAuth();
  const { data: publicConfig } = usePublicConfig();
  const siteName = publicConfig?.sitename?.trim() || t("节点概览");
  const themeSettings = useThemeSettings();
  const { mode } = useViewMode();
  const sort = useHomeSort();
  // enableHomeSort 控制访客能否改排序;关闭时无视 session 覆盖、直接用管理员默认序(默认仍是 weight)。
  const sortEnabled = themeSettings.isReady && themeSettings.enableHomeSort;
  const sortField = sortEnabled ? sort.field : themeSettings.homeSortField;
  const sortDirection = sortEnabled ? sort.direction : themeSettings.homeSortDirection;
  const [selectedGroup, setSelectedGroup] = useState(HOME_ALL_GROUP);
  const [selectedRegion, setSelectedRegion] = useState(HOME_ALL_REGION);
  useHomepagePingOverview(mode);

  // 摘要不含名称，先从完整 meta 解析主题隐藏列表，再统一过滤各类数据。
  const hiddenUuids = useHiddenNodeUuids();
  const visibleNodes = useMemo(
    () =>
      nodes.filter(
        (node) => (me?.logged_in === true || !node.hidden) && !hiddenUuids.has(node.uuid),
      ),
    [me?.logged_in, nodes, hiddenUuids],
  );
  // 资产统计与卡片使用同一可见性规则，避免泄露隐藏节点信息。
  const visibleMeta = useMemo(
    () =>
      allMeta.filter(
        (node) => (me?.logged_in === true || !node.hidden) && !hiddenUuids.has(node.uuid),
      ),
    [allMeta, me?.logged_in, hiddenUuids],
  );
  const renewalNodes = useMemo<RenewalReminderSource[]>(() => {
    const onlineByUuid = new Map(
      nodeOnlineSummaries.map((node) => [node.uuid, node.online]),
    );
    return visibleMeta.map((node) => ({
      ...node,
      online: onlineByUuid.get(node.uuid) ?? null,
    }));
  }, [nodeOnlineSummaries, visibleMeta]);
  // 「名称」排序需要展示名(摘要无 name),从 meta 注入。
  const nameByUuid = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of visibleMeta) map.set(node.uuid, node.name?.trim() || node.uuid);
    return map;
  }, [visibleMeta]);
  const overview = useMemo<HomeOverview>(() => {
    let onlineNodes = 0;
    let offlineNodes = 0;
    let netUp = 0;
    let netDown = 0;

    for (const node of visibleNodes) {
      if (node.online === true) {
        onlineNodes += 1;
      } else if (node.online === false) {
        offlineNodes += 1;
      }
      netUp += node.netUp;
      netDown += node.netDown;
    }

    return {
      totalNodes: visibleNodes.length,
      onlineNodes,
      offlineNodes,
      netUp,
      netDown,
    };
  }, [visibleNodes]);
  const showHomeOverview = themeSettings.isReady && themeSettings.showHomeOverview;
  const hasNodes = visibleMeta.length > 0;
  const loggedIn = Boolean(me?.logged_in);
  const canAccessAssets = loggedIn || themeSettings.showPriceForGuests;
  // 资产总值卡片：访客能不能看价格由 showPriceForGuests 管；整张卡还可以在设置里单独关掉（showAssetOverview）。
  const showAssetCard = showHomeOverview && hasNodes && themeSettings.showAssetOverview;
  const showCostDetailButton =
    showAssetCard && themeSettings.isReady && themeSettings.showCostSummary && canAccessAssets;
  const showCostFloatingButton =
    themeSettings.isReady &&
    themeSettings.showCostSummaryFloatingButton &&
    hasNodes &&
    canAccessAssets &&
    !showCostDetailButton;

  useEffect(() => {
    if (!showCostDetailButton && !showCostFloatingButton) return;

    const idleWindow = window as IdleCapableWindow;
    if (idleWindow.requestIdleCallback) {
      const handle = idleWindow.requestIdleCallback(preloadAssetsPage, { timeout: 2_000 });
      return () => idleWindow.cancelIdleCallback?.(handle);
    }

    // Safari 等无 requestIdleCallback 的浏览器，在首页稳定后再低优先级预取。
    const handle = window.setTimeout(preloadAssetsPage, 1_000);
    return () => window.clearTimeout(handle);
  }, [showCostDetailButton, showCostFloatingButton]);

  // 资产入口存在时预热汇率，供概览、价格排序和资产页复用。
  const costNeeded = showAssetCard || showCostFloatingButton;
  const rateQuery = useQuery({
    queryKey: ["cost-rates", themeSettings.costRateApiUrl],
    queryFn: ({ signal }) => getExchangeRates(themeSettings.costRateApiUrl, { signal }),
    staleTime: 60 * 60 * 1000,
    // 「价格」排序也要汇率换算月化价,即便没显示资产卡也得拉一次;但空列表无需拉。
    enabled: (costNeeded || sortField === "price") && hasNodes,
    retry: 1,
  });
  const lang = useLang();
  const costSummary = useMemo(
    () =>
      rateQuery.data
        ? calculateCostSummary(
          visibleMeta,
          themeSettings.costIgnoredNodes,
          rateQuery.data.rates,
          themeSettings.costPremiums,
          now,
        )
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 里面的文案按界面语言生成，切语言要重算
    [now, visibleMeta, themeSettings.costIgnoredNodes, themeSettings.costPremiums, rateQuery.data, lang],
  );
  // 「价格」排序键:月化价格(CNY);免费/忽略/汇率缺失的节点 null,排到默认序之后。
  const priceByUuid = useMemo(() => {
    const map = new Map<string, number | null>();
    if (costSummary) {
      for (const detail of costSummary.details) {
        map.set(detail.uuid, detail.counted ? detail.monthlyCny : null);
      }
    }
    return map;
  }, [costSummary]);
  const costLoading = costNeeded && rateQuery.isLoading;
  const groupOptions = useMemo(
    () =>
      sortHomeGroupOptions(
        getHomeGroupOptions(visibleNodes),
        themeSettings.isReady ? themeSettings.homeGroupOrder : [],
      ),
    [visibleNodes, themeSettings.homeGroupOrder, themeSettings.isReady],
  );
  // 站长设的默认分组只在首屏套一次：后面访客自己点了哪组就是哪组，配置回流不该把人拽回去。
  // 后端没有这个分组（改名 / 删了）时留在「全部」。
  const defaultGroupApplied = useRef(false);
  useEffect(() => {
    if (defaultGroupApplied.current) return;
    if (!themeSettings.isReady || groupOptions.length === 0) return;
    defaultGroupApplied.current = true;
    const preset = themeSettings.homeDefaultGroup;
    if (preset && groupOptions.includes(preset)) setSelectedGroup(preset);
  }, [groupOptions, themeSettings.homeDefaultGroup, themeSettings.isReady]);

  // 列表按延后的分组重排：点分组时标签的滑动高亮先动起来，几十张卡片的重排随后再做，不卡住那一下。
  const deferredGroup = useDeferredValue(selectedGroup);
  const groupFilteredNodes = useMemo(
    () =>
      deferredGroup === HOME_ALL_GROUP
        ? visibleNodes
        : visibleNodes.filter((node) => getHomeGroupLabel(node.group) === deferredGroup),
    [visibleNodes, deferredGroup],
  );
  // 地区选项在分组筛选之后统计,让国旗计数反映当前分组内的分布。
  const homeRegionOrder = themeSettings.isReady ? themeSettings.homeRegionOrder : EMPTY_REGION_ORDER;
  const regionOptions = useMemo(
    () => getHomeRegionOptions(groupFilteredNodes, homeRegionOrder),
    [groupFilteredNodes, homeRegionOrder],
  );
  // 地区栏上拖完的顺序直接写本机设置：访客只影响自己；登录站长跟别的设置一样自动同步到后端。
  // 当前分组只显示一部分地区，要并回完整顺序，别的分组里排好的不能丢（见 mergeHomeRegionOrder）。
  const handleRegionReorder = useCallback(
    (visibleAfter: string[]) => {
      saveLocalThemeSettings({
        ...getLocalThemeSettings(),
        homeRegionOrder: mergeHomeRegionOrder(
          homeRegionOrder,
          regionOptions.map((option) => option.code),
          visibleAfter,
        ),
      });
    },
    [homeRegionOrder, regionOptions],
  );
  const filteredNodes = useMemo(
    () =>
      selectedRegion === HOME_ALL_REGION
        ? groupFilteredNodes
        : groupFilteredNodes.filter((node) => getDisplayRegionCode(node.region) === selectedRegion),
    [groupFilteredNodes, selectedRegion],
  );
  // 排序在分组筛选之后。离线永远沉底(写死,见 homeSort);实时网速走防抖(键平滑+滞回+5s 重排)。
  const orderedNodes = useHomeNodeOrder({
    offlineFirst: themeSettings.isReady && themeSettings.offlineNodesFirst,
    nodes: filteredNodes,
    field: sortField,
    direction: sortDirection,
    nameByUuid,
    priceByUuid,
  });

  useEffect(() => {
    if (selectedGroup !== HOME_ALL_GROUP && !groupOptions.includes(selectedGroup)) {
      setSelectedGroup(HOME_ALL_GROUP);
    }
  }, [groupOptions, selectedGroup]);

  // 选中的地区在当前分组里不存在了(切换分组/节点变化)就回到全部。
  useEffect(() => {
    if (
      selectedRegion !== HOME_ALL_REGION &&
      !regionOptions.some((option) => option.code === selectedRegion)
    ) {
      setSelectedRegion(HOME_ALL_REGION);
    }
  }, [regionOptions, selectedRegion]);

  // 地区栏被配置关闭(热更新)时,清掉可能残留的地区筛选,否则会留下一个不可见的过滤条件。
  useEffect(() => {
    if (!themeSettings.showRegionBar && selectedRegion !== HOME_ALL_REGION) {
      setSelectedRegion(HOME_ALL_REGION);
    }
  }, [themeSettings.showRegionBar, selectedRegion]);

  useEffect(() => {
    if (!themeSettings.showGroupTabs && selectedGroup !== HOME_ALL_GROUP) {
      setSelectedGroup(HOME_ALL_GROUP);
    }
  }, [themeSettings.showGroupTabs, selectedGroup]);

  // 卡片列表只随 UUID 集合/顺序变化；卡片内部各自订阅实时数据。
  const uuidsKey = useMemo(
    () => orderedNodes.map((node) => node.uuid).join(UUID_KEY_SEPARATOR),
    [orderedNodes],
  );
  const orderedUuids = useMemo(
    () => (uuidsKey ? uuidsKey.split(UUID_KEY_SEPARATOR) : []),
    [uuidsKey],
  );
  // 列表档由下方 NodeListView 渲染,这里不必构造卡片元素。
  const cards = useMemo(
    () =>
      mode === "list"
        ? null
        : orderedUuids.map((uuid) => (
          <div key={uuid} className="min-w-0">
            {mode === "mini" ? (
              <MiniNodeCard uuid={uuid} />
            ) : mode === "compact" ? (
              <CompactNodeCard uuid={uuid} />
            ) : (
              <NodeCard uuid={uuid} />
            )}
          </div>
        )),
    [orderedUuids, mode],
  );
  const showGroupTabs =
    themeSettings.isReady && themeSettings.showGroupTabs && groupOptions.length > 0;
  const showHomeSort = sortEnabled && visibleNodes.length > 1;
  // 地区栏:只有一个地区时筛选无意义,>1 才显示。
  const showRegionBar =
    themeSettings.isReady && themeSettings.showRegionBar && regionOptions.length > 1;
  // 分组标签栏与卡片网格共用列定义，让标签栏左缘对齐首卡。
  const isMini = mode === "mini";
  const isList = mode === "list";
  const { className: gridClassName, minColumnWidth } = GRID_LAYOUT[mode];
  const gridWrapClassName = isMini ? `${gridClassName} node-grid-mini` : gridClassName;
  const gridStyle = isList
    ? undefined
    : isMini
      ? ({ "--mini-card-min-width": `${minColumnWidth}px` } as MiniGridStyle)
      : { gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${minColumnWidth}px), 1fr))` };
  const gridElement = (
    <div className={gridWrapClassName} style={gridStyle}>
      {cards}
    </div>
  );
  const showFilterBar = showGroupTabs || showRegionBar || showHomeSort;

  if (!themeSettings.isReady || !storeHydrated) {
    if (!nodeInfoError) return null;
    return (
      <div
        className="flex h-[40vh] flex-col items-center justify-center gap-2 text-(--text-tertiary)"
        aria-live="polite"
      >
        <span className="text-[14px]">{t("节点数据暂时无法加载")}</span>
        <span className="text-[12px]">{t("正在等待后端自动重试")}</span>
      </div>
    );
  }

  // 资产页悬浮入口 + 首页概览卡在「空节点」与正常两个分支里完全一致，提取一次复用。
  const homeHeader = (
    <>
      {showCostFloatingButton && <DraggableCostBall />}
      <HomeBrand siteName={siteName} />
      {showHomeOverview && (
        <HomeOverviewCards
          overview={overview}
          dense={mode === "mini" || mode === "list"}
          showDetailButton={showCostDetailButton}
          showAssetCard={showAssetCard}
          showEarthGlobe={themeSettings.showEarthGlobe}
          renewalReminderDays={
            themeSettings.isReady ? themeSettings.renewalReminderDays : 0
          }
          renewalNodes={renewalNodes}
          costSummary={costSummary}
          costLoading={costLoading}
          showOverviewRatings={themeSettings.showOverviewRatings}
          showBandwidthRating={themeSettings.showBandwidthRating}
          bandwidthRatingLabels={themeSettings.bandwidthRatingLabels}
          showAssetRating={themeSettings.showAssetRating}
          assetRatingLabels={themeSettings.assetRatingLabels}
          visibleNodes={visibleNodes}
          nameByUuid={nameByUuid}
          clusterOverviewMode={themeSettings.clusterOverviewMode}
          matrixColorTheme={themeSettings.matrixColorTheme}
          matrixMockFill={themeSettings.matrixMockFill}
          matrixBootAnimation={themeSettings.matrixBootAnimation}
          matrixBootEffect={themeSettings.matrixBootEffect}
          matrixCustomPattern={themeSettings.matrixCustomPattern}
        />
      )}
    </>
  );

  if (visibleNodes.length === 0) {
    return (
      <>
        {homeHeader}
        <div className="flex h-[40vh] flex-col items-center justify-center gap-2 text-(--text-tertiary)">
          <span className="text-[15px]">{t("尚未连接到任何节点")}</span>
          <span className="text-[12px]">{t("等待后端推送或前往管理后台添加")}</span>
        </div>
      </>
    );
  }

  return (
    <>
      {homeHeader}
      <section
        className="mao-cluster-card"
        aria-label={t("服务器集群与监控列表")}
        data-palette={themeSettings.matrixColorTheme || "default"}
      >
        {showFilterBar && (
          <div className="mao-filter-bar">
            <div className="mao-filter-bar-left">
              {showGroupTabs && (
                <GroupTabs
                  groups={groupOptions}
                  selectedGroup={selectedGroup}
                  onSelectGroup={setSelectedGroup}
                />
              )}
              {showRegionBar && (
                <RegionTabs
                  regions={regionOptions}
                  selectedRegion={selectedRegion}
                  onSelectRegion={setSelectedRegion}
                  onReorder={handleRegionReorder}
                />
              )}
            </div>
            {showHomeSort && (
              <div className="mao-filter-bar-right">
                <HomeSortControl state={sort} />
              </div>
            )}
          </div>
        )}
        <div className="mao-node-grid-wrap">
          {isList ? (
            <NodeListView uuids={orderedUuids} />
          ) : (
            gridElement
          )}
        </div>
      </section>
    </>
  );
}
