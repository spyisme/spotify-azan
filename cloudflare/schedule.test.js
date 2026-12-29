import test from "node:test";
import assert from "node:assert/strict";
import {tick, defaults, dayAt, refreshDays, log} from "./schedule.js";
import {open,seal,spotify} from "./spotify.js";

function fixture(resume=true) {
  const at = Date.parse("2026-12-29T10:00Z");
  const state = {settings:{...defaults,enabled:true,resume},done:[],logs:[],days:{today:[{key:"today/Fajr",name:"Fajr",at}]}};
  const calls = [], commits = [];
  const api = {
    player: async()=>({device:{id:"phone",is_active:true,is_restricted:false},item:{uri:"track"},is_playing:!calls.length}),
    command: async(...args)=>calls.push(args)
  };
  const run = (minute,clock) => {
    const now=at+minute*60000;
    return tick(state,now,api,async()=>commits.push(structuredClone(state)),clock??(()=>now));
  };
  return {state,api,run,calls,commits};
}

test("manual by default, never plays even with a matching device",async()=>{
  assert.equal(defaults.resume,false);
  const {run,calls}=fixture(false);
  for(let m=-2;m<=6;m++) await run(m);
  assert.deepEqual(calls,[["pause","phone"]]);
});
test("resumes exactly once with continuous matching observations",async()=>{
  const {run,calls,commits}=fixture();
  for(let m=-1;m<=5;m++) {await run(m);await run(m);}
  assert.deepEqual(calls,[["pause","phone"],["play","phone"]]);
  assert.ok(commits[0].done.length && !commits.at(-1).ticket);
});
for(const [name,change] of [
  ["another device",p=>p.device.id="tablet"],
  ["missing ID",p=>p.device.id=null],
  ["inactive player",p=>p.device.is_active=false],
  ["restricted device",p=>p.device.is_restricted=true],
  ["manual playback",p=>p.is_playing=true],
  ["different track",p=>p.item.uri="other"],
  ["unknown playback",p=>delete p.is_playing]
]) {
  test(name+" cancels resume even if the original state returns",async()=>{
    const {run,calls,api}=fixture();
    const original=api.player;
    await run(-1);
    api.player=async()=>{const p=await original();change(p);return p;};
    await run(0);
    api.player=original;
    for(let m=1;m<=5;m++) await run(m);
    assert.deepEqual(calls,[["pause","phone"]]);
  });
}
test("a missed check or an expired deadline prevents play",async()=>{
  const {run,calls}=fixture();
  await run(-1);
  for(let m=1;m<=5;m++) await run(m);
  assert.equal(calls.length,1);
  const other=fixture();
  for(let m=-1;m<5;m++) await other.run(m);
  await other.run(5,()=>Infinity);
  assert.equal(other.calls.length,1);
});
test("an uncertain pause or failed check cannot authorize play",async()=>{
  for(const failure of ["pause","check"]) {
    const {run,api,state,calls}=fixture();
    if(failure==="pause"){
      api.command=async()=>{throw Error("timeout")};
      await assert.rejects(run(-1));
    }else{
      await run(-1);
      api.player=async()=>{throw Error("timeout")};
      await assert.rejects(run(0));
    }
    assert.ok(!state.ticket);
    await run(5);
    assert.ok(!calls.some(([action])=>action==="play"));
  }
});
test("an already paused session never gets a resume ticket",async()=>{
  const {run,api,calls}=fixture();
  api.player=async()=>({is_playing:false});
  for(let m=-1;m<=5;m++) await run(m);
  assert.deepEqual(calls,[]);
});
test("disabling auto-resume during a pause takes effect",async()=>{
  const {run,state,calls}=fixture();
  await run(-1);state.settings.resume=false;
  for(let m=0;m<=5;m++) await run(m);
  assert.equal(calls.length,1);
});
test("cache uses the city's date, loads tomorrow and respects UTC offsets",async()=>{
  const now=Date.parse("2026-12-29T23:00Z");
  assert.equal(dayAt(now,"Africa/Cairo"),"2026-12-30");
  const s={settings:defaults,days:{}};
  let count=0;
  const fetchDay=async url=>{
    count++;
    const date=new URL(url).pathname.split("/").pop().split("-").reverse().join("-");
    const timings=Object.fromEntries(["Fajr","Dhuhr","Asr","Maghrib","Isha"].map((name,i)=>[name,date+"T1"+i+":00:00+02:00"]));
    return Response.json({code:200,data:{timings}});
  };
  await refreshDays(s,now,fetchDay);await refreshDays(s,now,fetchDay);
  assert.equal(count,2);
  assert.equal(s.days["2026-12-30"][0].at,Date.parse("2026-12-30T08:00Z"));
});
test("tokens are sealed; Spotify requests target the specific device",async t=>{
  const key="example test key";
  const credentials=await seal({access:"test-grant",expires:Date.now()+60000},key);
  assert.ok(!credentials.includes("test-grant"));
  await assert.rejects(open(credentials,"wrong"));
  const api=spotify({credentials},key,async()=>{});
  const requests=[];
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    requests.push([url,options.method]);
    return new Response(null,{status:204});
  });
  for(const action of ["pause","play"]) await api.command(action,"my device");
  assert.deepEqual(requests,["pause","play"].map(a=>["https://api.spotify.com/v1/me/player/"+a+"?device_id=my+device","PUT"]));
});
test("activity stays bounded",()=>{
  const s={logs:[]};
  for(let i=0;i<55;i++) log(s,String(i));
  assert.equal(s.logs.length,50);
  assert.equal(s.logs[0].message,"54");
});


import {nextWake} from "./schedule.js";

test("wake only at preflight, configured pause, and pending safety checks",()=>{
  const at=Date.parse("2026-12-29T10:00Z"), m=60000;
  const s={credentials:true,settings:{enabled:true,before:1},done:[],
    days:{today:[{at,key:"first"},{at:at+120*m,key:"second"}]}};
  assert.equal(nextWake(s,at-30*m),at-5*m);
  s.lastTick=at-5*m;
  assert.equal(nextWake(s,at-5*m+100),at-m);
  s.lastTick=at-m;
  assert.equal(nextWake(s,at-m+50),at+115*m);
  s.ticket={lastSlot:at/m-1};
  assert.equal(nextWake(s,at-m+50),at);
  s.ticket=null;
  s.settings.enabled=false;
  assert.equal(nextWake(s,at),null);
  s.settings.enabled=true;
  s.credentials=null;
  assert.equal(nextWake(s,at),null);
});
