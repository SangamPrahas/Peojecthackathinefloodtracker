import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Eye,
  Flame,
  MapPin,
  Package,
  Play,
  Radar,
  RefreshCw,
  Send,
  ShieldCheck,
  Thermometer,
  Truck,
  Users,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  api,
  fetchEvidenceBlobUrl,
  formatCategory,
  HELP_CATEGORIES,
  plainRequestStatus,
  plainTaskStatus,
  priorityBadgeClass,
  statusBadgeClass,
  VEHICLE_CATEGORIES,
} from "../api";
import { formatAge, t } from "../i18n";
import { useAppStore } from "../store";
import type {
  AdminUserRow,
  AgentTaskRow,
  AllocationItem,
  AppMode,
  AuditRow,
  ClosureItem,
  DashboardData,
  DispatchSuggest,
  GuardianResponder,
  HazardZoneItem,
  InventoryItem,
  Lang,
  MissionItem,
  NotificationItem,
  OrchestrateResponse,
  Role,
  SimLogEntry,
  SosItem,
  StockMove,
  VehicleItem,
  WeatherInfo,
} from "../types";
import { MissionMessages } from "./MissionMessages";
import { QuickGuideBar } from "./QuickGuideBar";
import { TacticalMap } from "./TacticalMap";
import { EmptyState, Skeleton } from "./ui/primitives";

export type AdminTab =
  | "overview"
  | "requests"
  | "map"
  | "supplies"
  | "deliveries"
  | "settings";

interface AdminViewProps {
  tab: AdminTab;
  onChangeTab: (tab: AdminTab) => void;
  mode: AppMode;
  refreshSignal: number;
  onToast: (msg: string, kind?: "ok" | "err") => void;
}

