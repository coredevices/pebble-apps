'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createService} = require('../src/plugin/index.js');

const org = '11111111-1111-4111-8111-111111111111';
const chat = '22222222-2222-4222-8222-222222222222';
const leaf = '33333333-3333-4333-8333-333333333333';
const fork = '44444444-4444-4444-8444-444444444444';
const code = 'cse_test';
function fixture(routes) {
  const requests = [];
  const storage = {getItem: async () => JSON.stringify({org, cookie: 'fixture'})};
  const client = createService(storage, async (url, options) => {
    const path = new URL(url).pathname + new URL(url).search;
    requests.push([path, options]);
    const row = routes[path];
    assert.ok(row, path);
    return {status: 200, json: async () => row, text: async () => {
      const uuid = JSON.parse(options.body).turn_message_uuids.assistant_message_uuid;
      return 'data: ' + JSON.stringify({type:'message_start',message:{uuid}}) + '\n\ndata: {"type":"message_stop"}';
    }};
  }, Date.now);
  return {client, requests};
}
test('deck reads active chat branch and reply status; never sends from history', async () => {
  const {client, requests} = fixture({
    ['/api/organizations/' + org + '/chat_conversations/' + chat + '?tree=True&rendering_mode=messages&render_all_tools=true']:
      {uuid: chat, name: 'Planning', is_streaming: true, current_leaf_message_uuid: leaf, chat_messages: [
        {uuid: chat, sender: 'human', text: 'hello'},
        {uuid: fork, parent_message_uuid: chat, sender: 'assistant', text: 'other branch'},
        {uuid: leaf, parent_message_uuid: chat, sender: 'assistant', content: [{type: 'text', text: 'hi'}]}]}});
  const page = await client.history({session_id: 'chat:' + chat});
  assert.deepEqual(page.messages.map(m => m.text), ['hello', 'hi']);
  assert.equal(page.status, 'Replying');
  assert.ok(requests.every(([, options]) => options.method === 'GET'));
});
test('Code history pages backwards, shows tool state without tool arguments, and sends exact draft once', async () => {
  const base = '/v1/code/sessions/' + code;
  const {client, requests} = fixture({
    [base]: {id: code, title: 'Compiler', session_status: 'running', connection_status: 'connected'},
    [base + '/events?limit=40&sort_order=desc&cursor=a%2Fb']: {next_cursor: 'older', data: [
      {sequence_num: 8, payload: {type: 'assistant', message: {content: [{type: 'tool_use', name: 'Read', input: 'private'}]}}},
      {sequence_num: 7, payload: {type: 'user', message: {content: 'fix tests'}}}]},
    [base + '/events']: {results: [{event_id: 'event1'}]}});
  const session_id = 'code:' + code;
  const page = await client.history({session_id, cursor: 'a/b'});
  assert.deepEqual(page.messages.map(m => m.text), ['fix tests', '[Tool: Read]']);
  assert.equal(page.next_cursor, 'older');
  assert.equal(page.status, 'running / connected');
  await client.deckSend({session_id, message: 'Run tests.'});
  const posts = requests.filter(([, o]) => o.method === 'POST');
  assert.equal(posts.length, 1);
  assert.equal(JSON.parse(posts[0][1].body).events[0].payload.message.content[0].text, 'Run tests.');
});

test('Code sessions list their summary, activity, pin and unread state; a chat\'s star is its pin', async () => {
  const {client} = fixture({
    '/v1/code/sessions?limit=100': {data: [
      {id: code, title: 'A', status_line: 'Fixing tests', worker_status: 'requires_action', tags: ['ui:pinned'], unread: true},
      {id: 'cse_b', title: 'B', worker_status: 'running'}, {id: 'cse_c', title: 'C', worker_status: 'idle', tags: ['x']},
      {id: 'cse_d', title: 'D', status_bucket: 'blocked'}]},
    ['/api/organizations/' + org + '/chat_conversations?limit=100']: [{uuid: chat, name: 'D', is_starred: true}]});
  const read = async kind => JSON.parse((await client.action({action: 'read_conversations', args: {kind}})).semanticResult).sessions;
  assert.deepEqual((await read('code')).map(s => [s.summary, s.activity, s.pinned, s.unread]),
    [['Fixing tests', 'needs_input', true, true], ['', 'running', false, false], ['', 'idle', false, false], ['', 'needs_input', false, false]]);
  const [starred] = await read('chat');
  assert.equal(starred.pinned, true);
  assert.equal('summary' in starred, false);
});

