"""Guided Spotify setup and a tray-hosted prayer countdown."""
import ctypes
import datetime as dt
import logging
import os
from pathlib import Path
import re
import sys
import threading
import webbrowser
from zoneinfo import ZoneInfo, available_timezones

from PySide6.QtCore import Qt, QProcess, QTimer, Signal
from PySide6.QtGui import QIcon, QIntValidator
from PySide6.QtWidgets import (QApplication, QComboBox, QFrame, QGridLayout, QHBoxLayout,
                               QLabel, QLineEdit, QMenu, QMessageBox, QSystemTrayIcon,
                               QWidget)

from windows.design import STYLE, Horizon, button, column, label, row, rule
from windows.schedule import countries, normalize, upcoming

HOME = Path(os.environ["LOCALAPPDATA"]) / "SpotifyAzan"
os.environ["AZAN_STATE_DIR"] = str(HOME)
from app import azan

SETTINGS = HOME / "settings.json"
ICON = Path(__file__).with_name("azan.ico")
DASHBOARD = "https://developer.spotify.com/dashboard"
PAIR_URL = "https://spotify.com/pair"
DEFAULTS = dict(mode="", country="Egypt", city="Cairo", zone="Africa/Cairo",
                before="1", after="5", method="5", client="", enabled=False)
ZONES = countries()


