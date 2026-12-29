# Spotify Azan on Cloudflare

One deployment serves one Spotify Premium account. The scheduler runs even when the browser is closed. Don't run another scheduler for the same account at the same time.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/spyisme/spotify-azan)

## First setup

1. Click **Deploy to Cloudflare**. Keep `npm run deploy` as the deploy command. It tries to protect this Worker with Cloudflare Access.
2. Open the Worker URL. Sign in or follow **Finish securing your dashboard** if automatic setup was unavailable. Allow only your email. On shared accounts, **Cloudflare account** includes every member.
3. In **Settings**, copy the redirect URI. Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), choose **Web API** and add that exact URI. It ends with `/callback`.
4. Paste the Client ID, choose your location, check the calculation method and select **Save and connect Spotify**. Approve access in Spotify. No Client Secret or pairing code is needed.
5. Enable scheduling and save. Home shows the next scheduled check. If upgrading from the minute-by-minute scheduler, open Home once after deploying to start the clock.

The dashboard stays locked without Cloudflare Access. Anyone allowed by the policy can manage playback. To restrict a shared policy further, set the Worker variable `ACCESS_EMAIL` to your own email.

## Schedule

A [Durable Object alarm](https://developers.cloudflare.com/durable-objects/api/alarms/) wakes five minutes before each prayer to refresh AlAdhan times and check Spotify. At your pause time the Worker reads playback again. Start playback before that point. It won't keep trying to pause music started later. Failed prayer lookups use cached times and retry after 15 minutes.

With the default settings, five prayers take about 10 alarms per day. Optional auto-resume adds up to six checks per successful pause with the default offsets. Disabling scheduling removes the alarm.

## Resume behavior

By default, press play yourself after prayer. If you enable same-device resume, the Worker records the Spotify device ID only when Spotify is playing and the pause request succeeds. Each minute it checks that playback remains paused on that device. If a track URI was available, it must also match.

A missing check, playback change, failed verification, settings change or missed resume window cancels the pending resume. A resume request targets the original device ID and is never retried. Both playback commands and schedule checks can be delayed by the network.

**A phone and its headphones have different identities.** Spotify's public Web API identifies the phone. A headset disconnect, a switch to speakers or a change and return between checks may be invisible. Leave auto-resume off if this matters.

## Dashboard and storage

- **Home** shows the next prayer, selected time zone's local prayer time and last schedule check.
- **Settings** controls location, timing, scheduling and optional resume. Disconnecting Spotify removes the stored grant. Signing out of the dashboard leaves scheduling running.
- **Settings → Test playback** lets you check the current player, pause it, or run a five-second pause and resume. **Test resume** only works within two minutes of **Test pause**. Both resume tests require the same Spotify device and work independently of scheduled auto-resume. Keep headphones connected throughout the test.
- **Activity** lists the latest 50 events. The Worker never stores device names or tokens in this log.

The Worker stores settings, cached prayer times, pending playback state and the encrypted Spotify grant in D1. New installs generate a private encryption key in the Durable Object. Keep its storage intact. When upgrading, copy your previous encryption secret into the Worker secret `TOKEN_KEY` to retain the Spotify grant, or reconnect Spotify. City, country, time zone and calculation method are sent to AlAdhan for prayer times.

## Development

Use Node 24. Run `npm ci` and `npm test`. To run locally, add [a simulated Access identity](https://developers.cloudflare.com/changelog/post/2026-08-14-workers-access/) under `access.dev` in your local config, then run `npm run dev`. Use a separate Spotify test app with `http://127.0.0.1:8787/callback`.

For manual deployment, create a D1 database, replace the placeholder `database_id` in your local Wrangler config and run `npm run deploy`. The Worker initializes the schema automatically.

The deploy script uses the deployment token’s [user email](https://developers.cloudflare.com/api/resources/user/methods/get/) and needs permission to read and create [Access applications](https://developers.cloudflare.com/workers/configuration/cloudflare-access/). Use a personal deployment identity. If the token belongs to a different person, that person could receive dashboard access. Existing policies are left in place. The management token stays in the build environment.
