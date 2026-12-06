# Marwa Renting – WhatsApp Automation Bot

Read-only WhatsApp rental-management assistant built with **WhiskeySockets/Baileys** (`@whiskeysockets/baileys`) and integrated with the existing **Marwa Renting** backend (`https://marwa-renting.vercel.app/api/data`).

## Important Notice (Unofficial WhatsApp Web)
This project uses Baileys (unofficial WhatsApp Web multi-device protocol). Automated messaging on WhatsApp Web carries account restriction/ban risk if abused. Always use the dedicated number (`+91 87970 27847`), never your personal account, and never send unapproved bulk messages.

## Setup (G: Drive Only)
1. Copy `.env.example` to `.env` and set `ADMIN_WHATSAPP_NUMBERS` (and `MARWA_VERCEL_BYPASS_SECRET` if Vercel Deployment Protection is enabled).
2. Run tests:
   ```powershell
   npm.cmd test
   ```
3. Link the dedicated WhatsApp number (`+91 87970 27847`) via QR code:
   ```powershell
   npm.cmd run link
   ```
   Scan the terminal QR or `qr\whatsapp-qr.png` from WhatsApp → **Linked Devices**.
4. Start the bot:
   ```powershell
   npm.cmd start
   ```
5. Send the single authorized test message (only after linking & approval):
   ```powershell
   npm.cmd run send-test
   ```
