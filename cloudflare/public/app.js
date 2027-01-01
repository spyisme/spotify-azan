const $ = id => document.getElementById(id);
let state, zones;
const fields = ["client","country","city","zone","method","before","after","enabled","resume"];

function message(text) {
  $("message").textContent = text;
  if (text) window.scrollTo(0,0);
}
async function api(path,data) {
  const options = data ? {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)} : {};
  const response = await fetch("/api/"+path,options);
  if (response.status===403 || response.redirected) {
    state=null;
    $("dashboard").hidden=$("logout").hidden=true;
    throw Error("Refresh the page to sign in with Cloudflare Access.");
  }
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Request failed.");
  return result;
}

function task(fn) {
  return async event=>{
    event?.preventDefault();
    const control = event?.submitter || event?.currentTarget;
    if (control) control.disabled=true;
    message("");
    try {await fn();}
    catch (error) {message(error.message);}
    finally {if(control) control.disabled=false;}
  };
}

function tab(name) {
  for(const button of document.querySelectorAll("[data-tab]")) {
    const active = button.dataset.tab===name;
    button.setAttribute("aria-current",String(active));
    $(button.dataset.tab).hidden = !active;
  }
  window.scrollTo(0,0);
  if(name==="update") checkRelease();
  if(name==="webhooks" && !hookLoaded) webhook("load");
}
async function checkRelease() {
  const button=$("releaseCheck");
  if(button.disabled) return;
  button.disabled=true;
  $("releaseGuide").hidden=true;
  $("releaseTitle").textContent="Checking for updates…";
  $("releaseBuilds").textContent="";
  try {
    const {installed,latest,repository}=await api("update");
    const behind=latest!==null && latest>installed;
    $("releaseTitle").textContent=latest===null ? "Update check unavailable" :
      behind ? "Build "+latest+" available" : installed===latest ? "Up to date" : "Ahead of the published release";
    $("releaseBuilds").textContent="Installed build "+installed+
      (latest===null ? " · Could not reach the release manifest. Try again later." : " · Latest build "+latest);
    if(behind) {
      const link=$("releaseLink");
      link.href=repository ? "https://github.com/"+repository+"/actions/workflows/worker-updates.yml" :
        "https://github.com/dashboard/repositories";
      link.textContent=repository ? "Open Worker updates in GitHub Actions ↗" : "Find your deployment repository on GitHub ↗";
      $("releaseRepo").textContent=repository ? "Sign in to GitHub and open the workflow for "+repository+" using the link above." :
        "Open the repository connected to this Worker, then select Actions → Worker updates.";
      $("releaseGuide").hidden=false;
    }
  } catch(error) {
    $("releaseTitle").textContent="Update check unavailable";
    $("releaseBuilds").textContent=error.message;
  } finally {
    button.disabled=false;
  }
}
$("releaseCheck").onclick=checkRelease;
let hookLoaded=false, hookBusy=false;
function hookTypeChanged() {
  const discord=$("hookType").value==="discord";
  $("hookDiscord").hidden=!discord;
  $("hookCustom").hidden=discord;
  $("hookUrl").placeholder=discord?"https://discord.com/api/webhooks/…":"https://example.com/notify";
}
async function webhook(action) {
  if(hookBusy) return;
  const form=$("webhooks"), result=$("hookResult");
  let config;
  if(action==="test" || action==="save") {
    if(!form.reportValidity()) return;
    config={type:$("hookType").value,url:$("hookUrl").value.trim()};
    if(config.type==="custom") Object.assign(config,{
      method:$("hookMethod").value,headers:$("hookHeaders").value,body:$("hookBody").value
    });
  }
  hookBusy=$("hookFields").disabled=true;
  result.classList.remove("warning");
  result.textContent=action==="test"?"Sending test…":"Please wait…";
  try {
    const response=await api("webhook",{action,config});
    if(action==="load" || action==="remove") {
      form.reset();
      config=response.config;
      if(config) for(const key of ["Type","Url","Method","Headers","Body"]) {
        const value=config[key.toLowerCase()];
        if(value!==undefined) $("hook"+key).value=value;
      }
      hookTypeChanged();
      hookLoaded=true;
    }
    if(action!=="test") {
      $("hookStatus").textContent=config ? "Alerts on · "+(config.type==="discord"?"Discord":"Custom") : "Alerts off";
      $("hookRemove").hidden=!config;
    }
    result.textContent=response.result || "";
  } catch(error) {
    result.classList.add("warning");
    result.textContent=error.message;
  } finally {
    hookBusy=false;
    $("hookFields").disabled=!hookLoaded;
  }
}
$("hookType").onchange=()=>{
  $("hookUrl").value="";
  hookTypeChanged();
};
$("webhooks").oninput=()=>{$("hookResult").textContent="";};
$("webhooks").onsubmit=event=>{event.preventDefault();webhook("save");};
$("hookTest").onclick=()=>webhook("test");
$("hookRemove").onclick=()=>{
  if(confirm("Stop pause alerts and delete the saved webhook?")) webhook("remove");
};
function chooseZone() {
  const list=zones[$("country").value];
  $("zone").replaceChildren(...list.map(z=>new Option(z,z)));
  if(list.length>1) $("zone").selectedIndex=-1;
}
function controls() {
  const linked = state.connected && $("client").value===state.settings.client;
  $("enabled").disabled=!linked;
  if(!linked) $("enabled").checked=false;
  $("hint").hidden=linked;
  $("save").textContent=linked ? (state.setupPending?"Finish setup":"Save settings") : "Save and connect Spotify";
  $("guide").hidden=linked;
}
function fill() {
  const s=state.settings;
  $("country").replaceChildren(...Object.keys(zones).map(c=>new Option(c,c)));
  $("country").value=s.country;
  chooseZone();
  for(const id of fields) {
    const el=$(id);
    if(el.type==="checkbox") el.checked=s[id];
    else el.value=s[id];
  }
  $("redirect").value=location.origin+"/callback";
  $("disconnect").hidden=!state.connected;
  controls();
  if(state.setupPending && state.connected) $("enabled").checked=true;
  showStep(state.setupPending ? (state.connected ? 2 : 1) : 0);
}

