/** Resort definitions for PoC 4 (bbox = [south, west, north, east] in WGS84). */
export interface Resort {
  id: string;
  name: string;
  bbox: [number, number, number, number];
  center: [number, number]; // [lon, lat]
}

export const RESORTS: Resort[] = [
  {
    id: 'skicircus',
    name: 'Skicircus Saalbach Hinterglemm Leogang Fieberbrunn',
    bbox: [47.36, 12.48, 47.48, 12.82],
    center: [12.64, 47.39],
  },
  {
    id: 'sportwelt',
    name: 'Salzburger Sportwelt (Flachau/Zauchensee)',
    bbox: [47.26, 13.2, 47.41, 13.52],
    center: [13.39, 47.34],
  },
];
