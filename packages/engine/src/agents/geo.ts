import type { Geo } from "../types.js";

type Place = [lat: number, lon: number];

// shortcut: coordinates only for the cities the generator uses; a live event brings its own (lat, lon).
const CITIES = new Map<string, Place>(Object.entries({
  "Mumbai,IN": [19.076, 72.8777],
  "Bengaluru,IN": [12.9716, 77.5946],
  "Delhi,IN": [28.6139, 77.209],
  "Pune,IN": [18.5204, 73.8567],
  "Hyderabad,IN": [17.385, 78.4867],
  "Chennai,IN": [13.0827, 80.2707],
  "Kolkata,IN": [22.5726, 88.3639],
  "Ahmedabad,IN": [23.0225, 72.5714],
  "Bangkok,TH": [13.7563, 100.5018],
}));

const placeOf = ({ lat, lon, city, country }: Geo): Place | undefined => (lat !== undefined && lon !== undefined ? [lat, lon] : CITIES.get(`${city},${country}`));

/** Great-circle distance in km, or null when either place is unknown. */
export function distanceKm(from: Geo, to: Geo): number | null {
  const [a, b] = [placeOf(from), placeOf(to)];
  if (!a || !b) return null;
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** An IP address places a device no more exactly than this. */
const SAME_PLACE_KM = 100;

/** Speed needed to cover the distance in the time between two events, whichever came first, or null when it can't be judged (an unknown or the same place). */
export function speedKmh(from: Geo, to: Geo, apartMs: number): number | null {
  const km = distanceKm(from, to);
  if (km === null || km < SAME_PLACE_KM) return null;
  return km / (Math.abs(apartMs) / 3_600_000);
}
