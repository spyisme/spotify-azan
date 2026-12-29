import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import worker from "./worker.js";
import {defaults,dayAt} from "./schedule.js";

// Only the D1 transport is mocked. Execute the Worker's SQL in real SQLite.
function setup(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(()=>sql.close());
  const DB = {prepare(query){
    const stmt = sql.prepare(query);
    let args = [];
    return {
      bind(...a){args=a;return this;},
      first(){return stmt.get(...args);},
      run(){return {meta:stmt.run(...args)};}
    };
  }};
  const env = {DB,ADMIN_KEY:crypto.randomUUID()};
  const origin="https://unit.example";
  let cookie="";
  async function call(path,body) {
    const request = new Request(origin+path,{
      method:body?"POST":"GET",headers:{"Content-Type":"application/json",Origin:origin,Cookie:cookie},
      body:JSON.stringify(body)
    });
    const r=await worker.fetch(request,env);
    if (r.headers.has("set-cookie")) cookie=r.headers.get("set-cookie").split(";")[0];
    return r;
  }
  return {call,env,sql};
}

test("dashboard requires the owner key and rejects cross-origin updates",async t=>{
  const {call,env}=setup(t);
  assert.equal((await call("/api/status")).status,401);
  assert.equal((await call("/api/check",{})).status,401);
  assert.equal((await call("/api/login",{key:"wrong"})).status,401);
  const ok=await call("/api/login",{key:env.ADMIN_KEY});
  assert.match(ok.headers.get("set-cookie"),/HttpOnly; SameSite=Lax; Path=\/; Max-Age=604800; Secure/);
  const req=new Request("https://unit.example/api/save",{method:"POST",headers:{
    Origin:"https://other.example","Content-Type":"application/json",Cookie:ok.headers.get("set-cookie")
  },body:"{}"});
  assert.equal((await worker.fetch(req,env)).status,403);
  assert.equal((await call("/api/status")).status,200);
  await call("/api/logout",{});
  assert.equal((await call("/api/status")).status,401);
});

test("one-owner setup, callback, schedule check and disconnect",async t=>{
  const {call,env,sql}=setup(t);
  const client="a".repeat(32);
  const now=Date.now();
  let reads=0;
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    if(url.startsWith("https://api.aladhan.com/")){
      const date=new URL(url).pathname.split("/").pop().split("-").reverse().join("-");
      const names=["Fajr","Dhuhr","Asr","Maghrib","Isha"];
      const timings=Object.fromEntries(names.map((name,i)=>[name,date+"T1"+i+":00:00+02:00"]));
      return Response.json({code:200,data:{timings}});
    }
    if(url==="https://accounts.spotify.com/api/token"){
      assert.equal(options.body.get("redirect_uri"),"https://unit.example/callback");
      assert.ok(options.body.get("code_verifier"));
      return Response.json({access_token:"mock_access",refresh_token:"mock_refresh",expires_in:3600});
    }
    assert.equal(url,"https://api.spotify.com/v1/me/player");
    assert.equal(options.method,"GET");
    assert.equal(options.headers.Authorization,"Bearer mock_access");
    reads++;
    return new Response(null,{status:204});
  });
  await call("/api/login",{key:env.ADMIN_KEY});
  const settings={...defaults,enabled:true,client};
  const saved=await (await call("/api/save",settings)).json();
  assert.equal(saved.settings.enabled,false);
  assert.equal(saved.times.length,10);
  const begin=await (await call("/api/connect",{})).json();
  const query=new URL(begin.url).searchParams;
  assert.equal(query.get("code_challenge_method"),"S256");
  assert.equal(query.get("client_id"),client);
  const callback="/callback?code=mock&state="+query.get("state");
  assert.equal((await call(callback)).headers.get("location"),"/?spotify=connected");
  assert.match((await (await call("/api/check",{})).json()).result,/No active playback/);
  assert.equal(reads,1);
  assert.equal((await (await call("/api/status")).json()).settings.enabled,false);
  assert.equal((await call(callback)).headers.get("location"),"/?spotify=failed");
  const enabled=await (await call("/api/save",settings)).json();
  assert.ok(enabled.settings.enabled && enabled.connected);
  assert.ok(!JSON.stringify(enabled).includes("credentials"));
  const raw=sql.prepare("SELECT data FROM app").get().data;
  assert.ok(!raw.includes("mock_access") && !raw.includes("mock_refresh"));
  const data=JSON.parse(raw);
  data.days[dayAt(now,settings.zone)]=[{name:"Test",key:"Test",at:now}];
  sql.prepare("UPDATE app SET data=?").run(JSON.stringify(data));
  const event={scheduledTime:now,noRetry(){}};
  await worker.scheduled(event,env);
  await worker.scheduled(event,env);
  assert.equal(reads,2);
  const disconnected=await (await call("/api/disconnect",{})).json();
  assert.ok(!disconnected.connected && !disconnected.settings.enabled);
  assert.equal(JSON.parse(sql.prepare("SELECT data FROM app").get().data).credentials,null);
});
