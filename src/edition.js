/**
 * Phiên bản app. SOCIALAI_EDITION=sale → bản cho nhân viên sale: chỉ Facebook + Zalo, chỉ các công cụ
 * chat với khách và tìm khách. Không đặt (mặc định "full") → đầy đủ như cũ.
 * Giao diện đọc phiên bản từ thuộc tính data-edition của <body> (server chèn khi trả index.html).
 */
export const EDITION = String(process.env.SOCIALAI_EDITION || "").trim().toLowerCase() === "sale" ? "sale" : "full";
export const isSale = EDITION === "sale";

export const ALL_PLATFORMS = ["facebook", "zalo", "threads", "instagram", "telegram", "youtube"];
export const PLATFORMS = isSale ? ["facebook", "zalo"] : ALL_PLATFORMS;

/** Việc nền KHÔNG chạy ở bản sale (src/boot.js). */
export const SALE_SKIP_JOBS = new Set(["campaigns", "cover", "threads-radar", "ig-radar", "rivals", "market", "youtube", "storybank"]);
export const jobAllowed = (name) => !isSale || !SALE_SKIP_JOBS.has(name);

/** Chèn phiên bản vào index.html (CSP chặn script nội tuyến nên dùng thuộc tính). */
export const tagIndex = (html) => html.replace("<body>", `<body data-edition="${EDITION}">`);
