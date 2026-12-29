import test from "node:test";
import assert from "node:assert/strict";
import {configureAccess} from "./provision-access.js";
import worker from "./worker.js";

const deployment={worker_name:"renamed",worker_tag:"a".repeat(32),targets:["https://renamed.example.workers.dev"]};
const account="b".repeat(32);
const ok=result=>Response.json({success:true,result});

test("all traffic, account members and seven-day sessions by default, preserved on redeploy",async()=>{
  const apps=[];
  const api=async(url,opts)=>{
    assert.ok(url.startsWith("https://api.cloudflare.com/client/v4/accounts/"+account+"/access/apps"));
    if (opts.method==="POST") {
      const app=JSON.parse(opts.body);
      apps.push(app);
      return ok({id:"created"});
    }
    return ok(apps);
  };
  await configureAccess(deployment,"token",account,api);
  await configureAccess(deployment,"token",account,api);
  assert.equal(apps.length,1);
  assert.deepEqual(apps[0].destinations,[{type:"worker",worker_id:deployment.worker_tag}]);
  assert.equal(apps[0].session_duration,"168h");
  assert.deepEqual(apps[0].policies,[{name:"Cloudflare account",decision:"allow",
    include:[{cloudflare_account_member:{account_id:account}}]}]);
});

test("manual or account-wide protections are never replaced",async()=>{
  for (const app of [{domain:"renamed.example.workers.dev"},{destinations:[{type:"all_workers"}]}]) {
    await configureAccess(deployment,"token",account,async(url,opts)=>{
      assert.equal(opts.method,"GET");
      return ok([app]);
    });
  }
});

test("no policy write when account or permissions are missing",async()=>{
  for (const blocked of [false,true]) {
    const calls=[];
    await assert.rejects(configureAccess(deployment,"token",blocked?account:null,async(url,opts)=>{
      calls.push(opts.method);
      if (blocked) return new Response(null,{status:403});
      return ok([]);
    }));
    assert.ok(!calls.includes("POST"));
  }
});

test("locked dashboard serves setup HTML without reading storage or exposing private values",async()=>{
  const env={ACCESS_EMAIL:"secret@example.org"};
  const request=new Request("https://test.example/");
  const locked=await worker.fetch(request,env,{});
  assert.equal(locked.status,403);
  assert.match(locked.headers.get("content-type"),/text\/html/);
  assert.equal(locked.headers.get("cache-control"),"no-store");
  const html=await locked.text();
  assert.match(html,/Finish securing your dashboard/);
  for (const label of ["All traffic","Cloudflare account","7 days"]) assert.ok(html.includes(label));
  assert.doesNotMatch(html,/secret@example.org|\/app.js/);
  const denied=await worker.fetch(request,env,{access:{getIdentity:async()=>({email:"other@example.org"})}});
  assert.match(await denied.text(),/Try another account/);
  const api=await worker.fetch(new Request("https://test.example/api/status"),env,{});
  assert.equal(api.status,403);
  assert.deepEqual(await api.json(),{error:"Cloudflare Access required."});
});
