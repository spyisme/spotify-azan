import {activeDevice} from "./schedule.js";

const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));

function blocked(s,now) {
  if (s.ticket) return true;
  const {enabled,before,after} = s.settings;
  return enabled && Object.values(s.days).flat().some(({at})=>
    now >= at-before*60000-30000 && now < at+after*60000+60000);
}

export async function playbackTest(s,action,api,commit,wait=sleep) {
  const started = Date.now();
  if (blocked(s,started)) return "Try again outside the prayer break.";
  let ticket = s.testPause;
  // Never let a failed verification or interrupted request leave a reusable play command.
  s.testPause = null;
  await commit();
  if (action==="resume") {
    if (!ticket || started>=ticket.expires) return "Use Test pause first. Test pauses expire after two minutes.";
  } else {
    const player = await api.player();
    const device = activeDevice(player);
    if (!device || player.is_playing!==true) return "Start playing Spotify on one device first.";
    if (blocked(s,Date.now())) return "Try again outside the prayer break.";
    await api.command("pause",device);
    const pausedAt = Date.now();
    ticket = {device,track:player.item?.uri || null,expires:pausedAt+(action==="cycle"?15000:120000)};
    if (action==="pause") {
      s.testPause = ticket;
      return "Pause requested. Use Test resume within two minutes.";
    }
    await wait(5000);
  }
  const current = await api.player();
  if (Date.now()>=ticket.expires || blocked(s,Date.now()) ||
      current?.is_playing!==false || activeDevice(current)!==ticket.device ||
      (ticket.track && current.item?.uri!==ticket.track)) {
    return "Skipped resume. Playback or device changed, verification failed or the test expired.";
  }
  await api.command("play",ticket.device);
  return action==="cycle" ? "Five-second pause complete. Resume requested on the same device." :
    "Resume requested on the same device.";
}
