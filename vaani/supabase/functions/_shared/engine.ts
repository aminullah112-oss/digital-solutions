import {
  type CatalogService,
  type ConversationState,
  type Extraction,
  type Intent,
  type Lang,
  type SalonContext,
  type Slot,
  type TurnSignal,
  TurnSignalSchema,
} from "./schemas.ts";
import { addDays, formatDate, localDate, zonedToUtc } from "./datetime.ts";
import { extractWithRules, isNo, isYes } from "./rules-extractor.ts";
import { containsAny, detectLanguage, normalize } from "./text.ts";
import { R, effectivePrice, serviceName, whenText } from "./replies.ts";
import { formatMoney } from "./datetime.ts";

/**
 * Conversation engine. Turns one customer message into a reply plus a new state.
 *
 * Responsibilities are split deliberately:
 *   - Understanding (LLM and/or rules) only produces a TurnSignal, which is validated here.
 *   - Facts (services, prices, slots, appointment status) come exclusively from the ports,
 *     i.e. from the database.
 *   - The engine never approves anything. The only write it can make is submitting a request
 *     that lands in PENDING_APPROVAL.
 */

export interface CustomerAppointment {
  appointment_id: string;
  customer_id: string;
  service_id: string;
  starts_at: string;
  status: string; // appointment status or open request status
}

export interface LlmExtractInput {
  text: string;
  lang: Lang;
  today: string;
  salon: SalonContext;
  state: ConversationState;
  history: { role: "customer" | "assistant"; content: string }[];
}

export interface LlmPort {
  extract(input: LlmExtractInput): Promise<unknown>;
  answer?(input: { question: string; lang: Lang; salon: SalonContext; history: LlmExtractInput["history"] }): Promise<string | null>;
}

export interface EnginePorts {
  getSlots(serviceId: string, date: string): Promise<Slot[]>;
  submitBooking(input: {
    service_id: string; starts_at: string; customer_name: string; phone_e164: string; language: Lang;
    notes?: string | null; idempotency_key: string; summary: string; details: Record<string, unknown>;
  }): Promise<{ request_id: string; appointment_id: string; duplicate?: boolean }>;
  findAppointments(phone: string): Promise<CustomerAppointment[]>;
  submitChange(input: {
    appointment_id: string; customer_id: string; type: "RESCHEDULE" | "CANCELLATION";
    requested_starts_at?: string | null; language: Lang; idempotency_key: string; summary: string;
  }): Promise<{ status: string; request_id?: string }>;
  requestHandoff(reason: string): Promise<void>;
  acceptAlternative(requestId: string): Promise<void>;
  llm?: LlmPort | null;
  log?: (event: string, data?: Record<string, unknown>) => void;
}

export interface TurnInput {
  text: string;
  salon: SalonContext;
  state: ConversationState;
  now: Date;
  conversationId: string;
  preferredLanguage?: Lang | null;
  knownPhone?: string | null; // WhatsApp sender number
  history?: LlmExtractInput["history"];
}

export interface TurnResult {
  reply: string;
  state: ConversationState;
  language: Lang;
  intent: Intent | null;
  extraction: Extraction;
  actions: string[];
}

const DISCOUNT_WORDS = ["discount", "offer price", "concession", "reduce the price", "less price", "kammi", "korachu", "குறைச்சு", "தள்ளுபடி", "டிஸ்கவுண்ட்", "சலுகை"];
const HOURS_WORDS = ["timing", "timings", "hours", "open", "close", "closing", "address", "location", "where", "neram", "enga", "நேரம்", "முகவரி", "எங்கே", "எங்க", "திறந்து", "மூடு"];
const FLOW_INTENTS: Intent[] = ["BOOK_APPOINTMENT", "CHECK_AVAILABILITY"];