function showStep(step) {
  $("tabs").hidden=$("live").hidden=!!step;
  $("steps").hidden=!step;
  Array.from($("steps").children).forEach((el,i)=>{
    el.setAttribute("aria-current",i+1===step?"step":"false");
  });
  $("spotify").hidden=step>1;
  $("authorize").hidden=step!==1;
  $("tests").hidden=step ? step!==2 : !state.connected;
  $("playerGuide").hidden=$("continue").hidden=step!==2;
  $("location").hidden=$("playback").hidden=step===1 || step===2;
  $("back").hidden=$("scheduleGuide").hidden=step!==3;
  $("account").textContent=step===1?"Get your Spotify Client ID":state.connected?"Spotify connected":"Connect Spotify";
  window.scrollTo(0,0);
}
$("continue").onclick=()=>showStep(3);
$("back").onclick=()=>showStep(2);

function format(time,options) {
  return new Date(time).toLocaleString(undefined,{timeZone:state.settings.zone,...options});
}
function countdown() {
  if (!state || $("home").hidden) return;
  const now=Date.now();
  const next=state.times.find(t=>t.at>now);
  $("prayer").textContent=next?.name || (state.connected?"No upcoming times":"Set up Spotify");
  if(!next) {
    $("clock").textContent="";
    $("when").textContent="Open Settings to load prayer times.";
    return;
  }
  const seconds=Math.ceil((next.at-now)/1000);
  const pad=n=>String(n).padStart(2,"0");
  $("clock").textContent="in "+Math.floor(seconds/3600)+":"+pad(Math.floor(seconds/60)%60)+":"+pad(seconds%60);
  $("when").textContent=format(next.at,{weekday:"long",hour:"numeric",minute:"2-digit"});
}

