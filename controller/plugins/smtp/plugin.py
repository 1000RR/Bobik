"""Emails logged events. Knows nothing about the alarm: standard library only.

The caller hands over every event it logs. Events matching the selected profile are
collected for a number of seconds after the first one, then sent as a single email from a
background thread, so a slow or dead mail server never blocks the caller.
"""
from email.message import EmailMessage
from email.utils import localtime
from pathlib import Path
from queue import Empty, Queue
from threading import Thread
import json
import smtplib
import ssl
import time

from . import gmail

WHEN_ARMED = "ARMED"
WHEN_DISARMED = "DISARMED"
WHEN_ANY = "ANY"

DEFAULT_BATCH_SECONDS = 5
MAX_BATCH_SECONDS = 60
NO_OVERRIDE = -1

CONNECT_TIMEOUT_SEC = 20
RETRY_DELAY_SEC = 30
MAX_ATTEMPTS = 20  # with the delay above, rides out about 10 minutes without a connection

RECIPIENT_FIELDS = ("to", "cc", "bcc")

GMAIL_CHECK_SEC = 24 * 60 * 60  # each check also keeps the token from expiring
GMAIL_FAILED_CHECK_SEC = 10 * 60


def _valid_batch_seconds(value, source):
    if type(value) in (int, float) and 0 <= value <= MAX_BATCH_SECONDS:
        return value
    print(
        f"SMTP: batchSeconds {value!r} in {source} is not within 0-{MAX_BATCH_SECONDS},"
        f" using {DEFAULT_BATCH_SECONDS}",
        flush=True,
    )
    return DEFAULT_BATCH_SECONDS


def load_batch_seconds(profiles, config_path):
    """Returns {profile name: seconds to collect events for}, logging invalid settings."""
    path = Path(config_path)
    try:
        common = json.loads(path.read_text()).get("batchSeconds", DEFAULT_BATCH_SECONDS)
    except (OSError, ValueError, AttributeError):  # reported when loading the mail settings
        common = DEFAULT_BATCH_SECONDS
    common = _valid_batch_seconds(common, path.name)

    batch_seconds = {}
    for profile in profiles:
        override = profile.get("batchSeconds", NO_OVERRIDE)
        batch_seconds[profile["name"]] = (
            common
            if override == NO_OVERRIDE
            else _valid_batch_seconds(override, f"profile {profile['name']!r}")
        )
    return batch_seconds


def load_profile_ids(profiles):
    """Returns {profile id: profile name}."""
    names = {}
    for profile in profiles:
        profile_id = profile.get("id")
        if type(profile_id) is not int or profile_id in names:
            raise ValueError(
                f'"id" of SMTP profile {profile["name"]!r} must be a unique whole number'
            )
        names[profile_id] = profile["name"]
    return names


def is_known_profile_id(profile_id, names, source):
    """names: as returned by load_profile_ids. Logs an unknown id."""
    if type(profile_id) is int and profile_id in names:
        return True
    print(
        f"SMTP: no email profile with id {profile_id!r}, set in {source}."
        f" Known ids: {list(names)}",
        flush=True,
    )
    return False


def _load_recipients(config):
    """Returns {"to": [address], "cc": [address], "bcc": [address]}, any but not all empty."""
    recipients = {}
    for field in RECIPIENT_FIELDS:
        addresses = config.get(field) or []
        if isinstance(addresses, str):
            addresses = [addresses]
        if not isinstance(addresses, list) or not all(
            isinstance(address, str) and "@" in address for address in addresses
        ):
            raise ValueError(f'"{field}" must be a list of email addresses')
        recipients[field] = addresses
    if not any(recipients.values()):
        raise ValueError('no recipients in "to", "cc" or "bcc"')
    return recipients


