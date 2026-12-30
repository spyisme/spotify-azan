import {version} from "./version.js";

// The refs form is GitHub's canonical raw URL and avoids a redirect in Workers.
export const source="https://api.github.com/repos/spyisme/spotify-azan-cloudflare/contents/";
const headers={"Accept":"application/vnd.github+json","User-Agent":"spotify-azan-update-check"};
function decodeContent(data) {
  if (data?.encoding!=="base64" || typeof data.content!=="string") throw Error("Invalid GitHub release response");
  return Uint8Array.from(atob(data.content.replace(/\s/g,"")),c=>c.charCodeAt(0));
}
async function githubFile(request,name,timeout) {
  const response=await request(source+name+"?ref=main",{headers,redirect:"manual",signal:AbortSignal.timeout(timeout)});
  if (response.status>=300 && response.status<400) throw Error("Release URL redirected");
  if (!response.ok) throw Error("GitHub release file unavailable");
  return decodeContent(await response.json());
}

export async function latestRelease(request=fetch) {
  const release=JSON.parse(new TextDecoder().decode(await githubFile(request,"release.json",7000)));
  if (release.format!==1 || !Number.isSafeInteger(release.version) || release.version<1 ||
      !/^[a-f0-9]{64}$/.test(release.sha256)) throw Error("Unsupported release");
  return release;
}

export async function downloadRelease(request=fetch) {
  const release=await latestRelease(request);
  if (release.version<version) throw Error("Refusing to install an older release");
  const bytes=await githubFile(request,"release.js",15000);
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  const hex=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
  if (hex!==release.sha256) throw Error("Worker checksum mismatch. Retry after the release finishes publishing.");
  return new Uint8Array(bytes);
}
