"use client";
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Button from "@components/Button";
import ParseUtils from "@src/ParseUtils";
import { getEvents, onEventChanges, EventChanges, LoggedEvent } from "@src/WebSocketService";

const LOAD_OLDER_WITHIN_PX = 300; //of the top
const AT_BOTTOM_WITHIN_PX = 30;
const STILL_AFTER_MSEC = 150; //without scrolling
const MAX_WHILE_FOLLOWING = 300; //older ones are dropped from the page, as it may stay open for weeks
const KEEP_WHILE_FOLLOWING = 200;
const MAX_RECENT = 100;
const SHOW_CLEARED_KEY = "showClearedEvents"; //remembered on each device

const READABLE_EVENTS: Record<string, string> = {
    "ARMED": "Armed",
    "DISARMED": "Disarmed",
    "SENSOR TRIGGERED WITH ALARM": "ALARM, sensor triggered",
    "SENSOR TRIGGERED WITH NO ALARM": "Sensor triggered, no alarm",
    "SENSOR TRIGGER STOPPED": "Sensor trigger stopped",
    "NEW MISSING DEVICE, ALARM": "ALARM, device missing",
    "NEW MISSING DEVICE, NO ALARM": "Device missing, no alarm",
    "MISSING DEVICE IS BACK ONLINE": "Device back online",
    "NEW MEMBER": "New device",
    "FINISHED ALARM": "Alarm finished",
};

const getReadableEvent = (event: string) =>
    READABLE_EVENTS[event] ?? event.replace(/^SET PROFILE : \d+ - /, "Profile set: ");

//Dec 24 02:30:00, with the year in front if it isn't this one
const getReadableTime = (seconds: number) => {
    const date = new Date(seconds * 1000);
    const text = ParseUtils.formatDate(date).replace(/^(\w{3})\w*/, "$1");
    return date.getFullYear() === new Date().getFullYear() ? text : `${date.getFullYear()} ${text}`;
};

const readShowCleared = () => {
    try {
        return localStorage.getItem(SHOW_CLEARED_KEY) === "true";
    } catch {
        return false; //storage is blocked
    }
};

const saveShowCleared = (value: boolean) => {
    try {
        localStorage.setItem(SHOW_CLEARED_KEY, String(value));
    } catch {
        //only lasts until the drawer is closed then
    }
};

type View = {
    events: LoggedEvent[], //oldest first
    more: boolean, //there are older ones
    saved: boolean,
    includesCleared: boolean
};

