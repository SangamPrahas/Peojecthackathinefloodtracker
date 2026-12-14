import type {
  AdminUserRow,
  AllocationItem,
  AppMode,
  AuditRow,
  ChatMessageItem,
  ClosureItem,
  DashboardData,
  DispatchSuggest,
  InventoryItem,
  Lang,
  MapLayersResponse,
  MissionItem,
  NotificationItem,
  OrchestrateResponse,
  Role,
  SimLogEntry,
  SosItem,
  StockMove,
  UserMe,
  VehicleItem,
} from "./types";

export const API_BASE = "/api";

export const WS_BASE =
  typeof window !== "undefined"
    ? `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}/api`
    : "/api";

export const HELP_CATEGORIES = [
  { value: "drinking_water", label: "Water" },
  { value: "food_shortage", label: "Food" },
  { value: "medical_emergency", label: "Medical" },
  { value: "trapped_person", label: "Rescue" },
  { value: "shelter", label: "Shelter" },
  { value: "other", label: "Other" },
] as const;

export const RESOURCE_CATEGORIES = [
  "water",
  "food",
  "medicine",
  "firstaid",
  "shelter",
  "blanket",
] as const;

export const UNITS_MAP: Record<string, string> = {
  water: "litre",
  food: "meal",
  medicine: "dose-pack",
  firstaid: "kit",
  shelter: "tent",
  blanket: "piece",
};

export const VEHICLE_CATEGORIES = [
  "truck",
  "van",
  "ambulance",
  "boat",
  "rescue",
] as const;

const TOKEN_KEY = "reliefmesh_tokens";

export interface StoredTokens {
  access_token: string;
  refresh_token: string;
  role: Role;
  user_id: number;
}

export function getStoredTokens(): StoredTokens | null {
  try {
    const raw = localStorage.getItem(TOKEN_KEY);
    return raw ? (JSON.parse(raw) as StoredTokens) : null;
  } catch {
    return null;
  }
}

export function setStoredTokens(t: StoredTokens | null) {
  if (!t) localStorage.removeItem(TOKEN_KEY);
  else localStorage.setItem(TOKEN_KEY, JSON.stringify(t));
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function parseError(res: Response): Promise<ApiError> {
  let msg = `Error ${res.status}`;
  try {
    const j = await res.json();
    if (typeof j.detail === "string") msg = j.detail;
    else if (j.detail && typeof j.detail === "object") {
      msg = (j.detail as { error?: string }).error ?? JSON.stringify(j.detail);
    }
  } catch {
    msg = res.statusText || msg;
  }
  return new ApiError(res.status, msg);
}

async function tryRefresh(): Promise<string | null> {
  const t = getStoredTokens();
  if (!t?.refresh_token) return null;
  const res = await fetch(`${API_BASE}/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: t.refresh_token }),
  });
  if (!res.ok) {
    setStoredTokens(null);
    return null;
  }
  const next = (await res.json()) as StoredTokens;
  setStoredTokens(next);
  return next.access_token;
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
  retry = true
): Promise<T> {
  const t = getStoredTokens();
  const headers = new Headers(init.headers || {});
  if (t?.access_token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${t.access_token}`);
  }
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  if (res.status === 401 && retry && t?.refresh_token && !path.startsWith("/auth/")) {
    const refreshed = await tryRefresh();
    if (refreshed) {
      headers.set("Authorization", `Bearer ${refreshed}`);
      const res2 = await fetch(`${API_BASE}${path}`, { ...init, headers });
      if (!res2.ok) throw await parseError(res2);
      return (await res2.json()) as T;
    }
  }
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as T;
}

export async function fetchEvidenceBlobUrl(evidenceId: number): Promise<string> {
  const t = getStoredTokens();
  const res = await fetch(`${API_BASE}/evidence/${evidenceId}/file`, {
    headers: t?.access_token ? { Authorization: `Bearer ${t.access_token}` } : {},
  });
  if (!res.ok) throw await parseError(res);
  return URL.createObjectURL(await res.blob());
}

