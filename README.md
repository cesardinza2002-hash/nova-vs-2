# NOVA for Even Realities G2

A personal heads-up assistant for the G2 glasses: a Home screen with a calendar, to-do and music widgets, the clock, date and weather in the corner, and a menu you open by holding the temple or ring.

## On the glasses

- **Hold** the temple or R1 ring: open the menu
- **Swipe**: move through the menu
- **Tap**: open a page
- **Double-tap**: back to Home

## What works in this build (0.1)

| Part | Status |
|---|---|
| Clock, date | Live |
| Weather | Live, from your phone's location (Open-Meteo, no account) |
| To-do | Live, edited on the phone screen of the app |
| Calendar + unread email count | Live once you set up `apps-script/Code.gs` (steps on the phone screen) |
| Menu: Home, Ask, Music, Alerts, Maps, Notes, Record | Menu works; Home, Music and Notes are built, the rest come in later builds |
| Music (Spotify) | Home widget with cover art; Music page with player, progress, volume, up next and controls. Needs Spotify Premium and a free Spotify developer app (steps on the phone screen) |
| Notes & reminders | Write them on the phone; read them under Menu → NOTES; reminders pop up on the glasses at their time while NOVA is open |

## Load it on your glasses (developer mode)

1. In the Even Realities app, turn on developer mode for Even Hub.
2. Scan the QR code for the app's web address. Make one with `npx evenhub qr --url <address>`.

## Develop

```bash
npm install
npm run dev          # local server
npx evenhub qr       # QR for the local server (phone on the same Wi-Fi)
npm run pack         # build nova.ehpk for Even Hub
```

The simulator: `npx evenhub-simulator http://localhost:5173`.
