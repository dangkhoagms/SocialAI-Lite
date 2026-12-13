/* Toàn màn hình cho khung chat Zalo (dùng bộ điều khiển chung ở public/chat-fullscreen.js). */
import { createChatFullscreen } from "../chat-fullscreen.js";
import { ico } from "./util.js";

export const zaloFullscreen = createChatFullscreen({
  bodyClass: "zc-full",
  storageKey: "zc.full",
  attr: 'data-zc="full"',
  cls: "sm ghost zc-sq",
  icon: (on) => ico(on ? "shrink" : "expand"),
  route: /^#\/zalo\/inbox\b/,
});
