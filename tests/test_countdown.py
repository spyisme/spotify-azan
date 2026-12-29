import datetime as dt
import unittest


class CountdownTests(unittest.TestCase):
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
