// Run in the deployment process only. No management token is bound to the Worker.
export async function configureAccess(deployed,token,account,request=fetch) {
  const tag=deployed?.worker_tag;
  const name=deployed?.worker_name;
  if (!token || !/^[a-f0-9]{32}$/i.test(tag) || !name) throw Error("Missing deployment identity");
  const signal=AbortSignal.timeout(30000);
  async function api(path,body) {
    const response=await request("https://api.cloudflare.com/client/v4"+path,{
      method:body?"POST":"GET",redirect:"error",signal,
      headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
      body:body && JSON.stringify(body)
    });
    if (!response.ok) throw Object.assign(Error("Cloudflare request failed"),{status:response.status});
    const data=await response.json();
    if (!data.success) throw Error("Cloudflare rejected request");
    return data;
  }
  if (!account) {
    const accounts=await api("/accounts?per_page=2");
    if (accounts.result.length!==1) throw Error("Ambiguous account");
    account=accounts.result[0].id;
  }
  if (!/^[a-f0-9]{32}$/i.test(account)) throw Error("Invalid account");
  const path="/accounts/"+account+"/access/apps";
  const hosts=(deployed.targets || []).flatMap(target=>{
    try { return [new URL(target).hostname]; } catch { return []; }
  });
  // Never replace existing applications or add an Allow rule to an existing policy.
  for (let page=1; ;page++) {
    const data=await api(path+"?page="+page+"&per_page=50");
    for (const app of data.result) {
      const destinations=app.destinations || [];
      const domains=[app.domain,...(app.self_hosted_domains || []),...destinations.map(d=>d.uri)];
      if (destinations.some(d=>d.worker_id===tag || d.type==="all_workers") ||
          domains.some(d=>d && hosts.includes(d.split("/")[0])) || app.name==="Spotify Azan - "+name)
        return "Existing Access configuration preserved.";
    }
    if (page>=(data.result_info?.total_pages ?? 1)) break;
  }
  // An account-scoped build token may have no human identity. Never guess an owner.
  const {email}= (await api("/user")).result;
  if (typeof email!=="string" || !/^[^@\s]+@[^@\s]+$/.test(email)) throw Error("No user email");
  const created=await api(path,{
    type:"self_hosted",name:"Spotify Azan - "+name,
    destinations:[{type:"worker",worker_id:tag}],
    policies:[{name:"Deployment owner",decision:"allow",include:[{email:{email}}]}]
  });
  if (!created.result?.id) throw Error("Creation unconfirmed");
  return "Created an email-only policy for the deploying user.";
}
