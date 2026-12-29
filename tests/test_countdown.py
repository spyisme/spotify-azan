import datetime as dt
import unittest
from zoneinfo import ZoneInfo

from windows.schedule import upcoming


class CountdownTests(unittest.TestCase):
    def test_second_precision(self):
        now = dt.datetime(2026, 12, 29, 9, 39, 29, tzinfo=ZoneInfo("Africa/Cairo"))
        times = {now.date(): {"Fajr": "05:12", "Dhuhr": "12:00"}}
        name, _, clock = upcoming(now, times)
        self.assertEqual((name, clock), ("Dhuhr", "2:20:31"))

    def test_at_isha_uses_tomorrows_actual_fajr(self):
        now = dt.datetime(2026, 12, 29, 18, 30, tzinfo=dt.timezone.utc)
        tomorrow = now.date() + dt.timedelta(days=1)
        days = {now.date(): {"Fajr": "05:11", "Isha": "18:30"}}
        self.assertIsNone(upcoming(now, days))
        days[tomorrow] = {"Fajr": "05:13"}
        name, at, clock = upcoming(now, days)
        self.assertEqual((name, at.date(), clock), ("Fajr", tomorrow, "10:43:00"))
        self.assertEqual(upcoming(now + dt.timedelta(hours=6), days)[2], "4:43:00")

    def test_clock_change(self):
        now = dt.datetime(2026, 3, 8, 1, 30, tzinfo=ZoneInfo("America/New_York"))
        self.assertEqual(upcoming(now, {now.date(): {"Fajr": "03:30"}})[2], "1:00:00")

    def test_scheduler_fetches_tomorrow_after_isha(self):
        from threading import Event
        from unittest.mock import patch
        from app import azan

        stop = Event()
        today = dt.date(2027, 1, 1)
        tomorrow = today + dt.timedelta(days=1)
        received = {}

        def receive(day, values):
            received[day] = values
            stop.set()

        def schedule(day):
            return {"Fajr": "05:00", "Isha": "18:30"} if day == today else {"Fajr": "05:02"}

        with (patch.object(azan.dt, 'datetime', wraps=dt.datetime) as clock,
              patch.object(azan, 'prayer_times', side_effect=schedule),
              patch.object(azan, 'check_logins'), patch.object(azan, 'tick')):
            clock.now.return_value = clock.combine(today, dt.time(23, 59), azan.TZ)
            stop.wait = lambda _: stop.set()
            azan.run(stop, on_tomorrow=receive)
        self.assertEqual(received, {tomorrow: {"Fajr": "05:02"}})