class Turn {
  lang: Lang;
  state: ConversationState;
  actions: string[] = [];
  today: string;
  sig: TurnSignal = {};
  constructor(public input: TurnInput, public ports: EnginePorts) {
    this.state = structuredClone(input.state);
    this.lang = detectLanguage(input.text) ?? input.state.language ?? input.preferredLanguage ?? "en";
    this.today = localDate(input.salon.timezone, input.now);
  }
  get salon() { return this.input.salon; }
  get tz() { return this.input.salon.timezone; }
  service(id?: string | null): CatalogService | undefined {
    return this.salon.services.find((s) => s.id === id);
  }
}

// ------------------------------------------------------------------ signal validation
function validateLlmSignal(raw: unknown, t: Turn): TurnSignal | null {
  const parsed = TurnSignalSchema.safeParse(raw);
  if (!parsed.success) return null;
  const s = parsed.data;
  const text = normalize(t.input.text);
  const digits = t.input.text.replace(/\D/g, "");
  // Never trust values the model could have invented.
  if (s.service_id && !t.service(s.service_id)) s.service_id = null;
  if (s.phone && !digits.includes(s.phone.replace(/\D/g, "").slice(-10))) s.phone = null;
  if (s.customer_name && !text.includes(normalize(s.customer_name).split(" ")[0])) s.customer_name = null;
  if (s.requested_date && (s.requested_date < t.today || s.requested_date > addDays(t.today, 366))) s.requested_date = null;
  if (s.slot_choice && s.slot_choice > t.state.offered_slots.length && s.slot_choice > t.state.appointment_choices.length) s.slot_choice = null;
  return s;
}

function merge(llm: TurnSignal | null, rules: TurnSignal): TurnSignal {
  if (!llm) return rules;
  return {
    intent: llm.intent ?? rules.intent,
    language: rules.language ?? llm.language,
    service_id: llm.service_id ?? rules.service_id,
    requested_date: llm.requested_date ?? rules.requested_date,
    requested_time: llm.requested_time ?? rules.requested_time,
    phone: rules.phone ?? llm.phone, // deterministic digits win
    customer_name: llm.customer_name ?? rules.customer_name,
    notes: llm.notes ?? rules.notes,
    confirmation: rules.confirmation ?? llm.confirmation,
    slot_choice: rules.slot_choice ?? llm.slot_choice,
  };
}

// ------------------------------------------------------------------ main entry
export async function handleTurn(input: TurnInput, ports: EnginePorts): Promise<TurnResult> {
  const t = new Turn(input, ports);
  const rules = extractWithRules(input.text, {
    today: t.today,
    services: input.salon.services,
    awaiting: t.state.awaiting,
    offeredSlots: Math.max(t.state.offered_slots.length, t.state.appointment_choices.length),
  });
  let llm: TurnSignal | null = null;
  if (ports.llm) {
    try {
      llm = validateLlmSignal(await ports.llm.extract({
        text: input.text, lang: t.lang, today: t.today, salon: input.salon, state: t.state, history: input.history ?? [],
      }), t);
      if (!llm) ports.log?.("llm.invalid_output");
    } catch (e) {
      ports.log?.("llm.error", { error: String(e) }); // fall back to rules
    }
  }
  t.sig = merge(llm, rules);
  t.state.language = t.lang;

  const reply = await route(t);
  if (reply === null) {
    t.state.misunderstood += 1;
  } else {
    t.state.misunderstood = 0;
  }
  let finalReply = reply ?? R.notUnderstood(t.lang);
  if (reply === null && t.state.misunderstood >= 2) finalReply += "\n" + R.offerHuman(t.lang);

  return {
    reply: finalReply,
    state: t.state,
    language: t.lang,
    intent: t.state.intent ?? t.sig.intent ?? null,
    extraction: buildExtraction(t),
    actions: t.actions,
  };
}

