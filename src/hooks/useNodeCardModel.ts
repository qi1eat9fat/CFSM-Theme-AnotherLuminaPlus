import { useMemo } from "react";
import { useLang } from "@/i18n";
import { useHourlyClock, useMinuteClock } from "@/hooks/useClock";
import { useNodeCardSnapshots, useShowThreeNetDetails } from "@/hooks/useNode";
import {
  buildPingBuckets,
  useNodeMultiPingTaskIds,
  useNodePingOverview,
  useNodePingOverviewLines,
  usePingBuckets,
  useSelectedTaskId,
  withLiveLatency,
} from "@/hooks/usePingOverview";
import { useThemeSettings } from "@/hooks/useThemeSettings";
import { usePriceVisibility } from "@/hooks/usePriceVisibility";
import {
  CARRIER_TASK_BY_ID,
  EMPTY_ENABLED_CARRIER_TASK_IDS,
  PING_TIMEOUT_VALUE,
  carrierTaskName,
} from "@/services/cfsm/mappers";
import {
  useCarrierNames,
  useLatencyWindowMs,
  useThreeNetPanelCount,
} from "@/hooks/usePublicConfig";
import {
  CARRIER_LOSS_KEYS,
  type CarrierNames,
  type CarrierPingSnapshot,
  type HomepagePingDisplayLine,
  type HomepagePingLine,
  type PingLatencyColors,
  type PingLatencyThresholds,
} from "@/types/cfsm";
import { formatRenewalPrice } from "@/utils/billing";
import { getExpireTextColor } from "@/utils/expireStatus";
import {
  formatBytes,
  formatByteRate,
  formatExpireDays,
  formatUptimeDays,
  joinDisplayParts,
  parseTags,
} from "@/utils/format";
import {
  resolveCustomLatencyColor,
  resolveCustomLossColor,
  trafficUsageColor,
} from "@/utils/metricTone";
import { resolveTrafficUsage, trafficTypeLabel, type TrafficDisplay } from "@/utils/traffic";
import { resolveOsInfo } from "@/components/ui/OsLogo";

const COMPACT_LIVE_PING_MAX_COUNT = 4;

export interface LivePingChip {
  taskId: number;
  taskName: string;
  /** 有效延迟 (ms)，无数据时为 null（超时看 isTimeout）。 */
  value: number | null;
  /** 当前实时丢包率 (%)，缺失时为 null。 */
  loss: number | null;
  color: string;
  isTimeout: boolean;
}

const EMPTY_LIVE_PING_CHIPS: LivePingChip[] = [];

/**
 * 后端关闭「首页显示节点详情（show_three_net_details）」时的紧凑实时延迟标签，
 * 与 CF-Server-Monitor 原生 `ServerLatencyPanel.vue` 一致（按规范顺序取最多 4 条已启用线路）。
 */
export function buildLivePingChips({
  enabledTaskIds,
  ping,
  online,
  carrierNames,
  latencyThresholds,
  latencyColors,
  maxCount = COMPACT_LIVE_PING_MAX_COUNT,
}: {
  enabledTaskIds: readonly number[];
  ping: CarrierPingSnapshot | null;
  online: boolean | null;
  carrierNames: CarrierNames;
  latencyThresholds: PingLatencyThresholds;
  latencyColors: PingLatencyColors;
  maxCount?: number;
}): LivePingChip[] {
  if (maxCount <= 0 || enabledTaskIds.length === 0) return EMPTY_LIVE_PING_CHIPS;
  const chips: LivePingChip[] = [];
  for (const taskId of enabledTaskIds) {
    if (chips.length >= maxCount) break;
    const task = CARRIER_TASK_BY_ID.get(taskId);
    if (!task) continue;
    const rawPing = online === true && ping ? ping[task.key] : null;
    const rawLoss = online === true && ping ? ping[CARRIER_LOSS_KEYS[task.key]] : null;
    const isTimeout = rawPing === PING_TIMEOUT_VALUE;
    const value = rawPing != null && rawPing >= 0 ? rawPing : null;
    const color = isTimeout
      ? latencyColors.critical
      : value != null
        ? resolveCustomLatencyColor(value, latencyThresholds, latencyColors)
        : "var(--text-tertiary)";
    chips.push({
      taskId,
      taskName: carrierTaskName(taskId, carrierNames),
      value,
      loss: rawLoss,
      color,
      isTimeout,
    });
  }
  return chips;
}

