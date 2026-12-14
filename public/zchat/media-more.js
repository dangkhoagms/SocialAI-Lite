/* "Xem tất cả" ảnh / video của một cuộc trò chuyện, có nút tải thêm ảnh cũ từ Zalo.
   Mỗi lần bấm lấy thêm một trang tin cũ; dừng khi Zalo báo hết hoặc trang mới không có ảnh nào thêm
   thì vẫn cho bấm tiếp (tin cũ có thể toàn chữ). */
const { api } = window.__app;
import { S, threads } from "./state.js";
import { mediaLists } from "./views-panel.js";

const MAX_PAGES_PER_CLICK = 5; // mỗi lần bấm tối đa 5 trang để tìm được ảnh, tránh hỏi Zalo dồn dập

export function mediaMore(cur) {
  const photos = () => mediaLists(threads().find((t) => t.key === cur.key) || cur.thread).photos;
  const state = { cursor: {}, more: true };
  window.__zcrm.mediaAll(photos(), cur.name, {
    onMore: async () => {
      const before = photos().length;
      let note = "", pages = 0;
      while (state.more && pages < MAX_PAGES_PER_CLICK) {
        const r = await api("POST", "/api/zcrm/more-history", { key: cur.key, cursor: state.cursor });
        pages++;
        if (r.unsupported) {
          state.more = false;
          note = cur.group ? r.note : "Zalo không cho tải lại tin cũ của chat riêng. Dùng nút \"Lấy lại tin chat riêng 7 ngày\" ở cuối danh sách để điện thoại gửi sang (Zalo cho tối đa 14 ngày).";
          break;
        }
        state.cursor = r.cursor; state.more = r.hasMore;
        if (r.added) { await window.__zchat.reload(); if (photos().length > before) break; }
      }
      const got = photos().length - before;
      if (!note) note = got ? `Đã tải thêm ${got} ảnh / video.` : state.more ? "Chưa thấy ảnh cũ hơn — bấm tiếp để tìm xa hơn." : "Đã tải hết tin cũ Zalo cho phép.";
      if (S.root?.isConnected) window.__zchat.reload();
      return { photos: photos(), more: state.more, note };
    },
  });
}
