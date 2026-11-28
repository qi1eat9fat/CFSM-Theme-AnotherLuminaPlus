import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import createGlobe, { type COBEOptions, type Globe, type Marker } from "cobe";
import { clsx } from "clsx";
import { Flag } from "@/components/ui/Flag";
import { usePreferences } from "@/hooks/usePreferences";
import { buildRegionGlobeClusters, type GlobeRegionCluster } from "@/utils/geo";
import { t } from "@/i18n";

const INITIAL_THETA = 0.22;
const MIN_THETA = -0.65;
const MAX_THETA = 0.65;
const CHINA_COORD: readonly [number, number] = [35.8617, 104.1954];
const DEFAULT_PHI = normalizePhi(-Math.PI / 2 - (CHINA_COORD[1] * Math.PI) / 180);
const AUTO_ROTATE_SPEED = 0.001;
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

function getDevicePixelRatio(): number {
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

function projectClusterStyle(
  coord: readonly [number, number],
  width: number,
  height: number,
  phi: number,
  theta: number,
): { transform: string; opacity: string } {
  const [lat, lng] = coord;
  const lambda = (lng * Math.PI) / 180;
  const beta = (lat * Math.PI) / 180;
  const radius = Math.min(width || 280, height || 280) * 0.5;
  const center = radius;
  const rotated = lambda + phi + Math.PI / 2;
  const x = Math.cos(beta) * Math.sin(rotated);
  const y =
    Math.sin(beta) * Math.cos(theta) -
    Math.cos(beta) * Math.cos(rotated) * Math.sin(theta);
  const z =
    Math.sin(beta) * Math.sin(theta) +
    Math.cos(beta) * Math.cos(rotated) * Math.cos(theta);
  const visible = z > -0.08;
  const nextX = (center + x * radius * 0.84).toFixed(1);
  const nextY = (center - y * radius * 0.84).toFixed(1);
  const scale = visible ? 1 : 0.72;

  return {
    transform: `translate3d(${nextX}px, ${nextY}px, 0) translate(-50%, -50%) scale(${scale})`,
    opacity: visible ? "1" : "0",
  };
}

function getGlobePalette(isDark: boolean) {
  if (isDark) {
    return {
      dark: 1,
      mapBrightness: 8,
      baseColor: [0.95, 0.95, 0.98] as [number, number, number],
      markerColor: [0.18, 0.78, 1.0] as [number, number, number],
      glowColor: [0.78, 0.9, 1.0] as [number, number, number],
    };
  }
  return {
    dark: 0,
    mapBrightness: 10,
    baseColor: [0.98, 0.98, 0.99] as [number, number, number],
    markerColor: [0.05, 0.35, 0.9] as [number, number, number],
    glowColor: [0.8, 0.9, 1.0] as [number, number, number],
  };
}

/**
 * 3D 点阵地球（移植自 komari-theme-Glassmorphism 的 NodeEarthCobeGlobe）：
 * 基于 cobe WebGL 点阵渲染，支持自动旋转、鼠标/触屏拖拽与节点地区国旗标点。
 */
export const DotMatrixGlobe = memo(function DotMatrixGlobe({
  regions,
  className,
  onUnavailable,
}: {
  regions: readonly (string | null | undefined)[];
  className?: string;
  onUnavailable?: () => void;
}) {
  const { resolvedAppearance } = usePreferences();
  const isDark = resolvedAppearance === "dark";
  const [unavailable, setUnavailable] = useState(() => !supportsWebgl());

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const globeRef = useRef<Globe | null>(null);
  const labelElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const clustersRef = useRef<GlobeRegionCluster[]>([]);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 280, height: 280 });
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

  const regionSignature = useMemo(() => regions.map((r) => r ?? "").join("|"), [regions]);
  const clusters = useMemo(
    () => buildRegionGlobeClusters(regions),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 节点地区串不变时保持引用稳定
    [regionSignature],
  );
  clustersRef.current = clusters;

  const markers = useMemo<Marker[]>(
    () =>
      clusters.map((cluster) => ({
        id: `region-${cluster.code.toLowerCase()}`,
        location: cluster.coord,
        size: 0,
      })),
    [clusters],
  );
  const markersRef = useRef<Marker[]>(markers);
  markersRef.current = markers;

  const markUnavailable = useCallback(() => {
    setUnavailable(true);
    onUnavailableRef.current?.();
  }, []);

  useEffect(() => {
    if (unavailable) onUnavailableRef.current?.();
  }, [unavailable]);

  const applyLabelStyles = useCallback(() => {
    const { width, height } = sizeRef.current;
    const { phi, theta } = orientationRef.current;
    for (const cluster of clustersRef.current) {
      const element = labelElementsRef.current.get(cluster.code);
      if (!element) continue;
      const style = projectClusterStyle(cluster.coord, width, height, phi, theta);
      element.style.transform = style.transform;
      if (element.style.opacity !== style.opacity) {
        element.style.opacity = style.opacity;
      }
    }
  }, []);

  const readSize = useCallback(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    const width = container?.clientWidth || canvas?.clientWidth || 280;
    const height = container?.clientHeight || canvas?.clientHeight || width;
    sizeRef.current = { width, height };
    return sizeRef.current;
  }, []);

  // 主生命周期：创建 cobe 实例、监听尺寸/可见性并驱动动画帧（深浅色切换时重建）
  useEffect(() => {
    if (unavailable) return;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const { width, height } = readSize();
    const palette = getGlobePalette(isDark);
    const initialOptions: COBEOptions = {
      devicePixelRatio: getDevicePixelRatio(),
      width,
      height,
      phi: orientationRef.current.phi,
      theta: orientationRef.current.theta,
      dark: palette.dark,
      diffuse: 0.5,
      mapSamples: 16000,
      mapBrightness: palette.mapBrightness,
      baseColor: palette.baseColor,
      markerColor: palette.markerColor,
      glowColor: palette.glowColor,
      markers: markersRef.current,
      markerElevation: 0,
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
      applyLabelStyles();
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
        applyLabelStyles();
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

    // 首帧立刻同步尺寸与国旗标点位置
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
      // cobe v2 可能会给 canvas 包一层外层容器，重建前归位避免嵌套叠加
      const cobeWrapper = canvas.parentElement;
      if (cobeWrapper && cobeWrapper !== container) {
        container.appendChild(canvas);
        cobeWrapper.remove();
      }
    };
  }, [applyLabelStyles, isDark, markUnavailable, readSize, unavailable]);

  // 节点地区变化时同步更新 markers 与标点定位
  useEffect(() => {
    const currentGlobe = globeRef.current;
    if (!currentGlobe) return;
    currentGlobe.update({ markers });
    applyLabelStyles();
  }, [applyLabelStyles, markers]);

  const setLabelRef = useCallback(
    (code: string) => (element: HTMLDivElement | null) => {
      if (element) {
        labelElementsRef.current.set(code, element);
        const cluster = clustersRef.current.find((item) => item.code === code);
        if (cluster) {
          const { width, height } = sizeRef.current;
          const { phi, theta } = orientationRef.current;
          const style = projectClusterStyle(cluster.coord, width, height, phi, theta);
          element.style.transform = style.transform;
          element.style.opacity = style.opacity;
        }
      } else {
        labelElementsRef.current.delete(code);
      }
    },
    [],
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
      {clusters.map((cluster) => (
        <div
          key={cluster.code}
          ref={setLabelRef(cluster.code)}
          className="mao-earth-globe-flag"
          aria-hidden="true"
        >
          <Flag region={cluster.code} size={18} />
        </div>
      ))}
    </div>
  );
});
