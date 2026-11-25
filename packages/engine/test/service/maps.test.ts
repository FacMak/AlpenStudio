import test from 'node:test';
import assert from 'node:assert/strict';
import { urlToRelPath, contentTypeFor } from '../../src/maps/tilecache.ts';
import { buildStyle, STYLE_IDS, attributionFor } from '../../src/maps/styles.ts';

test('tile cache maps glyph + TileJSON URLs to safe paths, rejects foreign hosts', () => {
  const g = urlToRelPath('https://tiles.openfreemap.org/fonts/Noto%20Sans%20Bold/0-255.pbf')!;
  assert.equal(g, 'tiles/tiles.openfreemap.org/fonts/Noto_Sans_Bold/0-255.pbf');
  const tj = urlToRelPath('https://tiles.openfreemap.org/planet')!;
  assert.equal(contentTypeFor(tj), 'application/json');
  assert.equal(urlToRelPath('https://evil.example/x.png'), null);
  assert.equal(urlToRelPath('https://tiles.openfreemap.org/fonts/..%2F..%2Fx/0.pbf'), null);
});

test('every full style has upright (viewport-aligned) labels and no label-baked topo raster', () => {
  for (const style of STYLE_IDS) {
    const s = buildStyle({ style, mode: 'full', exaggeration: 1.5, pistes: { type: 'FeatureCollection', features: [] }, lifts: { type: 'FeatureCollection', features: [] }, route: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [] } } }) as { layers: { id: string; type: string; layout?: Record<string, unknown> }[]; sources: Record<string, { tiles?: string[] }>; glyphs?: string };
    const labels = s.layers.filter((l) => l.type === 'symbol');
    assert.ok(labels.length >= 2, style);
    for (const l of labels) {
      assert.equal(l.layout?.['text-rotation-alignment'], 'viewport', `${style}/${l.id}`);
      assert.equal(l.layout?.['text-pitch-alignment'], 'viewport', `${style}/${l.id}`);
    }
    assert.ok(s.glyphs);
    const rasterTiles = Object.values(s.sources).flatMap((x) => x.tiles ?? []);
    assert.ok(!rasterTiles.some((t) => /bmaphidpi|bmapgrau|geolandbasemap/.test(t)), `${style} still uses a raster with baked labels`);
    assert.ok(attributionFor(style).some((a) => /OpenStreetMap/.test(a)));
  }
});
