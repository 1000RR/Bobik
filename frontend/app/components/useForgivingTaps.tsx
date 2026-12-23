"use client";
import { useEffect } from "react";

const TAP_MAX_MSEC = 200; //a longer touch that moves is a scroll
const TAP_MAX_MOVE_PX = 25; //a quick touch that moves further is a flick
const COASTING_MSEC = 100; //the page is still moving if it scrolled this recently

type Touched = {
    id: number,
    target: EventTarget,
    x: number,
    y: number,
    time: number,
    becameScroll: boolean
};

//The browser turns a touch into a scroll, without a click, as soon as the finger slips by about 10px.
//This clicks after all if that touch was very short and hardly moved. It only listens, so scrolling isn't held up.
export function useForgivingTaps() {
    useEffect(() => {
        let touched: Touched | null = null;
        let lastScrollTime = -Infinity;
        let wasTap = false; //the last touch was clicked here, so any coasting is from the slip

        const handleTouchStart = (e: TouchEvent) => {
            const isStoppingScroll = !wasTap && e.timeStamp - lastScrollTime < COASTING_MSEC;
            wasTap = false;
            if (e.touches.length !== 1 || isStoppingScroll || !e.target) {
                touched = null;
                return;
            }
            const { identifier, clientX, clientY } = e.touches[0];
            touched = { id: identifier, target: e.target, x: clientX, y: clientY, time: e.timeStamp, becameScroll: false };
        };

        //the browser sends this when it takes the touch for scrolling, and then there is never a click of its own
        const handlePointerCancel = (e: PointerEvent) => {
            if (touched && e.pointerType === "touch") {
                touched.becameScroll = true;
            }
        };

        const handleTouchEnd = (e: TouchEvent) => {
            const start = touched;
            touched = null;
            const end = [...e.changedTouches].find((touch) => touch.identifier === start?.id);
            if (!start || !end || !start.becameScroll) {
                return;
            }
            const distance = Math.hypot(end.clientX - start.x, end.clientY - start.y);
            if (e.timeStamp - start.time > TAP_MAX_MSEC || distance > TAP_MAX_MOVE_PX) {
                return;
            }
            wasTap = true;
            start.target.dispatchEvent(new MouseEvent("click", {
                bubbles: true, cancelable: true, composed: true, view: window, detail: 1, clientX: end.clientX, clientY: end.clientY
            }));
        };

        const handleTouchCancel = () => {
            touched = null;
        };

        const handleScroll = (e: Event) => {
            lastScrollTime = e.timeStamp;
        };

        const options = { passive: true, capture: true };
        window.addEventListener("touchstart", handleTouchStart, options);
        window.addEventListener("pointercancel", handlePointerCancel, options);
        window.addEventListener("touchend", handleTouchEnd, options);
        window.addEventListener("touchcancel", handleTouchCancel, options);
        window.addEventListener("scroll", handleScroll, options);
        return () => {
            window.removeEventListener("touchstart", handleTouchStart, options);
            window.removeEventListener("pointercancel", handlePointerCancel, options);
            window.removeEventListener("touchend", handleTouchEnd, options);
            window.removeEventListener("touchcancel", handleTouchCancel, options);
            window.removeEventListener("scroll", handleScroll, options);
        };
    }, []);
}
