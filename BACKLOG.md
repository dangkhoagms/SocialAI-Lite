# Backlog cải tiến

Ghi chú các việc cần làm, sắp xếp ưu tiên sau.

## Zalo — màn hình chat (ghi ngày 2026-12-14)

- [x] **Trả lời (reply) tin nhắn** *(đã làm 2026-12-14)* — chọn một tin để trả lời, hiện trích dẫn tin gốc như Zalo.
- [x] **Thả cảm xúc (reaction) và gửi sticker** *(đã làm 2026-12-14)* — thả tim/like… vào tin, gửi sticker trong hội thoại.
- [x] **Copy & dán ảnh** *(đã làm 2026-12-14)* — copy ảnh từ tin nhắn, dán ảnh (Ctrl/Cmd+V) vào ô soạn để gửi.
- [x] **Hiển thị sticker** *(đã làm 2026-12-14)* — hiện đúng hình sticker thay vì chữ `[Sticker]`.
- [x] **Chuột phải vào hội thoại** *(đã làm 2026-12-14)* trong danh sách — menu như Zalo: Ghim/Bỏ ghim, Phân loại,
      Đánh dấu đã đọc, Thêm vào nhóm, Tắt thông báo, Ẩn trò chuyện, Xóa hội thoại, Báo xấu.
- [x] **Kho Ảnh / Video xem được nhiều ảnh hơn** *(đã làm 2026-12-14)* — hiện chỉ ra khoảng 18 mục; cần tải thêm khi cuộn
      xuống (hoặc nút "Xem thêm") để xem ảnh cũ hơn. Kèm theo: ô video đang trống, nên hiện ảnh xem trước.
- [ ] **Nút "Tạo công việc" trên thanh công cụ soạn tin** — đặt ngay cạnh nút "AI gợi ý", bấm để tạo
      công việc (việc cần làm) gắn với hội thoại đang mở.
      *Chờ:* công việc được tạo và lưu bên phần mềm quản lý công việc riêng (sẽ làm sau), không lưu trong
      SocialAI — nút chỉ gửi thông tin hội thoại sang đó. Chưa làm nút cho tới khi có phần mềm đó.
- [x] **Đồng bộ tin giống Zalo Web** *(đã làm 2026-12-14)* — không tự hỏi điện thoại đồng bộ mỗi khi app tắt quá 10 phút
      (`autoSyncAfterGap` trong `src/inbox.js`). App đã giữ cùng mã thiết bị và đã xin máy chủ gửi bù tin
      khi kết nối lại (`requestOldMessages`), như Zalo Web. Việc cần làm: mặc định tắt tự hỏi điện thoại
      (`settings.zaloAutoSync`), thêm nút bật/tắt trong Cài đặt, giữ nút đồng bộ tay cho lúc app tắt lâu.

## Hiệu năng (ghi ngày 2026-12-14)

- [ ] **Giảm RAM** — (2026-12-14: thư viện điều khiển Chrome chỉ nạp khi mở trình duyệt, bớt khoảng 26 MB lúc khởi động; còn lại phần lớn là zca-js ~70 MB và dữ liệu db.json 17 MB nằm trong RAM.) Server Node đang dùng khoảng 232 MB. Tìm chỗ tốn bộ nhớ (cache tin nhắn/ảnh),
      đặt giới hạn bộ nhớ cho Node, tự đóng Chrome của Playwright khi không quét.
      Chưa nên viết lại bằng Rust: chỉ tiết kiệm khoảng 200 MB, Chrome vẫn tốn như cũ, và `zca-js` (Zalo) không có bản Rust.
- [x] **Gộp nhóm Zalo vào Tin nhắn** (đã làm 2026-12-14) — bỏ mục "Nhóm Zalo" ở menu; nhóm và chat riêng chung một danh sách như Zalo, nhóm có biểu tượng trước tên.
