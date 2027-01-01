import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {downloadRelease,latestRelease,source} from "./release-client.js";
import {readFile} from "node:fs/promises";
import {version} from "./version.js";
import worker,{PrayerClock} from "./worker.js";

const hook="https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/private-test";
const bundle="export default {};";
const release={version:version+1,format:1,sha256:createHash("sha256").update(bundle).digest("hex")};

test("the published Worker matches the installed version and manifest",async()=>{
  assert.equal(source,"https://raw.githubusercontent.com/spyisme/spotify-azan/refs/heads/main/cloudflare/");
  const request=async url=>new Response(await readFile(new URL(url.slice(source.length),import.meta.url)));
  assert.equal((await latestRelease(request)).version,version);
  assert.ok(version>0);
  await downloadRelease(request);
  const published=await import("./release.js");
  assert.equal(typeof published.default.fetch,"function");
  assert.equal(typeof published.PrayerClock,"function");
});

test("only accept a matching release bundle from the main repository",async()=>{
  const request=async (url,options)=>{
    assert.equal(options.redirect,"follow");
    if(url===source+"release.json") return new Response(JSON.stringify(release));
    assert.equal(url,source+"release.js");
    return new Response(bundle);
  };
  assert.equal(new TextDecoder().decode(await downloadRelease(request)),bundle);
  await assert.rejects(downloadRelease(async url=>url.endsWith("release.json") ?
    new Response(JSON.stringify(release)) : new Response("different")),/checksum/);
  await assert.rejects(downloadRelease(async()=>new Response(JSON.stringify({...release,format:2}))),/Unsupported/);
});

test("update checks are cached and only an opted-in, independent alarm starts a build",async t=>{
  let now=Date.now(), checks=0, builds=0, offline=false;
  t.mock.method(Date,"now",()=>now);
  const storage={
    get(k){return structuredClone(this[k]);},
    put(k,v){this[k]=structuredClone(v);},
    setAlarm(at){this.at=at;},deleteAlarm(){this.at=null;}
  };
  const clock=new PrayerClock({storage,blockConcurrencyWhile:f=>f()},{});
  const env={CLOCK:{idFromName(name){assert.equal(name,"updates");return name;},get:()=>clock}};
  const identity={access:{getIdentity:async()=>({email:"user@example.org"})}};
  const call=(action,url,ctx=identity)=>worker.fetch(new Request("https://unit.example/api/updates",{
    method:"POST",headers:{Origin:"https://unit.example","Content-Type":"application/json"},
    body:JSON.stringify({action,hook:url})
  }),env,ctx);
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    if(url===source+"release.json"){
      checks++;
      if(offline) throw Error("offline");
      return new Response(JSON.stringify(release));
    }
    assert.equal(url,hook);
    assert.equal(options.method,"POST");
    assert.equal(options.redirect,"manual");
    builds++;
    return Response.json({success:true});
  });
  assert.equal((await call("enable",hook,{})).status,403);
  assert.equal((await call("enable","https://other.example/")).status,400);
  assert.equal((await (await call("status")).json()).latest,version+1);
  await call("status");
  assert.equal(checks,1);
  assert.equal((await call("install")).status,400);
  assert.equal(storage.at,undefined);
  const enabled=await (await call("enable",hook)).json();
  assert.equal(enabled.enabled,true);
  assert.ok(!JSON.stringify([enabled,storage]).includes("private-test"));
  assert.equal(builds,0);
  now=storage.at;
  offline=true;
  await clock.alarm();
  assert.equal(builds,0);
  assert.equal(storage.at,now+86400000);
  offline=false;
  now=storage.at;
  await clock.alarm();
  assert.equal(builds,1);
  assert.equal((await (await call("install")).json()).queued,version+1);
  now=storage.at;
  await clock.alarm();
  assert.equal(builds,1);
  await call("install");
  assert.equal(builds,2);
  await call("disable");
  assert.equal(storage.at,null);
  assert.equal(storage.updates.hook,undefined);
});


import {automaticBuild,buildBundle,provisionUpdates} from "./provision-updates.js";
import {updates} from "./updates.js";

test("a stale branch cache retries through the other GitHub URL with checksum validation",async()=>{
  const stale=()=>Response.json({...release,version:version-1});
  const alternate=source.replace("/refs/heads/main/","/main/");
  const bytes=await buildBundle(async url=>{
    if(url===source+"release.json") return stale();
    if(url===alternate+"release.json") return Response.json(release);
    assert.equal(url,alternate+"release.js");
    return new Response(bundle);
  });
  assert.equal(new TextDecoder().decode(bytes),bundle);
  await assert.rejects(buildBundle(stale),/older release/);
});

test("only main Workers Builds use automatic deployment",()=>{
  const env={WORKERS_CI:"1",WORKERS_CI_BRANCH:"main"};
  assert.ok(automaticBuild(env,[]));
  assert.ok(!automaticBuild(env,["--source"]));
  assert.ok(!automaticBuild({...env,WORKERS_CI_BRANCH:"preview"},[]));
  assert.ok(!automaticBuild({},[]));
});

test("provision one hook for the deployed name and keep management credentials out of secrets",async()=>{
  const account="1".repeat(32), worker={worker_name:"renamed"};
  let saved,created=0;
  const api=async(url,options)=>{
    assert.equal(options.redirect,"error");
    assert.equal(options.headers.Authorization,"Bearer management");
    const path=new URL(url).pathname.split(account)[1];
    if (path==="/builds/workers/renamed/deploy_hooks") {
      assert.equal(options.method,"POST");
      assert.equal(JSON.parse(options.body).branch,"main");
      created++;
      return Response.json({success:true,result:{branch:"main",deploy_hook_uuid:"a".repeat(32)}});
    }
    assert.equal(path,"/workers/scripts/renamed/secrets");
    if (options.method==="PUT") saved=JSON.parse(options.body);
    return Response.json({success:true,result:saved?[{name:saved.name}]:[]});
  };
  for(let i=0;i<2;i++) await provisionUpdates(worker,"management",account,api);
  assert.equal(created,1);
  assert.deepEqual(saved,{name:"AZAN_UPDATE_HOOK",type:"secret_text",
    text:"https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/"+"a".repeat(32)});
  await assert.rejects(provisionUpdates(worker,"management",account,async()=>new Response("private",{status:403})),{status:403});
});

test("first dashboard visit schedules updates, respects opt-out and allows restore",async()=>{
  const storage={
    get(k){return structuredClone(this[k]);},
    put(k,v){this[k]=structuredClone(v);},
    setAlarm(at){this.at=at;},deleteAlarm(){this.at=null;}
  };
  const clock=new PrayerClock({storage},{AZAN_UPDATE_HOOK:hook});
  let builds=0;
  const call=async action=>(await updates(clock,{action},async url=>{
    if(url===hook){builds++;return Response.json({success:true});}
    return Response.json(release);
  })).json();
  const first=await call("status");
  assert.ok(first.enabled && storage.at);
  assert.ok(!JSON.stringify([first,storage]).includes("private-test"));
  await call("daily");
  assert.equal(builds,1);
  await call("disable");
  assert.equal((await call("status")).enabled,false);
  assert.equal(storage.at,null);
  assert.equal((await call("restore")).enabled,true);
  assert.ok(storage.at);
});
