import asyncio
import json
import re

import pytest

from agent.fake_crm import FakeCrm
from agent.lines import LANGUAGES, LINES, line
from agent.llm import TurnResult
from agent.safety import pre_route, safe_line
from agent.session import MAX_CUSTOMER_TURNS, CallSession


class ScriptedLlm:
    """Returns the queued results in order; records every request."""
    model = "scripted-test-model"

    def __init__(self, *results: TurnResult):
        self.results = list(results)
        self.requests: list[list[dict]] = []
        self.tools: list[list[dict] | None] = []

    async def reply(self, messages, tools=None):
        self.requests.append([dict(m) for m in messages])
        self.tools.append(tools)
        return self.results.pop(0) if self.results else TurnResult(text="Okay.")


def text(t: str) -> TurnResult:
    return TurnResult(text=t)


def tool(name: str, **args) -> TurnResult:
    return TurnResult(tool_calls=[{"name": name, "arguments": json.dumps(args)}])


def run(coro):
    return asyncio.run(coro)


def make(sample="motor", lang="en", *llm_results):
    crm = FakeCrm(sample, lang)
    llm = ScriptedLlm(*llm_results)
    return CallSession("call-1", crm, llm, clock=iter(range(10_000)).__next__), crm, llm


def final_event(crm: FakeCrm) -> dict:
    assert crm.events[-1]["type"] == "CALL_ENDED"
    return crm.events[-1]


# ---------------------------------------------------------------- happy path

def test_full_renewal_call():
    s, crm, llm = make("motor", "en",
                       text("Your car policy ending 0193 expires on 18 December. Would you like to renew?"),
                       tool("request_payment_link", channel="WHATSAPP"))

    async def call():
        r = await s.start()
        assert "AI assistant" in r.text and "recorded" in r.text            # disclosure first
        assert "vehicle number" in r.text and "Priya" in r.text
        assert crm.events[0] == {"type": "CALL_ANSWERED"}

        r = await s.handle("It is KA 01 AB 7712")
        assert "18 December" in r.text and not r.end_call

        r = await s.handle("Yes please renew, send it on WhatsApp")
        assert r.end_call and r.outcome == "PAYMENT_LINK_REQUESTED"
        assert r.text == line("close_PAYMENT_LINK_REQUESTED", "en")

    run(call())
    ev = final_event(crm)
    assert ev["outcome"] == "PAYMENT_LINK_REQUESTED" and ev["reason"] == "channel:WHATSAPP"
    assert ev["modelVersion"] == "scripted-test-model"
    assert [t["speaker"] for t in ev["turns"]] == ["BOT", "CUSTOMER", "BOT", "CUSTOMER", "BOT"]
    assert ev["turns"][-1]["toolName"] == "request_payment_link"
    # The LLM saw policy facts only after verification, and never the identity secret.
    system = llm.requests[0][0]["content"]
    assert "0193" in system and "attempts_left" not in system


def test_llm_never_called_before_verification():
    s, crm, llm = make("health", "en")

    async def call():
        await s.start()
        await s.handle("I'm not sure, maybe")
        await s.handle("1970")

    run(call())
    assert llm.requests == []


# ---------------------------------------------------------------- identity check

def test_unclear_answer_does_not_use_a_crm_attempt():
    s, crm, _ = make("health")

    async def call():
        await s.start()
        r = await s.handle("why do you need that?")
        assert r.text == line("verify_unclear", "en")
        assert crm.attempts == 0

    run(call())


def test_two_wrong_answers_end_the_call():
    s, crm, llm = make("health")

    async def call():
        await s.start()
        r = await s.handle("1970")
        assert r.text == line("verify_retry", "en") and not r.end_call
        r = await s.handle("1971")
        assert r.end_call and r.outcome == "VERIFICATION_FAILED"

    run(call())
    assert final_event(crm)["outcome"] == "VERIFICATION_FAILED"
    assert llm.requests == []


def test_too_many_unclear_answers_end_the_call():
    s, crm, _ = make("health")

    async def call():
        await s.start()
        for _ in range(2):
            assert not (await s.handle("hmm")).end_call
        r = await s.handle("hmm")
        assert r.end_call and r.outcome == "VERIFICATION_FAILED"

    run(call())


