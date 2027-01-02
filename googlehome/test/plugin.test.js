import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../src/foyer-client', () => ({
  FoyerAuth: class {},
  FoyerClient: class {
    async getHomeGraph() {
      return {
        devices: ['Lamp', 'Fan'].map(id => ({
          id, name: id, type: 'action.devices.types.LIGHT', capabilities: new Set(['on_off']),
        })),
      };
    }
    async listAutomations() {
      return [{ id: 'a', name: 'Wake' }, { id: 'b', name: 'Bed' }];
    }
    async getTraits() { return []; }
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function plugin() {
  const storage = new Map([['favorites', '["Lamp"]']]);
  const refreshSources = vi.fn();
  let configure, readSource;
  vi.stubGlobal('coreHost', undefined);
  vi.stubGlobal('localStorage', {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  });
  vi.stubGlobal('Pebble', {
    secureStorage: { getItem: key => key === 'master_token' ? 'fixture' : null },
    registerConfigHandler(handler) { configure = handler; },
    registerSourceHandler(handler) { readSource = handler; },
    registerActionHandler() {},
    refreshSources,
  });
  await import('../src/plugin');
  return { storage, refreshSources, configure, readSource };
}

it('persists the watch filter and publishes it on every refreshed device', async () => {
  const { storage, refreshSources, configure, readSource } = await plugin();
  const respond = vi.fn();
  await configure({ type: 'status' }, respond);
  expect(respond).toHaveBeenCalledWith(expect.objectContaining({ hideNonFavorites: false }));
  for (const enabled of [true, false]) {
    refreshSources.mockClear();
    await configure({ type: 'setHideNonFavorites', enabled }, respond);
    expect(respond).toHaveBeenLastCalledWith({ ok: true });
    expect(storage.get('hideNonFavorites')).toBe(String(enabled));
    expect(refreshSources).toHaveBeenCalledWith(['home/device']);
    await configure({ type: 'status' }, respond);
    expect(respond).toHaveBeenLastCalledWith(expect.objectContaining({ hideNonFavorites: enabled }));

    const data = vi.fn();
    await readSource({ category: 'home', item: 'device' }, { data, error: vi.fn() });
    expect(data).toHaveBeenCalledOnce();
    const { instances } = data.mock.calls[0][0];
    expect(instances.map(instance => instance.instanceId)).toEqual(['Lamp', 'Fan']);
    for (const instance of instances) {
      expect(instance.properties.hide_non_favorites.boolean.value).toBe(enabled);
    }
  }
});

it('keeps saved IDs across reloads and refresh failures and ignores missing IDs', async () => {
  let { storage, configure, readSource, refreshSources } = await plugin();
  async function send(message) {
    let reply;
    await configure(message, result => { reply = result; });
    return reply;
  }
  async function source(item) {
    const data = vi.fn();
    await readSource({ category: 'home', item }, { data, error: vi.fn() });
    return data.mock.calls[0][0].instances;
  }
  const devices = async () => (await send({ type: 'devices' })).devices.map(d => d.id);
  expect(await devices()).toEqual(['Fan', 'Lamp']);
  refreshSources.mockRejectedValueOnce(new Error('offline'));
  const order = { type: 'setOrder', kind: 'device', ids: ['removed', 'Lamp'] };
  expect(await send(order)).toMatchObject({ ok: true, warning: expect.any(String) });
  expect(refreshSources).toHaveBeenCalledWith(['home/device']);
  expect(await send({ ...order, ids: ['Lamp', 'Lamp'] })).toHaveProperty('error');
  expect(storage.get('deviceOrder')).toBe(JSON.stringify(order.ids));
  expect((await send({ type: 'automations' })).automations.map(a => a.id)).toEqual(['b', 'a']);
  await send({ ...order, kind: 'automation', ids: ['a', 'b'] });
  expect(refreshSources).toHaveBeenLastCalledWith(['home/automation']);

  vi.resetModules();
  Pebble.registerConfigHandler = fn => { configure = fn; };
  Pebble.registerSourceHandler = fn => { readSource = fn; };
  await import('../src/plugin');
  expect(await devices()).toEqual(['Lamp', 'Fan']);
  const [lamp, fan] = await source('device');
  expect(lamp.properties.sort_order.numericValue.value).toBe(2);
  expect(lamp.properties.favorite.boolean.value).toBe(true);
  expect(fan.properties.sort_order).toBeUndefined();
  expect((await source('automation')).map(a => a.instanceId)).toEqual(['a', 'b']);
  await send({ ...order, ids: [] });
  expect(await devices()).toEqual(['Fan', 'Lamp']);
  expect((await source('automation')).map(a => a.instanceId)).toEqual(['a', 'b']);
});

it('slides rows within a room, cancels, moves with arrows and rolls back failed saves', async () => {
  const html = readFileSync(new URL('../pbw/config.html', import.meta.url), 'utf8');
  function element() {
    return {
      children: [], classList: { add() {} }, setAttribute() {}, setPointerCapture() {}, focus() {},
      get firstChild() { return this.children[0]; },
      get nextSibling() { return box.children[box.children.indexOf(this) + 1] || null; },
      getBoundingClientRect() {
        const top = box.children.indexOf(this) * 40;
        return { top, bottom: top + 40 };
      },
      append(...nodes) { this.children.push(...nodes); },
      appendChild(node) { this.append(node); },
      replaceChildren() { this.children = []; },
      insertBefore(row, before) {
        this.children.splice(this.children.indexOf(row), 1);
        this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, row);
      },
    };
  }
  const box = element(), controls = {};
  const sendMessage = vi.fn().mockResolvedValue({ ok: true });
  const page = {
    document: { createElement: element, getElementById: id => controls[id] ??= element() },
    Pebble: { sendMessage, addEventListener() {} },
  };
  runInNewContext(html.split('<script>')[1].split('</script>')[0], page);
  page.sortable(box, 'device', ['a', 'b', 'c'].map(id => ({ id, name: id, room: id === 'c' ? 'Y' : 'X' })));
  const pointer = { button: 0, pointerId: 7, clientY: 300 };
  const slide = () => {
    box.children[1].firstChild.onpointerdown(pointer);
    box.onpointermove(pointer);
    expect(box.children[2].children[1].textContent).toBe('a');
  };
  slide();
  box.onpointercancel(pointer);
  expect(sendMessage).not.toHaveBeenCalled();
  slide();
  await box.onpointerup({ ...pointer, type: 'pointerup' });
  expect(sendMessage).toHaveBeenCalledWith('plugin', { type: 'setOrder', kind: 'device', ids: ['b', 'a', 'c'] });
  sendMessage.mockRejectedValueOnce(new Error('failed'));
  await box.children[2].firstChild.onkeydown({ key: 'ArrowUp', preventDefault() {} });
  expect(sendMessage.mock.calls[1][1].ids).toEqual(['a', 'b', 'c']);
  expect(box.children[1].children[1].textContent).toBe('b');
  await controls.deviceReset.onclick();
  expect(sendMessage.mock.calls[2][1].ids).toEqual([]);
  page.sortable(box, 'automation', [{ id: 'x', name: 'a' }, { id: 'y', name: 'b' }]);
  box.children[0].firstChild.onpointerdown(pointer);
  box.onpointermove(pointer);
  await box.onpointerup({ ...pointer, type: 'pointerup' });
  expect(sendMessage).toHaveBeenLastCalledWith('plugin', { type: 'setOrder', kind: 'automation', ids: ['y', 'x'] });
});
