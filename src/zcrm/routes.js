/**
 * Route HTTP của Quản lý Zalo (/api/zcrm/*). Tách khỏi src/app.js để app.js không phình thêm;
 * app.js chỉ gọi registerZcrmRoutes(route, readJson).
 */
import { getDb, saveDb, log } from "../store.js";

const zc = () => import("./index.js");
const zq = (req) => new URL(req.url, "http://x").searchParams;

export function registerZcrmRoutes(route, readJson) {
  route("GET", /^\/api\/zcrm\/state$/, async () => (await zc()).chatState());
  route("GET", /^\/api\/zcrm\/tags$/, async () => (await zc()).listTags());
  route("POST", /^\/api\/zcrm\/tags$/, async (req) => (await zc()).createTags(await readJson(req)));
  route("POST", /^\/api\/zcrm\/tags\/reorder$/, async (req) => (await zc()).reorderTags((await readJson(req)).ids || []));
  route("POST", /^\/api\/zcrm\/tags\/move$/, async (req) => { const b = await readJson(req); return (await zc()).moveTag(String(b.from || ""), String(b.to || "")); });
  route("PATCH", /^\/api\/zcrm\/tags\/([\w-]+)$/, async (req, [tid]) => (await zc()).updateTag(tid, await readJson(req)));
  route("DELETE", /^\/api\/zcrm\/tags\/([\w-]+)$/, async (_r, [tid]) => (await zc()).deleteTag(tid));
  route("POST", /^\/api\/zcrm\/thread-tag$/, async (req) => { const b = await readJson(req); return (await zc()).toggleThreadTag(String(b.key || ""), String(b.tagId || ""), b.on); });
  route("GET", /^\/api\/zcrm\/templates$/, async () => (await zc()).listTemplates());
  route("POST", /^\/api\/zcrm\/templates$/, async (req) => (await zc()).saveTemplate(await readJson(req)));
  route("POST", /^\/api\/zcrm\/templates\/([\w-]+)\/used$/, async (_r, [tid]) => (await zc()).useTemplate(tid));
  route("DELETE", /^\/api\/zcrm\/templates\/([\w-]+)$/, async (_r, [tid]) => (await zc()).deleteTemplate(tid));
  route("GET", /^\/api\/zcrm\/library$/, async () => (await zc()).listLibrary());
  route("POST", /^\/api\/zcrm\/library$/, async (req) => { const b = await readJson(req); return (await zc()).addLibrary(b.files || [], b.folder || ""); });
  route("GET", /^\/api\/zcrm\/library\/([\w-]+)\/file$/, async (_r, [iid]) => (await zc()).libraryFile(iid));
  route("PATCH", /^\/api\/zcrm\/library\/([\w-]+)$/, async (req, [iid]) => (await zc()).updateLibrary(iid, await readJson(req)));
  route("DELETE", /^\/api\/zcrm\/library\/([\w-]+)$/, async (_r, [iid]) => (await zc()).deleteLibrary(iid));
  route("GET", /^\/api\/zcrm\/banned$/, async () => (await zc()).listBanned());
  route("POST", /^\/api\/zcrm\/banned$/, async (req) => (await zc()).addBanned((await readJson(req)).words));
  route("DELETE", /^\/api\/zcrm\/banned\/([\w-]+)$/, async (_r, [bid]) => (await zc()).deleteBanned(bid));
  route("GET", /^\/api\/zcrm\/staff$/, async () => (await zc()).listStaff());
  route("POST", /^\/api\/zcrm\/staff$/, async (req) => (await zc()).saveStaff(await readJson(req)));
  route("DELETE", /^\/api\/zcrm\/staff\/([\w-]+)$/, async (_r, [sid]) => (await zc()).deleteStaff(sid));
  route("GET", /^\/api\/zcrm\/thread$/, async (req) => (await zc()).threadExtra(zq(req).get("key")));
  route("POST", /^\/api\/zcrm\/notes$/, async (req) => { const b = await readJson(req); return (await zc()).addNote(b.key, b.text, b.by); });
  route("POST", /^\/api\/zcrm\/notes\/delete$/, async (req) => { const b = await readJson(req); return (await zc()).deleteNote(b.key, String(b.id || "")); });
  route("POST", /^\/api\/zcrm\/orders$/, async (req) => { const b = await readJson(req); return (await zc()).saveOrder(b.key, b); });
  route("POST", /^\/api\/zcrm\/orders\/delete$/, async (req) => { const b = await readJson(req); return (await zc()).deleteOrder(b.key, String(b.id || "")); });
  route("GET", /^\/api\/zcrm\/contacts$/, async () => (await zc()).listAppContacts());
  route("POST", /^\/api\/zcrm\/contacts$/, async (req) => (await zc()).saveAppContact(await readJson(req)));
  route("DELETE", /^\/api\/zcrm\/contacts\/([\w-]+)$/, async (_r, [cid]) => (await zc()).deleteAppContact(cid));
  route("GET", /^\/api\/zcrm\/contact-log$/, async (req) => (await zc()).contactLog({ accountId: zq(req).get("accountId") || "", limit: zq(req).get("limit") || 300 }));
  route("POST", /^\/api\/zcrm\/find-phone$/, async (req) => { const b = await readJson(req); return (await zc()).findByPhone(String(b.accountId || ""), b.phone); });
  route("POST", /^\/api\/zcrm\/friend-status$/, async (req) => { const b = await readJson(req); return (await zc()).friendStatus(String(b.accountId || ""), b.uid); });
  route("POST", /^\/api\/zcrm\/friend-request$/, async (req) => { const b = await readJson(req); return (await zc()).sendFriendRequest(String(b.accountId || ""), b.uid, b.msg, b.name); });
  route("POST", /^\/api\/zcrm\/friend-undo$/, async (req) => { const b = await readJson(req); return (await zc()).undoFriendRequest(String(b.accountId || ""), b.uid, b.name); });
  route("POST", /^\/api\/zcrm\/friend-accept$/, async (req) => { const b = await readJson(req); return (await zc()).acceptFriend(String(b.accountId || ""), b.uid, b.name); });
  route("GET", /^\/api\/zcrm\/friend-requests\/([\w-]+)$/, async (_r, [aid]) => (await zc()).friendRequests(aid));
  route("GET", /^\/api\/zcrm\/hidden\/([\w-]+)$/, async (_r, [aid]) => (await zc()).hiddenThreads(aid));
  route("POST", /^\/api\/zcrm\/alias$/, async (req) => { const b = await readJson(req); return (await zc()).setAlias(String(b.accountId || ""), b.uid, b.alias); });
  route("POST", /^\/api\/zcrm\/pin$/, async (req) => { const b = await readJson(req); return (await zc()).setPin(b.key, !!b.group, !!b.on); });
  route("POST", /^\/api\/zcrm\/mute$/, async (req) => { const b = await readJson(req); return (await zc()).setMute(b.key, !!b.group, !!b.on, b.duration); });
  route("POST", /^\/api\/zcrm\/group$/, async (req) => { const b = await readJson(req); return (await zc()).createGroup(String(b.accountId || ""), b.name, b.members); });
  route("POST", /^\/api\/zcrm\/block$/, async (req) => { const b = await readJson(req); return (await zc()).blockUser(String(b.accountId || ""), b.uid, b.on !== false, b.name); });
  route("POST", /^\/api\/zcrm\/stickers$/, async (req) => { const b = await readJson(req); return (await zc()).searchStickers(String(b.accountId || ""), b.q); });
  route("POST", /^\/api\/zcrm\/sticker$/, async (req) => { const b = await readJson(req); return (await zc()).sendSticker(b.key, !!b.group, b.sticker || {}); });
  route("POST", /^\/api\/zcrm\/card$/, async (req) => { const b = await readJson(req); return (await zc()).sendCard(b.key, !!b.group, String(b.userId || ""), b.phone); });
  route("GET", /^\/api\/zcrm\/qr\/([\w-]+)$/, async (_r, [aid]) => (await zc()).myQr(aid));
  route("POST", /^\/api\/zcrm\/qr-send$/, async (req) => { const b = await readJson(req); return (await zc()).sendMyQr(b.key, !!b.group); });
  route("GET", /^\/api\/zcrm\/scheduled$/, async (req) => (await zc()).listScheduled(zq(req).get("key") || ""));
  route("POST", /^\/api\/zcrm\/scheduled$/, async (req) => (await zc()).scheduleMessage(await readJson(req)));
  route("POST", /^\/api\/zcrm\/messenger\/images$/, async (req) => (await zc()).sendMessengerImages(await readJson(req)));
  route("DELETE", /^\/api\/zcrm\/scheduled\/([\w-]+)$/, async (_r, [sid]) => (await zc()).cancelScheduled(sid));
  // Từng tin trong khung chat: cảm xúc, sticker, ảnh để copy, tải thêm tin cũ.
  route("GET", /^\/api\/zcrm\/reactions$/, async () => (await zc()).reactionList());
  route("POST", /^\/api\/zcrm\/react$/, async (req) => { const b = await readJson(req); return (await zc()).react(String(b.itemId || ""), b.icon); });
  route("GET", /^\/api\/zcrm\/sticker-img\/([\w-]+)\/(\d{1,12})$/, async (_r, [aid, sid]) => (await zc()).stickerImage(aid, sid));
  route("GET", /^\/api\/zcrm\/img$/, async (req) => (await zc()).imageProxy(zq(req).get("url")));
  route("POST", /^\/api\/zcrm\/more-history$/, async (req) => { const b = await readJson(req); return (await zc()).moreHistory(b.key, b.cursor || {}); });
  route("GET", /^\/api\/zcrm\/sync$/, async () => (await zc()).syncOverview());
  // Tự xin điện thoại đồng bộ tin chat riêng khi app mở lại sau >10 phút (mặc định tắt, giống Zalo Web).
  route("GET", /^\/api\/zcrm\/sync-settings$/, async () => ({ autoPhoneSync: getDb().settings.zaloAutoSync === true }));
  route("PATCH", /^\/api\/zcrm\/sync-settings$/, async (req) => {
    const b = await readJson(req);
    if (b.autoPhoneSync !== undefined) { getDb().settings.zaloAutoSync = !!b.autoPhoneSync; saveDb(); log("info", `Zalo: ${b.autoPhoneSync ? "bật" : "tắt"} tự xin điện thoại đồng bộ khi mở lại app`); }
    return { autoPhoneSync: getDb().settings.zaloAutoSync === true };
  });
  route("POST", /^\/api\/zcrm\/sync\/([\w-]+)$/, async (req, [aid]) => (await zc()).syncAccount(aid, (await readJson(req).catch(() => ({}))).what || "all"));
  route("GET", /^\/api\/zcrm\/accounts\.csv$/, async () => (await zc()).accountsCsv());
  route("GET", /^\/api\/zcrm\/campaigns$/, async () => (await zc()).listCampaigns());
  route("POST", /^\/api\/zcrm\/campaigns\/audience$/, async (req) => { const a = (await zc()).campaignAudience(await readJson(req)); return { total: a.length, sample: a.slice(0, 50) }; });
  route("POST", /^\/api\/zcrm\/campaigns$/, async (req) => (await zc()).saveCampaign(await readJson(req)));
  route("GET", /^\/api\/zcrm\/campaigns\/([\w-]+)$/, async (_r, [cid]) => (await zc()).getCampaign(cid));
  route("POST", /^\/api\/zcrm\/campaigns\/([\w-]+)\/(start|pause|retry)$/, async (_r, [cid, act]) => (await zc()).setCampaignStatus(cid, act));
  route("DELETE", /^\/api\/zcrm\/campaigns\/([\w-]+)$/, async (_r, [cid]) => (await zc()).deleteCampaign(cid));
}
