/**
 * Tìm cửa hàng trên Google Maps (không cần đăng nhập, không cần API key).
 * Chuyển từ công cụ "bd-minimart-scan-insert": tìm theo từ khoá → lấy place id →
 * đọc trang chi tiết từng nơi để có tên, địa chỉ, SĐT, link Maps.
 * Bộ lọc (chuỗi lớn, đóng cửa, thiếu SĐT, sai ngành, trùng) do NÃO săn khách quyết định.
 */

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";
const DETAIL_CACHE = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const DEFAULT_CHAINS = [
  "WinMart", "VinMart", "Bách Hóa Xanh", "Circle K", "FamilyMart", "GS25", "7-Eleven", "Ministop", "Co.opmart", "Co.op Food",
  "KingFoodmart", "Q-Smart", "MM Mega", "Satramart", "AEON", "Lotte", "Emart", "TH True Mart", "B's Mart", "mini go!", "Big C", "Vincom", "Hoàng Hà Mobile", "Thế Giới Di Động", "Điện Máy Xanh", "Pharmacity", "Long Châu",
];

export const DEFAULT_DENY = [
  "thu cung", "pet", "nha thuoc", "pharmacy", "spa", "salon", "gas", "lpg", "quan an", "quan nuoc", "quan bia", "bia hoi",
  "ga ran", "coffee", "ca phe", "cafe", "tra sua", "nuoc mia", "tiem toc", "vietlott", "xo so", "lau", "karaoke", "nha hang",
  "bbq", "buffet", "tap doan", "dien may", "dien thoai", "noi that", "vat lieu xay dung", "sat thep", "may moc", "thiet bi",
  "ke sieu thi", "xe may", "o to", "oto", "phu kien", "hang khong", "airline",
];

export const ascii = (v) => String(v || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
const clean = (v) => String(v || "").replace(/\s+/g, " ").trim();
export const compactKey = (v) => ascii(v).replace(/[^a-z0-9]/g, "");

/** SĐT về dạng 0xxxxxxxxx (rỗng nếu không hợp lệ). */
export function normPhone(v) {
  let d = String(v || "").replace(/\D/g, "");
  if (/^(84)?1[89]00\d{4,6}$/.test(d)) return d.replace(/^84/, "");
  if (d.startsWith("0084")) d = d.slice(4);
  else if (d.startsWith("84") && d.length >= 11) d = d.slice(2);
  if (!d.startsWith("0") && /^[235789]\d{8,9}$/.test(d)) d = "0" + d;
  return /^0\d{9,10}$/.test(d) ? d : "";
}

const isPhoneLike = (value) => {
  const t = String(value || "").trim();
  if (/https?:|maps|google|0x[0-9a-f]+/i.test(t)) return false;
  if (!/^(?:\+?84|0)[\d\s().-]{7,15}$/.test(t)) return false;
  const n = t.replace(/\D/g, "").length;
  return n >= 9 && n <= 12;
};

async function fetchText(url, tries = 2) {
  const res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "vi,en;q=0.8" }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) {
    // Google đôi khi trả 400/429 khi hỏi dồn → nghỉ rồi thử lại một lần.
    if (tries > 1 && [400, 429, 500, 503].includes(res.status)) { await sleep(2500); return fetchText(url, tries - 1); }
    throw new Error(`Google trả ${res.status}`);
  }
  return res.text();
}
const stripXssi = (t) => (t.startsWith(")]}'") ? t.slice(t.indexOf("\n") + 1) : t);

function strings(root) {
  const out = [], stack = [root];
  while (stack.length) {
    const c = stack.pop();
    if (typeof c === "string") out.push(c);
    else if (Array.isArray(c)) for (const x of c) stack.push(x);
  }
  return out;
}

const cidOf = (placeId) => {
  const hex = String(placeId).split(":").pop();
  try { return /^0x[0-9a-f]+$/i.test(hex) ? BigInt(hex).toString(10) : ""; } catch { return ""; }
};

