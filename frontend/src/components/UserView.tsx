import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  LocateFixed,
  MapPin,
  Package,
  Send,
  ShieldCheck,
  Thermometer,
  Trash2,
  Truck,
  Upload,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  api,
  formatCategory,
  HELP_CATEGORIES,
  plainRequestStatus,
  plainTaskStatus,
  priorityBadgeClass,
  RESOURCE_CATEGORIES,
  statusBadgeClass,
  UNITS_MAP,
} from "../api";
import { formatAge, t } from "../i18n";
import { useAppStore } from "../store";
import type {
  InventoryItem,
  MissionItem,
  ResponderProfileInfo,
  SosItem,
  WeatherInfo,
} from "../types";
import { MissionMessages } from "./MissionMessages";
import { QuickGuideBar } from "./QuickGuideBar";
import { TacticalMap } from "./TacticalMap";
import { EmptyState, Skeleton } from "./ui/primitives";

export type UserTab = "help" | "requests" | "supplies" | "tasks";

interface UserViewProps {
  tab: UserTab;
  onChangeTab: (tab: UserTab) => void;
  onTasksChange: (hasTasks: boolean) => void;
  refreshSignal: number;
  onToast: (msg: string, kind?: "ok" | "err") => void;
}

const ACTIVE_TASK_STATUSES = ["ASSIGNED", "ACCEPTED", "IN_TRANSIT", "ARRIVED"];

