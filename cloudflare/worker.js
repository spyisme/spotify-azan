import {version} from "./version.js";
import {latestRelease} from "./release-client.js";
import zones from "../windows/zones.json" with {type:"json"};
import {defaults, loadDay, nextWake, refreshDays, tick, log, cancel, activeDevice} from "./schedule.js";
import {begin, complete, random, spotify, SpotifyError, open, seal} from "./spotify.js";
import {validateWebhook, sendWebhook} from "./webhook.js";
import {playbackTest} from "./playback-test.js";
import {accessPage} from "./access-page.js";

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

// Serialize alarm and dashboard writes. The owner check fences a timed-out invocation.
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

// Older installations with a saved Client ID already used the settings page.
const needsSetup = state => state.setupPending ?? !state.settings.client;
const validClient = id => typeof id==="string" && /^[a-zA-Z0-9]{32}$/.test(id);

function view(s) {
  return {settings:s.settings, setupPending:needsSetup(s), connected:!!s.credentials, logs:s.logs, lastTick:s.lastTick,
    pending:s.ticket?.end || null, times:Object.values(s.days).flat().sort((a,b)=>a.at-b.at)};
}

function validate(data) {
  const s = Object.fromEntries(Object.keys(defaults).map(k=>[k,data[k]]));
  if (typeof s.country!=="string" || !Object.hasOwn(zones,s.country) || !zones[s.country].includes(s.zone) ||
      typeof s.city!=="string" || !s.city.trim() || s.city.length>100 ||
      !validClient(s.client) ||
      ![s.before,s.after,s.method].every(n=>Number.isInteger(n) && n>=0 && n<=99) ||
      s.before+s.after<1 || typeof s.resume!=="boolean" || typeof s.enabled!=="boolean") return null;
  s.city = s.city.trim();
  return s;
}

