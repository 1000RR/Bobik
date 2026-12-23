import { useLayoutEffect, useRef } from "react";

const maxFontSizePx = 16;
const minFontSizePx = 8;
const daySpareWidthPx = 30; //the clock's width varies with the time and day
const mobileQuery = "(hover: none) and (pointer: coarse)"; //same as in globals.css

//Gives the element the largest font at which all of its children fit into it
function fitFont(element: HTMLElement) {
    for (let size = maxFontSizePx; size >= minFontSizePx; size -= 0.5) {
        element.style.fontSize = `${size}px`;
        if (element.scrollWidth <= element.clientWidth
            && [...element.children].every((child) => child.getBoundingClientRect().height <= element.clientHeight)) {
            break;
        }
    }
}

//Shows the day only if everything still fits on one line with it
function fitDay(element: HTMLElement, availableWidth: number) {
    element.toggleAttribute("data-show-day", true);
    element.style.whiteSpace = "nowrap";
    element.style.width = "max-content";
    const isFitting = element.offsetWidth + daySpareWidthPx <= availableWidth;
    element.style.whiteSpace = "";
    element.style.width = "";
    element.toggleAttribute("data-show-day", isFitting);
}

//Phones and tablets: shrinks the text of the small header to fit. Desktop: shows the day if there is room.
export function useFitHeader<T extends HTMLElement>(isSmall: boolean, text: string) {
    const ref = useRef<T>(null);

    useLayoutEffect(() => {
        const element = ref.current;
        const parent = element?.parentElement;
        if (!element || !parent) {
            return;
        }

        const observer = new ResizeObserver(() => { //also called once at the start
            element.style.fontSize = "";
            element.toggleAttribute("data-show-day", false);
            if (!window.matchMedia(mobileQuery).matches) {
                fitDay(element, parent.clientWidth);
            } else if (isSmall) {
                fitFont(element);
            }
        });
        observer.observe(parent);
        return () => observer.disconnect();
    }, [isSmall, text]);

    return ref;
}
