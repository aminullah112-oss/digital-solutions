import * as React from "react";
import { useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { CalendarCheck, CalendarClock, CalendarX, Loader2, Mic, MicOff, RotateCcw, Send, Square, Volume2, VolumeX, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EmptyState, Skeleton } from "@/components/ui/feedback";
import { cn } from "@/lib/utils";
import type { Lang } from "@/types/db";
import { AssistantError, getPublicSalon, pollMessages, type RequestStatus, resumeConversation, sendMessage, sendVoice, startConversation } from "./api";
import { clearChat, loadChat, saveChat } from "./chat-session";
import { assistantLabel, COPY, speakingLabel } from "./copy";
import { useRecorder } from "./use-recorder";

type Msg = { id: string; from: "customer" | "assistant" | "staff"; text: string; voice?: boolean };
type Status = "idle" | "listening" | "thinking" | "speaking";

export default function AssistantPage() {
  const { slug = "" } = useParams();
  const salonQ = useQuery({ queryKey: ["public-salon", slug], queryFn: () => getPublicSalon(slug) });
  const [lang, setLang] = React.useState<Lang | null>(null);
  const [session, setSession] = React.useState<{ token: string; voice: boolean } | null>(null);
  const [messages, setMessages] = React.useState<Msg[]>([]);
  const [input, setInput] = React.useState("");
  const [status, setStatus] = React.useState<Status>("idle");
  const [error, setError] = React.useState<string | null>(null);
  const [voiceReplies, setVoiceReplies] = React.useState(true);
  const [consented, setConsented] = React.useState(false);
  const [consentOpen, setConsentOpen] = React.useState(false);
  const [requestSent, setRequestSent] = React.useState(false);
  const [requestStatus, setRequestStatus] = React.useState<RequestStatus>("PENDING_APPROVAL");
  const [humanMode, setHumanMode] = React.useState(false);
  // True while a chat saved before a reload is being fetched back; avoids flashing the language picker.
  const [resuming, setResuming] = React.useState(() => Boolean(slug && loadChat(slug)));
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  // Server-side cursor: starts at the epoch and only advances to stored message timestamps.
  const lastPoll = React.useRef(new Date(0).toISOString());
  const listRef = React.useRef<HTMLDivElement>(null);
  const recorder = useRecorder();
  const t = COPY[lang ?? "en"];

  React.useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" }); }, [messages, status]);

  async function begin(l: Lang) {
    setLang(l);
    setError(null);
    try {
      const s = await startConversation(slug, l);
      setSession({ token: s.token, voice: s.voice_available });
      setMessages([{ id: "welcome", from: "assistant", text: s.welcome }]);
      saveChat(slug, s.token, l);
    } catch {
      setError(COPY[l].error);
    }
  }

  // Pick up the chat this browser had open, so a reload doesn't lose the booking conversation.
  React.useEffect(() => {
    const saved = loadChat(slug);
    if (!saved) { setResuming(false); return; }
    let cancelled = false;
    resumeConversation(saved.token).then((r) => {
      if (cancelled) return;
      const from = { CUSTOMER: "customer", AI: "assistant", STAFF: "staff", SYSTEM: "staff" } as const;
      setMessages(r.messages.map((m) => ({ id: m.id, from: from[m.sender], text: m.content, voice: m.voice })));
      lastPoll.current = r.cursor;
      setLang(r.language);
      setHumanMode(r.mode === "HUMAN");
      if (r.request_status) { setRequestStatus(r.request_status); setRequestSent(true); }
      setSession({ token: saved.token, voice: r.voice_available });
      saveChat(slug, saved.token, r.language); // refresh the local expiry
    }).catch((e) => {
      if (cancelled) return;
      // Expired or unknown token: forget it. Network trouble: keep it for the next reload.
      if (e instanceof AssistantError && (e.status === 401 || e.status === 410)) clearChat(slug);
    }).finally(() => { if (!cancelled) setResuming(false); });
    return () => { cancelled = true; };
  }, [slug]);

  function newChat() {
    stopSpeaking();
    if (recorder.recording) void recorder.stop();
    clearChat(slug);
    setSession(null); setLang(null); setMessages([]); setError(null); setInput("");
    setRequestSent(false); setRequestStatus("PENDING_APPROVAL"); setHumanMode(false); setStatus("idle");
    lastPoll.current = new Date(0).toISOString();
  }

  // Staff replies and approval notifications arrive asynchronously.
  React.useEffect(() => {
    if (!session) return;
    const id = setInterval(async () => {
      try {
        const r = await pollMessages(session.token, lastPoll.current);
        if (r.cursor) lastPoll.current = r.cursor;
        if (r.request_status) { setRequestStatus(r.request_status); setRequestSent(true); }
        if (r.messages.length) {
          setMessages((m) => [...m, ...r.messages.filter((x) => !m.some((y) => y.id === x.id)).map((x) => ({ id: x.id, from: "staff" as const, text: x.content }))]);
        }
        setHumanMode(r.mode === "HUMAN");
      } catch { /* transient; next tick retries */ }
    }, 5000);
    return () => clearInterval(id);
  }, [session]);

  function stopSpeaking() {
    audioRef.current?.pause();
    audioRef.current = null;
    setStatus((s) => (s === "speaking" ? "idle" : s));
  }

  function handleTurn(r: { reply: string; mode: string; actions: string[]; language: Lang }) {
    setMessages((m) => [...m, { id: crypto.randomUUID(), from: "assistant", text: r.reply }]);
    if (r.actions.includes("booking_submitted")) { setRequestSent(true); setRequestStatus("PENDING_APPROVAL"); }
    if (r.mode === "HUMAN") setHumanMode(true);
    if (r.language !== lang) setLang(r.language);
  }

  function showError(e: unknown) {
    setError(e instanceof AssistantError && e.code === "CONVERSATION_LIMIT" ? t.limit : t.error);
  }

  async function submitText(e?: React.FormEvent) {
    e?.preventDefault();
    const text = input.trim();
    if (!text || !session || status === "thinking") return;
    stopSpeaking();
    setInput("");
    setError(null);
    setMessages((m) => [...m, { id: crypto.randomUUID(), from: "customer", text }]);
    setStatus("thinking");
    try {
      handleTurn(await sendMessage(session.token, text, lang!));
    } catch (err) {
      showError(err);
    } finally {
      setStatus("idle");
    }
  }

  async function toggleMic() {
    if (!session) return;
    stopSpeaking(); // interrupting the assistant is always allowed
    if (recorder.recording) {
      const blob = await recorder.stop();
      if (!blob) { setStatus("idle"); return; }
      setStatus("thinking");
      try {
        const r = await sendVoice(session.token, blob, lang!, voiceReplies);
        if (!r.transcript) { setError(t.notUnderstood); setStatus("idle"); return; }
        setMessages((m) => [...m, { id: crypto.randomUUID(), from: "customer", text: r.transcript, voice: true }]);
        handleTurn(r);
        if (r.audio && voiceReplies) {
          const audio = new Audio(`data:${r.audio_mime ?? "audio/mpeg"};base64,${r.audio}`);
          audioRef.current = audio;
          audio.onended = () => { if (audioRef.current === audio) { audioRef.current = null; setStatus("idle"); } };
          setStatus("speaking");
          await audio.play().catch(() => setStatus("idle"));
          return;
        }
      } catch (err) {
        if (err instanceof AssistantError && err.code === "VOICE_UNAVAILABLE") { setSession({ ...session, voice: false }); setError(t.voiceUnavailable); }
        else showError(err);
      }
      setStatus("idle");
      return;
    }
    if (!consented) { setConsentOpen(true); return; }
    try {
      setError(null);
      await recorder.start();
      setStatus("listening");
    } catch {
      setError(t.micDenied);
      setStatus("idle");
    }
  }

  if (salonQ.isLoading || resuming) return <div className="mx-auto max-w-2xl p-6"><Skeleton className="h-[80vh]" /></div>;
  if (salonQ.error || !salonQ.data) {
    return <div className="mx-auto max-w-lg p-6"><EmptyState title="Salon not found" body="Check the link you were given." /></div>;
  }
  const salon = salonQ.data;
  const voiceUsable = Boolean(session?.voice && recorder.supported);

  if (!lang || !session) {
    return (
      <div className="flex min-h-full items-center justify-center bg-[radial-gradient(ellipse_at_top,_color-mix(in_srgb,var(--accent)_18%,transparent),_transparent_60%)] p-6">
        <div className="w-full max-w-md text-center">
          <p className="text-xs text-champagne" data-testid="assistant-label"><span lang="ta">{assistantLabel(salon.assistant, "ta")}</span> · {assistantLabel(salon.assistant, "en")}</p>
          <h1 className="mt-3 font-display text-4xl">{salon.name}</h1>
          <p className="mt-2 text-muted">வணக்கம்! Hello! {COPY.ta.chooseLanguage} · {COPY.en.chooseLanguage}</p>
          <div className="mt-8 grid grid-cols-2 gap-3">
            <Button size="lg" className="h-16 text-lg" lang="ta" onClick={() => begin("ta")} data-testid="lang-ta" loading={lang === "ta" && !session && !error}>தமிழ்</Button>
            <Button size="lg" variant="secondary" className="h-16 text-lg" onClick={() => begin("en")} data-testid="lang-en" loading={lang === "en" && !session && !error}>English</Button>
          </div>
          {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
          <p className="mt-8 text-xs text-muted">{COPY.ta.privacy}<br />{COPY.en.privacy}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex h-full max-w-2xl flex-col" lang={lang}>
      <header className="flex items-center justify-between border-b border-border px-4 py-3">
        <div>
          <p className="font-display text-lg leading-tight">{salon.name}</p>
          <p className="text-xs text-muted">{assistantLabel(salon.assistant, lang)} · {lang === "ta" ? "தமிழ்" : "English"}</p>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" onClick={newChat} aria-label={t.newChat} title={t.newChat} data-testid="new-chat"><RotateCcw /></Button>
          <Button variant="ghost" size="sm" onClick={() => setLang(lang === "ta" ? "en" : "ta")} aria-label="Switch language">{lang === "ta" ? "EN" : "தமிழ்"}</Button>
          {voiceUsable && (
            <Button variant="ghost" size="icon" onClick={() => { setVoiceReplies((v) => !v); stopSpeaking(); }} aria-label={voiceReplies ? t.voiceOff : t.voiceOn}>
              {voiceReplies ? <Volume2 /> : <VolumeX />}
            </Button>
          )}
        </div>
      </header>

      {humanMode && (
        <div className="flex items-center gap-2 bg-champagne/10 px-4 py-2 text-sm text-champagne"><UserRound className="size-4" />{t.human}</div>
      )}

      <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-6" aria-live="polite" data-testid="chat-log">
        {messages.map((m) => (
          <div key={m.id} className={cn("flex", m.from === "customer" ? "justify-end" : "justify-start")}>
            <div className={cn("max-w-[85%] whitespace-pre-line rounded-2xl px-4 py-2.5 text-[15px]",
              m.from === "customer" ? "rounded-br-sm bg-accent text-accent-fg" :
              m.from === "staff" ? "rounded-bl-sm border border-champagne/40 bg-champagne/10" : "rounded-bl-sm bg-surface-2")}
              data-testid={`msg-${m.from}`}>
              {m.voice && <Mic className="mr-1 inline size-3 opacity-70" aria-label="voice" />}
              {m.text}
            </div>
          </div>
        ))}
        {status === "thinking" && (
          <div className="flex items-center gap-2 text-sm text-muted"><Loader2 className="size-4 animate-spin" />{t.thinking}</div>
        )}
        {requestSent && <RequestCard status={requestStatus} t={t} />}
      </div>

      {error && (
        <p role="alert" className="px-4 pb-2 text-sm text-danger">
          {error}{error === t.limit && <Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={newChat}>{t.newChat}</Button>}
        </p>
      )}

      <div className="border-t border-border p-3">
        {status === "listening" && <p className="mb-2 text-center text-sm text-accent">{t.listening}</p>}
        {status === "speaking" && (
          <div className="mb-2 flex items-center justify-center gap-3 text-sm text-champagne">
            <span className="flex h-4 items-end gap-0.5" aria-hidden>{[0, 1, 2, 3].map((i) => <span key={i} className="speaking-bar w-1 rounded bg-champagne" style={{ animationDelay: `${i * 0.12}s` }} />)}</span>
            {speakingLabel(salon.assistant, lang)}
            <Button size="sm" variant="outline" onClick={stopSpeaking}><Square />{t.stop}</Button>
          </div>
        )}
        <form onSubmit={submitText} className="flex items-end gap-2">
          {voiceUsable ? (
            <div className="relative">
              {status === "listening" && <span className="animate-ring absolute inset-0 rounded-full bg-accent" aria-hidden />}
              <Button type="button" size="icon" variant={recorder.recording ? "danger" : "secondary"} className="relative h-12 w-12 rounded-full"
                onClick={toggleMic} disabled={status === "thinking"} aria-label={recorder.recording ? t.micStop : t.micStart} aria-pressed={recorder.recording}>
                {recorder.recording ? <Square /> : <Mic />}
              </Button>
            </div>
          ) : session.voice === false ? (
            <span className="flex h-12 w-12 items-center justify-center text-muted" title={t.voiceUnavailable}><MicOff className="size-5" /></span>
          ) : null}
          <textarea value={input} onChange={(e) => setInput(e.target.value)} placeholder={t.placeholder} rows={1} maxLength={1000}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submitText(); } }}
            className="max-h-32 min-h-12 flex-1 resize-none rounded-2xl border border-border bg-surface-2 px-4 py-3 text-[15px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={t.placeholder} data-testid="chat-input" disabled={recorder.recording} />
          <Button type="submit" size="icon" className="h-12 w-12 rounded-full" disabled={!input.trim() || status === "thinking"} aria-label={t.send} data-testid="chat-send"><Send /></Button>
        </form>
      </div>

      <Dialog open={consentOpen} onOpenChange={setConsentOpen}>
        <DialogContent title={t.consentTitle}>
          <p className="text-sm text-muted">{t.consentBody}</p>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConsentOpen(false)}>{t.consentDecline}</Button>
            <Button onClick={async () => { setConsented(true); setConsentOpen(false); try { await recorder.start(); setStatus("listening"); } catch { setError(t.micDenied); } }}>{t.consentAgree}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Mirrors the request's real status from the server; it never shows "confirmed" before staff approve. */
function RequestCard({ status, t }: { status: RequestStatus; t: Record<string, string> }) {
  const view = {
    PENDING_APPROVAL: { tone: "border-warning/40 bg-warning/10", icon: <CalendarClock className="size-4 text-warning" />, text: t.requestPending },
    APPROVED: { tone: "border-success/40 bg-success/10", icon: <CalendarCheck className="size-4 text-success" />, text: t.requestApproved },
    REJECTED: { tone: "border-danger/40 bg-danger/10", icon: <CalendarX className="size-4 text-danger" />, text: t.requestRejected },
    NEEDS_INFO: { tone: "border-accent/40 bg-accent/10", icon: <CalendarClock className="size-4 text-accent" />, text: t.requestReplied },
    ALTERNATIVE_SUGGESTED: { tone: "border-accent/40 bg-accent/10", icon: <CalendarClock className="size-4 text-accent" />, text: t.requestReplied },
    EXPIRED: { tone: "border-border bg-surface", icon: <CalendarX className="size-4 text-muted" />, text: t.requestClosed },
    WITHDRAWN: { tone: "border-border bg-surface", icon: <CalendarX className="size-4 text-muted" />, text: t.requestClosed },
  }[status];
  return (
    <div className={cn("rounded-card border p-4", view.tone)} data-testid="request-card" data-status={status}>
      <p className="flex items-center gap-2 font-medium">{view.icon}{t.requestTitle}</p>
      <p className="mt-1 text-sm text-muted">{view.text}</p>
    </div>
  );
}
