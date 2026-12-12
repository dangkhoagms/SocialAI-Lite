/**
 * Nuôi Fanpage ngành TÀI CHÍNH (vay tiêu dùng, thẻ tín dụng, bảo hiểm, CIC…).
 *
 * Dùng cho bộ não Page khi chọn ngành "finance" (src/fbgraph.js):
 *  - Trụ cột nội dung mẫu + công thức 3 bài giá trị : 1 bài chốt đơn.
 *  - Luật viết bài / trả lời khách: không cam kết duyệt hồ sơ, không xin CCCD/OTP/mật khẩu,
 *    không bịa lãi suất, che dữ liệu cá nhân khi dùng ảnh thật.
 *  - Soát rủi ro câu chữ: bài có cam kết sai thì không cho tự đăng, trả lời có rủi ro thì không tự gửi.
 *  - Lọc spam riêng: KHÔNG ẩn khách hỏi vay (đó là khách), chỉ ẩn rao vay nóng, đòi phí trước,
 *    nhận "bao đậu" hồ sơ, link lạ, cờ bạc.
 */

export const NICHES = { "": "Chung (bán hàng)", finance: "Tài chính (vay, thẻ, bảo hiểm)" };

/** Bốn nhóm bài; ba nhóm đầu là bài giá trị, nhóm cuối là bài chốt đơn. */
export const FINANCE_PILLARS = [
  { id: "canh-bao", label: "Cảnh báo & cập nhật", value: true, hint: "dấu hiệu app vay không đáng tin, chiêu lừa 'chuyển phí trước để giải ngân', chi phí cần kiểm tra trước khi vay, bảo vệ thông tin cá nhân, thay đổi chính sách mới" },
  { id: "huong-dan", label: "Hướng dẫn giải quyết vấn đề", value: true, hint: "tra CIC trên điện thoại, vì sao bị từ chối khi đăng ký nhiều nơi, giấy tờ cần chuẩn bị, không có hợp đồng lao động thì có lựa chọn nào, cách tính tổng chi phí khoản vay, bao lâu CIC cập nhật sau tất toán" },
  { id: "tinh-huong", label: "Tình huống thực tế", value: true, hint: "kể chuyện đăng ký/xét duyệt/lỗi thường gặp, tiêu đề dạng câu hỏi; hỏi đáp, chủ đề thảo luận (vay nhỏ hay chờ đủ tiền, lãi suất hay tổng chi phí quan trọng hơn), bài so sánh sản phẩm theo tiêu chí" },
  { id: "chot-don", label: "Chốt đơn", value: false, hint: "nêu rõ ai phù hợp, điều kiện, đặc điểm sản phẩm, chi phí cần lưu ý, kêu gọi đăng ký (link ở bình luận ghim)" },
];

export const FINANCE_PILLARS_TEXT = [
  "Cảnh báo lừa đảo vay tiền, app vay không đáng tin, bảo vệ thông tin cá nhân",
  "Hướng dẫn: tra CIC, giấy tờ cần chuẩn bị, cách tính tổng chi phí khoản vay",
  "Tình huống thật khi đăng ký/xét duyệt (che thông tin cá nhân), hỏi đáp, so sánh sản phẩm",
  "Bài chốt đơn: ai phù hợp, điều kiện, chi phí cần lưu ý, link ở bình luận ghim",
].join("\n");

/** Số bài chốt đơn tối đa cho n bài (3 giá trị : 1 chốt đơn). */
export const salesQuota = (n) => Math.floor(Math.max(0, n) / 4);

/** Phân bổ n bài cho 4 nhóm: chốt đơn theo 3:1, phần còn lại rải đều 3 nhóm giá trị. */
export function planMix(n) {
  const sales = salesQuota(n);
  const value = FINANCE_PILLARS.filter((p) => p.value);
  const mix = Object.fromEntries(FINANCE_PILLARS.map((p) => [p.id, 0]));
  for (let i = 0; i < n - sales; i++) mix[value[i % value.length].id]++;
  mix["chot-don"] = sales;
  return mix;
}

