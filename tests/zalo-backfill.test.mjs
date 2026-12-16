import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

process.env.REVID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'socialai-zfill-'));
const { getDb, flushDb } = await import('../src/store.js');
const inbox = await import('../src/inbox.js');
const { zalo } = await import('../src/inbox/shared.js');
const { createBackfill, maxId } = await import('../src/inbox/zalo-backfill.js');
const { syncedParts, reactionChanges } = await import('../src/zalo-msg.js');

const ACC = 'acc_z', OWN = '999';
const d = getDb();
d.accounts = [{ id: ACC, platform: 'zalo', label: 'Z' }];
const NOW = Date.now();
const gid = (n) => String(8600000000000n + BigInt(n));
const raw = (n, over = {}) => ({ type: 0, threadId: 'u1', isSelf: false, data: { msgId: gid(n), cliMsgId: String(1000 + n), uidFrom: 'u1', dName: 'Khách', content: `tin ${n}`, msgType: 'webchat', ts: String(NOW - 3600_000 + n * 1000), ...over } });

/** Máy chủ Zalo giả: 50 mục mỗi lượt, cũ trước, sau mốc; không có mốc thì từ đầu kho. */
class FakeListener extends EventEmitter {
  store = { 0: [], 1: [] }; reacts = { 0: [], 1: [] }; asked = [];
  page(list, last) { return list.filter((m) => !last || BigInt(m.data.msgId) > BigInt(last)).slice(0, 50); }
  requestOldMessages(type, last = null) { this.asked.push([type, last]); setImmediate(() => this.emit('old_messages', this.page(this.store[type], last), type)); }
  requestOldReactions(type, last = null) { setImmediate(() => this.emit('old_reactions', this.page(this.reacts[type], last), type === 1)); }
}
const make = (listener, cursors, extra = {}) => {
  const got = [];
  const fill = createBackfill({ listener, cursors, save() {}, firstCursor: () => '', gap: 0, timeout: 50, onReactions() {}, onMessage: (m) => { if (got.includes(m.data.msgId)) return false; got.push(m.data.msgId); return true; }, ...extra });
  return { fill, got };
};

test('tắt app, khách gửi 280 tin: bật lại lấy đủ, gồm cả khúc đầu', async () => {
  const l = new FakeListener(), cursors = { user: gid(100) };
  l.store[0] = Array.from({ length: 380 }, (_, i) => raw(i + 1));
  const { fill, got } = make(l, cursors);
  const p = fill.run();
  got.push(gid(381)); l.store[0].push(raw(381)); // tin trực tiếp tới ngay lúc vừa nối lại
  const r = await p;
  assert.equal(r.user.added, 280);
  assert.equal(got.filter((x) => x !== gid(381))[0], gid(101));
  assert.equal(cursors.user, gid(381));
  assert.deepEqual(l.asked[0], [0, gid(100)]);
});

test('chưa có mốc lưu thì dùng tin mới nhất trong kho; mốc chat riêng và nhóm tách nhau', async () => {
  const l = new FakeListener(), cursors = {};
  const { fill } = make(l, cursors, { firstCursor: (t) => (t ? gid(7) : gid(5)) });
  await fill.run();
  assert.deepEqual(l.asked, [[0, gid(5)], [1, gid(7)]]);
  assert.equal(cursors.user, gid(5));
  assert.equal(cursors.group, gid(7));
});

test('máy chủ im lặng: dừng, giữ nguyên mốc; chạm trần thì báo và lượt sau lấy tiếp', async () => {
  const dead = new FakeListener(); dead.requestOldMessages = () => {}; dead.requestOldReactions = () => {};
  const c1 = { user: gid(1) };
  assert.equal((await make(dead, c1).fill.run()).user.ok, false);
  assert.equal(c1.user, gid(1));
  const l = new FakeListener(), c2 = { user: gid(1) };
  l.store[0] = Array.from({ length: 2100 }, (_, i) => raw(i + 1));
  const { fill, got } = make(l, c2);
  assert.equal((await fill.run()).user.truncated, true);
  await fill.run();
  assert.equal(got.length, 2099);
});

test('lỗi đọc câu trả lời khi đang bù không làm ngắt kết nối; lỗi mạng thì vẫn ngắt', async () => {
  const l = new FakeListener(); let fill;
  l.requestOldReactions = () => setImmediate(() => assert.equal(fill.failed(new TypeError('x')), true));
  fill = make(l, {}).fill;
  await fill.run();
  assert.equal(fill.failed(new TypeError('x')), false);
});

