import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { Lock, WifiOff, RotateCw, ArrowRight } from "lucide-react";
import { TurnstileGate } from "./TurnstileGate";
import { RealtimeSessionPrompt } from "./RealtimeSessionPrompt";
import { SiteThemeSyncNotice } from "./SiteThemeSyncNotice";
import { Spinner } from "@/components/ui/Spinner";
import { useAppearance } from "@/hooks/useAppearance";
import { useAuth } from "@/hooks/useAuth";
import { usePublicConfig } from "@/hooks/usePublicConfig";
import { useSiteMetadata, readStoredSiteMetadata } from "@/hooks/useSiteMetadata";
import { useTurnstileVerificationRequired } from "@/hooks/useTurnstileVerification";
import { useMetricColorsSync } from "@/hooks/useMetricColors";
import { useNodeStoreStatus } from "@/hooks/useNode";
import { getAdminUrl } from "@/services/cfsm/config";
import { HomeSkeleton } from "./HomeSkeleton";
import { t, useLang } from "@/i18n";
export function AppShell() {
  useLang();
  useAppearance();
  useSiteMetadata();
  useMetricColorsSync();

  const { pathname, search } = useLocation();
  const publicConfig = usePublicConfig();
  const auth = useAuth();
  const cachedMeta = readStoredSiteMetadata();
  const siteName =
    publicConfig.data?.sitename?.trim() ||
    cachedMeta.siteName ||
    (publicConfig.isPending ? "" : "CF-Server-Monitor");
  const needsVerification = useTurnstileVerificationRequired();
  const normalizedPath = (pathname.replace(/\/+$/, "") || "/").toLowerCase();
  const isDataRoute =
    normalizedPath === "/" ||
    normalizedPath === "/assets" ||
    normalizedPath.startsWith("/server/") ||
    normalizedPath.startsWith("/instance/");
  const isCheckingAccess =
    isDataRoute &&
    (publicConfig.isPending ||
      (publicConfig.data?.private_site === true && auth.isPending));
  const isMockError =
    new URLSearchParams(search).get("mock_error") === "1" ||
    new URLSearchParams(search).get("mock-error") === "1" ||
    (typeof window !== "undefined" &&
      (new URLSearchParams(window.location.search).get("mock_error") === "1" ||
        new URLSearchParams(window.location.search).get("mock-error") === "1"));
  const accessError =
    isMockError || (isDataRoute && publicConfig.isError && !publicConfig.data);
  const isPrivateVisitor =
    isDataRoute &&
    publicConfig.data?.private_site === true &&
    !auth.isPending &&
    auth.data?.logged_in !== true;
  // 站点要人机验证、还没验证：数据页一个都不挂。挂上去节点 store 就去请求 `/api/servers`，没凭证被 403，
  // 「节点数据暂时无法加载」露在验证弹窗后面；验证过了还得按失败退避干等下一次重试（线上实测间隔
  // 10、15、25 秒往上涨，最长 80 秒）。不挂的话 store 根本不启动，验证一过页面挂上来就是一次全新的首屏同步。
  // 用了一小时凭证过期、中途重新弹验证时同理：页面先卸掉（实时连接跟着断，弹窗挡着也看不见），过了再重新拉。
  const awaitingVerification = isDataRoute && needsVerification;
  const isThemeManage =
    new URLSearchParams(search).get("view") === "theme-manage" ||
    (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("view") === "theme-manage");
  const isHomeDashboard = normalizedPath === "/" && !isThemeManage;
  const pendingHomeScrollRef = useRef(false);

  // 从别的页面点站点名回首页时，hash 路由不会把滚动位置归零；等新页面挂好后再回到顶部。
  useLayoutEffect(() => {
    if (!pendingHomeScrollRef.current) return;
    pendingHomeScrollRef.current = false;
    window.scrollTo({ top: 0, left: 0 });
  }, [pathname, search]);

  const handleBrandClick = (event: MouseEvent<HTMLAnchorElement>) => {
    // 带修饰键 / 非左键的点击（新标签页打开等）交给浏览器和 <Link> 自己处理
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    if (!isHomeDashboard) {
      pendingHomeScrollRef.current = true;
      return;
    }
    // 已经在首页：路由不会变，改成滚回顶部，链接始终有反馈
    event.preventDefault();
    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
  };
  const canHydrateHome =
    isHomeDashboard &&
    !isCheckingAccess &&
    !accessError &&
    !awaitingVerification &&
    !isPrivateVisitor;
  const homeStoreStatus = useNodeStoreStatus(canHydrateHome);
  const isCheckingHomeData =
    canHydrateHome && !homeStoreStatus.hydrated && !homeStoreStatus.nodeInfoError;
  const isCheckingShell = isCheckingAccess || isCheckingHomeData;

  return (
    <div className="relative flex min-h-screen flex-col">
      <TurnstileGate />
      {/* SAO 风格顶部导航 Bar 框架 */}
      <header className="mao-top-nav-bar">
        <div className="mx-auto flex h-12 w-full max-w-[1280px] items-center justify-between px-3 sm:px-4 md:px-5">
          {/* 图标 + 站点名整块是回首页的链接：任何页面都能点，首页内再点则滚回顶部 */}
          <Link
            to="/"
            className="mao-nav-brand-left flex items-center gap-2.5"
            onClick={handleBrandClick}
          >
            <SiteLogo />
            <span className="mao-nav-title" title={siteName}>
              {siteName}
            </span>
          </Link>
          <div className="flex items-center gap-2 min-w-9" />
        </div>
      </header>
      <main className="app-main flex-1 px-3 pb-6 pt-3.5 sm:px-4 md:px-5">
        <div className="mx-auto w-full max-w-[1280px]">
          {isCheckingShell ? (
            isHomeDashboard && !isPrivateVisitor ? (
              <HomeSkeleton />
            ) : (
              <div className="flex min-h-[60vh] items-center justify-center">
                <Spinner size={24} />
              </div>
            )
          ) : accessError ? (
            <AccessError onRetry={() => void publicConfig.refetch()} />
          ) : awaitingVerification ? (
            // 验证弹窗是全屏遮罩，这里只占住高度，免得页脚顶上来。
            <div className="min-h-[60vh]" aria-hidden />
          ) : isPrivateVisitor ? (
            <PrivateSiteGate />
          ) : (
            <Outlet />
          )}
        </div>
      </main>
      <RealtimeSessionPrompt />
      <SiteThemeSyncNotice />
    </div>
  );
}

