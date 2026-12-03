import { describe, expect, it } from "vitest";
import { detectIntent, extractDate, extractName, extractPhone, extractTime, extractWithRules, isNo, isYes, matchService } from "@shared/rules-extractor.ts";
import { detectLanguage } from "@shared/text.ts";
import { salon, HAIRCUT, FACIAL, BEARD, TODAY, TOMORROW } from "./fixtures";
import { addDays } from "@shared/datetime.ts";

const ctx = { today: TODAY, services: salon.services };

describe("language detection", () => {
  it.each([
    ["வணக்கம், நாளைக்கு ஹேர் கட் பண்ணணும்.", "ta"],
    ["naalaiku haircut pannanum", "ta"],
    ["nalaiku evening 5 mani ku varanum", "ta"],
    ["I want a haircut tomorrow", "en"],
    ["Can I book a facial on Friday?", "en"],
  ])("%s -> %s", (text, lang) => expect(detectLanguage(text)).toBe(lang));

  it("returns null when there is no signal", () => {
    expect(detectLanguage("9876543210")).toBeNull();
    expect(detectLanguage("ok")).toBeNull();
  });
});

describe("intent", () => {
  it.each([
    ["நாளைக்கு ஹேர் கட் பண்ணணும்", "BOOK_APPOINTMENT"],
    ["I want to book a haircut", "BOOK_APPOINTMENT"],
    ["haircut evlo?", "SERVICE_PRICE"],
    ["ஃபேஷியல் விலை எவ்வளவு?", "SERVICE_PRICE"],
    ["How much is a facial?", "SERVICE_PRICE"],
    ["I need to cancel my booking", "CANCEL_APPOINTMENT"],
    ["என் appointment ரத்து செய்யுங்கள்", "CANCEL_APPOINTMENT"],
    ["can I reschedule to Saturday", "RESCHEDULE_APPOINTMENT"],
    ["நேரத்தை மாற்ற வேண்டும்", "RESCHEDULE_APPOINTMENT"],
    ["Is my appointment confirmed?", "APPOINTMENT_STATUS"],
    ["en booking confirm aacha?", "APPOINTMENT_STATUS"],
    ["I want to talk to a human", "HUMAN_HANDOFF"],
    ["staff kitta pesanum", "HUMAN_HANDOFF"],
    ["யாராவது பேசணும்", "HUMAN_HANDOFF"],
    ["any free slots tomorrow?", "CHECK_AVAILABILITY"],
    ["what are your timings", "GENERAL_ENQUIRY"],
  ])("%s -> %s", (text, intent) => expect(detectIntent(text)).toBe(intent));
});

describe("service matching uses the catalogue only", () => {
  it.each([
    ["ஹேர் கட் பண்ணணும்", HAIRCUT],
    ["hair cut venum", HAIRCUT],
    ["mudi vettanum", HAIRCUT],
    ["facial please", FACIAL],
    ["தாடி trim", BEARD],
    ["beard trim", BEARD],
  ])("%s", (text, id) => expect(matchService(text, salon.services)?.id).toBe(id));

  it("does not invent services the salon doesn't offer", () => {
    expect(matchService("bridal makeup please", salon.services)).toBeNull();
    expect(matchService("hello there", salon.services)).toBeNull();
  });
});

