"""Weather & external hazard adapter interface.
Returns NOT_CONFIGURED unless WEATHER_API_KEY is set. Forecasts are never treated as confirmed alerts.
"""
import os
import time
from datetime import datetime, timezone

_WEATHER_CACHE: dict[tuple[float, float], tuple[float, dict]] = {}
_CACHE_TTL_S = 120.0


def get_weather(lat: float, lon: float) -> dict:
    retrieved_at = datetime.now(timezone.utc).isoformat()
    key = os.getenv("WEATHER_API_KEY", "").strip()
    provider = os.getenv("WEATHER_PROVIDER", "openweathermap").strip() or "openweathermap"
    if not key:
        return {
            "provider": None,
            "status": "NOT_CONFIGURED",
            "observed_at": None,
            "retrieved_at": retrieved_at,
            "source": "external",
            "advisory_only": True,
            "summary": None,
            "note": "No weather/IMD/CWC API key configured. Forecasts are never treated as confirmed alerts.",
        }
    ck = (round(lat, 2), round(lon, 2))
    cached = _WEATHER_CACHE.get(ck)
    if cached and (time.monotonic() - cached[0]) < _CACHE_TTL_S:
        return cached[1]
    try:
        import httpx

        r = httpx.get(
            "https://api.openweathermap.org/data/2.5/weather",
            params={"lat": lat, "lon": lon, "appid": key, "units": "metric"},
            timeout=6,
        )
        r.raise_for_status()
        data = r.json()
        dt_unix = data.get("dt")
        observed_at = (
            datetime.fromtimestamp(dt_unix, tz=timezone.utc).isoformat()
            if dt_unix
            else retrieved_at
        )
        out = {
            "provider": provider,
            "status": "OK",
            "observed_at": observed_at,
            "retrieved_at": retrieved_at,
            "source": "external",
            "advisory_only": True,
            "summary": {
                "condition": (data.get("weather") or [{}])[0].get("description"),
                "temp_c": (data.get("main") or {}).get("temp"),
                "wind_mps": (data.get("wind") or {}).get("speed"),
                "rain_1h_mm": (data.get("rain") or {}).get("1h", 0),
            },
            "note": "External weather observation (advisory only; forecasts are never confirmed alerts).",
        }
        _WEATHER_CACHE[ck] = (time.monotonic(), out)
        return out
    except Exception as exc:
        return {
            "provider": provider,
            "status": "UNAVAILABLE",
            "observed_at": None,
            "retrieved_at": retrieved_at,
            "source": "external",
            "advisory_only": True,
            "summary": None,
            "note": f"Weather provider error ({type(exc).__name__}); fallback to operator-verified reports.",
        }
