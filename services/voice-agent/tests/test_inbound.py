"""The helpline bot (customer calls in), with the fake CRM and a scripted LLM."""
import asyncio
from datetime import datetime

import pytest

from agent.fake_inbound_crm import FakeInboundCrm
from agent.inbound import MAX_BOOKING_RETRIES, InboundSession, Stage, closing_kind, inbound_faq
from agent.inbound_lines import INBOUND_LINES, format_when, spoken_reference
from agent.lines import LANGUAGES, line
from agent.llm import TurnResult
from tests.test_session import ScriptedLlm, text, tool

PRIYA, RAVI, STRANGER = "+919876500001", "+919876500002", "+919000000000"
NOW = datetime(2026, 12, 7, 9, 0)            # a Monday morning
BROKER = "Jest Insurance Brokers"


def run(coro):
    return asyncio.run(coro)


def make(caller=PRIYA, lang="en", *llm_results):
    crm = FakeInboundCrm(caller, now=NOW)
    llm = ScriptedLlm(*llm_results)
    s = InboundSession(crm, llm, caller=caller, language=lang, clock=iter(range(10_000)).__next__,
                       faq_allow_draft=True)
    return s, crm, llm


def final(crm):
    assert crm.events[-1]["type"] == "CALL_ENDED"
    return crm.events[-1]


# ---------------------------------------------------------------- lines

def test_every_inbound_line_in_every_language_with_same_placeholders():
    import string
    for key, by_lang in INBOUND_LINES.items():
        names = {tuple(sorted(f for _, f, _, _ in string.Formatter().parse(t) if f)) for t in by_lang.values()}
        assert set(by_lang) >= set(LANGUAGES) - {"hinglish"}, key
        assert len(names) == 1, f"{key}: placeholders differ between languages"


def test_dates_and_references_are_spoken_plainly():
    assert format_when(datetime(2026, 12, 8, 15, 30), "en") == "Tuesday, 8 December at 3:30 PM"
    assert "दिसंबर" in format_when(datetime(2026, 12, 8, 11, 0), "hi")
    assert spoken_reference("482173") == "4 8 2 1 7 3"


def test_draft_faq_only_when_allowed():
    assert inbound_faq({}, "en", allow_draft=False) == {}
    assert "policy_copy" in inbound_faq({}, "ta", allow_draft=True)


# ---------------------------------------------------------------- known caller

def test_claim_status_after_verification():
    s, crm, llm = make(PRIYA, "en", text("Your claim ending 4821 is under assessment by the insurer."))

    async def call():
        r = await s.start()
        assert r.text == line("in_greeting", "en", broker=BROKER)
        assert crm.events[0] == {"type": "CALL_ANSWERED", "direction": "INBOUND"}

        r = await s.handle("What is the status of my claim?")
        assert s.stage is Stage.VERIFY and "vehicle" in r.text
        assert llm.requests == []                       # nothing personal before verification

        r = await s.handle("7 7 1 2")
        assert r.text.startswith("Thank you, Priya.") and "under assessment" in r.text
        assert s.verified and s.stage is Stage.TALK

    run(call())
    system, *rest = llm.requests[0]
    assert "4821" in system["content"] and "7712" not in system["content"].split("CUSTOMER DATA")[0]
    assert rest[-1] == {"role": "user", "content": "What is the status of my claim?"}   # the first request


def test_wrong_answers_then_transfer():
    s, crm, llm = make(RAVI, "en")

    async def call():
        await s.start()
        r = await s.handle("Has my claim been paid?")
        assert "year" in r.text.lower()
        for _ in range(2):
            r = await s.handle("1990")
            assert not r.end_call
        r = await s.handle("1991")
        assert r.end_call and r.transfer and r.text == line("in_verify_failed", "en")

    run(call())
    ev = final(crm)
    assert ev["outcome"] == "TRANSFERRED" and ev["reason"] == "identity_mismatch" and ev["verified"] is False
    assert llm.requests == []


