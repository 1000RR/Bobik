"""Keeps the past events in an SQLite file, so that they survive a restart.

add() and clear() only put work on a queue, for a thread to write: the alarm never waits for the disk.
If the file can't be written, events go to a database in memory, and into the file once that works again.
Nothing is ever deleted. Clearing only marks events.
"""
import os
import queue
import re
import sqlite3
import threading
import time
from datetime import datetime
from functools import lru_cache
from zoneinfo import ZoneInfo

FILE_NAME = "events.db"
PAGE_SIZE = 100
RETRY_FILE_EVERY_SEC = 60
MAX_BATCH = 500
SEARCH_ROWS_AT_ONCE = 2000  # new events can be written in between
MAX_SEARCH_LENGTH = 200

# how the front end shows them
READABLE_EVENTS = {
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
}
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

# at and cleared_at are seconds since 1970
SCHEMA = """
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at REAL NOT NULL,
    event TEXT NOT NULL,
    source TEXT NOT NULL,
    cleared_at REAL
);
CREATE INDEX IF NOT EXISTS uncleared_events ON events(id) WHERE cleared_at IS NULL;
"""
COLUMNS = "id, at, event, source, cleared_at"


def _connect(path):
    db = sqlite3.connect(path, check_same_thread=False, timeout=5)
    try:
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=FULL")  # an event that was written survives a power cut
        db.executescript(SCHEMA)
        return db
    except sqlite3.Error:
        db.close()
        raise


def _is_damaged(error):
    return "malformed" in str(error) or "not a database" in str(error)


@lru_cache(maxsize=1000)  # there are few different ones
def get_text(event, source):
    readable = READABLE_EVENTS.get(event) or re.sub(r"^SET PROFILE : \d+ - ", "Profile set: ", event)
    return f"{readable} {re.sub('^missing ', '', source)}"


def get_matcher(words, zone):
    """Says if an event has all the words, in any order, in what is shown or in the type that is stored.
    They match from the start of a word: "armed" doesn't find "disarmed". The 0x of an address can be left out.
    PastEvents.tsx does the same for new events, in src/EventSearch.ts."""
    patterns = [
        re.compile((r"(?:^|[\W_])(?:0x)?" if word[0].isalnum() else "") + re.escape(word))
        for word in (word.lower() for word in words)
    ]
    this_year = datetime.now(zone).year

    def matches(at, event, source):
        time = datetime.fromtimestamp(at, zone)
        year = "" if time.year == this_year else f"{time.year} "
        clock = f"{time.day:02} {time.hour:02}:{time.minute:02}:{time.second:02}"
        text = f"{year}{MONTHS[time.month - 1]} {clock} {get_text(event, source)}\n{event}".lower()
        return all(pattern.search(text) for pattern in patterns)

    return matches