function pickNameAddress(list) {
  const cands = list.map((s) => String(s || "").trim())
    .filter((s) => s.length >= 16 && s.includes(",") && /việt\s*nam/i.test(s) && /[A-Za-zÀ-ỹ]/.test(s))
    .filter((s) => !PLUS.test(s.split(",")[0]));
  if (!cands.length) return "";
  const score = (s) => (/\d/.test(s) ? 10 : 0) + (/\b(duong|ql|quoc lo|kp|khu pho|phuong|xa|ap)\b/.test(ascii(s)) ? 4 : 0) + (s.match(/,/g) || []).length + (s.length >= 28 && s.length <= 180 ? 2 : 0);
  return cands.sort((a, b) => score(b) - score(a) || a.length - b.length)[0];
}

const PLUS = /\b[23456789cfghjmpqrvwx]{4,}\+[23456789cfghjmpqrvwx]{2,}\b/i;
const CLOSED = ["dong cua vinh vien", "da dong vinh vien", "ngung hoat dong vinh vien", "permanently closed"];

async function placeDetail(placeId) {
  const cid = cidOf(placeId);
  if (!cid) return null;
  if (DETAIL_CACHE.has(cid)) return DETAIL_CACHE.get(cid);
  const html = await fetchText(`https://www.google.com/maps?cid=${cid}&hl=vi`).catch(() => "");
  const href = html.match(/href="(\/maps\/preview\/place\?[^"]+)"/)?.[1];
  if (!href) return null;
  const txt = await fetchText("https://www.google.com" + href.replace(/&amp;/g, "&").replace(/\\u003d/g, "=").replace(/\\u0026/g, "&")).catch(() => "");
  let data;
  try { data = JSON.parse(stripXssi(txt)); } catch { return null; }
  const list = strings(data);
  const na = pickNameAddress(list);
  if (!na) return null;
  const cut = na.indexOf(",");
  const name = clean(na.slice(0, cut)), address = clean(na.slice(cut + 1));
  if (!name) return null;
  const tel = list.map((s) => s.match(/tel:((?:\+?84|0)\d{8,10})/i)?.[1]).find(Boolean) || list.find(isPhoneLike) || "";
  const blob = ascii(list.join(" ").slice(0, 200_000) + " " + html.slice(0, 50_000));
  const out = {
    name, address, phone: normPhone(tel), mapLink: `https://www.google.com/maps?cid=${cid}`, cid,
    ward: guessWard(address), permanentlyClosed: CLOSED.some((w) => blob.includes(w)),
  };
  DETAIL_CACHE.set(cid, out);
  return out;
}

/** Tìm trên Google Maps theo từ khoá. Trả tối đa `max` nơi có đủ tên + địa chỉ. */
export async function searchMaps(query, { max = 20 } = {}) {
  const txt = await fetchText(`https://www.google.com/search?hl=vi&tbm=map&q=${encodeURIComponent(query)}`);
  let parsed;
  try { parsed = JSON.parse(stripXssi(txt)); } catch { return []; }
  const ids = [...new Set(strings(parsed).flatMap((s) => s.match(/0x[0-9a-f]+:0x[0-9a-f]+/gi) || []).map((x) => x.toLowerCase()))];
  const out = [];
  for (let i = 0; i < ids.length && out.length < max; i += 6) {
    const batch = await Promise.all(ids.slice(i, i + 6).map((p) => placeDetail(p).catch(() => null)));
    for (const d of batch) if (d && out.length < max && !out.some((x) => x.cid === d.cid)) out.push({ ...d, query });
    await sleep(150);
  }
  return out;
}

export function guessWard(address) {
  const m = clean(address).match(/(?:phường|p\.|xã|thị trấn|tt\.)\s*([^,]+)/i);
  return m ? clean(m[0]) : "";
}

