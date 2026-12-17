/** MCP Zalo → HTTP → app, với kho dữ liệu tạm và Zalo giả: không chạm tài khoản thật. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'socialai-zmcp-'));
process.env.REVID_DATA_DIR = path.join(TMP, 'data');
const { getDb, flushDb } = await import('../src/store.js');
const { zalo } = await import('../src/inbox/shared.js');
const { handleRequest } = await import('../src/app.js');
const { apiKey } = await import('../src/claude-api.js');

const A = 'acc_z', LAN = '111', LAN2 = '222', NHOM = '333';
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
let n = 0;
const item = (threadId, author, text, min, over = {}) => ({ id: `inb_${++n}`, key: `zl:${A}:${9000 + n}`, platform: 'zalo', kind: 'message', accountId: A, threadId, threadType: 0, author, text, at: ago(min), createdAt: ago(min), status: 'new', fromMe: false, ...over });
const d = getDb();
d.accounts = [{ id: A, platform: 'zalo', label: 'Shop' }];
d.zaloNames = { [`u:${LAN}`]: { name: 'Lan Nguyễn', at: ago(0) }, [`u:${LAN2}`]: { name: 'Lân Trần', at: ago(0) }, [`g:${NHOM}`]: { name: 'Nhóm Khách sỉ', at: ago(0) } };
d.zaloContacts = { [A]: { friends: [{ id: LAN, name: 'Lan Nguyễn', phone: '0901234567' }, { id: LAN2, name: 'Lân Trần' }, { id: '444', name: 'Đặng Hoà' }], groups: [{ id: NHOM, name: 'Nhóm Khách sỉ', members: 9 }], at: ago(0) } };
const ly1 = item(LAN, 'Lan', 'Cho em hỏi báo giá áo', 30), ly2 = item(LAN, 'Lan', 'Còn size M không ạ', 20);
d.inbox = [ly2, ly1, item(LAN2, 'Lân', 'ok anh', 50), item(NHOM, 'Tú', 'https://x.vn/rao', 10, { threadType: 1 })];

const sent = [];
const rec = (name) => async (...a) => { sent.push([name, ...a]); return {}; };
const api = Object.fromEntries(['sendMessage', 'sendSticker', 'sendCard', 'addReaction', 'sendFriendRequest', 'blockUser', 'setPinnedConversations', 'createGroup'].map((k) => [k, rec(k)]));
zalo.set(A, { api, status: 'trực tuyến', ownId: '999', catchAt: Date.now() });

const server = http.createServer(handleRequest);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
apiKey();
const mcp = spawn(process.execPath, [fileURLToPath(new URL('../mcp/zalo-mcp.mjs', import.meta.url))], { env: { ...process.env, SOCIALAI_URL: base, SOCIALAI_KEY_FILE: path.join(process.env.REVID_DATA_DIR, 'claude-api.json') }, stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
readline.createInterface({ input: mcp.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); waiting.delete(m.id); });
let rid = 0;
const rpc = (method, params) => new Promise((r) => { const id = ++rid; waiting.set(id, r); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
const text = async (name, args = {}) => (await rpc('tools/call', { name, arguments: args })).result.content[0].text;
const json = async (name, args) => { const t = await text(name, args); try { return JSON.parse(t); } catch { throw new Error(`${name}: ${t}`); } };
const key = (t) => `${A}|${t}`;
after(() => { mcp.kill(); server.close(); server.closeAllConnections(); flushDb(); setTimeout(() => { fs.rmSync(TMP, { recursive: true, force: true }); process.exit(); }, 300); });

test('danh sách tool: việc khách nhìn thấy đều có confirm', async () => {
  const { tools } = (await rpc('tools/list')).result;
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length);
  for (const t of tools) assert.equal(!!t.annotations.destructiveHint, !!t.inputSchema.properties.confirm, t.name);
});
test('thiếu khoá thì bị từ chối', async () => {
  const r = await fetch(`${base}/api/claude/zalo-app/inbox`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 401);
});
test('hộp thư: lần đầu là tin mới, lần sau là còn treo; nhóm rao gộp riêng', async () => {
  const a = await text('zalo_inbox');
  assert.match(a, /== 2 cuộc có tin mới, 0 cuộc còn treo/);
  assert.match(a, /tin rao: Nhóm Khách sỉ/);
  assert.match(await text('zalo_inbox'), /== 0 cuộc có tin mới, 2 cuộc còn treo/);
});
test('tìm tên: đúng dấu trước, bỏ dấu sau, theo số điện thoại', async () => {
  const ly = await text('zalo_thread', { name: 'lan' });
  assert.match(ly, /^Lan Nguyễn \[riêng\] · 2 chưa xử lý/);
  assert.match(await text('zalo_find', { q: 'dang hoa' }), /Đặng Hoà/);
  assert.match(await text('zalo_find', { q: '+84 901 234 567' }), /Lan Nguyễn/);
  assert.match(await text('zalo_search', { q: 'bao gia' }), /1 tin khớp/);
});
test('gửi: xem trước không gửi; đúng mã mới gửi; mã chỉ dùng một lần', async () => {
  const msg = { key: key(LAN), text: 'Dạ còn ạ' };
  const p = await json('zalo_send', msg);
  assert.equal(p.needConfirm, true); assert.equal(p.preview.to, 'Lan Nguyễn'); assert.equal(sent.length, 0);
  // đổi nội dung sau khi duyệt → không gửi, mã cũ cũng hết dùng
  assert.equal((await json('zalo_send', { ...msg, text: 'khác', confirm: p.confirm })).needConfirm, true);
  assert.equal((await json('zalo_send', { ...msg, confirm: p.confirm })).needConfirm, true);
  assert.equal(sent.length, 0);
  const p2 = await json('zalo_send', msg);
  assert.equal((await json('zalo_send', { ...msg, confirm: p2.confirm })).sent, true);
  assert.deepEqual(sent.at(-1), ['sendMessage', 'Dạ còn ạ', LAN, 0]);
  assert.equal(ly2.status, 'replied'); assert.equal(ly1.status, 'read'); assert.equal(ly2.reply.by, 'claude');
  assert.equal((await json('zalo_send', { ...msg, confirm: p2.confirm })).needConfirm, true);
  assert.equal(sent.length, 1);
});
test('khách nhắn thêm sau khi xem trước thì phải xem lại', async () => {
  const msg = { key: key(LAN), text: 'Vâng' }, p = await json('zalo_send', msg);
  const late = item(LAN, 'Lan', 'À thôi em đổi ý', 0); getDb().inbox.unshift(late);
  const r = await json('zalo_send', { ...msg, confirm: p.confirm });
  assert.equal(r.needConfirm, true); assert.match(r.preview.lastFromThem.text, /đổi ý/); assert.equal(sent.length, 1);
});
test('trích dẫn, người chưa từng nhắn, và tin mẫu', async () => {
  const go = async (a) => json('zalo_send', { ...a, confirm: (await json('zalo_send', a)).confirm });
  await go({ key: key(LAN), text: 'M còn 2 cái', quoteId: ly2.id });
  assert.equal(sent.at(-1)[1].quote.content, 'Còn size M không ạ');
  const tpl = await json('zalo_save', { type: 'template', data: { title: 'Chào', key: 'chao', text: 'Chào {{name}}' } });
  await go({ key: key('444'), templateId: tpl.id });
  assert.deepEqual(sent.at(-1), ['sendMessage', 'Chào Đặng Hoà', '444', 0]);
  assert.match(await text('zalo_send', { key: key(LAN2), text: 'x', quoteId: ly2.id }), /không thuộc cuộc/);
});
test('tệp: gửi được tệp thường, chặn .env và dữ liệu app kể cả qua liên kết', async () => {
  const f = path.join(TMP, 'gia.pdf'); fs.writeFileSync(f, '%PDF-1');
  const a = { key: key(LAN2), files: [f] }, p = await json('zalo_send', a);
  assert.equal(p.preview.files[0].name, 'gia.pdf');
  await json('zalo_send', { ...a, confirm: p.confirm });
  assert.equal(sent.at(-1)[1].attachments[0].filename, 'gia.pdf');
  const link = path.join(TMP, 'anh.txt'); fs.symlinkSync(path.join(process.env.REVID_DATA_DIR, 'claude-api.json'), link);
  const env = path.join(TMP, '.env'); fs.writeFileSync(env, 'K=1');
  for (const bad of [link, env]) assert.match(await text('zalo_send', { key: key(LAN2), files: [bad] }), /không gửi tệp này/);
});
test('từ khoá cấm chặn ngay ở bước xem trước', async () => {
  await json('zalo_save', { type: 'banned', data: { words: ['cọc trước'] } });
  assert.match(await text('zalo_send', { key: key(LAN), text: 'Chị CỌC TRƯỚC nhé' }), /từ khoá cấm/);
});
test('sticker, cảm xúc, kết bạn, tạo nhóm', async () => {
  for (const [tool, a, fn] of [
    ['zalo_send_special', { key: key(LAN), kind: 'sticker', sticker: { id: 1, cateId: 2, type: 7 } }, 'sendSticker'],
    ['zalo_react', { itemId: ly2.id, emoji: '❤️' }, 'addReaction'],
    ['zalo_friend', { action: 'send', uid: '555' }, 'sendFriendRequest'],
    ['zalo_group_create', { name: 'Đội', members: [LAN, LAN2] }, 'createGroup'],
  ]) {
    const before = sent.length, p = await json(tool, a);
    assert.equal(p.needConfirm, true, tool); assert.equal(sent.length, before, tool);
    await json(tool, { ...a, confirm: p.confirm });
    assert.equal(sent.at(-1)[0], fn);
  }
});
test('thẻ, ghi chú, đơn (sửa một phần), hẹn giờ, xoá', async () => {
  await json('zalo_tags', { action: 'create', name: 'VIP' });
  await json('zalo_tags', { action: 'assign', key: key(LAN), tag: 'vip' });
  await json('zalo_save', { type: 'note', data: { key: key(LAN), text: 'Thích màu đen' } });
  const { orders: [o] } = await json('zalo_save', { type: 'order', data: { key: key(LAN), title: 'Áo', qty: 2, amount: 300000 } });
  const { orders: [o2] } = await json('zalo_save', { type: 'order', data: { key: key(LAN), id: o.id, status: 'da-giao' } });
  assert.deepEqual([o2.title, o2.qty, o2.amount, o2.status], ['Áo', 2, 300000, 'da-giao']);
  const s = { key: key(LAN), text: 'Nhắc lịch', at: new Date(Date.now() + 3600_000).toISOString() };
  const sch = await json('zalo_schedule', { ...s, confirm: (await json('zalo_schedule', s)).confirm });
  assert.match(await text('zalo_thread', { key: key(LAN) }), /thẻ: VIP[\s\S]*Thích màu đen[\s\S]*Áo · SL 2[\s\S]*hẹn gửi/);
  assert.equal((await json('zalo_scheduled', { cancelId: sch.id })).at(-1).status, 'huy');
  const del = { type: 'order', id: o.id, key: key(LAN) }, p = await json('zalo_delete', del);
  assert.equal(p.preview.title, 'Áo');
  await json('zalo_delete', { ...del, confirm: p.confirm });
  assert.deepEqual(getDb().zcrm.orders, {});
});
test('chiến dịch: lưu nháp tự do, sửa giữ bộ lọc, chạy phải xác nhận', async () => {
  const c = await json('zalo_campaign', { action: 'save', name: 'Tết', text: 'Chào {{name}}', tags: ['VIP'], perHour: 10 });
  assert.deepEqual([c.total, c.status, c.sample], [1, 'nhap', ['Lan Nguyễn']]);
  const c2 = await json('zalo_campaign', { action: 'save', id: c.id, text: 'Hi {{name}}' });
  assert.deepEqual([c2.total, c2.name, c2.perHour, c2.text], [1, 'Tết', 10, 'Hi {{name}}']);
  const run = { id: c.id, action: 'start' }, p = await json('zalo_campaign_run', run);
  assert.equal(p.preview.recipients, 1); assert.equal(getDb().zcrm.campaigns[0].status, 'nhap');
  assert.equal((await json('zalo_campaign_run', { ...run, confirm: p.confirm })).status, 'running');
  assert.equal((await json('zalo_campaign', { action: 'pause', id: c.id })).status, 'tam-dung');
});
test('các tool đọc và cài đặt còn lại chạy được', async () => {
  assert.equal((await json('zalo_accounts'))[0].live, 'trực tuyến');
  assert.ok((await json('zalo_catalog')).tags.length);
  assert.equal((await json('zalo_conversation', { key: key(LAN), action: 'pin' })).pinned, true);
  assert.equal((await json('zalo_mark', { key: key(LAN2), status: 'ignored' })).status, 'ignored');
  assert.ok((await json('zalo_sync', { what: 'status' })).accounts.length);
  assert.deepEqual((await json('zalo_skip', { add: ['Nhóm Khách sỉ'] })).skip.at(-1), 'Nhóm Khách sỉ');
  assert.match(await text('zalo_image', { itemId: ly2.id }), /không có ảnh/);
  assert.match(await text('zalo_catalog', { what: 'constructor' }), /what chỉ nhận/);
});