def test_unknown_caller_gets_general_help_only():
    s, crm, llm = make(STRANGER, "en", tool("register_complaint", summary="Bad service", category="SERVICE"))

    async def call():
        await s.start()
        r = await s.handle("I want to complain about the service")
        assert s.stage is Stage.TALK and not s.verified
        assert "needs_verification" in r.flags           # no CRM change for an unknown caller
        assert crm.actions == []

    run(call())
    tools = {t["function"]["name"] if "function" in t else t["name"] for t in llm.tools[0]}
    assert "register_complaint" not in tools and "transfer_to_agent" in tools


# ---------------------------------------------------------------- actions

def verified(caller=PRIYA, lang="en", *llm_results):
    """A call that is verified and waiting for the next request."""
    s, crm, llm = make(caller, lang, text("Sure."), *llm_results)

    async def go():
        await s.start()
        await s.handle("I need help with my policy")
        await s.handle("7712" if caller == PRIYA else "1985")
    run(go())
    return s, crm, llm


def test_book_appointment():
    s, crm, llm = verified(PRIYA, "en", tool("book_appointment", when="2026-12-08T15:30", mode="OFFICE_VISIT",
                                             purpose="Discuss claim"))
    r = run(s.handle("Can I come to the office tomorrow at 3:30?"))
    assert "Tuesday, 8 December at 3:30 PM" in r.text and r.tool == "book_appointment" and not r.end_call
    assert crm.actions[0]["type"] == "APPOINTMENT" and crm.actions[0]["mode"] == "OFFICE_VISIT"
    assert s.actions[0]["type"] == "APPOINTMENT_BOOKED"


def test_taken_slot_offers_free_times_then_books():
    s, crm, llm = verified(PRIYA, "en",
                           tool("book_appointment", when="2026-12-08T11:00", mode="PHONE", purpose="claim"),
                           text("That time is taken. I can do 11:30 AM or 12 PM tomorrow. Which would you like?"),
                           tool("book_appointment", when="2026-12-08T11:30", mode="PHONE", purpose="claim"))
    r = run(s.handle("Call me tomorrow at 11"))
    assert "11:30" in r.text and crm.actions == []
    system_note = llm.requests[-1][-1]["content"]
    assert "NOT booked" in system_note and "2026-12-08T11:30" in system_note
    r = run(s.handle("11:30 is fine"))
    assert "11:30 AM" in r.text and crm.actions[0]["when"] == "2026-12-08T11:30:00"


def test_booking_keeps_failing_transfers():
    bad = tool("book_appointment", when="2026-12-13T11:00", mode="PHONE", purpose="x")   # a Sunday
    s, crm, llm = verified(PRIYA, "en", *[bad] * (MAX_BOOKING_RETRIES + 1))
    r = run(s.handle("Sunday at 11"))
    assert r.end_call and r.transfer and final(crm)["reason"] == "booking_failed"


def test_complaint_gets_a_reference_then_end_call_outcome():
    s, crm, llm = verified(RAVI, "hi", tool("register_complaint", summary="Claim payment was 4000 short",
                                            category="CLAIM"),
                           tool("end_call"))
    r = run(s.handle("मेरे क्लेम में चार हज़ार कम आए, शिकायत दर्ज करनी है"))
    assert "4 8 2 1 7 3" in r.text and r.tool == "register_complaint"
    r = run(s.handle("नहीं, बस इतना ही"))
    assert r.end_call and r.text == line("in_goodbye", "hi", broker=BROKER)
    ev = final(crm)
    assert ev["outcome"] == "COMPLAINT_REGISTERED" and ev["direction"] == "INBOUND" and ev["verified"] is True
    assert ev["actions"][0]["reference"] == "482173"


def test_callback_allowed_without_verification():
    s, crm, llm = make(STRANGER, "en", tool("schedule_callback", when="tomorrow evening"))

    async def call():
        await s.start()
        r = await s.handle("Can someone call me back tomorrow evening about a new car policy?")
        assert r.tool == "schedule_callback" and "tomorrow evening" in r.text

    run(call())
    assert crm.actions == [{"type": "CALLBACK", "when": "tomorrow evening", "phone": STRANGER}]