class App(QWidget):
    signed = Signal(bool)
    times = Signal(object, object)
    warning = Signal(str)
    stopped = Signal()

    def __init__(self):
        super().__init__()
        self.setObjectName("shell")
        self.setWindowTitle("Spotify Azan")
        self.setWindowIcon(QIcon(str(ICON)))
        self.setFixedWidth(530)
        self.saved = {**DEFAULTS, **azan.load(SETTINGS, {})}
        if not self.saved["mode"] and self.saved["client"]:
            self.saved["mode"] = "connected"  # Preserve a v1.1 installation.
        self.days = {}
        self.stop = self.after_stop = None
        self.busy = False
        self.pair_proc = QProcess(self)
        self.pair_proc.readyReadStandardError.connect(self.read_code)
        self.pair_proc.finished.connect(self.paired)
        self.pair_proc.errorOccurred.connect(self.pair_error)
        self.signed.connect(self.signed_in)
        self.times.connect(self.set_times)
        self.stopped.connect(self.finished)
        self.warning.connect(self.notify)
        self.last_notice = ""
        self.outer = column(self, 24, 18)
        logo = QLabel()
        logo.setPixmap(self.windowIcon().pixmap(36, 36))
        self.home_tab = button("Home", self.home, "tab")
        self.settings_tab = button("Settings", self.settings, "tab")
        for tab in (self.home_tab, self.settings_tab):
            tab.setCheckable(True)
        self.progress = label("", "eyebrow")
        self.outer.addLayout(row(logo, label("Spotify Azan", "brand"), None,
                                 self.progress, self.home_tab, self.settings_tab))
        self.page = None
        self.icon = QSystemTrayIcon(self.windowIcon(), self)
        self.menu = QMenu(self)
        self.menu.addAction("Open Spotify Azan", self.reveal)
        self.toggle_action = self.menu.addAction("Stop scheduling", self.toggle)
        self.menu.addAction("Quit", self.quit)
        self.icon.setContextMenu(self.menu)
        self.icon.activated.connect(self.activate)
        self.icon.show()
        self.timer = QTimer(self)
        self.timer.timeout.connect(self.countdown)
        self.timer.start(1000)
        if not self.saved["mode"]:
            self.choose_mode()
        elif self.ready():
            self.launch()
        elif self.linked():
            self.pair_page()
        else:
            self.location()

    @property
    def local(self):
        return self.saved["mode"] == "local"

    def ready(self):
        return self.local or (self.linked() and azan.CONNECT_FILE.is_file())

    def choose_mode(self):
        self.screen("modes", -1)
        self.heading("Where do you listen?", "Choose how Spotify Azan should pause your music for prayer.")
        options = [
            ("local", "Spotify Free", "LOCAL",
             "Pause the Spotify app on this PC with Windows media controls. No developer account or pairing needed."),
            ("connected", "Spotify Premium", "CONNECTED",
             "Follow playback across phones, computers and Spotify Connect devices. Requires a Client ID and pairing."),
        ]
        for mode, title, badge, detail in options:
            card = button("", lambda value=mode: self.select_mode(value), "choice")
            card.setAccessibleName(title + ". " + detail)
            content = column(card, 17, 6)
            content.addLayout(row(label(badge, "eyebrow"), None, label("›", "brand")))
            content.addWidget(label(title, "brand"))
            content.addWidget(label(detail, "sub"))
            for child in card.findChildren(QLabel):
                child.setAttribute(Qt.WA_TransparentForMouseEvents)
            card.setFixedHeight(143)
            self.body.addWidget(card)
        self.body.addWidget(label("You can switch modes anytime in Settings.", "sub", True))

    def select_mode(self, mode):
        self.saved["mode"] = mode
        self.location()

    def switch_mode(self):
        mode = "connected" if self.local else "local"
        def switch():
            self.save(mode=mode)
            if self.ready():
                self.launch()
            elif self.linked():
                self.pair_page()
            else:
                self.dashboard()
        self.apply_fields(switch)

    def linked(self):
        return bool(self.saved["client"] and self.saved.get("linked") == self.saved["client"]
                    and azan.TOKEN_FILE.is_file())

    def save(self, **changes):
        self.saved.update(changes)
        azan.atomic_json(SETTINGS, self.saved)

    def activate(self, reason):
        if reason in (QSystemTrayIcon.Trigger, QSystemTrayIcon.DoubleClick):
            self.reveal()

    def reveal(self):
        self.showNormal()
        self.raise_()
        self.activateWindow()

    def closeEvent(self, event):
        if self.icon.isSystemTrayAvailable():
            event.ignore()
            self.hide()
        else:
            self.quit()

    def quit(self):
        if self.stop:
            self.stop.set()
        if self.pair_proc.state() != QProcess.NotRunning:
            self.pair_proc.blockSignals(True)
            self.pair_proc.kill()
            self.pair_proc.waitForFinished(2000)
        self.icon.hide()
        QApplication.quit()

    def screen(self, name, step=0):
        self.view = name
        if self.page:
            self.outer.removeWidget(self.page)
            self.page.hide()
            self.page.deleteLater()
        self.page = QWidget()
        self.outer.addWidget(self.page)
        self.body = column(self.page, gap=14)
        self.progress.setVisible(step > 0 and not self.local)
        total = 1 if self.local else 4
        self.progress.setText(f"STEP {step} OF {total}")
        self.home_tab.setChecked(name == "home")
        self.settings_tab.setChecked(name == "settings")
        for tab in (self.home_tab, self.settings_tab):
            tab.setVisible(not step)
        self.toggle_action.setEnabled(not step and not self.busy)
        self.toggle_action.setText("Stop scheduling" if self.stop else "Start scheduling")
        if step:
            self.icon.setToolTip("Spotify Azan · Setup")
        if step > 0 and not self.local:
            bar = QHBoxLayout()
            for i in range(total):
                part = QFrame()
                part.setFixedHeight(4)
                part.setStyleSheet("border-radius:2px;background:" + ("#7ae6bc" if i < step else "#2a4043"))
                bar.addWidget(part)
            self.body.addLayout(bar)
        self.error = label("", "warning")
        self.error.hide()
        QTimer.singleShot(0, self.fit)

    def fit(self):
        self.setMinimumHeight(0)
        self.setMaximumHeight(16777215)
        self.layout().activate()
        self.setFixedHeight(self.outer.heightForWidth(self.width()))

    def message(self, text):
        self.error.setText(text)
        self.error.setVisible(bool(text))
        self.fit()

    def heading(self, title, subtitle):
        self.body.addWidget(label(title, "title"))
        self.body.addWidget(label(subtitle, "sub"))

    def fields(self, settings=False):
        self.country = QComboBox()
        self.country.addItems(sorted(set(ZONES) | {self.saved["country"]}))
        self.country.setCurrentText(self.saved["country"])
        self.city = QLineEdit(self.saved["city"])
        self.city.setPlaceholderText("Your city")
        self.zone = QComboBox()
        self.zone.setMaxVisibleItems(9)
        self.change_country(self.saved["country"], initial=True)
        self.country.currentTextChanged.connect(self.change_country)
        self.grid([("Country", self.country), ("City", self.city)])
        self.method = self.number("method")
        self.grid([("Time zone", self.zone), ("Calculation method", self.method)] if settings
                  else [("Time zone", self.zone)])
        if settings:
            self.before, self.after = self.number("before"), self.number("after")
            self.grid([("Minutes before", self.before), ("Minutes after", self.after)])

    def grid(self, fields):
        grid = QGridLayout()
        grid.setHorizontalSpacing(12)
        grid.setVerticalSpacing(5)
        for i, (caption, field) in enumerate(fields):
            field.setAccessibleName(caption)
            field.setMinimumWidth(0)
            if isinstance(field, QComboBox):
                field.setSizeAdjustPolicy(QComboBox.AdjustToMinimumContentsLengthWithIcon)
            grid.addWidget(label(caption, "caption"), 0, i)
            grid.addWidget(field, 1, i)
            grid.setColumnStretch(i, 1)
        self.body.addLayout(grid)

    def number(self, key):
        field = QLineEdit(str(self.saved[key]))
        field.setValidator(QIntValidator(0, 999, field))
        return field

    def change_country(self, name, initial=False):
        zones = ZONES.get(name) or sorted(available_timezones())
        self.zone.clear()
        self.zone.addItems(zones)
        if initial:
            zone = self.saved["zone"]
            if zone not in zones:
                self.zone.addItem(zone)
            self.zone.setCurrentText(zone)
        else:
            self.city.clear()
            if len(zones) > 1:
                self.zone.setPlaceholderText("Choose a time zone")
                self.zone.setCurrentIndex(-1)

    def location(self):
        self.screen("location", 1)
        self.heading("Where do you pray?", "Choose your country and city for local prayer times. Check the time zone before continuing.")
        self.fields()
        if self.local:
            self.body.addWidget(label("Spotify pauses 1 minute before prayer and resumes 5 minutes after if the output is unchanged. Adjust these times in Settings.", "sub"))
        self.body.addWidget(self.error)
        self.body.addLayout(row(button("Back", self.choose_mode, "quiet"), None,
                                button("Start" if self.local else "Continue", self.apply_fields, "primary")))

    def apply_fields(self, on_switch=None):
        changes = dict(country=self.country.currentText(), city=self.city.text().strip(),
                       zone=self.zone.currentText(), method=self.method.text())
        if self.view == "settings":
            changes.update(before=self.before.text(), after=self.after.text())
        try:
            values = normalize({**self.saved, **changes})
        except ValueError as exc:
            self.message(str(exc))
            return
        if on_switch:
            self.save(**values)
            on_switch()
        elif self.view == "location":
            self.save(**values)
            if self.ready():
                self.save(enabled=True)
                self.launch()
            elif self.linked():
                self.pair_page()
            else:
                self.dashboard()
        elif values == self.saved:
            self.home()
        else:
            def apply():
                self.save(**values)
                self.launch()
            self.halt(apply)

    def dashboard(self):
        self.screen("dashboard", 2)
        self.heading("Create your Spotify app", "Spotify needs a one-time setup to let Spotify Azan control playback. Use your Premium account.")
        self.body.addWidget(button("Open Spotify Developer Dashboard  ↗", lambda: webbrowser.open(DASHBOARD)))
        self.body.addWidget(label("1.  Select Create app. Give it a name and description."))
        self.body.addWidget(label("2.  Paste this address into Redirect URIs and click Add."))
        self.body.addLayout(self.copy_row(azan.REDIRECT))
        self.body.addWidget(label("3.  Select Web API, save, then open your app’s Settings and copy the Client ID."))
        self.body.addLayout(row(button("Back", self.location, "quiet"), None,
                                button("I have my Client ID", self.login, "primary")))

    def copy_row(self, text):
        box = QLineEdit(text)
        box.setReadOnly(True)
        def copy():
            QApplication.clipboard().setText(text)
            btn.setText("Copied")
        btn = button("Copy", copy)
        return row(box, btn)

    def login(self):
        self.screen("login", 3)
        self.heading("Sign in to Spotify", "Paste the Client ID from your Spotify app. Your Client Secret stays with Spotify.")
        self.client = QLineEdit(self.saved["client"])
        self.client.setPlaceholderText("Paste Client ID")
        self.grid([("Client ID", self.client)])
        self.body.addWidget(label("Approve playback access in your browser, then return here. The sign-in link lasts three minutes.", "sub"))
        self.body.addWidget(self.error)
        self.back = button("Back", self.dashboard, "quiet")
        self.sign = button("Sign in with Spotify  ↗", self.sign_in, "primary")
        self.body.addLayout(row(self.back, None, self.sign))
        self.client.setFocus()

    def sign_in(self):
        client = self.client.text().strip()
        if not re.fullmatch(r"[A-Za-z0-9]{32}", client):
            self.message("Paste the 32-character Client ID from your app’s Settings.")
            return
        os.environ["SPOTIFY_CLIENT_ID"] = client
        self.save(client=client)
        self.sign.setDisabled(True)
        self.client.setDisabled(True)
        self.back.setDisabled(True)
        self.sign.setText("Waiting for Spotify…")
        self.message("")
        def auth():
            try:
                azan.auth(webbrowser.open)
            except Exception:
                self.signed.emit(False)
            else:
                self.signed.emit(True)
        threading.Thread(target=auth, daemon=True).start()

    def signed_in(self, success):
        if not success:
            self.login()
            self.message("Sign-in failed or timed out. Check your Client ID and redirect URI, then retry.")
            return
        azan.rejected_refresh = None
        self.save(linked=self.saved["client"], enabled=False)
        self.pair_page()

    def pair_page(self):
        self.screen("pair", 4)
        self.heading("Pair your audio output", "This lets Spotify Azan check whether your headphones are still connected before resuming.")
        self.body.addWidget(label("Get a code, then enter it at Spotify Pair using the same account. Keep the code private.", "sub"))
        self.code = label("", "code", True)
        self.body.addWidget(self.code)
        self.code.hide()
        self.get_code = button("Get pairing code", self.pair, "primary")
        self.body.addWidget(self.get_code)
        self.open_pair = button("Copy code and open Spotify Pair  ↗", self.go_pair, "primary")
        self.open_pair.hide()
        self.body.addWidget(self.open_pair)
        self.body.addWidget(self.error)
        self.body.addWidget(button("Use another account", self.logout, "quiet"))

    def pair(self):
        self.message("")
        self.code.show()
        self.code.setText("…")
        self.fit()
        self.get_code.setDisabled(True)
        self.buffer = ""
        self.pair_proc.start(str(azan.HELPER), ["pair", str(azan.CONNECT_FILE)])

    def read_code(self):
        self.buffer += bytes(self.pair_proc.readAllStandardError()).decode(errors="replace")
        match = re.search(r"with code ([A-Za-z0-9-]+) before", self.buffer)
        if match and self.view == "pair":
            self.code.setText(match[1])
            self.get_code.hide()
            self.open_pair.show()
            self.fit()

    def go_pair(self):
        QApplication.clipboard().setText(self.code.text())
        webbrowser.open(PAIR_URL)
        self.open_pair.setText("Open Spotify Pair again  ↗")

    def pair_error(self, error):
        if error == QProcess.FailedToStart:
            self.paired(1)

    def paired(self, code):
        if self.view != "pair":
            return
        if code or not self.ready():
            self.pair_page()
            self.message("Pairing failed or expired. Check your connection and request a new code.")
            return
        self.save(enabled=True)
        self.launch()
        self.reveal()

    def settings(self):
        if self.busy:
            return
        self.screen("settings")
        self.fields(settings=True)
        self.body.addWidget(self.error)
        self.body.addWidget(button("Save settings", self.apply_fields, "primary"))
        self.body.addWidget(rule())
        mode = "Free · Local" if self.local else "Premium · Connected"
        other = "Switch to Premium" if self.local else "Switch to Local"
        self.body.addLayout(row(label(mode, "brand"), None, button(other, self.switch_mode)))
        if self.local:
            self.body.addWidget(label("Controls only the Spotify desktop app on this PC. Keep Windows and Spotify running.", "sub"))
            return
        self.body.addLayout(row(label("Spotify account", "brand"), None, button("Log out", self.logout, "danger")))
        client = self.saved["client"]
        self.body.addLayout(row(label("Client ID    " + client[:5] + "…" + client[-4:], "sub"), None,
                                button("Change Client ID", lambda: self.logout(True))))
        self.body.addWidget(label("Spotify Azan uses PKCE. Manage your Client Secret in Spotify’s dashboard.", "sub"))
        self.body.addLayout(row(button("Manage secret  ↗", lambda: webbrowser.open(DASHBOARD), "quiet"),
                                None, button("Pair again", lambda: self.halt(self.pair_page))))

    def logout(self, change=False):
        title = "Change Client ID" if change else "Log out"
        if QMessageBox.question(self, title, "Stop scheduling and remove both Spotify logins from this PC? Your location and prayer settings will stay saved.") != QMessageBox.Yes:
            return
        def clear():
            if self.pair_proc.state() != QProcess.NotRunning:
                self.pair_proc.blockSignals(True)
                self.pair_proc.kill()
                self.pair_proc.waitForFinished(3000)
                self.pair_proc.blockSignals(False)
            for path in (azan.TOKEN_FILE, azan.CONNECT_FILE, azan.STATE_FILE):
                path.unlink(missing_ok=True)
            azan.rejected_refresh = None
            os.environ.pop("SPOTIFY_CLIENT_ID", None)
            self.save(client="" if change else self.saved["client"], enabled=False, linked="")
            self.days.clear()
            self.login()
        self.halt(clear)

    def home(self):
        if self.busy:
            return
        self.screen("home")
        self.body.addWidget(label(f"{self.saved['country']}   /   {self.saved['city']}", "sub", True))
        scene = Horizon()
        scene.setFixedHeight(355)
        box = column(scene, 20, 1)
        box.addSpacing(37)
        box.addWidget(label("NEXT PRAYER", "eyebrow", True))
        self.name = label("Loading…", "prayer", True)
        self.clock = label("", "clock", True)
        self.at = label("", "sub", True)
        for widget in (self.name, self.clock, self.at):
            widget.setWordWrap(False)
            box.addWidget(widget)
        box.addStretch()
        self.body.addWidget(scene)
        self.body.addWidget(self.error)
        if not self.stop:
            self.body.addWidget(button("Start scheduling", self.toggle, "primary"))
        self.countdown()

    def set_times(self, date, times):
        if self.view == "home" and not self.busy:
            self.message("")
        self.days[date] = times
        self.days = {day: data for day, data in self.days.items() if day >= dt.datetime.now(azan.TZ).date()}
        self.countdown()

    def countdown(self):
        if not self.stop:
            if self.view not in ("home", "settings"):
                return
            self.icon.setToolTip("Spotify Azan · Stopped")
            if self.view == "home":
                self.name.setText("Stopped")
            return
        now = dt.datetime.now(azan.TZ)
        result = upcoming(now, self.days)
        if not result:
            self.icon.setToolTip("Spotify Azan · Loading prayer times")
            if self.view == "home":
                self.name.setText("Loading…")
                self.clock.clear()
                self.at.clear()
            return
        prayer, at, clock = result
        when = ("Tomorrow" if at.date() != now.date() else "Today") + at.strftime(" at %I:%M %p").replace("at 0", "at ")
        self.icon.setToolTip(f"{prayer} in {clock} · {when}")
        if self.view == "home":
            self.name.setText(prayer)
            self.clock.setText("in " + clock)
            self.at.setText(when)

    def toggle(self):
        if self.busy or not self.ready():
            return
        if self.stop:
            self.save(enabled=False)
            self.halt(self.home)
        else:
            self.save(enabled=True)
            self.launch()

    def launch(self):
        s = self.saved
        if self.local:
            os.environ.pop("SPOTIFY_CLIENT_ID", None)
        else:
            os.environ["SPOTIFY_CLIENT_ID"] = s["client"]
        self.days.clear()
        try:
            normalize(s)
            azan.CITY, azan.COUNTRY, azan.TZ = s["city"], s["country"], ZoneInfo(s["zone"])
            azan.BEFORE, azan.AFTER, azan.METHOD = (int(s[k]) for k in ("before", "after", "method"))
        except (ValueError, KeyError):
            self.settings()
            self.message("Check your saved settings.")
            return
        if s["enabled"]:
            self.last_notice = ""
            self.stop = threading.Event()
            threading.Thread(target=self.schedule, daemon=True).start()
        self.home()

    def schedule(self):
        playback = None
        try:
            if self.local:
                from windows.local import LocalPlayback
                playback = LocalPlayback(self.stop)
            else:
                playback = azan.ConnectedPlayback()
            azan.run(self.stop, lambda times: self.times.emit(dt.datetime.now(azan.TZ).date(), times),
                     self.times.emit, playback)
        finally:
            try:
                if playback:
                    playback.close()
            finally:
                self.stopped.emit()

    def halt(self, continuation):
        if not self.stop:
            continuation()
            return
        self.busy = True
        self.after_stop = continuation
        self.page.setDisabled(True)
        self.message("Finishing the current check…")
        self.stop.set()

    def finished(self):
        self.busy = False
        self.stop = None
        callback, self.after_stop = self.after_stop, None
        (callback or self.home)()

    def notify(self, text):
        if self.view == "home" and not self.busy:
            self.message(text)
        if self.last_notice != text:
            self.icon.showMessage("Spotify Azan", text)
            self.last_notice = text