export function AdminView({
  tab,
  onChangeTab,
  mode,
  refreshSignal,
  onToast,
}: AdminViewProps) {
  const { lang, setLang, theme, toggleTheme, setMode } = useAppStore();
  const [loading, setLoading] = useState(true);
  const [dash, setDash] = useState<DashboardData | null>(null);
  const [requests, setRequests] = useState<SosItem[]>([]);
  const [supplies, setSupplies] = useState<InventoryItem[]>([]);
  const [allocs, setAllocs] = useState<AllocationItem[]>([]);
  const [missions, setMissions] = useState<MissionItem[]>([]);
  const [vehicles, setVehicles] = useState<VehicleItem[]>([]);
  const [closures, setClosures] = useState<ClosureItem[]>([]);
  const [responders, setResponders] = useState<GuardianResponder[]>([]);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [auditRows, setAuditRows] = useState<AuditRow[]>([]);
  const [auditValid, setAuditValid] = useState<boolean | null>(null);
  const [agentTasks, setAgentTasks] = useState<AgentTaskRow[]>([]);
  const [hazards, setHazards] = useState<HazardZoneItem[]>([]);
  const [weather, setWeather] = useState<WeatherInfo | null>(null);
  const [scanning, setScanning] = useState(false);
  const [analyzingId, setAnalyzingId] = useState<number | null>(null);
  const [deliveryAlerts, setDeliveryAlerts] = useState<NotificationItem[]>([]);
  const [liveSync, setLiveSync] = useState(true);
  const [lastSyncedAt, setLastSyncedAt] = useState(() => new Date());
  const inFlightRef = useRef(false);
  const lastEvtIdRef = useRef(0);
  const prevSnapRef = useRef("");

  const handleOverviewSelectSos = useCallback(
    (s: SosItem) => {
      setSelectedReq(s);
      onChangeTab("requests");
    },
    [onChangeTab]
  );

  const stockChartData = useMemo(() => {
    const byCat: Record<string, { name: string; available: number; reserved: number }> = {};
    for (const s of supplies) {
      const key = s.category.toUpperCase();
      if (!byCat[key]) byCat[key] = { name: key, available: 0, reserved: 0 };
      byCat[key].available += Number(s.available || 0);
      byCat[key].reserved += Number(s.reserved || 0);
    }
    const list = Object.values(byCat);
    if (list.length > 0) return list;
    return Object.entries(dash?.available_stock ?? {}).map(([k, v]) => ({
      name: k.toUpperCase(),
      available: Number(v || 0),
      reserved: 0,
    }));
  }, [supplies, dash?.available_stock]);

  const deliveryBreakdown = useMemo(
    () => [
      {
        name: "Assigned",
        value: missions.filter((m) => ["ASSIGNED", "ACCEPTED"].includes(m.status)).length,
        color: "#2563eb",
      },
      {
        name: "In Transit",
        value: missions.filter((m) => ["IN_TRANSIT", "ARRIVED"].includes(m.status)).length,
        color: "#0d9488",
      },
      {
        name: "Completed",
        value: missions.filter((m) => ["VERIFIED", "COMPLETED"].includes(m.status)).length,
        color: "#10b981",
      },
    ],
    [missions]
  );
  const nonZeroDelivery = useMemo(
    () => deliveryBreakdown.filter((d) => d.value > 0),
    [deliveryBreakdown]
  );
  const recentFeedReqs = useMemo(
    () =>
      [...requests]
        .sort((a, b) => (b.priority_score ?? 0) - (a.priority_score ?? 0) || b.id - a.id)
        .slice(0, 5),
    [requests]
  );

  // Requests filters & detail drawer
  const [fStatus, setFStatus] = useState("ALL");
  const [fType, setFType] = useState("ALL");
  const [fPriority, setFPriority] = useState("ALL");
  const [selectedReq, setSelectedReq] = useState<SosItem | null>(null);
  const [analysis, setAnalysis] = useState<OrchestrateResponse | null>(null);
  const [suggestMap, setSuggestMap] = useState<Record<number, DispatchSuggest>>({});
  const [pickDriver, setPickDriver] = useState<Record<number, number>>({});
  const [pickVehicle, setPickVehicle] = useState<Record<number, number>>({});

  // Supplies adjust & history
  const [deltaMap, setDeltaMap] = useState<Record<number, { delta: number; reason: string }>>({});
  const [historyItem, setHistoryItem] = useState<InventoryItem | null>(null);
  const [historyMoves, setHistoryMoves] = useState<StockMove[]>([]);

  // Deliveries verify & photo modal
  const [verifyQty, setVerifyQty] = useState<Record<number, number>>({});
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);

  // Settings forms: user, vehicle, closure, demo mode
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPw, setNewPw] = useState("DemoPass123!");
  const [newRole, setNewRole] = useState<Role>("user");
  const [plate, setPlate] = useState("");
  const [vehCat, setVehCat] = useState("truck");
  const [vehCap, setVehCap] = useState(2000);
  const [clName, setClName] = useState("");
  const [clLat, setClLat] = useState(17.371);
  const [clLon, setClLon] = useState(78.495);
  const [clRad, setClRad] = useState(1.0);
  const [simState, setSimState] = useState("idle");
  const [simLog, setSimLog] = useState<SimLogEntry[]>([]);

  const runGuardianScan = async () => {
    setScanning(true);
    try {
      const res = await api.guardianScan();
      if (res.alerts.length === 0) {
        onToast("Guardian scan complete: all active couriers responsive");
      } else {
        onToast(`Guardian scan flagged ${res.alerts.length} alert(s)`, "err");
      }
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Guardian scan failed", "err");
    } finally {
      setScanning(false);
    }
  };

  const quickAnalyze = async (sosId: number) => {
    setAnalyzingId(sosId);
    try {
      const res = await api.orchestrateSos(sosId);
      setAnalysis(res);
      onToast(`Analyzed Request #${sosId}: ${res.priority ?? "DONE"} (${res.allocation_ids.length} proposals)`);
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Analysis failed", "err");
    } finally {
      setAnalyzingId(null);
    }
  };

  const load = async () => {
    try {
      const [d, layers, al, mi, hz, wx, evts] = await Promise.all([
        api.dashboard(mode),
        api.mapLayers(mode),
        api.listAllocations(mode),
        api.listMissions(mode),
        api.listHazards(mode).catch(() => [] as HazardZoneItem[]),
        api.weather().catch(() => null),
        api.pollEvents(lastEvtIdRef.current).catch(() => []),
      ]);
      if (evts.length > 0) lastEvtIdRef.current = evts[evts.length - 1].id;
      const snap = JSON.stringify([d, layers, al, mi, hz]);
      if (snap !== prevSnapRef.current) {
        prevSnapRef.current = snap;
        setDash(d);
        setRequests(layers.sos);
        setSupplies(layers.inventory);
        setVehicles(layers.vehicles);
        setClosures(layers.closures);
        setResponders(layers.responders);
        setAllocs(al);
        setMissions(mi);
        setHazards(hz);
        setLastSyncedAt(new Date());
      }
      setWeather(wx);

      if (tab === "overview") {
        const [au, av, at] = await Promise.all([
          api.auditLog(8),
          api.auditVerify(),
          api.agentTasks().catch(() => [] as AgentTaskRow[]),
        ]);
        setAuditRows(au);
        setAuditValid(av.valid);
        setAgentTasks(at);
      }
      if (tab === "deliveries") {
        const notes = await api.notifications();
        setDeliveryAlerts(
          notes.filter((n) =>
            ["missed_checkin", "connectivity_loss", "responder_sos", "escalation"].includes(n.kind)
          )
        );
      }
      if (tab === "settings") {
        const [u, au, av, sl] = await Promise.all([
          api.listUsers(),
          api.auditLog(60),
          api.auditVerify(),
          api.simLog(),
        ]);
        setUsers(u);
        setAuditRows(au);
        setAuditValid(av.valid);
        setSimState(sl.state);
        setSimLog(sl.log);
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not load data", "err");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [refreshSignal, mode, tab]);

  // Event-driven 1s live check: skips heavy reloads on Settings or when nothing changed
  useEffect(() => {
    if (!liveSync || tab === "settings") return;
    let tick = 0;
    const id = window.setInterval(async () => {
      if (inFlightRef.current || document.visibilityState !== "visible") return;
      inFlightRef.current = true;
      tick += 1;
      try {
        const evts = await api.pollEvents(lastEvtIdRef.current).catch(() => []);
        if (evts.length > 0) {
          lastEvtIdRef.current = evts[evts.length - 1].id;
        } else if (tick % 5 !== 0) {
          return;
        }
        const [d, layers, al, mi, hz] = await Promise.all([
          api.dashboard(mode),
          api.mapLayers(mode),
          api.listAllocations(mode),
          api.listMissions(mode),
          api.listHazards(mode).catch(() => [] as HazardZoneItem[]),
        ]);
        const snap = JSON.stringify([d, layers, al, mi, hz]);
        if (snap === prevSnapRef.current) return;
        prevSnapRef.current = snap;
        setDash(d);
        setRequests(layers.sos);
        setSupplies(layers.inventory);
        setVehicles(layers.vehicles);
        setClosures(layers.closures);
        setResponders(layers.responders);
        setAllocs(al);
        setMissions(mi);
        setHazards(hz);
        setLastSyncedAt(new Date());
      } catch {
        // silent live tick
      } finally {
        inFlightRef.current = false;
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [liveSync, mode, tab]);

  useEffect(() => {
    return () => {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
    };
  }, [photoUrl]);

  // Load editable driver/vehicle suggestions for APPROVED allocations
  useEffect(() => {
    if (!selectedReq) return;
    const approved = allocs.filter((a) => a.sos_id === selectedReq.id && a.status === "APPROVED");
    for (const a of approved) {
      if (!suggestMap[a.id]) {
        void api
          .suggestDispatch(a.id)
          .then((s) => {
            setSuggestMap((p) => ({ ...p, [a.id]: s }));
            if (s.suggested_responder_id) {
              setPickDriver((p) => ({ ...p, [a.id]: s.suggested_responder_id! }));
            }
            if (s.suggested_vehicle_id) {
              setPickVehicle((p) => ({ ...p, [a.id]: s.suggested_vehicle_id! }));
            }
          })
          .catch(() => {});
      }
    }
  }, [selectedReq?.id, allocs]);

  const runAnalysis = async (sosId: number) => {
    try {
      const res = await api.orchestrateSos(sosId);
      setAnalysis(res);
      onToast(`Analysis complete for request #${sosId}`);
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Analysis failed", "err");
    }
  };

  const approveAlloc = async (id: number) => {
    try {
      await api.approveAllocation(id);
      onToast("Supply reserved");
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not approve", "err");
    }
  };

  const rejectAlloc = async (id: number) => {
    if (!window.confirm("Reject this suggested allocation?")) return;
    try {
      await api.rejectAllocation(id);
      onToast("Allocation rejected");
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not reject", "err");
    }
  };

  const assignDelivery = async (aid: number) => {
    try {
      const r = await api.dispatchAllocation(aid, {
        responder_id: pickDriver[aid],
        vehicle_id: pickVehicle[aid],
      });
      onToast(`Task #${r.mission_id} assigned (${r.vehicle})`);
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not assign task", "err");
    }
  };

  const verifySupply = async (id: number) => {
    try {
      await api.verifyInventory(id);
      onToast("Supply approved");
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not approve", "err");
    }
  };

  const rejectSupply = async (id: number) => {
    if (!window.confirm("Mark this supply as unapproved?")) return;
    try {
      await api.rejectInventory(id);
      onToast("Supply marked unapproved");
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not reject", "err");
    }
  };

  const adjustSupply = async (id: number) => {
    const entry = deltaMap[id];
    if (!entry || entry.reason.trim().length < 3) {
      onToast("Enter a short reason", "err");
      return;
    }
    try {
      await api.adjustInventory(id, entry.delta, entry.reason);
      setDeltaMap((p) => ({ ...p, [id]: { delta: 0, reason: "" } }));
      onToast("Stock adjusted");
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Adjustment failed", "err");
    }
  };

  const openPhoto = async (eid: number) => {
    try {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
      setPhotoUrl(await fetchEvidenceBlobUrl(eid));
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not load photo", "err");
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
        <Skeleton className="h-72" />
      </div>
    );
  }

  const lowSupplies = supplies.filter((s) => s.available <= s.low_stock_at);
  const pendingAllocs = allocs.filter((a) => a.status === "PROPOSED");
  const pendingSupplies = supplies.filter((s) => !s.verified);
  const criticalReqs = requests.filter(
    (r) => r.priority_label === "CRITICAL" && r.status !== "RESOLVED" && r.status !== "CANCELLED"
  );

  const filteredRequests = requests.filter((r) => {
    if (fStatus !== "ALL" && r.status !== fStatus) return false;
    if (fType !== "ALL" && r.category !== fType) return false;
    if (fPriority !== "ALL" && (r.priority_label ?? "UNTRIAGED") !== fPriority) return false;
    return true;
  });

  const activeReq = selectedReq
    ? requests.find((r) => r.id === selectedReq.id) ?? selectedReq
    : null;
  const reqAllocs = activeReq ? allocs.filter((a) => a.sos_id === activeReq.id) : [];

  const totalAvailableUnits = Object.values(dash?.available_stock ?? {}).reduce(
    (sum, v) => sum + Number(v || 0),
    0
  );
  const availVehicles = vehicles.filter((v) => v.available).length;
  const pendingApprovalCount = pendingAllocs.length + pendingSupplies.length;

  return (
    <div className="space-y-5">
      {/* OVERVIEW TAB */}
      {tab === "overview" && (
        <div className="space-y-5">
          <QuickGuideBar
            role="admin"
            liveSync={liveSync}
            onToggleLiveSync={() => setLiveSync((v) => !v)}
            lastSyncedAt={lastSyncedAt}
            steps={[
              {
                title: "Analyze Target Requests",
                hint: `${requests.filter((r) => r.status === "RECEIVED").length} untriaged · run AI priority & supply plan.`,
                actionLabel: "Open Requests",
                onAction: () => onChangeTab("requests"),
              },
              {
                title: "Approve & Dispatch Fleet",
                hint: `${pendingApprovalCount} awaiting approval · auto-suggest driver & route.`,
                actionLabel: "Review Approvals",
                onAction: () =>
                  document.getElementById("admin-approvals-card")?.scrollIntoView({ behavior: "smooth" }),
              },
              {
                title: "Track Live Targets & Verify",
                hint: "Monitor 1s GPS pings, road closures & team chat.",
                actionLabel: "Open Live Map",
                onAction: () => onChangeTab("map"),
              },
            ]}
          />

          {/* Executive Hero Card */}
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="space-y-1">
              <div className="text-[11px] font-semibold tracking-wider uppercase text-emerald-300">
                Active Situation Command
              </div>
              <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                <span className="italic font-serif font-normal mr-1.5">Coordinated</span>
                Emergency Operations
              </h1>
              <p className="text-xs text-slate-400">
                Real-time telemetry across help requests, supply stock, fleet dispatch, and approvals.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {weather && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-300">
                  <Thermometer className="w-3.5 h-3.5 text-teal-300" />
                  {weather.status === "OK" && weather.summary
                    ? `${weather.summary.condition ?? "Live weather"}${
                        weather.summary.temp_c != null ? ` · ${weather.summary.temp_c}°C` : ""
                      }`
                    : "Weather: Not configured"}
                </span>
              )}
              <button
                type="button"
                disabled={scanning}
                onClick={runGuardianScan}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
              >
                <Radar className="w-3.5 h-3.5 text-teal-300" />
                <span>{scanning ? "Scanning..." : "Guardian Scan"}</span>
              </button>
              <button
                type="button"
                onClick={() => void load()}
                className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
                title="Refresh telemetry"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Refresh</span>
              </button>
              <button
                type="button"
                onClick={() => onChangeTab("requests")}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
              >
                <span>Requests</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onChangeTab("map")}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
              >
                <MapPin className="w-3.5 h-3.5" />
                <span>Live Ops Map</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const el = document.getElementById("admin-approvals-card");
                  if (el) el.scrollIntoView({ behavior: "smooth" });
                  else onChangeTab("requests");
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white cursor-pointer"
              >
                <span>Approval Center ({pendingApprovalCount})</span>
              </button>
            </div>
          </div>

          {/* 8 KPI Cards (2x4 Grid) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Open requests</span>
                <AlertTriangle className="w-4 h-4 text-teal-400" />
              </div>
              <div className="text-2xl font-mono font-bold text-white mt-2">
                {dash?.sos_open ?? 0}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Affected population</span>
                <Users className="w-4 h-4 text-amber-300" />
              </div>
              <div className="text-2xl font-mono font-bold text-white mt-2">
                {(dash?.affected_people_open ?? 0).toLocaleString()}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Critical emergencies</span>
                <Flame className="w-4 h-4 text-rose-300" />
              </div>
              <div className="text-2xl font-mono font-bold text-rose-300 mt-2">
                {dash?.sos_critical ?? 0}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Available supplies</span>
                <Package className="w-4 h-4 text-emerald-300" />
              </div>
              <div className="text-2xl font-mono font-bold text-white mt-2">
                {totalAvailableUnits.toLocaleString()}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Vehicles available</span>
                <Truck className="w-4 h-4 text-sky-300" />
              </div>
              <div className="text-2xl font-mono font-bold text-white mt-2">
                {availVehicles} <span className="text-sm font-normal text-slate-400">/ {vehicles.length}</span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Pending approvals</span>
                <CheckCircle2 className="w-4 h-4 text-amber-300" />
              </div>
              <div className="text-2xl font-mono font-bold text-white mt-2">
                {pendingApprovalCount}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Active deliveries</span>
                <Send className="w-4 h-4 text-emerald-300" />
              </div>
              <div className="text-2xl font-mono font-bold text-emerald-300 mt-2">
                {dash?.active_missions ?? 0}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Low stock alerts</span>
                <AlertTriangle className="w-4 h-4 text-rose-300" />
              </div>
              <div className="text-2xl font-mono font-bold text-white mt-2">
                {lowSupplies.length}
              </div>
            </div>
          </div>

          {/* 3-Column Middle Analytics & Live Map Row */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-5 rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-white">Live Tactical Sector Map</h2>
                  <p className="text-[11px] text-slate-400">
                    {requests.length} requests ({criticalReqs.length} critical) · {supplies.filter((s) => s.verified).length} verified depots
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onChangeTab("map")}
                  className="text-xs font-medium text-teal-300 hover:underline cursor-pointer shrink-0"
                >
                  Full Map →
                </button>
              </div>
              <TacticalMap
                sosItems={requests}
                inventoryItems={supplies}
                vehicles={vehicles}
                closures={closures}
                hazards={hazards}
                responders={responders}
                missions={missions}
                selectedSosId={activeReq?.id ?? null}
                heightClass="h-60"
                showControls={false}
                showLayerToggles={false}
                showLegend={false}
                showTargetAlerts={true}
                liveTickText={liveSync ? `LIVE · ${lastSyncedAt.toLocaleTimeString()}` : "PAUSED"}
                onSelectSos={handleOverviewSelectSos}
              />
            </div>

            <div className="xl:col-span-4 rounded-xl border border-slate-800 bg-slate-900 p-4 flex flex-col justify-between">
              <div>
                <h2 className="text-sm font-semibold text-white">Resource Stock & Reservations</h2>
                <p className="text-[11px] text-slate-400 mb-2">Available vs Reserved by supply category</p>
              </div>
              {stockChartData.length === 0 ? (
                <EmptyState
                  title="No supplies listed yet."
                  description="Verify or add supply stock in Supplies."
                />
              ) : (
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={stockChartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="name" tick={{ fill: "#64748b", fontSize: 10 }} />
                      <YAxis
                        width={46}
                        tick={{ fill: "#64748b", fontSize: 10 }}
                        tickFormatter={(v: number) =>
                          Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(v)
                        }
                      />
                      <Tooltip
                        contentStyle={{
                          borderRadius: "8px",
                          fontSize: "12px",
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: "11px" }} />
                      <Bar dataKey="available" name="Available" fill="#2563eb" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                      <Bar dataKey="reserved" name="Reserved" fill="#0d9488" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="xl:col-span-3 rounded-xl border border-slate-800 bg-slate-900 p-4 flex flex-col justify-between">
              <div>
                <h2 className="text-sm font-semibold text-white">Delivery Progress</h2>
                <p className="text-[11px] text-slate-400 mb-2">Dispatch & fulfillment state</p>
              </div>
              {nonZeroDelivery.length === 0 ? (
                <div className="h-44 flex items-center justify-center text-xs text-slate-400 text-center px-3">
                  No deliveries assigned yet.
                </div>
              ) : (
                <div className="h-44 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={nonZeroDelivery}
                        dataKey="value"
                        nameKey="name"
                        innerRadius={38}
                        outerRadius={62}
                        paddingAngle={3}
                        isAnimationActive={false}
                      >
                        {nonZeroDelivery.map((entry) => (
                          <Cell key={entry.name} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
              <div className="grid grid-cols-3 gap-1.5 pt-2 border-t border-slate-800 text-center text-[11px]">
                {deliveryBreakdown.map((d) => (
                  <div key={d.name}>
                    <div className="font-mono font-bold text-white">{d.value}</div>
                    <div className="text-slate-400 truncate">{d.name}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* 3-Column Bottom Activity & Approvals Row */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Request Activity Feed */}
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-white">Request Activity Feed</h2>
                  <p className="text-[11px] text-slate-400">Select any request to review or orchestrate</p>
                </div>
                <button
                  type="button"
                  onClick={() => onChangeTab("requests")}
                  className="text-xs text-teal-300 hover:underline cursor-pointer shrink-0"
                >
                  View all
                </button>
              </div>
              {recentFeedReqs.length === 0 ? (
                <EmptyState
                  title="No requests right now."
                  description="Incoming help requests will appear here."
                />
              ) : (
                <div className="space-y-2">
                  {recentFeedReqs.map((r) => (
                    <div
                      key={r.id}
                      onClick={() => {
                        setSelectedReq(r);
                        onChangeTab("requests");
                      }}
                      className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs space-y-1.5 cursor-pointer hover:border-teal-500/50"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-teal-300">
                          REQ-{r.id} · {formatCategory(r.category)}
                        </span>
                        <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${priorityBadgeClass(r.priority_label)}`}>
                          {r.priority_label ?? "NEW"}
                          {r.priority_score != null ? ` · ${r.priority_score}` : ""}
                        </span>
                      </div>
                      <div className="text-white font-medium line-clamp-1">{r.description}</div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                        <span>
                          People: {r.people}
                          {r.medical ? " · Med" : ""}
                          {r.vulnerable ? " · Vuln" : ""}
                          {r.isolated ? " · Isol" : ""}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={analyzingId === r.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              void quickAnalyze(r.id);
                            }}
                            className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-teal-300 font-semibold cursor-pointer disabled:opacity-50"
                          >
                            {analyzingId === r.id ? "..." : "Analyze"}
                          </button>
                          <span className={`px-1.5 py-0.5 rounded border text-[10px] ${statusBadgeClass(r.status)}`}>
                            {plainRequestStatus(r.status)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Agent Execution & Audit Feed */}
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-white">Recent Audit & Agent Activity</h2>
                  <p className="text-[11px] text-slate-400">Immutable operational governance log</p>
                </div>
                <div className="flex items-center gap-2">
                  {auditValid !== null && (
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold shrink-0 ${
                        auditValid
                          ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                          : "bg-rose-500/15 text-rose-300 border-rose-500/40"
                      }`}
                    >
                      {auditValid ? "Chain valid" : "Chain alert"}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onChangeTab("settings")}
                    className="text-xs text-teal-300 hover:underline cursor-pointer shrink-0"
                  >
                    Audit log
                  </button>
                </div>
              </div>

              {agentTasks.length > 0 && (
                <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 text-xs flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono font-semibold text-white truncate">
                      {agentTasks[0].agent} ({agentTasks.length} runs)
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">
                      {agentTasks[0].input || "Orchestration pipeline"}
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded border text-[10px] font-semibold bg-amber-500/15 text-amber-300 border-amber-500/40 shrink-0">
                    {agentTasks[0].status} · {agentTasks[0].duration_ms ?? 0}ms
                  </span>
                </div>
              )}

              {missions.some((m) => ["ASSIGNED", "ACCEPTED", "IN_TRANSIT", "ARRIVED"].includes(m.status)) && (() => {
                const activeM = missions.find((m) =>
                  ["ASSIGNED", "ACCEPTED", "IN_TRANSIT", "ARRIVED"].includes(m.status)
                )!;
                return (
                  <MissionMessages
                    missionId={activeM.id}
                    refreshSignal={refreshSignal}
                    onToast={onToast}
                  />
                );
              })()}

              {auditRows.length === 0 ? (
                <div className="text-xs text-slate-400 py-6 text-center">No audit entries recorded yet.</div>
              ) : (
                <div className="space-y-1.5">
                  {auditRows.slice(0, 5).map((a) => (
                    <div
                      key={a.id}
                      className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-semibold text-amber-300 truncate">{a.action}</div>
                        <div className="text-[11px] text-slate-400">
                          {a.entity} {a.entity_id ? `#${a.entity_id}` : ""}
                        </div>
                      </div>
                      <span className="font-mono text-[10px] text-slate-400 shrink-0">
                        #{a.id} · {a.hash.slice(0, 8)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Needs Your Approval */}
            <div id="admin-approvals-card" className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white">Needs your approval</h2>
                <span className="text-[11px] font-mono text-slate-400">{pendingApprovalCount} pending</span>
              </div>
              {pendingAllocs.length === 0 && pendingSupplies.length === 0 ? (
                <EmptyState
                  title="Nothing waiting for approval."
                  description="Proposed allocations and new supply offers will appear here."
                />
              ) : (
                <div className="space-y-2">
                  {pendingAllocs.map((a) => (
                    <div
                      key={`al-${a.id}`}
                      className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs flex flex-wrap items-center justify-between gap-2"
                    >
                      <div>
                        <div className="font-semibold text-white">
                          Request #{a.sos_id}: {a.quantity} {a.inventory?.unit ?? ""} {a.category}
                        </div>
                        <div className="text-slate-400">From {a.inventory?.facility}</div>
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => approveAlloc(a.id)}
                          className="px-2.5 py-1 rounded bg-teal-500 hover:bg-teal-400 text-slate-950 font-semibold cursor-pointer"
                        >
                          {t(lang, "approve")}
                        </button>
                        <button
                          type="button"
                          onClick={() => rejectAlloc(a.id)}
                          className="px-2.5 py-1 rounded bg-slate-800 border border-slate-700 text-rose-200 cursor-pointer"
                        >
                          {t(lang, "reject")}
                        </button>
                      </div>
                    </div>
                  ))}
                  {pendingSupplies.map((s) => (
                    <div
                      key={`sup-${s.id}`}
                      className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs flex flex-wrap items-center justify-between gap-2"
                    >
                      <div>
                        <div className="font-semibold text-white">
                          Supply offer: {s.name} ({s.quantity} {s.unit})
                        </div>
                        <div className="text-slate-400">{s.facility}</div>
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => verifySupply(s.id)}
                          className="px-2.5 py-1 rounded bg-teal-500 hover:bg-teal-400 text-slate-950 font-semibold cursor-pointer"
                        >
                          {t(lang, "approve")}
                        </button>
                        <button
                          type="button"
                          onClick={() => rejectSupply(s.id)}
                          className="px-2.5 py-1 rounded bg-slate-800 border border-slate-700 text-rose-200 cursor-pointer"
                        >
                          {t(lang, "reject")}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* REQUESTS TAB */}
      {tab === "requests" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-6 rounded-xl border border-slate-800 bg-slate-900/75 p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={fStatus}
                onChange={(e) => setFStatus(e.target.value)}
                className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs"
              >
                <option value="ALL">All statuses</option>
                <option value="RECEIVED">Received</option>
                <option value="TRIAGED">Reviewed</option>
                <option value="ASSIGNED">Assigned</option>
                <option value="RESOLVED">Done</option>
              </select>
              <select
                value={fType}
                onChange={(e) => setFType(e.target.value)}
                className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs"
              >
                <option value="ALL">All types</option>
                {HELP_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
              <select
                value={fPriority}
                onChange={(e) => setFPriority(e.target.value)}
                className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs"
              >
                <option value="ALL">All priorities</option>
                <option value="CRITICAL">Critical</option>
                <option value="HIGH">High</option>
                <option value="MEDIUM">Medium</option>
                <option value="LOW">Low</option>
                <option value="UNTRIAGED">Unreviewed</option>
              </select>
            </div>

            {filteredRequests.length === 0 ? (
              <EmptyState
                title="No matching requests."
                description="Clear filters to see all requests."
              />
            ) : (
              <div className="overflow-x-auto max-h-[520px] overflow-y-auto rounded-lg border border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950 text-slate-400 sticky top-0">
                    <tr>
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">Need</th>
                      <th className="px-3 py-2">Priority</th>
                      <th className="px-3 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {filteredRequests.map((r) => (
                      <tr
                        key={r.id}
                        onClick={() => {
                          setSelectedReq(r);
                          setAnalysis(null);
                        }}
                        className={`cursor-pointer hover:bg-slate-800/50 ${
                          activeReq?.id === r.id ? "bg-teal-950/30" : ""
                        }`}
                      >
                        <td className="px-3 py-2.5 font-mono text-slate-400">#{r.id}</td>
                        <td className="px-3 py-2.5 text-white font-medium">
                          {formatCategory(r.category)} ({r.people})
                        </td>
                        <td className="px-3 py-2.5">
                          {r.priority_label ? (
                            <span
                              className={`px-2 py-0.5 rounded border text-[10px] ${priorityBadgeClass(
                                r.priority_label
                              )}`}
                            >
                              {r.priority_label} {r.priority_score}
                            </span>
                          ) : (
                            <span className="text-slate-500">Unreviewed</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`px-2 py-0.5 rounded border text-[10px] ${statusBadgeClass(
                              r.status
                            )}`}
                          >
                            {plainRequestStatus(r.status)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Detail & Analysis Panel */}
          <div className="lg:col-span-6 rounded-xl border border-slate-800 bg-slate-900/75 p-4 space-y-4">
            {!activeReq ? (
              <EmptyState
                title="Select a request to review."
                description="Click any row in the table to view priority reasons and assign supplies."
              />
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-white">
                      Request #{activeReq.id} · {formatCategory(activeReq.category)}
                    </h3>
                    <div className="text-xs text-slate-400">
                      {activeReq.people} people · {formatAge(activeReq.created_at)}
                    </div>
                  </div>
                  {["RECEIVED", "TRIAGED"].includes(activeReq.status) && (
                    <button
                      type="button"
                      onClick={() => runAnalysis(activeReq.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-teal-500 hover:bg-teal-400 text-slate-950 font-semibold text-xs cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" /> {t(lang, "runAnalysis")}
                    </button>
                  )}
                </div>

                <p className="text-xs text-slate-200">{activeReq.description}</p>

                {activeReq.triage && (
                  <div className="rounded-lg bg-slate-950 border border-slate-800 p-3 text-xs space-y-1">
                    <div className="font-semibold text-white">
                      Priority: {activeReq.priority_label} ({activeReq.priority_score})
                    </div>
                    <div className="flex flex-wrap gap-2 text-[11px] text-slate-400 font-mono">
                      {Object.entries(
                        (activeReq.triage as { components?: Record<string, number> }).components ??
                          {}
                      ).map(([k, v]) => (
                        <span key={k}>
                          {k}: {v}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {analysis && (
                  <div className="rounded-lg bg-slate-950 border border-teal-500/30 p-3 text-xs text-slate-200">
                    {analysis.summary.text}
                  </div>
                )}

                {/* Suggested Supply & Editable Assignment */}
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold text-slate-300">
                    Suggested supplies &amp; delivery assignment
                  </div>
                  {reqAllocs.length === 0 ? (
                    <div className="text-xs text-slate-400 space-y-1">
                      <div>
                        {analysis
                          ? "No warehouse supplies proposed for this request."
                          : `Click "${t(lang, "runAnalysis")}" to check matching supplies.`}
                      </div>
                      {analysis &&
                        analysis.agents
                          .flatMap((ag) => ag.warnings)
                          .map((w, idx) => (
                            <div key={idx} className="text-amber-300">
                              • {w}
                            </div>
                          ))}
                    </div>
                  ) : (
                    reqAllocs.map((a) => {
                      const sug = suggestMap[a.id];
                      const shortage = Math.max(0, a.demand - a.quantity);
                      return (
                        <div
                          key={a.id}
                          className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs space-y-2.5"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-white">
                              {a.quantity}/{a.demand} {a.inventory?.unit ?? ""} {a.category}
                              {shortage > 0 && (
                                <span className="text-amber-300 ml-2">
                                  (Shortage: {shortage})
                                </span>
                              )}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded border text-[10px] ${statusBadgeClass(
                                a.status
                              )}`}
                            >
                              {a.status}
                            </span>
                          </div>
                          <div className="text-slate-400">
                            From {a.inventory?.facility} ({a.inventory?.available} available)
                          </div>

                          {a.status === "PROPOSED" && (
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => approveAlloc(a.id)}
                                className="flex-1 py-1.5 rounded bg-teal-500 hover:bg-teal-400 text-slate-950 font-semibold cursor-pointer"
                              >
                                {t(lang, "approve")}
                              </button>
                              <button
                                type="button"
                                onClick={() => rejectAlloc(a.id)}
                                className="px-3 py-1.5 rounded bg-slate-800 border border-slate-700 text-rose-200 cursor-pointer"
                              >
                                {t(lang, "reject")}
                              </button>
                            </div>
                          )}

                          {a.status === "APPROVED" && (
                            <div className="space-y-2 pt-1 border-t border-slate-800">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <select
                                  aria-label="Delivery person"
                                  value={pickDriver[a.id] ?? ""}
                                  onChange={(e) =>
                                    setPickDriver((p) => ({
                                      ...p,
                                      [a.id]: Number(e.target.value),
                                    }))
                                  }
                                  className="rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5"
                                >
                                  {(sug?.users ?? []).map((u) => (
                                    <option key={u.id} value={u.id}>
                                      {u.name}
                                    </option>
                                  ))}
                                </select>
                                <select
                                  aria-label="Vehicle"
                                  value={pickVehicle[a.id] ?? ""}
                                  onChange={(e) =>
                                    setPickVehicle((p) => ({
                                      ...p,
                                      [a.id]: Number(e.target.value),
                                    }))
                                  }
                                  className="rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5"
                                >
                                  {(sug?.vehicles ?? []).map((v) => (
                                    <option key={v.id} value={v.id}>
                                      {v.plate} ({v.category})
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <button
                                type="button"
                                onClick={() => assignDelivery(a.id)}
                                className="w-full py-2 rounded-lg bg-teal-500 hover:bg-teal-400 text-slate-950 font-semibold cursor-pointer"
                              >
                                {t(lang, "assignDelivery")}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* MAP TAB */}
      {tab === "map" && (
        <div className="space-y-3">
          <TacticalMap
            sosItems={requests}
            inventoryItems={supplies}
            vehicles={vehicles}
            closures={closures}
            responders={responders}
            missions={missions}
            heightClass="h-[540px]"
            showLayerToggles
          />
          {responders.length > 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-3 flex flex-wrap gap-3 text-xs">
              {responders.map((r) => (
                <span key={`${r.user_id}-${r.mission_id}`} className="text-slate-300">
                  Delivery #{r.mission_id}:{" "}
                  {r.location
                    ? `updated ${Math.max(0, Math.floor(r.location.age_s / 60))} min ago`
                    : "no GPS yet"}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SUPPLIES TAB */}
      {tab === "supplies" && (
        <div className="space-y-3">
          {supplies.length === 0 ? (
            <EmptyState
              title="No supply listings yet."
              description="Supply offers submitted by Users will appear here."
            />
          ) : (
            <div className="space-y-2.5">
              {supplies.map((item) => {
                const d = deltaMap[item.id] ?? { delta: 0, reason: "" };
                const low = item.available <= item.low_stock_at;
                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-slate-800 bg-slate-900/75 p-4 space-y-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold text-white">
                          {item.name} · {item.facility}
                        </div>
                        <div className="text-slate-400">
                          {item.available} {item.unit} available (total {item.quantity}, reserved{" "}
                          {item.reserved})
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {low && (
                          <span className="px-2 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-rose-300">
                            Low stock
                          </span>
                        )}
                        {item.verified ? (
                          <button
                            type="button"
                            onClick={() => rejectSupply(item.id)}
                            className="px-2.5 py-1 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 cursor-pointer"
                          >
                            Approved
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => verifySupply(item.id)}
                              className="px-3 py-1 rounded bg-teal-500 hover:bg-teal-400 text-slate-950 font-semibold cursor-pointer"
                            >
                              {t(lang, "approve")}
                            </button>
                            <button
                              type="button"
                              onClick={() => rejectSupply(item.id)}
                              className="px-2.5 py-1 rounded bg-slate-800 border border-slate-700 text-rose-200 cursor-pointer"
                            >
                              {t(lang, "reject")}
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800">
                      <input
                        type="number"
                        value={d.delta}
                        onChange={(e) =>
                          setDeltaMap((p) => ({
                            ...p,
                            [item.id]: { ...d, delta: Number(e.target.value) },
                          }))
                        }
                        className="w-20 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1 font-mono"
                      />
                      <input
                        type="text"
                        value={d.reason}
                        onChange={(e) =>
                          setDeltaMap((p) => ({
                            ...p,
                            [item.id]: { ...d, reason: e.target.value },
                          }))
                        }
                        placeholder="Reason for stock change"
                        className="flex-1 min-w-[140px] rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1"
                      />
                      <button
                        type="button"
                        onClick={() => adjustSupply(item.id)}
                        className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
                      >
                        Adjust
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setHistoryItem(item);
                          setHistoryMoves(await api.inventoryHistory(item.id));
                        }}
                        className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 cursor-pointer"
                      >
                        History
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* DELIVERIES TAB */}
      {tab === "deliveries" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Active &amp; Past Deliveries</h2>
            <button
              type="button"
              onClick={async () => {
                const r = await api.guardianScan();
                onToast(
                  r.alerts.length > 0
                    ? `${r.alerts.length} check-in/connectivity alert(s) found`
                    : "All active deliveries checked in"
                );
                await load();
              }}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-amber-300 cursor-pointer"
            >
              Check missed check-ins
            </button>
          </div>

          {deliveryAlerts.length > 0 && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/25 p-3 space-y-1.5 text-xs">
              <div className="font-semibold text-rose-200">Safety &amp; check-in alerts</div>
              {deliveryAlerts.slice(0, 5).map((al) => (
                <div key={al.id} className="text-rose-100 flex justify-between gap-2">
                  <span>{al.body}</span>
                  <span className="font-mono text-[10px] text-rose-300 shrink-0">
                    {formatAge(al.at)}
                  </span>
                </div>
              ))}
            </div>
          )}

          {missions.length === 0 ? (
            <EmptyState
              title="No deliveries yet."
              description="Approve a request and assign a delivery person on the Requests tab."
            />
          ) : (
            missions.map((mi) => (
              <div
                key={mi.id}
                className="rounded-xl border border-slate-800 bg-slate-900/75 p-4 space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-white">
                      Delivery #{mi.id} · {mi.quantity} {mi.unit} {mi.category}
                    </div>
                    <div className="text-slate-400">
                      {mi.responder_name} · {mi.vehicle_plate} · ETA ~{mi.eta_min ?? "?"} min (not
                      verified safe)
                    </div>
                  </div>
                  <span
                    className={`px-2.5 py-0.5 rounded-full border text-[11px] font-medium ${statusBadgeClass(
                      mi.status
                    )}`}
                  >
                    {plainTaskStatus(mi.status)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800">
                  {mi.evidence?.map((ev) => (
                    <button
                      key={ev.id}
                      type="button"
                      onClick={() => openPhoto(ev.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 border border-slate-700 text-teal-300 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" /> View photo #{ev.id}
                    </button>
                  ))}

                  {mi.status === "ARRIVED" && (
                    <>
                      <input
                        type="number"
                        min={0}
                        value={verifyQty[mi.id] ?? mi.quantity ?? 0}
                        onChange={(e) =>
                          setVerifyQty((p) => ({ ...p, [mi.id]: Number(e.target.value) }))
                        }
                        className="w-24 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1 font-mono"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await api.verifyMission(
                              mi.id,
                              verifyQty[mi.id] ?? mi.quantity ?? 0,
                              "Verified by Admin"
                            );
                            onToast("Delivery verified");
                            await load();
                          } catch (e) {
                            onToast(e instanceof Error ? e.message : "Verify failed", "err");
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg bg-teal-500 hover:bg-teal-400 text-slate-950 font-semibold cursor-pointer"
                      >
                        Verify delivery
                      </button>
                    </>
                  )}

                  {mi.status === "VERIFIED" && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.completeMission(mi.id);
                          onToast("Delivery completed");
                          await load();
                        } catch (e) {
                          onToast(e instanceof Error ? e.message : "Complete failed", "err");
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-teal-500 hover:bg-teal-400 text-slate-950 font-semibold cursor-pointer"
                    >
                      Complete
                    </button>
                  )}

                  {["ASSIGNED", "ACCEPTED", "IN_TRANSIT", "ARRIVED"].includes(mi.status) && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (!window.confirm(`Cancel delivery #${mi.id}?`)) return;
                        try {
                          await api.transitionMission(mi.id, "CANCELLED", "Cancelled by Admin");
                          onToast("Delivery cancelled");
                          await load();
                        } catch (e) {
                          onToast(e instanceof Error ? e.message : "Cancel failed", "err");
                        }
                      }}
                      className="ml-auto px-2.5 py-1 rounded bg-slate-800 hover:bg-rose-950/70 border border-slate-700 text-rose-200 cursor-pointer"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* SETTINGS TAB */}
      {tab === "settings" && (
        <div className="space-y-5 text-xs">
          {/* Language & Theme */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <span className="text-slate-300">Language</span>
              <select
                value={lang}
                onChange={(e) => setLang(e.target.value as Lang)}
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5"
              >
                <option value="en">English</option>
                <option value="hi">हिन्दी</option>
                <option value="te">తెలుగు</option>
              </select>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-slate-300">Theme</span>
              <button
                type="button"
                onClick={toggleTheme}
                className="px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 cursor-pointer"
              >
                {theme === "dark" ? "Dark" : "Light"}
              </button>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-slate-300">View mode</span>
              <button
                type="button"
                onClick={() => setMode(mode === "live" ? "simulation" : "live")}
                className={`px-3 py-1.5 rounded-lg border font-semibold cursor-pointer ${
                  mode === "simulation"
                    ? "bg-amber-500/20 border-amber-500 text-amber-200"
                    : "bg-slate-800 border-slate-700 text-slate-200"
                }`}
              >
                {mode === "simulation" ? "Demo data" : "Live data"}
              </button>
            </div>
          </div>

          {/* Demo Mode Controls */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">
                Demo simulation ({simState})
              </h3>
              <div className="flex flex-wrap gap-2">
                {simState === "idle" ? (
                  <button
                    type="button"
                    onClick={async () => {
                      await api.simStart({ disaster: "flood", severity: 3, n_requests: 6, radius_km: 15 });
                      setMode("simulation");
                      await load();
                    }}
                    className="px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-semibold cursor-pointer"
                  >
                    Start demo
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.simStep();
                        await load();
                      }}
                      className="px-3 py-1.5 rounded-lg bg-teal-500 text-slate-950 font-semibold cursor-pointer"
                    >
                      Next step
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (simState === "running") await api.simPause();
                        else await api.simResume();
                        await load();
                      }}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 cursor-pointer"
                    >
                      {simState === "running" ? "Pause" : "Resume"}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!window.confirm("Reset all demo data?")) return;
                        await api.simReset();
                        setMode("live");
                        await load();
                      }}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-rose-200 cursor-pointer"
                    >
                      Reset
                    </button>
                  </>
                )}
              </div>
            </div>
            {simLog.length > 0 && (
              <div className="max-h-28 overflow-y-auto space-y-1 font-mono text-[11px] text-slate-400">
                {simLog.map((e, idx) => (
                  <div key={idx}>{e.msg}</div>
                ))}
              </div>
            )}
          </div>

          {/* Users, Vehicles, Closures */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await api.createUser({
                    name: newName,
                    email: newEmail,
                    password: newPw,
                    role: newRole,
                    lang: "en",
                  });
                  setNewName("");
                  setNewEmail("");
                  onToast("User created");
                  await load();
                } catch (err) {
                  onToast(err instanceof Error ? err.message : "Failed", "err");
                }
              }}
              className="rounded-xl border border-slate-800 bg-slate-900/75 p-4 space-y-2.5"
            >
              <h3 className="text-sm font-semibold text-white">Users ({users.length})</h3>
              <input
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Name"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5"
              />
              <input
                required
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="Email"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  required
                  minLength={8}
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5"
                />
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as Role)}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5"
                >
                  <option value="user">User</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
              <button
                type="submit"
                className="w-full py-2 rounded-lg bg-teal-500 text-slate-950 font-semibold cursor-pointer"
              >
                Add User
              </button>
            </form>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await api.addVehicle({
                    plate,
                    category: vehCat,
                    capacity: vehCap,
                    lat: 17.385,
                    lon: 78.4867,
                  });
                  setPlate("");
                  onToast("Vehicle added");
                  await load();
                } catch (err) {
                  onToast(err instanceof Error ? err.message : "Failed", "err");
                }
              }}
              className="rounded-xl border border-slate-800 bg-slate-900/75 p-4 space-y-2.5"
            >
              <h3 className="text-sm font-semibold text-white">Vehicles ({vehicles.length})</h3>
              <input
                required
                value={plate}
                onChange={(e) => setPlate(e.target.value)}
                placeholder="Plate (e.g. TS09AB1234)"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 font-mono"
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={vehCat}
                  onChange={(e) => setVehCat(e.target.value)}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5"
                >
                  {VEHICLE_CATEGORIES.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={1}
                  value={vehCap}
                  onChange={(e) => setVehCap(Number(e.target.value))}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 font-mono"
                />
              </div>
              <button
                type="submit"
                className="w-full py-2 rounded-lg bg-teal-500 text-slate-950 font-semibold cursor-pointer"
              >
                Add Vehicle
              </button>
            </form>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await api.addClosure({ name: clName, lat: clLat, lon: clLon, radius_km: clRad });
                  setClName("");
                  onToast("Road closure added");
                  await load();
                } catch (err) {
                  onToast(err instanceof Error ? err.message : "Failed", "err");
                }
              }}
              className="rounded-xl border border-slate-800 bg-slate-900/75 p-4 space-y-2.5"
            >
              <h3 className="text-sm font-semibold text-white">
                Road closures ({closures.length})
              </h3>
              <input
                required
                value={clName}
                onChange={(e) => setClName(e.target.value)}
                placeholder="Road or bridge name"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5"
              />
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="number"
                  step="0.001"
                  value={clLat}
                  onChange={(e) => setClLat(Number(e.target.value))}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 font-mono"
                />
                <input
                  type="number"
                  step="0.001"
                  value={clLon}
                  onChange={(e) => setClLon(Number(e.target.value))}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 font-mono"
                />
                <input
                  type="number"
                  step="0.1"
                  value={clRad}
                  onChange={(e) => setClRad(Number(e.target.value))}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 font-mono"
                />
              </div>
              <button
                type="submit"
                className="w-full py-2 rounded-lg bg-teal-500 text-slate-950 font-semibold cursor-pointer"
              >
                Add Closure
              </button>
            </form>
          </div>

          {/* Audit Log */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Audit log</h3>
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-xs font-medium ${
                  auditValid
                    ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                    : "bg-rose-500/15 border-rose-500/40 text-rose-300"
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                {auditValid ? "Chain valid" : "Chain invalid"}
              </span>
            </div>
            <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-800">
              <table className="w-full text-left">
                <thead className="bg-slate-950 text-slate-400 sticky top-0">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">Action</th>
                    <th className="px-3 py-2">Item</th>
                    <th className="px-3 py-2">Hash</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {auditRows.map((a) => (
                    <tr key={a.id}>
                      <td className="px-3 py-1.5 font-mono text-slate-500">{a.id}</td>
                      <td className="px-3 py-1.5 font-mono text-teal-300">{a.action}</td>
                      <td className="px-3 py-1.5 text-slate-300">
                        {a.entity} {a.entity_id ? `#${a.entity_id}` : ""}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-slate-500">
                        {a.hash.slice(0, 12)}...
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* History Modal */}
      {historyItem && (
        <div
          className="fixed inset-0 z-[1000] bg-black/75 flex items-center justify-center p-4"
          onClick={() => setHistoryItem(null)}
        >
          <div
            className="max-w-md w-full rounded-xl border border-slate-700 bg-slate-900 p-4 space-y-3 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-white">History · {historyItem.name}</span>
              <button
                type="button"
                onClick={() => setHistoryItem(null)}
                className="text-slate-400 hover:text-white"
              >
                Close
              </button>
            </div>
            <div className="max-h-60 overflow-y-auto divide-y divide-slate-800">
              {historyMoves.map((mv, idx) => (
                <div key={idx} className="py-2 flex justify-between">
                  <span>
                    <b className={mv.delta >= 0 ? "text-emerald-300" : "text-rose-300"}>
                      {mv.delta >= 0 ? `+${mv.delta}` : mv.delta}
                    </b>{" "}
                    {mv.reason}
                  </span>
                  <span className="font-mono text-slate-500">{formatAge(mv.at)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Photo Modal */}
      {photoUrl && (
        <div
          className="fixed inset-0 z-[1000] bg-black/80 flex items-center justify-center p-4"
          onClick={() => setPhotoUrl(null)}
        >
          <div
            className="max-w-lg w-full rounded-xl border border-slate-700 bg-slate-900 p-4 space-y-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-between text-xs">
              <span className="font-semibold text-white">Delivery photo</span>
              <button
                type="button"
                onClick={() => setPhotoUrl(null)}
                className="text-slate-400 hover:text-white"
              >
                Close
              </button>
            </div>
            <img src={photoUrl} alt="Delivery proof" className="w-full max-h-[70vh] object-contain rounded-lg" />
          </div>
        </div>
      )}
    </div>
  );
}
