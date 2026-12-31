import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';

let state;

vi.mock('../src/foyer-client', () => ({
  FoyerAuth: class {},
  FoyerClient: class {
    async getHomeGraph() {
      return { devices: [{ id: 'lamp', name: 'Lamp', type: 'LIGHT', capabilities: ['on_off'] }] };
    }
    async getTraits() {
      return [{ id: 'lamp', ...state }];
    }
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  { online: true, onOff: true },
  { online: true, onOff: false },
  { online: false, onOff: false },
])('persists selection colors and resends the device with online=$online and on=$onOff', async device => {
  state = device;
  const storage = new Map();
  const events = {};
  const sources = {};
  const rows = [];
  let config, source;
  const Pebble = {
    secureStorage: { getItem: key => key === 'master_token' ? 'test' : null },
    registerConfigHandler: fn => { config = fn; },
    registerSourceHandler: fn => { source = fn; },
    registerActionHandler() {},
    refreshSources: vi.fn(),
    addEventListener: (name, fn) => { events[name] = fn; },
    subscribeToSource: sub => { sources[sub.item] = sub.onData; },
    sendAppMessage(row, ack) { rows.push(row); ack(); },
  };
  vi.stubGlobal('Pebble', Pebble);
  vi.stubGlobal('coreHost', undefined);
  vi.stubGlobal('localStorage', {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  });
  await import('../src/plugin');
  runInNewContext(readFileSync(new URL('../pbw/src/pkjs/index.js', import.meta.url), 'utf8'), { Pebble });
  events.ready();

  async function send(message) {
    let reply;
    await config(message, result => { reply = result; });
    return reply;
  }
  async function refresh() {
    let envelope;
    await source({ category: 'home', item: 'device' }, {
      data: result => { envelope = result; },
      error: code => { throw new Error(code); },
    });
    sources.device(envelope);
    return envelope;
  }

  expect(await send({ type: 'status' })).toMatchObject({ invertSelection: false });
  await refresh();
  const original = rows[0];
  expect(original.FLAGS).toBe((device.onOff ? 1 : 0) | (device.online ? 2 : 0) | 8);
  expect(await send({ type: 'setInvertSelection', enabled: true })).toEqual({ ok: true });
  expect(Pebble.refreshSources).toHaveBeenCalledWith(['home/device']);
  vi.resetModules();
  await import('../src/plugin');
  expect(await send({ type: 'status' })).toMatchObject({ invertSelection: true });
  const envelope = await refresh();
  expect(rows[1]).toEqual({ ...original, FLAGS: original.FLAGS | 4096 });

  delete envelope.instances[0].properties.invert_selection;
  sources.device(envelope);
  expect(rows[2]).toEqual(original);
  await refresh();
  expect(rows[3]).toEqual(rows[1]);
  await send({ type: 'setInvertSelection', enabled: false });
  await refresh();
  expect(rows[4]).toEqual(original);
});