class SchedulerErrors(logging.Handler):
    def emit(self, record):
        window.warning.emit("A check failed. Verify your location and connection. Retrying automatically.")


def check_local():
    """Read-only diagnostic for packaged WinRT and Core Audio access."""
    from windows.local import LocalPlayback, spotify_session
    result = [1]

    def probe():
        player = LocalPlayback(threading.Event())
        try:
            player.connect()
            session = spotify_session(player.manager)
            if not session:
                result[0] = 2
                return
            player.arm(session)
            result[0] = 0 if player.pending and player.valid(player.pending) else 3
        finally:
            player.close()

    worker = threading.Thread(target=probe, daemon=True)
    worker.start()
    worker.join(20)
    return result[0]


if __name__ == "__main__":
    if sys.argv[1:] == ["--check-local"]:
        sys.exit(check_local())
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW.restype = ctypes.c_void_p
    mutex = kernel.CreateMutexW(None, False, "Local\\SpotifyAzanDesktop")
    duplicate = ctypes.get_last_error() == 183
    app = QApplication([])
    app.setStyle("Fusion")
    app.setStyleSheet(STYLE)
    app.setQuitOnLastWindowClosed(False)
    if duplicate:
        QMessageBox.information(None, "Spotify Azan", "Already running. Open Spotify Azan from the system tray.")
    else:
        window = App()
        azan.auth_notice = window.warning.emit
        azan.LOG.addHandler(SchedulerErrors(logging.ERROR))
        window.show()
        app.exec()
