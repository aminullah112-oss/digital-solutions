import { Link } from "react-router";
import { BellRing, ClipboardCheck, Languages, MessageCircle, Mic, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";

const FEATURES = [
  { icon: Languages, title: "Tamil, Tanglish and English", body: "Customers write or speak the way they talk. Vaani replies in the same language." },
  { icon: MessageCircle, title: "Website and WhatsApp", body: "One assistant on your booking link and your WhatsApp Business number, text and voice notes." },
  { icon: ClipboardCheck, title: "Your team approves every booking", body: "Vaani collects the details and sends a request. Nothing is confirmed until a receptionist approves it." },
  { icon: BellRing, title: "Customers hear back automatically", body: "Approved, declined, another time suggested: the customer is told only after your decision is saved." },
  { icon: Mic, title: "Voice with consent", body: "Customers are told how their voice is processed before they record anything." },
  { icon: ShieldCheck, title: "Your prices, your rules", body: "Vaani quotes only your service list, never invents availability and never offers discounts." },
];

export default function LandingPage() {
  return (
    <div className="min-h-dvh bg-bg">
      <header className="mx-auto flex max-w-6xl items-center justify-between p-6">
        <span className="font-display text-2xl text-champagne">Vaani</span>
        <Button asChild variant="outline"><Link to="/login">Sign in</Link></Button>
      </header>
      <section className="mx-auto max-w-4xl px-6 py-20 text-center">
        <p className="mb-4 text-sm uppercase tracking-[0.2em] text-accent">AI receptionist for salons</p>
        <h1 className="font-display text-4xl leading-tight sm:text-6xl">Answer every booking enquiry. <span className="text-champagne">Approve the ones you want.</span></h1>
        <p lang="ta" className="mt-6 text-lg text-muted">வணக்கம்! உங்கள் சலூனுக்கு வரும் ஒவ்வொரு கேள்விக்கும் வாணி பதில் சொல்லும்.</p>
        <div className="mt-10 flex flex-wrap justify-center gap-3">
          <Button asChild size="lg"><Link to="/onboard">Set up a salon</Link></Button>
          <Button asChild size="lg" variant="outline"><Link to="/login">Staff sign in</Link></Button>
        </div>
      </section>
      <section className="mx-auto grid max-w-6xl gap-4 px-6 pb-24 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map((f) => (
          <div key={f.title} className="rounded-card border border-border bg-surface p-6">
            <f.icon className="mb-4 size-6 text-accent" />
            <h2 className="font-medium">{f.title}</h2>
            <p className="mt-2 text-sm text-muted">{f.body}</p>
          </div>
        ))}
      </section>
      <footer className="border-t border-border py-8 text-center text-xs text-muted">Bookings made through Vaani are requests until the salon approves them.</footer>
    </div>
  );
}
