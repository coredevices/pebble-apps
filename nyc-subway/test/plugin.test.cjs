process.env.TZ = 'America/New_York'; // "today" for alerts
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function varint(n) {
  const out = [];
  while (n >= 128) {
    out.push((n % 128) | 0x80);
    n = Math.floor(n / 128);
  }
  return [...out, n];
}
const field = (n, bytes) => [...varint(n * 8 + 2), ...varint(bytes.length), ...bytes];
const intField = (n, v) => [...varint(n * 8), ...varint(v)];
const str = (s) => [...Buffer.from(s)];

function alert(id, type, { routes = [], stops = [], periods = [], text = '' }) {
  const timeRange = ([start, end]) => [...intField(1, start), ...(end ? intField(2, end) : [])];
  return field(2, [
    ...field(1, str(id)),
    ...field(5, [
      ...periods.flatMap((p) => field(1, timeRange(p))),
      ...routes.map((r) => field(5, field(2, str(r)))).flat(),
      ...stops.map((s) => field(5, field(5, str(s)))).flat(),
      ...field(10, field(1, [...field(1, str(text)), ...field(2, str('en'))])),
      ...field(1001, [...intField(1, 1), ...field(3, str(type))]),
    ]),
  ]);
}

function tripUpdate(route, stops) {
  return field(2, [
    ...field(1, str('e1')),
    ...field(3, [
      ...field(1, [...field(1, str('trip')), ...field(5, str(route)), ...field(1001, [1, 2, 3])]),
      ...stops.flatMap(([stopId, time]) => field(2, [...intField(1, 1), ...field(2, intField(2, time)), ...field(4, str(stopId))])),
    ]),
  ]);
}

const NOW = 1795000000;

let fetched = [];
let fixOptions = [];
let refreshed = [];

