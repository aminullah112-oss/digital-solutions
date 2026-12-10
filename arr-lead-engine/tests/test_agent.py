"""Tests for backend/agent.py with a fake Anthropic client (no network, no API key, no spend)."""
import json, os, sys, tempfile, unittest
from types import SimpleNamespace as NS
from unittest import mock
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
import agent


def usage(i=1000, o=200, searches=0):
    return NS(input_tokens=i, output_tokens=o, cache_read_input_tokens=0, cache_creation_input_tokens=0,
              server_tool_use=NS(web_search_requests=searches))


def msg(content, stop, searches=0, model="claude-haiku-5-5", container=None):
    return NS(content=content, stop_reason=stop, usage=usage(searches=searches), model=model,
              container=NS(id=container) if container else None)


BRIEF = {
    "summary": "Dubai MEP contractor with a data-centre project in 2026.", "buyer_role": "Electrical design lead",
    "signals": [{"fact": "Won a 20 MW data hall fit-out", "source_url": "https://news.example/dc"}],
    "recommended_offer": "design_kit", "offer_reason": "Active DC work.", "confidence": "medium",
    "do_not_contact": False, "do_not_contact_reason": "", "email_subject": "Your 20 MW data hall",
    "email_body": "Hi there, saw the data hall win. " * 3, "linkedin_note": "Hi, saw the data hall news.",
    "follow_up_email": "One more detail.", "open_questions": [],
}


class FakeClient:
    """Scripted research turns: pause_turn -> tool_use(audit) -> end_turn; writer returns BRIEF."""

    def __init__(self, research_script, brief=BRIEF, writer_stop="end_turn"):
        self.script = list(research_script)
        self.calls = []
        self.messages = NS(create=self._research)
        self.beta = NS(messages=NS(create=self._write))
        self.brief, self.writer_stop = brief, writer_stop

    def _research(self, **kw):
        self.calls.append(("research", kw))
        return self.script.pop(0)

    def _write(self, **kw):
        self.calls.append(("write", kw))
        return NS(content=[NS(type="text", text=json.dumps(self.brief))], stop_reason=self.writer_stop,
                  usage=usage(3000, 600), model="claude-sonnet-5-5")


def search_result(*urls):
    return NS(type="web_search_tool_result", content=[NS(url=u, title="t " + u) for u in urls])


def happy_script():
    return [
        msg([NS(type="server_tool_use"), search_result("https://a.example", "https://news.example/dc")], "pause_turn", 2, container="c1"),
        msg([search_result("https://a.example"), NS(type="tool_use", id="tu1", name="audit_website", input={})], "tool_use", 1),
        msg([NS(type="text", text="COMPANY\nAcme MEP ...")], "end_turn"),
    ]


class AgentTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".json"); self.tmp.close(); os.unlink(self.tmp.name)
        self.p = mock.patch.object(agent, "LEDGER", self.tmp.name); self.p.start()

    def tearDown(self):
        self.p.stop()
        if os.path.exists(self.tmp.name):
            os.unlink(self.tmp.name)

    def body(self, **lead):
        return {"lead": {"name": "Acme MEP", "website": "acme.example", "region": "UAE", **lead},
                "sender": {"name": "Amin"}}

    def test_happy_path(self):
        audits = []
        client = FakeClient(happy_script())
        out = agent.run(self.body(), lambda url: audits.append(url) or {"ok": True, "https": True}, client)
        self.assertEqual(audits, ["acme.example"])                    # audit runs on the lead's own site only
        self.assertEqual([s["url"] for s in out["sources"]], ["https://a.example", "https://news.example/dc"])  # deduped
        self.assertEqual(out["recommended_offer"], "design_kit")
        self.assertEqual(out["cost"]["searches"], 3)
        self.assertGreater(out["cost"]["usd"], 0)
        self.assertAlmostEqual(agent.month_spend(), out["cost"]["usd"], places=4)
        research_calls = [kw for kind, kw in client.calls if kind == "research"]
        self.assertNotIn("container", research_calls[0])
        self.assertEqual(research_calls[1]["container"], "c1")      # container carried after pause_turn
        self.assertEqual(research_calls[2]["container"], "c1")      # ...and kept when a later turn has none
        ws = research_calls[0]["tools"][0]
        self.assertEqual((ws["type"], ws["max_uses"]), ("web_search_20260318", agent.MAX_SEARCHES))
        write_kw = [kw for kind, kw in client.calls if kind == "write"][0]
        self.assertEqual(write_kw["output_config"]["format"]["type"], "json_schema")
        self.assertIn("Acme MEP ...", write_kw["messages"][0]["content"])
        self.assertEqual(out["warnings"], [])

    def test_no_website_means_no_audit_tool(self):
        client = FakeClient([msg([NS(type="text", text="notes")], "end_turn")])
        agent.run(self.body(website=""), lambda u: self.fail("audit should not run"), client)
        self.assertEqual(len(client.calls[0][1]["tools"]), 1)

    def test_audit_failure_is_returned_to_model(self):
        script = [msg([NS(type="tool_use", id="t", name="audit_website", input={})], "tool_use"),
                  msg([NS(type="text", text="notes")], "end_turn")]
        client = FakeClient(script)
        def boom(url): raise ValueError("timeout")
        agent.run(self.body(), boom, client)
        tool_msg = client.calls[1][1]["messages"][2]["content"][0]  # [user, assistant(tool_use), user(tool_result), ...]
        self.assertTrue(tool_msg["is_error"])

    def test_budget_blocks_and_failed_runs_are_counted(self):
        agent.record_spend(agent.MONTHLY_BUDGET)
        with self.assertRaises(agent.AgentError) as cm:
            agent.run(self.body(), lambda u: {}, FakeClient([]))
        self.assertEqual(cm.exception.status, 402)
        os.unlink(self.tmp.name)
        with self.assertRaises(agent.AgentError):
            agent.run(self.body(), lambda u: {}, FakeClient([msg([NS(type="text", text="x")], "refusal")]))
        self.assertGreater(agent.month_spend(), 0)

    def test_writer_refusal_and_unknown_offer(self):
        with self.assertRaises(agent.AgentError):
            agent.run(self.body(), lambda u: {}, FakeClient([msg([NS(type="text", text="n")], "end_turn")], writer_stop="refusal"))
        out = agent.run(self.body(), lambda u: {}, FakeClient([msg([NS(type="text", text="n")], "end_turn")],
                                                              brief={**BRIEF, "recommended_offer": "made_up"}))
        self.assertEqual(out["recommended_offer"], "none")

    def test_turn_cap(self):
        script = [msg([NS(type="server_tool_use")], "pause_turn") for _ in range(agent.MAX_RESEARCH_TURNS)]
        with self.assertRaises(agent.AgentError):
            agent.run(self.body(), lambda u: {}, FakeClient(script))

    def test_validation_and_warnings(self):
        with self.assertRaises(agent.AgentError):
            agent.clean_lead({"lead": {"website": "x.com"}})
        lead = agent.clean_lead({"lead": {"name": "X", "region": "United Kingdom"}})
        w = agent.warnings_for(lead, {**BRIEF, "linkedin_note": "x" * 301, "signals": []})
        self.assertEqual(len(w), 3)
        self.assertEqual(agent.warnings_for(agent.clean_lead({"lead": {"name": "X", "region": "Dubai, UAE"}}), BRIEF), [])
        self.assertEqual(len(agent.warnings_for(agent.clean_lead({"lead": {"name": "X", "region": "Austin, US"}}), BRIEF)), 1)


if __name__ == "__main__":
    unittest.main()
