# SocialAI Lite — notes for Claude

SocialAI Lite is a local Node.js app (Zalo + Facebook sales inbox with AI-drafted replies).
It runs only on the user's own computer at `http://127.0.0.1:<PORT>` (default 8789).

Most people who open this folder in Claude are **not technical**. They want the app installed and
running. When the user asks to install, set up, run or open the app ("cài app", "chạy app",
"set this up"), follow the playbook below.

## How to talk to the user

- Reply in the user's language (Vietnamese if they write Vietnamese). Short sentences, no jargon.
- Before each step, say in one line what you are about to do and why. After it, say whether it worked.
- Run the commands yourself. Never ask the user to type commands unless a step needs their password
  or an installer window (then tell them exactly what to click).
- When something fails, read the error, fix it and retry. Explain the fix in one sentence.

## Setup playbook

Work from the repository root. Check each step before moving on.

1. **Node.js 22 or later.** Run `node -v`.
   - Missing or older than 22: tell the user to install the LTS version from <https://nodejs.org>
     (download the installer, click Next until it finishes), then reopen this folder in Claude so the
     new `node` is found. On macOS with Homebrew already installed, `brew install node` also works.
2. **Google Chrome.** Needed for Facebook sign-in and scanning. If it is not installed, ask the user
   to install it from <https://www.google.com/chrome/>. Zalo QR sign-in does not need Chrome.
3. **Dependencies.** Run `npm ci` (use `npm install` only if `npm ci` fails because the lock file is
   out of sync). It can take a few minutes; say so.
4. **Config file.** If `.env` does not exist, copy `.env.example` to `.env`
   (`cp .env.example .env`, Windows: `copy .env.example .env`). Do not overwrite an existing `.env`.
   Leave `OPENAI_API_KEY` empty unless the user gives you a key; the AI can also be chosen later in
   the app's Settings.
5. **Start the app.** Run `npm start` as a background process so it keeps running.
   - It prints `SocialAI → http://127.0.0.1:<PORT>`. Confirm with
     `curl -s http://127.0.0.1:<PORT>/api/health`.
   - "Cổng … đang bận" / port in use: if another SocialAI is already running there, just use it.
     Otherwise set `PORT=8791` (or the next free port) in `.env` and start again.
6. **Open it.** Open `http://127.0.0.1:<PORT>` in the user's browser (macOS: `open <url>`,
   Windows: `start <url>`). The **step-by-step setup** opens by itself on first launch.
7. **Hand over.** Tell the user what to do in the app, in this order:
   - *Thêm tài khoản / Add account*: Zalo shows a QR code inside the app — scan it with the Zalo app
     on the phone and tap Log in (several accounts can be scanned one after another). Facebook opens
     a separate browser window to sign in as usual.
   - *Kết nối AI / Connect AI*: choose OpenAI (paste a key), Codex or Claude.
   - Optional: install the Chrome extension from the Overview page (*Load unpacked* in
     `chrome://extensions`).
   - The UI language can be switched with **VI | EN** at the bottom of the sidebar.
8. **Optional — Claude tools (MCP).** Only if the user wants Claude to work with their leads,
   workflows and Zalo: run `npm run mcp:setup` (adds the `socialai-leads`, `socialai-workflows` and
   `socialai-zalo` servers to Claude Desktop / Claude Code), then tell them to restart Claude. `npm run mcp:setup -- --remove`
   undoes it.

Next time the user only needs `npm start` and the same address. Stop the app with Ctrl+C in its
terminal (or stop the background process you started).

## Safety rules

- **Never** read, print, copy, upload or commit `.env` or anything in `data/`. They hold the user's
  login cookies and API keys. Don't paste them into chat or send them to any website.
- Never sign in, scan a QR code, or type passwords for the user. Sign-in is always done by the user.
- Never send messages, posts or comments to customers from the app on the user's behalf unless they
  explicitly ask for that specific message.
- Don't change the code during setup. If setup can't work without a code change, explain why and ask.

## For developers

- Server: `server.js` + `src/` (no build step). Frontend: plain ES modules in `public/`.
- Zalo for Claude: `src/claude-zalo/` (API) → `mcp/zalo-mcp.mjs` (tools) → `.claude/skills/social-ai-zalo/` (how to
  use them). `.mcp.json` loads it as `lite-zalo` in this folder. Actions a customer can see, and deletes, go in
  the gated group (preview + one-time `confirm` code). Run `npm test` after changes.
- UI text is written in Vietnamese and translated to English at runtime from `public/i18n/en.js`.
  After changing UI text, run `node scripts/i18n-extract.mjs` and add the strings it lists.