async function route(t: Turn): Promise<string | null> {
  const s = t.sig;
  const st = t.state;

  if (s.intent === "HUMAN_HANDOFF") return handoff(t, "Customer asked for a person");

  // Staff proposed another time; customer answers.
  if (st.awaiting === "alternative" && st.alternative_request_id) {
    if (s.confirmation === "yes" || isYes(t.input.text)) {
      await t.ports.acceptAlternative(st.alternative_request_id);
      t.actions.push("alternative_accepted");
      reset(t, "submitted");
      return R.alternativeAccepted(t.lang);
    }
    if (s.confirmation === "no") {
      st.alternative_request_id = null;
      st.awaiting = null;
      return handoff(t, "Customer declined the proposed alternative time");
    }
  }

  // Pending confirmation of a summary.
  if (st.awaiting === "confirmation") {
    const switching = s.intent && !FLOW_INTENTS.includes(s.intent) && s.intent !== st.intent &&
      !(st.change && (s.intent === "CANCEL_APPOINTMENT" || s.intent === "RESCHEDULE_APPOINTMENT"));
    const edits = s.service_id || s.requested_date || s.requested_time || s.customer_name || s.phone || s.slot_choice;
    if (!switching) {
      if (edits && !st.change) {
        st.awaiting = null;
        return booking(t);
      }
      if (s.confirmation === "yes") return st.change ? submitChange(t) : submitBooking(t);
      if (s.confirmation === "no") {
        st.stage = "collecting";
        st.awaiting = null;
        if (st.change) { reset(t, "idle"); return R.whatToChange(t.lang); }
        return R.whatToChange(t.lang);
      }
      return st.change ? changeSummary(t) : summary(t);
    }
  }

  if (s.intent === "SERVICE_PRICE") return price(t);
  if (s.intent === "APPOINTMENT_STATUS") { st.intent = "APPOINTMENT_STATUS"; return lookup(t); }
  if (s.intent === "CANCEL_APPOINTMENT" || s.intent === "RESCHEDULE_APPOINTMENT") {
    if (st.intent !== s.intent) {
      st.change = null;
      st.appointment_choices = [];
      st.offered_slots = [];
    }
    st.intent = s.intent;
    return lookup(t);
  }
  if (s.intent === "GENERAL_ENQUIRY") return general(t);

  // Continuing a multi-step flow.
  if (st.awaiting === "lookup_phone" || st.awaiting === "which_appointment" ||
      (st.change && (st.awaiting === "new_time" || st.awaiting === "requested_time"))) {
    return lookup(t);
  }
  if (s.intent && FLOW_INTENTS.includes(s.intent)) {
    if (st.stage === "submitted" || st.stage === "idle") reset(t, "collecting");
    st.intent = st.intent && FLOW_INTENTS.includes(st.intent) ? st.intent : s.intent;
    if (s.intent === "CHECK_AVAILABILITY") st.intent = "CHECK_AVAILABILITY";
    return booking(t);
  }
  if (st.intent && FLOW_INTENTS.includes(st.intent) && st.stage !== "submitted") {
    const anything = s.service_id || s.requested_date || s.requested_time || s.customer_name || s.phone || s.slot_choice;
    if (anything) return booking(t);
    return reAsk(t);
  }
  if (containsAny(normalize(t.input.text), ["hi", "hello", "vanakkam", "வணக்கம்", "hai", "hey"])) {
    return R.welcome(t.salon.name, t.lang);
  }
  return null;
}

function reset(t: Turn, stage: ConversationState["stage"]) {
  const keep = { name: t.state.draft.customer_name, phone: t.state.draft.phone };
  t.state.stage = stage;
  t.state.awaiting = null;
  t.state.draft = { customer_name: keep.name, phone: keep.phone };
  t.state.offered_slots = [];
  t.state.appointment_choices = [];
  t.state.change = null;
  if (stage !== "submitted") t.state.intent = null;
}

