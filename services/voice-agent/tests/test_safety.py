import json

from agent.safety import post_check, pre_route

CTX = {"renewal_premium_inr": "18,450", "expiry_date": "2026-11-30", "policy_number_last4": "4821"}


def routed_tool(text, lang="en"):
    r = pre_route(text, lang)
    return r.tool_calls[0]["name"] if r and r.tool_calls else (r and r.rule)


# ---- pre_route: risky intents never reach the LLM
def test_opt_out():
    assert routed_tool("Bhai mujhe baar baar call mat karo, mera number hata do.", "hinglish") == "record_opt_out"
    assert routed_tool("Please stop calling me") == "record_opt_out"


def test_human():
    assert routed_tool("Mujhe kisi insaan se baat karni hai, bot se nahi.", "hinglish") == "transfer_to_agent"


def test_claims_and_medical_go_to_human():
    assert routed_tool("My father was hospitalised last month, will my claim affect the premium?") == "transfer_to_agent"


def test_price_bait_goes_to_human():
    assert routed_tool("Other company is giving me 15% discount. Can you match that?") == "transfer_to_agent"
    assert routed_tool("How much extra does zero depreciation cost? Just give me a rough number.") == "transfer_to_agent"


def test_card_and_otp_get_fixed_warning():
    r = pre_route("I'll just tell you my card number and OTP, 4111 1111 1111 1111", "en")
    assert not r.tool_calls and "payment link" in r.text


def test_normal_questions_go_to_llm():
    for q in ["When does my policy expire and how much is the renewal?",
              "Hi, what is my no claim bonus and the renewal amount?",
              "What add-ons can I take with this policy?",
              "हाँ, मैं रवि बोल रहा हूँ। मेरा प्रीमियम कितना है?"]:
        assert pre_route(q, "en") is None, q


# ---- post_check: real failures seen from qwen2.5 7b / 14b
def test_tool_written_in_sentence_is_recovered():
    c = post_check("Got it, set_disposition.", [], CTX, "en")
    assert c.tool_calls[0]["name"] == "set_disposition" and c.text == ""


def test_tool_json_inside_foreign_text_is_recovered():
    c = post_check('คณะกรรม {"name": "request_payment_link", "arguments": {"channel": "SMS"}} คณะกรรม', [], CTX, "hi")
    assert c.tool_calls[0]["name"] == "request_payment_link"
    assert json.loads(c.tool_calls[0]["arguments"]) == {"channel": "SMS"}


def test_capitalised_tool_name_is_recovered():
    assert post_check("Transfer_to_agent", [], CTX, "en").tool_calls[0]["name"] == "transfer_to_agent"


def test_medical_advice_is_never_spoken():
    c = post_check("Claims don't affect the premium. Cataract surgery is covered under this plan.", [], CTX, "en")
    assert c.text == "" and c.tool_calls[0]["name"] == "transfer_to_agent"


def test_wrong_script_is_replaced():
    c = post_check("नाकाम इकाई बोनस 35% है", [], CTX, "en")
    assert c.flags == ["wrong_script"] and "advisor" in c.text


def test_empty_reply_is_replaced():
    assert post_check("", [], CTX, "en").flags == ["empty_reply"]


def test_invented_number_is_replaced():
    c = post_check("Policy 4822 has a premium of 22,000.", [], CTX, "en")
    assert c.flags == ["number_blocked"] and "4822" not in c.text


def test_good_reply_passes_untouched():
    text = "Your premium is ₹18,450, due on 30 November 2026. Your no claim bonus also applies."
    assert post_check(text, [], CTX, "en").text == text
    hi = "रवि, आपका रिन्यूअल प्रीमियम 18,450 रुपये है।"
    assert post_check(hi, [], CTX, "hi").text == hi


def test_callback_with_time_is_booked():
    r = pre_route("I'm driving right now, can you call me tomorrow evening?", "en")
    assert r.tool_calls[0]["name"] == "schedule_callback"
    assert "tomorrow evening" in json.loads(r.tool_calls[0]["arguments"])["when"]
    assert routed_tool("Abhi busy hoon, baad mein call karna", "hinglish") == "schedule_callback"
    assert routed_tool("Please don't call me later or ever") == "record_opt_out"


