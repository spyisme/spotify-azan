import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {downloadRelease,latestRelease,source} from "./release-client.js";
import {readFile} from "node:fs/promises";
import {version} from "./version.js";
import {PrayerClock} from "./worker.js";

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

test("the dashboard has no Worker update controls or background checks",async()=>{
  for(const file of ["public/index.html","public/app.js","public/style.css"]) {
    const text=await readFile(new URL(file,import.meta.url),"utf8");
    assert.doesNotMatch(text,/updateNotice|updateWorker|updateHook|Worker updates|id="updates"|api\("updates"/);
  }
});
