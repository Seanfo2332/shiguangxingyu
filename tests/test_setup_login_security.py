"""python -m pytest tests/test_setup_login_security.py"""

import base64
import json
import socket
import sys
import threading
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import setup_login_security as setup  # noqa: E402

RFC_SECRET = base64.b32encode(b"12345678901234567890").decode()
SITE_KEY = "6L" + "s" * 38
SECRET_KEY = "6L" + "k" * 38
PASSWORD = "a-new-long-password"
GITHUB_KEY = "github_pat_" + "g" * 60
SESSION_SECRET = "session-secret-made-by-the-tool-0123456789"
SECRETS = (PASSWORD, SECRET_KEY, GITHUB_KEY, RFC_SECRET, SESSION_SECRET)


@pytest.mark.parametrize(
    ("seconds", "code"),
    [(59, "287082"), (1111111109, "081804"), (1234567890, "005924"), (2000000000, "279037")],
)
def test_codes_match_the_published_standard(seconds: int, code: str) -> None:
    assert setup.code_at(RFC_SECRET, seconds // 30) == code


def test_a_code_one_step_early_or_late_is_accepted_and_older_ones_are_not() -> None:
    now = 1234567890.0
    step = int(now // 30)
    for offset in (-1, 0, 1):
        assert setup.is_current_code(RFC_SECRET, setup.code_at(RFC_SECRET, step + offset), now)
    assert not setup.is_current_code(RFC_SECRET, setup.code_at(RFC_SECRET, step - 5), now)
    assert not setup.is_current_code(RFC_SECRET, "", now)


def test_a_new_secret_is_long_random_and_readable_by_apps() -> None:
    first, second = setup.new_secret(), setup.new_secret()
    assert first != second
    assert len(base64.b32decode(first)) == 20


@pytest.mark.parametrize(
    ("key", "looks_right"),
    [
        ("6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI", True),
        (SECRET_KEY, True),
        ("", False),
        ("6Lshort", False),
        ("my-password-pasted-by-mistake-0123456789", False),
        (SECRET_KEY + " extra", False),
    ],
)
def test_a_half_copied_or_wrong_paste_is_noticed(key: str, looks_right: bool) -> None:
    assert setup.looks_like_key(key) is looks_right


@pytest.mark.parametrize(
    ("key", "looks_right"),
    [
        (GITHUB_KEY, True),
        ("", False),
        ("github_pat_short", False),
        ("ghp_" + "a" * 36, False),
        (SECRET_KEY, False),
        (GITHUB_KEY + " extra", False),
    ],
)
def test_only_a_fine_grained_github_key_is_accepted(key: str, looks_right: bool) -> None:
    assert setup.looks_like_github_key(key) is looks_right


def run(
    visible: list[str], hidden: list[str], save: setup.Save | None = None,
    check_github: Callable[[str], str | None] = lambda _key: None,
    already_set_up: Callable[[], bool] = lambda: False,
) -> tuple[int, list[tuple[str, str, bool]], list[str]]:
    saved: list[tuple[str, str, bool]] = []
    said: list[str] = []
    typed, typed_hidden = iter(visible), iter(hidden)
    result = setup.run(
        ask=lambda _prompt: next(typed),
        ask_hidden=lambda _prompt: next(typed_hidden),
        say=said.append,
        show_qr=lambda _secret: (lambda: None),
        save=save or (lambda name, value, sensitive: saved.append((name, value, sensitive))),
        make_secret=lambda: RFC_SECRET,
        make_session_secret=lambda: SESSION_SECRET,
        clock=lambda: 59.0,
        check_github=check_github,
        already_set_up=already_set_up,
    )
    return result, saved, said


GOOD_HIDDEN = [PASSWORD, PASSWORD, SECRET_KEY, GITHUB_KEY]


def test_every_setting_is_stored_once_the_phone_shows_the_right_code() -> None:
    result, saved, said = run(visible=["", SITE_KEY, "000000", "287082"], hidden=GOOD_HIDDEN)
    assert result == 0
    assert saved == [
        ("ADMIN_USERNAME", setup.DEFAULT_LOGIN_ID, False),
        ("ADMIN_PASSWORD", PASSWORD, True),
        ("SESSION_SECRET", SESSION_SECRET, True),
        ("RECAPTCHA_SITE_KEY", SITE_KEY, False),
        ("RECAPTCHA_SECRET_KEY", SECRET_KEY, True),
        ("ADMIN_TOTP_SECRET", RFC_SECRET, True),
        ("GITHUB_TOKEN", GITHUB_KEY, True),
    ]
    assert not any(secret in line for line in said for secret in SECRETS)


def test_a_chosen_login_id_is_stored() -> None:
    result, saved, _ = run(visible=["My.Admin", SITE_KEY, "287082"], hidden=GOOD_HIDDEN)
    assert result == 0
    assert saved[0] == ("ADMIN_USERNAME", "My.Admin", False)


def test_nothing_is_stored_if_the_phone_never_shows_the_right_code() -> None:
    result, saved, _ = run(visible=["", SITE_KEY] + ["000000"] * setup.CODE_TRIES, hidden=GOOD_HIDDEN)
    assert result == 1
    assert saved == []


@pytest.mark.parametrize(
    ("login_id", "passwords"),
    [
        ("ab", []),
        ("has space", []),
        ("", [""]),
        ("", ["short"]),
        ("", [" starts-with-a-space"]),
        ("", [PASSWORD, "typed-differently"]),
    ],
)
def test_nothing_is_stored_if_the_login_is_not_usable(login_id: str, passwords: list[str]) -> None:
    result, saved, _ = run(visible=[login_id], hidden=passwords)
    assert result == 1
    assert saved == []


@pytest.mark.parametrize(
    ("site_key", "secret_key"),
    [("", SECRET_KEY), (SITE_KEY, ""), (SITE_KEY, SITE_KEY), (SITE_KEY, "wrong"), ("wrong", SECRET_KEY)],
)
def test_nothing_is_stored_if_a_google_key_is_missing_or_badly_pasted(site_key: str, secret_key: str) -> None:
    result, saved, _ = run(visible=["", site_key], hidden=[PASSWORD, PASSWORD, secret_key])
    assert result == 1
    assert saved == []


def test_nothing_is_stored_if_the_github_key_is_wrong() -> None:
    result, saved, _ = run(visible=["", SITE_KEY], hidden=[PASSWORD, PASSWORD, SECRET_KEY, "not-a-key"])
    assert result == 1
    assert saved == []


def test_a_failed_save_says_so_without_showing_any_secret() -> None:
    def refuse(_name: str, _value: str, _sensitive: bool) -> None:
        raise RuntimeError("not allowed")

    result, _, said = run(visible=["", SITE_KEY, "287082"], hidden=GOOD_HIDDEN, save=refuse)
    assert result == 1
    assert any("Could not save" in line for line in said)
    assert not any(secret in line for line in said for secret in SECRETS)


def test_the_qr_page_holds_a_picture_and_the_typed_key() -> None:
    pytest.importorskip("segno")
    page = setup.qr_page(RFC_SECRET).decode()
    assert "<svg" in page
    assert "GEZD GNBV" in page


def test_nothing_is_stored_if_github_says_the_key_cannot_save() -> None:
    result, saved, said = run(
        visible=["", SITE_KEY], hidden=GOOD_HIDDEN, check_github=lambda _key: "the key cannot save to the repository",
    )
    assert result == 1
    assert saved == []
    assert any("cannot save" in line for line in said)
    assert not any(secret in line for line in said for secret in SECRETS)


def test_the_key_is_checked_by_writing_to_this_repository_only() -> None:
    sent: list[tuple[str, dict[str, str]]] = []

    def send(url: str, headers: dict[str, str], _body: bytes) -> int:
        sent.append((url, headers))
        return 201

    assert setup.github_key_problem(GITHUB_KEY, send) is None
    assert [url for url, _ in sent] == [f"https://api.github.com/repos/{setup.REPOSITORY}/git/blobs"]
    assert sent[0][1]["Authorization"] == f"Bearer {GITHUB_KEY}"


@pytest.mark.parametrize(("status", "words"), [(401, "wrong or has expired"), (403, "Read and write"), (404, "Read and write"), (500, "500")])
def test_a_key_github_refuses_is_explained(status: int, words: str) -> None:
    problem = setup.github_key_problem(GITHUB_KEY, lambda _url, _headers, _body: status)
    assert problem is not None and words in problem
    assert GITHUB_KEY not in problem


def test_github_is_checked_with_certificate_checks_on_and_the_certifi_list(monkeypatch: pytest.MonkeyPatch) -> None:
    used: list[object] = []

    class Answer:
        status = 201

        def __enter__(self) -> "Answer":
            return self

        def __exit__(self, *_: object) -> None:
            return None

    def fake_urlopen(_request: object, timeout: float, context: object) -> Answer:
        used.append(context)
        return Answer()

    monkeypatch.setattr(setup.urllib.request, "urlopen", fake_urlopen)
    assert setup.send_to_github("https://api.github.com/x", {}, b"{}") == 201
    context = used[0]
    assert isinstance(context, setup.ssl.SSLContext)
    assert context.verify_mode == setup.ssl.CERT_REQUIRED and context.check_hostname
    certifi = pytest.importorskip("certifi")
    known = {cert["serialNumber"] for cert in context.get_ca_certs()}
    certifi_roots = setup.ssl.create_default_context(cafile=certifi.where()).get_ca_certs()
    assert all(cert["serialNumber"] in known for cert in certifi_roots)


def test_a_brief_network_failure_is_tried_again() -> None:
    answers: list[int | OSError] = [OSError("connection reset"), 201]
    waits: list[float] = []

    def send(_url: str, _headers: dict[str, str], _body: bytes) -> int:
        answer = answers.pop(0)
        if isinstance(answer, OSError):
            raise answer
        return answer

    assert setup.github_key_problem(GITHUB_KEY, send, wait=waits.append) is None
    assert answers == [] and len(waits) == 1


def test_no_connection_to_github_is_explained_with_the_reason() -> None:
    tries: list[str] = []

    def send(url: str, _headers: dict[str, str], _body: bytes) -> int:
        tries.append(url)
        raise urllib.error.URLError(f"timed out for {GITHUB_KEY}")

    problem = setup.github_key_problem(GITHUB_KEY, send, wait=lambda _seconds: None)
    assert problem is not None and "reach GitHub" in problem and "timed out" in problem
    assert GITHUB_KEY not in problem
    assert len(tries) == setup.GITHUB_TRIES


def test_it_is_aimed_at_this_website_only() -> None:
    assert setup.REPOSITORY == "Seanfo2332/shiguangxingyu"
    assert (setup.PROJECT, setup.SITE, setup.DEFAULT_LOGIN_ID) == ("shiguangxingyu", "xingyu.global", "xingyu")


def test_the_website_is_named_before_anything_else() -> None:
    _, _, said = run(visible=["", SITE_KEY, "287082"], hidden=GOOD_HIDDEN)
    assert f"THIS WINDOW SETS UP {setup.SITE}" in said[0]


@pytest.mark.parametrize("answer", ["", "yes", "y", "replace it"])
def test_an_existing_login_is_kept_unless_the_word_is_typed(answer: str) -> None:
    result, saved, said = run(visible=[answer], hidden=[], already_set_up=lambda: True)
    assert (result, saved) == (1, [])
    assert any("ALREADY has a login" in line and setup.SITE in line for line in said)


def test_typing_replace_replaces_the_existing_login() -> None:
    result, saved, _ = run(
        visible=[" replace ", "", SITE_KEY, "287082"], hidden=GOOD_HIDDEN, already_set_up=lambda: True,
    )
    assert result == 0
    assert len(saved) == 7


def test_nothing_is_asked_if_vercel_cannot_say_whether_there_is_a_login() -> None:
    def cannot_tell() -> bool:
        raise RuntimeError("offline")

    result, saved, said = run(visible=[], hidden=[], already_set_up=cannot_tell)
    assert (result, saved) == (1, [])
    assert any("offline" in line for line in said)


@pytest.mark.parametrize(
    ("settings", "expected"),
    [
        ([], False),
        ([("SOMETHING_ELSE", ["production"])], False),
        ([("ADMIN_PASSWORD", ["preview"])], False),
        ([("ADMIN_PASSWORD", ["production"])], True),
    ],
)
def test_a_login_is_recognised_by_its_saved_password(settings: list[tuple[str, list[str]]], expected: bool) -> None:
    listing = json.dumps({"envs": [{"key": key, "target": target} for key, target in settings]})
    reply = f"A line the command prints first. {listing}"
    assert setup.has_saved_login(lambda: reply) is expected


@pytest.mark.parametrize("reply", ["", "Error: not found", "{}", '{"envs": null}'])
def test_an_unreadable_answer_is_not_taken_to_mean_no_login(reply: str) -> None:
    with pytest.raises(RuntimeError):
        setup.has_saved_login(lambda: reply)


def open_qr_page(monkeypatch: pytest.MonkeyPatch) -> tuple[str, Callable[[], None]]:
    opened: list[str] = []
    monkeypatch.setattr(setup.webbrowser, "open", opened.append)
    stop = setup.show_in_browser(RFC_SECRET)
    return opened[0], stop


def idle_connection(address: str) -> socket.socket:
    """What a browser does when it connects early and then sends nothing."""
    port = int(address.split(":")[2].split("/")[0])
    return socket.create_connection(("127.0.0.1", port), timeout=5)


def test_a_silent_browser_connection_does_not_hold_the_window_up(monkeypatch: pytest.MonkeyPatch) -> None:
    address, stop = open_qr_page(monkeypatch)
    with idle_connection(address):
        threading.Event().wait(0.3)
        stopping = threading.Thread(target=stop, daemon=True)
        stopping.start()
        stopping.join(timeout=3)
        assert not stopping.is_alive()


def test_the_page_still_loads_while_a_silent_connection_is_open(monkeypatch: pytest.MonkeyPatch) -> None:
    address, stop = open_qr_page(monkeypatch)
    with idle_connection(address):
        threading.Event().wait(0.3)
        with urllib.request.urlopen(address, timeout=3) as response:
            assert setup.SITE in response.read().decode("utf-8")
    stop()