/**
 * 页头站点图标：和浏览器标签页同一个图标 —— 后端把后台「外观设置」里的站点图标写进页面的
 * `<link rel="icon">`（见后端 injectFavicon），这里直接读它。没配图标时那条链接指向后端默认的
 * /favicon.ico，同样是站点自己的图标。读不到或图片加载失败才退回 SAO 的螺旋图形。
 */
function readSiteIconHref(): string | null {
  if (typeof document === "undefined") return null;
  const link = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  const href = link?.getAttribute("href")?.trim();
  return href ? link!.href : null;
}

function SiteLogo() {
  const [src] = useState(readSiteIconHref);
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        width={20}
        height={20}
        className="size-5 shrink-0 rounded-[4px] object-contain"
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="text-(--text-primary)"
      aria-hidden
    >
      <path stroke="none" d="M0 0h24v24H0z" fill="none" />
      <path d="M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />
      <path d="M16.924 11.132a5 5 0 1 0 -4.056 5.792" />
      <path d="M3 12a9 9 0 1 0 9 -9" />
    </svg>
  );
}

function AccessError({ onRetry }: { onRetry: () => void }) {
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = () => {
    setRefreshing(true);
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      if (sp.has("mock_error") || sp.has("mock-error")) {
        sp.delete("mock_error");
        sp.delete("mock-error");
        const nextUrl =
          window.location.pathname + (sp.toString() ? `?${sp.toString()}` : "");
        window.location.href = nextUrl;
        return;
      }
      window.location.reload();
    } else {
      onRetry();
    }
  };

  return (
    <div className="flex min-h-[60vh] items-center justify-center py-10">
      <section className="access-error-card" role="alert" aria-live="assertive">
        <div className="access-error-icon-wrap" aria-hidden="true">
          <WifiOff size={22} strokeWidth={2} />
        </div>
        <div className="space-y-1.5">
          <h2 className="access-error-title">{t("无法读取站点配置")}</h2>
          <p className="access-error-desc">
            {t("与监控服务通信失败或接口未响应，请检查网络连接后重试。")}
          </p>
        </div>
        <div className="access-error-actions">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="access-error-refresh-btn"
          >
            <RotateCw
              size={14}
              className={refreshing ? "animate-spin" : ""}
              aria-hidden="true"
            />
            <span>{refreshing ? t("正在刷新…") : t("刷新页面")}</span>
          </button>
        </div>
      </section>
    </div>
  );
}

function PrivateSiteGate() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center py-10">
      <section className="access-error-card" role="alert">
        <div className="access-error-icon-wrap is-lock" aria-hidden="true">
          <Lock size={22} strokeWidth={2} />
        </div>
        <div className="space-y-1.5">
          <h2 className="access-error-title">{t("站点已设为私有")}</h2>
          <p className="access-error-desc">
            {t("该探针已被站长设为私有访问，登录后即可查看节点实时状态。")}
          </p>
        </div>
        <div className="access-error-actions">
          <a
            href={getAdminUrl()}
            target="_blank"
            rel="noopener noreferrer"
            className="access-error-refresh-btn"
          >
            <span>{t("前往登录")}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </a>
        </div>
      </section>
    </div>
  );
}
