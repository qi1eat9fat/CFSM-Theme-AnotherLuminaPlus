import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import createGlobe, { type Arc, type COBEOptions, type Globe, type Marker } from "cobe";
import { ChevronDown, ChevronUp } from "lucide-react";
import { clsx } from "clsx";
import { Flag } from "@/components/ui/Flag";
import { usePreferences } from "@/hooks/usePreferences";
import { formatByteRate } from "@/utils/format";
import { getCoordByCountryCode, getCountryCodeFromRegion } from "@/utils/geo";
import { t } from "@/i18n";

export interface GlobeNodeSample {
  region: string;
  online: boolean | null;
  netUp: number;
  netDown: number;
}

interface GlobeRegionCluster {
  code: string;
  coord: [number, number];
  servers: number;
  onlineServers: number;
}

interface RegionRate {
  up: number;
  down: number;
}

const INITIAL_THETA = 0.22;
const MIN_THETA = -0.65;
const MAX_THETA = 0.65;
const CHINA_COORD: readonly [number, number] = getCoordByCountryCode("CN") ?? [35.8617, 104.1954];
const DEFAULT_PHI = normalizePhi(-Math.PI / 2 - (CHINA_COORD[1] * Math.PI) / 180);
const GLOBE_RADIUS = 0.8;
const GLOBE_SCALE = 1;
const MARKER_ELEVATION = 0;
const AUTO_ROTATE_SPEED = 0.002;
const ORIENTATION_IDLE_EPSILON = 1e-5;

function normalizePhi(value: number): number {
  const circle = Math.PI * 2;
  let next = value % circle;
  if (next <= -Math.PI) next += circle;
  if (next > Math.PI) next -= circle;
  return next;
}

function clampTheta(value: number): number {
  return Math.min(Math.max(value, MIN_THETA), MAX_THETA);
}

function getCappedDpr(): number {
  if (typeof window === "undefined") return 1;
  return Math.min(window.devicePixelRatio || 1, 2);
}

