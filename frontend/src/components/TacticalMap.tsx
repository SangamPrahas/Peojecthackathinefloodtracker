import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import { Crosshair, Layers, LocateFixed, Navigation, ShieldAlert, X } from "lucide-react";

const GOOGLE_MAPS_KEY = (
  ((import.meta as { env?: Record<string, string> }).env?.VITE_GOOGLE_MAPS_API_KEY) || ""
).trim();
const GoogleMapPane = lazy(() =>
  import("./GoogleMapPane").then((mod) => ({ default: mod.GoogleMapPane }))
);
import type {
  ClosureItem,
  GuardianResponder,
  HazardZoneItem,
  InventoryItem,
  MissionItem,
  SosItem,
  VehicleItem,
} from "../types";
import { formatCategory } from "../api";
import { formatAge } from "../i18n";

type TileStyle = "streets" | "terrain" | "satellite";

const TILE_SOURCES: Record<
  TileStyle,
  { url: string; attribution: string; maxZoom: number; label: string }
> = {
  streets: {
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 19,
    label: "Streets",
  },
  terrain: {
    url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenStreetMap &copy; OpenTopoMap",
    maxZoom: 17,
    label: "Terrain",
  },
  satellite: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "&copy; Esri World Imagery",
    maxZoom: 18,
    label: "Satellite",
  },
};

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

interface TacticalMapProps {
  sosItems?: SosItem[];
  inventoryItems?: InventoryItem[];
  vehicles?: VehicleItem[];
  closures?: ClosureItem[];
  hazards?: HazardZoneItem[];
  responders?: GuardianResponder[];
  missions?: MissionItem[];
  selectedSosId?: number | null;
  onSelectSos?: (sos: SosItem) => void;
  pickLocation?: { lat: number; lon: number } | null;
  onPickLocation?: (lat: number, lon: number) => void;
  center?: [number, number];
  zoom?: number;
  heightClass?: string;
  showControls?: boolean;
  showLayerToggles?: boolean;
  showLegend?: boolean;
  showTargetAlerts?: boolean;
  liveTickText?: string;
}

function sosColor(s: SosItem): string {
  if (s.status === "RESOLVED") return "#10b981";
  if (s.status === "CANCELLED") return "#64748b";
  switch (s.priority_label) {
    case "CRITICAL":
      return "#f43f5e";
    case "HIGH":
      return "#f97316";
    case "MEDIUM":
      return "#f59e0b";
    default:
      return "#38bdf8";
  }
}

