import {latestRelease} from "./release-client.js";
import {version} from "./version.js";
import {open,seal} from "./spotify.js";

const day=86400000;
const hookPattern=/^https:\/\/api\.cloudflare\.com\/client\/v4\/workers\/builds\/deploy_hooks\/[\w-]+$/;

// A separate instance of PrayerClock owns this alarm and its encrypted deploy hook.
export async function updates(clock,{action,hook},request=fetch) {
  const store=clock.ctx.storage;
  const state=await store.get("updates") || {};
  const now=Date.now();
  const managed=clock.env.AZAN_UPDATE_HOOK;
  const canEnable=typeof managed==="string" && hookPattern.test(managed);
  if (canEnable && action==="status" && !state.hook && !state.disabled) {
    state.hook=await seal(managed,await clock.tokenKey());
    await store.put("updates",state);
    await store.setAlarm(now+60000);
  }
  if (canEnable && action==="restore") {
    action="enable";
    hook=managed;
  }
  const fail=(error,status=400)=>Response.json({error},{status});
  if (action==="enable") {
    if (typeof hook!=="string" || hook.length>512 || !hookPattern.test(hook))
      return fail("Paste the Cloudflare Workers Builds deploy hook URL.");
    delete state.disabled;
    state.hook=await seal(hook,await clock.tokenKey());
    delete state.queued;
    delete state.error;
    await store.put("updates",state);
    await store.setAlarm(now+60000);
  } else if (action==="disable") {
    state.disabled=true;
    delete state.hook;
    delete state.error;
    await store.put("updates",state);
    await store.deleteAlarm();
  } else if (["status","check","install","daily"].includes(action)) {
    if (action==="daily") {
      if (!state.hook) return Response.json({});
      await store.setAlarm(now+day);
    }
    if (action==="install" && !state.hook) return fail("Set up a deploy hook first.");
    if (action!=="status" || !state.checked || now-state.checked>=day) {
      state.checked=now;
      try {
        const release=await latestRelease(request);
        state.latest=release.version;
        delete state.error;
      } catch (error) {
        const detail=String(error?.message || error).replace(/[\r\n]+/g," ").slice(0,120);
        state.error="Update check failed: "+detail;
        state.errorAt=now;
        console.warn("Spotify Azan update check failed",detail);
      }
      // A misconfigured build command can redeploy the old version indefinitely.
      // Request each release once automatically, then allow an explicit retry.
      const retry=action==="install" && now-state.sent>=600000;
      if (!state.error && state.latest>version && ["daily","install"].includes(action) &&
          (state.queued!==state.latest || retry)) {
        try {
          const url=await open(state.hook,await clock.tokenKey());
          const res=await request(url,{method:"POST",redirect:"manual",signal:AbortSignal.timeout(7000)});
          if (res.status>=300 && res.status<400) throw Error("Deploy hook redirected");
          if (!res.ok || (await res.json()).success!==true) throw Error();
          state.queued=state.latest;
          state.sent=now;
        } catch (error) {
          const detail=String(error?.message || error).replace(/[\r\n]+/g," ").slice(0,120);
          state.error="Auto-update failed: "+detail;
          state.errorAt=now;
          console.warn("Spotify Azan auto-update failed",detail);
        }
      }
      await store.put("updates",state);
    }
  } else return fail("Unknown update action.");
  const pending=state.queued>version && state.queued===state.latest;
  return Response.json({version,latest:state.latest,checked:state.checked,enabled:!!state.hook,canEnable,
    queued:pending && now-state.sent<600000 ? state.queued : null,
    problem:state.error || (pending && now-state.sent>=600000 ?
      "The requested version is not running yet. Check Cloudflare Builds before retrying." : null)});
}
