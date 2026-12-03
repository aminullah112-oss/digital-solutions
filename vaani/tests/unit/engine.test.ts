import { describe, expect, it } from "vitest";
import { handleTurn, guardFreeText, type EnginePorts } from "@shared/engine.ts";
import { parseState, type ConversationState } from "@shared/schemas.ts";
import { salon, memoryPorts, NOW, TOMORROW, HAIRCUT, FACIAL } from "./fixtures";
import { zonedToUtc } from "@shared/datetime.ts";

async function converse(messages: string[], ports: EnginePorts, opts: { preferred?: "ta" | "en"; knownPhone?: string; state?: ConversationState } = {}) {
  let state = opts.state ?? parseState({});
  const replies: string[] = [];
  const history: { role: "customer" | "assistant"; content: string }[] = [];
  let last;
  for (const text of messages) {
    last = await handleTurn({ text, salon, state, now: NOW, conversationId: "conv-1", preferredLanguage: opts.preferred, knownPhone: opts.knownPhone, history }, ports);
    state = last.state;
    replies.push(last.reply);
    history.push({ role: "customer", content: text }, { role: "assistant", content: last.reply });
  }
  return { replies, state, last: last! };
}

describe("Tamil booking conversation (product spec example)", () => {
  it("collects details step by step and submits a PENDING request only after confirmation", async () => {
    const { ports, calls } = memoryPorts();
    const { replies } = await converse([
      "வணக்கம், நாளைக்கு ஹேர் கட் பண்ணணும்.",
      "மாலை 5 மணிக்கு.",
      "என் பெயர் அருண்.",
      "9876543210",
    ], ports, { preferred: "ta" });

    expect(replies[0]).toBe("வணக்கம்! கண்டிப்பாக உதவுகிறேன். நாளை எந்த நேரத்தில் வர விரும்புகிறீர்கள்?");
    expect(replies[1]).toBe("சரி. உங்கள் பெயர் மற்றும் மொபைல் எண்ணைச் சொல்லுங்கள்.");
    expect(replies[2]).toBe("நன்றி அருண். உங்கள் மொபைல் எண்ணையும் சொல்லுங்கள்.");
    expect(replies[3]).toContain("உங்கள் விவரங்களை சரிபார்க்கவும்");
    expect(replies[3]).toContain("ஹேர் கட்");
    expect(replies[3]).toContain("+919876543210");
    expect(calls.submit).toHaveLength(0); // not submitted before the customer confirms
  });

  it("submits after 'சரி' and tells the customer staff must approve", async () => {
    const { ports, calls } = memoryPorts();
    const { replies, state } = await converse([
      "வணக்கம், நாளைக்கு ஹேர் கட் பண்ணணும்.", "மாலை 5 மணிக்கு.", "என் பெயர் அருண்.", "9876543210", "சரி",
    ], ports);
    expect(replies[4]).toBe("உங்கள் முன்பதிவு கோரிக்கை பெறப்பட்டது. எங்கள் salon குழு உறுதிப்படுத்தியதும் உங்களுக்கு தகவல் அனுப்பப்படும்.");
    expect(calls.submit).toHaveLength(1);
    expect(calls.submit[0]).toMatchObject({
      service_id: HAIRCUT,
      starts_at: zonedToUtc(TOMORROW, "17:00", "Asia/Kolkata").toISOString(),
      customer_name: "அருண்",
      phone_e164: "+919876543210",
      language: "ta",
    });
    expect(state.stage).toBe("submitted");
  });

  it("never says the appointment is confirmed before approval", async () => {
    const { ports } = memoryPorts();
    const { replies } = await converse([
      "நாளைக்கு ஹேர் கட் பண்ணணும்", "மாலை 5 மணிக்கு", "என் பெயர் அருண்", "9876543210", "சரி",
    ], ports);
    for (const r of replies) {
      expect(r).not.toMatch(/உறுதிப்படுத்தப்பட்டது|confirmed/i);
    }
  });
});