/** Lý do loại một nơi ("" = giữ). rules: { chains[], deny[], include[], requirePhone, area } */
export function rejectReason(c, rules = {}) {
  const name = ascii(c.name), text = ascii(`${c.name} ${c.address}`);
  const compact = text.replace(/[^a-z0-9]/g, "");
  if ((rules.requirePhone ?? true) && !c.phone) return "thiếu SĐT";
  if (c.permanentlyClosed) return "đã đóng cửa";
  if (PLUS.test(c.name)) return "không phải cửa hàng";
  if ((rules.chains || DEFAULT_CHAINS).some((ch) => compactKey(ch).length >= 3 && compact.includes(compactKey(ch)))) return "chuỗi lớn";
  if ((rules.deny || DEFAULT_DENY).some((w) => w && new RegExp(`\\b${ascii(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(name))) return "sai ngành";
  if (rules.include?.length && !rules.include.some((w) => text.includes(ascii(w)))) return "không khớp loại khách";
  if (rules.strictArea && rules.area && !inArea(c, rules)) return "ngoài khu vực";
  return "";
}

/** Địa chỉ có khớp khu vực không (sau sáp nhập 2025 nhiều nơi ghi tỉnh mới → chỉ để cảnh báo). */
export const inArea = (c, rules = {}) => !rules.area || areaTerms(rules.area, rules.aliases, c.query).some((t) => ascii(c.address).includes(t));

/**
 * Tên gọi một khu vực trên Google Maps. Sau sáp nhập 2025 địa chỉ hay ghi tỉnh MỚI
 * (Dĩ An → "Hồ Chí Minh"), nên khớp cả quận/huyện cũ + phần địa danh trong từ khoá tìm.
 */
export const AREA_ALIASES = {
  "binh duong": ["di an", "thuan an", "thu dau mot", "ben cat", "tan uyen", "bau bang", "phu giao", "dau tieng"],
  "ba ria vung tau": ["vung tau", "ba ria", "phu my", "long dien", "dat do", "xuyen moc", "chau duc"],
  "dong nai": ["bien hoa", "long khanh", "nhon trach", "trang bom", "long thanh", "vinh cuu", "dinh quan", "xuan loc"],
  "binh phuoc": ["dong xoai", "binh long", "phuoc long", "chon thanh", "loc ninh", "bu dang"],
  "long an": ["tan an", "ben luc", "duc hoa", "can giuoc", "can duoc", "kien tuong"],
  "tien giang": ["my tho", "go cong", "cai lay", "cho gao", "cai be"],
  "ben tre": ["mo cay", "chau thanh", "ba tri", "giong trom", "binh dai"],
  "can tho": ["ninh kieu", "cai rang", "binh thuy", "o mon", "thot not"],
  "hau giang": ["vi thanh", "nga bay", "long my"],
  "soc trang": ["vinh chau", "nga nam", "ke sach"],
  "bac lieu": ["gia rai", "hong dan", "phuoc long"],
  "quang nam": ["tam ky", "hoi an", "dien ban", "nui thanh", "thang binh"],
  "binh thuan": ["phan thiet", "la gi", "ham thuan", "tuy phong"],
  "ninh thuan": ["phan rang"],
  "dak nong": ["gia nghia"],
  "thua thien hue": ["hue"],
};
const STORE_WORDS = /\b(sieu thi|mini|mart|minimart|cua hang|tien loi|tap hoa|bach hoa|an vat|do han|market|store|shop|thuc pham|banh keo)\b/g;
export function areaTerms(area, aliases = [], query = "") {
  const a = ascii(area).replace(/^(tinh|tp\.?|thanh pho)\s+/, "").replace(/[-–]/g, " ").replace(/\s+/g, " ").trim();
  const fromQuery = ascii(query).replace(STORE_WORDS, " ").replace(/\s+/g, " ").trim();
  return [...new Set([a, ...(AREA_ALIASES[a] || []), ...aliases.map(ascii), fromQuery].filter((t) => t && t.length >= 2))];
}
