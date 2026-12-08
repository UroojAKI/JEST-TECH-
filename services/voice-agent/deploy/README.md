# Production: the voice bot on real phone lines (Exotel)

```
                 customer's phone
                        |
                     Exotel ----- StatusCallback (call results) ----> CRM  /api/v1/voice/exotel/status/<token>
                        |                                              ^
   flow: [Voicebot] -> [Passthru] -> 200 [Connect: team] / 302 [Hangup]  |  signed internal API
            |              |                                           |
            wss            https                                       |
            v              v                                           |
   https://VOICE_DOMAIN  (Caddy, automatic HTTPS)  ->  voicebot (agent.exotel) -> LLM + Sarvam
```

- **Helpline:** a customer dials the ExoPhone; the bot answers.
- **Renewal calls:** the CRM's dialer (`VOICE_CALLS_ENABLED=true`) asks Exotel to ring the
  customer; when they answer, the bot talks. Exotel reports unanswered, busy and failed calls
  to the CRM, which retries them by the dialing rules.
- **Hand-over:** when the customer asks for a person (or the bot cannot help, or the bot fails),
  the flow's Passthru step connects the call to your team's numbers.

## 1. Server

- A Linux server with Docker, a public IP, and a domain name for the bot
  (e.g. `voice.yourcompany.com`): DNS A record to the server's IP.
- Firewall: open TCP 80 and 443 only.
- The language model: an OpenAI-compatible server (Ollama now, vLLM for many calls at once)
  on this server's GPU or another one.

## 2. The bot

```
cd services/voice-agent/deploy
cp .env.example .env        # fill in every value (see the comments)
docker compose up -d --build
docker compose ps           # both "healthy"/"running"
curl https://$VOICE_DOMAIN/health
```

`{"ok": true, "active_calls": 0}` means the bot is live with HTTPS.

## 3. The CRM (apps/api)

In the API's environment (see `apps/api/.env.example`):

| Setting | Value |
|---|---|
| `VOICE_SERVICE_SECRET` | the same value as the bot's `.env` |
| `VOICE_HELPLINE_COMPANY_ID` | the company whose customers call |
| `VOICE_HELPLINE_FALLBACK_USER_ID` | the staff member who gets unassigned helpline tasks |
| `VOICE_TELEPHONY_PROVIDER` | `exotel` |
| `EXOTEL_ACCOUNT_SID`, `EXOTEL_API_KEY`, `EXOTEL_API_TOKEN` | Exotel dashboard > API settings |
| `EXOTEL_CALLER_ID` | the ExoPhone |
| `EXOTEL_RENEWAL_APP_ID` | the renewal flow's App id (step 4) |
| `EXOTEL_STATUS_CALLBACK_BASE_URL` | the CRM's public HTTPS address |
| `EXOTEL_CALLBACK_TOKEN` | `openssl rand -hex 16` |
| `VOICE_CALLS_ENABLED` | `true` **only when ready to call customers** (step 6) |

Apply the database migrations (`prisma migrate deploy`), then restart the API. With
`VOICE_TELEPHONY_PROVIDER=exotel` it refuses to start if an Exotel setting is missing.

## 4. Exotel call flows

In the Exotel dashboard (App Bazaar), create **two flows**, each with the same four steps.
`PASSWORD` is `EXOTEL_STREAM_PASSWORD`, `DOMAIN` is `VOICE_DOMAIN`.

| Step | Helpline flow | Renewal flow |
|---|---|---|
| 1. Voicebot, URL | `wss://exotel:PASSWORD@DOMAIN/exotel?mode=inbound&lang=hi` | `wss://exotel:PASSWORD@DOMAIN/exotel?mode=outbound` |
| 2. Passthru, URL | `https://DOMAIN/exotel/next/PASSWORD` | the same |
| 3. Passthru 200 → Connect | your team's numbers (or user group) | the same |
| 4. Passthru 302 → Hangup | | |

- Helpline `lang`: the language the bot greets in (`en`, `hi`, `kn`, `ta`); use one flow
  (and ExoPhone) per language if you need several. Renewal calls take each customer's
  language from the CRM.
- Do not add `sample-rate` to the Voicebot URL (the bot needs 8 kHz).
- Connect the ExoPhone's incoming calls to the helpline flow. Put the renewal flow's App id
  in `EXOTEL_RENEWAL_APP_ID`.

## 5. Test before customers

1. Call the ExoPhone from your mobile: the bot answers; ask for a person: your team's phone rings.
2. With a test contact (your own number, with service-call consent) and a policy due for
   renewal, temporarily set `VOICE_CALLS_ENABLED=true`: the bot rings you. Do not answer once
   to see the "not answered" retry in the CRM.
3. Check each call in the CRM (outcome, transcript) and the bot's log: `docker compose logs -f voicebot`.

## 6. Before calling real customers

- **Regulatory (India):** TRAI DLT registration, the customer's consent for service calls
  (recorded in the CRM; the dialer checks it), and the number series your provider requires
  for service calls from insurers (1600xx): confirm with Exotel and your compliance team.
- The greeting says the call is recorded and that it is an AI assistant: keep it so.
- Then set `VOICE_CALLS_ENABLED=true`. Calls are made only in the permitted hours, with the
  maximum attempts and gaps of the dialing rules (`apps/api/src/modules/voice/dialing-rules.ts`).

## Running it

| Task | Command |
|---|---|
| Logs | `docker compose logs -f voicebot` |
| Update | `git pull && docker compose up -d --build` (calls in progress get 60 s to finish) |
| Calls in progress | `curl https://$VOICE_DOMAIN/health` |
| Stop renewal calls at once | `VOICE_CALLS_ENABLED=false` in the API, restart it |

- Call audio and transcripts are kept in the `calls` volume for `KEEP_CALLS_DAYS` (30) days,
  then deleted automatically: they are customers' personal data.
- More calls than `MAX_CALLS` at once go straight to a person. Raise it together with the
  LLM's capacity, and the CRM's `EXOTEL_MAX_CONCURRENT_CALLS`.
- Hand-over goes to the numbers in the flow's Connect step, not yet to each customer's own advisor.