describe("English and Tanglish", () => {
  it("English booking in one message goes straight to the summary", async () => {
    const { ports, calls } = memoryPorts();
    const { replies } = await converse(["Book a facial tomorrow at 11am. My name is Priya, phone 9123456780", "yes"], ports);
    expect(replies[0]).toContain("Please check your details");
    expect(replies[0]).toContain("Facial");
    expect(replies[0]).toMatch(/999/); // promotional price from catalogue
    expect(replies[1]).toBe("Your appointment request has been received. Our salon team will notify you once it is approved.");
    expect(calls.submit[0].service_id).toBe(FACIAL);
  });

  it("Tanglish customer gets Tamil replies", async () => {
    const { ports } = memoryPorts();
    const { replies, last } = await converse(["naalaiku haircut pannanum"], ports);
    expect(last.language).toBe("ta");
    expect(replies[0]).toContain("நாளை எந்த நேரத்தில்");
  });
});

describe("missing information and validation", () => {
  it("asks for the service first when none was given", async () => {
    const { ports } = memoryPorts();
    const { replies, state } = await converse(["I want to book an appointment"], ports);
    expect(replies[0]).toContain("Which service");
    expect(state.awaiting).toBe("service");
  });

  it("asks for the date when only the service is known", async () => {
    const { ports } = memoryPorts();
    const { replies } = await converse(["haircut please"], ports);
    expect(replies[0]).toContain("Which day");
  });

  it("offers nearby real slots when the requested time is taken", async () => {
    const { ports } = memoryPorts({ taken: [`${TOMORROW} 17:00`] });
    const { replies, state } = await converse(["haircut tomorrow at 5pm"], ports);
    expect(replies[0]).toContain("Sorry, that time isn't available");
    expect(state.offered_slots.length).toBe(3);
    const pick = await handleTurn({ text: "2", salon, state, now: NOW, conversationId: "c" }, ports);
    expect(pick.state.draft.starts_at).toBe(state.offered_slots[1].starts_at);
  });

  it("does not accept an invalid phone number", async () => {
    const { ports } = memoryPorts();
    const { replies } = await converse(["haircut tomorrow 5pm", "my name is Ravi", "12345"], ports);
    expect(replies[2]).toContain("doesn't look right");
  });

  it("uses the WhatsApp sender's number without asking for it", async () => {
    const { ports } = memoryPorts();
    const { replies } = await converse(["haircut tomorrow 5pm", "my name is Ravi"], ports, { knownPhone: "+919800011122" });
    expect(replies[1]).toContain("+919800011122");
  });

  it("customer can correct a detail at the confirmation step", async () => {
    const { ports, calls } = memoryPorts();
    const { replies, state } = await converse(["haircut tomorrow 5pm, I'm Ravi, 9876543210", "make it 6pm", "yes"], ports);
    expect(replies[1]).toContain("Please check your details");
    expect(calls.submit[0].starts_at).toBe(zonedToUtc(TOMORROW, "18:00", "Asia/Kolkata").toISOString());
    expect(state.stage).toBe("submitted");
  });

  it("handles losing the slot between summary and submit", async () => {
    const { ports } = memoryPorts({ failSubmit: "SLOT_UNAVAILABLE" });
    const { replies } = await converse(["haircut tomorrow 5pm, I'm Ravi, 9876543210", "yes"], ports);
    expect(replies[1]).toContain("that time was just taken");
  });
});

describe("prices", () => {
  it("quotes only catalogue prices", async () => {
    const { ports } = memoryPorts();
    const { replies } = await converse(["haircut evlo?"], ports);
    expect(replies[0]).toContain("₹300");
  });
  it("routes discount requests to a human", async () => {
    const { ports, calls } = memoryPorts();
    const { replies } = await converse(["can I get a discount on facial price?"], ports);
    expect(replies[0]).toContain("decided by our salon team");
    expect(calls.handoff).toHaveLength(1);
  });
});

