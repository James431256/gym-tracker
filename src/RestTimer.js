import React, { useEffect, useRef, useState } from "react";

export const REST_OPTIONS = [60, 90, 120, 180];

// 90 -> "1:30"
export const formatClock = (seconds) => {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// How long "Rest over" stays up before the bar goes away by itself
const DONE_SHOWS_FOR = 15000;

// The rest countdown between sets. rest is { endsAt, total } with endsAt in ms, so it
// keeps time while the phone is locked or the page reloads.
export default function RestTimer({ rest, onAdjust, onSkip, onDone }) {
  const [now, setNow] = useState(() => Date.now());
  const alerted = useRef(null);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  const left = (rest.endsAt - now) / 1000;
  const done = left <= 0;

  // Buzz and beep once when the time is up
  useEffect(() => {
    if (!done || alerted.current === rest.endsAt) return;
    alerted.current = rest.endsAt;
    onDone();
  }, [done, rest.endsAt, onDone]);

  useEffect(() => {
    if (done && now - rest.endsAt > DONE_SHOWS_FOR) onSkip();
  }, [done, now, rest.endsAt, onSkip]);

  const progress = done ? 1 : 1 - left / rest.total;

  return (
    <div className="rest-bar" data-done={done} role="timer" aria-label="Rest timer">
      <div className="rest-progress" style={{ transform: `scaleX(${progress})` }} aria-hidden="true" />
      <div className="rest-main" aria-live={done ? "assertive" : "off"}>
        {done ? (
          <span className="rest-label">Rest over, start your next set</span>
        ) : (
          <>
            <span className="rest-label">Rest</span>
            <span className="rest-clock num">{formatClock(left)}</span>
          </>
        )}
      </div>
      {!done && (
        <>
          <button className="rest-btn num" onClick={() => onAdjust(-15)} aria-label="15 seconds less">
            −15
          </button>
          <button className="rest-btn num" onClick={() => onAdjust(15)} aria-label="15 seconds more">
            +15
          </button>
        </>
      )}
      <button className="rest-btn rest-skip" onClick={onSkip}>
        {done ? "OK" : "Skip"}
      </button>
    </div>
  );
}