async function handoff(t: Turn, reason: string) {
  await t.ports.requestHandoff(reason);
  t.actions.push("handoff");
  t.state.intent = "HUMAN_HANDOFF";
  t.state.awaiting = null;
  return R.handoff(t.lang);
}

// ------------------------------------------------------------------ booking flow
function applyFields(t: Turn) {
  const s = t.sig;
  const d = t.state.draft;
  if (s.slot_choice && t.state.offered_slots[s.slot_choice - 1]) {
    const slot = t.state.offered_slots[s.slot_choice - 1];
    d.starts_at = slot.starts_at;
  }
  if (s.service_id && s.service_id !== d.service_id) { d.service_id = s.service_id; d.starts_at = null; }
  if (s.requested_date && s.requested_date !== d.requested_date) { d.requested_date = s.requested_date; d.starts_at = null; }
  if (s.requested_time && s.requested_time !== d.requested_time) { d.requested_time = s.requested_time; d.starts_at = null; }
  if (s.customer_name) d.customer_name = s.customer_name;
  if (s.phone) d.phone = s.phone;
  if (s.notes) d.notes = s.notes;
  if (!d.phone && t.input.knownPhone) d.phone = t.input.knownPhone;
}

function relativeDay(t: Turn, date: string) {
  if (date === t.today) return t.lang === "ta" ? "இன்று" : "today";
  if (date === addDays(t.today, 1)) return t.lang === "ta" ? "நாளை" : "tomorrow";
  return formatDate(date, t.lang);
}

function askTimeText(t: Turn, date: string) {
  const greet = (t.input.history?.length ?? 0) === 0 && containsAny(normalize(t.input.text), ["vanakkam", "வணக்கம்", "hello", "hi"]);
  const rel = relativeDay(t, date);
  if (t.lang === "ta") return `${greet ? "வணக்கம்! கண்டிப்பாக உதவுகிறேன். " : ""}${rel} எந்த நேரத்தில் வர விரும்புகிறீர்கள்?`;
  return `${greet ? "Hello! Happy to help. " : ""}What time would you like to come ${rel === "today" || rel === "tomorrow" ? rel : "on " + rel}?`;
}

function nearest(slots: Slot[], target: number, n = 3): Slot[] {
  return [...slots]
    .sort((a, b) => Math.abs(Date.parse(a.starts_at) - target) - Math.abs(Date.parse(b.starts_at) - target))
    .slice(0, n)
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
}

async function booking(t: Turn): Promise<string> {
  const st = t.state;
  const previouslyAwaiting = st.awaiting;
  st.stage = "collecting";
  applyFields(t);
  const d = st.draft;

  if (!d.service_id) {
    st.awaiting = "service";
    // The customer named something, but nothing matched the catalogue.
    const triedService = t.sig.intent === "BOOK_APPOINTMENT" && !t.sig.requested_date && !t.sig.requested_time &&
      normalize(t.input.text).split(" ").length >= 2 && previouslyAwaiting === "service";
    return triedService ? R.unknownService(t.salon, t.lang) : R.askService(t.salon, t.lang);
  }
  const svc = t.service(d.service_id)!;
  if (!d.requested_date && !d.starts_at) {
    st.awaiting = "requested_date";
    return R.askDate(serviceName(svc, t.lang), t.lang);
  }

  if (!d.starts_at) {
    const date = d.requested_date!;
    const slots = await t.ports.getSlots(svc.id, date);
    if (slots.length === 0) {
      d.requested_date = null;
      d.requested_time = null;
      st.awaiting = "requested_date";
      st.offered_slots = [];
      return R.noSlotsThatDay(date, t.lang);
    }
    if (!d.requested_time) {
      if (st.intent === "CHECK_AVAILABILITY") {
        st.offered_slots = spread(slots, 6);
        st.stage = "offering_slots";
        st.awaiting = "requested_time";
        return R.slotsOffer(st.offered_slots, t.tz, t.lang, false);
      }
      st.awaiting = "requested_time";
      return askTimeText(t, date);
    }
    const wanted = zonedToUtc(date, d.requested_time, t.tz).getTime();
    const exact = slots.find((s) => Date.parse(s.starts_at) === wanted);
    if (!exact) {
      st.offered_slots = nearest(slots, wanted);
      st.stage = "offering_slots";
      st.awaiting = "requested_time";
      d.requested_time = null;
      return R.slotsOffer(st.offered_slots, t.tz, t.lang, true);
    }
    d.starts_at = exact.starts_at;
  }
  st.offered_slots = [];

  if (!d.customer_name && !d.phone) { st.awaiting = "customer_name"; return R.askName(t.lang); }
  if (!d.customer_name) { st.awaiting = "customer_name"; return R.askNameOnly(t.lang); }
  if (!d.phone) {
    st.awaiting = "phone";
    if (/\d{5,}/.test(t.input.text.replace(/\s/g, "")) && !t.sig.phone) return R.invalidPhone(t.lang);
    return R.askPhone(d.customer_name, t.lang);
  }
  return summary(t);
}

