# NOVA for Even Realities G2

A personal heads-up assistant for the G2 glasses: a Home screen with a 5 x 3 grid of app icons under a line with the clock, date, weather and unread email.

## On the glasses

- **Hold** the temple or R1 ring: go to Home
- **Swipe**: move through the apps on Home (double-tap on Home leaves NOVA)
- **Tap**: open a page
- **Double-tap**: back to Home

## What works in this build (0.1)

| Part | Status |
|---|---|
| Clock, date | Live |
| Weather | Live, from your phone's location (Open-Meteo, no account) |
| To-do | Live, edited on the phone screen of the app |
| Calendar + unread email count | Live once you set up `apps-script/Code.gs` (steps on the phone screen) |
| Apps | Calendar, To-do, Notes, Reminders, Music, Weather, Alerts and Maps work; Ask and Record come in later builds |
| Maps | Street map that follows you, next turn, distance, arrival time and speed, for walking, biking or driving. Places are saved on the phone. Uses free OpenStreetMap services (© OpenStreetMap contributors) |
| Alerts | Overdue reminders, next event and unread emails; email senders only if you turn on `NOVA_SHOW_EMAIL` in the script |
| Music (Spotify) | Player with cover art, progress, up next and controls (volume where Spotify allows it). Needs Spotify Premium and a free Spotify developer app (steps on the phone screen) |
| Notes & reminders | Write them on the phone; read them in the Notes and Reminders apps; reminders pop up on the glasses at their time while NOVA is open |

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
