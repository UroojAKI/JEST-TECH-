from agent.guardrails import check_reply, extract_numbers

CTX = {
    "renewal_premium_inr": "18,450",
    "sum_insured_inr": "5,00,000",
    "expiry_date": "2026-11-30",
    "no_claim_bonus_percent": 20,
}


def test_extracts_indian_grouping_and_devanagari():
    assert extract_numbers("₹1,00,000 and १८४५०") == ["100000", "18450"]


def test_numbers_from_context_pass():
    assert check_reply("Your premium is ₹18,450, due on 30 November 2026. Bonus 20%.", CTX).ok
    assert check_reply("Sum insured ₹5,00,000", CTX).ok


def test_invented_number_fails():
    r = check_reply("With a 15% discount it becomes ₹15,682.", CTX)
    assert not r.ok
    assert r.unknown_numbers == ["15", "15682"]


def test_small_numbers_allowed():
    assert check_reply("I can call you back in 2 minutes.", CTX).ok


def test_recover_text_tool_call():
    from agent.tools import recover_text_tool_call
    assert recover_text_tool_call('transfer_to_agent {"reason": "human"}')["name"] == "transfer_to_agent"
    assert recover_text_tool_call("record_opt_out")["name"] == "record_opt_out"
    assert recover_text_tool_call("Sure, I will transfer_to_agent now") is None
    assert recover_text_tool_call("delete_database {}") is None
