import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../pbw/src/pkjs/index.js', import.meta.url), 'utf8');

function watch(delay = false) {
  const pending = [];
  const events = {};
  const rows = [];
  const actions = [];
  let update;
  const Pebble = {
    addEventListener(name, callback) { events[name] = callback; },
    subscribeToSource(request) {
      if (request.category === 'home' && request.item === 'device') update = request.onData;
    },
    sendAppMessage(row, ack) { rows.push(row); if (delay) pending.push(ack); else ack(); },
    invokeAction(request) {
      actions.push(request);
      return Promise.resolve({ ok: request.action !== 'set_favorite' });
    },
  };
  runInNewContext(source, { Pebble });
  events.ready();
  return {
    rows, actions,
    ack() { pending.shift()(); },
    load(instances) {
      rows.length = 0;
      update({ instances });
      return rows;
    },
    act(key, op, value) {
      rows.length = 0;
      events.appmessage({ payload: { CMD: 3, KEY: key, OP: op, VALUE: value } });
    },
  };
}

function device(id, room, favorite, hide) {
  const properties = {
    name: { shortText: { text: id } },
    room: { shortText: { text: room } },
    capabilities: { longText: { text: 'on_off' } },
    favorite: { boolean: { value: favorite } },
  };
  if (hide !== undefined) properties.hide_non_favorites = { boolean: { value: hide } };
  return { instanceId: id, properties };
}

describe('Google Home watch filter', () => {
  it('defaults off, follows preference and favorite changes, and clears stale rows', () => {
    const w = watch();
    const home = (hide, starred = true) => [
      device('Lamp', 'Office', starred, hide), device('Fan', 'Den', false, hide),
    ];
    expect(w.load(home()).map(row => row.NAME)).toEqual(['Fan', 'Lamp']);
    expect(w.load(home(true))[0]).toMatchObject({ NAME: 'Lamp', ROOM: 'Office', INDEX: 0, TOTAL: 1 });
    expect(w.load(home(true, false))[0]).toMatchObject({ TOTAL: 0, STATUS: 'No favorites. Add some in settings.' });
    expect(w.load(home(false, false)).map(row => row.NAME)).toEqual(['Fan', 'Lamp']);
    expect(w.load([])[0]).toMatchObject({ TOTAL: 0, STATUS: 'No devices in your home' });
  });

  it('keeps the in-flight send and toast while replacing pending rows before ACK', () => {
    const w = watch(true);
    const home = hide => [
      device('Fan', 'Den', false, hide), device('TV', 'Den', false, hide),
      device('Lamp', 'Office', true, hide),
    ];
    expect(w.load(home(false)).map(row => row.NAME)).toEqual(['Fan']);
    w.act(-1, 1, 1);
    expect(w.load(home(true))).toHaveLength(0);
    w.ack();
    expect(w.rows).toMatchObject([{ CMD: 4, STATUS: 'Device no longer listed' }]);
    w.ack();
    expect(w.rows[1]).toMatchObject({ NAME: 'Lamp', INDEX: 0, TOTAL: 1 });
    w.ack();
    expect(w.rows).toHaveLength(2);
  });

  it('filters before the cap and targets controls by stable device key', async () => {
    const w = watch();
    const home = Array.from({ length: 48 }, (_, i) => device(String(i), 'Den', false, true));
    home.push(device('Lamp', 'Office', true, true));
    const [lamp] = w.load(home);
    expect(lamp).toMatchObject({ NAME: 'Lamp', TOTAL: 1 });
    w.act(lamp.KEY, 1, 1);
    expect(w.actions[0]).toMatchObject({ action: 'turn_on', args: { id: 'Lamp' } });
    w.act(lamp.KEY, 8, 0);
    expect(w.rows[0].TOTAL).toBe(0);
    await Promise.resolve();
    expect(w.rows.at(-1)).toMatchObject({ KEY: lamp.KEY, TOTAL: 1 });
  });
});

it('keeps rooms together and sorts new or changed IDs by name after ranked favorites', () => {
  const w = watch();
  const lamp = device('Renamed', 'Office', true, true);
  lamp.properties.sort_order = { numericValue: { value: 3 } };
  const items = [device('Fan', 'Office', true, true), device('Desk', 'Office', true), lamp,
    device('Door', 'Den', true), device('Blind', 'Office', false)];
  expect(w.load(items).map(row => row.NAME)).toEqual(['Door', 'Renamed', 'Desk', 'Fan']);
  delete items[0].properties.hide_non_favorites;
  delete lamp.properties.sort_order;
  expect(w.load(items).map(row => row.NAME)).toEqual(['Door', 'Blind', 'Desk', 'Fan', 'Renamed']);
});