test('Code history names pictures without sending them, and returns the one asked for', async () => {
  const base = '/v1/code/sessions/' + code, image = data => ({type: 'image', source: {type: 'base64', media_type: 'image/png', data}});
  const event = {sequence_num: '7', payload: {type: 'user', message: {content: [
    {type: 'tool_result', content: [{type: 'text', text: 'private'}, image('b25l')]}, image('dHdv')]}}};
  const {client, requests} = fixture({
    [base]: {id: code, title: 'Compiler'},
    [base + '/events?limit=40&sort_order=desc']: {data: [event]},
    [base + '/events?limit=1&sort_order=desc&cursor=8']: {data: [event]},
    [base + '/events?limit=1&sort_order=desc&cursor=9']: {data: [event]}});
  const session_id = 'code:' + code, ask = async args => JSON.parse((await client.action({action: 'read_conversations', args: {kind: 'code', session_id, ...args}})).semanticResult);
  const page = await ask({});
  assert.deepEqual(page.messages.map(m => [m.role, m.text, m.preview, m.images]), [['tool', '[Tool finished]', '', ['7/0', '7/1']]]);
  assert.equal(JSON.stringify(page).includes('dHdv'), false);
  assert.deepEqual(await ask({picture: '7/1'}), {media_type: 'image/png', data: 'dHdv'});
  await assert.rejects(ask({picture: '7/2'}), /no longer available/);
  await assert.rejects(ask({picture: '8/0'}), /no longer available/);
  const before = requests.length;
  await assert.rejects(ask({picture: '../7'}), /Invalid picture/);
  await assert.rejects(ask({kind: 'chat', session_id: 'chat:' + chat, picture: '7/0'}), /Invalid picture/);
  assert.equal(requests.length, before);
});

test('what was said in a Code session is read in one request, up to 200 events at a time', async () => {
  const image = {type: 'image', source: {type: 'base64', media_type: 'image/png', data: 'b25l'}};
  const base = '/v1/code/sessions/' + code, say = (n, type, content) => ({sequence_num: n, payload: {type, message: {content}}});
  const {client, requests} = fixture({[base + '/events?limit=200&sort_order=desc&cursor=9']: {next_cursor: '5', data: [
    say(8, 'assistant', [{type: 'tool_use', name: 'Read'}]), say(7, 'assistant', [{type: 'text', text: 'Done'}]),
    {sequence_num: 6, payload: {type: 'result', result: 'Done'}}, say(5, 'user', 'fix tests'),
    say(4, 'user', [image]), say(3, 'assistant', [image]),
    {sequence_num: 2, payload: {type: 'user', message: {content: [{type: 'tool_result', content: 'ok'}]}, tool_use_result: {attachments: [{isImage: false, path: '/a/app.pbw'}]}}}]}});
  const ask = async events => JSON.parse((await client.action({action: 'read_conversations', args: {kind: 'code', session_id: 'code:' + code, cursor: '9', events}})).semanticResult);
  assert.deepEqual(await ask(200), {next_cursor: '5', newest: '8', messages: [
    {id: '2', role: 'tool', text: '[Tool finished]', preview: '', files: ['app.pbw']},
    {id: '3', role: 'assistant', text: '', preview: '', images: ['3/0']}, {id: '4', role: 'user', text: '', preview: '', images: ['4/0']},
    {id: '5', role: 'user', text: 'fix tests', preview: 'fix tests'}, {id: '7', role: 'assistant', text: 'Done', preview: 'Done'}]});
  assert.equal(requests.length, 1);
  for (const n of [201, 0, 1.5, '50']) await assert.rejects(ask(n), /1 to 200/);
});

