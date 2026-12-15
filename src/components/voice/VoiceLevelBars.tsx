'use client';

import React from 'react';

interface VoiceLevelBarsProps {
  level: number;
  active?: boolean;
}

/**
 * Compact 5-bar live audio meter confirming microphone signal pickup in real time.
 */
export function VoiceLevelBars({ level, active = true }: VoiceLevelBarsProps) {
  const weights = [0.45, 0.75, 1.0, 0.8, 0.55];
  const clamped = Math.max(0, Math.min(1, level));

  return (
    <span className="inline-flex items-end gap-[2px] h-3.5 px-0.5" aria-hidden="true">
      {weights.map((w, idx) => {
        const pct = active ? Math.max(22, Math.round(clamped * w * 100)) : 22;
        const lit = active && clamped * w > 0.06;
        return (
          <span
            key={idx}
            className={`w-[2.5px] rounded-full transition-all duration-75 ${
              lit ? 'bg-red-400' : 'bg-amber-400/50'
            }`}
            style={{ height: `${pct}%` }}
          />
        );
      })}
    </span>
  );
}
