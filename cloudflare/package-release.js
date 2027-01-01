// Publish alongside the sources so existing installations can update from main.
import {build} from "esbuild";
import {createHash} from "node:crypto";
import {readFileSync,writeFileSync} from "node:fs";
import {version} from "./version.js";

await build({
  entryPoints:["cloudflare/entry.js"],outfile:"cloudflare/release.js",bundle:true,
  format:"esm",target:"es2022",platform:"neutral",
  loader:{".html":"text",".css":"text"},
  plugins:[{name:"dashboard",setup(builder){
    builder.onLoad({filter:/[\\/]public[\\/](app\.js|_headers|index\.html|style\.css)$/},args=>({
      contents:readFileSync(args.path,"utf8").replace(/\r\n/g,"\n"),loader:"text"
    }));
  }}]
});
const sha256=createHash("sha256").update(readFileSync("cloudflare/release.js")).digest("hex");
writeFileSync("cloudflare/release.json",JSON.stringify({format:1,version,sha256})+"\n");