function load(feeds, coords, storage = new Map(), distanceUnit = null) {
  let handler, configHandler;
  fetched = [];
  fixOptions = [];
  refreshed = [];
  const context = {
    escape,
    decodeURIComponent,
    console: { log() {} },
    Date: Object.assign(class extends Date { constructor(...a) { super(...(a.length ? a : [NOW * 1000])); } }, { now: () => NOW * 1000 }),
    navigator: {
      geolocation: { getCurrentPosition: (ok, fail, options) => {
        fixOptions.push(options.maximumAge);
        return coords ? ok({ coords, timestamp: coords.at ?? NOW * 1000 }) : fail({ message: 'denied' });
      } },
    },
    fetch: async (url) => {
      const feed = url.includes('subway-alerts') ? 'alerts' : url.split('%2Fgtfs')[1];
      fetched.push(feed);
      const bytes = Uint8Array.from(feeds[feed] || []);
      return { ok: true, arrayBuffer: async () => bytes.buffer };
    },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    Pebble: {
      registerSourceHandler: (h) => (handler = h),
      registerConfigHandler: (h) => (configHandler = h),
      refreshSources: (sources) => refreshed.push(...sources),
      subscribeSource() {},
      readSource: async () => {
        if (!distanceUnit) throw new Error('no units');
        return { instances: [{ properties: { distance: { shortText: { text: distanceUnit } } } }] };
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/plugin/index.js'), 'utf8'), context);
  const read = (request) => new Promise((resolve) => handler(request, {
    data: (d) => resolve(JSON.parse(JSON.stringify(d))),
    error: (code) => resolve({ code }),
  }));
  read.config = (message) => new Promise((resolve) => configHandler(message, resolve));
  return read;
}

const NINTH_ST = { latitude: 40.6705, longitude: -73.989 };

test('departures in the next 30 minutes, per station, line and direction, nearest station first', async () => {
  const read = load({
    '-bdfm': [
      ...tripUpdate('F', [['F23N', NOW + 180], ['F22N', NOW + 300]]),
      ...tripUpdate('FX', [['F23N', NOW + 960]]),
      ...tripUpdate('F', [['F23N', NOW - 60], ['F23N', NOW + 31 * 60]]),
    ],
    '-nqrw': tripUpdate('R', [['R33S', NOW + 600], ['R34S', NOW + 900]]),
  }, NINTH_ST);
  const { instances } = await read({ category: 'transit', item: 'departures' });
  const rows = instances.map((i) => [i.instanceId, i.properties.station.longText.text, i.properties.direction.longText.text,
    i.properties.departures.series.shortText.values.join(',')]);
  assert.deepStrictEqual(rows, [
    ['F23-FN', '4 Av-9 St', 'Northbound', '3 min,16 min'],
    ['F23-RS', '4 Av-9 St', 'Southbound', '10 min'],
    ['R34-RS', 'Prospect Av', 'Southbound', '15 min'],
  ]);
  assert.deepStrictEqual(fetched.sort(), ['-bdfm', '-g', '-nqrw', 'alerts']);
  const first = instances[0].properties;
  assert.strictEqual(first.next_departure.timestamp.value, NOW + 180);
  assert.strictEqual(first.walk_time.shortText.text, '0 min', '70 m away is inside the station');
  assert.strictEqual(first.updated.timestamp.value, NOW);
  assert.deepStrictEqual(first.next_stops.series.shortText.values, ['Smith-9 Sts']);
  assert.deepStrictEqual(first.next_stops.series.timestamp.values, [NOW + 300]);
});

test('far from any station, only the nearest is offered', async () => {
  const read = load({ '-si': tripUpdate('SI', [['S31N', NOW + 300]]) }, { latitude: 40.66, longitude: -74.1 });
  const { instances } = await read({ category: 'transit', item: 'departures' });
  assert.deepStrictEqual(instances.map((i) => i.properties.route.shortText.text), ['SIR']);
});

test('no location and other sources are errors', async () => {
  assert.strictEqual((await load({}, null)({ category: 'transit', item: 'departures' })).code, 'PLUGIN_UNAVAILABLE');
  assert.strictEqual((await load({}, NINTH_ST)({ category: 'transit', item: 'stops' })).code, 'INVALID_REQUEST');
});

test('within the refresh period the same stations reuse the last download', async () => {
  const storage = new Map();
  const feeds = { '-bdfm': tripUpdate('F', [['F23N', NOW + 180]]) };
  await load(feeds, NINTH_ST, storage)({ category: 'transit', item: 'departures' });
  assert.strictEqual(fetched.length, 4);

  const read = load({}, NINTH_ST, storage);
  const { instances } = await read({ category: 'transit', item: 'departures' });
  assert.deepStrictEqual(fetched, []);
  assert.strictEqual(instances[0].properties.next_departure.timestamp.value, NOW + 180);

  assert.strictEqual((await read.config({ type: 'set', settings: { refreshSec: 1, bogus: 1 } })).settings.refreshSec, 1);
  await read({ category: 'transit', item: 'departures' });
  assert.deepStrictEqual(fetched.sort(), ['-bdfm', '-g', '-nqrw']);
});

test('the settings for how far ahead and walking speed, and the user\'s distance unit, apply', async () => {
  const storage = new Map([['settings', JSON.stringify({ horizonMin: 15, walkMPerMin: 40 })]]);
  const read = load({ '-bdfm': tripUpdate('F', [['F23N', NOW + 180], ['F23N', NOW + 16 * 60]]) },
    { latitude: 40.6705, longitude: -73.9855 }, storage, 'km');
  const { instances } = await read({ category: 'transit', item: 'departures' });
  const first = instances[0].properties;
  assert.deepStrictEqual(first.departures.series.timestamp.values, [NOW + 180]);
  assert.strictEqual(first.walk_time.shortText.text, '10 min', '250 m to the entrance, then a minute');
  assert.strictEqual(first.distance.shortText.text, '250 m');
});

test('alerts about nearby stations, now and starting within 2 hours, unplanned first', async () => {
  const later = (h) => NOW + h * 3600;
  const read = load({ alerts: [
    ...alert('planned-here', 'Planned - Stops Skipped', { routes: ['R'], stops: ['R33', 'R34'], periods: [[later(1), later(5)]], text: 'Manhattan-bound [R] skips 4 Av–9 St' }),
    ...alert('planned-elsewhere', 'Planned - Stops Skipped', { routes: ['R'], stops: ['R40'], periods: [[later(1), later(5)]] }),
    ...alert('tomorrow', 'Planned - Part Suspended', { routes: ['F'], stops: ['F23'], periods: [[later(30), later(35)]] }),
    ...alert('delay', 'Delays', { routes: ['FX'], periods: [[NOW - 600, 0]], text: '[F] trains are delayed' }),
    ...alert('over', 'Delays', { routes: ['G'], periods: [[NOW - 7200, NOW - 3600]] }),
    ...alert('other-line', 'Delays', { routes: ['7'], periods: [[NOW - 600, 0]] }),
  ] }, NINTH_ST);
  const { instances } = await read({ category: 'transit', item: 'alert' });
  const rows = instances.map((i) => [i.instanceId, i.properties.routes.shortText.text, i.properties.title.longText.text, i.properties.text.longText.text]);
  assert.deepStrictEqual(rows, [
    ['delay@F23', 'F', 'Delays', 'F trains are delayed'],
    ['delay@F24', 'F', 'Delays', 'F trains are delayed'],
    ['planned-here@F23', 'R', 'Stops skipped', 'Manhattan-bound R skips 4 Av–9 St'],
    ['planned-here@R34', 'R', 'Stops skipped', 'Manhattan-bound R skips 4 Av–9 St'],
  ]);
  assert.strictEqual(instances[2].properties.planned.boolean.value, true);
  assert.strictEqual(instances[2].properties.end.timestamp.value, later(5));
  assert.strictEqual(instances[0].properties.end, undefined);

  assert.strictEqual((await read.config({ type: 'set', settings: { alerts: 'delays' } })).settings.alerts, 'delays');
  assert.deepStrictEqual((await read({ category: 'transit', item: 'alert' })).instances.map((i) => i.instanceId), ['delay@F23', 'delay@F24']);

  await read.config({ type: 'set', settings: { alerts: 'all', alertsAheadMin: 0 } });
  assert.deepStrictEqual((await read({ category: 'transit', item: 'alert' })).instances.map((i) => i.instanceId), ['delay@F23', 'delay@F24']);
  await read.config({ type: 'set', settings: { alertsAheadMin: 30 } });
  assert.strictEqual((await read({ category: 'transit', item: 'alert' })).instances.length, 2);
  await read.config({ type: 'set', settings: { alertsAheadMin: 60 } });
  assert.strictEqual((await read({ category: 'transit', item: 'alert' })).instances.length, 4);
});

test('a departures request refreshes alerts alongside the feeds, so the alerts request doesn\'t download', async () => {
  const storage = new Map();
  const read = load({ alerts: alert('delay', 'Delays', { routes: ['F'], periods: [[NOW - 600, 0]] }) }, NINTH_ST, storage);
  await read({ category: 'transit', item: 'departures' });
  assert.deepStrictEqual(fetched.sort(), ['-bdfm', '-g', '-nqrw', 'alerts']);

  fetched.length = 0;
  const { instances } = await read({ category: 'transit', item: 'alert' });
  assert.deepStrictEqual(fetched, []);
  assert.strictEqual(instances[0].instanceId, 'delay@F23');
});

test('a complex is one station, or each of its stops is one, named by its lines where names clash', async () => {
  const storage = new Map();
  const feeds = { '-bdfm': tripUpdate('F', [['F23N', NOW + 180]]), '-nqrw': tripUpdate('R', [['R33S', NOW + 600]]) };
  const together = await load(feeds, NINTH_ST, storage)({ category: 'transit', item: 'departures' });
  assert.deepStrictEqual(unique(together.instances.map((i) => i.properties.station.longText.text)).slice(0, 1), ['4 Av-9 St']);

  storage.set('settings', JSON.stringify({ complexes: 'separate' }));
  const separate = await load(feeds, NINTH_ST, storage)({ category: 'transit', item: 'departures' });
  assert.deepStrictEqual(separate.instances.map((i) => [i.instanceId, i.properties.station.longText.text]).slice(0, 2), [
    ['R33-RS', '4 Av-9 St (D N R W)'],
    ['F23-FN', '4 Av-9 St (F G)'],
  ]);
});

const unique = (values) => values.filter((v, i) => values.indexOf(v) === i);

test('the app opens with times for the last location, then they\'re redone with a new fix', async () => {
  const lastFix = JSON.stringify({ ...NINTH_ST, at: (NOW - 120) * 1000 });
  const read = load({ '-bdfm': tripUpdate('F', [['F23N', NOW + 600]]) }, NINTH_ST, new Map([['lastFix', lastFix]]));
  const { instances } = await read({ category: 'transit', item: 'departures', first: true });
  assert.deepStrictEqual(fixOptions, []);
  assert.strictEqual(instances[0].properties.located.timestamp.value, NOW - 120);
  assert.strictEqual(instances[0].properties.locating.boolean.value, true);
  assert.ok(refreshed.includes('transit/departures'));
  const next = await read({ category: 'transit', item: 'departures' });
  assert.deepStrictEqual(fixOptions, [20 * 1000]);
  assert.strictEqual(next.instances[0].properties.located.timestamp.value, NOW);
  assert.strictEqual(next.instances[0].properties.locating.boolean.value, false);
});

test('a first request with an old last fix gets a new one (Index reads are one-shot)', async () => {
  const lastFix = JSON.stringify({ latitude: 40.75529, longitude: -73.98749, at: (NOW - 3 * 3600) * 1000 });
  const read = load({ '-bdfm': tripUpdate('F', [['F23N', NOW + 600]]) }, NINTH_ST, new Map([['lastFix', lastFix]]));
  const { instances } = await read({ category: 'transit', item: 'departures', first: true });
  assert.deepStrictEqual(fixOptions, [5 * 60 * 1000]);
  assert.strictEqual(instances[0].properties.station.longText.text, '4 Av-9 St');
  assert.strictEqual(instances[0].properties.locating.boolean.value, false);
});

test('without a new fix, the times are for the last location', async () => {
  const lastFix = JSON.stringify({ ...NINTH_ST, at: (NOW - 600) * 1000 });
  const read = load({ '-bdfm': tripUpdate('F', [['F23N', NOW + 600]]) }, null, new Map([['lastFix', lastFix]]));
  const { instances } = await read({ category: 'transit', item: 'departures' });
  assert.strictEqual(instances[0].properties.located.timestamp.value, NOW - 600);
  assert.deepStrictEqual(refreshed.filter((s) => s === 'transit/departures'), []);
});