class EventLog:
    """on_change, if set, is called from the writing thread with what was just written, see _describe()."""

    def __init__(self, path):
        self.on_change = None
        self._path = path
        self._db_lock = threading.Lock()  # for _db
        self._id_lock = threading.Lock()  # for _next_id, and so that ids are queued in order
        self._queue = queue.Queue()
        self._unsaved = []  # what is only in memory so far
        self._retry_file_at = 0
        try:
            self._db = self._open_file()
            self._next_id = self._db.execute("SELECT ifnull(max(id), 0) + 1 FROM events").fetchone()[0]
        except sqlite3.Error as error:
            self._next_id = int(time.time())  # higher than any id in the file, which can't be read now
            self._use_memory(error, [])
        threading.Thread(target=self._run, daemon=True, name="event log").start()

    @property
    def saved(self):
        """False while events are kept in memory only."""
        return not self._retry_file_at

    def add(self, event, source, at=None):
        at = time.time() if at is None else at
        with self._id_lock:
            self._queue.put(("add", (self._next_id, at, str(event), str(source))))
            self._next_id += 1

    def clear(self):
        """Marks all events up to now as cleared."""
        with self._id_lock:
            self._queue.put(("clear", (time.time(), self._next_id - 1)))

    def flush(self, timeout):
        """Waits until everything so far is written, but no longer than timeout seconds."""
        written = threading.Event()
        self._queue.put(("flush", written))
        return written.wait(timeout)

    def page(self, before=None, include_cleared=False, limit=PAGE_SIZE, after=None, matches=None):
        """The events next to an id, oldest first: the ones just before it, or the ones just after it.
        Without an id, the latest of all. "more" says if there are others further in that direction.
        matches, if set, says which ones to include, see get_matcher()."""
        forward = after is not None
        edge = after if forward else before
        count = SEARCH_ROWS_AT_ONCE if matches else limit + 1
        rows = []
        try:
            while True:
                read = self._read(edge, forward, include_cleared, count)
                rows += [row for row in read if matches(*row[1:4])] if matches else read
                if len(rows) > limit or len(read) < count:
                    break
                edge = read[-1][0]
        except sqlite3.Error as error:
            print(f"EVENT LOG: could not read: {error}", flush=True)
        page = rows[:limit]
        if not forward:
            page.reverse()
        return {
            "events": [self._to_dict(row) for row in page],
            "more": len(rows) > limit,
            "saved": self.saved,
        }

    def _read(self, edge, forward, include_cleared, count):
        conditions, values = [], []
        if edge is not None:
            conditions.append("id > ?" if forward else "id < ?")
            values.append(edge)
        if not include_cleared:
            conditions.append("cleared_at IS NULL")
        where = "WHERE " + " AND ".join(conditions) if conditions else ""
        with self._db_lock:
            return self._db.execute(
                f"SELECT {COLUMNS} FROM events {where} ORDER BY id {'ASC' if forward else 'DESC'} LIMIT ?",
                (*values, count),
            ).fetchall()

    def answer(self, message):
        """page() for a request from the front end:
        {before or after: an id, includeCleared, words: to search for, timeZone: the one the times are shown in}"""
        before, after, words = message.get("before"), message.get("after"), message.get("words") or []
        if any(id is not None and type(id) is not int for id in (before, after)):
            return {"error": "before and after must be ids"}
        if (
            not isinstance(words, list)
            or not all(isinstance(word, str) and word for word in words)
            or sum(map(len, words)) > MAX_SEARCH_LENGTH
        ):
            return {"error": "words must be a short list of texts"}
        matches = None
        if words:
            try:
                matches = get_matcher(words, ZoneInfo(message.get("timeZone")))
            except (KeyError, OSError, TypeError, ValueError):
                return {"error": "unknown timeZone"}
        return self.page(before, message.get("includeCleared") is True, after=after, matches=matches)

    @staticmethod
    def _to_dict(row):
        id, at, event, source, cleared_at = row
        return {
            "id": id, "at": at, "event": event, "source": source,
            "text": get_text(event, source), "clearedAt": cleared_at,
        }

    # Below: only used by the writing thread, except from __init__

    def _run(self):
        while True:
            work = []
            try:
                work = [self._queue.get(timeout=None if self.saved else RETRY_FILE_EVERY_SEC)]
                while len(work) < MAX_BATCH:
                    work.append(self._queue.get_nowait())
            except queue.Empty:
                pass
            changes = [item for item in work if item[0] != "flush"]
            was_saved = self.saved
            try:
                self._write(changes)
            except Exception as error:  # must never stop, whatever happens
                print(f"EVENT LOG: {len(changes)} changes lost: {error!r}", flush=True)
            for kind, value in work:
                if kind == "flush":
                    value.set()
            if (changes or was_saved != self.saved) and self.on_change:
                try:
                    self.on_change(self._describe(changes))
                except Exception as error:
                    print(f"EVENT LOG: could not announce changes: {error!r}", flush=True)

    def _write(self, changes):
        with self._db_lock:
            if not self.saved and time.monotonic() >= self._retry_file_at:
                self._return_to_file()
            if changes:
                try:
                    self._apply(self._db, changes)
                except sqlite3.Error as error:
                    if not self.saved:
                        raise
                    self._recover(error, changes)
                if not self.saved:
                    self._unsaved += changes

    def _describe(self, changes):
        """{events: the new ones, saved, and if cleared: clearedThrough (an id), clearedAt}"""
        message = {"events": [], "saved": self.saved}
        for kind, values in changes:
            if kind == "add":
                message["events"].append(self._to_dict((*values, None)))
            else:
                message["clearedAt"], message["clearedThrough"] = values
                for event in message["events"]:
                    event["clearedAt"] = event["clearedAt"] or values[0]
        return message

    @staticmethod
    def _apply(db, changes):
        with db:  # all or nothing
            for kind, values in changes:
                if kind == "add":
                    db.execute("INSERT INTO events (id, at, event, source) VALUES (?, ?, ?, ?)", values)
                else:
                    db.execute(
                        "UPDATE events SET cleared_at = ? WHERE cleared_at IS NULL AND id <= ?", values
                    )

    def _open_file(self):
        try:
            return _connect(self._path)
        except sqlite3.Error as error:
            if not _is_damaged(error):
                raise
            self._move_file_aside(error)
            return _connect(self._path)

    def _move_file_aside(self, error):
        aside = f"{self._path}.damaged-{int(time.time())}"
        print(f"EVENT LOG: {self._path} is damaged ({error}). Starting a new one, keeping it as {aside}", flush=True)
        for suffix in ("", "-wal", "-shm"):
            try:
                os.replace(self._path + suffix, aside + suffix)
            except FileNotFoundError:
                pass
            except OSError as move_error:
                raise sqlite3.OperationalError(f"could not move it: {move_error}") from move_error

    def _recover(self, error, changes):
        """The file could not be written."""
        try:
            latest = self._db.execute(f"SELECT {COLUMNS} FROM events ORDER BY id DESC LIMIT 500").fetchall()
        except sqlite3.Error:
            latest = []
        self._db.close()
        if _is_damaged(error):
            try:
                self._move_file_aside(error)
                self._db = _connect(self._path)
                self._apply(self._db, changes)
                return
            except sqlite3.Error as new_error:
                error = new_error
        self._use_memory(error, latest)
        self._apply(self._db, changes)

    def _use_memory(self, error, events):
        print(f"EVENT LOG: could not write {self._path}: {error}. Events are only kept in memory for now", flush=True)
        self._db = _connect(":memory:")
        with self._db:
            self._db.executemany("INSERT INTO events VALUES (?, ?, ?, ?, ?)", events)
        self._retry_file_at = time.monotonic() + RETRY_FILE_EVERY_SEC

    def _return_to_file(self):
        self._retry_file_at = time.monotonic() + RETRY_FILE_EVERY_SEC
        db = None
        try:
            db = self._open_file()
            self._apply(db, self._unsaved)
        except sqlite3.Error:
            if db:
                db.close()
            return
        self._db.close()
        self._db = db
        self._unsaved = []
        self._retry_file_at = 0
        print("EVENT LOG: writing to the file again", flush=True)
