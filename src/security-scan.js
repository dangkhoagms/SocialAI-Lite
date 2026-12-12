import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

function publicIp(ip) {
  if (net.isIPv4(ip)) {
    const [a,b] = ip.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127));
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    return !(x === '::' || x === '::1' || x.startsWith('fc') || x.startsWith('fd') || /^fe[89ab]/.test(x) || x.startsWith('::ffff:'));
  }
  return false;
}
async function safeUrl(raw) {
  let u;
  try { u = new URL(raw.includes('://') ? raw : `https://${raw}`); } catch { throw new Error('Địa chỉ website không hợp lệ.'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('Chỉ hỗ trợ địa chỉ HTTP/HTTPS công khai.');
  if ((u.port && !['80','443'].includes(u.port)) || (u.protocol === 'https:' && u.port === '80') || (u.protocol === 'http:' && u.port === '443')) throw new Error('Chỉ hỗ trợ cổng web mặc định 80/443.');
  const ips = net.isIP(u.hostname) ? [{ address: u.hostname }] : await dns.lookup(u.hostname, { all: true });
  if (!ips.length || ips.some(x => !publicIp(x.address))) throw new Error('Địa chỉ này trỏ tới mạng riêng hoặc không an toàn để quét.');
  return { u, ip: ips[0].address };
}
function requestOnce(u, ip) {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: 'GET', headers: { 'user-agent': 'SocialAI-SecurityCheck/1.0', accept: 'text/html,*/*;q=0.8' }, lookup: (_host, _opts, cb) => cb(null, ip, net.isIPv4(ip) ? 4 : 6), servername: net.isIP(u.hostname) ? undefined : u.hostname, timeout: 9000 }, res => {
      const chunks = []; let size = 0;
      res.on('data', c => { size += c.length; if (size <= 512 * 1024) chunks.push(c); else req.destroy(new Error('Trang phản hồi quá lớn.')); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('Website phản hồi quá chậm.')));
    req.on('error', reject); req.end();
  });
}
export async function scanWebsite(raw) {
  let { u, ip } = await safeUrl(String(raw || '').trim());
  let response;
  for (let i = 0; i < 4; i++) {
    response = await requestOnce(u, ip);
    if (![301,302,303,307,308].includes(response.status) || !response.headers.location) break;
    if (i === 3) throw new Error('Website chuyển hướng quá nhiều lần.');
    const next = new URL(response.headers.location, u);
    ({ u, ip } = await safeUrl(next.href));
  }
  const h = response.headers;
  const checks = [
    { id:'https', title:'HTTPS được bật', detail:u.protocol === 'https:' ? 'Kết nối tới trang đích sử dụng HTTPS.' : 'Website đang dùng HTTP, dữ liệu truyền đi không được mã hóa.', pass:u.protocol === 'https:', weight:20 },
    { id:'hsts', title:'HTTP Strict Transport Security', detail:h['strict-transport-security'] ? `Đã cấu hình: ${h['strict-transport-security']}` : 'Thiếu Strict-Transport-Security trên phản hồi.', pass:!!h['strict-transport-security'], weight:15 },
    { id:'csp', title:'Content Security Policy', detail:h['content-security-policy'] ? 'Đã thiết lập chính sách hạn chế nội dung.' : 'Thiếu CSP; nên cấu hình để giảm rủi ro nội dung không mong muốn.', pass:!!h['content-security-policy'], weight:15 },
    { id:'frame', title:'Chống nhúng trang (clickjacking)', detail:(h['x-frame-options'] || /frame-ancestors/i.test(h['content-security-policy'] || '')) ? 'Có cấu hình hạn chế nhúng trang.' : 'Thiếu X-Frame-Options hoặc CSP frame-ancestors.', pass:!!(h['x-frame-options'] || /frame-ancestors/i.test(h['content-security-policy'] || '')), weight:10 },
    { id:'nosniff', title:'X-Content-Type-Options', detail:h['x-content-type-options'] ? `Đã cấu hình: ${h['x-content-type-options']}` : 'Thiếu nosniff để hạn chế trình duyệt đoán kiểu nội dung.', pass:/nosniff/i.test(h['x-content-type-options'] || ''), weight:10 },
    { id:'referrer', title:'Referrer-Policy', detail:h['referrer-policy'] ? `Đã cấu hình: ${h['referrer-policy']}` : 'Thiếu chính sách kiểm soát thông tin referrer.', pass:!!h['referrer-policy'], weight:10 },
    { id:'permissions', title:'Permissions-Policy', detail:h['permissions-policy'] ? 'Đã giới hạn một số tính năng trình duyệt.' : 'Chưa thấy Permissions-Policy.', pass:!!h['permissions-policy'], weight:5 },
  ];
  const cookies = h['set-cookie'] || [];
  const insecure = cookies.filter(c => u.protocol === 'https:' && !/;\s*secure(?:;|$)/i.test(c));
  checks.push({ id:'cookies', title:'Cờ bảo mật cookie', detail:!cookies.length ? 'Không có cookie trong phản hồi này.' : insecure.length ? `${insecure.length}/${cookies.length} cookie thiếu cờ Secure.` : 'Cookie phản hồi có cờ Secure.', pass:!insecure.length, weight:10 });
  const score = checks.reduce((s,c) => s + (c.pass ? c.weight : 0), 0);
  const title = response.body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g,' ').trim().slice(0,120) || '';
  return { url:u.origin, scannedAt:new Date().toISOString(), status:response.status, score, checks, info:{ title, server:h.server || '', poweredBy:h['x-powered-by'] || '', cookies:cookies.length } };
}
