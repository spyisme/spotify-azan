# Spotify Azan on Cloudflare

One deployment serves one Spotify Premium account. The scheduler runs even when the browser is closed. Don't run another scheduler for the same account at the same time.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/spyisme/spotify-azan)

## First setup

1. Sign in to Cloudflare and GitHub. Accept the Worker and D1 database names or choose your own. Set `ADMIN_KEY` to a unique random password of at least 24 characters. Save it in a password manager.
2. Open the deployed HTTPS URL. Only the sign-in page is public. Sign in with your owner key.
3. In **Settings**, copy the redirect URI. Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), choose **Web API** and add that exact URI. It ends with `/callback`.
4. Paste the Client ID, choose your location, check the calculation method and select **Save and connect Spotify**. Approve access in Spotify. No Client Secret or pairing code is needed.
5. Enable scheduling and save. The Worker runs once a minute. A [new cron trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/) can take up to 15 minutes to start.

If the deploy screen doesn't ask for the owner key, add it as an encrypted Worker secret under **Settings → Variables and Secrets**. The dashboard stays locked without it.

## Resume behavior

By default, press play yourself after prayer. If you enable same-device resume, the Worker records the Spotify device ID only when Spotify is playing and the pause request succeeds. Each minute it checks that playback remains paused on that device. If a track URI was available, it must also match.

A missing check, playback change, failed verification, settings change or missed resume window cancels the pending resume. A resume request targets the original device ID and is never retried. Both playback commands and schedule checks can be delayed by the network.

**A phone and its headphones have different identities.** Spotify's public Web API identifies the phone. A headset disconnect, a switch to speakers or a change and return between checks may be invisible. Leave auto-resume off if this matters.

## Dashboard and storage

- **Home** shows the next prayer, selected time zone's local prayer time and last schedule check.
- **Settings** controls location, timing, scheduling and optional resume. Disconnecting Spotify removes the stored grant. Signing out of the dashboard leaves scheduling running.
- **Settings → Test playback** lets you check the current player, pause it, or run a five-second pause and resume. **Test resume** only works within two minutes of **Test pause**. Both resume tests require the same Spotify device and work independently of scheduled auto-resume. Keep headphones connected throughout the test.
- **Activity** lists the latest 50 events. The Worker never stores device names or tokens in this log.

The Worker stores settings, cached prayer times, pending playback state and the encrypted Spotify grant in D1. Changing the owner key invalidates dashboard sessions and the stored grant. Disconnect and reconnect Spotify with the new key. City, country, time zone and calculation method are sent to AlAdhan for prayer times.

## Development

Use Node 24. Run `npm ci`, set a private test key in `.dev.vars`, then run `npm run dev`. Use a separate Spotify test app with `http://127.0.0.1:8787/callback`. Run `npm test` for the offline checks.

For manual deployment, create a D1 database and replace the placeholder `database_id` in your local Wrangler config. Deploy with `npm run deploy`, then set the Worker secret using `npx wrangler secret put ADMIN_KEY`. The Worker initializes the schema automatically.
