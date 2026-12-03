/**
 * Open-Meteo Historical Weather API (ERA5/ERA5-Land reanalysis + IFS) – data are MODELLED,
 * not measured at the piste. Licence: CC BY 4.0, attribution "Weather data by Open-Meteo.com".
 * Free API is for non-commercial use (fits AlpenStudio's private scope).
 */

export interface WeatherSample {
  timeLocal: string;
  temperatureC: number | null;
  snowfallCm: number | null;
  snowDepthM: number | null;
  cloudCoverPct: number | null;
  windKmh: number | null;
  weatherCode: number | null;
}
export interface WeatherSnapshot {
  provenance: 'modelliert';
  source: string;
  licence: 'CC-BY-4.0';
  attribution: string;
  request: string;
  lat: number;
  lon: number;
  modelElevationM: number | null;
  fetchedAt: string;
  hourly: WeatherSample[];
}

export function openMeteoArchiveUrl(lat: number, lon: number, date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('date must be YYYY-MM-DD');
  const q = new URLSearchParams({
    latitude: lat.toFixed(4), longitude: lon.toFixed(4), start_date: date, end_date: date,
    hourly: 'temperature_2m,snowfall,snow_depth,cloud_cover,wind_speed_10m,weather_code',
    timezone: 'Europe/Vienna',
  });
  return `https://archive-api.open-meteo.com/v1/archive?${q}`;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Validate + normalise an (untrusted) Open-Meteo response. */
export function parseOpenMeteo(json: any, request: string, lat: number, lon: number): WeatherSnapshot {
  const h = json?.hourly;
  if (!h || !Array.isArray(h.time)) throw new Error('unexpected Open-Meteo response');
  const n = Math.min(h.time.length, 48);
  const hourly: WeatherSample[] = [];
  for (let i = 0; i < n; i++) {
    hourly.push({
      timeLocal: String(h.time[i]).slice(0, 16),
      temperatureC: num(h.temperature_2m?.[i]),
      snowfallCm: num(h.snowfall?.[i]),
      snowDepthM: num(h.snow_depth?.[i]),
      cloudCoverPct: num(h.cloud_cover?.[i]),
      windKmh: num(h.wind_speed_10m?.[i]),
      weatherCode: num(h.weather_code?.[i]),
    });
  }
  return {
    provenance: 'modelliert',
    source: 'Open-Meteo Historical Weather API (Reanalyse, Modellgitter – kein Messwert vor Ort)',
    licence: 'CC-BY-4.0',
    attribution: 'Weather data by Open-Meteo.com (CC BY 4.0)',
    request, lat, lon,
    modelElevationM: num(json?.elevation),
    fetchedAt: new Date().toISOString(),
    hourly,
  };
}

/** Pick the hourly sample for a UTC time (local hour string match within the snapshot's tz). */
export function weatherAt(w: WeatherSnapshot, utcMs: number): WeatherSample | undefined {
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' }).format(new Date(utcMs)); // "2026-02-14 10"
  const key = local.replace(' ', 'T') + ':00';
  return w.hourly.find((s) => s.timeLocal === key);
}