def test_call_back_time_the_customer_never_said_is_not_used():
    s, crm, llm = make(STRANGER, "en", tool("schedule_callback", when="tomorrow evening"))

    async def call():
        await s.start()
        return await s.handle("Can someone call me back about a new car policy?")

    r = run(call())
    assert crm.actions[0]["when"] == "" and r.text == line("in_callback_soon", "en")


def test_opt_out_said_first_needs_verification_then_is_done():
    s, crm, llm = make(PRIYA, "en")

    async def call():
        await s.start()
        r = await s.handle("Please don't call me again")
        assert s.stage is Stage.VERIFY
        r = await s.handle("7712")
        return r

    r = run(call())
    assert r.tool == "record_opt_out" and r.text.startswith("Thank you, Priya.")
    assert crm.actions == [{"type": "OPT_OUT", "phone": PRIYA}] and llm.requests == []


def test_asking_for_a_person_transfers_at_once():
    s, crm, llm = make(PRIYA, "en")

    async def call():
        await s.start()
        return await s.handle("I want to talk to a human")

    r = run(call())
    assert r.end_call and r.transfer and llm.requests == []
    assert final(crm)["outcome"] == "TRANSFERRED"


def test_faq_answer_is_spoken_word_for_word():
    s, crm, llm = make(STRANGER, "ta", tool("answer_faq", id="policy_copy"))

    async def call():
        await s.start()
        return await s.handle("என் பாலிசி காப்பி வேண்டும்")

    r = run(call())
    assert r.text == inbound_faq({}, "ta", allow_draft=True)["policy_copy"].answers["ta"]


def test_silence_twice_ends_the_call():
    s, crm, llm = make(PRIYA, "kn")

    async def call():
        await s.start()
        await s.handle("")
        return await s.handle("")

    r = run(call())
    assert r.end_call and final(crm)["outcome"] == "NO_OUTCOME"


def test_hangup_keeps_the_main_outcome():
    s, crm, llm = verified(PRIYA, "en", tool("schedule_callback", when="Friday 5 PM"))
    run(s.handle("Call me Friday at 5"))
    run(s.hangup())
    assert final(crm)["outcome"] == "CALLBACK_SCHEDULED" and final(crm)["reason"] == "customer_hung_up"


@pytest.mark.parametrize("lang", ["en", "hi", "kn", "ta"])
def test_greeting_in_every_language(lang):
    s, crm, llm = make(RAVI, lang)
    r = run(s.start())
    assert BROKER in r.text and r.text == line("in_greeting", lang, broker=BROKER)


def test_a_question_with_an_action_asks_first():
    from agent.llm import TurnResult
    asking = TurnResult(text="The insurer is reviewing the estimate. Would you like a call back from your advisor?",
                        tool_calls=[{"name": "transfer_to_agent", "arguments": "{}"}])
    s, crm, llm = verified(PRIYA, "en", asking, tool("schedule_callback", when="tomorrow evening"))
    r = run(s.handle("When will I get the money?"))
    assert not r.end_call and r.text.endswith("call back from your advisor?") and "asked_before_acting" in r.flags
    r = run(s.handle("Yes, tomorrow evening"))
    assert r.tool == "schedule_callback" and crm.actions[0]["type"] == "CALLBACK"


def test_asked_twice_acts_on_the_answer():
    from agent.llm import TurnResult
    ask = lambda q: TurnResult(text=q, tool_calls=[{"name": "schedule_callback", "arguments": '{"when": "kal shaam"}'}])
    s, crm, llm = verified(PRIYA, "en", ask("Would you like a call back?"), ask("Shall I schedule it for this evening?"))
    run(s.handle("When will I get the money?"))
    r = run(s.handle("Yes, call me this evening"))
    assert r.tool == "schedule_callback" and len(crm.actions) == 1


