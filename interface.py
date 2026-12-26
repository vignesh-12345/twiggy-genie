"""NiceGUI interface. Each page owns its token, confirmation version and live view."""

import asyncio
import re
from datetime import datetime
from functools import partial
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi import Request
from nicegui import ui
from pydantic import ValidationError

from browser import invoke, listen, read_backup, read_session, save_backup, save_session, speak
from commerce import ALLERGENS, CITIES, STAGES, RuleError
from service import Unauthorized, digest, store

INDIA = ZoneInfo("Asia/Kolkata")
DIETS = {"veg": "Vegetarian", "nonveg": "Non-vegetarian", "jain": "Jain", "eggetarian": "Eggetarian"}
STEPS = ["Placed", "Accepted", "Preparing", "Out for delivery", "Delivered"]
MUTED = "text-sm text-[#607065]"
PANEL = "w-full rounded-3xl gap-3 p-5 bg-white"
LINE = "w-full items-center justify-between flex-nowrap gap-2"
SECONDARY = "w-full gap-1 rounded-2xl bg-[#f8f6ef] p-3"


def small(text):
    return ui.label(text).classes(MUTED)


def title(text):
    return ui.label(text).classes("font-bold text-xl leading-tight")


def button(label, handler, primary=False, icon=None):
    return ui.button(label, on_click=handler, icon=icon, color="primary" if primary else "dark").props(
        "rounded no-caps " + ("unelevated" if primary else "flat")
    )


def warning(exc):
    ui.notify(
        "Check the highlighted fields and budget." if isinstance(exc, ValidationError) else str(exc),
        type="warning",
    )


def description(d):
    return f"Spice {d['spice_level']}/5 · " + (
        ", ".join(d["allergens"]).replace("_", " ") or "No listed allergens"
    )


def stage(order):
    return "Cancelled" if order["status"] == "CANCELLED" else STEPS[STAGES.index(order["status"])]


def card():
    return ui.card().props("flat bordered").classes(PANEL)


