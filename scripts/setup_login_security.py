"""Sets up the /admin sign-in for xingyu.global. The owner runs this on their own computer.

It asks for a login ID, a password, the two Google reCAPTCHA keys and the GitHub key the admin saves
articles with, makes the authenticator-app secret and shows it as a QR code, checks that the phone
really produces the right code, and only then stores the values in the Vercel project. Nothing is
written to a file. Run it again to move to a new phone or to change the login; because that replaces
a login that is in use, it first asks you to type REPLACE.

    python scripts/setup_login_security.py      (or double-click setup-login-security.cmd)

Needs: the Vercel command line, signed in; and the QR library (pip install segno).
The new settings take effect at the next deployment.
"""

import base64
import getpass
import hashlib
import hmac
import json
import re
import secrets
import shutil
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import NamedTuple

PROJECT = "shiguangxingyu"
SCOPE = "n8nteams"
SITE = "xingyu.global"
REPOSITORY = "Seanfo2332/shiguangxingyu"
STEP_SECONDS = 30
CODE_TRIES = 5
IDLE_SECONDS = 10  # how long the code page waits on a browser connection that sends nothing
DEFAULT_LOGIN_ID = "xingyu"
MIN_PASSWORD = 12
GITHUB_TRIES = 3  # a brief network failure while checking the GitHub key is tried again
GITHUB_RETRY_SECONDS = 3

Ask = Callable[[str], str]
Say = Callable[[str], None]
Save = Callable[[str, str, bool], None]


class Login(NamedTuple):
    login_id: str
    password: str


def ask_login(ask: Ask, ask_hidden: Ask, say: Say) -> Login | None:
    """The login ID and password, or None if either is unusable."""
    say(f"\nStep 1 of 4: your login for {SITE}/admin.")
    login_id = ask(f"Login ID (press Enter for {DEFAULT_LOGIN_ID}): ").strip() or DEFAULT_LOGIN_ID
    if not re.fullmatch(r"[A-Za-z0-9._-]{3,32}", login_id):
        say("A login ID is 3 to 32 letters, numbers, dots or dashes. Nothing was saved.")
        return None
    password = ask_hidden("Password (nothing shows while you type): ")
    if len(password) < MIN_PASSWORD or password != password.strip():
        say(f"A password needs at least {MIN_PASSWORD} characters, with no space at either end. Nothing was saved.")
        return None
    if ask_hidden("Type the password once more: ") != password:
        say("The two passwords did not match. Nothing was saved.")
        return None
    return Login(login_id, password)


def new_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode()


def new_session_secret() -> str:
    return secrets.token_urlsafe(48)


