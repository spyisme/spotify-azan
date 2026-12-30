import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import worker, {PrayerClock} from "./worker.js";
import {defaults,dayAt} from "./schedule.js";
import {seal} from "./spotify.js";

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
  const env = {DB};
  const storage={
    get(k){return this[k];},
    put(k,v){this[k]=v;},
    getAlarm(){return this.at??null;},
    setAlarm(at){this.at=at;},
    deleteAlarm(){this.at=null;}
  };
  const clock=new PrayerClock({storage,blockConcurrencyWhile:f=>f()},env);
  env.CLOCK={get:()=>clock,idFromName:name=>name};
  const origin="https://unit.example";
  const ctx={access:{getIdentity:async()=>({email:"me@example.org"})}};
  let cookie="";
  async function call(path,body) {
    const request = new Request(origin+path,{
      method:body?"POST":"GET",headers:{"Content-Type":"application/json",Origin:origin,Cookie:cookie},
      body:JSON.stringify(body)
    });
    const response=await worker.fetch(request,env,ctx);
    if (response.headers.has("set-cookie")) cookie=response.headers.get("set-cookie").split(";")[0];
    return response;
  }
  return {call,env,sql,clock,storage,ctx};
}

test("custom webhook tests use the draft, respect headers and never expose receiver responses",async t=>{
  const {call}=setup(t);
  const config={type:"custom",url:"https://hooks.example.com/events",method:"PATCH",
    headers:"Authorization: Bearer secret\nContent-Type: text/plain",body:"{test} {prayer} {zone} {message}"};
  const requests=[];
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    requests.push({url,...options});
    return new Response("sensitive",{status:302,headers:{Location:"https://other.example"}});
  });
  const send=changes=>call("/api/webhook",{action:"test",config:{...config,...changes}});
  for(const changes of [{url:"http://hooks.example.com"},{url:"https://127.0.0.1"},{type:"discord"},
    {headers:"bad"},{headers:"Host: other.example"},{headers:"",body:"invalid JSON"}])
    assert.equal((await send(changes)).status,400);
  const response=await send({});
  assert.equal(response.status,502);
  assert.deepEqual(await response.json(),{error:"Webhook returned HTTP 302."});
  assert.equal(requests.length,1);
  const [request]=requests;
  assert.equal(request.url,config.url);
  assert.equal(request.method,"PATCH");
  assert.equal(request.headers.get("Authorization"),"Bearer secret");
  assert.equal(request.redirect,"manual");
  assert.match(request.body,/^true Fajr Africa\/Cairo \[Test\] Spotify paused/);
  assert.deepEqual(await (await call("/api/webhook",{action:"load"})).json(),{config:null});
});

test("Discord sends once after an accepted pause and failure leaves the resume ticket intact",async t=>{
  const {call,sql,clock}=setup(t);
  const now=Date.parse("2026-12-30T07:59:00Z");
  t.mock.method(Date,"now",()=>now);
  const config={type:"discord",url:"https://discord.com/api/webhooks/123/private_token"};
  const hook=action=>call("/api/webhook",{action,config});
  assert.equal((await hook("save")).status,200);
  const read=()=>sql.prepare("SELECT data FROM app").get().data;
  assert.ok(!read().includes("private_token"));
  assert.ok(!(await (await call("/api/status")).text()).includes("private_token"));
  assert.deepEqual(await (await hook("load")).json(),{config});
  const data=JSON.parse(read());
  data.settings={...defaults,enabled:true,resume:true};
  data.credentials=await seal({access:"token",expires:now+3600000},await clock.tokenKey());
  data.days={"2026-12-30":[{name:"Fajr",at:now+60000,key:"2026-12-30/Fajr"}],"2026-12-31":[]};
  sql.prepare("UPDATE app SET data=?").run(JSON.stringify(data));
  const calls=[];
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    calls.push({url,...options});
    if(url===config.url) throw Error("private_token");
    if(options.method==="GET") return Response.json({is_playing:true,device:{id:"one",is_active:true,is_restricted:false}});
    return new Response(null,{status:204});
  });
  await clock.alarm();
  await clock.alarm();
  assert.deepEqual(calls.map(c=>c.method),["GET","PUT","POST"]);
  assert.equal(calls[2].url,config.url);
  assert.equal(JSON.parse(calls[2].body).content,"Spotify paused for Fajr Azan (10:00).");
  assert.equal(calls[2].headers.get("Authorization"),null);
  assert.match(JSON.parse(read()).logs[0].message,/Webhook delivery failed/);
  assert.ok(!read().includes("private_token"));
  await hook("remove");
  assert.equal(JSON.parse(read()).ticket.device,"one");
  assert.equal(JSON.parse(read()).webhook,undefined);
});

