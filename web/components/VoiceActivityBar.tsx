import { useEffect, useState } from "react";

interface VoiceActivityBarProps {
  isStreaming: boolean;
  isInterrupted: boolean;
  isEscalated: boolean;
}

const BAR_COUNT = 14;
const IDLE_HEIGHTS = [6, 8, 10, 7, 11, 8, 6, 9, 10, 7, 8, 6, 9, 7];

export function VoiceActivityBar({
  isStreaming,
  isInterrupted,
  isEscalated
}: VoiceActivityBarProps) {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!isStreaming) return;
    const timer = window.setInterval(() => {
      setTick((t) => (t + 1) % 100);
    }, 110);
    return () => window.clearInterval(timer);
  }, [isStreaming]);

  return (
    <div className="voice-bars" aria-hidden="true">
      {Array.from({ length: BAR_COUNT }).map((_, i) => {
        let height = IDLE_HEIGHTS[i % IDLE_HEIGHTS.length];
        if (isStreaming) {
          height = 6 + ((i * 5 + tick * 3) % 16);
        } else if (isInterrupted) {
          height = i % 2 === 0 ? 5 : 9;
        } else if (isEscalated) {
          height = 12;
        }
        const cls = isStreaming
          ? "voice-bar speaking"
          : isInterrupted
            ? "voice-bar interrupted"
            : "voice-bar";
        return <span key={i} className={cls} style={{ height: `${height}px` }} />;
      })}
    </div>
  );
}
