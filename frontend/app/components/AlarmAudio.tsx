// AlarmAudio.tsx
import { forwardRef, useImperativeHandle, useRef } from "react";

export type AlarmAudioRef = {
  /** Call this once from a user gesture (click/tap) to satisfy autoplay rules */
  unlock: () => void;
  /** Play (retrigger-safe). Works after unlock() */
  play: () => Promise<void>;
  /** Stop and rewind */
  stop: () => void;
  /** Toggle looping */
  setLoop: (on: boolean) => void;
  /** Whether audio is unlocked */
  isUnlocked: () => boolean;
};

type AlarmAudioProps = {
  /** Optional: override with your own data: URI or regular URL */
  srcDataUri?: string;
  /** Default volume (0.0–1.0) */
  volume?: number;
  /** Start with loop on? */
  loop?: boolean;
};

/**
 * AlarmAudio
 * - Embeds an <audio> element with a default inlined beep (data: URI).
 * - Exposes unlock()/play()/stop()/setLoop() via ref.
 * - Call unlock() once from a user gesture, then play() anytime (even if tab is backgrounded on desktop).
 * - iOS Safari requires the tab in foreground to hear audio.
 */
const AlarmAudio = forwardRef<AlarmAudioRef, AlarmAudioProps>(function AlarmAudio(
  { srcDataUri, volume = 1.0, loop = false },
  ref
) {
  // A tiny 1 kHz ~200ms WAV beep (data URI). Replace if you like.
  // (If you have your own, pass it as srcDataUri.)
  const DEFAULT_BEEP =
    "data:audio/wav;base64,UklGRkQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQwAAAAAAP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AAAA"; // short beep; replace as needed

  const audioEl = useRef<HTMLAudioElement | null>(null);
  const unlocked = useRef(false); //not state, so play() works right after unlock()

  // Lazily init the audio element once
  const ensureAudio = () => {
    if (!audioEl.current) {
      const el = new Audio(srcDataUri ?? DEFAULT_BEEP);
      el.preload = "auto";
      el.loop = loop;
      el.volume = volume;
      el.addEventListener("ended", () => {
        // no-op; keep for retrigger logic if you want
      });
      audioEl.current = el;
    } else {
      audioEl.current.loop = loop;
      audioEl.current.volume = volume;
      if (srcDataUri && audioEl.current.getAttribute("src") !== srcDataUri) {
        audioEl.current.src = srcDataUri;
      }
    }
    return audioEl.current;
  };

  //loading during a tap is enough to be allowed to play later, and is silent
  function unlock() {
    ensureAudio().load();
    unlocked.current = true;
  }

  async function play() {
    if (!unlocked.current) {
      // Optional: you could throw here instead; this keeps it silent if not unlocked.
      return;
    }
    const el = ensureAudio();
    // If already playing and not looping, rewind for immediate retrigger
    if (!el.paused && !el.loop) el.currentTime = 0;
    await el.play();
  }

  function stop() {
    const el = audioEl.current;
    if (!el) return;
    el.pause();
    el.currentTime = 0;
  }

  function setLoop(on: boolean) {
    const el = ensureAudio();
    el.loop = on;
  }

  useImperativeHandle(ref, () => ({
    unlock,
    play,
    stop,
    setLoop,
    isUnlocked: () => unlocked.current
  }));

  // No visible UI—pure “audio service” component
  return null;
});

export default AlarmAudio;