function render() {
  const s=state.settings;
  $("place").textContent=s.country+" / "+s.city;
  $("status").textContent=!state.connected?"Spotify disconnected":!s.enabled?"Scheduling off":
    state.pending?"Paused until "+format(state.pending,{hour:"numeric",minute:"2-digit"}):"Scheduling on";
  $("policy").textContent=s.resume?"Same-device resume on. Headphone changes are invisible to Spotify’s Web API.":"Manual resume · Spotify stays paused until you press play.";
  $("last").textContent=state.nextWake?"Next check · "+format(state.nextWake,{dateStyle:"medium",timeStyle:"short"}):state.lastTick?"Last schedule check · "+format(state.lastTick,{dateStyle:"medium",timeStyle:"short"}):
    s.enabled?"Waiting for the first scheduled check.":"";
  $("events").replaceChildren(...state.logs.map(entry=>{
    const li=document.createElement("li"), time=document.createElement("time");
    time.textContent=format(entry.time,{dateStyle:"medium",timeStyle:"medium"});
    li.append(time,entry.message);
    return li;
  }));
  if(!state.logs.length) $("events").textContent="No activity yet.";
  countdown();
}
async function refresh() {
  const data=await api("status");
  if(!data) return;
  state=data;
  render();
}
async function init() {
  await refresh();
  if(!state) return;
  zones ??= await api("zones");
  $("dashboard").hidden=$("logout").hidden=false;
  fill();
  const callback=new URLSearchParams(location.search).get("spotify");
  tab(state.setupPending || !state.connected || callback?"settings":"home");
  if(callback) {
    history.replaceState(null,"","/");
    if(callback!=="connected") message("Could not connect Spotify. Check the Client ID and redirect URI.");
    else if(!state.setupPending) message("Spotify connected. Enable scheduling below and save.");
  }
}
$("logout").onclick=()=>location.assign("/cdn-cgi/access/logout");
$("country").onchange=()=>{chooseZone();$("city").value="";};
$("client").oninput=controls;
$("copy").onclick=task(async()=>{
  await navigator.clipboard.writeText($("redirect").value);
  $("copy").textContent="Copied";
  setTimeout(()=>$("copy").textContent="Copy",1500);
});
$("connect").onclick=task(async()=>{
  const input=$("client");
  input.value=input.value.trim();
  if(!input.reportValidity()) return;
  const {url}=await api("connect",{client:input.value});
  location.assign(url);
});
$("preferences").onsubmit=task(async()=>{
  if(state.setupPending && !state.connected) return $("connect").click();
  if(state.setupPending && $("location").hidden) return;
  const draft={};
  for(const id of fields) {
    const el=$(id);
    draft[id]=el.type==="checkbox"?el.checked:el.type==="number"?el.valueAsNumber:el.value.trim();
  }
  if(state.connected && draft.client!==state.settings.client && !confirm("Changing the Client ID disconnects your Spotify account. Continue?")) return;
  state=await api("save",{...draft,finishSetup:state.setupPending});
  fill();
  if(!state.connected) {
    const {url}=await api("connect",{});
    location.assign(url);
    return;
  }
  tab("home");render();
});
for(const button of document.querySelectorAll("#tests button")) {
  button.onclick=async()=>{
    const action=button.dataset.test;
    const buttons=document.querySelectorAll("#tests button");
    buttons.forEach(el=>el.disabled=true);
    $("testResult").textContent=action==="cycle"?"Testing a five-second pause…":"Checking Spotify…";
    try {
      const {result}=action ? await api("test",{action}) : await api("check",{});
      $("testResult").textContent=result;
      await refresh();
    } catch(error) {
      $("testResult").textContent=error.message;
    } finally {
      buttons.forEach(el=>el.disabled=false);
    }
  };
}
$("disconnect").onclick=task(async()=>{
  if(!confirm("Stop scheduling and remove Spotify authorization?")) return;
  state=await api("disconnect",{});
  fill();render();
});
$("setup").onclick=()=>tab("settings");
$("refresh").onclick=task(refresh);
for(const button of document.querySelectorAll("[data-tab]")) button.onclick=()=>{
  message("");tab(button.dataset.tab);render();
};
setInterval(countdown,1000);
setInterval(()=>{
  if(state?.nextWake && Date.now()>state.nextWake+5000 && !document.hidden && $("settings").hidden)
    refresh().catch(()=>message("Could not update the dashboard."));
},15000);
task(init)();
