const MIN = 60_000;
const PRAYERS = ["Fajr", "Dhuhr", "Asr", "Maghrib", "Isha"];

export const defaults = {
  country: "Egypt", city: "Cairo", zone: "Africa/Cairo", method: 5,
  before: 1, after: 5, resume: false, enabled: false, client: ""
};

export function log(state, message) {
  state.logs.unshift({ time: Date.now(), message });
  state.logs.length = Math.min(state.logs.length, 50);
}

export function dayAt(now, zone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(now);
  const fields = Object.fromEntries(parts.map(p => [p.type,p.value]));
  return [fields.year, fields.month, fields.day].join("-");
}

export async function loadDay(settings, day, request = fetch) {
  const {country,city,zone,method} = settings;
  const params = new URLSearchParams({ country, city, method, timezonestring:zone, iso8601:"true" });
  const path = day.split("-").reverse().join("-");
  const response = await request("https://api.aladhan.com/v1/timingsByCity/" + path + "?" + params,
    {signal: AbortSignal.timeout(7000), redirect:"manual"});
  if (!response.ok) throw Error("Prayer lookup failed");
  const json = await response.json();
  const timings = json.data?.timings;
  if (json.code !== 200 || !timings) throw Error("Missing timings");
  const list = PRAYERS.map(name => {
    const time = timings[name];
    const at = Date.parse(time);
    if (!Number.isFinite(at) || !time.startsWith(day+"T") || !/(Z|[+-]\d\d:\d\d)$/.test(time))
      throw Error("Invalid time");
    return {name, at, key:day+"/"+name};
  });
  if (list.some((p,i) => i && p.at <= list[i-1].at)) throw Error("Invalid order");
  return list;
}

export async function refreshDays(state, now, request = fetch) {
  const today = dayAt(now,state.settings.zone);
  const midnight = Date.parse(today+"T00:00:00Z");
  const day = offset => new Date(midnight+offset*86400000).toISOString().slice(0,10);
  for (const key of Object.keys(state.days)) if (key < day(-1) || key > day(1)) delete state.days[key];
  for (const date of [today,day(1)]) {
    if (!state.days[date]) state.days[date] = await loadDay(state.settings,date,request);
  }
}

export function activeDevice(player) {
  const d = player?.device;
  return d?.is_active === true && d.is_restricted === false &&
    typeof d.id === "string" && d.id.trim() ? d.id : null;
}

export function cancel(state, reason) {
  if (state.ticket) log(state, state.ticket.name + " · " + reason);
  state.ticket = null;
}

// Called under the D1 lease. Commit before sending a command, so a crash,
// duplicate trigger or uncertain HTTP response cannot replay a resume.
export async function tick(state, now, api, commit, clock = Date.now) {
  const {enabled, before, after, resume} = state.settings;
  if (!enabled) return cancel(state,"Scheduling stopped");
  const slot = Math.floor(now / MIN);
  const times = Object.values(state.days).flat().sort((a,b)=>a.at-b.at);
  const current = times.filter(t => now >= t.at-before*MIN && now < t.at+after*MIN).at(-1);
  const t = state.ticket;
  if (t) {
    if (!resume || (current && current.key !== t.key) || slot > t.lastSlot+1 ||
        now >= t.end+MIN || now < t.start) {
      cancel(state,"Resume cancelled after a missed check or schedule change");
    } else if (slot <= t.lastSlot) {
      return;
    } else {
      // A failed check consumes the ticket, even if the next check would match.
      state.ticket = null;
      await commit();
      const player = await api.player();
      if (player?.is_playing !== false || activeDevice(player) !== t.device ||
          (t.track && player.item?.uri !== t.track)) {
        log(state,t.name+" · Resume cancelled. Playback or device changed or unavailable.");
      } else if (now >= t.end) {
        if (clock() >= t.end+MIN) return log(state,t.name+" · Missed resume window");
        await api.command("play",t.device);
        log(state,t.name+" · Resume requested on the original device");
      } else {
        state.ticket = {...t,lastSlot:slot};
      }
      return;
    }
  }
  if (!current || state.done.includes(current.key)) return;
  const end = current.at+after*MIN;
  const player = await api.player();
  if (player?.is_playing !== true) return;
  const device = activeDevice(player);
  if (!device) return log(state,current.name+" · No active, controllable device");
  state.done = [...state.done.slice(-14),current.key];
  await commit();
  if (clock() >= end) return log(state,current.name+" · Pause window ended");
  await api.command("pause",device);
  log(state,current.name+(resume ? " · Pause accepted. Checking playback each minute." : " · Pause accepted. Resume manually."));
  if (resume && clock() < end) {
    state.ticket = {key:current.key, name:current.name, device, track:player.item?.uri || null,
                    start:now, end, lastSlot:slot};
  }
  return current;
}


// Only an outstanding resume needs consecutive minute checks.
export function nextWake(state, now) {
  const {enabled,before} = state.settings;
  if (!enabled || !state.credentials) return null;
  const slot = Math.floor(now/MIN)*MIN;
  let next = Infinity;
  if (state.ticket) next = Math.max(slot,(state.ticket.lastSlot+1)*MIN);
  for (const prayer of Object.values(state.days).flat()) {
    if (state.done.includes(prayer.key)) continue;
    for (const time of [prayer.at-5*MIN,prayer.at-before*MIN]) {
      if (time>=slot && time>(state.lastTick ?? 0)) next = Math.min(next,time);
    }
  }
  // Recover from a stale cache or a failed lookup without all-day polling.
  if (!Number.isFinite(next) || state.lookupFailed) next=Math.min(next,slot+15*MIN);
  return next;
}