def test_call_back_time_in_another_language_is_not_spoken():
    s, crm, llm = verified(PRIYA, "hi", tool("schedule_callback", when="Tuesday 8 December 2026 (2026-12-08) evening"))
    r = run(s.handle("कल शाम को कॉल कर दीजिए"))
    assert r.text == line("in_callback_no_time", "hi")
    assert crm.actions[0]["when"] == "Tuesday 8 December 2026 evening"     # the advisor still sees it


def test_call_back_is_not_arranged_twice():
    s, crm, llm = verified(PRIYA, "en", tool("schedule_callback", when="tomorrow evening"),
                           tool("schedule_callback", when="tomorrow evening"), tool("end_call"))
    run(s.handle("Call me back tomorrow evening"))
    r = run(s.handle("Can you make a note of that for me"))
    assert r.end_call and len(crm.actions) == 1 and "already done" in llm.requests[-1][-1]["content"]
    assert final(crm)["outcome"] == "CALLBACK_SCHEDULED"


@pytest.mark.parametrize("written, expected", [
    ("2026-12-08T11:00", "2026-12-08T11:00"),
    ("Tuesday 8 December 2026 (2026-12-08) 11:00", "2026-12-08T11:00"),
    ("Monday 7 December 2026 at 11:30 AM", "2026-12-07T11:30"),
    ("tomorrow at 3:30", "2026-12-08T15:30"),          # no AM/PM before 8: afternoon
    ("8 December, 10 a.m.", "2026-12-08T10:00"),
    ("5 January 11:00", "2027-01-05T11:00"),           # next year
    ("today", None), ("next week", None),
])
def test_appointment_time_is_read_from_any_wording(written, expected):
    from agent.inbound import resolve_when
    assert resolve_when(written, datetime(2026, 12, 7).date()) == expected


def test_unclear_appointment_time_asks_again():
    s, crm, llm = verified(PRIYA, "en", tool("book_appointment", when="today", mode="PHONE", purpose="claim"),
                           text("Which time today would suit you?"))
    r = run(s.handle("Can I have a phone appointment today at 4?"))
    assert r.text.endswith("Which time today would suit you?") and crm.actions == []
    assert "not clear" in llm.requests[-1][-1]["content"]


def test_complaint_without_details_asks_what_happened():
    s, crm, llm = make(RAVI, "en", tool("register_complaint", summary="complaint", category="CLAIM"),
                       tool("register_complaint", summary="Claim paid 56,000 of 60,000 without a reason",
                            category="CLAIM"))

    async def call():
        await s.start()
        await s.handle("I want to complain")
        r = await s.handle("1985")
        assert r.text == "Thank you, Ravi. " + line("in_complaint_ask", "en") and crm.actions == []
        r = await s.handle("I claimed 60,000 but only 56,000 came and nobody told me why")
        assert r.tool == "register_complaint" and len(crm.actions) == 1

    run(call())


@pytest.mark.parametrize("said, transfers", [
    ("I want to meet my advisor at your office", False),
    ("Can my advisor call me back tomorrow", False),
    ("मेरे सलाहकार ने कहा था", False),
    ("I want to talk to a human", True),
    ("Can I speak to my advisor please", True),
    ("मुझे सलाहकार से बात करनी है", True),
    ("ஆலோசகர்கிட்ட பேசணும்", True),
    ("ಸಲಹೆಗಾರರ ಜೊತೆ ಮಾತನಾಡಬೇಕು", True),
    ("ஆலோசகரிடம் நேரடியாக பேசணும்", True),
])
def test_naming_the_advisor_is_not_asking_for_a_person(said, transfers):
    from agent.safety import pre_route
    r = pre_route(said, "en", inbound=True)
    assert bool(r and r.rule == "transfer_to_agent:human") is transfers
    assert pre_route("I want to talk to my advisor about renewal", "en").rule == "transfer_to_agent:human"  # renewal call: unchanged


# ---------------------------------------------------------------- found by the accuracy test (bench/inbound_eval.py)