def code_at(secret: str, step: int) -> str:
    """The 6-digit code for one 30-second step (RFC 6238), the same as api/_lib/totp.js."""
    digest = hmac.new(base64.b32decode(secret), struct.pack(">Q", step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    number = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return f"{number % 1_000_000:06d}"


def is_current_code(secret: str, code: str, now: float) -> bool:
    step = int(now // STEP_SECONDS)
    return any(hmac.compare_digest(code_at(secret, step + drift), code) for drift in (-1, 0, 1))


def looks_like_key(key: str) -> bool:
    """Google's keys begin "6L". This catches a half-copied or wrong paste only: Google gives no way to
    test a secret key in advance, so a wrong one shows up when someone signs in."""
    return re.fullmatch(r"6L[0-9A-Za-z_-]{30,60}", key) is not None


def looks_like_github_key(key: str) -> bool:
    """A fine-grained key, the only kind that can be limited to this one website."""
    return re.fullmatch(r"github_pat_[0-9A-Za-z_]{40,200}", key) is not None


def qr_page(secret: str) -> bytes:
    import segno

    uri = f"otpauth://totp/{SITE}:admin?secret={secret}&issuer={SITE}&digits=6&period={STEP_SECONDS}"
    grouped = " ".join(secret[i : i + 4] for i in range(0, len(secret), 4))
    return (
        "<!doctype html><meta charset='utf-8'><title>Scan with your authenticator app</title>"
        "<body style='font:18px system-ui;text-align:center;padding:32px'>"
        f"<h1>Scan this for {SITE}</h1>"
        "<p>Google Authenticator or Microsoft Authenticator: tap +, then scan.</p>"
        f"{segno.make(uri, error='m').svg_inline(scale=7, border=3)}"
        f"<p>Cannot scan? Choose 'enter a key' and type:<br><code>{grouped}</code></p>"
        "<p>Then go back to the black window and type the 6-digit code.</p>"
    ).encode()


def show_in_browser(secret: str) -> Callable[[], None]:
    """Serves the QR code from memory to this computer only. Returns the function that stops it."""
    page, path = qr_page(secret), f"/{secrets.token_urlsafe(16)}"

    class Handler(BaseHTTPRequestHandler):
        timeout = IDLE_SECONDS

        def do_GET(self) -> None:
            if self.path != path:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(page)

        def log_message(self, *args: object) -> None:
            pass

    # Browsers connect early and then say nothing. One thread per connection keeps such a silent
    # connection from holding up the page, or the rest of this setup when the page is closed.
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    address = f"http://127.0.0.1:{server.server_port}{path}"
    print(f"A QR code is opening in your browser. If it does not, open: {address}")
    webbrowser.open(address)

    def stop() -> None:
        server.shutdown()
        server.server_close()

    return stop


def vercel_saver(folder: str) -> Save:
    """Links a throw-away folder to the project and returns the function that stores one value."""
    vercel = shutil.which("vercel")
    if not vercel:
        raise RuntimeError("the 'vercel' command was not found")

    def call(*args: str, value: str | None = None) -> None:
        done = subprocess.run(
            [vercel, *args, "--cwd", folder],
            input=value, capture_output=True, encoding="utf-8", errors="replace", timeout=180,
        )
        if done.returncode != 0:
            lines = (done.stderr or done.stdout).strip().splitlines() or ["unknown error"]
            raise RuntimeError(lines[-1].replace(value, "***") if value else lines[-1])

    call("link", "--yes", "--project", PROJECT, "--scope", SCOPE)

    def save(name: str, value: str, sensitive: bool) -> None:
        extra = ["--sensitive"] if sensitive else []
        call("env", "add", name, "production", "--force", *extra, value=value)

    return save


def ask_google_keys(ask: Ask, ask_hidden: Ask, say: Say) -> tuple[str, str] | None:
    say("\nStep 2 of 4: the two keys from Google reCAPTCHA. Right-click pastes.")
    site_key = ask("Site Key: ").strip()
    secret_key = ask_hidden("Secret Key (nothing shows while you paste): ").strip()
    if not (looks_like_key(site_key) and looks_like_key(secret_key)) or site_key == secret_key:
        say('Both keys are needed. Each begins with "6L", and they are different. Nothing was saved.')
        return None
    return site_key, secret_key


Send = Callable[[str, dict[str, str], bytes], int]


def tls_context() -> ssl.SSLContext:
    """Windows' own certificate list plus certifi's when installed: Windows can lack a root GitHub's certificate needs."""
    context = ssl.create_default_context()
    try:
        import certifi
    except ImportError:
        return context
    context.load_verify_locations(cafile=certifi.where())
    return context


def send_to_github(url: str, headers: dict[str, str], body: bytes) -> int:
    """Posts to GitHub and returns the number of its answer."""
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=30, context=tls_context()) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


def ask_github(key: str, send: Send, wait: Callable[[float], None]) -> int | str:
    """GitHub's answer number, or why GitHub could not be reached after GITHUB_TRIES tries."""
    headers = {
        "Authorization": f"Bearer {key}", "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "admin-setup", "Content-Type": "application/json",
    }
    reason = ""
    for attempt in range(GITHUB_TRIES):
        if attempt:
            wait(GITHUB_RETRY_SECONDS)
        try:
            return send(f"https://api.github.com/repos/{REPOSITORY}/git/blobs", headers, b'{"content":"key check","encoding":"utf-8"}')
        except OSError as error:
            reason = str(getattr(error, "reason", None) or error).replace(key, "[key]")
    return reason


def github_key_problem(key: str, send: Send = send_to_github, wait: Callable[[float], None] = time.sleep) -> str | None:
    """Why this key could not save articles, or None if it can. Writes one unused scrap of data to find out."""
    status = ask_github(key, send, wait)
    if isinstance(status, str):
        return f"Could not reach GitHub ({status}). Check the internet connection and run this again."
    if status == 201:
        return None
    if status == 401:
        return "GitHub says that key is wrong or has expired."
    if status in (403, 404):
        return (f"That key cannot save to {REPOSITORY}. In the key's settings choose that repository "
                'and set "Contents" to "Read and write".')
    return f"GitHub answered {status} when checking the key."


def ask_github_key(ask_hidden: Ask, say: Say, check: Callable[[str], str | None]) -> str | None:
    say(f"\nStep 3 of 4: the GitHub key, so the admin can save articles to {REPOSITORY}.")
    key = ask_hidden("GitHub key (nothing shows while you paste): ").strip()
    if not looks_like_github_key(key):
        say('That is not a fine-grained GitHub key. It begins with "github_pat_". Nothing was saved.')
        return None
    say("Checking the key with GitHub...")
    problem = check(key)
    if problem:
        say(f"{problem} Nothing was saved.")
        return None
    return key


def phone_confirmed(secret: str, ask: Ask, say: Say, show_qr: Callable[[str], Callable[[], None]],
                    clock: Callable[[], float]) -> bool:
    say("\nStep 4 of 4: your authenticator app.")
    stop_showing = show_qr(secret)
    try:
        for attempt in range(CODE_TRIES):
            if is_current_code(secret, ask("6-digit code from the app: ").replace(" ", ""), clock()):
                return True
            if attempt < CODE_TRIES - 1:
                say("That is not the right code. Wait for the next one and try again.")
    finally:
        stop_showing()
    say("The code never matched. Check the phone's clock is automatic. Nothing was saved.")
    return False


Read = Callable[[], str]


def read_vercel_settings() -> str:
    """The project's list of settings as Vercel gives it. Saved secrets cannot be read back."""
    vercel = shutil.which("vercel")
    if not vercel:
        raise RuntimeError("the 'vercel' command was not found")
    done = subprocess.run(
        [vercel, "api", f"/v9/projects/{PROJECT}/env", "--scope", SCOPE],
        capture_output=True, encoding="utf-8", errors="replace", timeout=180,
    )
    if done.returncode != 0:
        raise RuntimeError("Vercel would not list this website's settings")
    return done.stdout


def has_saved_login(read: Read = read_vercel_settings) -> bool:
    """Whether the live website already has an admin password saved. Raises if that cannot be told."""
    text = read()
    try:
        entries = json.JSONDecoder().raw_decode(text, text.index("{"))[0]["envs"]
        return any(entry["key"] == "ADMIN_PASSWORD" and "production" in entry["target"] for entry in entries)
    except (ValueError, KeyError, TypeError) as error:
        raise RuntimeError("Vercel's list of settings could not be read") from error


def may_go_on(ask: Ask, say: Say, already_set_up: Callable[[], bool]) -> bool:
    """Names the website first. An existing login is only replaced if the owner types the word."""
    say(f"\n=== THIS WINDOW SETS UP {SITE} and no other website ===")
    try:
        replacing = already_set_up()
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as error:
        say(f"Could not check this website on Vercel: {error}\nNothing was changed.")
        return False
    if not replacing:
        return True
    say(f"\nSTOP: {SITE} ALREADY has a login. Going on replaces its password and authenticator.")
    answer = ask(f"Type REPLACE to replace the login of {SITE}, or press Enter to stop: ")
    if answer.strip().upper() == "REPLACE":
        return True
    say("Stopped. Nothing was changed.")
    return False


def run(
    *,
    ask: Ask,
    ask_hidden: Ask,
    say: Say,
    show_qr: Callable[[str], Callable[[], None]],
    save: Save,
    make_secret: Callable[[], str],
    make_session_secret: Callable[[], str],
    clock: Callable[[], float],
    check_github: Callable[[str], str | None],
    already_set_up: Callable[[], bool],
) -> int:
    if not may_go_on(ask, say, already_set_up):
        return 1
    login = ask_login(ask, ask_hidden, say)
    google = ask_google_keys(ask, ask_hidden, say) if login else None
    github_key = ask_github_key(ask_hidden, say, check_github) if google else None
    if not (login and google and github_key):
        return 1
    secret = make_secret()
    if not phone_confirmed(secret, ask, say, show_qr, clock):
        return 1

    site_key, secret_key = google
    settings = (
        ("ADMIN_USERNAME", login.login_id, False),
        ("ADMIN_PASSWORD", login.password, True),
        ("SESSION_SECRET", make_session_secret(), True),
        ("RECAPTCHA_SITE_KEY", site_key, False),
        ("RECAPTCHA_SECRET_KEY", secret_key, True),
        ("ADMIN_TOTP_SECRET", secret, True),
        ("GITHUB_TOKEN", github_key, True),
    )
    say("\nSaving to Vercel...")
    try:
        for name, value, sensitive in settings:
            save(name, value, sensitive)
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as error:
        say(f"Could not save to Vercel: {error}\nRun this again before anything else is changed.")
        return 1
    say(f"Saved for {SITE}. Your login ID is: {login.login_id}")
    say("Now tell Claude: done. The new admin starts after the next deployment.")
    return 0


def main() -> int:
    try:
        import segno  # noqa: F401  (fail before asking anything)
    except ImportError:
        print("One thing is missing. Run:  python -m pip install segno")
        return 1
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
        try:
            print("Connecting to Vercel...")
            save = vercel_saver(folder)
        except (RuntimeError, OSError, subprocess.TimeoutExpired) as error:
            print(f"Could not connect to Vercel: {error}\nSign in with:  vercel login")
            return 1
        return run(
            ask=input, ask_hidden=getpass.getpass, say=print,
            show_qr=show_in_browser, save=save, make_secret=new_secret,
            make_session_secret=new_session_secret, clock=time.time, check_github=github_key_problem,
            already_set_up=has_saved_login,
        )


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (KeyboardInterrupt, EOFError):
        print("\nStopped.")
        sys.exit(1)
