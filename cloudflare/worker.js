import zones from "../windows/zones.json" with {type:"json"};
import {defaults, refreshDays, tick, log, cancel, activeDevice} from "./schedule.js";
import {begin, complete, random, bytes, encode, spotify, SpotifyError} from "./spotify.js";
import {playbackTest} from "./playback-test.js";

const reply = (value,status=200,headers={}) => Response.json(value,{status,headers:{
  "Cache-Control":"no-store","Referrer-Policy":"no-referrer",...headers
}});
const fail = (message,status=400) => reply({error:message},status);
const initial = () => ({settings:{...defaults},days:{},done:[],logs:[],ticket:null});
const query = "SELECT data FROM app WHERE id=1";

async function read(db) {
  let row;
  try { row = await db.prepare(query).first(); }
  catch (err) {
    if (!String(err).includes("no such table")) throw err;
    await db.prepare("CREATE TABLE IF NOT EXISTS app (id INTEGER PRIMARY KEY, data TEXT NOT NULL, owner TEXT, until_ms INTEGER DEFAULT 0)").run();
  }
  if (!row) {
    await db.prepare("INSERT OR IGNORE INTO app(id,data) VALUES (1,?)").bind(JSON.stringify(initial())).run();
    row = await db.prepare(query).first();
  }
  return JSON.parse(row.data);
}

// Serialize cron and dashboard writes. The owner check fences a timed-out invocation.
async function exclusive(db, task) {
  await read(db);
  const id = random(), now = Date.now();
  const row = await db.prepare("UPDATE app SET owner=?,until_ms=? WHERE id=1 AND until_ms<=? RETURNING data")
    .bind(id,now+55000,now).first();
  if (!row) return fail("A check is in progress. Try again shortly.",409);
  const state = JSON.parse(row.data);
  const commit = async (release=false) => {
    const result = await db.prepare("UPDATE app SET data=?,until_ms=? WHERE id=1 AND owner=? AND until_ms>?")
      .bind(JSON.stringify(state),release ? 0 : now+55000,id,Date.now()).run();
    if (!result.meta.changes) throw Error("Lease expired");
  };
  try { return await task(state,commit); }
  finally { await commit(true); }
}

function view(s) {
  return {settings:s.settings, connected:!!s.credentials, logs:s.logs, lastTick:s.lastTick,
    pending:s.ticket?.end || null, times:Object.values(s.days).flat().sort((a,b)=>a.at-b.at)};
}

function validate(data) {
  const s = Object.fromEntries(Object.keys(defaults).map(k=>[k,data[k]]));
  if (typeof s.country!=="string" || !Object.hasOwn(zones,s.country) || !zones[s.country].includes(s.zone) ||
      typeof s.city!=="string" || !s.city.trim() || s.city.length>100 ||
      typeof s.client!=="string" || !/^[a-zA-Z0-9]{32}$/.test(s.client) ||
      ![s.before,s.after,s.method].every(n=>Number.isInteger(n) && n>=0 && n<=99) ||
      s.before+s.after<1 || typeof s.resume!=="boolean" || typeof s.enabled!=="boolean") return null;
  s.city = s.city.trim();
  return s;
}