@pytest.mark.parametrize("said, kind", [
    ("Okay thank you, that's all. Bye", "final"),
    ("No, that's all", "final"),
    ("ठीक है धन्यवाद, बस इतना ही", "final"),
    ("धन्यवाद", "polite"),
    ("ಸರಿ ಧನ್ಯವಾದ", "polite"),
    ("நன்றி", "polite"),
    ("Thanks", "polite"),
    ("हाँ ठीक है", None),                         # "yes, okay": an answer, not a goodbye
    ("Thanks, and can you book me for tomorrow", None),
    ("Okay, 11:30 is fine", None),
])
def test_closing_words(said, kind):
    assert closing_kind(said) == kind


def test_goodbye_ends_the_call_without_the_llm():
    s, crm, llm = verified(PRIYA, "en", tool("schedule_callback", when="tomorrow evening"))
    run(s.handle("Call me back tomorrow evening"))           # ends with "anything else?"
    asked = len(llm.requests)
    r = run(s.handle("Okay thanks"))
    assert r.end_call and r.text == line("in_goodbye", "en", broker=BROKER) and len(llm.requests) == asked
    assert final(crm)["outcome"] == "CALLBACK_SCHEDULED"


def test_thanks_after_a_question_is_left_to_the_llm():
    s, crm, llm = verified(PRIYA, "en", text("Shall I book Tuesday at 11:30 AM?"), text("Done."))
    run(s.handle("Can I get an appointment tomorrow?"))
    r = run(s.handle("Okay, thanks"))                       # may mean "yes": the LLM decides
    assert not r.end_call and r.text == "Done."


def test_no_booking_before_the_customer_says_when():
    s, crm, llm = make(RAVI, "hi", tool("book_appointment", when="2026-12-07T10:30", mode="PHONE", purpose="meet"))

    async def call():
        await s.start()
        await s.handle("मुझे सलाहकार से मिलने का समय चाहिए")
        return await s.handle("1985")

    r = run(call())
    assert crm.actions == [] and "appointment_time_asked" in r.flags
    assert line("in_appointment_ask_time", "hi") in r.text


def test_answer_named_as_an_action_is_answered():
    s, crm, llm = verified(RAVI, "en", tool("update_contact_details"))
    r = run(s.handle("I want to change my mobile number"))
    assert "action:answer_faq" in r.flags and "unknown_action" not in r.flags
    assert inbound_faq({}, "en", allow_draft=True)["update_contact_details"].answers["en"] in r.text


def test_known_caller_asking_only_for_a_call_back_is_not_verified_first():
    s, crm, llm = make(RAVI, "hi", tool("schedule_callback", when="कल शाम"))

    async def call():
        await s.start()
        return await s.handle("मुझे अभी समय नहीं है, कल शाम को मुझे कॉल कर दीजिए")

    r = run(call())
    assert s.stage is Stage.TALK and not s.verified and crm.attempts == 0
    assert crm.actions[0]["type"] == "CALLBACK" and r.tool == "schedule_callback"
    system = llm.requests[0][0]["content"]
    assert "has not confirmed their identity" in system and "5530" not in system     # no account data


def test_empty_reply_is_retried_once():
    s, crm, llm = verified(PRIYA, "en", TurnResult(text=""), text("Your claim is under assessment."))
    r = run(s.handle("What is my claim status?"))
    assert r.text == "Your claim is under assessment." and "empty_reply" not in r.flags


def test_hospital_claim_status_is_not_a_medical_question():
    s, crm, llm = make(RAVI, "en", text("Your claim ending 7310 is settled."))

    async def call():
        await s.start()
        r = await s.handle("Has my hospital claim been paid?")
        assert not r.end_call and s.stage is Stage.VERIFY
        return await s.handle("1985")

    assert "settled" in run(call()).text


def test_call_back_asked_outright_is_arranged_even_if_the_llm_only_asks():
    s, crm, llm = make(PRIYA, "en", TurnResult(text="Shall I schedule a call back for this evening?",
                                                tool_calls=[{"name": "schedule_callback",
                                                             "arguments": '{"when": "this evening"}'}]))

    async def call():
        await s.start()
        return await s.handle("I'm driving right now, can you call me back this evening?")

    r = run(call())
    assert crm.actions[0]["type"] == "CALLBACK" and r.tool == "schedule_callback" and not s.verified


