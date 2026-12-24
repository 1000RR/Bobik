import type { LoggedEvent } from "@src/WebSocketService";

export const PAGE_SIZE = 100; //also in controller/eventlog.py
export const MAX_ROWS = 500; //in the page at once
export const MAX_LOADED = 5000; //in memory. Events further away are asked for again

/** The part of the event log that is loaded, and the part of that which is drawn */
export type EventWindow = {
	loaded: LoggedEvent[]; //oldest first, without gaps
	start: number; //what is drawn: loaded[start] up to, not including, loaded[end]
	end: number;
	moreOlder: boolean; //than what is loaded
	moreNewer: boolean; //false: loaded ends with the latest event, and new ones are added
};

export type Direction = "older" | "newer";

export const getDrawn = ({ loaded, start, end }: EventWindow) => loaded.slice(start, end);

export const isLoaded = (window: EventWindow, direction: Direction) =>
	direction === "older" ? window.start > 0 : window.end < window.loaded.length;

export const hasMore = (window: EventWindow, direction: Direction) =>
	isLoaded(window, direction) || (direction === "older" ? window.moreOlder : window.moreNewer);

/** The end of a freshly loaded part, or of what is loaded already */
export const atEnd = (loaded: LoggedEvent[], direction: Direction, moreOlder: boolean, moreNewer: boolean): EventWindow => ({
	loaded,
	start: direction === "older" ? 0 : Math.max(0, loaded.length - PAGE_SIZE),
	end: direction === "older" ? Math.min(PAGE_SIZE, loaded.length) : loaded.length,
	moreOlder,
	moreNewer
});

/** Draws the next page of what is loaded, and drops as much from the other end of what is drawn */
export const move = (window: EventWindow, direction: Direction): EventWindow => {
	if (direction === "older") {
		const start = Math.max(0, window.start - PAGE_SIZE);
		return { ...window, start, end: Math.min(window.end, start + MAX_ROWS) };
	}
	const end = Math.min(window.loaded.length, window.end + PAGE_SIZE);
	return { ...window, start: Math.max(window.start, end - MAX_ROWS), end };
};

/** Adds a page next to what is loaded, and drops from the other end what is too much */
export const extend = (window: EventWindow, direction: Direction, events: LoggedEvent[], more: boolean): EventWindow => {
	if (direction === "older") {
		const loaded = [...events, ...window.loaded];
		return {
			loaded: loaded.slice(0, MAX_LOADED),
			start: window.start + events.length,
			end: window.end + events.length,
			moreOlder: more,
			moreNewer: window.moreNewer || loaded.length > MAX_LOADED
		};
	}
	const loaded = [...window.loaded, ...events];
	const dropped = Math.max(0, loaded.length - MAX_LOADED);
	return {
		loaded: loaded.slice(dropped),
		start: window.start - dropped,
		end: window.end - dropped,
		moreOlder: window.moreOlder || dropped > 0,
		moreNewer: more
	};
};

/** Adds events that just happened. isFollowing: the latest event is being looked at, and stays in view */
export const addLatest = (window: EventWindow, events: LoggedEvent[], isFollowing: boolean): EventWindow => {
	if (window.moreNewer || events.length === 0) return window;
	if (isFollowing) {
		const extended = extend(window, "newer", events, false);
		const end = extended.loaded.length;
		return { ...extended, start: Math.max(0, extended.start, end - MAX_ROWS), end };
	}
	const loaded = [...window.loaded, ...events];
	const end = isLoaded(window, "newer") ? window.end : Math.min(loaded.length, window.start + MAX_ROWS, MAX_LOADED);
	return { ...window, loaded: loaded.slice(0, MAX_LOADED), end, moreNewer: loaded.length > MAX_LOADED };
};