export async function streamChatMessage(
  message: string,
  lang: Lang,
  handlers: {
    onMeta?: (meta: { basic_mode: boolean; lang: string }) => void;
    onTool?: (label: string) => void;
    onToken?: (text: string) => void;
    onDone?: (done: {
      message_id: number;
      basic_mode: boolean;
      tools_used: string[];
      text: string;
    }) => void;
  }
) {
  const t = getStoredTokens();
  const res = await fetch(`${API_BASE}/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(t?.access_token ? { Authorization: `Bearer ${t.access_token}` } : {}),
    },
    body: JSON.stringify({ message, lang }),
  });
  if (!res.ok || !res.body) throw await parseError(res);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const parts = buf.split("\n\n");
    buf = parts.pop() ?? "";
    for (const part of parts) {
      const line = part.trim();
      if (!line.startsWith("data: ")) continue;
      const evt = JSON.parse(line.slice(6)) as {
        type: string;
        basic_mode?: boolean;
        lang?: string;
        label?: string;
        text?: string;
        message_id?: number;
        tools_used?: string[];
      };
      if (evt.type === "meta") {
        handlers.onMeta?.({ basic_mode: Boolean(evt.basic_mode), lang: evt.lang || lang });
      } else if (evt.type === "tool" && evt.label) {
        handlers.onTool?.(evt.label);
      } else if (evt.type === "token" && evt.text) {
        handlers.onToken?.(evt.text);
      } else if (evt.type === "done") {
        handlers.onDone?.({
          message_id: evt.message_id ?? Date.now(),
          basic_mode: Boolean(evt.basic_mode),
          tools_used: evt.tools_used ?? [],
          text: evt.text ?? "",
        });
      }
    }
  }
}

export const api = {
  login: (email: string, password: string) =>
    apiFetch<StoredTokens>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  register: (body: {
    email: string;
    password: string;
    name: string;
    phone?: string | null;
    lang: Lang;
  }) =>
    apiFetch<StoredTokens>("/auth/register", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  me: () => apiFetch<UserMe>("/me"),
  listUsers: () => apiFetch<AdminUserRow[]>("/admin/users"),
  createUser: (body: {
    email: string;
    password: string;
    name: string;
    role: Role;
    lang: Lang;
  }) =>
    apiFetch<{ id: number; role: Role }>("/admin/users", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  dashboard: (mode: AppMode = "live") =>
    apiFetch<DashboardData>(`/dashboard?mode=${mode}`),
  createSos: (body: {
    category: string;
    description: string;
    lat: number;
    lon: number;
    people: number;
    medical?: boolean;
    vulnerable?: boolean;
    isolated?: boolean;
  }) =>
    apiFetch<{ id: number; status: string; disclaimer: string }>("/sos", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  uploadSosPhoto: (sosId: number, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return apiFetch<{ id: number; sha256: string }>(`/sos/${sosId}/photo`, {
      method: "POST",
      body: fd,
    });
  },
  mySos: () => apiFetch<SosItem[]>("/sos/mine"),
  listSos: (mode: AppMode = "live") =>
    apiFetch<{ mode: AppMode; count: number; items: SosItem[] }>(`/sos?mode=${mode}`),
  cancelSos: (id: number) =>
    apiFetch<{ status: string }>(`/sos/${id}/cancel`, { method: "POST" }),
  orchestrateSos: (id: number) =>
    apiFetch<OrchestrateResponse>(`/sos/${id}/orchestrate`, { method: "POST" }),

  listInventory: (mode: AppMode = "live") =>
    apiFetch<InventoryItem[]>(`/inventory?mode=${mode}`),
  addInventory: (body: {
    facility: string;
    facility_type: string;
    category: string;
    name: string;
    unit: string;
    quantity: number;
    low_stock_at: number;
    lat: number;
    lon: number;
  }) =>
    apiFetch<InventoryItem>("/inventory", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  editInventory: (id: number, body: { name?: string; facility?: string; quantity?: number }) =>
    apiFetch<InventoryItem>(`/inventory/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteInventory: (id: number) =>
    apiFetch<{ deleted: boolean }>(`/inventory/${id}`, { method: "DELETE" }),
  adjustInventory: (id: number, delta: number, reason: string) =>
    apiFetch<InventoryItem>(`/inventory/${id}/quantity`, {
      method: "PATCH",
      body: JSON.stringify({ delta, reason }),
    }),
  inventoryHistory: (id: number) =>
    apiFetch<StockMove[]>(`/inventory/${id}/history`),
  verifyInventory: (id: number) =>
    apiFetch<InventoryItem>(`/inventory/${id}/verify`, { method: "POST" }),
  rejectInventory: (id: number) =>
    apiFetch<InventoryItem>(`/inventory/${id}/reject`, { method: "POST" }),

  listVehicles: (mode: AppMode = "live") =>
    apiFetch<VehicleItem[]>(`/vehicles?mode=${mode}`),
  addVehicle: (body: {
    plate: string;
    category: string;
    capacity: number;
    lat: number;
    lon: number;
  }) =>
    apiFetch<{ id: number }>("/vehicles", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  listClosures: (mode: AppMode = "live") =>
    apiFetch<ClosureItem[]>(`/closures?mode=${mode}`),
  addClosure: (body: { name: string; lat: number; lon: number; radius_km: number }) =>
    apiFetch<{ id: number }>("/closures", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  mapLayers: (mode: AppMode = "live") =>
    apiFetch<MapLayersResponse>(`/map/layers?mode=${mode}`),

  listAllocations: (mode: AppMode = "live") =>
    apiFetch<AllocationItem[]>(`/allocations?mode=${mode}`),
  approveAllocation: (id: number) =>
    apiFetch<AllocationItem>(`/allocations/${id}/approve`, { method: "POST" }),
  rejectAllocation: (id: number) =>
    apiFetch<AllocationItem>(`/allocations/${id}/reject`, { method: "POST" }),
  suggestDispatch: (id: number) =>
    apiFetch<DispatchSuggest>(`/allocations/${id}/suggest`),
  dispatchAllocation: (id: number, body?: { responder_id?: number; vehicle_id?: number }) =>
    apiFetch<{
      mission_id: number;
      status: string;
      vehicle: string;
      responder_id: number;
    }>(`/allocations/${id}/dispatch`, {
      method: "POST",
      body: body ? JSON.stringify(body) : undefined,
    }),

  listMissions: (mode: AppMode = "live") =>
    apiFetch<MissionItem[]>(`/missions?mode=${mode}`),
  transitionMission: (id: number, to: string, note?: string) =>
    apiFetch<MissionItem>(`/missions/${id}/transition`, {
      method: "POST",
      body: JSON.stringify({ to, note }),
    }),
  uploadEvidence: (missionId: number, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return apiFetch<{ id: number; sha256: string }>(`/missions/${missionId}/evidence`, {
      method: "POST",
      body: fd,
    });
  },
  verifyMission: (missionId: number, quantity_delivered: number, note?: string) =>
    apiFetch<{ status: string; recipient_confirmed: boolean; audit: string }>(
      `/missions/${missionId}/verify`,
      {
        method: "POST",
        body: JSON.stringify({ quantity_delivered, note }),
      }
    ),
  completeMission: (missionId: number) =>
    apiFetch<MissionItem>(`/missions/${missionId}/complete`, { method: "POST" }),

  guardianConsent: (mission_id: number, granted: boolean) =>
    apiFetch<{ tracking: boolean }>("/guardian/consent", {
      method: "POST",
      body: JSON.stringify({ mission_id, granted }),
    }),
  guardianLocation: (body: {
    mission_id: number;
    lat: number;
    lon: number;
    accuracy_m?: number;
    battery_pct?: number;
  }) =>
    apiFetch<{ ok: boolean }>("/guardian/location", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  guardianCheckin: (mission_id: number, status: "OK" | "HELP") =>
    apiFetch<{ recorded: string }>("/guardian/checkin", {
      method: "POST",
      body: JSON.stringify({ mission_id, status }),
    }),
  guardianSos: (mission_id: number) =>
    apiFetch<{ escalated_to: string }>("/guardian/sos", {
      method: "POST",
      body: JSON.stringify({ mission_id }),
    }),
  guardianScan: (checkin_minutes = 30, connectivity_minutes = 15) =>
    apiFetch<{ alerts: { mission_id: number; type: string }[] }>(
      `/guardian/scan?checkin_minutes=${checkin_minutes}&connectivity_minutes=${connectivity_minutes}`,
      { method: "POST" }
    ),

  notifications: () => apiFetch<NotificationItem[]>("/notifications"),
  markNotificationRead: (id: number) =>
    apiFetch<{ status: string }>(`/notifications/${id}/read`, { method: "POST" }),
  auditLog: (limit = 100) => apiFetch<AuditRow[]>(`/audit?limit=${limit}`),
  auditVerify: () =>
    apiFetch<{ valid: boolean; first_bad_record: number | null }>("/audit/verify"),
  agentTasks: () => apiFetch<import("./types").AgentTaskRow[]>("/agents/tasks"),
  missionMessages: (id: number) =>
    apiFetch<import("./types").MissionMessageRow[]>(`/missions/${id}/messages`),
  sendMissionMessage: (id: number, body: string) =>
    apiFetch<import("./types").MissionMessageRow>(`/missions/${id}/messages`, {
      method: "POST",
      body: JSON.stringify({ body }),
    }),
  listHazards: (mode: AppMode = "live") =>
    apiFetch<import("./types").HazardZoneItem[]>(`/hazards?mode=${mode}`),
  createHazard: (body: {
    name: string;
    kind: "flood" | "fire" | "landslide" | "blocked" | "other";
    polygon: [number, number][];
    note?: string;
  }) =>
    apiFetch<{ id: number; source: string }>("/hazards", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  weather: (lat = 17.385, lon = 78.4867) =>
    apiFetch<import("./types").WeatherInfo>(`/weather?lat=${lat}&lon=${lon}`),
  myProfile: () => apiFetch<import("./types").ResponderProfileInfo>("/responders/me/profile"),
  updateProfile: (body: { skills: string[]; org?: string | null }) =>
    apiFetch<import("./types").ResponderProfileInfo>("/responders/me/profile", {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  chatHistory: () => apiFetch<ChatMessageItem[]>("/chat/history"),
  clearChatHistory: () => apiFetch<{ cleared: boolean }>("/chat/history", { method: "DELETE" }),

  simStart: (body: {
    disaster: "flood" | "cyclone" | "earthquake" | "landslide";
    severity: number;
    n_requests: number;
    radius_km: number;
  }) =>
    apiFetch<{ label: string; sos_ids: number[]; before: DashboardData }>("/simulation/start", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  simStep: () =>
    apiFetch<{
      done: boolean;
      sos_id?: number;
      priority?: string;
      proposals?: number;
      remaining?: number;
    }>("/simulation/step", { method: "POST" }),
  simPause: () => apiFetch<{ state: string }>("/simulation/pause", { method: "POST" }),
  simResume: () => apiFetch<{ state: string }>("/simulation/resume", { method: "POST" }),
  simLog: () => apiFetch<{ state: string; log: SimLogEntry[] }>("/simulation/log"),
  simReset: () => apiFetch<{ state: string }>("/simulation/reset", { method: "POST" }),

  pollEvents: (since: number) =>
    apiFetch<
      { id: number; type: string; payload: Record<string, unknown>; audience: string; ts: string }[]
    >(`/events?since=${since}`),
};

export function plainRequestStatus(status: string): string {
  switch (status) {
    case "RECEIVED":
      return "Received";
    case "TRIAGED":
      return "Reviewed";
    case "ASSIGNED":
    case "IN_PROGRESS":
      return "On the way";
    case "RESOLVED":
      return "Done";
    case "CANCELLED":
      return "Cancelled";
    default:
      return status;
  }
}

export function plainTaskStatus(status: string): string {
  switch (status) {
    case "ASSIGNED":
      return "New task";
    case "ACCEPTED":
      return "Accepted";
    case "IN_TRANSIT":
      return "On the way";
    case "ARRIVED":
      return "Arrived";
    case "VERIFIED":
      return "Confirmed";
    case "COMPLETED":
      return "Done";
    case "CANCELLED":
      return "Cancelled";
    default:
      return status;
  }
}

export function priorityBadgeClass(label: string | null | undefined): string {
  switch (label) {
    case "CRITICAL":
      return "bg-rose-500/20 text-rose-300 border-rose-500/40";
    case "HIGH":
      return "bg-orange-500/20 text-orange-300 border-orange-500/40";
    case "MEDIUM":
      return "bg-amber-500/20 text-amber-300 border-amber-500/40";
    case "LOW":
      return "bg-slate-600/30 text-slate-300 border-slate-500/40";
    default:
      return "bg-slate-800 text-slate-400 border-slate-700";
  }
}

export function statusBadgeClass(status: string): string {
  if (["RESOLVED", "COMPLETED", "VERIFIED", "DELIVERED", "APPROVED"].includes(status)) {
    return "bg-emerald-500/15 text-emerald-300 border-emerald-500/35";
  }
  if (["IN_TRANSIT", "IN_PROGRESS", "ASSIGNED", "DISPATCHED", "ACCEPTED"].includes(status)) {
    return "bg-teal-500/15 text-teal-300 border-teal-500/35";
  }
  if (["PROPOSED", "TRIAGED", "ARRIVED", "RECEIVED"].includes(status)) {
    return "bg-amber-500/15 text-amber-300 border-amber-500/35";
  }
  if (["CANCELLED", "FAILED", "REJECTED"].includes(status)) {
    return "bg-rose-500/15 text-rose-300 border-rose-500/35";
  }
  return "bg-slate-800 text-slate-300 border-slate-700";
}

export function formatCategory(cat: string): string {
  return cat.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
