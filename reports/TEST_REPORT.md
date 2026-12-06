# Marwa Renting – WhatsApp Automation Bot Test Report

**Date:** 2026-12-06  
**Project Directory:** `G:\MarwaRentingWhatsAppBot\`  
**Dedicated Bot Number:** `+91 87970 27847`  
**Existing App Status:** Untouched (`G:\Marwa Rental\`)

---

## 1. Implementation Summary
Built a Node.js (v22.15.0) WhatsApp rental-management bot under `G:\MarwaRentingWhatsAppBot\` using **WhiskeySockets/Baileys** (`@whiskeysockets/baileys`) and integrated read-only with the existing **Marwa Renting** backend (`https://marwa-renting.vercel.app/api/data`).

## 2. Selected GitHub Repository & Comparison
- **Selected:** `https://github.com/WhiskeySockets/Baileys` (`@whiskeysockets/baileys`, 11,862 stars, pushed `2026-12-05T22:16:22Z`, direct multi-device WebSocket/Noise client).
- **Compared Against:** `https://github.com/pedroslopez/whatsapp-web.js` (`wwebjs/whatsapp-web.js`, 23,021 stars, Apache-2.0, pushed `2026-12-05T19:02:39Z`, Puppeteer/Chromium-based).
- **Why Baileys was chosen:** No headless Chromium download (~200+ MB) or `C:\Users\...\AppData` browser profile writes; all session files stay strictly inside `G:\MarwaRentingWhatsAppBot\sessions\`.

## 3. Installation Status
- **Runtime:** Node.js `v22.15.0` (`G:\nodejs\node-v22.15.0-win-x64`) + portable MinGit (`G:\git`).
- **Packages Installed:** `@whiskeysockets/baileys` (`^6.7.16`), `dotenv`, `pino`, `qrcode`, `qrcode-terminal` (121 packages installed in `G:\MarwaRentingWhatsAppBot\node_modules`).
- **Import Check:** `Baileys loaded: function` verified.

## 4. Tests Passed & Failed
**Command:** `npm.cmd test` (`node --test tests/*.test.js`)  
**Result:** **8 passed, 0 failed** (`1305.19ms`) — all tests use mock data and mocked HTTP endpoints; production rental records were not modified.

| # | Test Case | Status |
| --- | --- | --- |
| 1 | Outstanding balance & bill calculations (`amount + elecWater - discount - paidAmount`) | PASSED |
| 2 | Database connectivity (`GET` read-only + HTTP 503 failure handling) | PASSED |
| 3 | Session persistence (`creds.json` detection) & disconnected state | PASSED |
| 4 | Incoming commands (`HI`, `HELP`, `BALANCE`, `BILL`, `HISTORY`, `PROPERTY`), tenant verification & isolation | PASSED |
| 5 | Admin authorization (`ADMIN_WHATSAPP_NUMBERS` enforcement) | PASSED |
| 6 | Duplicate message IDs, invalid/injection input, rate limiting, PII phone masking | PASSED |
| 7 | Reminders: admin approval required, duplicate prevention, opt-out (`STOP`) | PASSED |
| 8 | Outgoing test message template validation | PASSED |

## 5. WhatsApp Connection Status
- **Status:** **Linked & Verified (`***7847`)**
- **Verification Output:**
  - `[WHATSAPP] Connected as dedicated number ***7847`
  - `[WHATSAPP] Link verified and session saved. Exiting --link-only mode.`
- **Session Storage:** Persisted in `G:\MarwaRentingWhatsAppBot\sessions\` (`creds.json` verified).
- **Test Message (`+919447817050`) Result:**
  - **Submission Result:** `accepted`
  - **Message ID:** `3EB079638C3836E8D9CF0F`
  - **Delivery Confirmation:** `status: 1` (`PENDING` / server-submitted; handset delivery receipt not separately queried)
  - **Timestamp:** `2026-12-06T02:46:31.163Z`

## 6. Database Integration Status
- **Existing Stack:** React 19 + Vite 6 frontend (`https://marwa-renting.vercel.app/`), Vercel Serverless `/api/data`, Turso (libSQL).
- **Integration:** `MarwaReadOnlyClient` performs `GET /api/data` only (no duplicate database, no writes).

## 7. Security Considerations
- **Unofficial WhatsApp Web Risk:** Baileys uses the unofficial WhatsApp Web protocol; WhatsApp may restrict or ban accounts that send unsolicited bulk messages. Always use the dedicated number `+91 87970 27847`, never your personal account, and require admin approval before reminders.
- **Controls Implemented:** Phone-based tenant verification, admin allowlist, `useMultiFileAuthState` in `sessions/` (gitignored, silent logger), per-sender sliding-window rate limiter, duplicate message guard, input sanitization, and no `eval`/`exec`/SQL execution.

## 8. Remaining Manual Setup & Deployment Instructions
1. Copy `.env.example` to `.env` in `G:\MarwaRentingWhatsAppBot\` and set `ADMIN_WHATSAPP_NUMBERS` (and `MARWA_VERCEL_BYPASS_SECRET` if Vercel Deployment Protection is enabled).
2. Run `npm.cmd run link` inside `G:\MarwaRentingWhatsAppBot\` and scan the QR code (`qr\whatsapp-qr.png` or terminal) using **WhatsApp → Linked Devices** on `+91 87970 27847`.
3. After linking and your explicit approval, run `npm.cmd run send-test` to send the single test message to `+919447817050`.
4. Start the bot anytime with `npm.cmd start`.
