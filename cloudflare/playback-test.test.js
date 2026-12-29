import test from "node:test";
import assert from "node:assert/strict";
import {playbackTest} from "./playback-test.js";

function setup(){
  const state={settings:{enabled:false},days:{}};
  const calls=[];
  const player={is_playing:true,device:{id:"phone",is_active:true,is_restricted:false},item:{uri:"track"}};
  const api={
    player:async()=>player,
    command:async(action,id)=>{calls.push([action,id]);player.is_playing=action==="play";}
  };
  const run=(action,wait)=>playbackTest(state,action,api,async()=>{},wait);
  return {run,calls,state,player,api};
}
test("test pause and resume can only be used as a pair once",async()=>{
  const {run,calls}=setup();
  for(const action of ["resume","pause","resume","resume"]) await run(action);
  assert.deepEqual(calls,[["pause","phone"],["play","phone"]]);
});
test("five second cycle is independent of scheduled settings",async()=>{
  const {run,calls,state}=setup();
  await run("cycle",async ms=>assert.equal(ms,5000));
  assert.deepEqual(calls,[["pause","phone"],["play","phone"]]);
  assert.equal(state.settings.enabled,false);
  assert.equal(state.testPause,null);
});
test("device, item, manual playback or lost access blocks test resume",async()=>{
  for(const change of [p=>p.device.id="pc",p=>p.item.uri="new",p=>p.is_playing=true,p=>p.device=null]){
    const {run,calls,player}=setup();
    await run("cycle",async()=>change(player));
    assert.deepEqual(calls,[["pause","phone"]]);
  }
});
test("failed pause, expired test or prayer break cannot trigger play",async()=>{
  const {run,state,calls,api}=setup();
  state.ticket={};
  await run("cycle");
  assert.equal(calls.length,0);
  state.ticket=null;
  await run("pause");
  state.testPause.expires=0;
  await run("resume");
  assert.equal(calls.length,1);
  const other=setup();
  other.api.command=async()=>{throw Error("denied")};
  await assert.rejects(other.run("pause"));
  assert.equal(other.state.testPause,null);
});
