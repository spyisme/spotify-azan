"""Local prayer times and country choices shared by setup and settings."""
import datetime as dt
from importlib.resources import files
from math import ceil
from zoneinfo import ZoneInfo, available_timezones


def countries():
    def rows(name):
        data = files("tzdata.zoneinfo").joinpath(name).read_text(encoding="utf-8")
        return [line.split("\t") for line in data.splitlines() if line and not line.startswith("#")]

    names = dict(rows("iso3166.tab"))
    zones = {}
    for code, _, zone, *_ in rows("zone.tab"):
        zones.setdefault(names[code], []).append(zone)
    return zones


def normalize(settings):
    result = dict(settings)
    for key in ("country", "city", "zone"):
        if not result.get(key, "").strip():
            raise ValueError("Choose your country, city and time zone.")
    if result["zone"] not in available_timezones():
        raise ValueError("Choose a time zone from the list.")
    for field in ("before", "after", "method"):
        if not result[field].isdigit() or int(result[field]) > 999:
            raise ValueError("Enter whole numbers from 0 to 999.")
    if int(result["before"]) + int(result["after"]) == 0:
        raise ValueError("Choose a break of at least one minute.")
    return result


def upcoming(now, days):
    """Use elapsed seconds across clock changes and the next day's actual schedule."""
    candidates = []
    for day, timings in days.items():
        for name, clock in timings.items():
            at = dt.datetime.combine(day, dt.time.fromisoformat(clock), now.tzinfo)
            remaining = ceil(at.timestamp() - now.timestamp())
            if remaining > 0:
                candidates.append((remaining, name, at))
    if not candidates:
        return None
    seconds, name, at = min(candidates)
    hours, rest = divmod(seconds, 3600)
    minutes, seconds = divmod(rest, 60)
    return name, at, f"{hours}:{minutes:02d}:{seconds:02d}"
