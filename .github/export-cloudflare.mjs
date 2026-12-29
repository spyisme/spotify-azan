import {execFileSync} from "node:child_process";
import {copyFileSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";

// Export tracked deployment files only. Never copy the checkout or local secrets.
const out=process.argv[2];
mkdirSync(out);
const files=execFileSync("git",["ls-files","-z","--","cloudflare/*.js","cloudflare/public"],
  {encoding:"utf8"}).split("\0").filter(Boolean);
for (const path of [...files,"package.json","package-lock.json","wrangler.jsonc"]) {
  mkdirSync(dirname(join(out,path)),{recursive:true});
  copyFileSync(path,join(out,path));
}
copyFileSync("windows/zones.json",join(out,"cloudflare/zones.json"));
const worker=join(out,"cloudflare/worker.js");
writeFileSync(worker,readFileSync(worker,"utf8").replace("../windows/zones.json","./zones.json"));
writeFileSync(join(out,".gitignore"),"node_modules/\n.wrangler/\n.dev.vars*\n.env*\n");
const readme=readFileSync("cloudflare/README.md","utf8");
writeFileSync(join(out,"README.md"),readme+
  "\n---\n\nAutomatically synced from [Spotify Azan](https://github.com/spyisme/spotify-azan). Please submit changes and issues there.\n");