export const FINANCE_WRITE_RULES = `Đây là Fanpage TÀI CHÍNH. Vai trò: người chia sẻ kiến thức giúp người đọc tự chọn giải pháp, không phải người rao bán.
Bắt buộc:
- KHÔNG cam kết chắc chắn được duyệt/giải ngân ("100% duyệt", "bao đậu", "nợ xấu vẫn vay được", "không cần thẩm định"…).
- KHÔNG bịa lãi suất, hạn mức, phí, khuyến mãi; chưa có số thật thì nói "tuỳ hồ sơ, xem điều kiện chính thức".
- Luôn nhắc người đọc xem TỔNG chi phí (lãi + phí + bảo hiểm), không chỉ lãi suất.
- KHÔNG bảo người đọc gửi CCCD, mật khẩu, mã OTP, thông tin thẻ/tài khoản ngân hàng qua Messenger/bình luận. Không bao giờ yêu cầu chuyển tiền/phí trước.
- Dùng ảnh/phản hồi thật thì phải che thông tin cá nhân; không dựng phản hồi khách giả.
- Không chèn link trong thân bài giá trị; bài chốt đơn để link ở bình luận ghim.`;

export const FINANCE_REPLY_RULES = `\nĐây là Fanpage TÀI CHÍNH: không hứa chắc được duyệt/giải ngân, không bịa lãi suất hay phí (chưa rõ thì nói tuỳ hồ sơ và mời xem điều kiện chính thức), TUYỆT ĐỐI không xin CCCD, mật khẩu, mã OTP, số thẻ/tài khoản ngân hàng qua tin nhắn hay bình luận, không bảo khách chuyển tiền/phí trước. Câu hỏi về lãi 0%, phí tất toán trước hạn, bảo hiểm bắt buộc thì trả lời dựa trên thông tin chính thức, ngắn gọn, để cả người đọc khác cùng hiểu. Ca phức tạp (khiếu nại, nợ quá hạn, nghi bị lừa) thì mời khách để lại câu hỏi, người thật sẽ hỗ trợ.`;

/** Lời nhắc cho AI lên ý tưởng bài tuần tới của Page tài chính. */
export function financeTopicPrompt(name, n, reels) {
  const mix = planMix(n);
  return `Bạn là trưởng nhóm nội dung của Fanpage tài chính "${name}". Lên ĐÚNG ${n} ý tưởng bài cho 7 ngày tới theo công thức 3 bài giá trị : 1 bài chốt đơn. Phân bổ: ${FINANCE_PILLARS.map((p) => `${mix[p.id]} bài "${p.label}" (${p.hint})`).join("; ")}.
Mỗi chủ đề có thể là bài dài, ảnh hướng dẫn từng bước hoặc Reels. Xen kẽ bài hỏi đáp/khơi thảo luận để kéo bình luận. Ưu tiên kiểu nội dung đang hiệu quả, KHÔNG lặp chủ đề gần đây, không hứa chắc được duyệt. ${reels ? `Trong đó ${reels} ý tưởng là Reels (video ngắn).` : "Không cần Reels."} Trả về JSON thuần: {"ideas":[{"topic":"chủ đề + góc viết cụ thể 1-2 câu","format":"post|reel","pillar":"${FINANCE_PILLARS.map((p) => p.id).join("|")}"}]}`;
}

/** Giữ đúng tỉ lệ: bỏ bớt ý tưởng chốt đơn vượt hạn mức 3:1. */
export function enforceMix(ideas, n) {
  let sales = 0;
  const max = salesQuota(n);
  return (ideas || []).filter((x) => {
    if (x?.pillar !== "chot-don" && !/chốt đơn|bán hàng/i.test(String(x?.pillar || ""))) return true;
    return ++sales <= max;
  }).slice(0, n);
}