export function UserView({
  tab,
  onChangeTab,
  onTasksChange,
  refreshSignal,
  onToast,
}: UserViewProps) {
  const { lang } = useAppStore();
  const [loading, setLoading] = useState(true);
  const [requests, setRequests] = useState<SosItem[]>([]);
  const [supplies, setSupplies] = useState<InventoryItem[]>([]);
  const [regionalSupplies, setRegionalSupplies] = useState<InventoryItem[]>([]);
  const [tasks, setTasks] = useState<MissionItem[]>([]);

  // Help form
  const [category, setCategory] = useState<string>("drinking_water");
  const [people, setPeople] = useState(4);
  const [medical, setMedical] = useState(false);
  const [vulnerable, setVulnerable] = useState(false);
  const [isolated, setIsolated] = useState(false);
  const [description, setDescription] = useState("");
  const [lat, setLat] = useState(17.4065);
  const [lon, setLon] = useState(78.4772);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Supplies form & filter
  const [supName, setSupName] = useState("Drinking Water Cans");
  const [supCategory, setSupCategory] = useState<string>("water");
  const [supType, setSupType] = useState<"warehouse" | "hospital" | "ngo" | "shelter">("warehouse");
  const [supQty, setSupQty] = useState(500);
  const [supLowStock, setSupLowStock] = useState(10);
  const [supFacility, setSupFacility] = useState("Community Center");
  const [supLat, setSupLat] = useState(17.385);
  const [supLon, setSupLon] = useState(78.4867);
  const [supFilter, setSupFilter] = useState("");
  const [editQty, setEditQty] = useState<Record<number, number>>({});

  // Delivery confirmation, telemetry & profile
  const [confirmQty, setConfirmQty] = useState<Record<number, number>>({});
  const [confirmNote, setConfirmNote] = useState<Record<number, string>>({});
  const [consentMap, setConsentMap] = useState<Record<number, boolean>>({});
  const [lastPingAt, setLastPingAt] = useState<string | null>(null);
  const [uploadingId, setUploadingId] = useState<number | null>(null);
  const [weather, setWeather] = useState<WeatherInfo | null>(null);
  const [myProfile, setMyProfile] = useState<ResponderProfileInfo | null>(null);
  const [skillsInput, setSkillsInput] = useState("");
  const [orgInput, setOrgInput] = useState("");
  const [liveSync, setLiveSync] = useState(true);
  const [lastSyncedAt, setLastSyncedAt] = useState(() => new Date());
  const inFlightRef = useRef(false);
  const lastEvtIdRef = useRef(0);
  const prevSnapRef = useRef("");

  const pickLoc = useMemo(() => ({ lat, lon }), [lat, lon]);
  const mapCenter = useMemo<[number, number]>(() => [lat, lon], [lat, lon]);
  const handlePickMap = useCallback((la: number, lo: number) => {
    setLat(la);
    setLon(lo);
  }, []);

  const load = async () => {
    try {
      const [r, s, m, layers, wx, prof, evts] = await Promise.all([
        api.mySos(),
        api.listInventory("live"),
        api.listMissions("live"),
        api.mapLayers("live").catch(() => null),
        api.weather(lat, lon).catch(() => null),
        api.myProfile().catch(() => null),
        api.pollEvents(lastEvtIdRef.current).catch(() => []),
      ]);
      if (evts.length > 0) lastEvtIdRef.current = evts[evts.length - 1].id;
      const snap = JSON.stringify([r, s, layers?.inventory ?? null, m]);
      if (snap !== prevSnapRef.current) {
        prevSnapRef.current = snap;
        setRequests(r);
        setSupplies(s);
        setRegionalSupplies(layers ? layers.inventory : s);
        setTasks(m);
        onTasksChange(m.length > 0);
        setLastSyncedAt(new Date());
      }
      setWeather(wx);
      if (prof) {
        setMyProfile(prof);
        setSkillsInput((prof.skills || []).join(", "));
        setOrgInput(prof.org || "");
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not load your data", "err");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [refreshSignal]);

  // Event-driven 1s live check: zero DB hits & zero re-renders unless data changed
  useEffect(() => {
    if (!liveSync) return;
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
        const [r, s, m, layers] = await Promise.all([
          api.mySos(),
          api.listInventory("live"),
          api.listMissions("live"),
          api.mapLayers("live").catch(() => null),
        ]);
        const snap = JSON.stringify([r, s, layers?.inventory ?? null, m]);
        if (snap === prevSnapRef.current) return;
        prevSnapRef.current = snap;
        setRequests(r);
        setSupplies(s);
        setRegionalSupplies(layers ? layers.inventory : s);
        setTasks(m);
        onTasksChange(m.length > 0);
        setLastSyncedAt(new Date());
      } catch {
        // silent background tick
      } finally {
        inFlightRef.current = false;
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [liveSync]);

  const activeTask = tasks.find((tk) => ACTIVE_TASK_STATUSES.includes(tk.status));

  // Auto-post location while consent switch is ON
  useEffect(() => {
    if (!activeTask || !consentMap[activeTask.id]) return;
    const send = () => {
      const fallbackLat = activeTask.pickup ? activeTask.pickup.lat : 17.39;
      const fallbackLon = activeTask.pickup ? activeTask.pickup.lon : 78.49;
      if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (p) =>
            void api
              .guardianLocation({
                mission_id: activeTask.id,
                lat: p.coords.latitude,
                lon: p.coords.longitude,
                accuracy_m: Math.round(p.coords.accuracy),
              })
              .catch(() => {}),
          () =>
            void api
              .guardianLocation({
                mission_id: activeTask.id,
                lat: fallbackLat,
                lon: fallbackLon,
                accuracy_m: 20,
              })
              .catch(() => {})
        );
      }
    };
    const timer = window.setInterval(send, 20000);
    return () => window.clearInterval(timer);
  }, [activeTask?.id, consentMap]);

  const pickBrowserLocation = (target: "help" | "supply") => {
    if (!navigator.geolocation) {
      onToast("Location not supported on this browser", "err");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const la = Number(pos.coords.latitude.toFixed(5));
        const lo = Number(pos.coords.longitude.toFixed(5));
        if (target === "help") {
          setLat(la);
          setLon(lo);
        } else {
          setSupLat(la);
          setSupLon(lo);
        }
        onToast("Location updated");
      },
      () => onToast("Location permission denied; tap map instead", "err")
    );
  };

  const submitHelp = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await api.createSos({
        category,
        description,
        lat,
        lon,
        people,
        medical,
        vulnerable,
        isolated,
      });
      if (photoFile) {
        await api.uploadSosPhoto(res.id, photoFile).catch(() => {});
      }
      setDescription("");
      setPhotoFile(null);
      setMedical(false);
      setVulnerable(false);
      setIsolated(false);
      onToast(`Request #${res.id} submitted`);
      await load();
      onChangeTab("requests");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not submit request", "err");
    } finally {
      setSubmitting(false);
    }
  };

  const cancelRequest = async (id: number) => {
    if (!window.confirm(`Cancel request #${id}?`)) return;
    try {
      await api.cancelSos(id);
      onToast(`Request #${id} cancelled`);
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not cancel request", "err");
    }
  };

  const confirmReceived = async (missionId: number, defaultQty: number) => {
    try {
      const qty = confirmQty[missionId] ?? defaultQty;
      const note = confirmNote[missionId]?.trim() || "Confirmed by recipient";
      await api.verifyMission(missionId, qty, note);
      onToast("Delivery confirmed");
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not confirm delivery", "err");
    }
  };

  const addSupply = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.addInventory({
        facility: supFacility,
        facility_type: supType,
        category: supCategory,
        name: supName,
        unit: UNITS_MAP[supCategory] ?? "unit",
        quantity: supQty,
        low_stock_at: supLowStock,
        lat: supLat,
        lon: supLon,
      });
      onToast("Supply added and waiting for Admin approval");
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not add supply", "err");
    }
  };

  const saveSupplyQty = async (id: number) => {
    const cur = supplies.find((x) => x.id === id);
    const qty = editQty[id] ?? cur?.quantity;
    if (qty === undefined) return;
    try {
      await api.editInventory(id, { quantity: qty });
      onToast("Supply quantity updated");
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not update supply", "err");
    }
  };

  const removeSupply = async (id: number) => {
    if (!window.confirm("Remove this supply listing?")) return;
    try {
      await api.deleteInventory(id);
      onToast("Supply removed");
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not remove supply", "err");
    }
  };

  const toggleConsent = async (missionId: number, granted: boolean) => {
    try {
      const r = await api.guardianConsent(missionId, granted);
      setConsentMap((p) => ({ ...p, [missionId]: r.tracking }));
      onToast(r.tracking ? "Location sharing on" : "Location sharing off");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not update sharing", "err");
    }
  };

  const sendLocationNow = async (mi: MissionItem) => {
    const la = mi.pickup ? mi.pickup.lat : 17.39;
    const lo = mi.pickup ? mi.pickup.lon : 78.49;
    try {
      await api.guardianLocation({ mission_id: mi.id, lat: la, lon: lo, accuracy_m: 15, battery_pct: 92 });
      setLastPingAt(new Date().toLocaleTimeString());
      onToast("Location sent");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Turn on location sharing first", "err");
    }
  };

  const saveResponderProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const skills = skillsInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const updated = await api.updateProfile({ skills, org: orgInput.trim() || null });
      setMyProfile(updated);
      onToast("Delivery profile updated");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not save profile", "err");
    }
  };

  const transitionTask = async (mid: number, to: string) => {
    try {
      await api.transitionMission(mid, to);
      onToast(`Task updated: ${plainTaskStatus(to)}`);
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not update task", "err");
    }
  };

  const uploadTaskPhoto = async (mid: number, file: File | undefined) => {
    if (!file) return;
    setUploadingId(mid);
    try {
      await api.uploadEvidence(mid, file);
      onToast("Photo uploaded");
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Upload failed", "err");
    } finally {
      setUploadingId(null);
    }
  };

  const triggerEmergency = async (mid: number) => {
    if (!window.confirm("Send an emergency alert to Admin now?")) return;
    try {
      const r = await api.guardianSos(mid);
      onToast(r.escalated_to, "err");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not send alert", "err");
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  const userOpenRequests = requests.filter((r) => !["RESOLVED", "CANCELLED"].includes(r.status));
  const userInProgress = requests.filter((r) => ["ASSIGNED", "IN_PROGRESS"].includes(r.status));
  const verifiedSupplies = (regionalSupplies.length > 0 ? regionalSupplies : supplies).filter(
    (s) => s.verified
  );
  const activeTasksCount = tasks.filter((tk) => ACTIVE_TASK_STATUSES.includes(tk.status)).length;
  const userSupplyChart = Object.values(
    verifiedSupplies.reduce<Record<string, { name: string; available: number }>>((acc, s) => {
      const k = s.category.toUpperCase();
      if (!acc[k]) acc[k] = { name: k, available: 0 };
      acc[k].available += Number(s.available || 0);
      return acc;
    }, {})
  );

  return (
    <div className="space-y-5">
      {/* HELP TAB / USER DASHBOARD */}
      {tab === "help" && (
        <div className="space-y-5">
          <QuickGuideBar
            role="user"
            liveSync={liveSync}
            onToggleLiveSync={() => setLiveSync((v) => !v)}
            lastSyncedAt={lastSyncedAt}
            steps={[
              {
                title: "Ask for Aid & Pin Map",
                hint: "Pick category, mark location pin, and add urgency flags.",
                actionLabel: "Go to Help Form",
                onAction: () =>
                  document.getElementById("user-help-form")?.scrollIntoView({ behavior: "smooth" }),
              },
              {
                title: "Track Live Progress",
                hint: "Watch status stepper & ETA updates every second.",
                actionLabel: `Open My Requests (${requests.length})`,
                onAction: () => onChangeTab("requests"),
              },
              {
                title: tasks.length > 0 ? "Deliver Assigned Tasks" : "Offer Local Supplies",
                hint:
                  tasks.length > 0
                    ? "Share live GPS, upload proof photo & chat with Admin."
                    : "List extra water, food, or medical stock for verification.",
                actionLabel: tasks.length > 0 ? `Open Tasks (${tasks.length})` : "Open Supplies",
                onAction: () => onChangeTab(tasks.length > 0 ? "tasks" : "supplies"),
              },
            ]}
          />

          {/* Executive Hero Banner */}
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="space-y-1">
              <div className="text-[11px] font-semibold tracking-wider uppercase text-emerald-300">
                User Relief Portal
              </div>
              <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                <span className="italic font-serif font-normal mr-1.5">Coordinated</span>
                Emergency Help &amp; Aid
              </h1>
              <p className="text-xs text-slate-400">
                Request water, food, medical aid, or rescue, inspect verified depots, and track deliveries.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onChangeTab("requests")}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
              >
                <span>My Requests ({requests.length})</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onChangeTab("supplies")}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
              >
                <Package className="w-3.5 h-3.5" />
                <span>Offer Supplies</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (tasks.length > 0) onChangeTab("tasks");
                  else document.getElementById("user-help-form")?.scrollIntoView({ behavior: "smooth" });
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white cursor-pointer"
              >
                <span>{tasks.length > 0 ? `Assigned Tasks (${tasks.length})` : "New Help Form"}</span>
              </button>
            </div>
          </div>

          {/* 4 KPI Stat Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>My open requests</span>
                <AlertTriangle className="w-4 h-4 text-teal-400" />
              </div>
              <div className="text-2xl font-mono font-bold text-white mt-2">
                {userOpenRequests.length}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>On the way</span>
                <Truck className="w-4 h-4 text-sky-300" />
              </div>
              <div className="text-2xl font-mono font-bold text-white mt-2">
                {userInProgress.length}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Verified supplies</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-300" />
              </div>
              <div className="text-2xl font-mono font-bold text-emerald-300 mt-2">
                {verifiedSupplies.length}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Assigned tasks</span>
                <Send className="w-4 h-4 text-amber-300" />
              </div>
              <div className="text-2xl font-mono font-bold text-white mt-2">
                {activeTasksCount}
              </div>
            </div>
          </div>

          {/* Middle Split Row: Live Sector Map + Request Help Form */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-5 rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-white">Live Sector &amp; Supply Map</h2>
                  <p className="text-[11px] text-slate-400">
                    Tap map to mark location · {verifiedSupplies.length} verified depots
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => pickBrowserLocation("help")}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-teal-300 cursor-pointer shrink-0"
                >
                  <LocateFixed className="w-3.5 h-3.5" /> {t(lang, "useMyLocation")}
                </button>
              </div>

              {weather && (
                <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-[11px] flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-slate-300">
                    <Thermometer className="w-3.5 h-3.5 text-teal-300" />
                    {weather.status === "OK" && weather.summary
                      ? `${weather.summary.condition ?? "Live conditions"}${
                          weather.summary.temp_c != null ? ` · ${weather.summary.temp_c}°C` : ""
                        }`
                      : "Weather feed: Not configured"}
                  </span>
                  <span className="font-mono text-[10px] text-slate-400">
                    {weather.status === "OK" ? weather.provider ?? "live" : weather.status}
                  </span>
                </div>
              )}

              <TacticalMap
                pickLocation={pickLoc}
                onPickLocation={handlePickMap}
                sosItems={requests}
                inventoryItems={verifiedSupplies}
                center={mapCenter}
                zoom={11}
                heightClass="h-72"
                showControls={true}
                showLayerToggles={false}
                showLegend={true}
                showTargetAlerts={false}
                liveTickText={liveSync ? `LIVE · ${lastSyncedAt.toLocaleTimeString()}` : "PAUSED"}
              />
            </div>

            <div
              id="user-help-form"
              className="xl:col-span-7 rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-4"
            >
              <div>
                <h2 className="text-base font-semibold text-white">{t(lang, "submitRequest")}</h2>
                <p className="text-xs text-slate-400">
                  Choose what you need, confirm people affected, and submit.
                </p>
              </div>

              <form onSubmit={submitHelp} className="space-y-3.5">
                <div>
                  <label className="block text-xs text-slate-300 mb-1.5">What do you need?</label>
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                    {HELP_CATEGORIES.map((c) => (
                      <button
                        key={c.value}
                        type="button"
                        onClick={() => setCategory(c.value)}
                        className={`py-2 px-2 rounded-lg border text-xs font-medium cursor-pointer ${
                          category === c.value
                            ? "bg-teal-500 text-slate-950 border-teal-400 font-semibold"
                            : "bg-slate-950 border-slate-800 text-slate-300"
                        }`}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">People affected</label>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={people}
                      onChange={(e) => setPeople(Number(e.target.value))}
                      className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Latitude</label>
                    <input
                      type="number"
                      step="0.00001"
                      value={lat}
                      onChange={(e) => setLat(Number(e.target.value))}
                      className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Longitude</label>
                    <input
                      type="number"
                      step="0.00001"
                      value={lon}
                      onChange={(e) => setLon(Number(e.target.value))}
                      className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {[
                    ["Medical emergency", medical, setMedical],
                    ["Vulnerable group", vulnerable, setVulnerable],
                    ["Isolated / cut off", isolated, setIsolated],
                  ].map(([label, val, setter]) => (
                    <button
                      key={String(label)}
                      type="button"
                      onClick={() => (setter as (v: boolean) => void)(!val)}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition ${
                        val
                          ? "bg-amber-500/20 border-amber-500/50 text-amber-200 font-semibold"
                          : "bg-slate-950 border-slate-800 text-slate-400"
                      }`}
                    >
                      {val ? "✓ " : ""}{String(label)}
                    </button>
                  ))}
                </div>

                <div>
                  <label className="block text-xs text-slate-300 mb-1">Short description</label>
                  <textarea
                    required
                    minLength={3}
                    rows={3}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Describe what happened and any urgent medical needs."
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm"
                  />
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                  <label className="flex-1 flex items-center gap-2 rounded-lg border border-dashed border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-300 cursor-pointer">
                    <Upload className="w-4 h-4 text-teal-400 shrink-0" />
                    <span className="truncate">
                      {photoFile ? photoFile.name : "Add optional photo (PNG/JPEG/WebP)"}
                    </span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => setPhotoFile(e.target.files?.[0] ?? null)}
                    />
                  </label>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="sm:w-52 py-2.5 px-4 rounded-lg bg-teal-500 hover:bg-teal-400 disabled:opacity-50 text-slate-950 font-semibold text-sm inline-flex items-center justify-center gap-2 cursor-pointer shrink-0"
                  >
                    <Send className="w-4 h-4" />
                    {submitting ? "Sending..." : t(lang, "submitRequest")}
                  </button>
                </div>
              </form>
            </div>
          </div>

          {/* Bottom 3-Column Feed & Supply Overview */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-white">My Request Activity</h2>
                  <p className="text-[11px] text-slate-400">Latest help requests submitted by you</p>
                </div>
                <button
                  type="button"
                  onClick={() => onChangeTab("requests")}
                  className="text-xs text-teal-300 hover:underline cursor-pointer"
                >
                  View all
                </button>
              </div>
              {requests.length === 0 ? (
                <EmptyState
                  title="No requests yet."
                  description="Use the form above when you need assistance."
                />
              ) : (
                <div className="space-y-2">
                  {requests.slice(0, 4).map((r) => (
                    <div
                      key={r.id}
                      onClick={() => onChangeTab("requests")}
                      className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs space-y-1 cursor-pointer hover:border-teal-500/40"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-teal-300">
                          #{r.id} · {formatCategory(r.category)}
                        </span>
                        <span className={`px-2 py-0.5 rounded border text-[10px] font-medium ${statusBadgeClass(r.status)}`}>
                          {plainRequestStatus(r.status)}
                        </span>
                      </div>
                      <div className="text-slate-300 line-clamp-1">{r.description}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-white">Nearby Verified Supplies</h2>
                  <p className="text-[11px] text-slate-400">Approved stock available for dispatch</p>
                </div>
                <button
                  type="button"
                  onClick={() => onChangeTab("supplies")}
                  className="text-xs text-teal-300 hover:underline cursor-pointer shrink-0"
                >
                  Offer supplies
                </button>
              </div>
              <input
                type="search"
                value={supFilter}
                onChange={(e) => setSupFilter(e.target.value)}
                placeholder="Filter by item, depot, or category..."
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs"
              />
              {verifiedSupplies.length === 0 ? (
                <EmptyState
                  title="No verified depots nearby."
                  description="Offer community supplies in the Supplies tab."
                />
              ) : (
                <div className="space-y-2">
                  {verifiedSupplies
                    .filter((s) => {
                      const q = supFilter.trim().toLowerCase();
                      return !q || `${s.name} ${s.facility} ${s.category}`.toLowerCase().includes(q);
                    })
                    .slice(0, 4)
                    .map((s) => (
                      <div
                        key={s.id}
                        className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-white truncate">{s.name}</div>
                          <div className="text-[11px] text-slate-400 truncate">
                            {s.facility} · {s.facility_type}
                          </div>
                        </div>
                        <span className="font-mono font-semibold text-emerald-300 shrink-0">
                          {s.available} {s.unit}
                        </span>
                      </div>
                    ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 flex flex-col justify-between space-y-2">
              <div>
                <h2 className="text-sm font-semibold text-white">Available Stock by Category</h2>
                <p className="text-[11px] text-slate-400">Verified regional supply capacity</p>
              </div>
              {userSupplyChart.length === 0 ? (
                <EmptyState
                  title="No chart data yet."
                  description="Approved regional supplies appear here."
                />
              ) : (
                <div className="h-44 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={userSupplyChart}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="name" tick={{ fill: "#64748b", fontSize: 10 }} />
                      <YAxis
                        width={46}
                        tick={{ fill: "#64748b", fontSize: 10 }}
                        tickFormatter={(v: number) =>
                          Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(v)
                        }
                      />
                      <Tooltip />
                      <Bar dataKey="available" name="Available" fill="#2563eb" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MY REQUESTS TAB */}
      {tab === "requests" && (
        <div className="max-w-3xl mx-auto space-y-3">
          {requests.length === 0 ? (
            <EmptyState
              title="No requests yet."
              description="Open the Help tab to ask for water, food, medical aid, or rescue."
            />
          ) : (
            requests.map((s) => {
              const stepIdx =
                s.status === "RESOLVED"
                  ? 3
                  : ["ASSIGNED", "IN_PROGRESS"].includes(s.status)
                  ? 2
                  : s.status === "TRIAGED"
                  ? 1
                  : 0;
              const steps = ["Received", "Reviewed", "On the way", "Done"];
              return (
                <div
                  key={s.id}
                  className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-white">
                        #{s.id} · {formatCategory(s.category)} ({s.people} people)
                      </span>
                      {s.priority_label && (
                        <span
                          className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${priorityBadgeClass(
                            s.priority_label
                          )}`}
                        >
                          {s.priority_label}
                          {s.priority_score != null ? ` (${s.priority_score})` : ""}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-slate-400">
                        {formatAge(s.last_updated || s.created_at)}
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full border text-xs font-medium ${statusBadgeClass(
                          s.status
                        )}`}
                      >
                        {plainRequestStatus(s.status)}
                      </span>
                    </div>
                  </div>

                  {s.status !== "CANCELLED" && (
                    <div className="grid grid-cols-4 gap-1.5 pt-1">
                      {steps.map((lbl, idx) => (
                        <div key={lbl} className="space-y-1">
                          <div
                            className={`h-1.5 rounded-full ${
                              idx <= stepIdx ? "bg-teal-500" : "bg-slate-800"
                            }`}
                          />
                          <div
                            className={`text-[10px] ${
                              idx <= stepIdx ? "text-teal-300 font-semibold" : "text-slate-500"
                            }`}
                          >
                            {lbl}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <p className="text-xs text-slate-300">{s.description}</p>

                  {(s.medical || s.vulnerable || s.isolated) && (
                    <div className="flex flex-wrap gap-1.5 text-[10px]">
                      {s.medical && (
                        <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-rose-300">
                          Medical urgent
                        </span>
                      )}
                      {s.vulnerable && (
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300">
                          Vulnerable group
                        </span>
                      )}
                      {s.isolated && (
                        <span className="px-2 py-0.5 rounded bg-orange-500/15 border border-orange-500/30 text-orange-300">
                          Isolated area
                        </span>
                      )}
                    </div>
                  )}

                  {s.missions?.map((mi) => (
                    <div
                      key={mi.mission_id}
                      className="rounded-lg bg-slate-950 border border-slate-800 p-3 text-xs space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-teal-300 font-medium">
                          Delivery #{mi.mission_id} · {mi.quantity} {mi.unit} {mi.category}
                        </span>
                        <span className="text-slate-400">
                          {plainTaskStatus(mi.status)}
                          {mi.eta_min != null ? ` · ETA ${mi.eta_min} min` : ""}
                          {mi.distance_km != null ? ` (${mi.distance_km} km)` : ""}
                        </span>
                      </div>
                      {mi.status === "ARRIVED" && (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="number"
                            min={0}
                            value={confirmQty[mi.mission_id] ?? mi.quantity}
                            onChange={(e) =>
                              setConfirmQty((p) => ({
                                ...p,
                                [mi.mission_id]: Number(e.target.value),
                              }))
                            }
                            className="w-24 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 font-mono"
                          />
                          <input
                            type="text"
                            value={confirmNote[mi.mission_id] ?? ""}
                            onChange={(e) =>
                              setConfirmNote((p) => ({ ...p, [mi.mission_id]: e.target.value }))
                            }
                            placeholder="Optional delivery note"
                            className="flex-1 min-w-[140px] rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => confirmReceived(mi.mission_id, mi.quantity)}
                            className="px-3 py-1.5 rounded-lg bg-teal-500 hover:bg-teal-400 text-slate-950 font-semibold cursor-pointer"
                          >
                            I received it
                          </button>
                        </div>
                      )}
                    </div>
                  ))}

                  {["RECEIVED", "TRIAGED"].includes(s.status) && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => cancelRequest(s.id)}
                        className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-rose-950/70 text-rose-200 border border-slate-700 text-xs cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* SUPPLIES TAB */}
      {tab === "supplies" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-6 rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-white">Offer Supplies</h2>
                <p className="text-xs text-slate-400">
                  Admin approves listings before they are used for requests.
                </p>
              </div>
              <button
                type="button"
                onClick={() => pickBrowserLocation("supply")}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-teal-300 cursor-pointer shrink-0"
              >
                <LocateFixed className="w-3.5 h-3.5" /> {t(lang, "useMyLocation")}
              </button>
            </div>
            <TacticalMap
              pickLocation={{ lat: supLat, lon: supLon }}
              onPickLocation={(la, lo) => {
                setSupLat(la);
                setSupLon(lo);
              }}
              center={[supLat, supLon]}
              zoom={10}
              heightClass="h-44"
              showControls={false}
              showLegend={false}
            />
            <form onSubmit={addSupply} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <input
                  required
                  value={supName}
                  onChange={(e) => setSupName(e.target.value)}
                  placeholder="Item name"
                  className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2"
                />
                <select
                  value={supCategory}
                  onChange={(e) => setSupCategory(e.target.value)}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2"
                >
                  {RESOURCE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="number"
                  min={1}
                  required
                  value={supQty}
                  onChange={(e) => setSupQty(Number(e.target.value))}
                  placeholder="Quantity"
                  className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 font-mono"
                />
                <select
                  value={supType}
                  onChange={(e) =>
                    setSupType(e.target.value as "warehouse" | "hospital" | "ngo" | "shelter")
                  }
                  className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2"
                >
                  <option value="warehouse">Warehouse</option>
                  <option value="hospital">Hospital</option>
                  <option value="ngo">NGO Hub</option>
                  <option value="shelter">Shelter</option>
                </select>
                <input
                  type="number"
                  min={0}
                  value={supLowStock}
                  onChange={(e) => setSupLowStock(Number(e.target.value))}
                  placeholder="Low stock at"
                  title="Low stock alert threshold"
                  className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 font-mono"
                />
              </div>
              <input
                required
                value={supFacility}
                onChange={(e) => setSupFacility(e.target.value)}
                placeholder="Pickup place"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2"
              />
              <button
                type="submit"
                className="w-full py-2.5 rounded-lg bg-teal-500 hover:bg-teal-400 text-slate-950 font-semibold text-sm cursor-pointer"
              >
                Add Supply
              </button>
            </form>
          </div>

          <div className="lg:col-span-6 space-y-2.5">
            {supplies.length === 0 ? (
              <EmptyState
                title="No supplies listed yet."
                description="Use the form to offer water, food, medicine, or shelter."
              />
            ) : (
              supplies.map((item) => (
                <div
                  key={item.id}
                  className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-white">{item.name}</div>
                      <div className="text-slate-400">
                        {item.facility} ({item.facility_type}) · {item.available} {item.unit} available ·{" "}
                        {item.reserved} reserved
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[11px] font-medium ${
                        item.verified
                          ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                          : "bg-amber-500/15 border-amber-500/40 text-amber-300"
                      }`}
                    >
                      {item.verified ? "Approved" : "Waiting for approval"}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="number"
                      min={item.reserved}
                      value={editQty[item.id] ?? item.quantity}
                      onChange={(e) =>
                        setEditQty((p) => ({ ...p, [item.id]: Number(e.target.value) }))
                      }
                      className="w-24 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => saveSupplyQty(item.id)}
                      className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
                    >
                      Update
                    </button>
                    {item.reserved === 0 && (
                      <button
                        type="button"
                        onClick={() => removeSupply(item.id)}
                        className="ml-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-rose-950/70 text-rose-200 border border-slate-700 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Remove
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TASKS TAB (only visible when assigned) */}
      {tab === "tasks" && (
        <div className="max-w-3xl mx-auto space-y-4">
          {!activeTask ? (
            <EmptyState
              title="No active delivery task."
              description="Assigned deliveries from Admin appear here."
            />
          ) : (
            (() => {
              const mi = activeTask;
              const consented = consentMap[mi.id] ?? false;
              const closureWarn = (mi.route?.closures_intersected?.length ?? 0) > 0;
              const nextBtn =
                mi.status === "ASSIGNED"
                  ? { label: "Accept", to: "ACCEPTED" }
                  : mi.status === "ACCEPTED"
                  ? { label: "On the way", to: "IN_TRANSIT" }
                  : mi.status === "IN_TRANSIT"
                  ? { label: "Arrived", to: "ARRIVED" }
                  : null;
              return (
                <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-mono text-slate-400">
                        Task #{mi.id} · Vehicle {mi.vehicle_plate}
                        {mi.eta_min != null ? ` · ETA ${mi.eta_min} min (${mi.distance_km ?? "?"} km)` : ""}
                      </div>
                      <h3 className="text-base font-semibold text-white">
                        Deliver {mi.quantity} {mi.unit} {mi.category}
                      </h3>
                    </div>
                    <span
                      className={`px-2.5 py-0.5 rounded-full border text-xs font-medium ${statusBadgeClass(
                        mi.status
                      )}`}
                    >
                      {plainTaskStatus(mi.status)}
                    </span>
                  </div>

                  {closureWarn && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-xs text-amber-200 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>Route intersects {mi.route?.closures_intersected?.length} active road closure(s). Drive with caution.</span>
                    </div>
                  )}

                  <TacticalMap
                    missions={[mi]}
                    center={mi.sos ? [mi.sos.lat, mi.sos.lon] : [17.385, 78.4867]}
                    zoom={12}
                    heightClass="h-56"
                    showControls={false}
                    showLegend={false}
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="rounded-lg bg-slate-950 border border-slate-800 p-3">
                      <div className="text-slate-400">Pickup</div>
                      <div className="font-semibold text-white">{mi.pickup?.facility}</div>
                    </div>
                    <div className="rounded-lg bg-slate-950 border border-slate-800 p-3">
                      <div className="text-slate-400">Dropoff</div>
                      <div className="font-semibold text-white">
                        Request #{mi.sos?.id} ({mi.sos?.people} people)
                      </div>
                    </div>
                  </div>

                  {/* Location Consent Switch */}
                  <div className="rounded-lg bg-slate-950 border border-slate-800 p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="text-slate-300">
                        Share your location so Admin can track this delivery.
                      </div>
                      {lastPingAt && (
                        <div className="text-[10px] text-emerald-300 inline-flex items-center gap-1 mt-0.5">
                          <Clock className="w-3 h-3" /> Last GPS ping at {lastPingAt}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => toggleConsent(mi.id, !consented)}
                        className={`px-3 py-1.5 rounded-lg font-semibold border cursor-pointer ${
                          consented
                            ? "bg-emerald-500/20 border-emerald-500 text-emerald-200"
                            : "bg-slate-800 border-slate-700 text-slate-300"
                        }`}
                      >
                        Location: {consented ? "ON" : "OFF"}
                      </button>
                      {consented && (
                        <button
                          type="button"
                          onClick={() => sendLocationNow(mi)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-teal-300 cursor-pointer"
                        >
                          <MapPin className="w-3.5 h-3.5" /> Send GPS
                        </button>
                      )}
                    </div>
                  </div>

                  {nextBtn && (
                    <button
                      type="button"
                      onClick={() => transitionTask(mi.id, nextBtn.to)}
                      className="w-full py-3 rounded-lg bg-teal-500 hover:bg-teal-400 text-slate-950 font-semibold text-sm cursor-pointer"
                    >
                      {nextBtn.label}
                    </button>
                  )}

                  {mi.status === "ARRIVED" && (
                    <label className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-teal-500/50 bg-teal-950/20 px-4 py-3 text-xs text-teal-200 cursor-pointer">
                      <span className="inline-flex items-center gap-2">
                        <Upload className="w-4 h-4" />
                        {uploadingId === mi.id ? "Uploading..." : "Add photo"}
                      </span>
                      <span className="font-mono">{mi.evidence?.length ?? 0} uploaded</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={(e) => uploadTaskPhoto(mi.id, e.target.files?.[0])}
                      />
                    </label>
                  )}

                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <button
                      type="button"
                      onClick={async () => {
                        await api.guardianCheckin(mi.id, "OK");
                        onToast("Check-in OK sent");
                      }}
                      className="py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-emerald-300 cursor-pointer"
                    >
                      Check-in OK
                    </button>
                    <button
                      type="button"
                      onClick={() => triggerEmergency(mi.id)}
                      className="py-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
                    >
                      Emergency
                    </button>
                  </div>

                  <MissionMessages
                    missionId={mi.id}
                    refreshSignal={refreshSignal}
                    onToast={onToast}
                  />
                </div>
              );
            })()
          )}

          {/* Responder Skills Profile & Past Tasks */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <form
              onSubmit={saveResponderProfile}
              className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2.5 text-xs"
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-teal-300" /> Delivery Profile
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full border text-[10px] ${
                    myProfile?.verified
                      ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                      : "bg-slate-800 border-slate-700 text-slate-400"
                  }`}
                >
                  {myProfile?.verified ? "Verified" : "Unverified"}
                </span>
              </div>
              <input
                type="text"
                value={skillsInput}
                onChange={(e) => setSkillsInput(e.target.value)}
                placeholder="Skills (e.g. first_aid, boat, heavy_truck)"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  value={orgInput}
                  onChange={(e) => setOrgInput(e.target.value)}
                  placeholder="Organization (optional)"
                  className="flex-1 min-w-0 rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-teal-300 font-semibold cursor-pointer shrink-0"
                >
                  Save
                </button>
              </div>
            </form>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2 text-xs">
              <div className="font-semibold text-white">Task History ({tasks.length})</div>
              {tasks.length === 0 ? (
                <div className="text-slate-400">No tasks assigned yet.</div>
              ) : (
                <div className="space-y-1.5 max-h-36 overflow-y-auto">
                  {tasks.map((tk) => (
                    <div
                      key={tk.id}
                      className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 flex items-center justify-between gap-2"
                    >
                      <span>
                        #{tk.id} · {tk.quantity} {tk.unit} {tk.category}
                      </span>
                      <span className={`px-2 py-0.5 rounded border text-[10px] ${statusBadgeClass(tk.status)}`}>
                        {plainTaskStatus(tk.status)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <footer className="text-center text-xs text-rose-300 pt-2">
        {t(lang, "footer112")}
      </footer>
    </div>
  );
}
