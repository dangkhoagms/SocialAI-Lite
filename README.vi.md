# SocialAI — bản Sale (Facebook + Zalo)

[![SocialAI Lite MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/dangkhoagms/SocialAI-Lite/badges/score.svg)](https://glama.ai/mcp/servers/dangkhoagms/SocialAI-Lite)

[English](README.md) · **Tiếng Việt**

Tác giả: [dangkhoagms.com](https://dangkhoagms.com)

**Trang giới thiệu:** <https://dangkhoagms.com/social-ai> (xem nhanh app, ảnh chụp và cách cài).

Phần mềm chạy trên máy của bạn, gom tin nhắn **Zalo** và **Facebook** (Messenger, bình luận, Fanpage) vào một chỗ,
AI soạn sẵn câu trả lời, và giúp **tìm khách đang cần mua** trong các nhóm Facebook.

## Công cụ chat Zalo và Messenger

- **Thẻ màu**: gắn thẻ ngay dưới ô soạn tin, lọc danh sách chat theo thẻ, giao thẻ cho từng nhân viên.
- **Tin nhắn mẫu**: gõ `/` để chèn, `{{ten}}` tự đổi thành tên khách. Mẫu có thể kèm ảnh.
- **Thư viện ảnh**, **hẹn giờ gửi**, **tìm tin trong cuộc trò chuyện**, **lọc từ khoá cấm**.
- **Khung Thông tin hội thoại**: thẻ, ảnh, liên kết, **ghi chú nội bộ** và **đơn hàng** của từng khách.
- **Toàn màn hình**: ẩn phần còn lại của app để tập trung chat (Esc để thoát).
- Messenger chỉ gửi được ảnh khi trả lời bằng Fanpage đã kết nối. Page chỉ trả lời được trong 24 giờ kể từ tin cuối của khách.
- Riêng Zalo: **Danh bạ Zalo** (bạn bè, nhóm, sổ liên hệ riêng) và **Chiến dịch** gửi tin theo thẻ, chèn tên khách,
  đổi câu ngẫu nhiên, kèm ảnh, theo dõi ai đã nhắn lại.

## Ảnh chụp màn hình

| Duyệt câu trả lời AI soạn sẵn | Hộp thư Zalo + Messenger |
|---|---|
| ![Chờ duyệt](docs/screenshots/approve-vi.png) | ![Hộp thư có AI gợi ý](docs/screenshots/inbox-vi.png) |

**Chat Zalo có thẻ, AI gợi ý và khung Thông tin hội thoại**

![Chat Zalo có thẻ và khung thông tin](docs/screenshots/chat-zalo-vi.png)

**Messenger toàn màn hình: gõ `/` để chèn tin mẫu, ghi chú và đơn hàng cho từng khách**

![Messenger toàn màn hình với tin mẫu và ghi chú](docs/screenshots/chat-messenger-vi.png)

**Thêm tài khoản Zalo bằng quét mã QR ngay trong app**

![Đăng nhập Zalo bằng mã QR](docs/screenshots/zalo-qr-vi.png)

<sub>Dữ liệu mẫu, khách hàng hư cấu.</sub>

## Tải về và chạy (không cần git, không gõ lệnh)

1. Cài [Node.js](https://nodejs.org) bản LTS (22 trở lên) và Google Chrome.
2. Tải file **`SocialAI-Lite-v….zip`** mới nhất ở mục [Releases](https://github.com/dangkhoagms/SocialAI-Lite/releases/latest) rồi giải nén.
3. Nhấn đúp **`Start-SocialAI-Mac.command`** (macOS) hoặc **`Start-SocialAI-Windows.bat`** (Windows).
   - macOS chặn lần đầu: bấm chuột phải vào file → **Mở (Open)** → **Mở**.
   - Windows báo "Windows protected your PC": bấm **More info** → **Run anyway**.
4. Lần đầu app cài thư viện trong vài phút, rồi tự mở trên trình duyệt.

Giữ cửa sổ đen mở trong lúc dùng. Đóng nó là tắt app. Lên bản mới: giải nén bản mới, rồi chép thư mục
`data` và file `.env` từ thư mục cũ sang.

## Cài bằng Claude (không cần biết kỹ thuật)

1. Cài [app Claude](https://claude.ai/download) và đăng nhập (tab **Code** cần gói trả phí).
2. Tải file zip ở mục [Releases](https://github.com/dangkhoagms/SocialAI-Lite/releases/latest) (hoặc bấm **Code → Download ZIP** trên trang này), rồi giải nén, ví dụ vào `Documents/SocialAI-Lite`.
3. Trong Claude mở tab **Code**, chọn thư mục đó và gửi:

   > Cài và chạy app này giúp tôi. Tôi không rành kỹ thuật, giải thích từng bước bằng tiếng Việt.

Claude làm theo [CLAUDE.md](CLAUDE.md): kiểm tra Node.js và Chrome, cài mọi thứ, chạy app và mở trên
trình duyệt. Khi Claude hỏi chạy lệnh, bấm **Cho phép**. Sau đó màn cài đặt từng bước trong app hướng dẫn
bạn thêm tài khoản Zalo (quét mã QR), Facebook và chọn AI.

## Cài từ mã nguồn (dùng lệnh)

1. Cài **Node.js 22** trở lên: https://nodejs.org (chọn bản LTS) và trình duyệt **Google Chrome**.
2. Giải nén thư mục này, mở Terminal (macOS) hoặc PowerShell (Windows) tại thư mục đó, chạy:

   ```
   npm ci
   cp .env.example .env        (Windows: copy .env.example .env)
   npm start
   ```

3. Mở trình duyệt: http://127.0.0.1:8789

Lần sau chỉ cần `npm start` rồi mở lại địa chỉ trên. Tắt app: nhấn Ctrl+C trong cửa sổ Terminal.

Vì sao app cần `playwright-core` khi chạy: app dùng nó để điều khiển **chính Chrome đã cài trên máy**
khi đăng nhập Facebook, quét nhóm và Page, tìm khách trên Google Maps (những việc này không có API công khai).
Nó chỉ được nạp khi một trong các việc đó mở trình duyệt, và không tự tải trình duyệt nào.
Các MCP server trong [`mcp/`](mcp/) không dùng nó hay bất kỳ gói npm nào: chỉ cần Node.js.

## Bắt đầu

- **Tài khoản**: đăng nhập nick Facebook và Zalo của CHÍNH BẠN (mỗi người một máy, một bộ tài khoản). Zalo: bấm *Thêm tài khoản → Mở mã QR Zalo* rồi quét bằng app Zalo trên điện thoại.
- **Ngôn ngữ**: giao diện có tiếng Việt và tiếng Anh, đổi bằng nút **VI | EN** ở chân thanh bên.
- **Fanpage → Kết nối**: nối Fanpage công ty để trả lời khách bằng tên Page.
- **Cài đặt**: chọn AI soạn câu trả lời (nhập khoá OpenAI, hoặc dùng Codex / Claude).
- Extension Chrome (tuỳ chọn, để quét bằng chính Chrome đang đăng nhập): tải ở trang Tổng quan, cài bằng
  *Load unpacked* trong `chrome://extensions`.

## Việc hằng ngày

| Mục | Dùng để |
|---|---|
| Tin nhắn | Chat Zalo / Messenger; gửi được ảnh, báo giá PDF, file (nút **Ảnh/Tệp**, dán hoặc kéo thả); thẻ, tin mẫu, hẹn giờ, ghi chú, đơn hàng; toàn màn hình |
| Bình luận | Trả lời khách hỏi giá dưới bài viết |
| Hộp thư Page | Tin nhắn và bình luận vào Fanpage |
| Chờ duyệt | Câu AI soạn sẵn, bạn bấm duyệt mới gửi |
| Khách hàng (Lead) | Não săn khách: quét Google Maps / Fanpage theo từng khu vực tìm cửa hàng (minimart, đại lý…) có SĐT, bỏ chuỗi lớn & trùng; theo dõi từng khách Mới → Đã liên hệ → Quan tâm → Chốt; hẹn gọi lại; AI soạn tin chào hàng; tải CSV |
| Workflow tự động | Tự chạy theo giờ hoặc khi có tin mới (Facebook, Zalo): quét nhóm tìm khách 9h/15h, nhắc tin chưa trả lời, bản tin sáng, báo cáo cuối ngày, nhắn team. Không bước nào tự gửi tin cho khách |
| Săn khách trong nhóm | Quét nhóm Facebook theo từ khoá "cần mua", "xin giá"… → danh sách khách |
| Nhóm Zalo / AI cho Zalo | Đọc tin nhóm Zalo, chọn AI chỉ đọc / soạn / tự trả lời |
| Danh bạ Zalo | Bạn bè, nhóm và sổ liên hệ riêng của app; tìm Zalo theo số điện thoại |
| Chiến dịch | Gửi tin cho khách lọc theo thẻ, chèn tên, đổi câu ngẫu nhiên, kèm ảnh; theo dõi đã gửi, lỗi, khách nhắn lại |
| Quản lý Zalo | Thẻ, nhân viên, tin nhắn mẫu, thư viện ảnh, từ khoá cấm, liên kết tài khoản, đồng bộ dữ liệu (Messenger dùng chung) |
| Lịch sử hoạt động | Mọi việc app đã làm |

## MCP server

SocialAI Lite có sẵn bốn **MCP server chạy qua stdio** (98 tool), viết bằng Node.js thuần, không cần MCP SDK.
Mã nguồn: [`mcp/`](mcp/). Khung JSON-RPC dùng chung: [`mcp/lib.mjs`](mcp/lib.mjs).
Các server gọi API có khoá của app trên máy (`/api/claude/*`, code trong [`src/`](src/)), nên SocialAI phải đang chạy (`npm start`).

| Server | Mã nguồn | Tool | Làm gì |
|---|---|---|---|
| `socialai-zalo` | [`mcp/zalo-mcp.mjs`](mcp/zalo-mcp.mjs) | 29 | Hộp thư và cuộc trò chuyện Zalo, tìm kiếm, thẻ, ghi chú, đơn, bạn bè, nhóm, chiến dịch, đồng bộ |
| `socialai-facebook` | [`mcp/facebook-mcp.mjs`](mcp/facebook-mcp.mjs) | 28 | Bình luận và Messenger của Fanpage, AI soạn trả lời, bài đăng, số liệu, não của Page |
| `socialai-leads` | [`mcp/leads-mcp.mjs`](mcp/leads-mcp.mjs) | 29 | Săn khách trong nhóm Facebook, radar bình luận, khách B2B trên Google Maps |
| `socialai-workflows` | [`mcp/workflows-mcp.mjs`](mcp/workflows-mcp.mjs) | 12 | Dựng, chạy và theo dõi workflow tự động |

Mọi tool đều ghi thẳng trong định nghĩa đủ `readOnlyHint`, `destructiveHint`, `idempotentHint` và `openWorldHint`.
[`tests/mcp-tools.test.mjs`](tests/mcp-tools.test.mjs) liệt kê đủ 98 tool theo tên, kèm cờ đúng của từng tool.
Việc khách nhìn thấy và việc xoá đều phải qua hai bước: lần gọi đầu chỉ trả bản xem trước,
gọi lại kèm mã `confirm` dùng một lần mới thực hiện. Kiểm thử: [`tests/`](tests/) (`npm test`).

Chạy thẳng một server, hoặc thêm vào bất kỳ MCP client nào:

```bash
npm run mcp:zalo        # hoặc mcp:facebook, mcp:leads, mcp:workflows
npm run mcp:all         # cả bốn server (98 tool) trong một tiến trình
node mcp/all-mcp.mjs    # như trên, không cần npm (package.json "main" / bin "socialai-mcp")
```

```json
{
  "mcpServers": {
    "socialai-zalo": { "command": "node", "args": ["/duong-dan/SocialAI-Lite/mcp/zalo-mcp.mjs"] }
  }
}
```

[`Dockerfile`](Dockerfile) chạy cả bốn server (`mcp/all-mcp.mjs`, không cần npm install).
Liệt kê tool chạy được ngay; gọi tool thì SocialAI phải đang chạy trên máy:

```bash
docker build -t socialai-mcp .
docker run -i --rm -e SOCIALAI_URL=http://host.docker.internal:8789 \
  -v "$PWD/data/claude-api.json:/key.json:ro" -e SOCIALAI_KEY_FILE=/key.json socialai-mcp
```

## Săn khách và dựng Workflow bằng Claude (tuỳ chọn)

Nếu máy có **Claude Desktop** hoặc **Claude Code**, cài các MCP (săn khách `socialai-leads`, Workflow `socialai-workflows`, tin nhắn và khách Zalo `socialai-zalo`) bằng một lệnh (SocialAI phải đang chạy):

```
npm run mcp:setup
```

Khởi động lại Claude rồi nhắn tự nhiên, ví dụ:
- "Tìm nhóm Facebook về order mỹ phẩm"
- "Quét 5 nhóm đã tham gia, tìm người cần mua son, kem chống nắng"
- "Lưu các khách cần mua lại, xuất danh sách CSV"
- "Chạy não săn khách ở Bình Dương" · "Tìm 20 minimart ở Dĩ An trên Google Maps" · "Hôm nay cần gọi lại ai?"
- "Dựng workflow 9h và 15h quét các nhóm bán sỉ tìm người cần mua, báo cho tôi qua Zalo" · "Workflow nào đang chạy lỗi?"
- "Zalo có gì mới?" · "Đọc tin của Lan rồi soạn câu trả lời" · "Gửi file báo giá này cho Lan" · "Gắn thẻ VIP và lên đơn cho Lan"

Claude dùng nick Facebook đã đăng nhập trong SocialAI để quét, đánh dấu ai **cần mua** / ai là **người bán**, lưu vào
mục *Săn khách trong nhóm*. Claude chỉ trả lời bình luận của khách khi bạn đồng ý đúng câu đó.
Workflow Claude dựng luôn được lưu ở trạng thái tắt; Claude hỏi bạn trước khi bật, chạy thử hay xoá.
Với Zalo, mọi thứ khách nhìn thấy (tin, tệp, cảm xúc, lời mời kết bạn, chiến dịch) đều cho bạn xem trước, đồng ý mới gửi;
app bắt buộc bước này bằng mã dùng một lần.
Gỡ ra: `npm run mcp:setup -- --remove`. Chỉ in cấu hình để tự dán: `npm run mcp:setup -- --print`.

**Giữ nick an toàn:** mỗi ngày quét nhóm 1–2 lần, mỗi lần dưới 10 nhóm; không nhắn tin hàng loạt cho người lạ.

## Dữ liệu

Mọi thứ (cookie đăng nhập, tin nhắn khách) nằm trong thư mục `data/` trên máy bạn. **Không gửi thư mục `data/`
hay file `.env` cho bất kỳ ai.**

## Tác giả

Phát triển và duy trì bởi **[dangkhoagms.com](https://dangkhoagms.com)**.

## Giấy phép

[PolyForm Shield 1.0.0](LICENSE): miễn phí cho cá nhân, cửa hàng và doanh nghiệp, kể cả khi dùng để bán hàng.
Không được dùng để làm sản phẩm cạnh tranh với SocialAI Lite.
