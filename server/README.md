# NOVA server

A small helper that lives on the internet for the NOVA glasses app. The app's web page is public, so it cannot hold a secret key. This server holds the key, and only answers someone who knows your NOVA password.

It turns speech into text, answers questions, translates, suggests, and turns recordings into notes. **It does not save your recordings, transcripts or questions**, and it does not write them to a log. It stores only today's date and how many times each feature was used.

> **Before you record anyone**
>
> - **Florida needs everyone's consent.** Recording a private conversation without the agreement of every person in it can be a crime. Ask first, every time.
> - **Never use this at a hospital**, or anywhere you might pick up patient information. It is a personal project with none of the protections health information legally needs.
> - Speech goes to Cloudflare and text goes to Anthropic for processing. Anthropic may keep text for up to 30 days, or longer where its policies say so.

---

## Setting it up

You need two things. Everything happens in the browser.

| Account | What it is for | Cost |
|---|---|---|
| [Cloudflare](https://dash.cloudflare.com/sign-up) | Runs the server and turns speech into text | Free plan |
| [Anthropic](https://platform.claude.com) | The AI that answers and writes notes | Pay for what you use |

(You also use the GitHub account you already have.)

### Step 1. Get your Anthropic key

1. Sign in at [platform.claude.com](https://platform.claude.com). This is separate from the Claude chat app.
2. Open **Billing** and add a small amount, such as $5. **Leave auto-reload off.** Then, whatever goes wrong, you can never lose more than you put in.
3. Open **API keys**, create a key named `nova`, and copy it. It starts with `sk-ant-` and is shown only once.

### Step 2. Make up a NOVA password

At least **20 characters**, letters and numbers only. A password manager can make one. Keep it somewhere safe: you will type it into the NOVA app too.

### Step 3. Press the button

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cesardinza2002-hash/nova-vs-2/tree/main/server)

1. Sign in to Cloudflare, and connect GitHub when it asks.
2. Keep the suggested names. If it offers to make the new GitHub copy **private**, say yes.
3. It asks for two secrets. Delete any example text and paste:
   - `NOVA_TOKEN`: your password from step 2
   - `ANTHROPIC_API_KEY`: your key from step 1
4. Press **Create and deploy** and wait a few minutes.
5. Copy the address it shows. It looks like `https://nova-server.YOUR-NAME.workers.dev`.

The words on Cloudflare's pages may differ a little from these.

### Step 4. Check it

Open your address with `/health` on the end. You should see:

```
{"ok":true,"features":{"ask":true,"transcribe":true}}
```

If something says `false`, a secret is missing or the password is under 20 characters. In Cloudflare open **Workers & Pages → nova-server → Settings → Variables and Secrets** and fix it there.

Then, in NOVA on your phone, open **Setup → NOVA server**, type the address (without `/health`) and your NOVA password, and tap **Save and test**. To test the Anthropic key too, open **Apps** and type a question under **Ask Claude**.

### If the button does not work

1. In Cloudflare open **Workers & Pages → Create application** and choose **GitHub**.
2. Pick the `nova-vs-2` repository.
3. Name the project exactly `nova-server`, and set the **root directory** to `server`.
4. Press **Save and Deploy**.
5. Open **Settings → Variables and Secrets** and add `NOVA_TOKEN` and `ANTHROPIC_API_KEY`, both with type **Secret**.

One difference: the button makes a separate copy, which does not receive later improvements by itself. This second way updates whenever `nova-vs-2` changes.

If you are comfortable with a terminal: `cd server && npm install && npx wrangler deploy`, then `npx wrangler secret put NOVA_TOKEN` and `npx wrangler secret put ANTHROPIC_API_KEY`.

### Turning it off

- **Pause:** in **Settings → Variables and Secrets**, delete the `NOVA_TOKEN` secret in Cloudflare. The server then refuses everyone.
- **Lost phone, or someone knows the password:** change `NOVA_TOKEN` to a new one, and type the new one in NOVA under **Setup → NOVA server**.
- **For good:** in Cloudflare, **Workers & Pages → nova-server → Settings → Delete**. Then delete the `nova` key at Anthropic.

---

## What it costs

**Speech: $0 on Cloudflare's free plan.** It includes about 3 and a half hours of audio a day (10,000 "neurons", and this speech model uses 46.63 a minute). Past that, speech stops until the next day instead of charging you. Cloudflare's paid plan ($5 a month) would carry on at about 3 cents an hour.

**The AI: roughly $3 a month**, for this much use:

| Use in a month | How it is worked out | Cost |
|---|---|---|
| 300 questions | 1,500 tokens in, 300 out each | $0.09 |
| 2,000 translated phrases | 500 in, 150 out each | $0.25 |
| 8 two-hour lectures with live suggestions | 160 suggestions each, 2,300 in, 200 out | $0.42 |
| Notes from those 8 lectures | 35,000 in, 5,000 out each | $1.92 |
| **Total** | | **about $2.70** |

These are estimates, not measurements. A token is a piece of a word. Prices used (December 2026, per million tokens): Claude Haiku 5.5 $0.10 in and $0.50 out; Claude Opus 5.6 $4 in and $20 out. Setting `ANALYZE_MODEL` to `claude-sonnet-5-6` halves the cost of notes.

### Daily limits

If your password leaked, these limits slow the damage. They reset at midnight UTC (7 or 8 pm in Florida).

| Feature | Per day | Setting to change it |
|---|---|---|
| Speech pieces | 3,000 | `DAILY_TRANSCRIBE_LIMIT` |
| Translations | 3,000 | `DAILY_TRANSLATE_LIMIT` |
| Suggestions | 600 | `DAILY_SUGGEST_LIMIT` |
| Questions | 300 | `DAILY_ASK_LIMIT` |
| Notes from a recording | 15 | `DAILY_ANALYZE_LIMIT` |

What they do and do not promise:

- They are exact. One counter handles requests one at a time, so many at once cannot sneak past. If the counter cannot be reached, the server refuses rather than spending.
- They count requests, not dollars. With the largest possible requests all day, the worst case is very roughly $15 a day.
- A request that fails after it was counted still counts.
- **The real safety net is prepaid credit with auto-reload off.**

---

## For whoever connects the app

Base address: the `workers.dev` address. The user types it and the password on the phone screen; **never put either in the app's code, which is public.** For the packaged `.ehpk`, the server's address must also be in the `network` whitelist in `app.json`.

Every request except `GET /health` needs `Authorization: Bearer <NOVA_TOKEN>`. Any origin is allowed, including `null`. Bodies and replies are JSON unless noted. A field marked `?` is left out when there is nothing to say; it is never `null`.

| | Send | Get back |
|---|---|---|
| `GET /health` | no password | `{ok:true, features:{ask, transcribe}}` (true or false) |
| `GET /check` | | `{ok:true}`. Tests the password; costs nothing, uses no limit |
| `POST /transcribe?lang=en` | raw audio, see below. `lang` optional: `en` or `es` | `{text, language?}` |
| `POST /ask` | `{messages:[{role,content}], context?, now?, timezone?}` | `{answer, actions}` |
| `POST /translate` | `{text, to}` | `{translation, from?}` |
| `POST /suggest` | `{transcript, about?}` | `{suggestions}` |
| `POST /analyze` | `{transcript, startedAt?, timezone?}` | `{title, summary, notes, reminders, flashcards}` |

**/transcribe**
- Body: 16 kHz, 16-bit, **little-endian**, mono PCM, with no header. `Content-Type: audio/l16;rate=16000` (`application/octet-stream` or none also works).
- At most **60 seconds** (1,920,000 bytes) per request. For long recordings send pieces of about 7 to 10 seconds, cut at a pause if possible, and join the texts.
- Silence gives `{text:""}` with status 200; skip it. Near-silent audio is answered at once and does not count toward the limit.
- Whisper invents phrases such as "Thank you." on noise. Several checks remove these, but a rare one may get through, and a mumbled "thank you" may be dropped.
- Pass `lang` when it is known. Short pieces are easy to mistake for another language.

**/ask**
- `messages`: oldest first, first and last from `user`. At most 20 messages, 4,000 characters each, 24,000 together. For follow-ups send earlier questions with their `answer`.
- `context`: up to 8,000 characters, such as today's agenda. It is treated as information, never as instructions.
- `now`: the wearer's local time, `YYYY-MM-DDTHH:MM`. **Send it always**: without it (or at least `timezone`, an IANA name such as `America/New_York`) reminders have no time.
- `answer`: plain text for the glasses, usually under 420 characters, never over 900.
- `actions`: usually `[]`, at most 5. The app carries them out:
  - `{type:"todo", text}`
  - `{type:"reminder", text, at?}`, where `at` is local `YYYY-MM-DDTHH:MM`, never in the past. If it is missing, no usable time was given.
  - `{type:"note", title, body}`
  - `{type:"navigate", place}`

**/translate**: `text` up to 2,000 characters; `to` is a language code such as `en`, `es` or `pt-BR`. `from` is the language that was spoken.

**/suggest**: 0 to 2 lines of at most 90 characters, often none. Only the last 6,000 characters of `transcript` are read. `about` (up to 1,000) says what the event is. The server remembers nothing, so the app should skip a line it has already shown.

**/analyze**
- `transcript`: up to **200,000 characters**, about 3 hours of talking (a 2-hour lecture is roughly 100,000 to 130,000).
- `startedAt`: local `YYYY-MM-DDTHH:MM`, or a time ending in `Z` or an offset together with `timezone`. Without a known local start, no reminder gets a time.
- `notes` is a list of strings, `reminders` is `[{text, at?}]`, `flashcards` is `[{q, a}]`. Any of them can be empty.
- It can take from several seconds to a few minutes. Let the app wait up to 4 minutes, and keep the transcript until the notes arrive.
- If it takes over 35 seconds, the reply starts early with status 200 and sends spaces until the notes are ready, because phones drop a connection that stays silent for a minute. Spaces are valid before JSON, but **an error can then arrive with status 200**: always look for `error` in the body.

**Other time limits:** the server gives up after 30 seconds on everything else.

### Errors

Always `{error:{code, message}}`, with a `message` short enough to show on the glasses.

| Status | `code` | Try again? |
|---|---|---|
| 400 | `bad_request`, `bad_audio`, `no_audio` | No, fix the request |
| 401 | `unauthorized` | No, ask for the password |
| 404, 405 | `not_found`, `wrong_method` | No |
| 413 | `too_large`, `audio_too_long` | No, send less |
| 415 | `bad_audio_type` | No |
| 422 | `ai_declined` | No, the AI won't answer this |
| 429 | `daily_limit` (has `Retry-After`, in seconds), `speech_free_limit` | Tomorrow |
| 500 | `internal` | Once |
| 502 | `ai_bad_reply`, `ai_cut_off`, `ai_unreachable`, `ai_unavailable`, `speech_bad_reply`, `speech_unavailable` | Once or twice |
| 502 | `ai_key_rejected`, `ai_no_credit`, `ai_rejected`, `ai_model_unknown`, `speech_model_unknown`, `speech_key_rejected`, `speech_no_credit` | No, fix the setup |
| 503 | `ai_busy`, `speech_busy`, `limit_unavailable` | Yes, after a few seconds |
| 503 | `not_set_up`, `ai_not_set_up`, `speech_not_set_up` | No, fix the setup |
| 504 | `ai_timeout`, `speech_timeout` | Once |

### Optional settings

Add these in Cloudflare next to the secrets, as plain text.

| Name | Default | Notes |
|---|---|---|
| `FAST_MODEL`, `FAST_EFFORT` | `claude-haiku-5-5`, `low` | For ask, translate and suggest |
| `ANALYZE_MODEL`, `ANALYZE_EFFORT` | `claude-opus-5-6`, `medium` | Use a Claude 5.5 or newer model for both |
| `WHISPER_MODEL` | `@cf/openai/whisper-large-v3-turbo` | |
| `SILENCE_LEVEL` | `60` | Lower it if quiet speech goes missing; `0` turns the silence check off |
| `DEEPGRAM_API_KEY` | not set | If set, speech uses a Deepgram account instead of Whisper |
| `DEEPGRAM_MODEL` | `nova-3` | |

### Working on it

```bash
cd server
npm install
npm run typecheck
npm test           # everything, with the outside services replaced by stand-ins
npm run test:http  # the real server in Cloudflare's local runtime, over HTTP
npm run dev        # needs a Cloudflare sign-in, because Workers AI only runs on Cloudflare
```

Where things are: `app.ts` (endpoints), `claude.ts` (prompts and AI replies), `stt.ts` (speech services), `silence.ts` (silence and invented phrases), `usage.ts` (daily limits), `limits.ts` (every number), `input.ts` (checking what arrives). Only `index.ts`, the counter in `usage.ts` and the Workers AI part of `stt.ts` depend on Cloudflare.
