/** Phần QUẢN LÝ của API Zalo cho Claude: thẻ, ghi chú, đơn, mẫu, ảnh, nhân viên, liên hệ, đồng bộ. Khách không thấy gì. */
import fs from "node:fs";
import { getDb, saveDb, log } from "../store.js";
import * as inbox from "../inbox.js";
import * as zcrm from "../zcrm/index.js";
import { account, target, zaloItem, nameOf, localFile, fail } from "./core.js";
import { campaignBrief } from "./send.js";

const one = (list, id, what) => list.find((x) => x.id === id) || fail(`không tìm thấy ${what} "${id || ""}"`);
/** Thẻ theo id hoặc tên. */
const tagId = (ref) => { const s = String(ref || "").toLowerCase(), t = zcrm.listTags().find((x) => x.id === ref || x.name.toLowerCase() === s); return t?.id || fail(`không có thẻ "${ref || ""}"`); };
const pickAction = (map, b) => (Object.hasOwn(map, b.action || "") ? map[b.action](b) : fail(`action chỉ nhận: ${Object.keys(map).join(", ")}`));
const owner = (key) => target(key).name;
/** Sửa một phần: giữ trường cũ khi không gửi lên (các hàm lưu của app ghi đè toàn bộ). */
const patch = (list, b, what) => { const { action: _a, confirm: _c, ...v } = b; return b.id ? { ...one(list, b.id, what), ...v } : v; };

/* ------------------------------ Tự làm được ------------------------------ */
const CATALOG = {
  tags: () => zcrm.listTags(), templates: () => zcrm.listTemplates(), library: () => zcrm.listLibrary(), staff: () => zcrm.listStaff(),
  banned: () => zcrm.listBanned(), contacts: () => zcrm.listAppContacts(), orderStatus: () => zcrm.ORDER_STATUS,
};
export function catalog({ what = "" } = {}) {
  if (what) return Object.hasOwn(CATALOG, what) ? { [what]: CATALOG[what]() } : fail(`what chỉ nhận: ${Object.keys(CATALOG).join(", ")}`);
  return { tags: zcrm.listTags().map(({ id, name, kind, count }) => ({ id, name, kind, count })), templates: zcrm.listTemplates().map(({ id, title, key, text }) => ({ id, title, key, text: text.slice(0, 80) })), library: zcrm.listLibrary().length, staff: zcrm.listStaff().map(({ id, name, role }) => ({ id, name, role })), banned: zcrm.listBanned().map((x) => x.word), contacts: zcrm.listAppContacts().length, orderStatus: zcrm.ORDER_STATUS };
}
function mark({ itemId, key, status = "read" }) {
  if (!["new", "read", "replied", "ignored"].includes(status)) fail("status chỉ nhận new, read, replied, ignored");
  if (itemId) { zaloItem(itemId); inbox.updateItem(itemId, { status }); return { marked: 1, status }; }
  const t = target(key);
  if (status === "read") return { name: t.name, ...inbox.markThreadRead(t.accountId, t.threadId) };
  if (status === "new") fail("đánh dấu chưa đọc thì chỉ rõ itemId của một tin");
  const open = t.items.filter((x) => !x.fromMe && x.status === "new");
  for (const x of open) inbox.updateItem(x.id, { status });
  return { name: t.name, marked: open.length, status };
}
async function suggest({ itemId, key }) {
  const it = itemId ? zaloItem(itemId) : target(key).items.findLast((x) => !x.fromMe) || fail("cuộc này chưa có tin nào của khách");
  return { itemId: it.id, forMessage: it.text, suggestion: (await inbox.suggestReply(it.id)).suggestion };
}
const CONVERSATION = {
  pin: (t) => zcrm.setPin(t.key, t.group, true), unpin: (t) => zcrm.setPin(t.key, t.group, false),
  mute: (t, b) => zcrm.setMute(t.key, t.group, true, b.duration), unmute: (t) => zcrm.setMute(t.key, t.group, false),
  ai_off: (t) => inbox.setThreadAi(t.accountId, t.threadId, "off"), ai_default: (t) => inbox.setThreadAi(t.accountId, t.threadId, ""),
  alias: (t, b) => (t.group ? fail("chỉ đặt biệt danh cho chat riêng") : zcrm.setAlias(t.accountId, t.threadId, b.alias)),
};
async function conversation(b) {
  if (!Object.hasOwn(CONVERSATION, b.action || "")) fail(`action chỉ nhận: ${Object.keys(CONVERSATION).join(", ")}`);
  const t = target(b.key, b.group);
  return { name: t.name, ...(await CONVERSATION[b.action](t, b)) };
}
const tags = (b) => pickAction({
  create: () => zcrm.createTags({ ...b, names: b.names || [b.name] }),
  update: () => zcrm.updateTag(tagId(b.tag), b),
  reorder: () => zcrm.reorderTags((b.tags || []).map(tagId)),
  assign: () => { const name = owner(b.key); return { name, ...zcrm.toggleThreadTag(b.key, tagId(b.tag), true) }; },
  unassign: () => { const name = owner(b.key); return { name, ...zcrm.toggleThreadTag(b.key, tagId(b.tag), false) }; },
  import: () => zcrm.importZaloLabels(account(b.account).id),
}, b);
const SAVE = {
  note: (b) => { const name = owner(b.key); return { name, notes: zcrm.addNote(b.key, b.text, b.by || "Claude") }; },
  order: (b) => { const name = owner(b.key); return { name, orders: zcrm.saveOrder(b.key, patch(zcrm.threadExtra(b.key).orders, b, "đơn")) }; },
  template: (b) => zcrm.saveTemplate(patch(zcrm.listTemplates(), b, "tin mẫu")),
  staff: (b) => zcrm.saveStaff({ ...patch(zcrm.listStaff(), b, "nhân viên"), ...(b.tags ? { tags: b.tags.map(tagId) } : {}) }),
  contact: (b) => zcrm.saveAppContact({ ...patch(zcrm.listAppContacts(), b, "liên hệ"), ...(b.account ? { accountId: account(b.account).id } : {}) }),
  banned: (b) => zcrm.addBanned(b.words),
  image: (b) => (b.id ? zcrm.updateLibrary(b.id, b) : zcrm.addLibrary((b.files || []).map((p) => { const f = localFile(p); if (f.size > 20 * 1048576) fail(`ảnh quá 20MB: ${f.name}`); return { name: f.name, data: fs.readFileSync(f.path).toString("base64") }; }), b.folder)),
};
const save = ({ type, data = {} }) => (Object.hasOwn(SAVE, type || "") ? SAVE[type](data) : fail(`type chỉ nhận: ${Object.keys(SAVE).join(", ")}`));