class Page:
    def __init__(self, request):
        self.ip = request.client.host if request.client else "local"
        self.busy = False
        self.state = None
        self.invite = None
        self.speaking = False
        self.answered = []
        self.has_chat = False
        self.member = False
        self.token = ""
        self.lost = False

    def api(self, path, **args):
        return store.request(self.token, path, args)

    async def open(self):
        ui.colors(primary="#d94b16", dark="#213a2e", positive="#47784c")
        ui.query("body").style("background:#faf9f4;color:#20352a;font-family:Inter,Arial,sans-serif")
        ui.query(".nicegui-content").classes("p-0 gap-0")
        with ui.column().classes("w-full items-center gap-0"):
            with ui.row().classes("w-full justify-center bg-white border-b border-stone-200"):
                with ui.row().classes(LINE + " max-w-[1200px] mx-auto px-3 sm:px-6 py-3"):
                    with ui.row().classes("items-center gap-1 flex-nowrap"):
                        ui.label("✦").classes("rounded-xl text-white bg-primary px-2 text-xl")
                        ui.label("twiggy").classes("text-xl font-black tracking-tight")
                        ui.label("Genie").classes("text-xl font-bold italic text-primary")
                    self.account_bar = ui.row().classes("gap-0 items-center")
            self.dialogs = ui.element("div")
            self.loading = ui.label("Opening Genie…").classes("my-10 text-stone-500")
            self.main = ui.element("main").classes(
                "w-full max-w-[1200px] grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] p-3 sm:p-6 gap-5"
            )
            self.main.set_visibility(False)
            with self.main:
                with ui.column().classes("w-full min-w-0 gap-2"):
                    self.tracker = ui.column().classes("w-full gap-1").props('aria-live="polite"')
                    self.area = (
                        ui.scroll_area().classes("w-full").style("height:clamp(335px,60dvh,690px)")
                    )
                    with self.area:
                        self.welcome = ui.column().classes("items-center w-full gap-4 pt-4 sm:pt-12")
                        self.feed = (
                            ui.column().classes("w-full gap-3 px-2 py-3").props('aria-live="polite"')
                        )
                    with ui.row().classes(
                        LINE + " bg-white rounded-full border border-stone-200 pl-5 pr-2 py-2 shadow-sm"
                    ):
                        self.prompt = (
                            ui.input(placeholder="Try “something spicy under ₹300”")
                            .props(
                                'aria-label="Message Genie" borderless dense maxlength=500 autocomplete=off'
                            )
                            .classes("flex-1 min-w-0 text-base")
                        )
                        self.prompt.on("keydown.enter", self.submit)
                        self.mic = button("", self.record, icon="mic_none").props(
                            'round aria-label="Speak"'
                        )
                        self.send_btn = button("", self.submit, True, "arrow_upward").props(
                            'round aria-label="Send"'
                        )
                    with ui.row().classes(LINE):
                        self.read = button("Read aloud · Off", self.toggle_audio).props("size=sm")
                        small("Simulated orders · No payments").classes("text-xs")
                self.side = ui.column().classes("w-full gap-4 min-w-0")
        ui.on("transcript", lambda e: self.prompt.set_value(str(e.args)[:500]))
        ui.on(
            "speech_error",
            self.speech_error,
        )
        ui.on("speech_end", self.mic.enable)
        await ui.context.client.connected()
        try:
            token, member, self.origin, fragment, voice, audio = await invoke(read_session)
        except TimeoutError:
            self.loading.set_text("Connection interrupted. Reopen Genie to try again.")
            return
        self.mic.set_visibility(voice)
        self.read.set_visibility(audio)
        self.member = bool(member)
        self.token = token if isinstance(token, str) else ""
        try:
            snapshot = self.api("state")
        except Unauthorized:
            if self.member:
                ui.notify("Your session expired. Sign in again to access your account.")
            self.token = store.account("eval/token", dict(diet="veg", city="Bengaluru"), self.ip)[
                "token"
            ]
            self.member = False
            await invoke(save_session, self.token, False)
            snapshot = self.api("state")
        self.loading.delete()
        self.recovery_slot = store.recovery_slot(self.token) if self.member and store.recovery else None
        self.saved = bool(self.recovery_slot and await invoke(read_backup, self.recovery_slot))
        self.main.set_visibility(True)
        self.render(snapshot)
        if re.fullmatch(r"#join=[a-f0-9]{64}", fragment):
            self.invite = fragment[6:]
            self.library(True)
        # NiceGUI sends changes over the page's WebSocket. Timers belong to this client only.
        ui.timer(1.5, self.refresh)

    def speech_error(self, event):
        self.mic.enable()
        hints = {
            "audio-capture": "Check the selected microphone and Windows audio input.",
            "no-speech": "No speech detected. Try speaking closer to the microphone.",
            "not-allowed": "Check site and operating system microphone permissions.",
            "network": "Check your internet connection and try again.",
            "service-not-allowed": "Check browser speech service settings or use another browser.",
            "language-not-supported": "This browser does not support en-IN speech input.",
            "aborted": "The browser stopped listening. Try again.",
            "unavailable": "Voice input is unavailable in this browser.",
        }
        code = str(event.args)
        if code not in hints:
            code = "unavailable"
        ui.notify(f"Speech ({code}) · {hints[code]} You can also type.", type="warning")

    def record(self):
        self.mic.disable()
        invoke(listen)
        ui.notify("Listening… Review the transcript before sending.")
        ui.timer(15, self.mic.enable, once=True)

    def toggle_audio(self):
        self.speaking = not self.speaking
        self.read.set_text("Read aloud · " + ("On" if self.speaking else "Off"))
        invoke(speak, "Read aloud is on." if self.speaking else "")

    def bubble(self, text, mine=False):
        self.has_chat = True
        self.welcome.set_visibility(False)
        with self.feed:
            label = ui.label(text).classes(
                "max-w-[92%] rounded-2xl px-4 py-3 text-base leading-relaxed break-words "
                + ("self-end bg-[#254435] text-white" if mine else "bg-white border border-stone-200")
            )
        self.area.scroll_to(percent=1)
        return label

    def refresh(self):
        if self.busy or self.lost:
            return
        try:
            self.render(self.api("state"))
        except Unauthorized:
            self.lost = True
            if self.member:
                self.bubble("Your session expired. Sign in again to continue.")
                self.settings("login")
            else:
                self.token = store.account("eval/token", self.state["profile"], self.ip)["token"]
                invoke(save_session, self.token, False)
                self.state = None
                self.render(self.api("state"))
                self.bubble("Guest session renewed. Check your preferences and start a fresh cart.")
                self.lost = False

    def render(self, s):
        old = self.state
        if old and all(old[k] == v for k, v in s.items() if k != "snapshot"):
            return
        self.state = s
        if old:
            prior = {o["order_id"]: o for o in old["orders"]}
            for o in s["orders"]:
                before = prior.get(o["order_id"])
                if before and o["status"] != before["status"]:
                    names = (
                        ["Cancelled"]
                        if o["status"] == "CANCELLED"
                        else STEPS[STAGES.index(before["status"]) + 1 : STAGES.index(o["status"]) + 1]
                    )
                    for name in names:
                        self.bubble(o["restaurant"] + " · " + name)
                elif not before and not self.busy:
                    self.bubble(o["restaurant"] + " · " + stage(o))
            if s["sharing"] and old["sharing"]:
                for entry in s["sharing"]["contributions"][len(old["sharing"]["contributions"]) :]:
                    self.bubble(
                        f"{entry['nickname']} added {entry['quantity']} × {entry['name']}. Review the new total before checkout."
                    )
        self.account_bar.clear()
        p = s["profile"]
        with self.account_bar:
            button(p["city"] + " ▾", self.settings)
            button(
                "Account" if self.member else "Sign in",
                lambda: self.settings("profile" if self.member else "login"),
            ).props("outline")
        if not self.has_chat:
            self.intro()
        self.delivery()
        self.sidebar()

    def intro(self):
        self.welcome.clear()
        p = self.state["profile"]
        hour = datetime.now(INDIA).hour
        meal = "Light breakfast" if hour < 11 else "Light lunch" if hour < 16 else "Vegetarian dinner"
        biryani = p["city"] in ("Mumbai", "Hyderabad", "Chennai")
        with self.welcome:
            ui.image(Path(__file__).with_name("bowl.svg")).style(
                "width:clamp(100px,16dvh,174px);aspect-ratio:200/132"
            )
            with ui.row().classes(
                "items-baseline justify-center gap-x-2 gap-y-0 text-3xl sm:text-5xl font-bold tracking-tight"
            ):
                ui.label("What are you")
                ui.label("craving?").classes("italic text-primary")
            ui.label("Tell me your tastes, budget and delivery time.").classes(
                "text-base text-center text-stone-600"
            )
            with ui.row().classes("w-full max-w-[530px] justify-center gap-2"):
                for icon, q in [
                    ("🌶️", "Spicy under ₹300"),
                    ("🥗", meal),
                    ("🍚", "Biryani for two") if biryani else ("🍲", "Paneer for two"),
                    ("🥞", "Masala dosa") if biryani else ("🍮", "Dessert under ₹150"),
                ]:
                    button(icon + "  " + q, partial(self.send, q)).classes(
                        "bg-white border border-stone-200"
                    )
                if self.state["orders"]:
                    button("My usual", partial(self.send, "my usual"))
                button(
                    "Compare quick meals →",
                    partial(self.send, f"Show me the fastest options under ₹{p['budget']:g}"),
                ).classes("text-primary")

    def delivery(self):
        self.tracker.clear()
        orders = self.state["orders"]
        active = [o for o in orders if o["status"] in STAGES[:-1]]
        order = (
            active[0] if active else (orders[0] if orders and not self.state["cart"]["items"] else None)
        )
        self.tracker.set_visibility(bool(order and order["status"] != "CANCELLED"))
        if not self.tracker.visible:
            return
        idx = STAGES.index(order["status"])
        with (
            self.tracker,
            ui.column().classes("w-full bg-[#eff5e8] p-4 rounded-2xl gap-2 border border-[#dbe7d1]"),
        ):
            with ui.row().classes(LINE):
                ui.label(order["restaurant"] + " · " + STEPS[idx]).classes("font-bold text-base")
                small("Demo · 15s per stage" if active else "Delivery complete")
            with ui.row().classes("w-full items-start gap-1 flex-nowrap"):
                for i, label in enumerate(STEPS):
                    with ui.column().classes("flex-1 gap-1"):
                        ui.element("div").classes(
                            "h-1.5 rounded-full w-full "
                            + ("bg-[#44744c]" if i <= idx else "bg-[#d6dfcf]")
                        )
                        ui.label(label).classes(
                            "text-xs " + ("font-bold text-[#315a38]" if i <= idx else "text-stone-500")
                        )

    def sidebar(self):
        self.side.clear()
        s = self.state
        c, p = s["cart"], s["profile"]
        with self.side, card():
            with ui.row().classes(LINE):
                title("Your cart")
                count = sum(d["quantity"] for d in c["items"])
                small(str(count) + (" item" if count == 1 else " items"))
            if not count:
                with ui.column().classes("w-full items-center gap-2 py-5"):
                    ui.icon("shopping_basket", size="35px", color="dark").classes(
                        "rounded-full p-4 bg-[#f3f2e7]"
                    )
                    ui.label("Your cart is empty").classes("font-semibold text-base")
                    small("Ask Genie to find your first dish.")
            else:
                ui.label(c["restaurant"]).classes("font-bold")
                small(c["delivery_city"] + " · " + c["destination"])
                for d in c["items"]:
                    ui.separator()
                    ui.label(d["name"]).classes("font-bold text-base")
                    small(description(d))
                    with ui.row().classes(LINE):
                        with ui.row().classes("items-center gap-1"):
                            button("−", partial(self.adjust, d, -1)).props("outline dense round")
                            ui.label(str(d["quantity"]))
                            button("+", partial(self.adjust, d, 1)).props("outline dense round")
                        ui.label(f"₹{d['price'] * d['quantity']}").classes("font-bold")
                ui.separator()
                ui.label(f"Total ₹{c['total']} · {c['eta_minutes']} min").classes("text-lg font-bold")
                cap = min(p["budget"], s["filters"].get("limit", float("inf")))
                ui.linear_progress(value=min(1, c["total"] / cap), show_value=False, size="7px").props(
                    "rounded"
                )
                small(
                    f"₹{c['total'] - cap:g} over budget · confirm twice"
                    if c["above_budget"]
                    else f"₹{cap - c['total']:g} left in budget"
                )
                button(
                    "Yes, confirm" if s["pending"] else "Review order",
                    partial(self.send, "yes" if s["pending"] else "preview", s["previewVersion"]),
                    True,
                ).classes("w-full")
                with ui.row().classes(LINE):
                    button("Clear cart", partial(self.send, "clear cart"))
                    button(
                        "New invite" if s["sharing"] else "Invite friends",
                        self.invite_link,
                        icon="group_add",
                    )
                if group := s["sharing"]:
                    with ui.column().classes(SECONDARY):
                        small(
                            "Group open until "
                            + datetime.fromtimestamp(group["expires"] / 1000, INDIA).strftime(
                                "%H:%M IST"
                            )
                        )
                        for x in group["contributions"]:
                            small(
                                f"{x['nickname']} added {x['quantity']} × {x['name']} · ₹{x['amount']}"
                            )
                        button("Close group", self.end_group)
            button("Explore menus ↗", self.library).classes("w-full bg-[#f6f2e7]")
            if self.invite:
                button("Join group order", partial(self.library, True)).classes("w-full")
        with self.side, card():
            with ui.row().classes(LINE):
                ui.label("Food preferences").classes("font-bold text-base")
                button("Edit", self.settings)
            small(
                f"{DIETS[p['diet']]} · ₹{p['budget']:g} budget · "
                + (", ".join(p["allergens"]).replace("_", " ") or "No exclusions")
            )
            ui.separator()
            button("Connect via MCP", self.mcp, icon="link")
        if s["orders"]:
            with self.side, card():
                title("Recent orders")
                for n, o in enumerate(s["orders"][:3]):
                    ui.label(f"{o['restaurant']} · ₹{o['total']}").classes("font-bold")
                    small(stage(o))
                    if o["status"] != "CANCELLED":
                        ui.linear_progress(
                            value=(1 + STAGES.index(o["status"])) / 5,
                            color="positive",
                            show_value=False,
                            size="7px",
                        )
                    with ui.expansion("Receipt · " + o["delivery_city"]).classes("w-full"):
                        for d in o["items"]:
                            small(f"{d['quantity']} × {d['name']} · ₹{d['price'] * d['quantity']}")
                        small(f"Order {o['order_id'][:8]} · {o['destination']}")
                    if n == 0 and o["status"] in STAGES[:3]:
                        button("Cancel order", partial(self.send, "cancel order"))

    def adjust(self, d, delta):
        if self.busy:
            return
        try:
            self.api("tools/add_to_cart", dish_id=d["id"], quantity=d["quantity"] + delta, set=True)
            self.refresh()
        except (RuleError, ValidationError) as exc:
            warning(exc)

    async def submit(self):
        if self.busy:
            return
        text = self.prompt.value.strip()
        self.prompt.set_value("")
        if text:
            await self.send(text, self.state["previewVersion"])

    async def send(self, text, version=None):
        if self.busy:
            return
        self.busy = True
        self.send_btn.disable()
        for b in self.answered:
            b.disable()
        self.answered.clear()
        self.bubble(text, True)
        try:
            result = self.api("chat", message=text, previewVersion=version)
            trace = result["trace"]
            if trace:
                with (
                    self.feed,
                    ui.expansion(
                        f"{len(trace)} tool call" + ("s" if len(trace) != 1 else ""), icon="bolt"
                    ).classes("w-full text-stone-600"),
                ):
                    for action in trace:
                        ui.label(action["name"] + " · " + action.get("summary", "blocked")).classes(
                            "font-mono text-xs font-bold"
                        )
                        if action["args"]:
                            small(
                                " · ".join(
                                    f"{key}={value}"
                                    for key, value in action["args"].items()
                                    if key != "confirmation_id"
                                )
                            )
            line = self.bubble("")
            message = result["message"].split("\n")[0]
            words = message.split()
            for i in range(0, len(words), 3):
                line.set_text(" ".join(words[: i + 3]))
                await asyncio.sleep(0.055)
            s = result["state"]
            with self.feed:
                if result["kind"] == "group":
                    if s["cart"]["items"]:
                        button(
                            "New invite" if s["sharing"] else "Invite friends", self.invite_link, True
                        )
                    else:
                        button("Explore menus", self.library, True)
                if s["pending"] and result["kind"] in ("preview", "again"):
                    self.answered.append(
                        button(
                            "Yes, place order" if result["kind"] == "preview" else "Yes, confirm amount",
                            partial(self.send, "yes", s["previewVersion"]),
                            True,
                        )
                    )
                if result.get("choices"):
                    self.options(result["choices"])
            self.render(s)
            self.area.scroll_to(percent=1)
            if self.speaking:
                invoke(speak, message)
        except (RuleError, ValidationError) as exc:
            warning(exc)
        finally:
            self.busy = False
            self.send_btn.enable()
            self.refresh()

    def options(self, choices):
        with ui.element("div").classes("grid grid-cols-1 sm:grid-cols-2 w-full gap-2"):
            for index, d in enumerate(choices, 1):
                with card():
                    kind = {"gift": "Gift", "alternative": "Substitute", "local": "Local"}[d["type"]]
                    small(kind + " · " + d["city"])
                    ui.label(f"{d['quantity']} × {d['name']}").classes("font-bold text-base")
                    small(
                        f"{d['restaurant']} · ★ {d['rating']} · ₹{d['total']} · {d['eta_minutes']} min"
                    )
                    small(description(d))
                    if d["type"] == "gift":
                        action = button("Send to " + d["city"], partial(self.gift, index, d))
                    else:
                        action = button(f"Choose {index}", partial(self.send, f"Choose {index}"))
                    self.answered.append(action.props("outline"))

    def modal(self):
        # The sidebar is rebuilt when the cart or a delivery changes. Keep modals alive independently.
        with self.dialogs:
            dialog = ui.dialog()
            dialog.on("hide", dialog.delete)
            return dialog

    def gift(self, index, d):
        with self.modal() as dialog, card():
            title("Send to " + d["city"])
            small(
                f"{d['quantity']} × {d['name']} · ₹{d['total']}. This changes delivery for this order only."
            )
            address = ui.input("Recipient address").props("maxlength=180").classes("w-full")

            async def proceed():
                if len(address.value.strip()) < 3:
                    ui.notify("Enter a recipient address.")
                    return
                dialog.close()
                await self.send(f"send {index} to {d['city']} at {address.value.strip()}")

            button("Review gift", proceed, True)
            button("Cancel", dialog.close)
        dialog.open()

    def settings(self, mode="profile"):
        p = self.state["profile"]
        with self.modal() as dialog, card():
            title({"profile": "Food preferences", "login": "Sign in", "signup": "Create account"}[mode])
            if mode != "profile":
                email = ui.input("Email").props("type=email autocomplete=email").classes("w-full")
                password = ui.input(
                    "Password (8+ characters)", password=True, password_toggle_button=True
                ).classes("w-full")
                small(
                    "Use demo credentials. Guest carts stay separate. Free hosting may reset accounts."
                )
            remember = None
            if store.recovery and (mode != "profile" or self.member):
                remember = ui.checkbox(
                    "Keep an encrypted profile backup on this device",
                    value=mode == "profile" and self.saved,
                )
                small(
                    "For 60 days you can sign in here after a reset using the same email and password. Carts and orders are excluded. Only use on a private device."
                )
                if mode == "login":
                    small(
                        "Existing backups are used automatically. To remove one, uncheck the option in Account and save."
                    )
            if mode != "login":
                with ui.row().classes(LINE):
                    city = ui.select(list(CITIES), label="City", value=p["city"]).classes("flex-1")
                    diet = ui.select(DIETS, label="Diet", value=p["diet"]).classes("flex-1")
                address = (
                    ui.input("Delivery address", value=p["address"])
                    .props("maxlength=180")
                    .classes("w-full")
                )
                budget = ui.number("Default budget (₹)", value=p["budget"], min=1, precision=0).classes(
                    "w-full"
                )
                allergens = (
                    ui.select(
                        {x: x.replace("_", " ").title() for x in ALLERGENS},
                        multiple=True,
                        label="Allergens to exclude",
                        value=p["allergens"].copy(),
                    )
                    .props("use-chips")
                    .classes("w-full")
                )
                if mode == "profile":
                    small("Saving preferences clears your current cart and checkout.")

            async def save():
                action.disable()
                try:
                    fields = {}
                    if mode != "login":
                        fields = dict(
                            city=city.value,
                            diet=diet.value,
                            address=address.value.strip() or "City centre",
                            budget=budget.value,
                            allergens=allergens.value,
                        )
                        if city.value == p["city"] and fields["address"] == p["address"]:
                            fields.update({k: p[k] for k in ("lat", "lng") if k in p})
                    if mode == "profile":
                        snapshot = self.api("profile", **fields)
                        if remember and self.recovery_slot:
                            await invoke(
                                save_backup,
                                self.recovery_slot,
                                store.backup(self.token) if remember.value else None,
                            )
                            self.saved = remember.value
                        dialog.close()
                        self.render(snapshot)
                        ui.notify("Preferences saved")
                    else:
                        data = dict(fields, email=email.value, password=password.value)
                        slot = digest(email.value.strip().lower())
                        backup = (
                            await invoke(read_backup, slot) if remember and mode == "login" else None
                        )
                        reply = await asyncio.to_thread(
                            store.account, mode, data, self.ip, backup=backup
                        )
                        if remember:
                            await invoke(
                                save_backup,
                                slot,
                                store.backup(reply["token"]) if remember.value or backup else None,
                            )
                        await invoke(save_session, reply["token"], True)
                        if reply.get("restored"):
                            ui.notify(
                                "Account restored. Please check your food preferences before ordering.",
                                type="positive",
                            )
                            await asyncio.sleep(2)
                        ui.navigate.reload()
                except Unauthorized:
                    ui.notify(
                        "Invalid login. Check your email and password. After a server reset, sign in from the browser with your saved backup.",
                        type="warning",
                    )
                except (ValidationError, RuleError) as exc:
                    warning(exc)
                finally:
                    action.enable()

            with ui.row().classes(LINE):
                button("Cancel", dialog.close)
                action = button(
                    {"profile": "Save preferences", "login": "Sign in", "signup": "Create account"}[
                        mode
                    ],
                    save,
                    True,
                )
            if mode != "profile":

                def switch():
                    dialog.close()
                    self.settings("signup" if mode == "login" else "login")

                button("Create account" if mode == "login" else "Back to sign in", switch)
            elif self.member:

                async def logout():
                    try:
                        self.api("logout")
                    except Unauthorized:
                        pass
                    await invoke(save_session, "", False)
                    ui.navigate.reload()

                button("Sign out", logout)
        dialog.open()

    def mcp(self):
        endpoint = self.origin + "/mcp"
        with self.modal() as dialog, card():
            title("Connect via MCP")
            small(
                "Choose Streamable HTTP and use this endpoint with the Bearer token for this account. Keep your token private."
            )
            ui.input("Endpoint", value=endpoint).props("readonly").classes("w-full")
            button("Copy endpoint", lambda: ui.clipboard.write(endpoint))
            ui.input(
                "Private token", value=self.token, password=True, password_toggle_button=True
            ).props("readonly").classes("w-full")
            with ui.row().classes(LINE):
                button("Close", dialog.close)
                button("Copy token", lambda: ui.clipboard.write(self.token), True)
        dialog.open()

    def invite_link(self):
        with self.modal() as dialog, card():
            title("Invite friends")
            small(
                "Anyone with the link can see shared items and add dishes for 30 minutes. Only you can check out. A new link replaces the previous one."
            )

            def create():
                try:
                    result = self.api("group/start")
                    link = self.origin + "/#join=" + result["code"]
                    create_btn.disable()
                    with output:
                        ui.input("Invite link", value=link).props("readonly").classes("w-full")
                        button("Copy invite", lambda: ui.clipboard.write(link), True)
                    self.refresh()
                except RuleError as exc:
                    warning(exc)

            output = ui.column().classes("w-full")
            with ui.row().classes(LINE):
                button("Close", dialog.close)
                create_btn = button("Create invite", create, True)
        dialog.open()

    def end_group(self):
        self.api("group/end")
        self.refresh()

    def library(self, group=False):
        c = self.state["cart"]
        entries = []
        with self.modal() as dialog, card().style("width:760px;max-width:95vw;max-height:90dvh"):
            with ui.row().classes(LINE):
                title("Group order" if group else "Explore " + c["delivery_city"])
                button("Close", dialog.close)
            shared = small("Menus filtered by your food profile.")
            if group:
                with ui.row().classes(LINE):
                    nickname = (
                        ui.input("Your name", value="Guest").props("maxlength=28").classes("flex-1")
                    )
                    portions = ui.select([1, 2, 3, 4, 5], label="Portions", value=1).classes("w-24")
            with ui.row().classes(LINE):
                lookup = ui.input("Search dishes or restaurants").classes("flex-1 min-w-0")
                sort = ui.select(
                    {"rating": "Top rated", "eta_minutes": "Fastest", "price": "Cheapest"},
                    value="rating",
                    label="Sort by",
                ).classes("w-28")
            summary = small("")
            results = (
                ui.element("div")
                .classes("w-full grid grid-cols-1 sm:grid-cols-2 gap-2 overflow-y-auto")
                .style("max-height:50dvh")
            )

            def update_group(info):
                names = ", ".join(f"{x['quantity']} × {x['name']}" for x in info["items"])
                shared.set_text(f"{info['restaurant']['name']} · ₹{info['total']} · {names}")
                entries.clear()
                entries.extend(
                    dict(d, restaurant=info["restaurant"]["name"], cuisine=info["restaurant"]["cuisine"])
                    for d in info["menu"]
                )

            def add(d):
                try:
                    if group:
                        info = self.api(
                            "group/join",
                            code=self.invite,
                            dish_id=d["id"],
                            nickname=nickname.value,
                            quantity=portions.value,
                        )
                        update_group(info)
                        draw()
                        ui.notify("Added to the shared cart")
                    else:
                        self.api("tools/add_to_cart", dish_id=d["id"])
                        dialog.close()
                        self.refresh()
                        ui.notify("Added to your cart")
                except (RuleError, ValidationError) as exc:
                    warning(exc)

            def draw():
                results.clear()
                key = lookup.value.strip().lower()
                matches = [
                    d
                    for d in entries
                    if key in " ".join([d["name"], d["restaurant"], d["cuisine"]]).lower()
                ]
                matches.sort(key=lambda d: d[sort.value], reverse=sort.value == "rating")
                summary.set_text(
                    f"{len(matches)} dishes"
                    if matches
                    else "No matches within your current restrictions."
                )

                def more(start=0):
                    with results:
                        for d in matches[start : start + 16]:
                            with ui.column().classes(SECONDARY):
                                small(f"{d['restaurant']} · ★ {d['rating']} · {d['eta_minutes']} min")
                                ui.label(d["name"]).classes("font-bold text-base")
                                small(description(d))
                                button(f"Add · ₹{d['price']}", partial(add, d)).props("outline")
                        if len(matches) > start + 16:

                            def expand():
                                more_btn.delete()
                                more(start + 16)

                            more_btn = button("Load more", expand)

                more()

            lookup.on_value_change(draw)
            sort.on_value_change(draw)
            try:
                if group:
                    update_group(self.api("group/join", code=self.invite))
                else:
                    filters = self.state["filters"]
                    f = filters.get("constraints", {}).copy()
                    if "limit" in filters:
                        f["max_price"] = filters["limit"] - c["total"]
                    if c["items"]:
                        shared.set_text("Adding to your cart at " + c["restaurant"])
                    for r in self.api("tools/search_restaurants", **f)["restaurants"]:
                        if c["items"] and r["id"] != c["items"][0]["restaurant_id"]:
                            continue
                        menu = self.api("tools/get_menu", restaurant_id=r["id"], **f)
                        entries.extend(
                            dict(d, restaurant=r["name"], cuisine=r["cuisine"]) for d in menu["dishes"]
                        )
                draw()
            except (RuleError, ValidationError) as exc:
                summary.set_text(str(exc))
        dialog.open()


def install(app):
    @ui.page("/")
    async def home(request: Request):
        await Page(request).open()

    ui.run_with(
        app,
        title="Twiggy Genie · Food ordering",
        favicon="✦",
        reconnect_timeout=25,
        show_welcome_message=False,
    )
