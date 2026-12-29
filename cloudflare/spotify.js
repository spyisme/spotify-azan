export const encode = buf => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
const decode = str => Uint8Array.from(atob(str.replaceAll("-","+").replaceAll("_","/")), c=>c.charCodeAt(0));
export const bytes = s => new TextEncoder().encode(s);
export const hash = async s => encode(await crypto.subtle.digest("SHA-256",bytes(s)));
export const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));

async function storageKey(key) {
  const raw = await crypto.subtle.digest("SHA-256",bytes("spotify-azan/tokens/"+key));
  return crypto.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt","decrypt"]);
}
export async function seal(value,key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({name:"AES-GCM",iv},await storageKey(key),bytes(JSON.stringify(value)));
  return encode(iv)+"."+encode(data);
}
export async function open(value,key) {
  const [iv,data] = value.split(".");
  const plain = await crypto.subtle.decrypt({name:"AES-GCM",iv:decode(iv)},await storageKey(key),decode(data));
  return JSON.parse(new TextDecoder().decode(plain));
}

export class SpotifyError extends Error {}
export async function begin(state, origin, session) {
  const verifier = random(), nonce = random();
  state.auth = {nonce,verifier,session:await hash(session),expires:Date.now()+600000};
  const query = new URLSearchParams({
    response_type:"code", client_id:state.settings.client, redirect_uri:origin+"/callback",
    scope:"user-read-playback-state user-modify-playback-state",state:nonce,
    code_challenge_method:"S256",code_challenge:await hash(verifier)
  });
  return "https://accounts.spotify.com/authorize?"+query;
}

async function token(client, params) {
  const r = await fetch("https://accounts.spotify.com/api/token",{
    method:"POST", body:new URLSearchParams({client_id:client,...params}),
    signal:AbortSignal.timeout(6000), redirect:"manual"
  });
  if (!r.ok) throw new SpotifyError(r.status===400 ? "Reconnect Spotify in Settings." : "Spotify sign-in unavailable.");
  const t = await r.json();
  if (!t.access_token || !(t.expires_in > 0)) throw new SpotifyError("Invalid Spotify authorization.");
  return {access:t.access_token,refresh:t.refresh_token,expires:Date.now()+t.expires_in*1000-90000};
}

export async function complete(state, url, session, key) {
  const auth = state.auth;
  if (!auth || auth.nonce !== url.searchParams.get("state") || auth.expires <= Date.now() ||
      auth.session !== await hash(session)) throw new SpotifyError("Sign-in expired. Try again.");
  state.auth = null;
  const code = url.searchParams.get("code");
  if (!code) throw new SpotifyError("Sign-in cancelled.");
  const grant = await token(state.settings.client,{grant_type:"authorization_code",code,
    redirect_uri:url.origin+"/callback",code_verifier:auth.verifier});
  if (!grant.refresh) throw new SpotifyError("Missing Spotify refresh permission.");
  state.credentials = await seal(grant,key);
}

export function spotify(state,key,commit) {
  let grant;
  async function access(force=false) {
    grant ??= await open(state.credentials,key);
    if (force || Date.now() >= grant.expires) {
      const next = await token(state.settings.client,{grant_type:"refresh_token",refresh_token:grant.refresh});
      next.refresh ||= grant.refresh;
      state.credentials = await seal(next,key);
      grant = next;
      await commit();
    }
    return grant.access;
  }
  const base = "https://api.spotify.com/v1/me/player";
  async function send(url, method, force=false) {
    const bearer = await access(force);
    const response = await fetch(url,{method,headers:{Authorization:"Bearer "+bearer},
      signal:AbortSignal.timeout(6000),redirect:"manual"});
    if (method==="GET" && !force && response.status===401) return send(url,method,true);
    if (![200,204].includes(response.status)) {
      const messages = {401:"Reconnect Spotify in Settings.",403:"Spotify denied access. Check Premium and app permissions.",
        429:"Spotify rate limit reached. Check again later."};
      throw new SpotifyError(messages[response.status] || "Spotify request failed ("+response.status+").");
    }
    return response;
  }
  return {
    async player(){
      const r = await send(base,"GET");
      return r.status===204 ? null : r.json();
    },
    async command(action,id){
      if (!["play","pause"].includes(action) || !id) throw new Error("Invalid command");
      await send(base+"/"+action+"?"+new URLSearchParams({device_id:id}),"PUT");
    }
  };
}
