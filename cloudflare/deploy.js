import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {configureAccess} from "./provision-access.js";
import {downloadRelease,source} from "./release-client.js";

const cli=fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js",import.meta.url));
const args=process.argv.slice(2);
const packaged=process.env.WORKERS_CI==="1" && args[0]!=="--source";
if (args[0]==="--source") args.shift();
const dir=mkdtempSync(join(tmpdir(),"azan-deploy-"));
const output=join(dir,"result.ndjson");
try {
  if (packaged || args[0]==="--latest") {
    // Use the local Wrangler and bindings. Never execute upstream build scripts.
    const bundle=join(dir,"release.js");
    const latest=args[0]==="--latest";
    const local=async url=>new Response(readFileSync(new URL(url.slice(source.length),import.meta.url)));
    writeFileSync(bundle,await downloadRelease(latest ? fetch : local));
    args.splice(0,latest ? 1 : 0,bundle,"--config","wrangler.jsonc","--no-bundle","--keep-vars");
  }
  if (packaged || args.includes("--no-bundle")) {
    // Only pass the repository slug. Git remotes can contain credentials.
    let {repository}=JSON.parse(readFileSync(new URL("./release.json",import.meta.url),"utf8"));
    if (!repository) {
      try {
        const remote=execFileSync("git",["remote","get-url","origin"],{encoding:"utf8",stdio:["ignore","pipe","ignore"]});
        repository=remote.trim().match(/github\.com[/:]([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i)?.[1];
      } catch { /* The dashboard can still direct users to their repositories. */ }
    }
    if (/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repository || ""))
      args.push("--var","AZAN_REPOSITORY:"+repository);
  }
  try {
    execFileSync(process.execPath,[cli,"deploy",...args],{
      stdio:"inherit",env:{...process.env,WRANGLER_OUTPUT_FILE_PATH:output}
    });
  } catch (error) {
    process.exitCode=error.status || 1;
  }
  if (!process.exitCode && !args.includes("--dry-run")) {
    try {
      // Use the actual deployment tag, including when the deploy button renamed the Worker.
      const rows=readFileSync(output,"utf8").trim().split(/\r?\n/).map(line=>JSON.parse(line));
      const deployed=rows.findLast(row=>row.type==="deploy");
      const token=process.env.CLOUDFLARE_API_TOKEN || JSON.parse(execFileSync(process.execPath,
        [cli,"auth","token","--json"],{stdio:["ignore","pipe","ignore"],encoding:"utf8"})).token;
      const result=await configureAccess(deployed,token,process.env.CLOUDFLARE_ACCOUNT_ID);
      console.log("Cloudflare Access:",result);
    } catch (error) {
      // Never print raw API errors, credentials or user details in public build logs.
      console.warn("Automatic Access setup unavailable"+(error.status ? " (HTTP "+error.status+")" : "")+
        ". Open the Worker URL for setup instructions. Dashboard access remains restricted.");
    }
  }
} finally {
  rmSync(dir,{recursive:true,force:true});
}
