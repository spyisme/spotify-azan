import {version} from "./version.js";

// The refs form is GitHub's canonical raw URL and avoids a redirect in Workers.
export const source="https://raw.githubusercontent.com/spyisme/spotify-azan/refs/heads/main/cloudflare/";
const headers={"User-Agent":"spotify-azan-update-check"};
async function githubFile(request,name,timeout) {
  const response=await request(source+name,{headers,redirect:"follow",signal:AbortSignal.timeout(timeout)});
  if (!response.ok) throw Error("GitHub "+name+" returned HTTP "+response.status);
  if (response.url && new URL(response.url).hostname!=="raw.githubusercontent.com")
    throw Error("Release URL left GitHub raw host");
  return new Uint8Array(await response.arrayBuffer());
}

export async function latestRelease(request=fetch) {
  const release=JSON.parse(new TextDecoder().decode(await githubFile(request,"release.json",7000)));
  if (release.format!==1 || !Number.isSafeInteger(release.version) || release.version<1 ||
      !/^[a-f0-9]{64}$/.test(release.sha256)) throw Error("Unsupported release");
  return release;
}

export async function downloadRelease(request=fetch,release=undefined) {
  release ??= await latestRelease(request);
  if (release.version<version) throw Error("Refusing to install an older release");
  const bytes=await githubFile(request,"release.js",15000);
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  const hex=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
  if (hex!==release.sha256) throw Error("Worker checksum mismatch. Retry after the release finishes publishing.");
  return new Uint8Array(bytes);
}
