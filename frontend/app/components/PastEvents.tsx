"use client";
import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Button from "@components/Button";
import ParseUtils from "@src/ParseUtils";
import { addLatest, atEnd, Direction, EventWindow, extend, getDrawn, hasMore, isLoaded, move } from "@src/EventWindow";
import { getWords, hasWords } from "@src/EventSearch";
import { getEvents, onEventChanges, EventChanges, EventFilter, LoggedEvent } from "@src/WebSocketService";

const LOAD_WITHIN_PX = 1000; //of either end
const AT_BOTTOM_WITHIN_PX = 30;
const STILL_AFTER_MSEC = 150; //without scrolling
const STRIPES_REPEAT_AFTER_PX = 40; //see .past-events
const MAX_RECENT = 100;
const SHOW_CLEARED_KEY = "showClearedEvents"; //remembered on each device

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

const Row = memo(function Row({ event: { id, at, text, clearedAt } }: { event: LoggedEvent }) {
    return (
        <div data-id={id} className={`past-event ${clearedAt === null ? "" : "cleared"}`}>
            <span className="past-event-time">{getReadableTime(at)}</span>
            <span>{text}</span>
        </div>
    );
});

type View = EventWindow & {
    saved: boolean,
    filter: EventFilter
};

type Place = {
    end: Direction | null, //which end to go to, null: keep what is being read in place
    scrollTop: number,
    rows: { id: string, top: number }[] //the first and last, one of them stays when the other end is dropped
};