class SmtpNotifier:
    def __init__(self, profiles, config_path, state_path):
        """profiles: [{"id": int, "name": str, "batchSeconds": number,
                    "rules": [{"events": [str], "when": WHEN_*}]}]

        An entry in "events" matches any logged event whose text starts with it. The first
        profile is the default. The selection is kept in state_path across restarts, by name:
        an optional "formerNames": [str] keeps it when a profile has been renamed.
        """
        self._profiles = {
            profile["name"]: [
                (tuple(rule["events"]), rule["when"]) for rule in profile["rules"]
            ]
            for profile in profiles
        }
        for rules in self._profiles.values():
            for _, when in rules:
                if when not in (WHEN_ARMED, WHEN_DISARMED, WHEN_ANY):
                    raise ValueError(f"unknown \"when\" in SMTP profile: {when!r}")
        self._names_by_id = load_profile_ids(profiles)
        self._new_names = {
            former_name: profile["name"]
            for profile in profiles
            for former_name in profile.get("formerNames", [])
        }
        self._batch_seconds = load_batch_seconds(profiles, config_path)
        self._state_path = Path(state_path)
        self._queue = Queue()
        self._error = None
        self._gmail_error = None
        self._gmail_token_path = Path(config_path).with_name(gmail.TOKEN_FILE_NAME)
        self._config = self._load_config(Path(config_path))
        self._profile = self._load_selected_profile()
        if self._config:
            Thread(target=self._run, daemon=True).start()

    def log_event(self, event, armed):
        """event: {"event": str, "time": str, "trigger": str}. Returns immediately.

        Optional: "text", its line in the email, and "subject". An email has the subject of its
        first event, or of the first one with "urgent": True if there is any.
        """
        if not self._config:
            return
        state = WHEN_ARMED if armed else WHEN_DISARMED
        profile = self._profile
        for event_types, when in self._profiles[profile]:
            if when in (WHEN_ANY, state) and event["event"].startswith(event_types):
                self._queue.put((dict(event), self._batch_seconds[profile]))
                return

    def select_profile(self, name):
        """Returns False if there is no such profile."""
        if name not in self._profiles:
            return False
        self._profile = name
        try:
            self._state_path.write_text(json.dumps({"profile": name}))
        except OSError as error:
            print(f"SMTP: could not save selected profile: {error}")
        return True

    def is_known_profile_id(self, profile_id, source):
        """source: where the id was set, for the log."""
        return is_known_profile_id(profile_id, self._names_by_id, source)

    def select_profile_id(self, profile_id, source):
        """Returns False if there is no such profile."""
        return self.is_known_profile_id(profile_id, source) and self.select_profile(
            self._names_by_id[profile_id]
        )

    def status(self):
        return {
            "smtpProfile": self._profile,
            "smtpProfiles": list(self._profiles),
            "smtpBatchSeconds": self._batch_seconds[self._profile],
            "smtpError": self._error or self._gmail_error,
        }

    def _load_config(self, path):
        try:
            config = json.loads(path.read_text())
            method = config.setdefault("method", "smtp")
            if method not in ("smtp", "gmail"):
                raise ValueError('"method" must be smtp or gmail')
            for key in ("from",) if method == "gmail" else ("host", "port", "from"):
                if not config.get(key):
                    raise ValueError(f'"{key}" is missing')
            if method == "smtp":
                int(config["port"])
            config.update(_load_recipients(config))
            if config.get("security", "starttls") not in ("starttls", "ssl", "none"):
                raise ValueError('"security" must be starttls, ssl or none')
            return config
        except FileNotFoundError:
            self._error = f"{path.name} not found"
        except (OSError, ValueError, TypeError, AttributeError) as error:
            self._error = f"{path.name}: {error}"
        print(f"SMTP: email disabled - {self._error}")
        return None

    def _load_selected_profile(self):
        default = next(iter(self._profiles))
        try:
            name = json.loads(self._state_path.read_text())["profile"]
        except FileNotFoundError:
            return default
        except (OSError, ValueError, KeyError, TypeError) as error:
            print(f"SMTP: ignoring unreadable {self._state_path.name}: {error}")
            return default
        if name not in self._profiles:
            name = self._new_names.get(name, name)
        if name not in self._profiles:
            print(f"SMTP: saved profile {name!r} no longer exists, using {default!r}")
            return default
        return name

    def _check_gmail(self):
        """Returns the seconds until the next check, None if there is nothing to check."""
        if self._config["method"] != "gmail":
            return None
        try:
            gmail.get_access_token(self._gmail_token_path)
            self._gmail_error = None
            return GMAIL_CHECK_SEC
        except Exception as error:
            self._gmail_error = str(error)
            print(f"SMTP: Gmail check failed: {error}", flush=True)
            return GMAIL_FAILED_CHECK_SEC

    def _run(self):
        next_check = self._check_gmail()
        while True:
            try:
                event, batch_seconds = self._queue.get(timeout=next_check)
            except Empty:
                next_check = self._check_gmail()
                continue
            batch = [event]
            deadline = time.monotonic() + batch_seconds
            while batch_seconds and time.monotonic() < deadline:
                try:
                    event, _ = self._queue.get(
                        timeout=max(0, deadline - time.monotonic())
                    )
                    batch.append(event)
                except Empty:
                    break
            self._deliver(batch)

    def _deliver(self, batch):
        for attempt in range(1, MAX_ATTEMPTS + 1):
            try:
                self._send(batch)
                self._error = self._gmail_error = None
                print(f"SMTP: emailed {len(batch)} event(s)")
                return
            except Exception as error:
                self._error = f"Sending failed: {error}"
                print(f"SMTP: attempt {attempt}/{MAX_ATTEMPTS} failed: {error}")
                if isinstance(error, gmail.GmailRejected):
                    break
                # Repeating a rejected login only risks getting the account locked
                if (
                    isinstance(error, smtplib.SMTPAuthenticationError)
                    and error.smtp_code >= 500
                ):
                    break
            if attempt < MAX_ATTEMPTS:
                time.sleep(RETRY_DELAY_SEC)
        print(f"SMTP: giving up on {len(batch)} event(s)")

    def _send(self, batch):
        config = self._config
        main = next((event for event in batch if event.get("urgent")), batch[0])
        subject = main.get("subject") or f"BOBIK: {main['event']}"

        message = EmailMessage()
        message["Subject"] = subject + (
            f" (+{len(batch) - 1} more)" if len(batch) > 1 else ""
        )
        message["From"] = config["from"]
        for field in RECIPIENT_FIELDS:  # both ways of sending hide bcc from the others
            if config[field]:
                message[field.capitalize()] = ", ".join(config[field])
        message["Date"] = localtime()
        message.set_content(
            "\n".join(
                event.get("text")
                or f"{event['time']} | {event['event']} | {event.get('trigger', '')}"
                for event in batch
            )
            + "\n"
        )

        if config["method"] == "gmail":
            gmail.send(message, self._gmail_token_path)
        else:
            self._send_smtp(message)

    def _send_smtp(self, message):
        config = self._config
        security = config.get("security", "starttls")
        address = (config["host"], int(config["port"]))
        if security == "ssl":
            client = smtplib.SMTP_SSL(
                *address,
                timeout=CONNECT_TIMEOUT_SEC,
                context=ssl.create_default_context(),
            )
        else:
            client = smtplib.SMTP(*address, timeout=CONNECT_TIMEOUT_SEC)
        with client:
            if security == "starttls":
                client.starttls(context=ssl.create_default_context())
            if config.get("username"):
                client.login(config["username"], config.get("password", ""))
            refused = client.send_message(message)
        if refused:
            print(f"SMTP: refused recipients: {refused}")
