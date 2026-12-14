/// <reference types="vite/client" />
import { useEffect, useRef } from "react";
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

export const GOOGLE_MAPS_KEY = (
  (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || ""
).trim();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type GAny = any;

let loaderPromise: Promise<GAny> | null = null;

function loadGoogleMapsSdk(apiKey: string): Promise<GAny> {
  if ((window as GAny).google?.maps) {
    return Promise.resolve((window as GAny).google.maps);
  }
  if (loaderPromise) return loaderPromise;
  loaderPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly`;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      const gm = (window as GAny).google?.maps;
      if (gm?.Map) {
        resolve(gm);
      } else {
        reject(new Error("Google Maps JS API unavailable (check key/billing in Google Cloud)"));
      }
    };
    script.onerror = () => reject(new Error("Could not load Google Maps script"));
    document.head.appendChild(script);
  });
  return loaderPromise;
}

interface GoogleMapPaneProps {
  center: [number, number];
  zoom: number;
  heightClass: string;
  mapType: "streets" | "terrain" | "satellite";
  showTraffic: boolean;
  sosItems: SosItem[];
  inventoryItems: InventoryItem[];
  vehicles: VehicleItem[];
  closures: ClosureItem[];
  hazards: HazardZoneItem[];
  responders: GuardianResponder[];
  missions: MissionItem[];
  activeTargetId: number | null;
  pickLocation: { lat: number; lon: number } | null;
  onPickLocation?: (lat: number, lon: number) => void;
  onSelectSos?: (sos: SosItem) => void;
  focusTrigger?: { lat: number; lon: number; zoom?: number; seq: number } | null;
  onAuthError: (reason: string) => void;
}

function sosHex(s: SosItem): string {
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
      return "#2563eb";
  }
}

export function GoogleMapPane({
  center,
  zoom,
  heightClass,
  mapType,
  showTraffic,
  sosItems,
  inventoryItems,
  vehicles,
  closures,
  hazards,
  responders,
  missions,
  activeTargetId,
  pickLocation,
  onPickLocation,
  onSelectSos,
  focusTrigger,
  onAuthError,
}: GoogleMapPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const gmapRef = useRef<GAny>(null);
  const gmRef = useRef<GAny>(null);
  const trafficRef = useRef<GAny>(null);
  const infoWinRef = useRef<GAny>(null);
  const overlaysRef = useRef<GAny[]>([]);
  const onPickRef = useRef(onPickLocation);
  const onSelectRef = useRef(onSelectSos);
  const onAuthErrRef = useRef(onAuthError);

  onPickRef.current = onPickLocation;
  onSelectRef.current = onSelectSos;
  onAuthErrRef.current = onAuthError;

  useEffect(() => {
    if (!GOOGLE_MAPS_KEY) {
      onAuthErrRef.current("Missing Google Maps API key");
      return;
    }
    let cancelled = false;
    (window as GAny).gm_authFailure = () => {
      if (!cancelled) {
        onAuthErrRef.current(
          "Google Maps API key requires Billing/activation in Google Cloud — switched to OpenStreetMap."
        );
      }
    };

    loadGoogleMapsSdk(GOOGLE_MAPS_KEY)
      .then((gm) => {
        if (cancelled || !hostRef.current) return;
        gmRef.current = gm;
        const typeMap = {
          streets: gm.MapTypeId.ROADMAP,
          terrain: gm.MapTypeId.TERRAIN,
          satellite: gm.MapTypeId.HYBRID,
        };
        const map = new gm.Map(hostRef.current, {
          center: { lat: center[0], lng: center[1] },
          zoom,
          mapTypeId: typeMap[mapType],
          ...(gm.RenderingType?.RASTER ? { renderingType: gm.RenderingType.RASTER } : {}),
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
        });
        trafficRef.current = new gm.TrafficLayer();
        if (showTraffic) trafficRef.current.setMap(map);
        infoWinRef.current = new gm.InfoWindow();
        map.addListener("click", (e: GAny) => {
          if (onPickRef.current && e?.latLng) {
            onPickRef.current(
              Number(e.latLng.lat().toFixed(5)),
              Number(e.latLng.lng().toFixed(5))
            );
          }
        });
        gmapRef.current = map;

        // Detect rendered Google Maps error overlay or missing tiles (e.g., BillingNotEnabledMapError)
        let tilesReady = false;
        map.addListener("tilesloaded", () => {
          tilesReady = true;
        });
        const errCheck = window.setTimeout(() => {
          if (cancelled || !hostRef.current) return;
          if (!tilesReady || hostRef.current.querySelector(".gm-err-container")) {
            onAuthErrRef.current(
              "Google Maps requires Billing & Maps JS API enabled on your Cloud Project — using high-res OpenStreetMap."
            );
          }
        }, 2500);
        return () => window.clearTimeout(errCheck);
      })
      .catch((err) => {
        if (!cancelled) {
          onAuthErrRef.current(err instanceof Error ? err.message : "Google Maps unavailable");
        }
      });

    return () => {
      cancelled = true;
      for (const o of overlaysRef.current) o.setMap?.(null);
      overlaysRef.current = [];
      gmapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const gm = gmRef.current;
    const map = gmapRef.current;
    if (!gm || !map) return;
    const typeMap = {
      streets: gm.MapTypeId.ROADMAP,
      terrain: gm.MapTypeId.TERRAIN,
      satellite: gm.MapTypeId.HYBRID,
    };
    map.setMapTypeId(typeMap[mapType]);
  }, [mapType]);

  useEffect(() => {
    if (!trafficRef.current || !gmapRef.current) return;
    trafficRef.current.setMap(showTraffic ? gmapRef.current : null);
  }, [showTraffic]);

  useEffect(() => {
    if (!focusTrigger || !gmapRef.current) return;
    gmapRef.current.panTo({ lat: focusTrigger.lat, lng: focusTrigger.lon });
    gmapRef.current.setZoom(focusTrigger.zoom ?? 13);
  }, [focusTrigger]);

  useEffect(() => {
    const gm = gmRef.current;
    const map = gmapRef.current;
    if (!gm || !map) return;

    for (const o of overlaysRef.current) o.setMap?.(null);
    overlaysRef.current = [];

    const openTip = (anchor: GAny, html: string, pos?: { lat: number; lng: number }) => {
      if (!infoWinRef.current) return;
      infoWinRef.current.setContent(`<div style="color:#0f172a;font-size:12px">${html}</div>`);
      if (pos) {
        infoWinRef.current.setPosition(pos);
        infoWinRef.current.open(map);
      } else {
        infoWinRef.current.open(map, anchor);
      }
    };

    for (const hz of hazards) {
      if (!hz.polygon || hz.polygon.length < 3) continue;
      const p = new gm.Polygon({
        paths: hz.polygon.map(([la, lo]) => ({ lat: la, lng: lo })),
        strokeColor: "#f97316",
        strokeWeight: 2,
        fillColor: "#ea580c",
        fillOpacity: 0.22,
        map,
      });
      overlaysRef.current.push(p);
    }

    for (const c of closures) {
      const cl = new gm.Circle({
        center: { lat: c.lat, lng: c.lon },
        radius: c.radius_km * 1000,
        strokeColor: "#ef4444",
        strokeWeight: 2,
        fillColor: "#ef4444",
        fillOpacity: 0.16,
        map,
      });
      overlaysRef.current.push(cl);
    }

    for (const mi of missions) {
      const poly = mi.route?.polyline;
      if (!poly || poly.length < 2) continue;
      const hit = (mi.route?.closures_intersected?.length ?? 0) > 0;
      const line = new gm.Polyline({
        path: poly.map(([la, lo]) => ({ lat: la, lng: lo })),
        strokeColor: hit ? "#fb7185" : "#2563eb",
        strokeWeight: 3.5,
        map,
      });
      overlaysRef.current.push(line);
    }

    for (const inv of inventoryItems) {
      const fill = !inv.verified ? "#64748b" : "#10b981";
      const mk = new gm.Marker({
        position: { lat: inv.lat, lng: inv.lon },
        map,
        icon: {
          path: gm.SymbolPath.CIRCLE,
          scale: 7,
          fillColor: fill,
          fillOpacity: 0.95,
          strokeColor: "#ffffff",
          strokeWeight: 2,
        },
        title: inv.facility,
      });
      mk.addListener("click", () =>
        openTip(
          mk,
          `<strong>${inv.facility}</strong><br/>${inv.name}: ${inv.available} ${inv.unit}<br/>${formatAge(inv.last_updated)}`
        )
      );
      overlaysRef.current.push(mk);
    }

    for (const v of vehicles) {
      const mk = new gm.Marker({
        position: { lat: v.lat, lng: v.lon },
        map,
        icon: {
          path: gm.SymbolPath.CIRCLE,
          scale: 5,
          fillColor: v.available ? "#2563eb" : "#64748b",
          fillOpacity: 0.95,
          strokeColor: "#ffffff",
          strokeWeight: 1.5,
        },
        title: `Vehicle ${v.plate}`,
      });
      overlaysRef.current.push(mk);
    }

    for (const r of responders) {
      if (!r.location) continue;
      const mk = new gm.Marker({
        position: { lat: r.location.lat, lng: r.location.lon },
        map,
        icon: {
          path: gm.SymbolPath.CIRCLE,
          scale: 7,
          fillColor: "#06b6d4",
          fillOpacity: 1,
          strokeColor: "#ffffff",
          strokeWeight: 2,
        },
        title: `Delivery #${r.mission_id}`,
      });
      overlaysRef.current.push(mk);
    }

    for (const s of sosItems) {
      const col = sosHex(s);
      const isSel = activeTargetId === s.id;
      if (s.status !== "CANCELLED") {
        const ring = new gm.Circle({
          center: { lat: s.lat, lng: s.lon },
          radius: isSel ? 600 : 1000,
          strokeColor: col,
          strokeWeight: isSel ? 2.5 : 1.5,
          fillColor: col,
          fillOpacity: isSel ? 0.18 : 0.1,
          map,
        });
        overlaysRef.current.push(ring);
      }
      const mk = new gm.Marker({
        position: { lat: s.lat, lng: s.lon },
        map,
        icon: {
          path: gm.SymbolPath.CIRCLE,
          scale: isSel ? 10 : 7.5,
          fillColor: col,
          fillOpacity: 0.96,
          strokeColor: "#ffffff",
          strokeWeight: isSel ? 3 : 2,
        },
        title: `SOS #${s.id}`,
      });
      mk.addListener("click", () => {
        openTip(
          mk,
          `<strong>TARGET #${s.id} · ${formatCategory(s.category)}</strong><br/>Priority: ${s.priority_label ?? "UNTRIAGED"}<br/>People: ${s.people} · ${s.description.slice(0, 90)}`
        );
        onSelectRef.current?.(s);
      });
      overlaysRef.current.push(mk);
    }

    if (pickLocation) {
      const mk = new gm.Marker({
        position: { lat: pickLocation.lat, lng: pickLocation.lon },
        map,
        icon: {
          path: gm.SymbolPath.CIRCLE,
          scale: 8.5,
          fillColor: "#2563eb",
          fillOpacity: 0.95,
          strokeColor: "#ffffff",
          strokeWeight: 2.5,
        },
        title: "Selected Location",
      });
      overlaysRef.current.push(mk);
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
    pickLocation,
  ]);

  return <div ref={hostRef} className={`w-full ${heightClass}`} />;
}