def test_call_back_the_llm_only_talked_about_is_arranged_with_their_words():
    s, crm, llm = verified(PRIYA, "en", text("I will ask your advisor to call you."))
    r = run(s.handle("Yes please, call me tomorrow evening"))
    assert crm.actions == [{"type": "CALLBACK", "when": "Yes please, call me tomorrow evening", "phone": PRIYA}]
    assert r.text.startswith(line("in_callback_no_time", "en").split(" at ")[0])


def test_reply_in_the_wrong_script_is_retried_once():
    s, crm, llm = verified(RAVI, "kn", text("आपकी पॉलिसी 30 दिसंबर को खत्म होगी।"), text("ನಿಮ್ಮ ಪಾಲಿಸಿ 30 ಡಿಸೆಂಬರ್ ರಂದು ಮುಗಿಯುತ್ತದೆ."))
    r = run(s.handle("ನನ್ನ ಪಾಲಿಸಿ ಯಾವಾಗ ಮುಗಿಯುತ್ತದೆ?"))
    assert r.text == "ನಿಮ್ಮ ಪಾಲಿಸಿ 30 ಡಿಸೆಂಬರ್ ರಂದು ಮುಗಿಯುತ್ತದೆ." and "wrong_script" not in r.flags
    assert "Kannada script" in llm.requests[-1][-1]["content"]
    assert not any("reply again" in m["content"] for m in s.messages)     # the note is not kept


def test_marketing_calls_opt_out():
    from agent.safety import pre_route
    for said in ("I don't want any more marketing calls from you", "No more calls please", "मार्केटिंग कॉल मत करो"):
        assert pre_route(said, "en", inbound=True).tool_calls[0]["name"] == "record_opt_out", said


def test_call_me_tomorrow_afternoon_is_a_call_back_not_a_made_up_appointment():
    s, crm, llm = verified(RAVI, "en", tool("book_appointment", when="2026-12-08T14:00", mode="PHONE", purpose="x"))
    r = run(s.handle("Can my advisor call me tomorrow afternoon to explain the deduction?"))
    assert [a["type"] for a in crm.actions] == ["CALLBACK"] and "callback_not_appointment" in r.flags


def test_described_complaint_is_registered_even_if_the_llm_answers_something_else():
    s, crm, llm = make(RAVI, "kn", tool("register_complaint", summary="x", category="SERVICE"),
                       tool("answer_faq", id="policy_copy"), tool("answer_faq", id="policy_copy"))

    async def call():
        await s.start()
        await s.handle("ದೂರು ಇದೆ")
        return await s.handle("1985")

    r = run(call())
    assert "complaint_details_asked" in r.flags
    details = "ನನ್ನ ಪಾಲಿಸಿ ಡಾಕ್ಯುಮೆಂಟ್ ಒಂದು ತಿಂಗಳಿಂದ ಇಮೇಲ್ ಆಗಿಲ್ಲ, ಮೂರು ಸಲ ಕೇಳಿದೆ"
    r = run(s.handle(details))
    assert "register_complaint now" in llm.requests[-1][-1]["content"]      # told once, then done anyway
    assert crm.actions[0]["type"] == "COMPLAINT" and crm.actions[0]["summary"] == details


@pytest.mark.parametrize("said", [
    "என் ஆலோசகருடன் போனில் பேச ஒரு நேரம் வேண்டும்",          # a time to talk to my advisor on the phone
    "I need a time to speak with my advisor tomorrow",
    "मुझे सलाहकार से बात करने का समय चाहिए",
])
def test_asking_for_a_time_with_the_advisor_is_not_a_transfer(said):
    from agent.safety import pre_route
    r = pre_route(said, "en", inbound=True)
    assert not (r and r.rule == "transfer_to_agent:human")
