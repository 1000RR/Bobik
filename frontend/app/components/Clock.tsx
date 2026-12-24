import React, { useEffect, useState } from "react";

const Clock: React.FC = () => {
  const [now, setNow] = useState<Date>(new Date());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;

    // One timer, set again on every tick for the next full second, so the clock never drifts
    const scheduleTick = () => {
      timer = setTimeout(() => {
        setNow(new Date());
        scheduleTick();
      }, 1000 - new Date().getMilliseconds());
    };

    scheduleTick();
    return () => clearTimeout(timer);
  }, []);

  return (
    <div className="clock">
      <span className="clock-date">
        <span className="clock-day">{now.toLocaleString(navigator.language, { weekday: "short" })} </span>
        {now.toLocaleString(navigator.language, {
          month: "numeric",   // "1" … "12"
          day: "numeric"      // "1" … "31"
        })}
      </span>
      <span className="clock-separator">, </span>
      <span className="clock-time">{now.toLocaleString(navigator.language, {
        hour: "numeric",    // "00" … "23"
        minute: "2-digit",  // "00" … "59"
        second: "2-digit",  // "00" … "59"
        hour12: false,       // force 24-hour clock
        timeZoneName: "short" // "GMT", "PST", "PDT", etc.
      })}</span>
    </div>
  );
};

export default Clock;