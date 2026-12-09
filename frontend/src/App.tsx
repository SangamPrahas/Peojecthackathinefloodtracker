import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import {
  Bell,
  ClipboardList,
  HelpCircle,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Map as MapIcon,
  Moon,
  Package,
  Settings,
  Sun,
  Truck,
  Wifi,
  WifiOff,
} from "lucide-react";
import { api, getStoredTokens, setStoredTokens, WS_BASE } from "./api";
import { t } from "./i18n";
import { useAppStore } from "./store";
import type { Lang, NotificationItem } from "./types";
import { AuthGate } from "./components/AuthGate";
import { AdminView, type AdminTab } from "./components/AdminView";
import { UserView, type UserTab } from "./components/UserView";
import { ChatDrawer } from "./components/ChatDrawer";

const ADMIN_TABS: {
  path: string;
  tab: AdminTab;
  labelKey: Parameters<typeof t>[1];
  icon: typeof LayoutDashboard;
}[] = [
  { path: "/admin", tab: "overview", labelKey: "tabOverview", icon: LayoutDashboard },
  { path: "/admin/requests", tab: "requests", labelKey: "tabRequests", icon: ClipboardList },
  { path: "/admin/map", tab: "map", labelKey: "tabMap", icon: MapIcon },
  { path: "/admin/supplies", tab: "supplies", labelKey: "tabSupplies", icon: Package },
  { path: "/admin/deliveries", tab: "deliveries", labelKey: "tabDeliveries", icon: Truck },
  { path: "/admin/settings", tab: "settings", labelKey: "tabSettings", icon: Settings },
];

const USER_TABS: {
  path: string;
  tab: UserTab;
  labelKey: Parameters<typeof t>[1];
  icon: typeof HelpCircle;
}[] = [
  { path: "/user", tab: "help", labelKey: "tabHelp", icon: HelpCircle },
  { path: "/user/requests", tab: "requests", labelKey: "tabMyRequests", icon: ListChecks },
  { path: "/user/supplies", tab: "supplies", labelKey: "tabSupplies", icon: Package },
  { path: "/user/tasks", tab: "tasks", labelKey: "tabTasks", icon: Truck },
];

