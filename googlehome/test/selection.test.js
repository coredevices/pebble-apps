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

async function setup(device) {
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

  return { send, refresh, rows, sources, storage, Pebble };
}

it.each([
  { online: true, onOff: true },
  { online: true, onOff: false },
  { online: false, onOff: false },
])('persists selection colors and resends the device with online=$online and on=$onOff', async device => {
  const { send, refresh, rows, sources, Pebble } = await setup(device);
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

it('resends unchanged favorites for each saved size and defaults older sources to medium', async () => {
  const { send, refresh, rows, sources, storage, Pebble } = await setup({ online: false, onOff: false });
  expect(await send({ type: 'status' })).toMatchObject({ fontSize: 'medium' });
  storage.set('favorites', '["lamp"]');
  await send({ type: 'setHideNonFavorites', enabled: true });
  await send({ type: 'setInvertSelection', enabled: true });
  await refresh();
  const original = rows[0];
  expect(original.FLAGS).toBe(4096 | 8 | 4);
  for (const [size, flag] of [['small', 8192], ['large', 16384], ['medium', 0]]) {
    Pebble.refreshSources.mockClear();
    const before = rows.length;
    expect(await send({ type: 'setFontSize', size })).toEqual({ ok: true });
    expect(Pebble.refreshSources).toHaveBeenCalledWith(['home/device']);
    vi.resetModules();
    await import('../src/plugin');
    expect(await send({ type: 'status' })).toMatchObject({ fontSize: size });
    const envelope = await refresh();
    expect(envelope.instances[0].properties.font_size.shortText.text).toBe(size);
    expect(rows[before]).toEqual({ ...original, FLAGS: original.FLAGS | flag });
    sources.device(envelope);
    expect(rows).toHaveLength(before + 1);
  }
  await send({ type: 'setFontSize', size: 'large' });
  const envelope = await refresh();
  delete envelope.instances[0].properties.font_size;
  sources.device(envelope);
  expect(rows.at(-1)).toEqual(original);
});

it('rejects invalid sizes and reports storage errors without refreshing', async () => {
  const { send, storage, Pebble } = await setup({ online: true });
  storage.set('fontSize', 'unknown');
  expect(await send({ type: 'status' })).toMatchObject({ fontSize: 'medium' });
  for (const size of [undefined, 1, 'huge']) {
    expect(await send({ type: 'setFontSize', size })).toHaveProperty('error');
  }
  expect(storage.get('fontSize')).toBe('unknown');
  localStorage.setItem = () => { throw new Error('Storage unavailable'); };
  expect(await send({ type: 'setFontSize', size: 'small' })).toHaveProperty('error');
  expect(Pebble.refreshSources).not.toHaveBeenCalled();
});

it('keeps the saved font size if the watch cannot refresh immediately', async () => {
  const { send, refresh, Pebble } = await setup({ online: true });
  Pebble.refreshSources.mockImplementationOnce(() => { throw new Error('Offline'); });
  expect(await send({ type: 'setFontSize', size: 'large' })).toEqual({ ok: true, refreshPending: true });
  expect(await send({ type: 'status' })).toMatchObject({ fontSize: 'large' });
  expect((await refresh()).instances[0].properties.font_size.shortText.text).toBe('large');
});

it('restores the last saved option when the settings page cannot save', async () => {
  const html = readFileSync(new URL('../pbw/config.html', import.meta.url), 'utf8');
  const elements = {};
  const document = {
    getElementById(id) { return elements[id] ??= { classList: { toggle() {} } }; },
  };
  const Pebble = {
    addEventListener() {},
    sendMessage: vi.fn().mockResolvedValueOnce({ configured: false })
      .mockResolvedValueOnce({ ok: true, refreshPending: true }).mockResolvedValueOnce({ error: 'Save failed' }),
  };
  const page = { document, Pebble };
  runInNewContext(html.split('<script>')[1].split('</script>')[0], page);
  await page.refresh();
  const select = elements.fontSize;
  expect(select.value).toBe('medium');
  select.value = 'large';
  await select.onchange();
  expect(Pebble.sendMessage).toHaveBeenLastCalledWith('plugin', { type: 'setFontSize', size: 'large' });
  expect(elements.status.textContent).toContain('next device update');
  select.value = 'small';
  await select.onchange();
  expect(select.value).toBe('large');
  expect(select.disabled).toBe(false);
  expect(elements.status.textContent).toBe('Save failed');
});

it('uses medium for sample devices in the mock watch bridge', () => {
  const events = {};
  const rows = [];
  const Pebble = {
    platform: 'pypkjs',
    addEventListener(name, callback) { events[name] = callback; },
    sendAppMessage(row, ack) { rows.push(row); ack(); },
  };
  runInNewContext(readFileSync(new URL('../pbw/src/pkjs/index.js', import.meta.url), 'utf8'), { Pebble });
  events.ready();
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) expect(row.FLAGS & (8192 | 16384)).toBe(0);
});