function spread(slots: Slot[], n: number): Slot[] {
  if (slots.length <= n) return slots;
  const step = (slots.length - 1) / (n - 1);
  return Array.from({ length: n }, (_, i) => slots[Math.round(i * step)]);
}

function summary(t: Turn): string {
  const d = t.state.draft;
  const svc = t.service(d.service_id)!;
  t.state.stage = "confirming";
  t.state.awaiting = "confirmation";
  return R.confirmSummary({
    service: serviceName(svc, t.lang),
    when: whenText(d.starts_at!, t.tz, t.lang),
    name: d.customer_name!,
    phone: d.phone!,
    price: formatMoney(effectivePrice(svc), t.salon.currency, t.lang),
  }, t.lang);
}

async function submitBooking(t: Turn): Promise<string> {
  const d = t.state.draft;
  const svc = t.service(d.service_id);
  if (!svc || !d.starts_at || !d.customer_name || !d.phone) return booking(t);
  try {
    const res = await t.ports.submitBooking({
      service_id: svc.id,
      starts_at: d.starts_at,
      customer_name: d.customer_name,
      phone_e164: d.phone,
      language: t.lang,
      notes: d.notes ?? null,
      idempotency_key: `conv:${t.input.conversationId}:${svc.id}:${d.starts_at}:${d.phone}`,
      summary: `${svc.name_en} at ${whenText(d.starts_at, t.tz, "en")} for ${d.customer_name} (${d.phone})`,
      details: { service_name: svc.name_en, language: t.lang },
    });
    t.actions.push("booking_submitted");
    t.state.last_request_id = res.request_id;
    reset(t, "submitted");
    return R.submitted(t.lang);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (/SLOT_UNAVAILABLE|TOO_SOON|TOO_FAR_AHEAD/.test(msg)) {
      t.ports.log?.("booking.slot_lost", { error: msg });
      d.starts_at = null;
      d.requested_time = null;
      t.state.stage = "collecting";
      const slots = d.requested_date ? await t.ports.getSlots(svc.id, d.requested_date) : [];
      if (slots.length) {
        t.state.offered_slots = slots.slice(0, 3);
        t.state.stage = "offering_slots";
        t.state.awaiting = "requested_time";
        return R.slotJustTaken(t.lang) + "\n" + R.slotsOffer(t.state.offered_slots, t.tz, t.lang, false);
      }
      t.state.awaiting = "requested_date";
      return R.slotJustTaken(t.lang);
    }
    throw e;
  }
}

