// Run in the standalone mirror after its tests pass.
import {build} from "esbuild";
import {createHash} from "node:crypto";
import {readFileSync,writeFileSync} from "node:fs";
import {version} from "./version.js";

await build({
  entryPoints:["cloudflare/entry.js"],outfile:"release.js",bundle:true,
  format:"esm",target:"es2022",platform:"neutral",
  loader:{".html":"text",".css":"text"},
  plugins:[{name:"dashboard",setup(builder){
    builder.onLoad({filter:/[\\/]public[\\/](app\.js|_headers)$/},args=>({
      contents:readFileSync(args.path,"utf8"),loader:"text"
    }));
  }}]
});
const sha256=createHash("sha256").update(readFileSync("release.js")).digest("hex");
writeFileSync("release.json",JSON.stringify({format:1,version,sha256})+"\n");
