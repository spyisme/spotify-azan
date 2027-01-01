import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {downloadRelease} from "./release-client.js";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {configureAccess} from "./provision-access.js";
import {automaticBuild,provisionUpdates} from "./provision-updates.js";

const cli=fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js",import.meta.url));
const args=process.argv.slice(2);
const automatic=automaticBuild(process.env,args);
if (args[0]==="--source") args.shift();
else if (automatic && args[0]!=="--latest") args.unshift("--latest");
const dir=mkdtempSync(join(tmpdir(),"azan-deploy-"));
const output=join(dir,"result.ndjson");
try {
  if (args[0]==="--latest") {
    // Use the local Wrangler and bindings. Never execute upstream build scripts.
    const bundle=join(dir,"release.js");
    writeFileSync(bundle,await downloadRelease());
    args.splice(0,1,bundle,"--config","wrangler.jsonc","--no-bundle","--keep-vars");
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
      if (automatic) {
        try {
          await provisionUpdates(deployed,token,process.env.CLOUDFLARE_ACCOUNT_ID);
          console.log("Auto-update hook ready.");
        } catch(error) {
          console.warn("Auto-update setup unavailable"+(error.status ? " (HTTP "+error.status+")" : "")+
            ". See Settings > Worker updates for manual setup.");
        }
      }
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