/* ------------------------------ Quan hệ, đồng bộ ------------------------------ */
const relations = (b) => pickAction({
  find_phone: async () => { const a = account(b.account), u = await zcrm.findByPhone(a.id, b.phone); return { ...u, key: `${a.id}|${u.uid}` }; },
  status: () => zcrm.friendStatus(account(b.account).id, b.uid),
  requests: () => zcrm.friendRequests(account(b.account).id),
  hidden: async () => (await zcrm.hiddenThreads(account(b.account).id)).map((t) => ({ ...t, name: nameOf(t.id, t.group) })),
  my_qr: () => zcrm.myQr(account(b.account).id),
  log: () => zcrm.contactLog({ accountId: b.account ? account(b.account).id : "", limit: b.limit || 50 }),
}, b);
async function sync({ account: ref, what = "status", auto }) {
  if (what === "auto_phone") {
    if (typeof auto !== "boolean") fail("cần auto true hoặc false");
    getDb().settings.zaloAutoSync = auto; saveDb();
    log("info", `Zalo: ${auto ? "bật" : "tắt"} tự xin điện thoại đồng bộ khi mở lại app`);
  }
  if (["status", "auto_phone"].includes(what)) return { accounts: zcrm.syncOverview(), phone: Object.fromEntries(zcrm.syncOverview().map((a) => [a.id, inbox.zaloSyncState(a.id)])), autoPhoneSync: getDb().settings.zaloAutoSync === true };
  const a = account(ref);
  if (what === "refresh") return inbox.refreshAccount(a.id);
  if (!["all", "contacts", "labels", "info", "pins"].includes(what)) fail("what chỉ nhận status, refresh, all, contacts, labels, info, pins, auto_phone");
  return zcrm.syncAccount(a.id, what);
}
const campaigns = (b) => pickAction({
  list: () => zcrm.listCampaigns().map(campaignBrief),
  get: () => campaignBrief(zcrm.getCampaign(b.id)),
  audience: () => { const a = zcrm.campaignAudience(filter(b)); return { total: a.length, sample: a.slice(0, 50) }; },
  save: () => campaignBrief(zcrm.saveCampaign({ ...(b.id ? campaignInput(zcrm.getCampaign(b.id)) : {}), ...b, ...filter(b) })),
  pause: () => campaignBrief(zcrm.setCampaignStatus(b.id, "pause")),
}, b);
const campaignInput = ({ name, text, imageIds, perHour, filter: f }) => ({ name, text, imageIds, perHour, ...f });
function filter(b) {
  const old = b.id ? zcrm.getCampaign(b.id).filter : {};
  return { ...old, accountId: b.account || !old.accountId ? account(b.account).id : old.accountId, ...(b.tags ? { tagIds: b.tags.map(tagId) } : {}), ...(b.kind ? { kind: b.kind } : {}), ...(b.match ? { match: b.match } : {}), ...(b.q !== undefined ? { q: b.q } : {}) };
}
const scheduled = ({ key = "", cancelId = "" } = {}) => {
  if (cancelId) { const s = one(zcrm.listScheduled(), cancelId, "tin hẹn giờ"); if (s.status !== "cho") fail("tin này đã gửi hoặc đã huỷ"); zcrm.cancelScheduled(cancelId); }
  return zcrm.listScheduled(key).filter((s) => s.platform !== "facebook").slice(-100);
};