export const TacticalMap = memo(function TacticalMap({
  sosItems = [],
  inventoryItems = [],
  vehicles = [],
  closures = [],
  hazards = [],
  responders = [],
  missions = [],
  selectedSosId = null,
  onSelectSos,
  pickLocation = null,
  onPickLocation,
  center = [17.45, 79.35],
  zoom = 8,
  heightClass = "h-[430px]",
  showControls = true,
  showLayerToggles = false,
  showLegend = true,
  showTargetAlerts,
  liveTickText,
}: TacticalMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const layersRef = useRef<L.LayerGroup | null>(null);
  const layerSigRef = useRef<string>("");
  const onPickRef = useRef(onPickLocation);
  const onSelectSosRef = useRef(onSelectSos);

  const [tileStyle, setTileStyle] = useState<TileStyle>("streets");
  const [mapEngine, setMapEngine] = useState<"osm" | "google">("osm");
  const [showTraffic, setShowTraffic] = useState(false);
  const [googleNotice, setGoogleNotice] = useState<string | null>(null);
  const [focusTrigger, setFocusTrigger] = useState<{
    lat: number;
    lon: number;
    zoom?: number;
    seq: number;
  } | null>(null);
  const [focusedSosId, setFocusedSosId] = useState<number | null>(selectedSosId);
  const [urgentOnly, setUrgentOnly] = useState(false);
  const [layers, setLayers] = useState({
    sos: true,
    facilities: true,
    hazards: true,
    responders: true,
    routes: true,
    vehicles: true,
  });
  const [search, setSearch] = useState("");

  onPickRef.current = onPickLocation;
  onSelectSosRef.current = onSelectSos;

  useEffect(() => {
    if (selectedSosId != null) setFocusedSosId(selectedSosId);
  }, [selectedSosId]);

  const urgentTargets = useMemo(() => {
    return sosItems
      .filter((s) => s.status !== "RESOLVED" && s.status !== "CANCELLED")
      .sort((a, b) => {
        const rank = (x: SosItem) =>
          x.priority_label === "CRITICAL"
            ? 4
            : x.priority_label === "HIGH"
            ? 3
            : x.medical || x.isolated
            ? 2
            : 1;
        return rank(b) - rank(a) || (b.priority_score ?? 0) - (a.priority_score ?? 0) || b.id - a.id;
      });
  }, [sosItems]);

  const activeTargetId = focusedSosId ?? selectedSosId;
  const activeTarget = useMemo(
    () => sosItems.find((s) => s.id === activeTargetId) ?? null,
    [sosItems, activeTargetId]
  );

  const nearestDepotToTarget = useMemo(() => {
    if (!activeTarget) return null;
    const verified = inventoryItems.filter((i) => i.verified && i.available > 0);
    if (verified.length === 0) return null;
    let best = verified[0];
    let bestKm = haversineKm(activeTarget.lat, activeTarget.lon, best.lat, best.lon);
    for (const inv of verified.slice(1)) {
      const km = haversineKm(activeTarget.lat, activeTarget.lon, inv.lat, inv.lon);
      if (km < bestKm) {
        best = inv;
        bestKm = km;
      }
    }
    return { inv: best, km: Number(bestKm.toFixed(1)) };
  }, [activeTarget, inventoryItems]);

  // Initialize Leaflet once (smooth live updates never recreate map or reset zoom)
  useEffect(() => {
    if (mapEngine !== "osm" || !containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      center,
      zoom,
      zoomControl: true,
    });
    const cfg = TILE_SOURCES[tileStyle];
    const tl = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
    }).addTo(map);
    const group = L.layerGroup().addTo(map);
    map.on("click", (e: L.LeafletMouseEvent) => {
      if (onPickRef.current) {
        onPickRef.current(
          Number(e.latlng.lat.toFixed(5)),
          Number(e.latlng.lng.toFixed(5))
        );
      }
    });
    mapRef.current = map;
    tileRef.current = tl;
    layersRef.current = group;

    return () => {
      map.remove();
      mapRef.current = null;
      tileRef.current = null;
      layersRef.current = null;
      layerSigRef.current = "";
    };
  }, [mapEngine]);

  // Swap tile layer seamlessly when user changes Streets / Terrain / Satellite
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tileRef.current) {
      map.removeLayer(tileRef.current);
    }
    const cfg = TILE_SOURCES[tileStyle];
    tileRef.current = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
    }).addTo(map);
  }, [tileStyle]);

  // Redraw vector layers ONLY when underlying geometry/filters actually changed
  useEffect(() => {
    const map = mapRef.current;
    const group = layersRef.current;
    if (!map || !group) return;
    const sig = JSON.stringify({
      s: sosItems.map((x) => [x.id, x.status, x.priority_label, x.lat, x.lon, x.updated_at]),
      i: inventoryItems.map((x) => [x.id, x.available, x.verified, x.lat, x.lon]),
      v: vehicles.map((x) => [x.id, x.available, x.lat, x.lon]),
      c: closures.map((x) => [x.id, x.lat, x.lon, x.radius_km]),
      h: hazards.map((x) => [x.id, x.name, x.polygon?.length ?? 0]),
      r: responders.map((x) => [x.mission_id, x.freshness, x.location?.lat, x.location?.lon, x.location?.age_s]),
      m: missions.map((x) => [x.id, x.status, x.route?.polyline?.length ?? 0]),
      a: activeTargetId,
      p: pickLocation,
      l: layers,
      q: search,
      u: urgentOnly,
      e: mapEngine,
    });
    if (sig === layerSigRef.current) return;
    layerSigRef.current = sig;
    group.clearLayers();
    const q = search.trim().toLowerCase();

    // Operator-drawn hazard polygons (manual)
    if (layers.hazards) {
      for (const hz of hazards) {
        if (hz.polygon && hz.polygon.length >= 3) {
          L.polygon(hz.polygon, {
            color: "#f97316",
            weight: 2,
            dashArray: "6 4",
            fillColor: "#ea580c",
            fillOpacity: 0.2,
          })
            .bindPopup(
              `<div class="text-xs"><strong>Hazard Zone: ${hz.name}</strong> (${hz.kind})<br/>Source: <b>${hz.source}</b> · ${formatAge(hz.last_updated)}<br/>${hz.note ?? ""}</div>`
            )
            .addTo(group);
        }
      }

      // Road Closures
      for (const c of closures) {
        L.circle([c.lat, c.lon], {
          radius: c.radius_km * 1000,
          color: "#ef4444",
          weight: 2,
          dashArray: "5 5",
          fillColor: "#ef4444",
          fillOpacity: 0.16,
        })
          .bindPopup(
            `<div class="text-xs"><strong>Closure: ${c.name}</strong><br/>Radius: ${c.radius_km} km<br/>Source: ${c.source ?? (c.verified ? "verified" : "user-reported")} · ${formatAge(c.last_updated)}</div>`
          )
          .addTo(group);
      }
    }

    // Target-to-nearest-depot link line when a target is focused
    if (activeTarget && nearestDepotToTarget) {
      L.polyline(
        [
          [activeTarget.lat, activeTarget.lon],
          [nearestDepotToTarget.inv.lat, nearestDepotToTarget.inv.lon],
        ],
        {
          color: "#2563eb",
          weight: 2.5,
          dashArray: "5 6",
          opacity: 0.85,
        }
      )
        .bindPopup(
          `<div class="text-xs"><strong>Target Supply Link</strong><br/>Req #${activeTarget.id} → ${nearestDepotToTarget.inv.facility}<br/>Direct distance: <b>${nearestDepotToTarget.km} km</b></div>`
        )
        .addTo(group);
    }

    // Mission routes (labeled NOT verified safe)
    if (layers.routes) {
      for (const mi of missions) {
        const poly = mi.route?.polyline;
        if (poly && poly.length >= 2) {
          const hit = (mi.route?.closures_intersected?.length ?? 0) > 0;
          L.polyline(poly, {
            color: hit ? "#fb7185" : "#0284c7",
            weight: 3.5,
            dashArray: "7 6",
            opacity: 0.9,
          })
            .bindPopup(
              `<div class="text-xs"><strong>Mission #${mi.id} (${mi.status})</strong><br/>${mi.distance_km ?? "?"} km · ETA ${mi.eta_min ?? "?"} min<br/><span style="color:#d97706">Estimated route — NOT verified safe</span></div>`
            )
            .addTo(group);
        }
      }
    }

    // Inventory depots / hospitals / shelters
    if (layers.facilities) {
      for (const inv of inventoryItems) {
        if (q && !(inv.facility + inv.name + inv.facility_type).toLowerCase().includes(q)) continue;
        const isMed = inv.facility_type === "hospital" || inv.facility_type === "medical_supply";
        const isShelter = inv.facility_type === "shelter";
        const fill = !inv.verified
          ? "#64748b"
          : isMed
          ? "#ec4899"
          : isShelter
          ? "#a855f7"
          : "#10b981";
        L.circleMarker([inv.lat, inv.lon], {
          radius: 7.5,
          color: "#ffffff",
          weight: 2,
          fillColor: fill,
          fillOpacity: 0.95,
        })
          .bindPopup(
            `<div class="text-xs"><strong>${inv.facility}</strong> [${inv.facility_type}]<br/>${inv.name}: <b>${inv.available}</b> ${inv.unit} avail<br/>Source: ${inv.source ?? (inv.verified ? "verified" : "unverified")} · ${formatAge(inv.last_updated)}</div>`
          )
          .addTo(group);
      }
    }

    // Vehicles
    if (layers.vehicles) {
      for (const v of vehicles) {
        if (q && !v.plate.toLowerCase().includes(q)) continue;
        L.circleMarker([v.lat, v.lon], {
          radius: 5.5,
          color: "#ffffff",
          weight: 1.5,
          fillColor: v.available ? "#2563eb" : "#64748b",
          fillOpacity: 0.95,
        })
          .bindPopup(
            `<div class="text-xs"><strong>Vehicle ${v.plate}</strong> (${v.category})<br/>Cap: ${v.capacity} · ${v.available ? "Available" : "Assigned"}<br/>Source: ${v.source ?? "verified"}</div>`
          )
          .addTo(group);
      }
    }

    // SOS markers with sector rings + animated target beacon for focused/critical emergencies
    if (layers.sos) {
      for (const s of sosItems) {
        if (
          urgentOnly &&
          (s.status === "RESOLVED" ||
            s.status === "CANCELLED" ||
            !["CRITICAL", "HIGH"].includes(s.priority_label ?? ""))
        ) {
          continue;
        }
        if (q && !(s.category + s.description + String(s.id)).toLowerCase().includes(q)) continue;
        const col = sosColor(s);
        const isSel = activeTargetId === s.id;
        if (s.status !== "CANCELLED") {
          L.circle([s.lat, s.lon], {
            radius: isSel ? 600 : s.priority_label === "CRITICAL" ? 1600 : 950,
            color: col,
            weight: isSel ? 2.5 : 1.5,
            fillColor: col,
            fillOpacity: isSel ? 0.14 : 0.11,
          }).addTo(group);
        }
        if (isSel || (s.priority_label === "CRITICAL" && s.status !== "RESOLVED" && s.status !== "CANCELLED")) {
          L.marker([s.lat, s.lon], {
            interactive: false,
            icon: L.divIcon({
              className: "",
              html: `<div class="rm-target-beacon"></div>`,
              iconSize: [34, 34],
              iconAnchor: [17, 17],
            }),
          }).addTo(group);
        }
        const m = L.circleMarker([s.lat, s.lon], {
          radius: isSel ? 11 : 7.5,
          color: "#ffffff",
          weight: isSel ? 3 : 2,
          fillColor: col,
          fillOpacity: 0.96,
        }).bindPopup(
          `<div class="text-xs space-y-0.5">
            <strong>TARGET #${s.id} · ${formatCategory(s.category)}</strong><br/>
            Priority: <b>${s.priority_label ?? "UNTRIAGED"}</b> (${s.priority_score ?? "-"})<br/>
            People: ${s.people}${s.medical ? " · <b>Medical</b>" : ""}${s.isolated ? " · <b>Isolated</b>" : ""}<br/>
            Status: ${s.status} · ${formatAge(s.last_updated || s.created_at)}<br/>
            <span style="color:#64748b">${s.description.slice(0, 100)}</span>
          </div>`
        );
        m.on("click", () => {
          setFocusedSosId(s.id);
          if (onSelectSosRef.current) onSelectSosRef.current(s);
        });
        m.addTo(group);
      }
    }

    // Active Responders
    if (layers.responders) {
      for (const r of responders) {
        if (!r.location) continue;
        const col =
          r.freshness === "LIVE"
            ? "#06b6d4"
            : r.freshness === "SIMULATED"
            ? "#a78bfa"
            : "#f59e0b";
        const mins = Math.floor(r.location.age_s / 60);
        const ageText = mins <= 0 ? `updated ${r.location.age_s}s ago` : `updated ${mins} min ago`;
        L.circleMarker([r.location.lat, r.location.lon], {
          radius: 8,
          color: "#ffffff",
          weight: 2,
          fillColor: col,
          fillOpacity: 1,
        })
          .bindPopup(
            `<div class="text-xs"><strong>Delivery #${r.mission_id}</strong><br/>Status: <b>${r.freshness}</b> (${ageText})<br/>Accuracy: ±${r.location.accuracy_m ?? "?"}m · Battery: ${r.location.battery_pct ?? "?"}%</div>`
          )
          .addTo(group);
      }
    }

    // Picked coordinate pin
    if (pickLocation) {
      L.circleMarker([pickLocation.lat, pickLocation.lon], {
        radius: 9,
        color: "#ffffff",
        weight: 2.5,
        fillColor: "#2563eb",
        fillOpacity: 0.95,
      })
        .bindPopup(
          `<div class="text-xs">Selected Pin<br/>${pickLocation.lat.toFixed(4)}, ${pickLocation.lon.toFixed(4)}</div>`
        )
        .addTo(group);
    }
  }, [
    sosItems,
    inventoryItems,
    vehicles,
    closures,
    hazards,
    responders,
    missions,
    activeTargetId,
    nearestDepotToTarget,
    pickLocation,
    layers,
    search,
    urgentOnly,
    mapEngine,
  ]);

  const focusTarget = (s: SosItem) => {
    setFocusedSosId(s.id);
    setFocusTrigger((prev) => ({ lat: s.lat, lon: s.lon, seq: (prev?.seq ?? 0) + 1 }));
    mapRef.current?.flyTo([s.lat, s.lon], 13, { duration: 0.25 });
  };

  const fitAll = () => {
    const map = mapRef.current;
    if (!map) return;
    const pts: [number, number][] = [
      ...sosItems.map((s): [number, number] => [s.lat, s.lon]),
      ...inventoryItems.map((i): [number, number] => [i.lat, i.lon]),
      ...closures.map((c): [number, number] => [c.lat, c.lon]),
      ...responders
        .filter((r) => r.location)
        .map((r): [number, number] => [r.location!.lat, r.location!.lon]),
    ];
    if (pickLocation) pts.push([pickLocation.lat, pickLocation.lon]);
    if (pts.length >= 2) {
      map.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 13 });
    } else if (pts.length === 1) {
      map.setView(pts[0], 12);
    }
  };

  const renderTargetAlerts = showTargetAlerts ?? showControls;

  return (
    <div
      data-map-style={tileStyle}
      className="relative rounded-xl overflow-hidden border border-slate-800 bg-slate-950"
    >
      {/* Layer Toggles & Search Bar */}
      {showLayerToggles && (
        <div className="px-3 py-2 bg-slate-900/95 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ["sos", "SOS"],
                ["facilities", "Depots/Hosp/Shelters"],
                ["hazards", "Hazards/Closures"],
                ["responders", "Responders"],
                ["routes", "Routes"],
                ["vehicles", "Fleet"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setLayers((prev) => ({ ...prev, [k]: !prev[k] }))}
                className={`px-2 py-0.5 rounded-md border transition cursor-pointer ${
                  layers[k]
                    ? "bg-cyan-500/20 border-cyan-500/50 text-cyan-200"
                    : "bg-slate-950 border-slate-800 text-slate-500"
                }`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setUrgentOnly((v) => !v)}
              className={`px-2 py-0.5 rounded-md border transition cursor-pointer ${
                urgentOnly
                  ? "bg-rose-500/20 border-rose-500/50 text-rose-200 font-semibold"
                  : "bg-slate-950 border-slate-800 text-slate-400"
              }`}
            >
              Urgent Targets Only
            </button>
          </div>
          <div className="flex items-center gap-2">
            {liveTickText && (
              <span className="font-mono text-[10px] text-emerald-300">{liveTickText}</span>
            )}
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search map..."
              className="w-40 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200"
            />
          </div>
        </div>
      )}

      {/* Specific Emergency Target Alerts Strip */}
      {renderTargetAlerts && urgentTargets.length > 0 && (
        <div className="px-3 py-2 bg-slate-900 border-b border-slate-800 flex items-center gap-2 overflow-x-auto text-[11px]">
          <span className="inline-flex items-center gap-1 font-semibold text-rose-300 shrink-0">
            <ShieldAlert className="w-3.5 h-3.5" />
            Target Alerts ({urgentTargets.length}):
          </span>
          {urgentTargets.slice(0, 6).map((s) => {
            const focused = activeTargetId === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => focusTarget(s)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border shrink-0 cursor-pointer transition ${
                  focused
                    ? "bg-rose-500/20 border-rose-500 text-rose-200 font-semibold"
                    : "bg-slate-950 border-slate-700 text-slate-300 hover:border-teal-500/50"
                }`}
              >
                <Crosshair className="w-3 h-3" />
                <span>
                  {s.priority_label ?? "ALERT"} · #{s.id} {formatCategory(s.category)} ({s.people}p)
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Focused Target Detail Action Bar */}
      {activeTarget && (
        <div className="px-3 py-2 bg-slate-950 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1 font-mono font-semibold text-rose-300">
              <LocateFixed className="w-3.5 h-3.5" /> Target #{activeTarget.id}
            </span>
            <span className="text-white font-medium truncate">
              {formatCategory(activeTarget.category)} ({activeTarget.people} people)
            </span>
            {nearestDepotToTarget && (
              <span className="text-[11px] text-emerald-300">
                Nearest depot: {nearestDepotToTarget.inv.facility} ({nearestDepotToTarget.km} km)
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onSelectSos && (
              <button
                type="button"
                onClick={() => onSelectSos(activeTarget)}
                className="px-2.5 py-1 rounded-md bg-teal-500 text-white text-[11px] font-semibold cursor-pointer"
              >
                Open Request #{activeTarget.id}
              </button>
            )}
            <button
              type="button"
              onClick={() => setFocusedSosId(null)}
              aria-label="Clear target focus"
              className="p-1 rounded border border-slate-700 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {googleNotice && (
        <div className="px-3 py-1.5 bg-amber-500/15 border-b border-amber-500/30 text-[11px] text-amber-200 flex items-center justify-between gap-2">
          <span>{googleNotice}</span>
          <button
            type="button"
            onClick={() => setGoogleNotice(null)}
            className="text-amber-300 hover:underline cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="relative">

        {mapEngine === "google" && GOOGLE_MAPS_KEY ? (
          <Suspense
            fallback={
              <div className={`w-full ${heightClass} flex items-center justify-center text-xs text-slate-400`}>
                Loading Google HD map...
              </div>
            }
          >
            <GoogleMapPane
              center={center}
              zoom={zoom}
              heightClass={heightClass}
              mapType={tileStyle}
              showTraffic={showTraffic}
              sosItems={sosItems}
              inventoryItems={inventoryItems}
              vehicles={vehicles}
              closures={closures}
              hazards={hazards}
              responders={responders}
              missions={missions}
              activeTargetId={activeTargetId}
              pickLocation={pickLocation}
              onPickLocation={onPickLocation}
              onSelectSos={onSelectSos}
              focusTrigger={focusTrigger}
              onAuthError={(msg) => {
                setMapEngine("osm");
                setGoogleNotice(msg);
              }}
            />
          </Suspense>
        ) : (
          <div ref={containerRef} className={`w-full ${heightClass}`} />
        )}

        {/* Map Controls: Engine + Region Presets + Map Style Switcher */}
        {showControls && (
          <div className="absolute top-3 right-3 left-14 z-[400] flex flex-wrap items-center justify-end gap-1.5 pointer-events-none">
            {GOOGLE_MAPS_KEY && (
              <div className="inline-flex rounded-md border border-slate-700 bg-slate-900/90 backdrop-blur overflow-hidden pointer-events-auto">
                <button
                  type="button"
                  onClick={() => {
                    setGoogleNotice(null);
                    setMapEngine((m) => (m === "google" ? "osm" : "google"));
                  }}
                  className={`px-2 py-1 text-[11px] font-medium cursor-pointer inline-flex items-center gap-1 ${
                    mapEngine === "google"
                      ? "bg-teal-500 text-white"
                      : "text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  <Navigation className="w-3 h-3" />
                  Google HD
                </button>
                {mapEngine === "google" && (
                  <button
                    type="button"
                    onClick={() => setShowTraffic((t) => !t)}
                    className={`px-2 py-1 text-[11px] font-medium cursor-pointer border-l border-slate-700 ${
                      showTraffic ? "bg-amber-500 text-white" : "text-slate-300 hover:bg-slate-800"
                    }`}
                  >
                    Traffic
                  </button>
                )}
              </div>
            )}
            <div className="inline-flex rounded-md border border-slate-700 bg-slate-900/90 backdrop-blur overflow-hidden pointer-events-auto">
              {(["streets", "terrain", "satellite"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setTileStyle(st)}
                  className={`px-2 py-1 text-[11px] font-medium cursor-pointer inline-flex items-center gap-1 ${
                    tileStyle === st
                      ? "bg-teal-500 text-white"
                      : "text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  {st === "streets" && <Layers className="w-3 h-3" />}
                  {TILE_SOURCES[st].label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => {
                mapRef.current?.setView([17.385, 78.4867], 11);
                setFocusTrigger((p) => ({
                  lat: 17.385,
                  lon: 78.4867,
                  zoom: 11,
                  seq: (p?.seq ?? 0) + 1,
                }));
              }}
              className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-slate-700 backdrop-blur cursor-pointer pointer-events-auto"
            >
              Hyderabad
            </button>
            <button
              type="button"
              onClick={() => {
                mapRef.current?.setView([17.668, 80.893], 10);
                setFocusTrigger((p) => ({
                  lat: 17.668,
                  lon: 80.893,
                  zoom: 10,
                  seq: (p?.seq ?? 0) + 1,
                }));
              }}
              className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-slate-700 backdrop-blur cursor-pointer pointer-events-auto"
            >
              Bhadrachalam
            </button>
            <button
              type="button"
              onClick={fitAll}
              className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-cyan-950/90 hover:bg-cyan-900 text-cyan-200 border border-cyan-700/60 backdrop-blur cursor-pointer pointer-events-auto"
            >
              Fit Active
            </button>
          </div>
        )}
      </div>

      {showLegend && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-900/90 border-t border-slate-800 text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500" /> Critical
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-orange-500" /> High
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" /> Supply
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-cyan-400" /> Delivery / Route
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full border border-orange-400 bg-orange-500/30" /> Closure
            </span>
          </div>
          {liveTickText && <span className="font-mono text-[10px] text-emerald-300">{liveTickText}</span>}
        </div>
      )}
    </div>
  );
});
