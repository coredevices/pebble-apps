import { expect, it, vi } from 'vitest';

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
    async getTraits() { return []; }
  },
}));

it('persists the watch filter and publishes it on every refreshed device', async () => {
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
  try {
    await import('../src/plugin');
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
  } finally {
    vi.unstubAllGlobals();
  }
});
