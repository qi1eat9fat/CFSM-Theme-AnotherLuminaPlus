import { memo } from "react";
import { clsx } from "clsx";
import type { LivePingChip } from "@/hooks/useNodeCardModel";
import { t, useLang } from "@/i18n";

type LivePingChipsDensity = "large" | "compact" | "mini";

/**
 * CF-Server-Monitor 后台关闭「首页显示节点详情（show_three_net_details）」时的紧凑实时延迟标签，
 * 与原生主题 `ServerLatencyPanel.vue` 保持同一口径：不渲染历史柱/曲线，只展示最多 4 条已启用线路的当前延迟。
 */
export const LivePingChips = memo(function LivePingChips({
  chips,
  density = "large",
  className,
}: {
  chips: LivePingChip[];
  density?: LivePingChipsDensity;
  className?: string;
}) {
  useLang();
  if (chips.length === 0) return null;

  return (
    <div
      className={clsx("live-ping-chips", `is-${density}`, className)}
      aria-label={t("网络延迟")}
    >
      {chips.map((chip) => {
        const valueLabel = chip.isTimeout
          ? t("超时")
          : chip.value != null
            ? `${Math.round(chip.value)}ms`
            : "—";
        const title =
          chip.loss != null
            ? t("{name} · 延迟 {latency} · 丢包 {loss}", {
                name: chip.taskName,
                latency: valueLabel,
                loss: `${chip.loss.toFixed(1)}%`,
              })
            : `${chip.taskName} · ${valueLabel}`;
        return (
          <span key={chip.taskId} className="live-ping-chip" title={title}>
            <span className="live-ping-chip-name">{chip.taskName}</span>
            <strong
              className="live-ping-chip-value tabular"
              style={{ color: chip.color }}
            >
              {chip.isTimeout ? (
                t("超时")
              ) : chip.value != null ? (
                <>
                  {Math.round(chip.value)}
                  <small>ms</small>
                </>
              ) : (
                "—"
              )}
            </strong>
          </span>
        );
      })}
    </div>
  );
});