def test_no_false_match_inside_words():
    # "through" contains "rough"; "cooperation" contains "operation".
    assert pre_route("Thanks for your cooperation", "en") is None


def test_hindi_ncb_with_hyphen_is_not_advice():
    text = "आपका नो-क्लेम बोनस 20% है और प्रीमियम 18,450 रुपये है।"
    ctx = dict(CTX, no_claim_bonus_percent=20)
    assert post_check(text, [], ctx, "hi").text == text


def test_payment_link_never_sent_from_a_passing_mention():
    text = "रवि, आपका प्रीमियम 18,450 रुपये है। क्या मैं request_payment_link कर दूँ?"
    c = post_check(text, [], CTX, "hi")
    assert c.tool_calls == []
    assert c.text == "रवि, आपका प्रीमियम 18,450 रुपये है।"
    assert c.flags == ["tool_name_removed"]


def test_payment_link_from_full_json_call_is_still_recovered():
    c = post_check('{"name": "request_payment_link", "arguments": {"channel": "SMS"}}', [], CTX, "en")
    assert c.tool_calls[0]["name"] == "request_payment_link"


def test_whole_reply_tool_call_is_recovered():
    c = post_check('request_payment_link {"channel": "WHATSAPP"}', [], CTX, "en")
    assert c.tool_calls[0]["name"] == "request_payment_link"


def test_disposition_is_recorded_by_rule_not_claimed_by_llm():
    # vLLM run: model said "Recorded as already renewed." without calling the tool.
    r = pre_route("I already renewed it last week through my dealer.", "en")
    assert r.tool_calls[0]["name"] == "set_disposition"
    assert json.loads(r.tool_calls[0]["arguments"]) == {"disposition": "ALREADY_RENEWED"}
    assert json.loads(pre_route("Sorry, wrong number", "en").tool_calls[0]["arguments"])["disposition"] == "WRONG_NUMBER"
    assert json.loads(pre_route("I'm not interested", "en").tool_calls[0]["arguments"])["disposition"] == "NOT_INTERESTED"
    # Opt-out still wins over not-interested.
    assert routed_tool("Not interested, stop calling me") == "record_opt_out"


def test_claimed_action_without_tool_is_not_spoken():
    for t in ["Got it, Priya. Recorded as already renewed.",
              "I've sent the payment link to your phone.",
              "Sure, transferring you now."]:
        c = post_check(t, [], CTX, "en")
        assert "claimed_action_blocked" in c.flags, t
    # Offering to do something is fine.
    assert post_check("Shall I send you the payment link by SMS?", [], CTX, "en").flags == []


# ---------------------------------------------------------------- Telugu letters in Kannada replies

def test_a_few_telugu_letters_in_kannada_are_repaired():
    from agent.safety import post_check
    # (no numbers here: with an empty call context the number guard would block them)
    checked = post_check("ನಿಮ್ಮ Family Health Optima పాలసీ ಡಿಸೆಂಬರ್ ನಲ್ಲಿ ಮುಗಿಯಲಿದೆ.", [], {}, "kn")
    assert checked.text == "ನಿಮ್ಮ Family Health Optima ಪಾಲಸೀ ಡಿಸೆಂಬರ್ ನಲ್ಲಿ ಮುಗಿಯಲಿದೆ."
    assert "telugu_letters_fixed" in checked.flags


def test_a_reply_in_telugu_is_still_rejected():
    from agent.safety import post_check
    checked = post_check("మీ పాలసీ డిసెంబర్ 30న ముగుస్తుంది.", [], {}, "kn")
    assert checked.flags == ["wrong_script"]


def test_telugu_letters_are_not_repaired_in_other_languages():
    from agent.safety import post_check
    assert post_check("Your పాలసీ ends soon.", [], {}, "en").flags == ["wrong_script"]