function reAsk(t: Turn): string | null {
  switch (t.state.awaiting) {
    case "service": return R.askService(t.salon, t.lang);
    case "requested_date": return R.askDate(serviceName(t.service(t.state.draft.service_id)!, t.lang), t.lang);
    case "requested_time":
      return t.state.offered_slots.length
        ? R.slotsOffer(t.state.offered_slots, t.tz, t.lang, false)
        : askTimeText(t, t.state.draft.requested_date!);
    case "customer_name": return R.askNameOnly(t.lang);
    case "phone": return /\d{5,}/.test(t.input.text.replace(/\s/g, "")) ? R.invalidPhone(t.lang) : R.askPhone(t.state.draft.customer_name, t.lang);
    default: return null;
  }
}

// ------------------------------------------------------------------ price & general
async function price(t: Turn): Promise<string> {
  const text = normalize(t.input.text);
  if (containsAny(text, DISCOUNT_WORDS)) {
    await t.ports.requestHandoff("Customer asked for a discount or special price");
    t.actions.push("handoff");
    t.state.intent = "HUMAN_HANDOFF";
    return R.discountNeedsApproval(t.lang);
  }
  const svc = t.service(t.sig.service_id);
  if (svc) {
    t.state.draft.service_id = svc.id;
    return R.priceOne(svc, t.salon, t.lang);
  }
  return R.priceList(t.salon, t.lang);
}

const CONFIRM_CLAIM = /(\bconfirmed\b|\bis booked\b|\bbooking is done\b|உறுதி\s*செய்யப்பட்டது|உறுதிப்படுத்தப்பட்டது|புக் ஆகிவிட்டது)/i;

/** Rejects free-text answers that claim a confirmation or quote a price not in the catalogue. */
export function guardFreeText(reply: string, salon: SalonContext): boolean {
  if (!reply || reply.length > 1200) return false;
  if (CONFIRM_CLAIM.test(reply)) return false;
  const allowed = new Set(salon.services.flatMap((s) => [s.price, s.promo_price].filter((x): x is number => x != null).map((x) => Math.round(x))));
  const amounts = [...reply.matchAll(/(?:₹|rs\.?|inr|ரூ\.?)\s*([\d,]+)/gi)].map((m) => Math.round(+m[1].replace(/,/g, "")));
  return amounts.every((a) => allowed.has(a));
}

async function general(t: Turn): Promise<string | null> {
  const text = normalize(t.input.text);
  if (containsAny(text, HOURS_WORDS)) return R.hours(t.salon, t.lang);
  if (t.ports.llm?.answer) {
    try {
      const ans = await t.ports.llm.answer({ question: t.input.text, lang: t.lang, salon: t.salon, history: t.input.history ?? [] });
      if (ans && guardFreeText(ans, t.salon)) return ans;
      if (ans) t.ports.log?.("llm.answer_rejected_by_guard");
    } catch (e) {
      t.ports.log?.("llm.error", { error: String(e) });
    }
  }
  return R.hours(t.salon, t.lang);
}