function supportsWebgl(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("webgl2") || canvas.getContext("webgl");
    if (!context) return false;
    context.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function coordToGlobePoint([lat, lon]: readonly [number, number]): [number, number, number] {
  const latRad = (lat * Math.PI) / 180;
  const lonRad = (lon * Math.PI) / 180 - Math.PI;
  const cosLat = Math.cos(latRad);
  return [-cosLat * Math.cos(lonRad), Math.sin(latRad), cosLat * Math.sin(lonRad)];
}

function getEmeraldPalette(isDark: boolean) {
  if (isDark) {
    return {
      dark: 1,
      mapBrightness: 4,
      baseColor: [0.32, 0.33, 0.4] as [number, number, number],
      markerColor: [0.4, 0.7, 1.0] as [number, number, number],
      glowColor: [0.2, 0.25, 0.45] as [number, number, number],
      arcColor: [0.45, 0.75, 1.0] as [number, number, number],
    };
  }
  return {
    dark: 0,
    mapBrightness: 6,
    baseColor: [1, 1, 1] as [number, number, number],
    markerColor: [0.21, 0.51, 0.93] as [number, number, number],
    glowColor: [1, 1, 1] as [number, number, number],
    arcColor: [0.21, 0.51, 0.93] as [number, number, number],
  };
}

const VISITOR_COUNTRY_STORAGE_KEY = "cfsm-luminaplus:visitor-country";
let cachedVisitorCountry: string | null | undefined;
let visitorCountryPromise: Promise<string | null> | null = null;

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response | null> {
  if (typeof fetch !== "function") return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    return res.ok ? res : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function readStoredVisitorCountry(): string | null {
  try {
    const raw = window.sessionStorage.getItem(VISITOR_COUNTRY_STORAGE_KEY)?.trim().toUpperCase();
    return raw && getCoordByCountryCode(raw) ? raw : null;
  } catch {
    return null;
  }
}

function writeStoredVisitorCountry(code: string) {
  try {
    window.sessionStorage.setItem(VISITOR_COUNTRY_STORAGE_KEY, code);
  } catch {
    // 忽略存储不可用
  }
}

/**
 * 解析访客所在国家/地区代码以绘制地球汇聚弧线：
 * 1. 优先读 Cloudflare 同源 `/cdn-cgi/trace` 的 `loc=`（零跨域、毫秒级）；
 * 2. 回退到 CF-Server-Monitor CSP 白名单内置的 `api.ip.sb` / `ipwho.is`（与 emerald 同源）。
 */
async function resolveVisitorCountryCode(): Promise<string | null> {
  if (cachedVisitorCountry !== undefined) return cachedVisitorCountry;
  if (typeof window === "undefined") return null;

  const stored = readStoredVisitorCountry();
  if (stored) {
    cachedVisitorCountry = stored;
    return stored;
  }

  if (!visitorCountryPromise) {
    visitorCountryPromise = (async () => {
      // 1. 同源 Cloudflare trace（Workers 部署直接可用）
      const traceRes = await fetchWithTimeout("/cdn-cgi/trace", 2500);
      if (traceRes) {
        const text = await traceRes.text().catch(() => "");
        const match = text.match(/^loc=([A-Z]{2})$/m);
        const code = match?.[1];
        if (code && code !== "XX" && getCoordByCountryCode(code)) {
          writeStoredVisitorCountry(code);
          cachedVisitorCountry = code;
          return code;
        }
      }

      // 2. api.ip.sb（CFSM 默认 CSP connect-src 已放行）
      const ipSbRes = await fetchWithTimeout("https://api.ip.sb/geoip", 3500);
      if (ipSbRes) {
        const data = (await ipSbRes.json().catch(() => null)) as { country_code?: string } | null;
        const code = data?.country_code?.trim().toUpperCase();
        if (code && getCoordByCountryCode(code)) {
          writeStoredVisitorCountry(code);
          cachedVisitorCountry = code;
          return code;
        }
      }

      // 3. ipwho.is（CFSM 默认 CSP connect-src 已放行）
      const ipWhoRes = await fetchWithTimeout("https://ipwho.is/", 3500);
      if (ipWhoRes) {
        const data = (await ipWhoRes.json().catch(() => null)) as {
          success?: boolean;
          country_code?: string;
        } | null;
        const code = data?.success !== false ? data?.country_code?.trim().toUpperCase() : undefined;
        if (code && getCoordByCountryCode(code)) {
          writeStoredVisitorCountry(code);
          cachedVisitorCountry = code;
          return code;
        }
      }

      cachedVisitorCountry = null;
      return null;
    })().finally(() => {
      visitorCountryPromise = null;
    });
  }
  return visitorCountryPromise;
}

function formatRegionRate(bytesPerSec: number): string {
  const { value, unit } = formatByteRate(bytesPerSec);
  return `${value} ${unit}`;
}

/**
 * 3D 点阵地球（1:1 照搬 cf-server-monitor-theme-emerald 的 NodeEarthGlobe）：
 * - cobe 锐利点阵（mapSamples: 10000、diffuse: 1.2、无模糊滤镜、0.002 转速）
 * - 精确球面投影 + 背面平滑虚化淡出（opacity + blur(20px)）
 * - 地区国旗 + 汇总实时 ↑/↓ 网速浮标 + 左上角在线/离线脉冲角标
 */
export const DotMatrixGlobe = memo(function DotMatrixGlobe({
  nodes,
  className,
  onUnavailable,
}: {
  nodes: readonly GlobeNodeSample[];
  className?: string;
  onUnavailable?: () => void;
}) {
  const { resolvedAppearance } = usePreferences();
  const isDark = resolvedAppearance === "dark";
  const [unavailable, setUnavailable] = useState(() => !supportsWebgl());
  const [visitorCountryCode, setVisitorCountryCode] = useState<string | null>(
    () => (cachedVisitorCountry !== undefined ? cachedVisitorCountry : null),
  );

  useEffect(() => {
    if (unavailable) return;
    let active = true;
    void resolveVisitorCountryCode().then((code) => {
      if (active && code) setVisitorCountryCode(code);
    });
    return () => {
      active = false;
    };
  }, [unavailable]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const globeRef = useRef<Globe | null>(null);
  const overlayElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const clustersRef = useRef<GlobeRegionCluster[]>([]);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 320, height: 320 });
  const orientationRef = useRef({
    phi: DEFAULT_PHI,
    targetPhi: DEFAULT_PHI,
    theta: INITIAL_THETA,
    targetTheta: INITIAL_THETA,
    isPointerDown: false,
    lastPointerX: 0,
    lastPointerY: 0,
  });
  const visibilityRef = useRef({
    documentVisible: typeof document === "undefined" ? true : document.visibilityState === "visible",
    elementVisible: true,
  });
  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;

  // 节点按地区聚合（结构仅随地区和在线数变化，不随每秒网速变化）
  const regionTopologyKey = useMemo(
    () =>
      nodes
        .map((node) => `${node.region}:${node.online === true ? 1 : 0}`)
        .join("|"),
    [nodes],
  );

  const clusters = useMemo<GlobeRegionCluster[]>(() => {
    const map = new Map<string, GlobeRegionCluster>();
    for (const node of nodes) {
      const code = getCountryCodeFromRegion(node.region);
      if (!code) continue;
      const coord = getCoordByCountryCode(code);
      if (!coord) continue;
      let entry = map.get(code);
      if (!entry) {
        entry = { code, coord, servers: 0, onlineServers: 0 };
        map.set(code, entry);
      }
      entry.servers += 1;
      if (node.online === true) entry.onlineServers += 1;
    }
    return Array.from(map.values()).sort(
      (left, right) => right.servers - left.servers || left.code.localeCompare(right.code),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 地区拓扑未变时保持 clusters 引用稳定，避免无谓更新 cobe markers
  }, [regionTopologyKey]);
  clustersRef.current = clusters;

  // 每个地区的在线实时上下行速率汇总
  const regionRates = useMemo(() => {
    const map = new Map<string, RegionRate>();
    for (const node of nodes) {
      if (node.online !== true) continue;
      const code = getCountryCodeFromRegion(node.region);
      if (!code) continue;
      let entry = map.get(code);
      if (!entry) {
        entry = { up: 0, down: 0 };
        map.set(code, entry);
      }
      entry.up += node.netUp || 0;
      entry.down += node.netDown || 0;
    }
    return map;
  }, [nodes]);

  const totalServers = nodes.length;
  const onlineServers = useMemo(
    () => nodes.reduce((sum, node) => sum + (node.online === true ? 1 : 0), 0),
    [nodes],
  );
  const offlineServers = totalServers - onlineServers;

  const markers = useMemo<Marker[]>(
    () =>
      clusters.map((cluster) => ({
        location: cluster.coord,
        size: 0, // 不渲染圆点，由浮标卡片定位展示
      })),
    [clusters],
  );
  const markersRef = useRef<Marker[]>(markers);
  markersRef.current = markers;

  // 与 emerald 同源：优先从各地区汇聚到访客位置；未获取到访客位置时回退到主地区 hub 拓扑，保证始终有连线
  const visitorCoord = useMemo(
    () => getCoordByCountryCode(visitorCountryCode),
    [visitorCountryCode],
  );
  const arcs = useMemo<Arc[]>(() => {
    if (clusters.length === 0) return [];
    if (visitorCoord) {
      return clusters
        .filter((cluster) => cluster.code !== visitorCountryCode)
        .map((cluster) => ({
          from: cluster.coord,
          to: visitorCoord,
        }));
    }
    if (clusters.length < 2) return [];
    const hub = clusters[0]!.coord;
    return clusters.slice(1).map((cluster) => ({
      from: cluster.coord,
      to: hub,
    }));
  }, [clusters, visitorCoord, visitorCountryCode]);
  const arcsRef = useRef<Arc[]>(arcs);
  arcsRef.current = arcs;

  const markUnavailable = useCallback(() => {
    setUnavailable(true);
    onUnavailableRef.current?.();
  }, []);

  useEffect(() => {
    if (unavailable) onUnavailableRef.current?.();
  }, [unavailable]);

  const readSize = useCallback(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    const width = container?.clientWidth || canvas?.clientWidth || 320;
    const height = container?.clientHeight || canvas?.clientHeight || width;
    sizeRef.current = { width, height };
    return sizeRef.current;
  }, []);

  const syncClusterOverlayPosition = useCallback(
    (cluster: GlobeRegionCluster, el: HTMLDivElement) => {
      const { width, height } = sizeRef.current;
      if (width <= 0 || height <= 0) {
        el.style.opacity = "0";
        el.style.filter = "blur(20px)";
        return;
      }

      const { phi, theta } = orientationRef.current;
      const aspect = width / height;
      const cosTheta = Math.cos(theta);
      const sinTheta = Math.sin(theta);
      const cosPhi = Math.cos(phi);
      const sinPhi = Math.sin(phi);
      const markerRadius = GLOBE_RADIUS + MARKER_ELEVATION;
      const visibleThreshold = GLOBE_RADIUS * GLOBE_RADIUS;
      const [baseX, baseY, baseZ] = coordToGlobePoint(cluster.coord);
      const x = baseX * markerRadius;
      const y = baseY * markerRadius;
      const z = baseZ * markerRadius;
      const screenX = cosPhi * x + sinPhi * z;
      const screenY = sinPhi * sinTheta * x + cosTheta * y - cosPhi * sinTheta * z;
      const visible =
        -sinPhi * cosTheta * x + sinTheta * y + cosPhi * cosTheta * z >= 0 ||
        screenX * screenX + screenY * screenY >= visibleThreshold;
      const xPx = ((screenX / aspect) * GLOBE_SCALE + 1) * (width / 2);
      const yPx = (-screenY * GLOBE_SCALE + 1) * (height / 2);

      el.style.transform = `translate3d(${xPx}px, ${yPx}px, 0)`;
      el.style.opacity = visible ? "1" : "0";
      el.style.filter = visible ? "blur(0px)" : "blur(20px)";
    },
    [],
  );

  const syncClusterOverlayPositions = useCallback(() => {
    for (const cluster of clustersRef.current) {
      const el = overlayElsRef.current.get(cluster.code);
      if (!el) continue;
      syncClusterOverlayPosition(cluster, el);
    }
  }, [syncClusterOverlayPosition]);

  useEffect(() => {
    if (unavailable) return;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const { width, height } = readSize();
    const palette = getEmeraldPalette(isDark);
    const initialOptions: COBEOptions = {
      devicePixelRatio: getCappedDpr(),
      width,
      height,
      phi: orientationRef.current.phi,
      theta: orientationRef.current.theta,
      dark: palette.dark,
      diffuse: 1.2,
      mapSamples: 10000,
      mapBrightness: palette.mapBrightness,
      baseColor: palette.baseColor,
      markerColor: palette.markerColor,
      glowColor: palette.glowColor,
      markers: markersRef.current,
      arcs: arcsRef.current,
      arcColor: palette.arcColor,
      arcWidth: 0.8,
      arcHeight: 0.4,
      markerElevation: MARKER_ELEVATION,
    };

    let instance: Globe;
    try {
      instance = createGlobe(canvas, initialOptions);
    } catch {
      markUnavailable();
      return;
    }
    globeRef.current = instance;

    let rafId: number | null = null;
    const reducedMotion = prefersReducedMotion();

    const syncFrame = () => {
      const currentGlobe = globeRef.current;
      if (!currentGlobe) return;
      const { width: w, height: h } = readSize();
      currentGlobe.update({
        phi: orientationRef.current.phi,
        theta: orientationRef.current.theta,
        width: w,
        height: h,
      });
      syncClusterOverlayPositions();
    };

    const stopLoop = () => {
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = () => {
      rafId = null;
      const currentGlobe = globeRef.current;
      if (
        !currentGlobe ||
        !visibilityRef.current.documentVisible ||
        !visibilityRef.current.elementVisible
      ) {
        return;
      }

      const state = orientationRef.current;
      const prevPhi = state.phi;
      const prevTheta = state.theta;
      if (!state.isPointerDown && !reducedMotion) {
        state.targetPhi += AUTO_ROTATE_SPEED;
      }
      state.phi = state.targetPhi;
      state.theta = state.targetTheta;

      if (
        Math.abs(state.phi - prevPhi) >= ORIENTATION_IDLE_EPSILON ||
        Math.abs(state.theta - prevTheta) >= ORIENTATION_IDLE_EPSILON
      ) {
        const { width: w, height: h } = sizeRef.current;
        currentGlobe.update({ phi: state.phi, theta: state.theta, width: w, height: h });
        syncClusterOverlayPositions();
      }

      rafId = requestAnimationFrame(tick);
    };

    const ensureLoop = () => {
      if (
        rafId == null &&
        visibilityRef.current.documentVisible &&
        visibilityRef.current.elementVisible
      ) {
        rafId = requestAnimationFrame(tick);
      }
    };

    syncClusterOverlayPositions();
    const initFrame = requestAnimationFrame(() => {
      syncFrame();
      ensureLoop();
    });

    const handleVisibilityChange = () => {
      visibilityRef.current.documentVisible = document.visibilityState === "visible";
      if (visibilityRef.current.documentVisible) {
        syncFrame();
        ensureLoop();
      } else {
        stopLoop();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        syncFrame();
      });
      resizeObserver.observe(container);
    }

    let intersectionObserver: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      intersectionObserver = new IntersectionObserver((entries) => {
        const visible = entries.some((entry) => entry.isIntersecting);
        visibilityRef.current.elementVisible = visible;
        if (visible) {
          syncFrame();
          ensureLoop();
        } else {
          stopLoop();
        }
      });
      intersectionObserver.observe(container);
    }

    const handleContextLost = (event: Event) => {
      event.preventDefault();
      markUnavailable();
    };
    canvas.addEventListener("webglcontextlost", handleContextLost);

    return () => {
      cancelAnimationFrame(initFrame);
      stopLoop();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      instance.destroy();
      globeRef.current = null;
      const cobeWrapper = canvas.parentElement;
      if (cobeWrapper && cobeWrapper !== container) {
        container.insertBefore(canvas, container.firstChild);
        cobeWrapper.remove();
      }
    };
  }, [isDark, markUnavailable, readSize, syncClusterOverlayPositions, unavailable]);

  useEffect(() => {
    const currentGlobe = globeRef.current;
    if (!currentGlobe) return;
    currentGlobe.update({ markers, arcs });
    syncClusterOverlayPositions();
  }, [arcs, markers, syncClusterOverlayPositions]);

  const setOverlayRef = useCallback(
    (code: string) => (el: HTMLDivElement | null) => {
      if (el) {
        el.style.willChange = "transform, opacity, filter";
        overlayElsRef.current.set(code, el);
        const cluster = clustersRef.current.find((item) => item.code === code);
        if (cluster) {
          syncClusterOverlayPosition(cluster, el);
        } else {
          el.style.opacity = "0";
          el.style.filter = "blur(20px)";
        }
      } else {
        overlayElsRef.current.delete(code);
      }
    },
    [syncClusterOverlayPosition],
  );

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const state = orientationRef.current;
    state.isPointerDown = true;
    state.lastPointerX = event.clientX;
    state.lastPointerY = event.clientY;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const state = orientationRef.current;
    if (!state.isPointerDown) return;
    const deltaX = event.clientX - state.lastPointerX;
    const deltaY = event.clientY - state.lastPointerY;
    state.lastPointerX = event.clientX;
    state.lastPointerY = event.clientY;
    state.targetPhi += deltaX / 200;
    state.targetTheta = clampTheta(state.targetTheta + deltaY / 300);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    orientationRef.current.isPointerDown = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  if (unavailable) return null;

  return (
    <div
      ref={containerRef}
      className={clsx("mao-earth-globe", className)}
      aria-label={t("节点分布点阵地球")}
    >
      <canvas
        ref={canvasRef}
        className="mao-earth-globe-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      />

      {clusters.map((cluster) => {
        const rate = regionRates.get(cluster.code) ?? { up: 0, down: 0 };
        return (
          <div
            key={cluster.code}
            ref={setOverlayRef(cluster.code)}
            className="mao-earth-globe-overlay"
            aria-hidden="true"
          >
            <span className="mao-earth-globe-overlay-flag">
              <Flag region={cluster.code} size={16} />
            </span>
            <div className="mao-earth-globe-overlay-rates tabular">
              <div className="mao-earth-globe-rate is-up">
                <ChevronUp size={11} strokeWidth={2.4} />
                <span>{formatRegionRate(rate.up)}</span>
              </div>
              <div className="mao-earth-globe-rate is-down">
                <ChevronDown size={11} strokeWidth={2.4} />
                <span>{formatRegionRate(rate.down)}</span>
              </div>
            </div>
          </div>
        );
      })}

      {totalServers > 0 && (
        <div
          className="mao-earth-globe-status tabular"
          aria-label={t("在线 {online} 台，离线 {offline} 台", {
            online: onlineServers,
            offline: offlineServers,
          })}
        >
          {onlineServers > 0 && (
            <span className="mao-earth-globe-status-item is-online">
              <span className="mao-earth-globe-status-dot" />
              <span>{onlineServers}</span>
            </span>
          )}
          {offlineServers > 0 && (
            <span className="mao-earth-globe-status-item is-offline">
              <span className="mao-earth-globe-status-dot" />
              <span>{offlineServers}</span>
            </span>
          )}
        </div>
      )}
    </div>
  );
});
