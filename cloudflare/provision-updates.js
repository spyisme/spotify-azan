import {downloadRelease,source} from "./release-client.js";

// Raw branch URLs can have different cache ages just after a release.
export async function buildBundle(request=fetch) {
  try {
    return await downloadRelease(request);
  } catch {
    const alternate=source.replace("/refs/heads/main/","/main/");
    return downloadRelease((url,options)=>request(url.replace(source,alternate),options));
  }
}

const secret="AZAN_UPDATE_HOOK";
const name="Spotify Azan automatic updates";

export function automaticBuild(env,args) {
  return env.WORKERS_CI==="1" && env.WORKERS_CI_BRANCH==="main" && !args.includes("--source");
}

// Runs only during the production build. Never send the build token to the Worker.
export async function provisionUpdates(deployed,token,account,request=fetch) {
  const worker=deployed?.worker_name;
  if (!token || !/^[a-z0-9-]+$/i.test(worker || ""))
    throw Error("Missing build identity");
  const signal=AbortSignal.timeout(30000);
  async function api(path,method="GET",body) {
    const response=await request("https://api.cloudflare.com/client/v4/accounts/"+account+path,{
      method,signal,redirect:"error",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
      body:JSON.stringify(body)
    });
    if (!response.ok) throw Object.assign(Error("Setup failed"),{status:response.status});
    const data=await response.json();
    if (!data.success) throw Error("Setup failed");
    return data.result;
  }
  if (!account) {
    const response=await request("https://api.cloudflare.com/client/v4/accounts?per_page=2",{
      headers:{Authorization:"Bearer "+token},redirect:"error",signal
    });
    if (!response.ok) throw Error("Account lookup failed");
    const data=await response.json();
    if (data.success && data.result.length===1) account=data.result[0].id;
  }
  if (!/^[a-f0-9]{32}$/i.test(account || "")) throw Error("Missing account");
  const secrets="/workers/scripts/"+worker+"/secrets";
  if ((await api(secrets)).some(item=>item.name===secret)) return;
  const hooks="/builds/workers/"+worker+"/deploy_hooks";
  let hook;
  try {
    hook=await api(hooks,"POST",{branch:"main",deploy_hook_name:name});
  } catch(error) {
    if (error.status!==409) throw error;
    hook=(await api(hooks)).find(item=>item.deploy_hook_name===name && item.branch==="main");
  }
  if (!/^[a-f0-9-]{32,36}$/i.test(hook?.deploy_hook_uuid || "") || hook.branch!=="main")
    throw Error("Invalid hook");
  await api(secrets,"PUT",{name:secret,type:"secret_text",
    text:"https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/"+hook.deploy_hook_uuid});
}
