export function accessPage(denied=false) {
  const title=denied ? "Try another account" : "Finish securing your dashboard";
  const content=denied ? `
    <p>This account can’t open Spotify Azan. Sign out of Cloudflare Access, then return here with the email allowed by the dashboard owner.</p>
    <a class="button" href="/cdn-cgi/access/logout">Sign out of Access</a>` : `
    <p>Spotify Azan is deployed. Set up Cloudflare Access once to keep your settings and playback controls private.</p>
    <ol>
      <li>Open <b>Workers &amp; Pages</b> and select this Worker.</li>
      <li>Under <b>Access</b>, choose <b>Protect this Worker behind Access</b> and select <b>All traffic</b>.</li>
      <li>Choose <b>Cloudflare account</b>, set the session to <b>7 days</b> and select <b>Apply Access</b>.</li>
    </ol>
    <p>On a shared account, choose an email-only policy if you want to keep playback controls to yourself.</p>
    <a class="button" href="https://dash.cloudflare.com/?to=/:account/workers-and-pages" target="_blank" rel="noopener noreferrer">Open Cloudflare ↗</a>`;
  return new Response(`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Spotify Azan · Private dashboard</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#0d1a1e;color:#f3fbf8;font:16px/1.55 system-ui,sans-serif}
main{width:min(100% - 32px,500px);margin:clamp(24px,8vh,90px) auto}
header{display:flex;align-items:center;gap:12px;font-weight:700;font-size:20px;margin-bottom:24px}
header:before{content:"";width:29px;height:29px;border-radius:100%;box-shadow:inset 8px -5px #8cedc6;transform:rotate(-16deg)}
section{padding:clamp(20px,5vw,32px);background:#14272c;border:1px solid #294247;border-radius:22px}
small{color:#8cedc6;font-weight:650;letter-spacing:.1em}h1{font-size:clamp(25px,6vw,31px);line-height:1.16;margin:10px 0}
p,li{color:#bed1d2}b{color:#f3fbf8}ol{padding:0;list-style:none;counter-reset:item;margin:24px 0}
li{position:relative;margin:18px 0;padding-left:40px}li:before{counter-increment:item;content:counter(item);position:absolute;left:0;background:#254549;color:#8cedc6;border-radius:50%;width:28px;text-align:center;line-height:28px;font-weight:bold}
a{display:block;text-align:center;color:#8cedc6;font-weight:600;text-decoration:none;padding:12px}
.button{background:#8cedc6;color:#102326;border-radius:12px}a:hover{text-decoration:underline}
</style></head><body><main><header>Spotify Azan</header><section>
<small>PRIVATE DASHBOARD</small><h1>${title}</h1>${content}
<a href="/">Try again</a></section></main></body></html>`,{
    status:403,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store",
      "Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff",
      "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}
  });
}