export function App() {
  const {
    user,
    booting,
    theme,
    lang,
    mode,
    wsState,
    refreshSignal,
    toasts,
    setUser,
    setBooting,
    toggleTheme,
    setLang,
    setMode,
    setWsState,
    bumpRefresh,
    addToast,
  } = useAppStore();

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [hasTasks, setHasTasks] = useState(false);
  const lastEventIdRef = useRef(0);
  const navigate = useNavigate();
  const location = useLocation();

  const loadSession = useCallback(async () => {
    const tokens = getStoredTokens();
    if (!tokens?.access_token) {
      setUser(null);
      setBooting(false);
      return;
    }
    try {
      const me = await api.me();
      setUser(me);
      setNotifications(await api.notifications());
      if (me.role === "user") {
        const ms = await api.listMissions("live");
        setHasTasks(ms.length > 0);
      }
    } catch {
      setStoredTokens(null);
      setUser(null);
    } finally {
      setBooting(false);
    }
  }, [setUser, setBooting]);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    if (!user) return;
    const tokens = getStoredTokens();
    if (!tokens?.access_token) return;

    let ws: WebSocket | null = null;
    let pollTimer: number | null = null;
    let cancelled = false;

    const triggerRefresh = () => {
      bumpRefresh();
      void api.notifications().then(setNotifications).catch(() => {});
    };

    const startPolling = () => {
      if (pollTimer) return;
      setWsState("refreshed");
      pollTimer = window.setInterval(async () => {
        if (cancelled) return;
        try {
          const evts = await api.pollEvents(lastEventIdRef.current);
          if (evts.length > 0) {
            lastEventIdRef.current = Math.max(
              lastEventIdRef.current,
              ...evts.map((e) => e.id)
            );
            triggerRefresh();
          }
        } catch {
          setWsState("offline");
        }
      }, 5000);
    };

    try {
      ws = new WebSocket(`${WS_BASE}/ws?token=${encodeURIComponent(tokens.access_token)}`);
      ws.onopen = () => {
        if (!cancelled) setWsState("live");
      };
      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data) as { id?: number };
          if (data.id) lastEventIdRef.current = Math.max(lastEventIdRef.current, data.id);
        } catch {
          // ignore
        }
        triggerRefresh();
      };
      ws.onerror = () => {
        if (!cancelled) startPolling();
      };
      ws.onclose = () => {
        if (!cancelled) startPolling();
      };
    } catch {
      startPolling();
    }

    return () => {
      cancelled = true;
      if (ws && ws.readyState === WebSocket.OPEN) ws.close();
      if (pollTimer) window.clearInterval(pollTimer);
    };
  }, [user, bumpRefresh, setWsState]);

  const logout = () => {
    setStoredTokens(null);
    setUser(null);
    setMode("live");
    setHasTasks(false);
    navigate("/");
  };

  const markRead = async (id: number) => {
    try {
      await api.markNotificationRead(id);
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, status: "READ" } : n))
      );
    } catch {
      // ignore
    }
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-[#0B1220] flex items-center justify-center text-slate-400 text-sm">
        Loading...
      </div>
    );
  }

  if (!user) {
    return <AuthGate onAuthenticated={loadSession} />;
  }

  const isAdmin = user.role === "admin";
  const homePath = isAdmin ? "/admin" : "/user";
  const visibleUserTabs = hasTasks ? USER_TABS : USER_TABS.filter((x) => x.tab !== "tasks");
  const navItems = isAdmin ? ADMIN_TABS : visibleUserTabs;
  const unreadCount = notifications.filter((n) => n.status !== "READ").length;

  return (
    <div className="min-h-screen bg-[#0B1220] text-slate-100 flex flex-col pb-16 md:pb-0">
      {/* Demo Mode Banner (only shown in demo mode) */}
      {mode === "simulation" && (
        <div className="bg-amber-500 text-slate-950 text-center py-1.5 px-4 text-xs font-bold">
          {t(lang, "demoBanner")}
        </div>
      )}

      {/* Header */}
      <header className="sticky top-0 z-[500] border-b border-slate-800 bg-slate-950/95 backdrop-blur px-3 sm:px-5 py-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="md:hidden text-sm font-bold text-white shrink-0">
            {t(lang, "appName")}
          </span>
          <span className="inline-flex px-2.5 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-xs text-teal-300 font-medium whitespace-nowrap">
            {isAdmin ? t(lang, "roleAdmin") : t(lang, "roleUser")} · {user.name}
          </span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <span
            className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium ${
              wsState === "live"
                ? "bg-emerald-500/10 border-emerald-500/40 text-emerald-300"
                : wsState === "refreshed"
                ? "bg-amber-500/10 border-amber-500/40 text-amber-300"
                : "bg-slate-800 border-slate-700 text-slate-400"
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                wsState === "live"
                  ? "bg-emerald-500"
                  : wsState === "refreshed"
                  ? "bg-amber-500"
                  : "bg-slate-500"
              }`}
            />
            {wsState === "offline" ? <WifiOff className="w-3 h-3" /> : <Wifi className="w-3 h-3" />}
            <span>
              {wsState === "live"
                ? `${t(lang, "liveLabel")} Telemetry`
                : wsState === "refreshed"
                ? t(lang, "refreshedLabel")
                : t(lang, "offlineLabel")}
            </span>
          </span>

          <select
            aria-label="Language"
            value={lang}
            onChange={(e) => setLang(e.target.value as Lang)}
            className="rounded-lg bg-slate-900 border border-slate-800 px-2 py-1 text-xs text-slate-200 cursor-pointer"
          >
            <option value="en">EN</option>
            <option value="hi">HI</option>
            <option value="te">TE</option>
          </select>

          <button
            type="button"
            onClick={toggleTheme}
            className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-300 cursor-pointer"
          >
            {theme === "dark" ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{theme === "dark" ? "Light" : "Dark"}</span>
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setNotifOpen((o) => !o)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-300 cursor-pointer"
            >
              <Bell className="w-3.5 h-3.5" />
              <span>Alerts</span>
              {unreadCount > 0 && (
                <span className="px-1.5 rounded-full bg-rose-500 text-white text-[10px] font-bold">
                  {unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 mt-2 w-80 rounded-xl border border-slate-700 bg-slate-900 shadow-2xl p-3 space-y-2 z-[600]">
                <div className="flex items-center justify-between text-xs font-semibold text-white">
                  <span>Alerts</span>
                  <button
                    type="button"
                    onClick={() => setNotifOpen(false)}
                    className="text-slate-400 hover:text-white"
                  >
                    Close
                  </button>
                </div>
                <div className="max-h-64 overflow-y-auto space-y-1.5">
                  {notifications.length === 0 && (
                    <div className="text-xs text-slate-500 py-4 text-center">No alerts yet.</div>
                  )}
                  {notifications.map((n) => (
                    <div
                      key={n.id}
                      className={`rounded-lg border p-2 text-xs space-y-1 ${
                        n.status === "READ"
                          ? "border-slate-800 text-slate-400"
                          : "border-teal-500/40 bg-teal-950/20 text-slate-100"
                      }`}
                    >
                      <div>{n.body}</div>
                      {n.status !== "READ" && (
                        <button
                          type="button"
                          onClick={() => markRead(n.id)}
                          className="text-[11px] text-teal-300 hover:underline"
                        >
                          Mark read
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs text-slate-300 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{t(lang, "signOut")}</span>
          </button>
        </div>
      </header>

      <div className="flex-1 flex">
        {/* Desktop Sidebar */}
        <aside className="hidden md:flex flex-col w-56 border-r border-slate-800 bg-slate-950/70 p-3.5 gap-3 shrink-0">
          <div className="flex items-center gap-2.5 px-2 pb-3 border-b border-slate-800">
            <div className="w-8 h-8 rounded-lg bg-teal-500 flex items-center justify-center text-white font-bold text-sm shrink-0">
              R
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-white leading-tight truncate">
                {t(lang, "appName")} AI
              </div>
              <div className="text-[10px] font-semibold tracking-wider uppercase text-emerald-300">
                {isAdmin ? "OPS COMMAND" : "RELIEF PORTAL"}
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <div className="px-2 pb-1 text-[10px] font-semibold tracking-wider uppercase text-slate-500">
              {isAdmin ? "COMMAND" : "OPERATIONS"}
            </div>
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = location.pathname === item.path;
              return (
                <button
                  key={item.path}
                  type="button"
                  onClick={() => navigate(item.path)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                    active
                      ? "bg-teal-500/15 border border-teal-500/40 text-teal-200 font-semibold"
                      : "text-slate-400 hover:bg-slate-900 hover:text-slate-200 border border-transparent"
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{t(lang, item.labelKey)}</span>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Main Content */}
        <main className="flex-1 max-w-[1360px] w-full mx-auto p-4 sm:p-5">
          <Routes>
            {isAdmin &&
              ADMIN_TABS.map((item) => (
                <Route
                  key={item.path}
                  path={item.path}
                  element={
                    <AdminView
                      tab={item.tab}
                      onChangeTab={(nextTab) => {
                        const target = ADMIN_TABS.find((x) => x.tab === nextTab);
                        if (target) navigate(target.path);
                      }}
                      mode={mode}
                      refreshSignal={refreshSignal}
                      onToast={addToast}
                    />
                  }
                />
              ))}

            {!isAdmin &&
              USER_TABS.map((item) => (
                <Route
                  key={item.path}
                  path={item.path}
                  element={
                    <UserView
                      tab={item.tab}
                      onChangeTab={(nextTab) => {
                        const target = USER_TABS.find((x) => x.tab === nextTab);
                        if (target) navigate(target.path);
                      }}
                      onTasksChange={setHasTasks}
                      refreshSignal={refreshSignal}
                      onToast={addToast}
                    />
                  }
                />
              ))}

            <Route path="*" element={<Navigate to={homePath} replace />} />
          </Routes>
        </main>
      </div>

      {/* Mobile Bottom Tabs */}
      <nav className="flex md:hidden fixed bottom-0 inset-x-0 z-[500] border-t border-slate-800 bg-slate-950/95 px-2 py-1.5 justify-around">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = location.pathname === item.path;
          return (
            <button
              key={item.path}
              type="button"
              onClick={() => navigate(item.path)}
              className={`flex flex-col items-center gap-0.5 px-2 py-1 rounded-lg text-[10px] ${
                active ? "text-teal-300 font-semibold" : "text-slate-400"
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{t(lang, item.labelKey)}</span>
            </button>
          );
        })}
      </nav>

      <ChatDrawer />

      {/* Toast stack */}
      <div className="fixed bottom-16 md:bottom-4 left-4 z-[900] space-y-2 max-w-sm">
        {toasts.map((tItem) => (
          <div
            key={tItem.id}
            className={`rounded-lg border px-3.5 py-2 text-xs font-medium shadow-xl ${
              tItem.kind === "err"
                ? "bg-rose-950/95 border-rose-500/50 text-rose-100"
                : "bg-slate-900/95 border-teal-500/40 text-slate-100"
            }`}
          >
            {tItem.msg}
          </div>
        ))}
      </div>
    </div>
  );
}

export default App;
