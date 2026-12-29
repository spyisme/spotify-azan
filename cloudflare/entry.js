import worker from "./worker.js";
import html from "./public/index.html";
import css from "./public/style.css";
import js from "./public/app.js";
import rules from "./public/_headers";
export {PrayerClock} from "./worker.js";

// Static Assets routing strips ctx.access. Serve these three small files directly.
const headers = Object.fromEntries(rules.trim().split("\n").slice(1).map(line=>{
  const i=line.indexOf(":");
  return [line.slice(0,i).trim(),line.slice(i+1).trim()];
}));
const file = (body,type) => () => new Response(body,{
  headers:{...headers,"Content-Type":type+"; charset=utf-8"}
});
const assets=new Map([
  ["/",file(html,"text/html")],
  ["/index.html",file(html,"text/html")],
  ["/style.css",file(css,"text/css")],
  ["/app.js",file(js,"text/javascript")]
]);
export default {
  fetch(request,env,ctx) { return worker.fetch(request,env,ctx,assets); }
};