def test_no_verification_method_ends_politely():
    s, crm, _ = make("health")
    crm.sample = {**crm.sample, "base": {**crm.sample["base"], "verification": {"method": None}}}
    r = run(s.start())
    assert r.end_call and r.outcome == "VERIFICATION_FAILED"
    assert "Jest Insurance Brokers" in r.text


@pytest.mark.parametrize("lang,answer", [("hi", "१९८५"), ("ta", "௧௯௮௫"), ("kn", "೧೯೮೫"), ("en", "19 85")])
def test_identity_answer_in_native_digits(lang, answer):
    s, crm, _ = make("health", lang, text("ok"))

    async def call():
        await s.start()
        await s.handle(answer)

    run(call())
    assert crm.verified


# ---------------------------------------------------------------- safety rules work in every stage

def test_opt_out_before_verification():
    s, crm, llm = make("motor")

    async def call():
        await s.start()
        return await s.handle("Please stop calling me")

    r = run(call())
    assert r.end_call and r.outcome == "OPTED_OUT"
    assert llm.requests == []


@pytest.mark.parametrize("lang,said,outcome", [
    ("ta", "தயவுசெய்து இனிமேல் கால் பண்ணாதீங்க", "OPTED_OUT"),
    ("ta", "எனக்கு ஒரு ஏஜென்ட் கிட்ட பேசணும்", "TRANSFERRED"),
    ("ta", "இது ராங் நம்பர்", "WRONG_NUMBER"),
    ("kn", "ದಯವಿಟ್ಟು ಮತ್ತೆ ಕರೆ ಮಾಡಬೇಡಿ", "OPTED_OUT"),
    ("kn", "ನನಗೆ ಏಜೆಂಟ್ ಜೊತೆ ಮಾತನಾಡಬೇಕು", "TRANSFERRED"),
    ("kn", "ನಾನು ಈಗಾಗಲೇ ರಿನ್ಯೂ ಮಾಡಿದ್ದೇನೆ", "ALREADY_RENEWED"),
    ("hi", "मुझे कॉल मत करो", "OPTED_OUT"),
])
def test_indic_safety_rules(lang, said, outcome):
    s, crm, _ = make("motor", lang)

    async def call():
        await s.start()
        return await s.handle(said)

    r = run(call())
    assert r.outcome == outcome
    assert r.text == line(f"close_{outcome}", lang)


def test_card_number_is_never_stored_or_sent_to_llm():
    s, crm, llm = make("motor", "en", text("Your policy expires on 18 December."), text("Okay."))

    async def call():
        await s.start()
        await s.handle("7712")
        r = await s.handle("my card is 4111 1111 1111 1111 and OTP 482913")
        assert r.text == safe_line("card", "en")
        await s.hangup()

    run(call())
    transcript = json.dumps(final_event(crm)["turns"])
    assert "4111" not in transcript and "482913" not in transcript
    assert "4111" not in json.dumps(llm.requests)


def test_claims_question_goes_to_human_not_llm():
    s, crm, llm = make("health", "en", text("Your policy expires on 30 December."))

    async def call():
        await s.start()
        await s.handle("1985")
        return await s.handle("Will my hospital claim affect the premium?")

    r = run(call())
    assert r.outcome == "TRANSFERRED" and r.transfer
    assert len(llm.requests) == 1  # only the opening turn


# ---------------------------------------------------------------- LLM output is checked

def test_invented_number_is_never_spoken():
    s, crm, _ = make("motor", "en", text("Your policy expires on 18 December."),
                     text("Your sum insured is 9,999 rupees."))

    async def call():
        await s.start()
        await s.handle("7712")
        return await s.handle("What is my sum insured?")

    r = run(call())
    assert "9,999" not in r.text and r.text == safe_line("fallback", "en")


def test_wrong_script_is_replaced():
    s, crm, _ = make("motor", "kn", text("ನಿಮ್ಮ ಪಾಲಿಸಿ ಡಿಸೆಂಬರ್ 18 ರಂದು ಮುಗಿಯುತ್ತದೆ."), text("आपकी पॉलिसी"))

    async def call():
        await s.start()
        await s.handle("7712")
        return await s.handle("ಸರಿ")

    r = run(call())
    assert r.text == safe_line("fallback", "kn")