describe("status, cancel, reschedule, handoff", () => {
  const appt = {
    appointment_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    customer_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    service_id: HAIRCUT,
    starts_at: zonedToUtc(TOMORROW, "10:00", "Asia/Kolkata").toISOString(),
    status: "APPROVED",
  };

  it("status: pending requests are reported as awaiting approval", async () => {
    const { ports } = memoryPorts({ appointments: [{ ...appt, status: "PENDING_APPROVAL" }] });
    const { replies } = await converse(["Is my appointment confirmed?"], ports, { knownPhone: "+919876543210" });
    expect(replies[0]).toContain("awaiting approval");
  });

  it("status asks for the phone on the website", async () => {
    const { ports } = memoryPorts({ appointments: [appt] });
    const { replies } = await converse(["Is my appointment confirmed?", "9876543210"], ports);
    expect(replies[0]).toContain("mobile number you booked with");
    expect(replies[1]).toContain("confirmed by the salon");
  });

  it("cancellation needs confirmation and is submitted as a request", async () => {
    const { ports, calls } = memoryPorts({ appointments: [appt] });
    const { replies } = await converse(["I want to cancel my appointment", "yes"], ports, { knownPhone: "+919876543210" });
    expect(replies[0]).toContain("cancellation request");
    expect(calls.change[0]).toMatchObject({ type: "CANCELLATION", appointment_id: appt.appointment_id });
    expect(replies[1]).toContain("cancellation request has been sent");
  });

  it("reschedule collects a new time and submits a request", async () => {
    const { ports, calls } = memoryPorts({ appointments: [appt] });
    const { replies } = await converse(["reschedule my appointment", "tomorrow 6pm", "yes"], ports, { knownPhone: "+919876543210" });
    expect(replies[0]).toContain("Which day and time");
    expect(replies[1]).toContain("reschedule request");
    expect(calls.change[0]).toMatchObject({ type: "RESCHEDULE", requested_starts_at: zonedToUtc(TOMORROW, "18:00", "Asia/Kolkata").toISOString() });
  });

  it("human handoff is requested immediately", async () => {
    const { ports, calls } = memoryPorts();
    const { replies, last } = await converse(["staff kitta pesanum"], ports);
    expect(calls.handoff).toHaveLength(1);
    expect(last.actions).toContain("handoff");
    expect(replies[0]).toContain("salon குழுவில்");
  });

  it("customer accepts a staff-proposed alternative: request goes back to approval", async () => {
    const { ports, calls } = memoryPorts();
    const state = parseState({ awaiting: "alternative", alternative_request_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", language: "en" });
    const { replies } = await converse(["yes that works"], ports, { state });
    expect(calls.alt).toEqual(["cccccccc-cccc-4ccc-8ccc-cccccccccccc"]);
    expect(replies[0]).toContain("You'll be notified once it's approved");
  });
});

describe("LLM output is validated, never trusted", () => {
  it("drops a service id that is not in the catalogue and a phone not present in the text", async () => {
    const { ports } = memoryPorts();
    ports.llm = {
      async extract() {
        return { intent: "BOOK_APPOINTMENT", service_id: "44444444-4444-4444-8444-444444444444", phone: "+919999999999", customer_name: "Hacker" };
      },
    };
    const r = await handleTurn({ text: "I want to book", salon, state: parseState({}), now: NOW, conversationId: "c" }, ports);
    expect(r.state.draft.service_id).toBeFalsy();
    expect(r.state.draft.phone).toBeFalsy();
    expect(r.state.draft.customer_name).toBeFalsy();
  });

  it("falls back to rules when the LLM fails", async () => {
    const { ports } = memoryPorts();
    ports.llm = { async extract() { throw new Error("timeout"); } };
    const r = await handleTurn({ text: "haircut tomorrow", salon, state: parseState({}), now: NOW, conversationId: "c" }, ports);
    expect(r.state.draft.service_id).toBe(HAIRCUT);
  });

  it("guard blocks free text that claims confirmation or invents prices", () => {
    expect(guardFreeText("Your appointment is confirmed for 5pm", salon)).toBe(false);
    expect(guardFreeText("Haircut costs ₹250", salon)).toBe(false);
    expect(guardFreeText("Haircut costs ₹300", salon)).toBe(true);
  });

  it("extraction record follows the spec schema", async () => {
    const { ports } = memoryPorts();
    const r = await handleTurn({ text: "நாளைக்கு ஹேர் கட் பண்ணணும்", salon, state: parseState({}), now: NOW, conversationId: "c" }, ports);
    expect(r.extraction).toEqual({
      intent: "BOOK_APPOINTMENT", language: "ta", customer_name: "", phone: "", service: "Haircut",
      requested_date: TOMORROW, requested_time: "", notes: "",
      missing_fields: ["requested_time", "customer_name", "phone"], requires_human_approval: true,
    });
  });
});