async function handle(req,env,email) {
  const url = new URL(req.url), path = url.pathname;
  const local = url.protocol==="http:" && ["localhost","127.0.0.1"].includes(url.hostname);
  if (!local && url.protocol!=="https:") return fail("Use HTTPS.",403);
  const cookie=local?"azan-pkce":"__Host-azan-pkce";
  const pkceCookie=value=>cookie+"="+value+"; HttpOnly; SameSite=Lax; Path=/; Max-Age="+
    (value?600:0)+(local?"":"; Secure");
  const tokenKey = async () => {
    if (env.TOKEN_KEY) return env.TOKEN_KEY;
    const vault=env.CLOCK.get(env.CLOCK.idFromName("schedule"));
    const r=await vault.fetch(new Request("https://clock.internal/token-key"));
    if (!r.ok) throw Error("Storage unavailable");
    return r.json();
  };
  const post = req.method==="POST";
  if (post && (req.headers.get("Origin")!==url.origin ||
      req.headers.get("Content-Type")!=="application/json")) return fail("Invalid request.",403);
  if (req.method==="GET" && path==="/api/status") return reply(view(await read(env.DB)));
  if (req.method==="GET" && path==="/api/zones") return reply(zones);
  if (req.method==="GET" && path==="/api/update") {
    const repo=env.AZAN_REPOSITORY;
    const repository=/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo || "") &&
      repo.toLowerCase()!=="spyisme/spotify-azan" ? repo : null;
    let latest=null;
    try { latest=(await latestRelease()).version; }
    catch { console.warn("Could not read the public Worker release manifest."); }
    return reply({installed:version,latest,repository});
  }
  if (post && path==="/api/webhook") {
    const {action,config}=await req.json();
    if (action==="load") {
      const {webhook}=await read(env.DB);
      return reply({config:webhook ? await open(webhook,await tokenKey()) : null});
    }
    if (action==="remove") return exclusive(env.DB,async state=>{
      delete state.webhook;
      return reply({result:"Webhook removed."});
    });
    const error=validateWebhook(config);
    if (error) return fail(error);
    if (action==="test") {
      const state=await read(env.DB);
      const prayer=view(state).times.find(p=>p.at>Date.now()) || {name:"Fajr",at:Date.now()};
      try {
        const problem=await sendWebhook(config,prayer,state.settings.zone,true);
        return problem ? fail(problem,502) : reply({result:"Test sent. Spotify playback was unchanged."});
      } catch { return fail("Could not reach the webhook. Check the URL and try again.",502); }
    }
    if (action!=="save") return fail("Unknown webhook action.");
    const encrypted=await seal(config,await tokenKey());
    return exclusive(env.DB,async state=>{
      state.webhook=encrypted;
      return reply({result:"Webhook saved."});
    });
  }
  if (post && path==="/api/test") {
    const {action} = await req.json();
    if (!["pause","resume","cycle"].includes(action)) return fail("Unknown test.");
    return exclusive(env.DB,async (state,commit)=>{
      if (!state.credentials) return fail("Connect Spotify first.");
      try {
        const result = await playbackTest(state,action,spotify(state,await tokenKey(),commit),commit);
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
        const player = await spotify(state,await tokenKey(),commit).player();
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
        const nonce=req.headers.get("Cookie")?.split(/; */).find(c=>c.startsWith(cookie+"="))?.slice(cookie.length+1);
        if (!nonce) throw Error("Missing authorization session");
        await complete(state,url,email+":"+nonce,await tokenKey());
        state.testPause = null;
        cancel(state,"Spotify reconnected");
        state.settings.enabled = false;
        log(state,needsSetup(state)?"Spotify connected. Finish setup to start scheduling.":"Spotify connected. Enable scheduling when ready.");
      } catch {
        status = "failed";
        log(state,"Spotify sign-in failed or expired. Try again.");
      }
      return new Response(null,{status:303,headers:{Location:"/?spotify="+status,
        "Set-Cookie":pkceCookie(""),"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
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
      if (data.client!==undefined) {
        if (!needsSetup(state) || state.credentials) return fail("Refresh the page to see your current settings.",409);
        if (!validClient(data.client)) return fail("Enter a valid Spotify Client ID.");
        state.setupPending = true;
        state.settings.client = data.client;
      }
      if (!state.settings.client) return fail("Save your Client ID first.");
      const nonce=random();
      return reply({url:await begin(state,url.origin,email+":"+nonce)},200,{"Set-Cookie":pkceCookie(nonce)});
    } else {
      const next = validate(data);
      if (!next) return fail("Check your Client ID, location and timing. The pause must last at least one minute.");
      const prev = state.settings;
      if (data.finishSetup && (!needsSetup(state) || !state.credentials || next.client!==prev.client))
        return fail("Setup has changed. Refresh the page to continue.",409);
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
      if (state.credentials) state.setupPending = false;
      log(state,next.enabled ? "Settings saved. Scheduling enabled." : "Settings saved. Scheduling off.");
    }
    return reply(view(state));
  });
}

const minute = 60000;

export async function runAlarm(env,key) {
  const result = await exclusive(env.DB,async (s,commit)=>{
    const now=Date.now(), slot=Math.floor(now/minute)*minute;
    if (!s.settings.enabled || !s.credentials || s.lastTick>=slot) return;
    s.lastTick=slot;
    const api=spotify(s,key,commit);
    const due = offset => Object.values(s.days).flat().find(p=>
      !s.done.includes(p.key) && Math.floor(p.at/minute)*minute-offset*minute===slot);
    const check=due(5);
    // Never let a prayer-time lookup delay a pending safety check.
    if (!s.ticket) {
      try {
        if (check) {
          const day=check.key.split("/")[0];
          s.days[day]=await loadDay(s.settings,day);
        }
        await refreshDays(s,now);
        s.lookupFailed=false;
      } catch {
        if (!s.lookupFailed) log(s,"Prayer lookup failed. Using saved times and retrying later.");
        s.lookupFailed=true;
      }
    }
    try {
      if (Date.now()>=slot+minute) return cancel(s,"Delayed schedule check");
      if (s.ticket || due(s.settings.before)) {
        const prayer=await tick(s,Date.now(),api,commit);
        if (prayer && s.webhook) return {prayer,webhook:s.webhook,zone:s.settings.zone};
      } else if (check) {
        await api.player();
        log(s,check.name+" · Spotify check passed.");
      }
    } catch (e) {
      cancel(s,"Playback could not be verified");
      log(s,e instanceof SpotifyError ? e.message : "Check failed. No automatic resume for this pause.");
    }
  });
  if (result?.status===409) throw Error("Schedule busy");
  // Release the lease and persist any resume ticket before contacting the receiver.
  if (result?.webhook) {
    let problem;
    try { problem=await sendWebhook(await open(result.webhook,key),result.prayer,result.zone); }
    catch { problem="Webhook delivery failed."; }
    if (problem) await exclusive(env.DB,async state=>log(state,result.prayer.name+" · "+problem));
  }
}

// One SQLite-backed Durable Object per installation. D1 remains authoritative.
export class PrayerClock {
  constructor(ctx,env) {
    this.ctx=ctx;
    this.env=env;
  }
  async arm() {
    const state=await read(this.env.DB);
    const next=nextWake(state,Date.now());
    const current=await this.ctx.storage.getAlarm();
    if (next===null) {
      if (current!==null) await this.ctx.storage.deleteAlarm();
      return null;
    }
    if (current!==next) await this.ctx.storage.setAlarm(Math.max(next,Date.now()+250));
    return this.ctx.storage.getAlarm();
  }
  // Only the private Durable Object binding exposes this operation.
  async tokenKey() {
    if (this.env.TOKEN_KEY) return this.env.TOKEN_KEY;
    let key=await this.ctx.storage.get("token-key");
    if (!key) {
      key=random();
      await this.ctx.storage.put("token-key",key);
    }
    return key;
  }
  async fetch(request) {
    return this.ctx.blockConcurrencyWhile(async()=>{
      if (new URL(request.url).pathname==="/token-key") return Response.json(await this.tokenKey());
      return Response.json(await this.arm());
    });
  }
  async alarm() {
    if (await this.ctx.storage.get("updates")) {
      // Retire the old update alarm without running the prayer scheduler.
      await this.ctx.storage.delete("updates");
      return;
    }
    // Keep a recovery wake-up even if D1 is unavailable beyond platform retries.
    await this.ctx.storage.setAlarm(Date.now()+minute);
    await runAlarm(this.env,await this.tokenKey());
    await this.arm();
  }
}

export default {
  async fetch(request,env,ctx,assets) {
    try {
      // Cloudflare populates ctx.access after authentication. Never trust client headers.
      const path=new URL(request.url).pathname;
      let identity;
      try { identity=await ctx?.access?.getIdentity(); }
      catch { /* An unavailable identity must never grant access. */ }
      const email=identity?.email?.trim().toLowerCase();
      if (!email || (env.ACCESS_EMAIL && email!==env.ACCESS_EMAIL.trim().toLowerCase())) {
        if (request.method==="GET" && ["/","/index.html","/callback"].includes(path))
          return accessPage(!!ctx?.access);
        return fail("Cloudflare Access required.",403);
      }
      if (assets?.has(path) && request.method==="GET") return assets.get(path)();
      const response=await handle(request,env,email);
      if ((response.ok && ["/api/save","/api/disconnect","/api/status"].includes(path)) ||
          (response.status===303 && path==="/callback")) {
        const clock=env.CLOCK.get(env.CLOCK.idFromName("schedule"));
        const armed=await clock.fetch(new Request("https://clock.internal/"));
        if (!armed.ok) throw Error("Alarm unavailable");
        if (path==="/api/status" || path==="/api/save")
          return reply({...await response.json(),nextWake:await armed.json()});
      }
      return response;
    } catch { return fail("Could not complete the request. Please retry.",500); }
  }
};
