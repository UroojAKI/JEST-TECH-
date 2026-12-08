# Answering real phone calls with Exotel

A customer dials our Exotel number (an "Exophone"). Exotel runs a call flow whose **Voicebot**
applet streams the call to the bot over a secure WebSocket (`wss://`). The bot answers, and
when it finishes, the flow hangs up.

```
customer's phone -> Exotel number -> Exotel flow: [Voicebot] -> [Hangup]
                                                       |
                         wss://.../exotel  (public address: Tailscale Funnel)
                                                       |
                                     agent/exotel.py on this server (127.0.0.1:8095)
```

No Asterisk is needed for this.

## 1. Exotel account (done by your company)

1. Sign up at exotel.com and complete KYC (business documents).
2. Buy an **Exophone** (the number customers will dial).
3. Ask Exotel to enable **AgentStream / the Voicebot applet** on the account (it may need
   to be switched on by their team).

## 2. Set the bot's password

In `services/voice-agent/.env` add (make the password with `openssl rand -hex 16`):

```
EXOTEL_STREAM_USER=exotel
EXOTEL_STREAM_PASSWORD=<the 32 characters openssl printed>
```

## 3. Start the bot

```
cd ~/JEST-TECH-/services/voice-agent
.venv/bin/python -m agent.exotel --lang hi            # fake CRM (test customers)
.venv/bin/python -m agent.exotel --lang hi --real-crm # real CRM
```

Leave it running until you see `Exotel voicebot ready`.

## 4. Give it a public address

Exotel is on the internet and must reach this server. With Tailscale (already on this
server), in a second terminal:

```
sudo tailscale funnel --bg 8095
```

The first time, it prints a link to switch Funnel on for your Tailscale account: open it,
approve, and run the command again. The bot is then at
`https://ubuntu.tail5081fd.ts.net`. Check it: open `https://ubuntu.tail5081fd.ts.net/health`
in a browser. It should show `{"ok": true, ...}`.

## 5. Build the call flow in Exotel

In the Exotel dashboard: **App Bazaar → Create a new flow**, with four steps
(`PASSWORD` is `EXOTEL_STREAM_PASSWORD` from step 2):

1. **Voicebot**, URL:
   ```
   wss://exotel:PASSWORD@ubuntu.tail5081fd.ts.net/exotel?mode=inbound&lang=hi
   ```
   `lang` can be `en`, `hi`, `kn` or `ta`. Do **not** add `sample-rate`: the bot needs 8 kHz.
2. **Passthru**, URL: `https://ubuntu.tail5081fd.ts.net/exotel/next/PASSWORD`
3. Passthru's **200** branch → **Connect** to your own mobile number (this is "a person").
4. Passthru's **302** branch → **Hangup**.

Save the flow, then go to **ExoPhones** and connect your number to this flow.

## 6. Call it

From any mobile, dial the Exophone. The bot should greet you. With the fake CRM, a caller's
number is not found (only the test numbers +919876500001 and +919876500002 are customers), so
you get general help. Use `--real-crm` to find real customers by their number.

The bot's terminal shows every call; each is saved in `results/exotel/<call>/`.

## When it does not work

| Problem | What to check |
|---|---|
| Call rings, then silence or hangs up | Is `agent.exotel` running? Does `/health` open in a browser? |
| Bot's terminal says "refused: wrong or missing credentials" | The user and password in the Exotel URL match `.env` |
| Bot's terminal says "needs 8000" | Remove `sample-rate` from the URL |
| Bot's voice is noise | Send the bot's terminal lines to the developer (audio format) |

## Going live

This guide is for testing from this server. For real customers, and for renewal calls (the
bot ringing customers), follow [deploy/README.md](../deploy/README.md).