test('mã tin so bằng BigInt', () => assert.equal(maxId(['9007199254740993', '9007199254740992', '0', undefined]), '9007199254740993'));

test('cảm xúc lấy bù có nội dung dạng chuỗi vẫn đọc được', () => {
  const r = { isSelf: false, data: { uidFrom: 'u1', content: JSON.stringify({ rType: 5, rIcon: '/-heart', rMsg: [{ gMsgID: gid(1) }] }) } };
  assert.deepEqual(reactionChanges(r), [{ msgId: gid(1), who: 'u1', icon: '/-heart' }]);
});

test('tin điện thoại: ảnh, tệp, sticker, trích dẫn', () => {
  const at = (o) => ({ meta: { attachs: [o] } });
  assert.equal(syncedParts({ msgType: 4, content: '', ...at({ href: 'https://x/a', thumb: 'https://x/t' }) }).media.type, 'photo');
  assert.deepEqual(syncedParts({ msgType: 22, content: '', ...at({ href: 'https://x/f', title: 'gia.pdf' }) }).media, { type: 'file', url: 'https://x/f', name: 'gia.pdf' });
  assert.deepEqual(syncedParts({ msgType: 10, content: '[^11190,34840^]' }).media, { type: 'sticker', id: 34840, catId: 11190 });
  const q = syncedParts({ msgType: 0, content: 'ok', meta: { attachs: [], quote: { msg: 'giá?', fromD: 'A', ownerId: '1', globalMsgId: '5' } } });
  assert.equal(q.text, 'ok'); assert.equal(q.quote.text, 'giá?'); assert.equal(q.media, undefined);
  assert.equal(syncedParts({ msgType: 0, content: '[Thông báo] nghỉ' }).text, '[Thông báo] nghỉ');
});

test('lưu tin điện thoại: giữ hai tin giống nhau, bổ sung ảnh cho tin cũ bị trống, không lưu hai bản', () => {
  d.inbox = [];
  const c = { threadId: 'u1', type: 0 }, items = [], o = { own: OWN, who: 'Khách', items };
  const m = (n, over) => ({ msgId: gid(n), cliMsgId: String(1000 + n), uidFrom: 'u1', ts: NOW - 60_000, msgType: 0, content: 'alo', ...over });
  assert.equal(inbox.saveSyncedMessage(ACC, c, m(1), o), 'added');
  assert.equal(inbox.saveSyncedMessage(ACC, c, m(2), o), 'added');
  assert.equal(inbox.saveSyncedMessage(ACC, c, m(2), o), '');
  const old = { id: 'i', key: `zl:${ACC}:${gid(3)}`, accountId: ACC, platform: 'zalo', threadId: 'u1', threadType: 0, text: '', at: new Date(NOW).toISOString() };
  d.inbox.push(old); items.push(old);
  assert.equal(inbox.saveSyncedMessage(ACC, c, m(3, { msgType: 4, content: '', meta: { attachs: [{ href: 'https://x/a.jpg' }] } }), o), 'fixed');
  assert.equal(old.media.type, 'photo');
  assert.equal(d.inbox.length, 3);
});

test('bù nhóm: đi lùi tới tin đã có, kể cả khi tin mới nhất đã nhận trực tiếp', async () => {
  const g = (n) => ({ ...raw(n), type: 1, threadId: 'g1' });
  const all = Array.from({ length: 130 }, (_, i) => g(i + 1));
  d.inbox = [1, 130].map((n) => ({ id: `i${n}`, key: `zl:${ACC}:${gid(n)}`, accountId: ACC, platform: 'zalo', threadId: 'g1', threadType: 1, text: 'x', at: new Date(NOW).toISOString() }));
  let calls = 0;
  zalo.set(ACC, { status: 'trực tuyến', ownId: OWN, api: { getCloudMessage: async (_g, cur) => {
    calls++;
    const list = all.filter((m) => !cur || BigInt(m.data.msgId) < BigInt(cur)).slice(-50).reverse();
    return { groupMsgs: list, lastMsgId: list.at(-1)?.data.msgId, hasMore: 1, isOld: 0 };
  } } });
  const r = await inbox.zaloCatchUp(ACC, { pause: 0 });
  assert.equal(r.added, 128);
  assert.equal(calls, 3);
  assert.equal(inbox.latestZaloId(ACC, 1), gid(130)); // tin lấy bù không tính vào mốc
  zalo.clear();
});

test.after(() => flushDb());