test("Access is mandatory and owner passwords, cookies and raw headers have no authority",async t=>{
  const {call,env,ctx}=setup(t);
  const headers={"Cf-Access-Authenticated-User-Email":"me@example.org",Cookie:"__Host-azan=old"};
  for (const path of ["/","/api/status","/api/check","/api/test","/api/login","/callback","/token-key"]) {
    const req=new Request("https://unit.example"+path,{headers});
    assert.equal((await worker.fetch(req,env,{})).status,403);
  }
  assert.equal((await call("/api/login",{key:"unused"})).status,404);
  assert.equal((await call("/token-key")).status,404);
  assert.equal((await call("/api/status")).status,200);
  env.ACCESS_EMAIL="other@example.org";
  assert.equal((await call("/api/status")).status,403);
  env.ACCESS_EMAIL="ME@example.org";
  assert.equal((await call("/api/status")).status,200);
  const req=new Request("https://unit.example/api/save",{method:"POST",headers:{
    Origin:"https://other.example","Content-Type":"application/json"
  },body:"{}"});
  assert.equal((await worker.fetch(req,env,ctx)).status,403);
  ctx.access.getIdentity=async()=>({});
  assert.equal((await call("/api/status")).status,403);
});

test("token encryption is independent of the Access identity",async t=>{
  const {env,clock}=setup(t);
  const key=await clock.tokenKey();
  assert.ok(key.length>=32);
  assert.equal(await clock.tokenKey(),key);
  env.TOKEN_KEY=crypto.randomUUID();
  assert.equal(await clock.tokenKey(),env.TOKEN_KEY);
});

test("first connection needs only a Client ID and can retry after denial",async t=>{
  const {call}=setup(t);
  const status=async()=> (await call("/api/status")).json();
  assert.equal((await status()).setupPending,true);
  assert.equal((await call("/api/connect",{client:"bad"})).status,400);
  const client="b".repeat(32);
  const {url}=await (await call("/api/connect",{client})).json();
  assert.equal(new URL(url).searchParams.get("client_id"),client);
  assert.equal((await call("/callback?error=access_denied")).headers.get("location"),"/?spotify=failed");
  const pending=await status();
  assert.equal(pending.settings.client,client);
  assert.ok(pending.setupPending && !pending.connected && !pending.settings.enabled);
  assert.deepEqual(pending.times,[]);
  assert.equal((await call("/api/save",{...defaults,client,finishSetup:true})).status,409);
  assert.equal((await call("/api/connect",{client:"c".repeat(32)})).status,200);
});

test("one-owner setup, callback, schedule check and disconnect",async t=>{
  const {call,env,clock,storage,sql}=setup(t);
  const client="a".repeat(32);
  const now=Date.parse("2026-12-30T07:40:00Z");
  let instant=now;
  t.mock.method(Date,"now",()=>instant);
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
  const settings={...defaults,enabled:true,client};
  const begin=await (await call("/api/connect",{client})).json();
  const query=new URL(begin.url).searchParams;
  assert.equal(query.get("code_challenge_method"),"S256");
  assert.equal(query.get("client_id"),client);
  const callback="/callback?code=mock&state="+query.get("state");
  assert.equal((await call(callback)).headers.get("location"),"/?spotify=connected");
  assert.match((await (await call("/api/check",{})).json()).result,/No active playback/);
  assert.equal(reads,1);
  const pending=await (await call("/api/status")).json();
  assert.ok(pending.setupPending && pending.connected && !pending.settings.enabled);
  assert.equal(storage.at,undefined);
  assert.equal((await call(callback)).headers.get("location"),"/?spotify=failed");
  const enabled=await (await call("/api/save",{...settings,finishSetup:true})).json();
  assert.equal(enabled.times.length,10);
  assert.equal(enabled.setupPending,false);
  assert.equal((await call("/api/connect",{client})).status,409);
  assert.ok(enabled.settings.enabled && enabled.connected);
  assert.ok(!JSON.stringify(enabled).includes("credentials"));
  const raw=sql.prepare("SELECT data FROM app").get().data;
  assert.ok(!raw.includes("mock_access") && !raw.includes("mock_refresh"));
  const data=JSON.parse(raw);
  data.days[dayAt(now,settings.zone)]=[{name:"Test",key:"Test",at:now+60000}];
  sql.prepare("UPDATE app SET data=?").run(JSON.stringify(data));
  assert.ok(enabled.nextWake && storage.at);
  await clock.alarm();
  await clock.alarm();
  assert.equal(reads,2);
  // A preflight refreshes both APIs but must never issue a playback command.
  const check=Date.parse("2026-12-30T07:55:00Z");
  instant=check;
  data.days={"2026-12-30":[{name:"Fajr",key:"2026-12-30/Fajr",at:check+300000}]};
  delete data.lastTick;
  sql.prepare("UPDATE app SET data=?").run(JSON.stringify(data));
  await clock.alarm();
  assert.equal(reads,3);
  assert.equal(storage.at,check+240000);
  assert.equal(JSON.parse(sql.prepare("SELECT data FROM app").get().data).days["2026-12-30"].length,5);
  const disconnected=await (await call("/api/disconnect",{})).json();
  assert.equal(storage.at,null);
  assert.ok(!disconnected.connected && !disconnected.settings.enabled);
  assert.equal(disconnected.setupPending,false);
  const saved=await (await call("/api/save",settings)).json();
  assert.equal(saved.settings.enabled,false);
  assert.equal((await call("/api/connect",{})).status,200);
  assert.equal(JSON.parse(sql.prepare("SELECT data FROM app").get().data).credentials,null);
});
