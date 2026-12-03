# Phone PC tools

The iOS WKWebView receives these screens from the desktop remote bundle. Home now has Claude Desktop, PC camera and PC microphone actions. Desktop and iOS changes must both be deployed for the complete playback behavior.

## Claude Desktop

- Windows-only process status and fixed launch command: `claude.status`, `claude.launch`. Discovery uses the installed Claude Appx package, then standard per-user install paths. No client-supplied executable, path or shell arguments.
- Saved Desktop sessions reuse `agent-sessions:list`, filtering Claude records with `app=desktop`. Refresh every 5 seconds while visible; search title/folder.
- Live interaction uses the existing PC Screen control or the official `https://claude.ai/code` link after `/rc` is enabled in the Desktop session. This is not a custom Claude API integration and does not automatically enable Remote Control.
- Continuing a saved session uses the existing new-TermFlow-tab flow. The UI explicitly tells the user to stop that session in Desktop first. It does not attach to the running Desktop process.
- PC, Tailscale and TermFlow Remote Access must remain available. Starting a powered-off computer or starting TermFlow itself is not implemented.

## Camera and microphone

- Separate modes: camera is video-only, microphone is audio-only. No recording or file storage.
- Authenticated WebSocket calls (`media.start/poll/answer/stop`), with ownership tied to the socket, not a client-supplied device ID. Another socket cannot access or stop its stream.
- A sandboxed dedicated Electron window shows the requesting paired device and asks for permission for each request. Capture is denied before approval. The window remains visible, always on top, with a stop action. Closing it destroys the capture context.
- WebRTC SDP travels through the authenticated socket. No external STUN/TURN service is configured. Direct LAN/Tailscale connectivity is required; some firewall/network configurations may prevent media.
- Stop on local rejection/close, phone screen exit/backgrounding, socket disconnect/revocation, 12-second heartbeat expiry, 60-second consent expiry, or 15-minute maximum session length.
- iOS permits inline playback without a second autoplay gesture. The phone does not request its own camera/microphone for receiving these streams.

## Validation and delivery

- Unit tests cover pre-consent permission denial, IPC sender checks, ownership isolation, timeout/close/disconnect cleanup, authentication and fixed launcher behavior.
- Playwright uses synthetic capture only: consent, real WebRTC video/audio reception, refusal, navigation/disconnect shutdown and Desktop list/search.
- Real iPhone playback, physical PC devices and a cross-network Tailscale connection require an installation smoke test. An xtool build alone does not verify these.
- The documented patched xtool binary for preserving App Groups was absent at `/home/umut/src/xtool-appgroups/.build/release/xtool` during this change. Stock xtool build succeeded; do not claim an App Group-preserving device install from that build.

Validated 2026-11-11: `npm run verify` (934 passed, 1 skipped), 3 additional launcher unit tests, 4 `remote-pc-tools.spec.ts` E2E tests, and `xtool dev build` passed. E2E recordings used synthetic devices only.