const PastEvents: React.FC = () => {
    const [showCleared, setShowCleared] = useState(readShowCleared);
    const [searchText, setSearchText] = useState("");
    const [words, setWords] = useState<string[]>([]); //what is searched for
    const filter = useMemo<EventFilter>(() => ({
        includeCleared: showCleared, words, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
    }), [showCleared, words]);
    const [view, setView] = useState<View | null>(null); //stays on the old filter until the new events are here
    const [failed, setFailed] = useState<{ retry: () => void } | null>(null);
    const [unseenCount, setUnseenCount] = useState(0);

    const listRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const viewRef = useRef<View | null>(null);
    const isFollowingRef = useRef(true); //at the bottom, with the latest event there
    const placeRef = useRef<Place | null>(null); //for the next drawing
    const stripesTopRef = useRef(0);
    const lastScrollTopRef = useRef(0);
    const wasHiddenRef = useRef(false);
    const isLoadingRef = useRef(false);
    const isTouchedRef = useRef(false);
    const lastScrolledAtRef = useRef(0);
    const latestJumpRef = useRef(0);
    const recentRef = useRef<LoggedEvent[]>([]); //those that arrived live, in case a page was read just before
    const clearedRef = useRef<{ through: number, at: number }>({ through: 0, at: 0 });

    const show = useCallback((newView: View, end: Place["end"] = null) => {
        const list = listRef.current;
        const rows = list ? Array.from(list.querySelectorAll<HTMLElement>("[data-id]")) : [];
        placeRef.current = {
            end: end ?? placeRef.current?.end ?? (isFollowingRef.current ? "newer" : null),
            scrollTop: list?.scrollTop ?? 0,
            rows: (rows.length > 0 ? [rows[0], rows[rows.length - 1]] : []).map((row) => ({ id: row.dataset.id!, top: row.offsetTop }))
        };
        viewRef.current = newView;
        setView(newView);
    }, []);

    //a page may have been read just before the events were cleared
    const applyCleared = useCallback((events: LoggedEvent[], { includeCleared }: EventFilter) => {
        const { through, at } = clearedRef.current;
        const marked = events.map((event) => event.clearedAt === null && event.id <= through ? { ...event, clearedAt: at } : event);
        return includeCleared ? marked : marked.filter((event) => event.clearedAt === null);
    }, []);

    const getFound = useCallback((events: LoggedEvent[], { words }: EventFilter) =>
        events.filter(({ at, text, event }) => hasWords(`${getReadableTime(at)} ${text}\n${event}`, words)), []);

    //to the end of a page that reaches the latest event
    const withRecent = useCallback((events: LoggedEvent[], lastId: number, filter: EventFilter) =>
        [...events, ...getFound(recentRef.current, filter).filter((event) => event.id > lastId)], [getFound]);

    //While a flick is still coasting, Safari ignores a new scrollTop. The list would stay at the end and load page after page.
    const waitUntilStill = useCallback(async () => {
        while (listRef.current && (isTouchedRef.current || Date.now() - lastScrolledAtRef.current < STILL_AFTER_MSEC)) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }, []);

    //asks for one end of the log, and forgets what was loaded
    const jumpTo = useCallback((end: Direction, filter: EventFilter) => {
        const jump = ++latestJumpRef.current;
        getEvents(end === "older" ? { after: 0, ...filter } : filter).then(async (page) => {
            await waitUntilStill();
            if (jump !== latestJumpRef.current) return;
            const moreNewer = end === "older" && page.more;
            const events = applyCleared(moreNewer ? page.events : withRecent(page.events, page.events[page.events.length - 1]?.id ?? 0, filter), filter);
            isFollowingRef.current = end === "newer";
            if (end === "newer") setUnseenCount(0);
            setFailed(null);
            show({ ...atEnd(events, end, end === "newer" && page.more, moreNewer), saved: page.saved, filter }, end);
        }).catch(() => {
            if (jump === latestJumpRef.current) setFailed({ retry: () => jumpTo(end, filter) });
        });
    }, [applyCleared, withRecent, show, waitUntilStill]);

    //draws the next page if the end of what is drawn is near. It is asked for if it isn't in memory
    const loadNearby = useCallback(() => {
        const getNearEnd = (): Direction | null => {
            const list = listRef.current;
            const current = viewRef.current;
            if (!list || list.clientHeight === 0 || !current || current.loaded.length === 0) return null;
            if (hasMore(current, "older") && list.scrollTop < LOAD_WITHIN_PX) return "older";
            if (hasMore(current, "newer") && list.scrollHeight - list.scrollTop - list.clientHeight < LOAD_WITHIN_PX) return "newer";
            return null;
        };
        const getEdgeId = (current: View, direction: Direction) => current.loaded[direction === "older" ? current.start : current.end - 1].id;

        const direction = getNearEnd();
        const asked = viewRef.current;
        if (!direction || !asked || isLoadingRef.current) return;
        isLoadingRef.current = true;
        const edgeId = getEdgeId(asked, direction);
        const request = isLoaded(asked, direction) ? Promise.resolve(null) :
            getEvents({ [direction === "older" ? "before" : "after"]: edgeId, ...asked.filter });
        request.then(async (page) => {
            await waitUntilStill();
            isLoadingRef.current = false;
            if (page) setFailed(null);
            const now = viewRef.current;
            if (!now || getNearEnd() !== direction || now.filter !== asked.filter || getEdgeId(now, direction) !== edgeId) {
                loadNearby(); //scrolled away, jumped or cleared in the meantime
                return;
            }
            let extended: EventWindow = now;
            if (page && !isLoaded(now, direction)) {
                const events = direction === "newer" && !page.more ? withRecent(page.events, page.events[page.events.length - 1]?.id ?? edgeId, now.filter) : page.events;
                extended = extend(now, direction, applyCleared(events, now.filter), page.more);
            }
            show({ ...now, ...move(extended, direction) });
        }).catch(() => {
            isLoadingRef.current = false;
            setFailed({ retry: loadNearby });
        });
    }, [applyCleared, withRecent, show, waitUntilStill]);

    useEffect(() => {
        jumpTo("newer", filter);
        const handleChanges = (changes: EventChanges) => {
            recentRef.current = [...recentRef.current, ...changes.events].slice(-MAX_RECENT);
            if (changes.clearedThrough !== undefined && changes.clearedAt !== undefined) {
                clearedRef.current = { through: changes.clearedThrough, at: changes.clearedAt };
                jumpTo("newer", filter); //what was loaded is forgotten, even if the cleared events are shown
                return;
            }
            const current = viewRef.current;
            if (!current) return;
            const lastId = current.loaded[current.loaded.length - 1]?.id ?? 0;
            const added = applyCleared(getFound(changes.events, current.filter).filter((event) => event.id > lastId), current.filter);
            if (!isFollowingRef.current) {
                setUnseenCount((count) => count + added.length);
            }
            show({ ...current, ...addLatest(current, added, isFollowingRef.current), saved: changes.saved });
        };
        const handleConnect = () => {
            recentRef.current = []; //these are in the log by now
            jumpTo("newer", filter);
        };
        return onEventChanges(handleChanges, handleConnect);
    }, [filter, jumpTo, applyCleared, getFound, show]);

    const updateFollowing = useCallback((list: HTMLElement) => {
        lastScrollTopRef.current = list.scrollTop;
        isFollowingRef.current = !(viewRef.current && hasMore(viewRef.current, "newer")) && list.scrollHeight - list.scrollTop - list.clientHeight < AT_BOTTOM_WITHIN_PX;
        if (isFollowingRef.current) {
            setUnseenCount(0);
        }
    }, []);

    const handleScroll = useCallback(() => {
        const list = listRef.current;
        if (!list || list.clientHeight === 0) return; //an outer drawer is closed
        lastScrolledAtRef.current = Date.now();
        updateFollowing(list);
        loadNearby();
    }, [loadNearby, updateFollowing]);

    //Go to one end, or keep what is being read in place while the rows above it change.
    //Done by hand (overflow-anchor is off), as Safari doesn't do it.
    useLayoutEffect(() => {
        const list = listRef.current;
        const place = placeRef.current;
        placeRef.current = null;
        if (!list || !place || list.clientHeight === 0) return;
        let movedBy = 0;
        for (const { id, top } of place.rows) {
            const row = list.querySelector<HTMLElement>(`[data-id="${id}"]`);
            if (row) {
                movedBy = row.offsetTop - top;
                break;
            }
        }
        //each line keeps the color of its stripe
        stripesTopRef.current = (stripesTopRef.current + movedBy) % STRIPES_REPEAT_AFTER_PX;
        list.style.backgroundPositionY = `${stripesTopRef.current}px, 0px`;
        if (place.end) {
            list.scrollTop = place.end === "older" ? 0 : list.scrollHeight;
        } else if (movedBy !== 0) {
            list.scrollTop = place.scrollTop + movedBy;
        }
        updateFollowing(list);
    }, [view, updateFollowing]);

    //the end may still be near, or the rows don't fill the box and there is no scrolling that would load more
    useEffect(loadNearby, [view, loadNearby]);

    //the device was turned, or an outer drawer closed and opened again
    useEffect(() => {
        const list = listRef.current;
        if (!list) return;
        const observer = new ResizeObserver(() => {
            if (list.clientHeight === 0) {
                wasHiddenRef.current = true;
                return;
            }
            if (isFollowingRef.current) {
                list.scrollTop = list.scrollHeight;
            } else if (wasHiddenRef.current) {
                list.scrollTop = lastScrollTopRef.current;
            }
            wasHiddenRef.current = false;
            loadNearby();
        });
        observer.observe(list);
        return () => observer.disconnect();
    }, [loadNearby]);

    const goTo = async (end: Direction) => {
        const list = listRef.current;
        if (!list || !view) return;
        if (!hasMore(view, end)) {
            list.scrollTo({ top: end === "older" ? 0 : list.scrollHeight, behavior: "smooth" });
        } else if (end === "older" ? view.moreOlder : view.moreNewer) {
            jumpTo(end, filter);
        } else { //that end is in memory
            const jump = ++latestJumpRef.current;
            await waitUntilStill();
            const now = viewRef.current;
            if (jump !== latestJumpRef.current || !now) return;
            isFollowingRef.current = end === "newer";
            show({ ...now, ...atEnd(now.loaded, end, now.moreOlder, now.moreNewer) }, end);
        }
    };

    const search = (text: string) => {
        setSearchText(text);
        setWords(getWords(text));
    };

    const events = view ? getDrawn(view) : [];
    return (
        <>
            <div className="scroll-btns">
                <Button onClick={() => goTo("newer")} className="scroll-btn">Latest</Button>
                <Button onClick={() => goTo("older")} className="scroll-btn">Earliest</Button>
            </div>
            <form className="event-search" onSubmit={(e) => {e.preventDefault(); inputRef.current?.blur(); search(searchText);}}>
                <input ref={inputRef} type="text" className="event-search-text dimmable" value={searchText} onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Dec 24 front door" aria-label="Search events" maxLength={100} enterKeyHint="search"
                    autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
                <Button type="submit" className="event-search-btn">Search</Button>
                <Button type="button" className="event-search-btn" onClick={() => search("")}>Clear</Button>
                <label className="show-cleared noselect">
                    <input type="checkbox" checked={showCleared} onChange={(e) => {setShowCleared(e.target.checked); saveShowCleared(e.target.checked);}} />
                    Show cleared
                </label>
            </form>
            {failed && <button className="past-events-note" onClick={failed.retry}>Could not load events. Tap to try again</button>}
            {view && !view.saved && <div className="past-events-note">New events can&apos;t be written to storage. They&apos;ll be lost if the controller restarts</div>}
            <div className="past-events-box">
                <div ref={listRef} id="eventsContainer" className="past-events dimmable" onScroll={handleScroll}
                    onTouchStart={() => {isTouchedRef.current = true;}}
                    onTouchEnd={(e) => {isTouchedRef.current = e.touches.length > 0;}}
                    onTouchCancel={() => {isTouchedRef.current = false;}}>
                    {!view && !failed && <div className="past-event">Loading</div>}
                    {view && events.length === 0 && <div className="past-event">{view.filter.words.length > 0 ? "Nothing found" : "No events"}{view.filter.includeCleared ? "" : " since the last clearing"}</div>}
                    {events.map((event) => <Row key={event.id} event={event} />)}
                </div>
                {unseenCount > 0 && <button className="new-events-btn noselect" onClick={() => goTo("newer")}>{unseenCount} new ↓</button>}
            </div>
        </>
    );
};

export default PastEvents;
