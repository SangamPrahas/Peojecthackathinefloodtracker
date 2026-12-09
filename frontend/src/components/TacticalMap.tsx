import { useEffect, useRef, useState } from "react";
import L from "leaflet";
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

export function TacticalMap({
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
}: TacticalMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layersRef = useRef<L.LayerGroup | null>(null);
  const onPickRef = useRef(onPickLocation);
  const onSelectSosRef = useRef(onSelectSos);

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
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      center,
      zoom,
      zoomControl: true,
    });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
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
    layersRef.current = group;

    return () => {
      map.remove();
      mapRef.current = null;
      layersRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const group = layersRef.current;
    if (!map || !group) return;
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
            fillOpacity: 0.18,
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
          weight: 1.5,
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

    // Mission routes (always labeled NOT verified safe)
    if (layers.routes) {
      for (const mi of missions) {
        const poly = mi.route?.polyline;
        if (poly && poly.length >= 2) {
          const hit = (mi.route?.closures_intersected?.length ?? 0) > 0;
          L.polyline(poly, {
            color: hit ? "#fb7185" : "#22d3ee",
            weight: 3,
            dashArray: "7 6",
            opacity: 0.85,
          })
            .bindPopup(
              `<div class="text-xs"><strong>Mission #${mi.id} (${mi.status})</strong><br/>${mi.distance_km ?? "?"} km · ETA ${mi.eta_min ?? "?"} min<br/><span style="color:#fbbf24">Estimated route — NOT verified safe</span></div>`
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
          radius: 7,
          color: "#0f172a",
          weight: 2,
          fillColor: fill,
          fillOpacity: 0.92,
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
          radius: 5,
          color: "#0f172a",
          weight: 1.5,
          fillColor: v.available ? "#38bdf8" : "#64748b",
          fillOpacity: 0.9,
        })
          .bindPopup(
            `<div class="text-xs"><strong>Vehicle ${v.plate}</strong> (${v.category})<br/>Cap: ${v.capacity} · ${v.available ? "Available" : "Assigned"}<br/>Source: ${v.source ?? "verified"}</div>`
          )
          .addTo(group);
      }
    }

    // SOS markers with sector rings
    if (layers.sos) {
      for (const s of sosItems) {
        if (q && !(s.category + s.description + String(s.id)).toLowerCase().includes(q)) continue;
        const col = sosColor(s);
        const isSel = selectedSosId === s.id;
        if (s.status !== "CANCELLED") {
          L.circle([s.lat, s.lon], {
            radius: s.priority_label === "CRITICAL" ? 1800 : 1200,
            color: col,
            weight: 1.5,
            fillColor: col,
            fillOpacity: 0.14,
          }).addTo(group);
        }
        const m = L.circleMarker([s.lat, s.lon], {
          radius: isSel ? 11 : 7,
          color: isSel ? "#ffffff" : "#0f172a",
          weight: isSel ? 3 : 2,
          fillColor: col,
          fillOpacity: 0.95,
        }).bindPopup(
          `<div class="text-xs"><strong>SOS #${s.id} · ${formatCategory(s.category)}</strong><br/>Priority: <b>${s.priority_label ?? "UNTRIAGED"}</b> (${s.priority_score ?? "-"})<br/>People: ${s.people} · Status: ${s.status}<br/>Source: ${s.source ?? (s.is_simulated ? "simulated" : "user-reported")} · ${formatAge(s.last_updated || s.created_at)}<br/><span style="color:#94a3b8">${s.description.slice(0, 90)}</span></div>`
        );
        m.on("click", () => {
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
            ? "#22d3ee"
            : r.freshness === "SIMULATED"
            ? "#a78bfa"
            : "#f59e0b";
        const mins = Math.floor(r.location.age_s / 60);
        const ageText = mins <= 0 ? "updated just now" : `updated ${mins} min ago`;
        L.circleMarker([r.location.lat, r.location.lon], {
          radius: 8,
          color: "#ecfeff",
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
        fillColor: "#06b6d4",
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
    selectedSosId,
    pickLocation,
    layers,
    search,
  ]);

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

  return (
    <div className="relative rounded-xl overflow-hidden border border-slate-800 bg-slate-950">
      {showLayerToggles && (
        <div className="px-3 py-2 bg-slate-900/95 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap gap-1.5">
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
          </div>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search map..."
            className="w-40 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200"
          />
        </div>
      )}

      <div className="relative">
        <div ref={containerRef} className={`w-full ${heightClass}`} />
        {showControls && (
          <div className="absolute top-3 right-3 z-[400] flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => mapRef.current?.setView([17.385, 78.4867], 11)}
              className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-slate-700 backdrop-blur cursor-pointer"
            >
              Hyderabad
            </button>
            <button
              type="button"
              onClick={() => mapRef.current?.setView([17.668, 80.893], 10)}
              className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-slate-700 backdrop-blur cursor-pointer"
            >
              Bhadrachalam
            </button>
            <button
              type="button"
              onClick={fitAll}
              className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-cyan-950/90 hover:bg-cyan-900 text-cyan-200 border border-cyan-700/60 backdrop-blur cursor-pointer"
            >
              Fit Active
            </button>
          </div>
        )}
      </div>

      {showLegend && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 bg-slate-900/90 border-t border-slate-800 text-[11px] text-slate-400">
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
      )}
    </div>
  );
}
