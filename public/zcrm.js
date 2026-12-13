/* Quản lý Zalo — điểm vào phía giao diện (window.__zcrm).
   Hộp thoại dùng chung cho khung chat + 3 màn: Danh bạ Zalo, Chiến dịch, Quản lý Zalo.
   Mã chia trong public/zcrm/: common (đệm dữ liệu, khung hộp thoại), dialogs-*, page-*, settings-*. */
import { addFriend, createGroup, alias, pickCard } from "./zcrm/dialogs-people.js";
import { tagForm, pickLibrary, pickSticker, schedule, qr, mediaAll, assignTags } from "./zcrm/dialogs-compose.js";
import { renderContacts } from "./zcrm/page-contacts.js";
import { renderCampaigns } from "./zcrm/page-campaigns.js";
import { renderSettings, settingsSub } from "./zcrm/page-settings.js";

const { $, toast } = window.__app;
const PAGES = {
  "zl-contacts": (sub) => renderContacts($("#zl-contacts-root"), sub),
  "zl-campaigns": () => renderCampaigns($("#zl-campaigns-root")),
  "zl-settings": (sub) => renderSettings($("#zl-settings-root"), sub),
};

window.__zcrm = {
  addFriend, createGroup, alias, pickCard, tagForm, pickLibrary, pickSticker, schedule, qr, mediaAll, assignTags,
  libCache: [],
  /** Gọi từ goto() trong app.js khi đổi mục. sub = mục con (vd. "templates" của Quản lý Zalo). */
  onTab(tab, sub) { const p = PAGES[tab]; if (p) p(sub).catch?.((err) => toast(err.message, "bad")); },
  /** Mục con đang mở, để ghi vào URL (#/zalo/zl-settings/tags). */
  sub(tab) { return tab === "zl-settings" ? settingsSub() : ""; },
  onSubChange() { window.__app.syncRoute?.(); },
};
