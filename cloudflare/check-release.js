import {readFile,writeFile} from "node:fs/promises";
import {latestRelease,downloadRelease} from "./release-client.js";

const manifest=new URL("./release.json",import.meta.url);
const installed=JSON.parse(await readFile(manifest,"utf8"));
const latest=await latestRelease();
if (!Number.isSafeInteger(installed.version)) throw Error("Invalid installed version");
console.log("Installed build",installed.version,"Published build",latest.version);
if (latest.version>installed.version) {
  // Only copy verified data. Never execute downloaded code in the write-enabled job.
  const bytes=await downloadRelease(fetch,latest);
  await writeFile(new URL("./release.js",import.meta.url),bytes);
  const repository=process.env.GITHUB_REPOSITORY;
  await writeFile(manifest,JSON.stringify({format:1,version:latest.version,sha256:latest.sha256,repository})+"\n");
}
