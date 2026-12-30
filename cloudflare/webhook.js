function headersFor(lines) {
  const headers = new Headers({"Content-Type":"application/json"});
  for (const line of lines.split("\n")) {
    if (!line.trim()) continue;
    const i=line.indexOf(":"), name=line.slice(0,i).trim();
    if (i<1 || /^(host$|connection$|content-length$|transfer-encoding$|cf-|x-forwarded-|proxy-)/i.test(name))
      throw Error("Invalid header");
    headers.set(name,line.slice(i+1).trim());
  }
  return headers;
}

export function validateWebhook(data) {
  if (!data || !["discord","custom"].includes(data.type)) return "Choose Discord or Custom request.";
  if (new TextEncoder().encode(JSON.stringify(data)).length>60000) return "Webhook settings are too large.";
  let url;
  try { url=new URL(data.url); } catch { return "Enter a valid webhook URL."; }
  const host=url.hostname.replace(/\.$/,"");
  if (typeof data.url!=="string" || data.url.length>2048 || url.protocol!=="https:" ||
      url.username || url.password || url.hash || !host.includes(".") ||
      /(^|\.)(localhost|internal|local)$|^\[|^\d+\.\d+\.\d+\.\d+$/i.test(host))
    return "Use a public HTTPS domain without embedded credentials or fragments.";
  if (data.type==="discord") {
    if (!/^(?:(?:canary|ptb)\.)?discord(?:app)?\.com$/.test(host) ||
        !/^\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+\/?$/.test(url.pathname))
      return "Paste the webhook URL copied from Discord.";
    return;
  }
  if (!["POST","PUT","PATCH"].includes(data.method)) return "Choose POST, PUT or PATCH.";
  if (typeof data.headers!=="string" || data.headers.length>4096 ||
      typeof data.body!=="string" || data.body.length>8192) return "Check the header and body lengths.";
  let headers;
  try { headers=headersFor(data.headers); }
  catch { return "Use one valid header per line, like Authorization: Bearer token."; }
  if (data.body && /json/i.test(headers.get("Content-Type"))) {
    try { JSON.parse(data.body); }
    catch { return "Enter valid JSON or set Content-Type to text/plain for plain text."; }
  }
}

export async function sendWebhook(config, prayer, zone, test=false) {
  const time=new Intl.DateTimeFormat("en-GB",{timeZone:zone,hour:"2-digit",minute:"2-digit"}).format(prayer.at);
  const message=(test?"[Test] ":"")+"Spotify paused for "+prayer.name+" Azan ("+time+").";
  const values={message,prayer:prayer.name,time,zone,test:String(test)};
  const discord=config.type==="discord";
  const response=await fetch(config.url,{
    method:discord?"POST":config.method,
    headers:headersFor(discord?"":config.headers),
    body:discord ? JSON.stringify({content:message,allowed_mentions:{parse:[]}}) :
      config.body.replace(/\{(message|prayer|time|zone|test)\}/g,(_,key)=>values[key]),
    redirect:"manual", signal:AbortSignal.timeout(5000)
  });
  await response.body?.cancel();
  return response.ok ? null : "Webhook returned HTTP "+response.status+".";
}
