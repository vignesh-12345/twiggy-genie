"""Small Python functions compiled with PScript for browser-only Web APIs."""

from nicegui import ui
from pscript import py2js
from pscript.stubs import emitEvent, window


def read_session():
    storage = window.localStorage
    return [
        storage.getItem("token"),
        storage.getItem("member"),
        window.location.origin,
        window.location.hash,
        bool(window.SpeechRecognition or window.webkitSpeechRecognition),
        bool(window.speechSynthesis),
    ]


def save_session(token, member):
    storage = window.localStorage
    if token:
        storage.setItem("token", token)
    else:
        storage.removeItem("token")
    if member:
        storage.setItem("member", "1")
    else:
        storage.removeItem("member")


def read_backup(slot):
    return window.localStorage.getItem("twiggy-profile-" + slot)


def save_backup(slot, receipt):
    key = "twiggy-profile-" + slot
    if receipt:
        window.localStorage.setItem(key, receipt)
    else:
        window.localStorage.removeItem(key)


def listen():
    Recognition = window.SpeechRecognition or window.webkitSpeechRecognition
    if not Recognition:
        emitEvent("speech_error", "unavailable")
        return
    rec = Recognition()
    window.twiggyRecognition = rec
    rec.lang = "en-IN"

    def heard(event):
        emitEvent("transcript", event.results[0][0].transcript)

    def failed(event):
        emitEvent("speech_error", event.error)

    def stopped():
        emitEvent("speech_end")

    rec.onresult = heard
    rec.onerror = failed
    rec.onend = stopped
    rec.start()


def speak(message):
    window.speechSynthesis.cancel()
    if message:
        utterance = window.SpeechSynthesisUtterance(message)
        utterance.lang = "en-IN"
        window.speechSynthesis.speak(utterance)


COMPILED = {
    f: str(py2js(f)) for f in (read_session, save_session, read_backup, save_backup, listen, speak)
}


def invoke(function, *args):
    # Compile Python literals via the parser. No user input is interpolated into executable browser code.
    call = function.__name__ + "(" + ",".join(map(repr, args)) + ")"
    return ui.run_javascript(COMPILED[function] + "\n" + str(py2js(call)), timeout=12)
