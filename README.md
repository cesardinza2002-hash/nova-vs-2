# NOVA for Even Realities G2

A personal assistant for the G2 glasses, version 0.5 (alpha). It is a web page that runs inside the Even Realities app on your phone and draws on the glasses.

## On the glasses

- **Swipe**: move between apps, or through text
- **Tap**: open or choose
- **Double-tap**: go back. On Home: leave NOVA
- **Hold** the temple or the R1 ring: jump to Home

| App | What it does | Needs |
|---|---|---|
| Calendar | Today's events and the first one tomorrow | Calendar and email |
| To-do | Your list. Tap one to mark it done | |
| Notes, Reminders | Read what you wrote on the phone. Reminders pop up at their time while NOVA is open: tap for done, double-tap for 10 more minutes | |
| Music | What is playing, with pause, skip and, where Spotify allows it, volume | Spotify |
| Weather | Now, today and tomorrow | |
| Alerts | Reminders that are due, the next event and unread emails | Calendar and email |
| Ask | Ask Claude by voice. It can also add to-dos, reminders and notes, and start Maps | NOVA server |
| Maps | A map with the next turn, for walking, biking or driving | Location permission |
| Record | Live captions and suggestions, then a summary, notes and flashcards | NOVA server |
| Translate | Live captions in English, Spanish or one more language | NOVA server |
| Briefing | Your day on one or two pages | |

Lists on the glasses show the first 20 items.

## On the phone

- **Today**: to-dos, reminders, notes and what Briefing includes
- **Apps**: Ask, recordings, Translate options and your places for Maps
- **Setup**: the steps for everything in the "Needs" column, a copy of your settings, and Troubleshooting

The **Microphone off (work)** switch at the top stops everything that listens. **Use it at the hospital, and record people only when everyone has agreed.**

## Setting it up

Open NOVA in the Even app and follow **Setup**. It shows every step and tests the result. The server has its own guide: [server/README.md](server/README.md). It is the only part that costs money.

## Where your data goes

- Settings, notes and transcripts stay on your phone. This repository is public: never put a password, key or script link in it.
- The weather comes from Open-Meteo, and Maps from OpenStreetMap services (© OpenStreetMap contributors). They receive your position, and Maps also sends the address you look for.
- Your calendar comes from your own Google script, and music from your own Spotify app.
- Speech and questions go to your own NOVA server, which uses Cloudflare and Anthropic. Ask also sends today's calendar, weather, to-dos and reminders.

## Develop

```bash
npm install
npm run dev      # local server
npx evenhub qr   # QR code for it (phone on the same Wi-Fi)
npx evenhub-simulator http://localhost:5173
npm run pack     # builds nova.ehpk for Even Hub
```

Every push to `main` publishes the web version to GitHub Pages. It contains only the built page, not `server/` or `apps-script/`.