const PastEvents: React.FC = () => {
    const [showCleared, setShowCleared] = useState(readShowCleared);
    const [view, setView] = useState<View | null>(null); //stays on the old choice of showCleared until the new events are here
    const [hasFailed, setHasFailed] = useState(false);
    const [unseenCount, setUnseenCount] = useState(0);

    const listRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<View | null>(null);
    const isAtBottomRef = useRef(true);
    const firstRowRef = useRef<{ id: string, top: number } | null>(null); //as last drawn
    const lastScrollTopRef = useRef(0);
    const wasHiddenRef = useRef(false);
    const isLoadingOlderRef = useRef(false);
    const isTouchedRef = useRef(false);
    const lastScrolledAtRef = useRef(0);
    const latestRequestRef = useRef(0);
    const recentRef = useRef<LoggedEvent[]>([]); //those that arrived live, in case a page was read just before
    const clearedRef = useRef<{ through: number, at: number }>({ through: 0, at: 0 });

    const show = useCallback((newView: View) => {
        viewRef.current = newView;
        setView(newView);
    }, []);

    //a page may have been read just before the events were cleared
    const applyCleared = useCallback((events: LoggedEvent[], includesCleared: boolean) => {
        const { through, at } = clearedRef.current;
        const marked = events.map((event) => event.clearedAt === null && event.id <= through ? { ...event, clearedAt: at } : event);
        return includesCleared ? marked : marked.filter((event) => event.clearedAt === null);
    }, []);

    const loadLatest = useCallback((includesCleared: boolean) => {
        const request = ++latestRequestRef.current;
        getEvents(null, includesCleared).then((page) => {
            if (request !== latestRequestRef.current) return;
            page.events.forEach(({ id, clearedAt }) => {
                if (clearedAt !== null && id > clearedRef.current.through) {
                    clearedRef.current = { through: id, at: clearedAt };
                }
            });
            const lastId = page.events[page.events.length - 1]?.id ?? 0;
            let events = [...page.events, ...recentRef.current.filter((event) => event.id > lastId)];
            let more = page.more;

            //after a reconnection: keep the older ones that were loaded, unless too much was missed to join them
            const old = viewRef.current;
            const lastKnown = old?.events[old.events.length - 1];
            if (old && lastKnown && old.includesCleared === includesCleared && events.some(({ id, at }) => id === lastKnown.id && at === lastKnown.at)) {
                const older = old.events.filter((event) => event.id < events[0].id);
                if (older.length > 0) {
                    events = [...older, ...events];
                    more = old.more;
                }
            } else {
                isAtBottomRef.current = true;
                setUnseenCount(0);
            }
            setHasFailed(false);
            show({ events: applyCleared(events, includesCleared), more, saved: page.saved, includesCleared });
        }).catch(() => {
            if (request === latestRequestRef.current) setHasFailed(true);
        });
    }, [applyCleared, show]);

    //While a flick is still coasting, Safari ignores a new scrollTop. The list would stay at the top and load page after page.
    const waitUntilStill = useCallback(async () => {
        while (listRef.current && (isTouchedRef.current || Date.now() - lastScrolledAtRef.current < STILL_AFTER_MSEC)) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }, []);

    const loadOlder = useCallback(() => {
        const current = viewRef.current;
        if (!current?.more || current.events.length === 0 || isLoadingOlderRef.current) return;
        isLoadingOlderRef.current = true;
        const oldestId = current.events[0].id;
        getEvents(oldestId, current.includesCleared).then(async (page) => {
            await waitUntilStill();
            isLoadingOlderRef.current = false;
            const now = viewRef.current;
            setHasFailed(false);
            if (now && now.includesCleared === current.includesCleared && now.events[0]?.id === oldestId) {
                show({ ...now, events: [...applyCleared(page.events, now.includesCleared), ...now.events], more: page.more });
            }
        }).catch(() => {
            isLoadingOlderRef.current = false;
            setHasFailed(true);
        });
    }, [applyCleared, show, waitUntilStill]);

    useEffect(() => {
        loadLatest(showCleared);
        const handleChanges = (changes: EventChanges) => {
            if (changes.clearedThrough !== undefined && changes.clearedAt !== undefined) {
                clearedRef.current = { through: changes.clearedThrough, at: changes.clearedAt };
            }
            recentRef.current = [...recentRef.current, ...changes.events].slice(-MAX_RECENT);

            const current = viewRef.current;
            if (!current) return;
            const lastId = current.events[current.events.length - 1]?.id ?? 0;
            const added = applyCleared(changes.events.filter((event) => event.id > lastId), current.includesCleared);
            let events = [...applyCleared(current.events, current.includesCleared), ...added];
            let more = current.more;
            if (changes.clearedThrough !== undefined && !current.includesCleared) {
                more = false; //all older ones were cleared too
                setUnseenCount(0);
            }
            if (isAtBottomRef.current) {
                if (events.length > MAX_WHILE_FOLLOWING) {
                    events = events.slice(-KEEP_WHILE_FOLLOWING);
                    more = true;
                }
            } else {
                setUnseenCount((count) => count + added.length);
            }
            show({ ...current, events, more, saved: changes.saved });
        };
        return onEventChanges(handleChanges, () => loadLatest(showCleared));
    }, [showCleared, loadLatest, applyCleared, show]);

    const handleScroll = useCallback(() => {
        const list = listRef.current;
        if (!list || list.clientHeight === 0) return; //an outer drawer is closed
        lastScrolledAtRef.current = Date.now();
        lastScrollTopRef.current = list.scrollTop;
        isAtBottomRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < AT_BOTTOM_WITHIN_PX;
        if (isAtBottomRef.current) {
            setUnseenCount(0);
        }
        if (list.scrollTop < LOAD_OLDER_WITHIN_PX) {
            loadOlder();
        }
    }, [loadOlder]);

    //Either stay at the bottom, or keep what is being read in place while the rows above it change.
    //Done by hand (overflow-anchor is off), as Safari doesn't do it.
    useLayoutEffect(() => {
        const list = listRef.current;
        if (!list || list.clientHeight === 0) return;
        const drawnBefore = firstRowRef.current;
        if (isAtBottomRef.current) {
            list.scrollTop = list.scrollHeight;
        } else if (drawnBefore) {
            const row = list.querySelector<HTMLElement>(`[data-id="${drawnBefore.id}"]`);
            if (row && row.offsetTop !== drawnBefore.top) {
                list.scrollTop += row.offsetTop - drawnBefore.top;
            }
        }
        lastScrollTopRef.current = list.scrollTop;
        const firstRow = list.querySelector<HTMLElement>("[data-id]");
        firstRowRef.current = firstRow ? { id: firstRow.dataset.id!, top: firstRow.offsetTop } : null;
    }, [view]);

    //if they don't fill the box, there is no scrolling that would load more
    useEffect(() => {
        const list = listRef.current;
        if (list && list.clientHeight > 0 && list.scrollHeight <= list.clientHeight) {
            loadOlder();
        }
    }, [view, loadOlder]);

    //the device was turned, or an outer drawer closed and opened again
    useEffect(() => {
        const list = listRef.current;
        if (!list) return;
        const observer = new ResizeObserver(() => {
            if (list.clientHeight === 0) {
                wasHiddenRef.current = true;
                return;
            }
            if (isAtBottomRef.current) {
                list.scrollTop = list.scrollHeight;
            } else if (wasHiddenRef.current) {
                list.scrollTop = lastScrollTopRef.current;
            }
            wasHiddenRef.current = false;
        });
        observer.observe(list);
        return () => observer.disconnect();
    }, []);

    const scrollTo = (top: number) => listRef.current?.scrollTo({ top, behavior: "smooth" });
    const scrollToBottom = () => scrollTo(listRef.current?.scrollHeight ?? 0);

    const events = view?.events ?? [];
    return (
        <>
            <div className="scroll-btns">
                <Button onClick={scrollToBottom} className="scroll-btn">Bottom</Button>
                <Button onClick={() => scrollTo(0)} className="scroll-btn">Top</Button>
                <label className="show-cleared noselect">
                    <input type="checkbox" checked={showCleared} onChange={(e) => {setShowCleared(e.target.checked); saveShowCleared(e.target.checked);}} />
                    Show cleared
                </label>
            </div>
            {hasFailed && <button className="past-events-note" onClick={() => view ? loadOlder() : loadLatest(showCleared)}>Could not load events. Tap to try again</button>}
            {view && !view.saved && <div className="past-events-note">New events can&apos;t be written to storage. They&apos;ll be lost if the controller restarts</div>}
            <div className="past-events-box">
                <div ref={listRef} id="eventsContainer" className="past-events dimmable" onScroll={handleScroll}
                    onTouchStart={() => {isTouchedRef.current = true;}}
                    onTouchEnd={(e) => {isTouchedRef.current = e.touches.length > 0;}}
                    onTouchCancel={() => {isTouchedRef.current = false;}}>
                    {!view && !hasFailed && <div className="past-event">Loading</div>}
                    {view && events.length === 0 && <div className="past-event">No events{view.includesCleared ? "" : " since the last clearing"}</div>}
                    {events.map(({ id, at, event, source, clearedAt }) => (
                        <div key={id} data-id={id} className={`past-event ${clearedAt === null ? "" : "cleared"}`}>
                            <span className="past-event-time">{getReadableTime(at)}</span>
                            <span className="past-event-name">{getReadableEvent(event)}</span>
                            <span>{source.replace(/^missing /, "")}</span>
                        </div>
                    ))}
                </div>
                {unseenCount > 0 && <button className="new-events-btn noselect" onClick={scrollToBottom}>{unseenCount} new ↓</button>}
            </div>
        </>
    );
};

export default PastEvents;
