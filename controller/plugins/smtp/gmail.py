"""Sends email through the Gmail API with a token that can only send. Standard library only.

Run once to create the token file, see README.md:
    python3 -m plugins.smtp.gmail path/to/client_secret_file.json
"""
from base64 import urlsafe_b64encode
from email import policy
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen
import hashlib
import json
import os
import secrets
import sys
import webbrowser

SCOPE = "https://www.googleapis.com/auth/gmail.send"  # send only, cannot read any mail
AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"

TOKEN_FILE_NAME = "gmail-token.json"
TIMEOUT_SEC = 20


class GmailRejected(Exception):
    """Google refused the token or the email, so trying again will not help."""


def _post(url, body, headers):
    try:
        with urlopen(Request(url, body, headers), timeout=TIMEOUT_SEC) as response:
            return json.loads(response.read())
    except HTTPError as error:
        try:
            details = json.loads(error.read())
            reason = details.get("error_description") or details["error"]
            if isinstance(reason, dict):
                reason = reason["message"]
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            reason = error.reason
        kind = GmailRejected if error.code in (400, 401) else OSError
        raise kind(f"Google: {reason} ({error.code})") from None


def _request_token(**fields):
    return _post(TOKEN_URL, urlencode(fields).encode(), {})


def get_access_token(token_path):
    """Using the refresh token also keeps it alive: Google drops it after 6 unused months."""
    path = Path(token_path)
    try:
        saved = json.loads(path.read_text())
        fields = {
            key: saved[key] for key in ("client_id", "client_secret", "refresh_token")
        }
    except FileNotFoundError:
        raise GmailRejected(f"{path.name} not found") from None
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise GmailRejected(f"{path.name} is unreadable: {error!r}") from None
    return _request_token(grant_type="refresh_token", **fields)["access_token"]


def send(message, token_path):
    """Recipients are taken from the To, Cc and Bcc headers. Gmail hides Bcc from the others."""
    raw = urlsafe_b64encode(message.as_bytes(policy=policy.SMTP)).decode()
    _post(
        SEND_URL,
        json.dumps({"raw": raw}).encode(),
        {
            "Authorization": f"Bearer {get_access_token(token_path)}",
            "Content-Type": "application/json",
        },
    )


def authorize(client_path, token_path):
    """Signs in through the browser on this computer and saves the token file."""
    client = json.loads(Path(client_path).read_text()).get("installed")
    if not client:
        raise SystemExit('This is not a client of type "Desktop app"')

    answer = {}
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(64)
    challenge = urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())

    class Handler(BaseHTTPRequestHandler):
        timeout = 5  # browsers also open connections that they never use

        def do_GET(self):
            query = {k: v[0] for k, v in parse_qs(urlsplit(self.path).query).items()}
            is_answer = secrets.compare_digest(query.get("state", ""), state)
            if is_answer:
                answer.update(query)
            self.send_response(200 if is_answer else 404)
            self.end_headers()
            if is_answer:
                self.wfile.write(b"Done, go back to the terminal.")

        def log_message(self, *args):  # the address holds the sign-in code
            pass

    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        redirect_uri = f"http://127.0.0.1:{server.server_port}"
        url = f"{AUTH_URL}?" + urlencode(
            {
                "client_id": client["client_id"],
                "redirect_uri": redirect_uri,
                "response_type": "code",
                "scope": SCOPE,
                "state": state,
                "code_challenge": challenge.decode().rstrip("="),
                "code_challenge_method": "S256",
                "access_type": "offline",
                "prompt": "consent select_account",
            }
        )
        print(f"Sign in with the account that SENDS the emails:\n\n{url}\n", flush=True)
        webbrowser.open(url)
        while not answer:
            server.handle_request()

    if "code" not in answer:
        raise SystemExit(f"Not authorized: {answer.get('error')}")
    token = _request_token(
        grant_type="authorization_code",
        code=answer["code"],
        code_verifier=verifier,
        redirect_uri=redirect_uri,
        client_id=client["client_id"],
        client_secret=client["client_secret"],
    )
    if token.get("scope") != SCOPE or "refresh_token" not in token:
        raise SystemExit("Google did not grant a send-only token, nothing was saved")

    path = Path(token_path)
    path.unlink(missing_ok=True)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        json.dump(
            {
                "client_id": client["client_id"],
                "client_secret": client["client_secret"],
                "refresh_token": token["refresh_token"],
            },
            file,
            indent=4,
        )
    print(f"Saved {path}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    from paths import config_path  # only here, so that sending emails depends on nothing else

    authorize(sys.argv[1], Path(config_path(TOKEN_FILE_NAME)))
