export type Role = "user" | "admin";
export type Lang = "en" | "hi" | "te";
export type AppMode = "live" | "simulation";

export interface UserMe {
  id: number;
  name: string;
  email?: string;
  role: Role;
  lang: Lang;
  org?: string | null;
}

export interface AdminUserRow {
  id: number;
  email: string;
  name: string;
  role: Role;
  org: string | null;
  lang: Lang;
  available: boolean;
  active: boolean;
  is_simulated: boolean;
}

export interface MissionSummary {
  mission_id: number;
  status: string;
  category: string;
  quantity: number;
  unit: string;
  eta_min: number | null;
  distance_km: number | null;
}

export interface SosItem {
  id: number;
  user_id: number | null;
  category: string;
  description: string;
  lat: number;
  lon: number;
  people: number;
  medical: boolean;
  vulnerable: boolean;
  isolated: boolean;
  alternative_support: boolean;
  status: string;
  priority_score: number | null;
  priority_label: string | null;
  triage: Record<string, unknown> | null;
  is_simulated: boolean;
  created_at: string;
  updated_at?: string;
  source?: string;
  last_updated?: string;
  missions?: MissionSummary[];
}

export interface AgentResult {
  agent_id: string;
  task_id: string;
  status: "SUCCESS" | "FAILED";
  input_summary: string;
  output: Record<string, unknown>;
  confidence: number;
  evidence: string[];
  warnings: string[];
  requires_human_approval: boolean;
  fallback: boolean;
  created_at: string;
}

export interface OrchestrateResponse {
  status: string;
  priority: string | null;
  score: number | null;
  allocation_ids: number[];
  agents: AgentResult[];
  summary: {
    text: string;
    ai_generated: boolean;
    fallback: boolean;
  };
  note: string;
}

export interface InventoryItem {
  id: number;
  owner_id: number | null;
  facility: string;
  facility_type: string;
  org: string | null;
  category: string;
  name: string;
  unit: string;
  quantity: number;
  reserved: number;
  available: number;
  low_stock_at: number;
  expiry: string | null;
  lat: number;
  lon: number;
  verified: boolean;
  is_simulated: boolean;
  source?: string;
  last_updated?: string;
}

export interface StockMove {
  delta: number;
  reason: string;
  at: string;
}

export interface AllocationItem {
  id: number;
  sos_id: number;
  inventory_id: number;
  category: string;
  quantity: number;
  demand: number;
  status: string;
  explanation: Record<string, unknown> | null;
  approved_by: number | null;
  sos?: {
    id: number;
    category: string;
    people: number;
    priority_label: string | null;
    lat: number;
    lon: number;
    is_simulated: boolean;
  } | null;
  inventory?: {
    id: number;
    facility: string;
    name: string;
    unit: string;
    available: number;
    lat: number;
    lon: number;
  } | null;
}

export interface DispatchSuggest {
  suggested_vehicle_id: number | null;
  suggested_responder_id: number | null;
  warnings: string[];
  vehicles: { id: number; plate: string; category: string; capacity: number }[];
  users: { id: number; name: string; email: string }[];
}

export interface VehicleItem {
  id: number;
  plate: string;
  category: string;
  capacity: number;
  lat: number;
  lon: number;
  available: boolean;
  is_simulated: boolean;
  source?: string;
}

export interface ClosureItem {
  id: number;
  name: string;
  lat: number;
  lon: number;
  radius_km: number;
  verified: boolean;
  is_simulated: boolean;
  source?: string;
  last_updated?: string;
}

export interface HazardZoneItem {
  id: number;
  name: string;
  kind: string;
  polygon: [number, number][];
  note: string | null;
  source: string;
  last_updated: string;
}

export interface MissionRoute {
  provider?: string;
  distance_km?: number;
  eta_min?: number;
  polyline?: [number, number][];
  closures_intersected?: number[];
  verified_safe?: boolean;
}

export interface EvidenceMeta {
  id: number;
  content_type: string;
  sha256: string;
  created_at: string;
}

export interface MissionItem {
  id: number;
  allocation_id: number;
  vehicle_id: number;
  responder_id: number;
  status: string;
  route: MissionRoute | null;
  eta_min: number | null;
  distance_km: number | null;
  category?: string | null;
  quantity?: number | null;
  unit?: string | null;
  vehicle_plate?: string | null;
  vehicle_category?: string | null;
  responder_name?: string | null;
  is_simulated?: boolean;
  pickup?: { facility: string; lat: number; lon: number } | null;
  sos?: {
    id: number;
    category: string;
    description: string;
    lat: number;
    lon: number;
    people: number;
    priority_label: string | null;
  } | null;
  evidence?: EvidenceMeta[];
}

export interface GuardianResponder {
  user_id: number;
  mission_id: number;
  freshness: "LIVE" | "STALE" | "SIMULATED" | "UNKNOWN";
  source?: string;
  last_updated?: string;
  location: {
    lat: number;
    lon: number;
    accuracy_m: number | null;
    age_s: number;
    battery_pct: number | null;
  } | null;
}

export interface MapLayersResponse {
  mode: AppMode;
  sos: SosItem[];
  inventory: InventoryItem[];
  vehicles: VehicleItem[];
  closures: ClosureItem[];
  hazards: HazardZoneItem[];
  responders: GuardianResponder[];
}

export interface DashboardData {
  mode: AppMode;
  data_source: string;
  sos_total: number;
  sos_open: number;
  sos_critical: number;
  sos_resolved: number;
  affected_people_open: number;
  available_stock: Record<string, number>;
  pending_allocations: number;
  shortage_units: number;
  active_missions: number;
  completed_deliveries: number;
  active_responders: number;
  agent_tasks: number;
}

export interface NotificationItem {
  id: number;
  kind: string;
  body: string;
  lang: Lang;
  status: string;
  at: string;
}

export interface AuditRow {
  id: number;
  action: string;
  entity: string;
  entity_id: number | null;
  actor: number | null;
  hash: string;
}

export interface AgentTaskRow {
  task_id: string;
  agent: string;
  status: string;
  confidence: number | null;
  warnings: string[];
  requires_approval: boolean;
  attempts: number;
  duration_ms: number | null;
  error: string | null;
  input: string | null;
}

export interface SimLogEntry {
  at: string;
  msg: string;
}

export interface ChatMessageItem {
  id: number;
  role: "user" | "assistant";
  content: string;
  tools_used: string[];
  basic_mode: boolean;
}

export interface MissionMessageRow {
  id: number;
  mission_id: number;
  user_id: number;
  sender_name: string;
  sender_role: Role;
  body: string;
  created_at: string;
}

export interface WeatherInfo {
  provider: string | null;
  status: string;
  summary: {
    condition?: string;
    temp_c?: number;
    wind_mps?: number;
    rain_1h_mm?: number;
  } | null;
  observed_at?: string | null;
  retrieved_at?: string;
  note?: string;
}

export interface ResponderProfileInfo {
  user_id: number;
  name?: string;
  role?: Role;
  skills: string[];
  org: string | null;
  verified: boolean;
}