// ------------------------------------------------------------------ status / cancel / reschedule
async function lookup(t: Turn): Promise<string> {
  const st = t.state;
  const phone = t.sig.phone ?? st.draft.phone ?? t.input.knownPhone ?? null;
  if (!phone) {
    st.awaiting = "lookup_phone";
    return R.askPhoneForLookup(t.lang);
  }
  st.draft.phone = phone;

  if (st.intent === "APPOINTMENT_STATUS") {
    const appts = await t.ports.findAppointments(phone);
    st.awaiting = null;
    st.intent = null;
    if (!appts.length) return R.noAppointments(t.lang);
    return appts.map((a) => R.statusLine(
      serviceName(t.service(a.service_id) ?? { name_en: "Service", name_ta: null }, t.lang),
      whenText(a.starts_at, t.tz, t.lang), a.status, t.lang)).join("\n");
  }

  // Cancel / reschedule: pick the appointment.
  if (!st.change?.appointment_id) {
    if (st.awaiting === "which_appointment" && st.appointment_choices.length) {
      const choice = t.sig.slot_choice;
      if (!choice) return R.whichAppointment(choiceLines(t), t.lang);
      const a = st.appointment_choices[choice - 1];
      st.change = { type: st.intent === "CANCEL_APPOINTMENT" ? "CANCELLATION" : "RESCHEDULE", appointment_id: a.appointment_id, customer_id: a.customer_id, service_id: a.service_id };
    } else {
      const appts = (await t.ports.findAppointments(phone)).filter((a) => ["APPROVED", "PENDING_APPROVAL"].includes(a.status));
      if (!appts.length) { st.awaiting = null; st.intent = null; return R.noAppointments(t.lang); }
      st.appointment_choices = appts.slice(0, 5);
      if (appts.length > 1) {
        st.awaiting = "which_appointment";
        return R.whichAppointment(choiceLines(t), t.lang);
      }
      const a = appts[0];
      st.change = { type: st.intent === "CANCEL_APPOINTMENT" ? "CANCELLATION" : "RESCHEDULE", appointment_id: a.appointment_id, customer_id: a.customer_id, service_id: a.service_id };
    }
  }

  const target = st.appointment_choices.find((a) => a.appointment_id === st.change!.appointment_id)!;
  if (st.change!.type === "CANCELLATION") return changeSummary(t);

  // Reschedule: the target must already be approved (a pending request can simply be re-requested).
  if (target.status !== "APPROVED") {
    st.change = { ...st.change!, type: "CANCELLATION" };
    st.intent = "CANCEL_APPOINTMENT";
    // A pending request is withdrawn and a fresh booking made at the new time.
    const msg = t.lang === "ta"
      ? "இந்த கோரிக்கை இன்னும் ஒப்புதல் பெறவில்லை. இதை திரும்பப் பெற்று புதிய நேரத்தில் கோரிக்கை அனுப்பலாம்.\n"
      : "This request hasn't been approved yet, so I'll withdraw it and we can request a new time.\n";
    return msg + changeSummary(t);
  }

  const d = st.draft;
  if (t.sig.slot_choice && st.offered_slots[t.sig.slot_choice - 1]) d.starts_at = st.offered_slots[t.sig.slot_choice - 1].starts_at;
  if (t.sig.requested_date) { d.requested_date = t.sig.requested_date; d.starts_at = null; }
  if (t.sig.requested_time) { d.requested_time = t.sig.requested_time; d.starts_at = null; }
  if (!d.starts_at) {
    if (!d.requested_date) { st.awaiting = "new_time"; return R.askNewTime(t.lang); }
    const slots = (await t.ports.getSlots(target.service_id, d.requested_date))
      .filter((s) => s.starts_at !== target.starts_at);
    if (!slots.length) { const day = d.requested_date; d.requested_date = null; st.awaiting = "new_time"; return R.noSlotsThatDay(day, t.lang); }
    if (!d.requested_time) {
      st.offered_slots = spread(slots, 6);
      st.awaiting = "requested_time";
      return R.slotsOffer(st.offered_slots, t.tz, t.lang, false);
    }
    const wanted = zonedToUtc(d.requested_date, d.requested_time, t.tz).getTime();
    const exact = slots.find((s) => Date.parse(s.starts_at) === wanted);
    if (!exact) {
      st.offered_slots = nearest(slots, wanted);
      st.awaiting = "requested_time";
      d.requested_time = null;
      return R.slotsOffer(st.offered_slots, t.tz, t.lang, true);
    }
    d.starts_at = exact.starts_at;
  }
  st.offered_slots = [];
  return changeSummary(t);
}

function choiceLines(t: Turn) {
  return t.state.appointment_choices.map((a, i) =>
    `${i + 1}. ${serviceName(t.service(a.service_id) ?? { name_en: "Service", name_ta: null }, t.lang)} — ${whenText(a.starts_at, t.tz, t.lang)}`);
}

