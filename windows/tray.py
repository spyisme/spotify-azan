"""Windows desktop host for the same scheduler used by the Linux service."""
import ctypes
import logging
import os
from pathlib import Path
import queue
import re
import subprocess
import threading
import tkinter as tk
from tkinter import ttk, messagebox
import webbrowser
from zoneinfo import ZoneInfo, available_timezones

from PIL import Image, ImageTk
import pystray

HOME = Path(os.environ["LOCALAPPDATA"]) / "SpotifyAzan"
os.environ["AZAN_STATE_DIR"] = str(HOME)
from app import azan

SETTINGS = HOME / "settings.json"
ICON = Path(__file__).with_name("azan.ico")
BG, PANEL, WHITE, MUTED, MINT = "#102421", "#203933", "#f6faf6", "#b9d1c9", "#69edb7"


class App:
    def __init__(self, root):
        self.root = root
        root.title("Spotify Azan")
        root.iconbitmap(str(ICON))
        root.configure(bg=BG)
        root.resizable(False, False)
        self.events = queue.Queue()
        self.worker = self.pair_proc = self.stop = None
        self.saved = azan.load(SETTINGS, {})
        self.inputs = {}
        self.controls = []
        self.photo = ImageTk.PhotoImage(Image.open(ICON).resize((44, 44)))
        body = tk.Frame(root, bg=BG, padx=24, pady=18)
        body.pack()
        body.columnconfigure((0, 1, 2), weight=1, uniform="fields")
        tk.Label(body, text="  Spotify Azan", image=self.photo, compound="left",
                 bg=BG, fg=WHITE, font=("Segoe UI", 19, "bold")).grid(row=0, columnspan=2, sticky="w")
        self.badge = tk.Label(body, text="SETUP", bg=PANEL, fg=MINT, padx=12, pady=5,
                              font=("Segoe UI", 9, "bold"))
        self.badge.grid(row=0, column=2, sticky="e")
        self.field(body, 1, 0, "Client ID", "client", "", 3)
        self.button(body, 3, 0, "Developer dashboard", lambda: webbrowser.open("https://developer.spotify.com/dashboard"))
        self.sign = self.button(body, 3, 1, "Sign in", self.sign_in)
        self.link = self.button(body, 3, 2, "Pair", self.pair)
        self.field(body, 4, 0, "City", "city", "Cairo")
        self.field(body, 4, 1, "Country", "country", "Egypt")
        self.field(body, 4, 2, "Time zone", "zone", "Africa/Cairo")
        self.field(body, 6, 0, "Minutes before", "before", "1")
        self.field(body, 6, 1, "Minutes after", "after", "5")
        self.field(body, 6, 2, "AlAdhan method", "method", "5")
        self.times = tk.StringVar(value="Today’s prayer times will appear here.")
        tk.Label(body, textvariable=self.times, bg=PANEL, fg=WHITE, pady=12,
                 font=("Segoe UI", 10)).grid(row=8, columnspan=3, sticky="ew", pady=(16, 8))
        self.status = tk.StringVar(value="Set the Web API redirect URI to " + azan.REDIRECT + " in your Spotify app.")
        tk.Label(body, textvariable=self.status, wraplength=505, height=2, justify="left",
                 anchor="w", bg=BG, fg=MUTED, font=("Segoe UI", 10)).grid(row=9, columnspan=3, sticky="ew")
        self.action = self.button(body, 10, 0, "Start", self.toggle, 2)
        self.action.configure(bg=MINT, fg=BG)
        self.button(body, 10, 2, "Hide to tray", root.withdraw)
        self.controls = self.controls[:-2]
        root.protocol("WM_DELETE_WINDOW", root.withdraw)
        self.icon = pystray.Icon("SpotifyAzan", Image.open(ICON), "Spotify Azan",
            menu=pystray.Menu(
                pystray.MenuItem("Open Spotify Azan", lambda: self.post(self.show), default=True),
                pystray.MenuItem(lambda item: self.action_name, lambda: self.post(self.toggle)),
                pystray.MenuItem("Quit", lambda: self.post(self.quit))))
        self.action_name = "Start"
        self.icon.run_detached()
        self.refresh()
        root.after(100, self.poll)
        if self.saved.get("enabled") and self.ready():
            self.toggle()

    def field(self, body, row, col, title, key, default, span=1):
        tk.Label(body, text=title, bg=BG, fg=MUTED, font=("Segoe UI", 10)).grid(
            row=row, column=col, sticky="w", pady=(10, 3))
        var = tk.StringVar(value=self.saved.get(key, default))
        self.inputs[key] = var
        if key == "zone":
            entry = ttk.Combobox(body, textvariable=var, values=sorted(available_timezones()), width=17)
        else:
            entry = tk.Entry(body, textvariable=var, width=17, relief="flat", bg=PANEL,
                             insertbackground=WHITE, fg=WHITE, disabledbackground=PANEL, disabledforeground=MUTED)
        entry.configure(font=("Segoe UI", 10))
        entry.grid(row=row+1, column=col, columnspan=span, sticky="ew", padx=3, ipady=6)
        self.controls.append(entry)

    def button(self, body, row, col, text, command, span=1):
        b = tk.Button(body, text=text, command=command, bg=PANEL, fg=WHITE, activebackground=MINT,
                      relief="flat", cursor="hand2", pady=8, font=("Segoe UI", 10, "bold"))
        b.grid(row=row, column=col, columnspan=span, sticky="ew", padx=3, pady=(10, 0))
        self.controls.append(b)
        return b

    def post(self, callback, *args):
        self.events.put((callback, args))

    def poll(self):
        while not self.events.empty():
            callback, args = self.events.get()
            callback(*args)
        self.root.after(100, self.poll)

    def show(self):
        self.root.deiconify()
        self.root.lift()
        self.root.focus_force()

    def ready(self):
        return (azan.TOKEN_FILE.exists() and azan.CONNECT_FILE.exists()
                and self.saved.get("linked") == self.inputs["client"].get().strip())

    def refresh(self):
        busy = self.worker is not None
        running = self.stop is not None
        for widget in self.controls:
            widget.configure(state="disabled" if busy else "normal")
        self.action_name = "Stop" if running else "Start"
        self.action.configure(text=self.action_name, state="normal" if running or not busy else "disabled")
        label = "RUNNING" if running else "WAITING" if busy else "READY" if self.ready() else "SETUP"
        self.badge.configure(text=label)
        self.icon.title = "Spotify Azan · " + label.title()
        self.icon.update_menu()
        self.sign.configure(text="Sign in again" if azan.TOKEN_FILE.exists() else "Sign in")
        self.link.configure(text="Pair again" if azan.CONNECT_FILE.exists() else "Pair")

    def save(self, enabled=False):
        self.saved.update({key: v.get().strip() for key, v in self.inputs.items()}, enabled=enabled)
        azan.atomic_json(SETTINGS, self.saved)
        os.environ["SPOTIFY_CLIENT_ID"] = self.saved["client"]

    def start_task(self, fn, success):
        def work():
            try:
                fn()
            except Exception as exc:
                self.post(self.finish, "Could not complete this step. Check your connection and try again.", None)
                azan.LOG.error("Task failed (%s)", type(exc).__name__)
            else:
                self.post(self.finish, success, fn)
        self.worker = threading.Thread(target=work, daemon=True)
        self.refresh()
        self.worker.start()

    def finish(self, text, fn):
        if fn == self.authorize:
            self.saved["linked"] = self.saved["client"]
            self.save()
            azan.rejected_refresh = None
        self.worker = self.stop = None
        self.status.set(text)
        self.refresh()

    def sign_in(self):
        if not re.fullmatch(r"[A-Za-z0-9]+", self.inputs["client"].get().strip()):
            self.status.set("Copy the Client ID from your Spotify Developer Dashboard.")
            return
        self.save()
        self.status.set("Approve Spotify access in your browser within three minutes.")
        self.start_task(self.authorize, "Signed in. Pair the same account to check your audio output.")

    def authorize(self):
        azan.auth(webbrowser.open)

    def pair(self):
        self.save()
        self.status.set("Requesting a pairing code…")
        self.start_task(self.pair_device, "Pairing saved. Choose your location and press Start.")

    def pair_device(self):
        with subprocess.Popen([azan.HELPER, "pair", azan.CONNECT_FILE], stderr=subprocess.PIPE,
                              text=True, creationflags=azan.HELPER_FLAGS) as proc:
            self.pair_proc = proc
            try:
                line = proc.stderr.readline()
                code = re.search(r"with code ([A-Za-z0-9-]+)", line)
                if not code:
                    raise RuntimeError("Pairing failed")
                self.post(self.status.set, "Enter code  " + code[1] + "  at spotify.com/pair. Use the same account.")
                webbrowser.open("https://spotify.com/pair")
                if proc.wait():
                    raise RuntimeError("Pairing declined")
            finally:
                self.pair_proc = None

    def toggle(self):
        if self.stop:
            self.save(False)
            self.stop.set()
            self.status.set("Stopping after the current check…")
            return
        if self.worker:
            return
        self.show()
        if not self.ready():
            self.status.set("Sign in and pair Spotify with the same account first.")
            return
        self.save()
        s = self.saved
        try:
            zone = ZoneInfo(s["zone"])
            before, after, method = (int(s[k]) for k in ("before", "after", "method"))
            if not s["city"] or not s["country"] or min(before, after, method) < 0 or before + after == 0:
                raise ValueError
        except (ValueError, KeyError):
            self.status.set("Check your city, country, time zone, method number and break length.")
            return
        azan.CITY, azan.COUNTRY, azan.TZ = s["city"], s["country"], zone
        azan.BEFORE, azan.AFTER, azan.METHOD = before, after, method
        self.save(True)
        self.stop = threading.Event()
        self.status.set("Loading prayer times…")
        self.start_task(self.schedule, "Stopped. Press Start to resume scheduling.")

    def schedule(self):
        try:
            azan.run(self.stop, lambda times: self.post(self.display_times, times))
        finally:
            azan.observer.close()

    def display_times(self, times):
        self.times.set("     ".join(f"{p} {t}" for p, t in times.items()))
        self.status.set("Active in " + azan.CITY + ". Close this window to keep running in the tray.")

    def notice(self, text):
        self.status.set(text)
        self.icon.notify(text, "Spotify Azan")

    def quit(self):
        if self.stop:
            self.stop.set()
        if self.pair_proc:
            self.pair_proc.kill()
        self.icon.stop()
        self.root.destroy()


class SchedulerErrors(logging.Handler):
    def emit(self, record):
        app.post(app.status.set, "A check failed. Verify your settings and internet connection. Retrying automatically.")


if __name__ == "__main__":
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW.restype = ctypes.c_void_p
    mutex = kernel.CreateMutexW(None, False, "Local\\SpotifyAzanDesktop")
    if ctypes.get_last_error() == 183:
        messagebox.showinfo("Spotify Azan", "Already running. Open Spotify Azan from the system tray.")
    else:
        ctypes.windll.user32.SetProcessDPIAware()
        root = tk.Tk()
        app = App(root)
        azan.auth_notice = lambda text: app.post(app.notice, text)
        azan.LOG.addHandler(SchedulerErrors(logging.ERROR))
        root.mainloop()
