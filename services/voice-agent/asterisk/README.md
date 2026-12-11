# Calling the bot from a phone

Test the bot on a real call before a telecom provider is connected. Asterisk (an open-source
phone system) runs in Docker on the same server as the bot. You call it from a free softphone
app on your laptop or mobile, and Asterisk hands each call to the bot. There is no trunk, so
nothing here can ring a real phone number.

```
softphone --SIP/RTP--> Asterisk (Docker) --AudioSocket 127.0.0.1:9092--> agent/phone.py
                              \--call details http://127.0.0.1:9093--/
```

## 1. Start the bot's phone line

From `services/voice-agent`, with the language model running and `.env` filled in as for the
web page:

```
.venv/bin/python -m agent.phone            # fake CRM
.venv/bin/python -m agent.phone --real-crm # CRM at CRM_BASE_URL
```

## 2. Start Asterisk

```
cd asterisk
cp .env.example .env        # set SOFTPHONE_PASSWORD; set EXTERNAL_IP on a cloud VM
docker compose up --build
```

In the firewall or cloud security group, open UDP 5060 and UDP 10000-10100 **to your own IP
only**. SIP ports open to everyone attract scanners within minutes.

## 3. Set up the softphone

Linphone or Zoiper (both free) on your laptop or mobile. Add a SIP account:

| Setting   | Value                          |
|-----------|--------------------------------|
| Username  | `softphone`                    |
| Password  | `SOFTPHONE_PASSWORD` from .env |
| Domain    | the server's IP                |
| Transport | UDP                            |

## 4. Dial

| Number      | Call                                                        |
|-------------|-------------------------------------------------------------|
| 600         | Echo: you hear yourself (checks the audio path, no bot)     |
| 100-103     | Helpline, unknown caller: en, hi, kn, ta                    |
| 110-113     | Helpline as Priya (identity 7712): en, hi, kn, ta           |
| 120-121     | Helpline as Ravi (identity 1985): en, hi                    |
| 200-203     | Renewal call, car policy (identity 7712): en, hi, kn, ta    |
| 210-211     | Renewal call, health policy (identity 1985): en, hi         |

Each call is saved in `results/phone/<call>/`: audio of both sides and `transcript.json`.
The bot's terminal shows what it heard, what it said, and the reply time.

## When it does not work

- **Softphone will not register:** check the password, the domain, and that UDP 5060 is open.
- **Call connects but there's no sound, or sound only one way:** set `EXTERNAL_IP` and open
  UDP 10000-10100.
- **600 works but the bot numbers hang up at once:** is `agent.phone` running? Check
  `docker compose exec asterisk asterisk -rx "module show like audiosocket"` (should list
  `app_audiosocket.so`) and `... -rx "module show like curl"` (`func_curl.so`).
