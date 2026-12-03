import { useCallback, useRef, useState } from "react";

const MAX_MS = 60_000;

/** MediaRecorder wrapper. Picks a mime type the browser supports (Safari records mp4). */
export function useRecorder() {
  const [recording, setRecording] = useState(false);
  const rec = useRef<MediaRecorder | null>(null);
  const resolveRef = useRef<((b: Blob | null) => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const start = useCallback(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((m) => MediaRecorder.isTypeSupported?.(m));
    const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    r.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      setRecording(false);
      const blob = chunks.length ? new Blob(chunks, { type: r.mimeType || "audio/webm" }) : null;
      resolveRef.current?.(blob && blob.size > 1500 ? blob : null);
    };
    rec.current = r;
    r.start();
    setRecording(true);
    timer.current = setTimeout(() => r.state === "recording" && r.stop(), MAX_MS);
  }, []);

  const stop = useCallback(() => new Promise<Blob | null>((resolve) => {
    resolveRef.current = resolve;
    if (timer.current) clearTimeout(timer.current);
    if (rec.current?.state === "recording") rec.current.stop(); else resolve(null);
  }), []);

  return { recording, start, stop, supported: typeof window !== "undefined" && "MediaRecorder" in window && !!navigator.mediaDevices };
}