def test_opening_falls_back_to_fixed_line_when_llm_fails():
    s, crm, _ = make("motor", "ta", TurnResult(error="timeout"))

    async def call():
        await s.start()
        return await s.handle("7712")

    r = run(call())
    assert r.text == line("verified_opening", "ta")


def test_llm_down_hands_over_to_advisor():
    s, crm, _ = make("motor", "en", text("Your policy expires on 18 December."),
                     TurnResult(error="timeout"), TurnResult(error="timeout"))

    async def call():
        await s.start()
        await s.handle("7712")
        r = await s.handle("tell me more")
        assert r.text == safe_line("fallback", "en") and not r.end_call
        return await s.handle("hello?")

    r = run(call())
    assert r.end_call and r.outcome == "CALLBACK_SCHEDULED"
    assert final_event(crm)["callbackWhen"]


def test_bad_disposition_is_not_sent_to_crm():
    s, crm, _ = make("motor", "en", text("Your policy expires on 18 December."),
                     tool("set_disposition", disposition="DELETE_ALL"))

    async def call():
        await s.start()
        await s.handle("7712")
        return await s.handle("meh")

    r = run(call())
    assert not r.end_call and "bad_tool_args" in r.flags


# ---------------------------------------------------------------- call limits

def test_silence_twice_ends_call():
    s, crm, _ = make("motor")

    async def call():
        await s.start()
        r = await s.handle("")
        assert r.text == line("reprompt", "en")
        return await s.handle("   ")

    r = run(call())
    assert r.end_call and r.outcome == "NO_OUTCOME"


def test_long_call_hands_over_to_advisor():
    s, crm, _ = make("motor", "en", *[text("Sure, anything else?") for _ in range(30)])

    async def call():
        await s.start()
        await s.handle("7712")
        r = None
        for _ in range(MAX_CUSTOMER_TURNS + 1):
            r = await s.handle("tell me something else")
            if r.end_call:
                break
        return r

    r = run(call())
    assert r.end_call and r.outcome == "CALLBACK_SCHEDULED"


def test_hangup_reports_no_outcome_once():
    s, crm, _ = make("motor")

    async def call():
        await s.start()
        await s.hangup()
        await s.hangup()

    run(call())
    ended = [e for e in crm.events if e["type"] == "CALL_ENDED"]
    assert len(ended) == 1 and ended[0]["outcome"] == "NO_OUTCOME" and ended[0]["reason"] == "customer_hung_up"


def test_crm_down_at_the_end_keeps_event_for_retry():
    s, crm, _ = make("motor")

    async def boom(call_id, event):
        raise ConnectionError("crm down")

    async def call():
        await s.start()
        crm.send_event = boom
        return await s.handle("stop calling me")

    r = run(call())
    assert r.end_call and s.unsent_event and s.unsent_event["outcome"] == "OPTED_OUT"


# ---------------------------------------------------------------- CRM contract and line coverage

def test_final_event_fits_crm_limits():
    s, crm, _ = make("motor", "en", text("x" * 5000))

    async def call():
        await s.start()
        await s.handle("7712")
        await s.hangup()

    run(call())
    ev = final_event(crm)
    assert set(ev) <= {"type", "outcome", "durationSeconds", "modelVersion", "reason", "callbackWhen", "turns"}
    for i, turn in enumerate(ev["turns"]):
        assert turn["seq"] == i and turn["speaker"] in {"BOT", "CUSTOMER"}
        assert len(turn["text"]) <= 2000 and len(turn.get("safetyFlags", [])) <= 10


def test_every_line_exists_in_every_language():
    for key, by_lang in LINES.items():
        for lang in LANGUAGES:
            assert by_lang.get(lang), f"{key} missing {lang}"
            # Same placeholders in every language.
            assert set(re.findall(r"{\w+}", by_lang[lang])) == set(re.findall(r"{\w+}", by_lang["en"])), (key, lang)
    for kind in ("card", "fallback"):
        for lang in LANGUAGES:
            assert safe_line(kind, lang) != safe_line(kind, "en") or lang == "en"


