# DANGKHOAGMS - Social AI · Extension

1. Open chrome://extensions, enable Developer mode.
2. Click Load unpacked and select this folder (containing manifest.json).
3. Remove the old "SocialAI Local" extension if installed (the rename makes Chrome treat this as a new extension; synced data lives in the dashboard, nothing is lost) and disable the original RevidAPI extension; reload Facebook/TikTok/Zalo tabs.
4. Open the extension Options, press Test connection. Start SocialAI on http://127.0.0.1:8789 first.
5. Open a logged-in social tab and explicitly press Sync account.

Destination is fixed to SocialAI on 127.0.0.1:8789. Redirects are refused; stale stored server URLs are ignored. Cookie/lead writes require a SocialAI health response. No OpenAI key belongs in this extension.

Preserved: account sync, group/feed/comment scanning, lead sync, approved dashboard scan/DM tasks, optional auto-scanning (off by default). Generic arbitrary HTTP execution is disabled, matching the SocialAI server.

Vendor requests from the extension and supported social origins are blocked by a declarative network rule. Ordinary browsing elsewhere is not modified. Local dashboard data may be sent to OpenAI by SocialAI when you use AI features.

Derived from RevidAPI Social extension 1.4.0; original LICENSE preserved. Not affiliated with or published by the original vendor.

## Zalo Web (1.1.0)
Open the SocialAI dashboard in the same Chrome profile as chat.zalo.me, then choose Zalo Web. Find the tab, open a conversation in Zalo, and press Read. Only rendered text (at most 30 segments, 12,000 characters) is read; images, files and older unloaded history are not fetched. Sender roles are not inferred.

Review the displayed transcript before pressing AI draft: this sends that transcript and your guidance directly to OpenAI using the server's key. You can also type a draft manually without AI. Fill draft activates the Zalo tab and inserts text only; you must press Send yourself. Changed conversation/messages, existing editor text and snapshots older than five minutes are rejected. No Zalo cookies or session tokens are needed by this bridge. UI selectors verified on Zalo Web on 2026-11-20; future site changes may require updates.

After updating this folder, reload DANGKHOAGMS - Social AI in chrome://extensions, then reload the local dashboard and Zalo tab.
