/* Trang giới thiệu: khung chat chạy mẫu, xem ảnh app, đổi ngôn ngữ VI | EN.
   Chữ tiếng Việt nằm sẵn trong HTML; EN chỉ thay các phần có data-i18n. */
(() => {
  const EN = {
    "skip": "Skip to content",
    "nav.views": "Look inside", "nav.day": "Features", "nav.install": "Install", "nav.get": "Download",
    "hero.title": "Answer Zalo and Facebook customers in one place, with replies drafted by AI.",
    "hero.lead": "Messages, comments and your Fanpage land in one inbox. AI writes the reply, you read it and click send. Your accounts and customer messages stay on your computer, not on anyone else's server.",
    "hero.get": "Download SocialAI Lite", "hero.gh": "See the source on GitHub",
    "hero.fine": "Free for personal use and shops. Runs on macOS and Windows, needs Node.js 22 or later.",
    "demo.cap": "Demo data, fictional customer. The chat stays in Vietnamese, as your customers write.",
    "demo.replay": "Replay",
    "views.title": "Look around the app before you download",
    "v1.t": "Zalo chat", "v1.d": "Color tags in the list, an AI-suggested reply, the customer info panel.",
    "v2.t": "Messenger in full screen", "v2.d": "Type / to insert a template, keep internal notes and orders per customer.",
    "v3.t": "Approve AI drafts", "v3.d": "Replies to messages and comments wait for you to edit or send.",
    "v4.t": "Add Zalo with a QR code", "v4.d": "Scan with your phone inside the app, add several accounts in a row.",
    "day.title": "A sales day with SocialAI",
    "day.sub": "Each feature sits where you need it during the day.",
    "d1.t": "Read the morning digest", "d1.d": "A workflow collects unanswered chats, today's call-backs and last night's group scan, and sends them to you on Zalo.",
    "d2.t": "Reply from one inbox", "d2.d": "Zalo 1-on-1 and groups, Messenger, post comments and your Fanpage inbox. AI drafts the reply, type <kbd>/</kbd> for a template, <code>{{ten}}</code> becomes the customer's name. Paste or drag images and PDF quotes.",
    "d3.t": "Tag, note, take the order", "d3.d": "Color tags per customer, filter the list by tag, assign tags to staff. Internal notes and orders sit right next to the chat.",
    "d4.t": "Find new customers", "d4.d": "Scan Facebook groups for people asking \"need to buy\" or \"price please\" and set them apart from sellers. Find shops with phone numbers on Google Maps, area by area.",
    "d5.t": "Follow up and schedule tomorrow", "d5.d": "Send a Zalo campaign to customers filtered by tag, with their name and template images. Schedule messages and see who replied. Banned keywords stop a slip before it is sent.",
    "day.ai": "AI drafts with OpenAI, Codex or Claude, your choice. No workflow ever messages a customer on its own: every message a customer gets is one you clicked send on.",
    "pv.title": "Your data lives in one folder on your computer",
    "pv.sub": "The app runs at 127.0.0.1, which is your own computer. There is no SocialAI account and no middle server reading your customers' messages.",
    "pv.warn": "Never send the data/ folder or the .env file to anyone: they hold your signed-in sessions.",
    "pv.t1": "Zalo and Facebook sign-in sessions", "pv.t2": "customer messages and comments", "pv.t3": "tags, notes, orders", "pv.t4": "image library, templates", "pv.t5": "your AI key",
    "ins.title": "Installed in minutes, no commands to type",
    "ins.s1": "Install Node.js", "ins.d1": "Get the LTS version at <a href=\"https://nodejs.org\">nodejs.org</a> and click Next to the end. Google Chrome is needed too.",
    "ins.s2": "Download and unzip", "ins.d2": "Download SocialAI-Lite-v….zip from the Releases page and unzip it.",
    "ins.s3": "Double-click to run", "ins.d3": "Open Start-SocialAI-Mac.command or Start-SocialAI-Windows.bat. The app opens in your browser and walks you through adding accounts.",
    "ins.claude": "Rather not install it yourself? Open the app folder in the Code tab of the Claude app and send:",
    "ins.prompt": "Install and run this app for me. I'm not technical — explain each step simply.",
    "ins.readme": "Read the full guide",
    "foot.by": "made by", "foot.license": "Free for individuals, shops and businesses (PolyForm Shield 1.0.0 license)",
  };

  const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
  const VI = {};
  for (const el of $$("[data-i18n]")) VI[el.dataset.i18n] = el.innerHTML;
  let lang = "vi";
  try { lang = localStorage.getItem("site.lang") || "vi"; } catch {}

  /* ------------------------------ Ngôn ngữ ------------------------------ */
  const shot = (name) => `screenshots/${name}-${lang}.png`;
  function setLang(l) {
    lang = l === "en" ? "en" : "vi";
    document.documentElement.lang = lang;
    for (const el of $$("[data-i18n]")) {
      const v = (lang === "en" ? EN : VI)[el.dataset.i18n];
      if (v != null) el.innerHTML = v;
    }
    for (const b of $$("[data-lang]")) b.setAttribute("aria-pressed", String(b.dataset.lang === lang));
    const img = $("#view-img");
    img.src = shot(img.dataset.shot);
    img.alt = $('[role="tab"][aria-selected="true"] b').textContent;
    try { localStorage.setItem("site.lang", lang); } catch {}
  }

  /* ------------------------------ Xem ảnh app ------------------------------ */
  function select(tab) {
    for (const b of $$('[role="tab"]')) b.setAttribute("aria-selected", String(b === tab));
    const img = $("#view-img");
    img.classList.add("fade");
    img.onload = () => img.classList.remove("fade");
    img.dataset.shot = tab.dataset.tab;
    img.src = shot(tab.dataset.tab);
    img.alt = tab.querySelector("b").textContent;
  }
  $(".view-list").addEventListener("keydown", (e) => {
    const keys = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
    if (!(e.key in keys)) return;
    e.preventDefault();
    const tabs = $$('[role="tab"]'), i = tabs.indexOf(document.activeElement);
    const next = tabs[(i + keys[e.key] + tabs.length) % tabs.length];
    next.focus(); select(next);
  });
  // Tải sẵn ảnh để đổi tab không bị trắng
  const preload = () => $$('[role="tab"]').forEach((t) => { new Image().src = shot(t.dataset.tab); });

  /* ------------------------------ Khung chat mẫu ------------------------------ */
  // Mỗi bước thêm một lớp: khách hỏi → AI gợi ý → bấm "Dùng câu này" → tin đi → thẻ đổi, có đơn.
  const demo = $("#demo"), STEPS = [900, 1700, 1100, 500, 1100];
  let timers = [];
  function play() {
    timers.forEach(clearTimeout); timers = [];
    demo.className = "demo";
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { demo.classList.add("at1", "at2", "at3", "at4", "at5"); return; }
    let t = 0;
    STEPS.forEach((d, i) => { t += d; timers.push(setTimeout(() => demo.classList.add(`at${i + 1}`), t)); });
  }
  // Chạy khi khung chat lọt vào màn hình lần đầu
  new IntersectionObserver((es, io) => { if (es.some((e) => e.isIntersecting)) { play(); io.disconnect(); } }, { threshold: .4 }).observe(demo);

  document.addEventListener("click", (e) => {
    const l = e.target.closest("[data-lang]");
    if (l) return setLang(l.dataset.lang);
    const t = e.target.closest('[role="tab"]');
    if (t) return select(t);
    if (e.target.closest("#replay")) play();
  });
  setLang(lang);
  window.addEventListener("load", preload);
})();