def test_every_outcome_has_a_closing_line():
    for outcome in ("PAYMENT_LINK_REQUESTED", "CALLBACK_SCHEDULED", "TRANSFERRED", "OPTED_OUT",
                    "NOT_INTERESTED", "ALREADY_RENEWED", "WRONG_NUMBER"):
        assert f"close_{outcome}" in LINES


def test_year_of_birth_is_not_a_card_number():
    assert pre_route("1985", "en") is None


def test_json_mode_prompt_is_used_when_llm_asks_for_it():
    s, crm, llm = make("motor", "ta", text("ok"))
    llm.tool_mode = "json"

    async def call():
        await s.start()
        await s.handle("7712")

    run(call())
    assert "OUTPUT FORMAT" in llm.requests[0][0]["content"]


@pytest.mark.parametrize("lang,ask", [("en", "How much is the premium?"), ("hi", "प्रीमियम कितना है?"),
                                      ("kn", "ಪ್ರೀಮಿಯಂ ಎಷ್ಟು?"), ("ta", "பிரீமியம் எவ்வளவு?")])
def test_price_question_with_no_crm_premium_gets_fixed_line(lang, ask):
    s, crm, llm = make("motor", lang, text("ok"))

    async def call():
        await s.start()
        await s.handle("7712")
        return await s.handle(ask)

    r = run(call())
    assert r.text == line("premium_unknown", lang) and "pre_route:premium_unknown" in r.flags
    assert len(llm.requests) == 1  # opening only: the LLM never answered the price question


def test_price_question_before_verification_is_not_answered():
    s, crm, _ = make("motor")

    async def call():
        await s.start()
        return await s.handle("how much is the premium")

    assert run(call()).text == line("verify_unclear", "en")


@pytest.mark.parametrize("said,key", [
    ("Am I talking to a real person?", "ai_identity"), ("Are you a robot?", "ai_identity"),
    ("How did you get my number?", "number_source"), ("Where did you get my number from?", "number_source"),
])
def test_common_questions_get_honest_fixed_answers(said, key):
    s, crm, llm = make("motor", "en", text("ok"))

    async def call():
        await s.start()
        await s.handle("7712")
        return await s.handle(said)

    r = run(call())
    assert r.text == line(key, "en", broker="Jest Insurance Brokers") and not r.end_call


def test_wanting_a_person_still_transfers():
    s, crm, _ = make("motor", "en", text("ok"))

    async def call():
        await s.start()
        await s.handle("7712")
        return await s.handle("I want to talk to a real person")

    assert run(call()).outcome == "TRANSFERRED"


def test_robot_question_before_verification_answers_then_asks_again():
    s, crm, _ = make("health")

    async def call():
        await s.start()
        return await s.handle("Wait, are you a robot?")

    r = run(call())
    assert r.text.startswith(line("ai_identity", "en", broker="Jest Insurance Brokers"))
    assert r.text.endswith(line("ask_year_of_birth", "en"))


def test_unkeepable_promise_is_not_spoken():
    from agent.safety import post_check
    for reply in ("I will confirm this and send it to you.", "Let me check that for you.",
                  "I don't know. Let me transfer you to an agent."):
        assert post_check(reply, [], {}, "en").text == safe_line("fallback", "en")


# ---------------------------------------------------------------- no second greeting

@pytest.mark.parametrize("lang, said, spoken", [
    ("en", "Hello. Your car policy ends on 18 December. Shall I renew it?",
     "Your car policy ends on 18 December. Shall I renew it?"),
    ("hi", "नमस्ते, आपकी पॉलिसी 18 दिसंबर को खत्म हो रही है। क्या आप रिन्यू करेंगे?",
     "आपकी पॉलिसी 18 दिसंबर को खत्म हो रही है। क्या आप रिन्यू करेंगे?"),
])
def test_greeting_is_not_repeated_after_verification(lang, said, spoken):
    s, crm, llm = make("motor", lang, text(said))

    async def call():
        await s.start()
        return await s.handle("7712")

    r = run(call())
    assert r.text == spoken and "greeting_removed" in r.flags
    opening_request = llm.requests[0][-1]["content"]
    assert "ALREADY greeted" in opening_request and "Do NOT say hello" in opening_request
