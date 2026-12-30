import {version} from "./version.js";

// The refs form is GitHub's canonical raw URL and avoids a redirect in Workers.
export const source="https://api.github.com/repos/spyisme/spotify-azan-cloudflare/contents/";
const headers={"Accept":"application/vnd.github.raw+json","User-Agent":"spotify-azan-update-check"};
async function direct(request,url,options) {
  const response=await request(url,{...options,redirect:"manual"});
  if (response.status>=300 && response.status<400) throw Error("Release URL redirected");
  return response;
}

export async function latestRelease(request=fetch) {
  const response=await direct(request,source+"release.json?ref=main",{headers,signal:AbortSignal.timeout(7000)});
  if (!response.ok) throw Error("Release unavailable");
  const release=await response.json();
  if (release.format!==1 || !Number.isSafeInteger(release.version) || release.version<1 ||
      !/^[a-f0-9]{64}$/.test(release.sha256)) throw Error("Unsupported release");
  return release;
}

export async function downloadRelease(request=fetch) {
  const release=await latestRelease(request);
  if (release.version<version) throw Error("Refusing to install an older release");
  const response=await direct(request,source+"release.js?ref=main",{headers,signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw Error("Worker download failed");
  const bytes=await response.arrayBuffer();
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  const hex=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
  if (hex!==release.sha256) throw Error("Worker checksum mismatch. Retry after the release finishes publishing.");
  return new Uint8Array(bytes);
}