export const FREE_ACTIONS = { catalog, mark, suggest, conversation, tags, save, relations, sync, campaigns, scheduled, stickers: (b) => zcrm.searchStickers(account(b.account).id, b.q) };

/* ---------------------- Xoá / gộp: phải xác nhận ---------------------- */
const DELETE = {
  tag: { show: (b) => { const t = one(zcrm.listTags(), tagId(b.id), "thẻ"); return { name: t.name, usedBy: t.count }; }, run: (b) => zcrm.deleteTag(tagId(b.id)) },
  note: { show: (b) => ({ customer: owner(b.key), text: one(zcrm.threadExtra(b.key).notes, b.id, "ghi chú").text }), run: (b) => zcrm.deleteNote(b.key, b.id) },
  order: { show: (b) => { const o = one(zcrm.threadExtra(b.key).orders, b.id, "đơn"); return { customer: owner(b.key), title: o.title, amount: o.amount }; }, run: (b) => zcrm.deleteOrder(b.key, b.id) },
  template: { show: (b) => ({ title: one(zcrm.listTemplates(), b.id, "tin mẫu").title }), run: (b) => zcrm.deleteTemplate(b.id) },
  image: { show: (b) => ({ name: one(zcrm.listLibrary(), b.id, "ảnh").name }), run: (b) => zcrm.deleteLibrary(b.id) },
  staff: { show: (b) => ({ name: one(zcrm.listStaff(), b.id, "nhân viên").name }), run: (b) => zcrm.deleteStaff(b.id) },
  contact: { show: (b) => ({ name: one(zcrm.listAppContacts(), b.id, "liên hệ").name }), run: (b) => zcrm.deleteAppContact(b.id) },
  banned: { show: (b) => ({ word: one(zcrm.listBanned(), b.id, "từ khoá cấm").word, note: "bỏ từ này thì tin có chứa nó sẽ gửi đi được" }), run: (b) => zcrm.deleteBanned(b.id) },
};
export const DELETE_ACTIONS = {
  delete: {
    preview(b) { if (!Object.hasOwn(DELETE, b.type || "")) fail(`type chỉ nhận: ${Object.keys(DELETE).join(", ")}`); return { do: "xoá", type: b.type, id: b.id, ...DELETE[b.type].show(b) }; },
    run: (b) => DELETE[b.type].run(b),
  },
  "merge-tags": {
    preview(b) { const all = zcrm.listTags(), from = one(all, tagId(b.from), "thẻ"), to = one(all, tagId(b.to), "thẻ"); if (from.id === to.id) fail("chọn hai thẻ khác nhau"); return { do: "chuyển mọi cuộc từ thẻ này sang thẻ kia", from: from.name, to: to.name, conversations: from.count }; },
    run: (b) => zcrm.moveTag(tagId(b.from), tagId(b.to)),
  },
};
