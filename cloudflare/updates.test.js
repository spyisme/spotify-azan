import test from "node:test";
import {runInNewContext} from "node:vm";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {downloadRelease,latestRelease,source} from "./release-client.js";
import {readFile} from "node:fs/promises";
import {version} from "./version.js";
import worker,{PrayerClock} from "./worker.js";

const bundle="export default {};";
const release={version:version+1,format:1,sha256:createHash("sha256").update(bundle).digest("hex")};

test("the published Worker matches the installed version and manifest",async()=>{
  assert.equal(source,"https://raw.githubusercontent.com/spyisme/spotify-azan/refs/heads/main/cloudflare/");
  const request=async url=>new Response(await readFile(new URL(url.slice(source.length),import.meta.url)));
  assert.ok((await latestRelease(request)).version>=version);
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

test("legacy update alarms retire without triggering playback or a build",async()=>{
  let retired=false;
  const storage={
    get:key=>key==="updates"?{hook:"legacy"}:undefined,
    delete:key=>{assert.equal(key,"updates");retired=true;}
  };
  await new PrayerClock({storage},{}).alarm();
  assert.ok(retired);
});

test("the Update tab is read-only and separate from settings",async()=>{
  for(const file of ["public/index.html","public/app.js","public/style.css"]) {
    const text=await readFile(new URL(file,import.meta.url),"utf8");
    if (file.endsWith(".html")) {
      assert.match(text,/data-tab="logs">Activity<\/button><button data-tab="update">Update/);
      assert.match(text,/Run workflow/);
    }
    assert.doesNotMatch(text,/updateNotice|updateWorker|updateHook|id="updates"|api\("updates"/);
  }
});

test("update status requires Access and reads only the public manifest",async t=>{
  const get=(repo,ctx={access:{getIdentity:async()=>({email:"owner@example.org"})}})=>
    worker.fetch(new Request("https://unit.example/api/update"),{AZAN_REPOSITORY:repo},ctx);
  const repo="owner/private-copy";
  const request=t.mock.method(globalThis,"fetch",async()=>Response.json(release));
  assert.equal((await get(repo,{})).status,403);
  assert.equal(request.mock.callCount(),0);
  assert.deepEqual(await (await get(repo)).json(),{installed:version,latest:version+1,repository:repo});
  assert.equal(request.mock.calls[0].arguments[0],source+"release.json");
  assert.equal((await (await get("spyisme/spotify-azan")).json()).repository,null);
  assert.equal((await (await get("https://untrusted.invalid")).json()).repository,null);
  request.mock.mockImplementation(async()=>new Response("offline",{status:503}));
  assert.deepEqual(await (await get(repo)).json(),{installed:version,latest:null,repository:repo});
});

test("manual workflow link appears only for newer builds and targets the user's copy",async()=>{
  const js=await readFile(new URL("./public/app.js",import.meta.url),"utf8");
  const elements={};
  const document={getElementById:id=>elements[id]??={}};
  let latest=version;
  const fetch=async path=>{
    assert.equal(path,"/api/update");
    return Response.json({installed:version,latest,repository:"owner/private-copy"});
  };
  runInNewContext(js.slice(0,js.indexOf("let hookLoaded")), {document,fetch});
  const check=elements.releaseCheck.onclick;
  await check();
  assert.equal(elements.releaseTitle.textContent,"Up to date");
  assert.equal(elements.releaseGuide.hidden,true);
  latest++;
  await check();
  assert.equal(elements.releaseGuide.hidden,false);
  assert.equal(elements.releaseLink.href,"https://github.com/owner/private-copy/actions/workflows/worker-updates.yml");
  latest=null;
  await check();
  assert.equal(elements.releaseTitle.textContent,"Update check unavailable");
  assert.equal(elements.releaseGuide.hidden,true);
  assert.equal(elements.releaseCheck.disabled,false);
});