interface NodeCardModelOptions {
  pingBucketCount?: number;
  includeMultiPing?: boolean;
}

export function shouldRenderHomepagePingBars(
  hasRealHomepagePingBinding: boolean,
  pingIsAssigned: boolean,
) {
  return hasRealHomepagePingBinding || pingIsAssigned;
}

export function useNodeCardModel(
  uuid: string,
  {
    pingBucketCount,
    includeMultiPing = false,
  }: NodeCardModelOptions = {},
) {
  // 下面几处 useMemo 里有按界面语言生成的文案（线路名、到期、Ping 空态），切语言要重算。
  const lang = useLang();
  const { meta, metrics, trafficTrend } = useNodeCardSnapshots(uuid);
  const {
    showCardGroup,
    showCardPrice,
    enableHomepageMultiPing,
    pingLatencyThresholds,
    pingLatencyColors,
    pingLossThresholds,
    pingLossColors,
  } = useThemeSettings();
  const { isPriceVisible } = usePriceVisibility();
  // 沿用 CF-Server-Monitor 后端配置：
  // 1. `sysConfig.show_three_net_details` 控制是否渲染历史柱/曲线（关闭时改为紧凑实时延迟标签）；
  // 2. `theme_options.three_net_panel_count` 控制面板条数上限（0 = 隐藏延迟区域，默认 3）；
  // 3. 每台节点实际启用的线路来自后端三态字段（false = 禁用，自动跳过）。
  const showThreeNetDetails = useShowThreeNetDetails();
  const threeNetPanelCount = useThreeNetPanelCount();
  const enabledCarrierTaskIds =
    metrics?.enabledCarrierTaskIds ?? EMPTY_ENABLED_CARRIER_TASK_IDS;
  const showLatencySection = threeNetPanelCount > 0 && enabledCarrierTaskIds.length > 0;
  // 行序按这台节点实际显示的线路排：CFSM 启用线路（截到 three_net_panel_count）打底，
  // 站点/本机在卡片上换过的行盖上去（PingLineSwitcher），和 useNodePingOverviewLines 共用一份。
  const nodeMultiPingTaskIds = useNodeMultiPingTaskIds(uuid);
  const multiPingActive =
    includeMultiPing &&
    showThreeNetDetails &&
    enableHomepageMultiPing &&
    showLatencySection &&
    nodeMultiPingTaskIds.length > 0;
  const singlePingActive = showThreeNetDetails && showLatencySection && !multiPingActive;
  const windowPing = useNodePingOverview(uuid, singlePingActive);
  const windowPingLines = useNodePingOverviewLines(uuid, multiPingActive);
  // 柱子来自后端窗口，数字用 WS 的实时值补一下 —— 理由见 `withLiveLatency`。
  // `metrics.ping` 在值没变时会沿用同一个对象，可以直接进依赖数组。
  const livePing = metrics?.online === true ? metrics.ping : null;
  const selectedTaskId = useSelectedTaskId(uuid);
  const realPing = useMemo(
    () =>
      selectedTaskId != null
        ? withLiveLatency(windowPing, livePing, selectedTaskId)
        : windowPing,
    [livePing, selectedTaskId, windowPing],
  );
  const realPingLines = useMemo<HomepagePingLine[]>(
    () =>
      windowPingLines.map((line) => ({
        ...withLiveLatency(line, livePing, line.taskId),
        taskId: line.taskId,
        taskName: line.taskName,
      })),
    [livePing, windowPingLines],
  );
  const hasRealHomepagePingBinding = multiPingActive || (showLatencySection && selectedTaskId != null);
  const now = useHourlyClock();
  const ping = realPing;
  // 状态跟随每条任务数据进入 Store,不再订阅全局 isRefreshing。这样后台轮询开始/结束
  // 时不会让所有节点卡片仅因一个布尔值变化而重渲染。
  const pingLoading =
    hasRealHomepagePingBinding && (ping.loadState ?? "pending") === "pending";
  const pingError =
    hasRealHomepagePingBinding && ping.loadState === "error";
  const shouldRenderPingBars = shouldRenderHomepagePingBars(
    hasRealHomepagePingBinding,
    ping.isAssigned,
  );
  // 掉线后延迟/丢包柱按最后一次上报截断，之后的格子涂红。用 `updatedAt` 而不是
  // 「发现掉线的时刻」：前者是节点真正停止上报的时间，红色从那里开始才对得上。
  const offlineSince =
    metrics && metrics.online === false && metrics.updatedAt > 0
      ? metrics.updatedAt
      : null;
  // 后端下发 latency_window.hours 时用它定柱子跨度；缺席就传 undefined，回退到
  // buildPingBuckets 的「从数据自推跨度」。四种视图都走这里，口径统一。
  const latencyWindowMs = useLatencyWindowMs();
  const carrierNames = useCarrierNames();
  const pingBuckets = usePingBuckets(
    ping,
    pingBucketCount,
    singlePingActive,
    offlineSince,
    latencyWindowMs,
  );
  // 与 usePingBuckets 同理:窗口按分钟前移,不依赖数据刷新才滑动。
  const bucketNow = useMinuteClock(multiPingActive);
  const homepagePingLines = useMemo<HomepagePingDisplayLine[]>(() => {
    if (!multiPingActive) {
      return [];
    }
    return nodeMultiPingTaskIds.map((taskId) => {
      const loaded = realPingLines.find((line) => line.taskId === taskId);
      const line: HomepagePingLine =
        loaded ?? {
          taskId,
          // 还没数据的占位行也用线路名（站长改过就跟着改），不然三条线里会混出一个「任务 #2」。
          taskName: carrierTaskName(taskId, carrierNames),
          client: uuid,
          isAssigned: true,
          loadState: "pending",
          lastValue: null,
          samples: [],
          max: 1,
          loss: null,
        };
      return {
        ...line,
        buckets: buildPingBuckets(
          line,
          pingBucketCount,
          bucketNow,
          offlineSince,
          latencyWindowMs,
        ),
      };
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 里面的文案按界面语言生成，切语言要重算
  }, [
    bucketNow,
    carrierNames,
    lang,
    latencyWindowMs,
    multiPingActive,
    nodeMultiPingTaskIds,
    offlineSince,
    pingBucketCount,
    realPingLines,
    uuid,
  ]);

  const livePingChips = useMemo<LivePingChip[]>(() => {
    if (showThreeNetDetails || !showLatencySection) return EMPTY_LIVE_PING_CHIPS;
    return buildLivePingChips({
      enabledTaskIds: enabledCarrierTaskIds,
      ping: metrics?.ping ?? null,
      online: metrics?.online ?? null,
      carrierNames,
      latencyThresholds: pingLatencyThresholds,
      latencyColors: pingLatencyColors,
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 线路默认名按界面语言生成，切语言要重算
  }, [
    carrierNames,
    enabledCarrierTaskIds,
    lang,
    metrics?.online,
    metrics?.ping,
    pingLatencyColors,
    pingLatencyThresholds,
    showLatencySection,
    showThreeNetDetails,
  ]);

  const metaModel = useMemo(() => {
    if (!meta) return null;
    const tags = parseTags(meta.tags);
    const group = showCardGroup ? meta.group : undefined;
    const subtitleParts = [group, meta.public_remark]
      .map((part) => part?.trim())
      .filter((part): part is string => Boolean(part));
    const subtitleLabels = new Set(subtitleParts.map((part) => part.toLowerCase()));
    const compactFooterTags = tags.filter(
      (tag) => !subtitleLabels.has(tag.label.trim().toLowerCase()),
    );
    const fallbackFooterTags =
      tags.length > 0
        ? tags
        : group
          ? [{ label: group, color: "gray" }]
          : [];
    return {
      tags,
      footerTags: fallbackFooterTags,
      compactFooterTags,
      subtitle: joinDisplayParts(subtitleParts),
      expire: formatExpireDays(meta.expired_at, now),
      expireColor: getExpireTextColor(meta.expired_at, now),
      // 「卡片显示价格」只作用于大卡片（NodeCard 自己收敛）；小卡片等布局照旧显示，
      // 未填价格显示「免费」。
      // 价格标签受「向访客公开价格与资产」配置及管理员临时隐藏切换管辖。
      showCardPrice,
      isPriceVisible,
      renewalPrice: isPriceVisible ? formatRenewalPrice(meta) : null,
      osName: resolveOsInfo(meta.os).name,
      loadBaseline: meta.cpu_cores > 0 ? meta.cpu_cores : 4,
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 里面的文案按界面语言生成，切语言要重算
  }, [meta, now, showCardGroup, showCardPrice, isPriceVisible, lang]);

  // ping 派生的颜色只在 ping item 变化时才变。
  const pingModel = useMemo(
    () => ({
      latencyColor: resolveCustomLatencyColor(
        ping.lastValue,
        pingLatencyThresholds,
        pingLatencyColors,
      ),
      lossColor: resolveCustomLossColor(
        ping.loss,
        pingLossThresholds,
        pingLossColors,
      ),
      hasRealHomepagePingBinding,
      // 保留旧字段供外部模型消费者兼容；它表示真实配置状态。
      hasHomepagePingBinding: hasRealHomepagePingBinding,
      shouldRenderPingBars,
      pingLoading,
      pingError,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 里面的文案按界面语言生成，切语言要重算
    [
      hasRealHomepagePingBinding,
      lang,
      ping,
      pingError,
      pingLatencyColors,
      pingLatencyThresholds,
      pingLoading,
      pingLossColors,
      pingLossThresholds,
      shouldRenderPingBars,
    ],
  );

  return useMemo(() => {
    if (!meta || !metrics || !metaModel) {
      return {
        node: undefined,
        trafficTrend,
        ping,
        pingBuckets,
        homepagePingLines,
        livePingChips,
        showLatencySection,
        showThreeNetDetails,
      };
    }

    const { loadBaseline } = metaModel;

    // 流量配额：按节点的 traffic_limit_type（与后端一致）把上/下行算成"已用"，
    // 在这里一次性算出剩余和使用占比，让两种卡片布局共用这套计算。
    // 配额是按计费周期重置的，必须用月度累计值，而不是探针生命周期的总量。
    const trafficUsage = resolveTrafficUsage(
      meta.traffic_limit_type,
      metrics.trafficUpMonthly,
      metrics.trafficDownMonthly,
      meta.traffic_limit,
    );
    const trafficUsedLabel = formatBytes(trafficUsage.used);
    // 不限量时渲染成 ∞，让剩余值和"已用/上限"那行与限量情况保持一致
    //（"剩余 ∞" + "2.73 GB / ∞"）。
    const trafficLimitLabel = trafficUsage.unlimited ? "∞" : formatBytes(trafficUsage.limit);
    const trafficColor = trafficUsage.unlimited
      ? "var(--status-success)"
      : trafficUsageColor(trafficUsage.fraction);
    const traffic: TrafficDisplay = {
      fraction: trafficUsage.fraction,
      color: trafficColor,
      remainingLabel: trafficUsage.unlimited ? "∞" : formatBytes(trafficUsage.remaining),
      detail: `${trafficUsedLabel} / ${trafficLimitLabel}`,
      typeLabel: trafficTypeLabel(meta.traffic_limit_type),
    };

    return {
      node: { ...meta, ...metrics },
      trafficTrend,
      ping,
      pingBuckets,
      homepagePingLines,
      livePingChips,
      showLatencySection,
      showThreeNetDetails,
      traffic,
      ...metaModel,
      ...pingModel,
      uptime: formatUptimeDays(metrics.uptime),
      loadFraction: Math.max(0, Math.min(1, metrics.load1 / loadBaseline)),
      upRate: formatByteRate(metrics.netUp),
      downRate: formatByteRate(metrics.netDown),
      isOnline: metrics.online === true,
      isOffline: metrics.online === false,
    };
  }, [
    homepagePingLines,
    livePingChips,
    meta,
    metrics,
    metaModel,
    pingModel,
    ping,
    pingBuckets,
    showLatencySection,
    showThreeNetDetails,
    trafficTrend,
  ]);
}
