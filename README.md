# SocialAI Lite — AI Sales Inbox for Facebook & Zalo

[![M8ven Score](https://m8ven.ai/badge/mcp/dangkhoagms-socialai-lite-eqwkpk?v=8cb64f4d575da7badaaf922a50988e04)](https://m8ven.ai/mcp/dangkhoagms-socialai-lite-eqwkpk?s=readme)
[![SocialAI Lite MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/dangkhoagms/SocialAI-Lite/badges/score.svg)](https://glama.ai/mcp/servers/dangkhoagms/SocialAI-Lite)

**English** · [Tiếng Việt](README.vi.md)

Built by [dangkhoagms.com](https://dangkhoagms.com)

**Website:** <https://dangkhoagms.com/social-ai> — a quick tour with a live demo, screenshots and install steps.

A self-hosted, local-first sales assistant that brings **Zalo** and **Facebook** (Messenger, comments, Fanpages)
into one inbox, drafts replies with AI, and helps you **find buyers** in Facebook groups and on Google Maps.
It can also be driven from **Claude** through MCP servers.

Everything runs on your own computer: your logins, cookies and customer messages never leave it.

## Features

- **Unified inbox** — Zalo (1-on-1 and groups), Facebook Messenger, post comments and Fanpage inbox in one place.
  Send images, PDF quotes and files (paste, drag and drop, or the **Image/File** button).
- **Chat tools for Zalo and Messenger** — color tags with a tag bar and tag filter (tags can be assigned to a
  staff member), message templates (type `/` to insert, `{{ten}}` becomes the customer's name), an image library,
  scheduled messages, search inside a chat, a banned-keyword filter, and a conversation panel with internal notes
  and orders. A **full-screen** button hides the rest of the app while you chat.
  Messenger images are sent through a connected Fanpage only.
- **Zalo contacts and campaigns** — friends, groups and your own contact book; filter by tag and send a campaign
  with the customer's name, random wording and template images, then follow who replied.
- **AI-drafted replies with approval** — AI writes the reply, you approve before anything is sent.
  Choose OpenAI (API key), Codex or Claude.
- **Lead finder in Facebook groups** — scan groups for buying-intent keywords ("need to buy", "price please"…),
  tell buyers apart from sellers, save them as leads.
- **B2B prospecting brain** — scan Google Maps and Fanpages area by area for shops (minimarts, dealers…) with
  phone numbers, filtering out big chains and duplicates. Track each lead New → Contacted → Interested → Won,
  schedule call-backs, generate outreach messages, export CSV.
- **Automated workflows** — run on a schedule or on new messages (Facebook, Zalo): scan groups at 9:00 and 15:00,
  remind you of unanswered chats, morning digest, end-of-day report, notify your team.
  No workflow step ever messages a customer on its own.
- **Zalo group AI** — read Zalo groups and set AI to read-only, draft or auto-reply.
- **Activity log** — everything the app did.
- **Bilingual UI** — English and Vietnamese; switch with the **VI | EN** toggle at the bottom of the sidebar.
- **Claude MCP integration** — find leads and build workflows by chatting with Claude Desktop or Claude Code.

## Screenshots

| Approve AI-drafted replies | Zalo + Messenger inbox |
|---|---|
| ![Pending approval](docs/screenshots/approve-en.png) | ![Inbox with AI suggestion](docs/screenshots/inbox-en.png) |

**Zalo chat with tags, AI suggestion and the conversation panel**

![Zalo chat with tags and conversation info](docs/screenshots/chat-zalo-en.png)

**Messenger in full screen: type `/` for templates, notes and orders per customer**

![Messenger full screen with templates and notes](docs/screenshots/chat-messenger-en.png)

**Add a Zalo account by scanning a QR code inside the app**

![Zalo QR sign-in](docs/screenshots/zalo-qr-en.png)

<sub>Demo data with fictional customers.</sub>

## Download and run (no git, no commands)

1. Install [Node.js](https://nodejs.org) LTS (22 or later) and Google Chrome.
2. Download the latest **`SocialAI-Lite-v….zip`** from [Releases](https://github.com/dangkhoagms/SocialAI-Lite/releases/latest) and unzip it.
3. Double-click **`Start-SocialAI-Mac.command`** (macOS) or **`Start-SocialAI-Windows.bat`** (Windows).
   - macOS blocks it the first time: right-click the file → **Open** → **Open**.
   - Windows says "Windows protected your PC": click **More info** → **Run anyway**.
4. The first run installs dependencies (a few minutes), then the app opens in your browser.

Keep the terminal window open while you use the app. Closing it stops the app. To update, unzip the new
version and copy your `data` folder and `.env` file into it.

## Set up with Claude (no technical skills needed)

1. Install the [Claude desktop app](https://claude.ai/download) and sign in (the **Code** tab needs a paid plan).
2. Download the zip from [Releases](https://github.com/dangkhoagms/SocialAI-Lite/releases/latest) (or **Code → Download ZIP** on this page) and unzip it, e.g. into `Documents/SocialAI-Lite`.
3. In Claude open the **Code** tab, choose that folder and send:

   > Install and run this app for me. I'm not technical — explain each step simply.

Claude follows [CLAUDE.md](CLAUDE.md): it checks Node.js and Chrome, installs everything, starts the app
and opens it in your browser. Click **Allow** when it asks to run a command. Then the app's step-by-step
setup walks you through adding your Zalo (scan a QR code) and Facebook accounts and choosing the AI.

## Requirements

- [Node.js](https://nodejs.org) 22 or later (LTS)
- Google Chrome

Why `playwright-core` is a runtime dependency: the app uses it to drive **your own installed Chrome**
for Facebook sign-in, group and Page scanning, and Google Maps lead search, which have no public API.
It is loaded only when one of those features opens the browser, and it never downloads a browser itself.
The MCP servers in [`mcp/`](mcp/) do not use it, or any other npm package: they need only Node.js.

## Installation (from source)

```bash
npm ci
cp .env.example .env        # Windows: copy .env.example .env
npm start
```

Then open <http://127.0.0.1:8789>.

Next time, just run `npm start` and open the same address. Stop the app with Ctrl+C in the terminal.

## Getting started

- **Accounts** — sign in with **your own** Facebook and Zalo accounts (one person, one machine, one set of accounts). For Zalo, choose *Add account → Open Zalo QR code* and scan it with the Zalo app on your phone.
- **Fanpage → Connect** — connect your company Page to reply to customers as the Page.
- **Settings** — choose the AI that drafts replies (OpenAI key, Codex or Claude).
- **Chrome extension** (optional, to scan using the Chrome you are already signed in to) — download it from the
  Overview page and install it with *Load unpacked* in `chrome://extensions`.

## Daily use

| Section | What it is for |
|---|---|
| Messages | Zalo / Messenger chat; send images, PDF quotes and files; tags, templates, scheduled messages, notes and orders; full screen |
| Comments | Reply to customers asking for prices under your posts |
| Page inbox | Messages and comments sent to your Fanpage |
| Pending approval | AI-drafted replies waiting for you to approve |
| Customers (Leads) | B2B prospecting: Google Maps / Fanpage scans by area, pipeline stages, call-backs, AI outreach, CSV export |
| Automated workflows | Scheduled or event-triggered jobs for Facebook and Zalo; never message customers automatically |
| Group lead hunting | Scan Facebook groups by keyword → list of buyers |
| Zalo groups / Zalo AI | Read Zalo groups; choose AI read-only / draft / auto-reply |
| Zalo contacts | Friends, groups and the app's own contact book; find a Zalo by phone number |
| Campaign | Send to customers filtered by tag, with name, random wording and images; track sent, failed and replies |
| Zalo management | Tags, staff, templates, image library, banned keywords, linked accounts and data sync (used by Messenger too) |
| Activity history | Everything the app has done |

## MCP servers

SocialAI Lite ships four **stdio MCP servers** (98 tools) written in plain Node.js, with no MCP SDK needed.
Source: [`mcp/`](mcp/). The shared JSON-RPC framework is [`mcp/lib.mjs`](mcp/lib.mjs).
The servers call the app's keyed local API (`/api/claude/*`, implemented in [`src/`](src/)), so SocialAI must be running (`npm start`).

| Server | Source | Tools | What it does |
|---|---|---|---|
| `socialai-zalo` | [`mcp/zalo-mcp.mjs`](mcp/zalo-mcp.mjs) | 29 | Zalo inbox and threads, search, tags, notes, orders, friends, groups, campaigns, sync |
| `socialai-facebook` | [`mcp/facebook-mcp.mjs`](mcp/facebook-mcp.mjs) | 28 | Fanpage comments and Messenger, AI reply drafts, posts, insights, page brain |
| `socialai-leads` | [`mcp/leads-mcp.mjs`](mcp/leads-mcp.mjs) | 29 | Lead hunting in Facebook groups, comment radar, Google Maps B2B leads |
| `socialai-workflows` | [`mcp/workflows-mcp.mjs`](mcp/workflows-mcp.mjs) | 12 | Build, run and monitor automation workflows |

Every tool declares `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint` inline in its definition.
[`tests/mcp-tools.test.mjs`](tests/mcp-tools.test.mjs) lists all 98 tools by name with the hints each must have.
Tools that a customer can see or that delete data are gated: the first call returns a preview,
and the action runs only when called again with the one-time `confirm` code. Tests: [`tests/`](tests/) (`npm test`).

Run a server directly, or add it to any MCP client:

```bash
npm run mcp:zalo        # or mcp:facebook, mcp:leads, mcp:workflows
npm run mcp:all         # all four servers (98 tools) in one process
node mcp/all-mcp.mjs    # the same, without npm (package.json "main" / bin "socialai-mcp")
```

```json
{
  "mcpServers": {
    "socialai-zalo": { "command": "node", "args": ["/path/to/SocialAI-Lite/mcp/zalo-mcp.mjs"] }
  }
}
```

The [`Dockerfile`](Dockerfile) runs all four servers (`mcp/all-mcp.mjs`, no npm install needed).
Listing tools works on its own; calling them needs SocialAI running on the host:

```bash
docker build -t socialai-mcp .
docker run -i --rm -e SOCIALAI_URL=http://host.docker.internal:8789 \
  -v "$PWD/data/claude-api.json:/key.json:ro" -e SOCIALAI_KEY_FILE=/key.json socialai-mcp
```

## Lead hunting and workflows with Claude (optional)

If you have **Claude Desktop** or **Claude Code**, install the MCP servers (`socialai-leads` for lead hunting,
`socialai-workflows` for workflows, `socialai-zalo` for Zalo messages and customers) with one command while SocialAI is running:

```bash
npm run mcp:setup
```

Restart Claude and ask in plain language, for example:

- "Find Facebook groups about cosmetics orders"
- "Scan 5 groups I've joined for people who want to buy lipstick or sunscreen"
- "Save the buyers and export a CSV"
- "Run the lead brain in Binh Duong" · "Find 20 minimarts in Di An on Google Maps" · "Who do I need to call back today?"
- "Build a workflow that scans wholesale groups at 9:00 and 15:00 for buyers and notifies me on Zalo" · "Which workflows are failing?"
- "What's new on Zalo?" · "Read Lan's messages and draft a reply" · "Send this quote PDF to Lan" · "Tag Lan as VIP and add an order"

Claude uses the Facebook account signed in to SocialAI to scan, marks who is a **buyer** and who is a **seller**,
and saves them under *Group lead hunting*. Claude only replies to a customer's comment when you approve that exact reply.
Workflows built by Claude are always saved disabled; Claude asks before enabling, test-running or deleting them.
On Zalo, anything a customer can see (messages, files, reactions, friend requests, campaigns) is previewed first and only sent
after you approve it; the app enforces this with a one-time code.

Remove: `npm run mcp:setup -- --remove`. Print the config to paste yourself: `npm run mcp:setup -- --print`.

**Keep your accounts safe:** scan groups once or twice a day, fewer than 10 groups each time, and never mass-message strangers.

## Translations

The UI is written in Vietnamese and translated on the fly from `public/i18n/en.js`.
After changing UI text, list strings that still need an English translation with:

```bash
node scripts/i18n-extract.mjs
```

## Data and privacy

Everything (login cookies, customer messages) is stored in the `data/` folder on your machine.
**Never share the `data/` folder or the `.env` file with anyone.**

## Author

Created and maintained by **[dangkhoagms.com](https://dangkhoagms.com)**.

## License

[PolyForm Shield 1.0.0](LICENSE): free for personal use and for shops and businesses, including selling to your own customers.
You may not use it to provide a product that competes with SocialAI Lite.