test('pictures kept as files, in a chat or sent by a Code session, are named and fetched by id', async () => {
  const chatPath = '/api/organizations/' + org + '/chat_conversations/' + chat + '?tree=True&rendering_mode=messages&render_all_tools=true';
  const requests = [], rows = {
    [chatPath]: {uuid: chat, name: 'P', current_leaf_message_uuid: leaf, chat_messages: [
      {uuid: leaf, sender: 'human', content: [], files: [{file_kind: 'image', file_uuid: fork}, {file_kind: 'document', file_uuid: chat}]}]},
    ['/v1/code/sessions/' + code]: {id: code, title: 'C'},
    ['/v1/code/sessions/' + code + '/events?limit=40&sort_order=desc']: {data: [{sequence_num: 3, payload: {type: 'user',
      message: {content: [{type: 'tool_result', content: 'ok'}]},
      tool_use_result: {attachments: [{isImage: true, file_uuid: leaf, path: '/a/x.png'}, {isImage: false, file_uuid: chat, path: '/a/app.pbw'}]}}}]}};
  const client = createService({getItem: async () => JSON.stringify({org, cookie: 'fixture'})}, async (url, options) => {
    const path = new URL(url).pathname + new URL(url).search;
    requests.push([path, options.headers.Accept, options.responseType]);
    if (path.includes(chat + '/thumbnail')) return {status: 404, headers: new Headers()};
    if (/preview|thumbnail/.test(path)) return {status: 200, headers: new Headers({'content-type': 'image/webp'}), arrayBuffer: async () => Uint8Array.from([82, 73, 70, 70]).buffer};
    return {status: 200, json: async () => rows[path]};
  }, Date.now);
  const ask = async args => JSON.parse((await client.action({action: 'read_conversations', args})).semanticResult);
  assert.deepEqual((await ask({kind: 'chat', session_id: 'chat:' + chat})).messages, [{id: leaf, role: 'human', text: '', preview: '', images: [fork]}]);
  const [sent] = (await ask({kind: 'code', session_id: 'code:' + code})).messages;
  assert.deepEqual([sent.role, sent.images, sent.files], ['tool', [leaf], ['app.pbw']]);
  assert.deepEqual(await ask({kind: 'chat', session_id: 'chat:' + chat, picture: fork}), {media_type: 'image/webp', data: 'UklGRg=='});
  assert.deepEqual(requests.pop(), ['/api/' + org + '/files/' + fork + '/preview', 'image/*', 'arraybuffer']);
  await ask({kind: 'chat', session_id: 'chat:' + chat, picture: fork, small: true});
  assert.equal(requests.pop()[0], '/api/' + org + '/files/' + fork + '/thumbnail');
  const logged = [], error = console.error;
  console.error = line => logged.push(line);
  try { await assert.rejects(ask({kind: 'chat', session_id: 'chat:' + chat, picture: chat, small: true}), /picture is no longer available/); } finally { console.error = error; }
  assert.deepEqual(logged, ['Claude GET /api/:id/files/:id/thumbnail: HTTP 404']);
});

test('terminal settings use the plugin sign-in path and organization picker', async () => {
  const terminal = require('../settings/terminal.cjs');
  const values = new Map();
  const storage = {
    getItem: async key => values.get(key),
    setItem: async (key, value) => values.set(key, value),
    removeItem: async key => values.delete(key)
  };
  const second = '99999999-9999-4999-8999-999999999999';
  const config = terminal.create(storage, async url => {
    assert.equal(new URL(url).pathname, '/api/organizations');
    return {status: 200, json: async () => [{uuid: org, name: 'First'}, {uuid: second, name: 'Second'}]};
  });
  const state = await config({type: 'status'});
  assert.equal(state.configured, false);
  const terminalMessages = [];
  await terminal.apply('connect', state, {
    config: request => { terminalMessages.push(request.type); return config(request); },
    secret: () => 'session_fixture',
    choose: async (name, rows) => { assert.equal(name, 'Organizations'); return rows[1].id; }
  });
  const signedIn = await config({type: 'status'});
  assert.equal(signedIn.organization, second);
  assert.equal('cookie' in signedIn, false);
  assert.deepEqual(terminalMessages, ['connect', 'organization']);
  await terminal.apply('disconnect', signedIn, {config, ask: async () => 'y'});
  assert.equal(values.size, 0);
});

test('deck actions enforce kind and size and use the root parent in an empty chat', async () => {
  const base = '/api/organizations/' + org + '/chat_conversations/' + chat;
  const {client, requests} = fixture({
    [base + '?tree=True&rendering_mode=messages&render_all_tools=true']: {uuid: chat, chat_messages: []},
    ['/api/organizations/' + org + '/mcp/remote_servers_with_connection']: [],
    '/api/account': {settings:{}},
    [base + '/completion']: {}
  });
  const session_id = 'chat:' + chat;
  await assert.rejects(client.action({action:'read_conversations', args:{kind:'code',session_id}}), /Invalid conversation/);
  const reply = message => client.action({action:'reply_to_conversation',args:{session_id,message}});
  await assert.rejects(reply('x'.repeat(801)), /too long/);
  assert.equal(requests.length, 0);
  const result = await client.action({action:'read_conversations', args:{kind:'chat',session_id}});
  assert.deepEqual(JSON.parse(result.semanticResult).messages, []);
  await reply('Hello');
  const posts = requests.filter(([url]) => url === base + '/completion');
  assert.equal(posts.length, 1);
  assert.equal(JSON.parse(posts[0][1].body).parent_message_uuid, '00000000-0000-4000-8000-000000000000');
});