async function handle(req,env) {
  const url = new URL(req.url), path = url.pathname;
  if (!env.ADMIN_KEY || env.ADMIN_KEY.length<24 || env.ADMIN_KEY.trim().length<24)
    return fail("Set ADMIN_KEY to a private random password of at least 24 characters in Cloudflare Worker secrets.",503);
  const local = url.protocol==="http:" && ["localhost","127.0.0.1"].includes(url.hostname);
  if (!local && url.protocol!=="https:") return fail("Use HTTPS.",403);
  const cookie = local ? "azan" : "__Host-azan";
  const session = req.headers.get("Cookie")?.split(/; */).find(t=>t.startsWith(cookie+"="))?.slice(cookie.length+1);
  const cookieHeader = value => ({"Set-Cookie":cookie+"="+value+"; HttpOnly; SameSite=Lax; Path=/; Max-Age="+
    (value ? 604800 : 0)+(local?"":"; Secure")});
  const key = await crypto.subtle.importKey("raw",bytes(env.ADMIN_KEY),
    {name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
  const sign = async text => encode(await crypto.subtle.sign("HMAC",key,bytes(text)));
  const post = req.method==="POST";
  if (post && (req.headers.get("Origin")!==url.origin ||
      req.headers.get("Content-Type")!=="application/json")) return fail("Invalid request.",403);
  if (post && path==="/api/login") {
    const {key:input} = await req.json();
    if (typeof input!=="string" || input.length>1024 || await sign("login:"+input)!==await sign("login:"+env.ADMIN_KEY))
      return fail("Incorrect owner key.",401);
    const text = (Date.now()+604800000)+"."+random();
    return reply({ok:true},200,cookieHeader(text+"."+await sign("session:"+text)));
  }
  const [expires,nonce,sig] = session?.split(".") || [];
  if (!nonce || !(Number(expires)>Date.now()) || sig!==await sign("session:"+expires+"."+nonce))
    return fail("Sign in with your owner key.",401);
  if (post && path==="/api/logout") return reply({ok:true},200,cookieHeader(""));
  if (req.method==="GET" && path==="/api/status") return reply(view(await read(env.DB)));
  if (req.method==="GET" && path==="/api/zones") return reply(zones);
  if (post && path==="/api/test") {
    const {action} = await req.json();
    if (!["pause","resume","cycle"].includes(action)) return fail("Unknown test.");
    return exclusive(env.DB,async (state,commit)=>{
      if (!state.credentials) return fail("Connect Spotify first.");
      try {
        const result = await playbackTest(state,action,spotify(state,env.ADMIN_KEY,commit),commit);
        log(state,"Playback test · "+result);
        return reply({result});
      } catch (e) {
        const message = e instanceof SpotifyError ? e.message : "Test failed. Check Spotify before trying again.";
        log(state,"Playback test · "+message);
        return fail(message,502);
      }
    });
  }
  if (post && path==="/api/check") {
    return exclusive(env.DB,async (state,commit)=>{
      if (!state.credentials) return fail("Connect Spotify first.");
      try {
        const player = await spotify(state,env.ADMIN_KEY,commit).player();
        const result = !player ? "Spotify connected. No active playback session." :
          !activeDevice(player) ? "Spotify connected. No controllable device." :
          player.is_playing ? "Spotify is playing on an active device." :
          "Spotify is paused on an active device.";
        log(state,result);
        return reply({result});
      } catch (e) {
        const message = e instanceof SpotifyError ? e.message : "Spotify check failed. Try again.";
        log(state,message);
        return fail(message,502);
      }
    });
  }
  if (req.method==="GET" && path==="/callback") {
    return exclusive(env.DB,async state=>{
      let status = "connected";
      try {
        await complete(state,url,session,env.ADMIN_KEY);
        state.testPause = null;
        cancel(state,"Spotify reconnected");
        state.settings.enabled = false;
        log(state,"Spotify connected. Enable scheduling when ready.");
      } catch {
        status = "failed";
        log(state,"Spotify sign-in failed or expired. Try again.");
      }
      return new Response(null,{status:303,headers:{Location:"/?spotify="+status,
        "Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
    });
  }
  if (!post || !["/api/save","/api/connect","/api/disconnect"].includes(path)) return fail("Not found.",404);
  const data = await req.json();
  return exclusive(env.DB,async state=>{
    if (path==="/api/disconnect") {
      cancel(state,"Spotify disconnected");
      state.credentials = state.auth = null;
      state.testPause = null;
      state.settings.enabled = false;
      log(state,"Disconnected Spotify and removed the saved authorization.");
    } else if (path==="/api/connect") {
      if (!state.settings.client) return fail("Save your Client ID first.");
      return reply({url:await begin(state,url.origin,session)});
    } else {
      const next = validate(data);
      if (!next) return fail("Check your Client ID, location and timing. The pause must last at least one minute.");
      const prev = state.settings;
      if (["city","country","zone","method"].some(k=>next[k]!==prev[k]) ||
          !Object.values(state.days).flat().some(p=>p.at>Date.now())) {
        const draft = {settings:next,days:{}};
        try { await refreshDays(draft,Date.now()); }
        catch { return fail("Could not load prayer times. Check your city and method, then try again."); }
        state.days = draft.days;
      }
      if (prev.client!==next.client) state.credentials = state.auth = null;
      if (!state.credentials) next.enabled = false;
      cancel(state,"Settings changed");
      state.testPause = null;
      state.settings = next;
      log(state,next.enabled ? "Settings saved. Scheduling enabled." : "Settings saved. Scheduling off.");
    }
    return reply(view(state));
  });
}

export async function scheduled(event,env) {
  event.noRetry();
  if (!env.ADMIN_KEY || env.ADMIN_KEY.length<24) return;
  const saved = await read(env.DB);
  if (!saved.settings.enabled || !saved.credentials) return;
  await exclusive(env.DB,async (s,commit)=>{
    if (!s.settings.enabled || !s.credentials || s.lastTick>=event.scheduledTime) return;
    s.lastTick = event.scheduledTime;
    try {
      await refreshDays(s,Date.now());
      s.lookupFailed = false;
    } catch {
      if (!s.lookupFailed) log(s,"Prayer time lookup failed. Retrying next minute.");
      s.lookupFailed = true;
    }
    if (Date.now()-event.scheduledTime>=60000) return cancel(s,"Delayed schedule check");
    try {
      await tick(s,Date.now(),spotify(s,env.ADMIN_KEY,commit),commit);
    } catch (e) {
      cancel(s,"Playback could not be verified");
      log(s,e instanceof SpotifyError ? e.message : "Check failed. No automatic resume for this pause.");
    }
  });
}

export default {
  async fetch(request,env) {
    try { return await handle(request,env); }
    catch { return fail("Could not complete the request. Please retry.",500); }
  },
  scheduled
};