describe("dates (salon-local, relative to today)", () => {
  it.each([
    ["நாளைக்கு", TOMORROW],
    ["naalaiku", TOMORROW],
    ["tomorrow", TOMORROW],
    ["இன்னைக்கு", TODAY],
    ["today", TODAY],
    ["நாளை மறுநாள்", addDays(TODAY, 2)],
    ["day after tomorrow", addDays(TODAY, 2)],
  ])("%s", (text, date) => expect(extractDate(text, TODAY)).toBe(date));

  it("weekday names resolve to the next occurrence", () => {
    // TODAY is Thursday 2026-12-03
    expect(extractDate("Saturday", TODAY)).toBe("2026-12-05");
    expect(extractDate("சனிக்கிழமை", TODAY)).toBe("2026-12-05");
    expect(extractDate("velli kizhamai", TODAY)).toBe("2026-12-04");
    expect(extractDate("next thursday", TODAY)).toBe("2026-12-10");
  });

  it("absolute dates use day/month order and roll to next year when past", () => {
    expect(extractDate("on 10/12", TODAY)).toBe("2026-12-10");
    expect(extractDate("5th January", TODAY)).toBe("2027-01-05");
    expect(extractDate("dec 24", TODAY)).toBe("2026-12-24");
    expect(extractDate("டிசம்பர் 20", TODAY)).toBe("2026-12-20");
    expect(extractDate("31/02", TODAY)).toBeNull();
  });
});

describe("times", () => {
  it.each([
    ["மாலை 5 மணிக்கு.", "17:00"],
    ["saayangalam 5 mani", "17:00"],
    ["5pm", "17:00"],
    ["5:30 pm", "17:30"],
    ["at 17:00", "17:00"],
    ["காலை 10 மணி", "10:00"],
    ["10 am", "10:00"],
    ["11.30", "11:30"],
    ["4 o'clock", "16:00"], // 1-7 with no period => afternoon/evening
    ["மதியம் 2 மணி", "14:00"],
    ["12 noon", "12:00"],
  ])("%s -> %s", (text, t) => expect(extractTime(text)).toBe(t));

  it("ignores digits that belong to a phone number", () => {
    expect(extractTime("9876543210")).toBeNull();
  });
});

describe("phone and name", () => {
  it.each([
    ["9876543210", "+919876543210"],
    ["98765 43210", "+919876543210"],
    ["+91 98765-43210", "+919876543210"],
    ["09876543210", "+919876543210"],
    ["my number is 919876543210", "+919876543210"],
  ])("%s", (text, p) => expect(extractPhone(text)).toBe(p));

  it("rejects non-mobile numbers", () => {
    expect(extractPhone("12345")).toBeNull();
    expect(extractPhone("1234567890")).toBeNull();
  });

  it.each([
    ["என் பெயர் அருண்.", "அருண்"],
    ["My name is priya", "Priya"],
    ["en peyar Karthik", "Karthik"],
    ["naan Divya", "Divya"],
    ["This is Rahul", "Rahul"],
  ])("%s -> %s", (text, name) => expect(extractName(text)).toBe(name));

  it("accepts a bare name only when the assistant asked for one", () => {
    expect(extractName("Meena", false)).toBeNull();
    expect(extractName("Meena", true)).toBe("Meena");
    expect(extractName("tomorrow", true)).toBeNull();
  });
});

describe("yes / no", () => {
  it("recognises Tamil, Tanglish and English", () => {
    for (const y of ["சரி", "ஆமா", "seri", "ok", "yes please", "confirm"]) expect(isYes(y), y).toBe(true);
    for (const n of ["இல்லை", "vendam", "no", "wrong"]) expect(isNo(n), n).toBe(true);
    expect(isYes("no")).toBe(false);
  });
});

describe("combined extraction", () => {
  it("pulls every field from one Tanglish message", () => {
    const s = extractWithRules("naalaiku saayangalam 5 mani haircut venum, en peyar Arun, 9876543210", ctx);
    expect(s).toMatchObject({
      intent: "BOOK_APPOINTMENT", language: "ta", service_id: HAIRCUT, requested_date: TOMORROW,
      requested_time: "17:00", phone: "+919876543210", customer_name: "Arun",
    });
  });

  it("pulls every field from one English message", () => {
    const s = extractWithRules("Book a facial on Saturday at 11am. My name is Priya, phone 9123456780", ctx);
    expect(s).toMatchObject({
      intent: "BOOK_APPOINTMENT", language: "en", service_id: FACIAL, requested_date: "2026-12-05",
      requested_time: "11:00", phone: "+919123456780", customer_name: "Priya",
    });
  });
});