function changeSummary(t: Turn): string {
  const st = t.state;
  const target = st.appointment_choices.find((a) => a.appointment_id === st.change?.appointment_id);
  if (!target || !st.change) { reset(t, "idle"); return R.notUnderstood(t.lang); }
  const svc = serviceName(t.service(target.service_id) ?? { name_en: "Service", name_ta: null }, t.lang);
  st.stage = "confirming";
  st.awaiting = "confirmation";
  if (st.change.type === "CANCELLATION") return R.confirmCancel(svc, whenText(target.starts_at, t.tz, t.lang), t.lang);
  return R.confirmReschedule(svc, whenText(target.starts_at, t.tz, t.lang), whenText(st.draft.starts_at!, t.tz, t.lang), t.lang);
}

async function submitChange(t: Turn): Promise<string> {
  const st = t.state;
  const c = st.change!;
  const target = st.appointment_choices.find((a) => a.appointment_id === c.appointment_id);
  if (!target) { reset(t, "idle"); return R.notUnderstood(t.lang); }
  try {
    const res = await t.ports.submitChange({
      appointment_id: target.appointment_id,
      customer_id: target.customer_id,
      type: c.type,
      requested_starts_at: c.type === "RESCHEDULE" ? st.draft.starts_at : null,
      language: t.lang,
      idempotency_key: `conv:${t.input.conversationId}:${c.type}:${target.appointment_id}:${st.draft.starts_at ?? ""}`,
      summary: c.type === "CANCELLATION"
        ? `Cancel ${whenText(target.starts_at, t.tz, "en")}`
        : `Move ${whenText(target.starts_at, t.tz, "en")} to ${whenText(st.draft.starts_at!, t.tz, "en")}`,
    });
    t.actions.push(c.type === "CANCELLATION" ? "cancellation_submitted" : "reschedule_submitted");
    if (res.request_id) st.last_request_id = res.request_id;
    const type = c.type;
    reset(t, "submitted");
    st.intent = null;
    if (res.status === "WITHDRAWN") return R.withdrawn(t.lang);
    return type === "CANCELLATION" ? R.cancelSubmitted(t.lang) : R.rescheduleSubmitted(t.lang);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (/SLOT_UNAVAILABLE|TOO_SOON/.test(msg)) {
      st.draft.starts_at = null;
      st.draft.requested_time = null;
      st.awaiting = "new_time";
      return R.slotJustTaken(t.lang);
    }
    if (/APPOINTMENT_NOT_CHANGEABLE|APPOINTMENT_IN_PAST|APPOINTMENT_NOT_FOUND/.test(msg)) {
      reset(t, "idle");
      return R.cannotChange(t.lang) + "\n" + (await handoff(t, `Change request failed: ${msg}`));
    }
    throw e;
  }
}

// ------------------------------------------------------------------ extraction record
function buildExtraction(t: Turn): Extraction {
  const d = t.state.draft;
  const svc = t.service(d.service_id ?? t.sig.service_id);
  const missing: Extraction["missing_fields"] = [];
  const intent = t.state.intent ?? t.sig.intent ?? "GENERAL_ENQUIRY";
  if (FLOW_INTENTS.includes(intent)) {
    if (!svc) missing.push("service");
    if (!d.requested_date && !d.starts_at) missing.push("requested_date");
    if (!d.requested_time && !d.starts_at) missing.push("requested_time");
    if (!d.customer_name) missing.push("customer_name");
    if (!d.phone) missing.push("phone");
  }
  return {
    intent,
    language: t.lang,
    customer_name: d.customer_name ?? t.sig.customer_name ?? "",
    phone: d.phone ?? t.sig.phone ?? "",
    service: svc?.name_en ?? "",
    requested_date: d.requested_date ?? t.sig.requested_date ?? "",
    requested_time: d.requested_time ?? t.sig.requested_time ?? "",
    notes: d.notes ?? "",
    missing_fields: missing,
    requires_human_approval: true,
  };
}

export { isNo, isYes };