/* ------------------------------ Soát rủi ro câu chữ ------------------------------ */
const RISK = [
  [/(?<!(?:không|chẳng|chưa|đừng|tránh)[^.!?\n]{0,12})(100\s*%|chắc\s*chắn|cam\s*kết|đảm\s*bảo|bao)\s*(được\s*)?(duyệt|đậu|giải\s*ngân|vay\s*được)/i, "cam kết chắc chắn được duyệt/giải ngân"],
  [/bao\s*(đậu|duyệt|nợ\s*xấu)/i, "nhận \"bao đậu\" hồ sơ"],
  [/nợ\s*xấu\s*(vẫn|cũng)\s*(vay|duyệt|giải\s*ngân)/i, "hứa nợ xấu vẫn vay được"],
  [/không\s*(cần\s*)?(thẩm\s*định|chứng\s*minh\s*thu\s*nhập|xét\s*duyệt)/i, "hứa không cần thẩm định/xét duyệt"],
  [/(?<!(?:không|chẳng|chưa|đừng|tránh|đòi|bắt|lừa)[^.!?\n]{0,12})(gửi|chụp|nhắn|inbox|ib|cung\s*cấp)\s*(cho\s*(mình|shop|em|page)\s*)?(ảnh\s*)?(cccd|căn\s*cước|cmnd|mã\s*otp|otp|mật\s*khẩu|số\s*thẻ|mã\s*pin)/i, "xin CCCD/OTP/mật khẩu/số thẻ qua tin nhắn"],
  [/(?<!(?:không|chẳng|chưa|đừng|tránh|đòi|bắt|lừa)[^.!?\n]{0,12})(chuyển|đóng|nộp)\s*(trước\s*)?(tiền|phí)\s*(trước|giải\s*ngân|hồ\s*sơ|bảo\s*hiểm)|phí\s*(giải\s*ngân|hồ\s*sơ)\s*trước/i, "bảo chuyển tiền/phí trước"],
  [/lãi\s*(suất\s*)?0\s*%\s*(cho\s*)?(tất\s*cả|mọi)/i, "hứa lãi 0% cho mọi người"],
];

/** Danh sách lý do rủi ro trong câu chữ (rỗng = ổn). */
export function financeRisks(text) {
  const s = String(text || "");
  return [...new Set(RISK.filter(([re]) => re.test(s)).map(([, why]) => why))];
}

/* ------------------------------ Spam cho Page tài chính ------------------------------ */
// Khách hỏi "cho em hỏi vay…" là KHÁCH, không ẩn. Chỉ ẩn người rao dịch vụ / lừa đảo / cờ bạc / link lạ.
const FIN_SPAM_RE = /((nhận|hỗ\s*trợ|chuyên)\s*(cho\s*)?vay|cho\s*vay\s*(nóng|nhanh|tiền\s*mặt|góp|online)|vay\s*nóng|bốc\s*họ|góp\s*ngày|(rút|đáo)\s*(tiền\s*)?(thẻ\s*)?(tín\s*dụng|hạn\s*thẻ)|bao\s*(đậu|duyệt)|làm\s*(đẹp\s*)?hồ\s*sơ|xoá\s*nợ\s*xấu|(chuyển|đóng)\s*phí\s*trước|kiếm\s*tiền\s*(online|tại nhà)|việc\s*làm\s*online|cờ\s*bạc|casino|tài\s*xỉu|nổ\s*hũ|lô\s*đề|bit\.ly|tinyurl|t\.me\/|zalo\.me\/|click\s*(vào\s*)?link|inbox\s*để\s*nhận\s*(quà|tiền)|hack\s*(fb|facebook|like))/i;

export const isFinanceSpam = (text) => FIN_SPAM_RE.test(String(text || "")) || (String(text || "").match(/https?:\/\//g) || []).length >= 2;
