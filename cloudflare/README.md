# Spotify Azan on Cloudflare

One deployment serves one Spotify Premium account. The scheduler runs even when the browser is closed. Don't run another scheduler for the same account at the same time.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/spyisme/spotify-azan)

## Cloudflare Free plan usage

**Expected Cloudflare cost is $0/month** for one personal deployment on the Free plan. You still need Spotify Premium. Your deployment shares quotas with other projects on your Cloudflare account. People who deploy on their own accounts use their own quotas.

These daily estimates assume five prayers, the default timing, Spotify playing at every pause, and ten brief dashboard visits. The auto-resume estimate includes all six follow-up checks per prayer.

| Resource | Free allowance per day | Manual resume (default) | Auto-resume on |
|---|---:|---:|---:|
| [Worker requests](https://developers.cloudflare.com/workers/platform/limits/) | 100,000 | 50 (0.05%) | 50 (0.05%) |
| [Durable Object requests](https://developers.cloudflare.com/durable-objects/platform/pricing/) | 100,000 | 20 (0.02%) | 50 (0.05%) |
| Durable Object storage writes | 100,000 | 20 (0.02%) | 80 (0.08%) |
| [D1 rows written](https://developers.cloudflare.com/d1/platform/pricing/) | 100,000 | 30 (0.03%) | 120 (0.12%) |
| D1 rows read | 5,000,000 | 70 (0.0014%) | 220 (0.0044%) |

These figures are estimates from the code. Setup, playback tests, retries and extra dashboard visits can increase usage. If your account reaches a Free plan limit, scheduled pauses may stop working until the quota resets.

## First setup

1. Click **Deploy to Cloudflare**. Keep `npm run deploy` as the deploy command. It tries to protect this Worker with Cloudflare Access.
2. Open the Worker URL. Sign in or follow **Finish securing your dashboard**. The defaults are **All traffic**, **Cloudflare account** and **7 days**. On shared accounts, choose an email-only policy for personal use.
3. On the Spotify step, copy the redirect URI. Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), choose **Web API** and add that exact URI. It ends with `/callback`.
4. Paste the Client ID and select **Connect Spotify**. Approve access on Spotify’s page. No Client Secret or pairing code is needed.
5. Back in the Worker, optionally check playback on your active device. Select **Continue to location** and confirm your city, time zone and calculation method.
6. Scheduling is checked by default and auto-resume is off. Select **Finish setup** to save your choices and open Home. If upgrading from the minute-by-minute scheduler, open Home once after deploying to start the clock.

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
- **Webhooks** sends an optional alert when Spotify accepts a scheduled pause. Playback tests and already paused sessions skip the alert.
- **Activity** lists the latest 50 events. The Worker never stores device names or tokens in this log.

The Worker stores settings, cached prayer times, pending playback state and the encrypted Spotify grant in D1. New installs generate a private encryption key in the Durable Object. Keep its storage intact. When upgrading, copy your previous encryption secret into the Worker secret `TOKEN_KEY` to retain the Spotify grant, or reconnect Spotify. City, country, time zone and calculation method are sent to AlAdhan for prayer times.

## Pause notifications

Open **Webhooks** and choose **Discord** or **Custom request**. Paste your webhook URL, select **Send test** to try the current form without changing playback, then **Save webhook**. Saving replaces the previous destination. **Remove webhook** turns alerts off and deletes the saved configuration.

Discord receives a message like “Spotify paused for Maghrib Azan (17:12).” The time is the scheduled prayer time in your selected zone, even when Spotify pauses early.

For a custom HTTPS endpoint, choose POST, PUT or PATCH. Enter one header per line, such as `Authorization: Bearer YOUR_TOKEN`. The default content type is JSON. For example, use this body to send the alert and separate prayer details.

```json
{
  "text": "{message}",
  "prayer": "{prayer}",
  "time": "{time}",
  "zone": "{zone}",
  "test": "{test}"
}
```

For plain text, set `Content-Type: text/plain` and use `{message}` as the body. Tests prefix the message with `[Test]` and set `{test}` to the string `true`. Scheduled alerts use `false`.

The Worker encrypts webhook settings in D1. Anyone with dashboard access can view them. Only use a trusted endpoint. The Worker makes one delivery attempt with a five-second timeout, skips redirects and records delivery errors in **Activity**.

## Worker updates

GitHub deployment copies, including private repositories, check the public Spotify Azan release at 00:17 and 12:17 UTC. GitHub can delay scheduled runs. The upstream repository skips the job. In your copy, open **Actions → Worker updates → Run workflow** to check immediately.

The workflow verifies the SHA-256 digest, then commits only cloudflare/release.js and cloudflare/release.json when the build number increases. Cloudflare Workers Builds deploys that bundle on push using your own Wrangler settings and bindings. Open **Update** beside **Activity** to compare the installed build with the published release. If a newer build is available, follow the link to the deployment repository’s workflow and select **Run workflow** on the default branch. The tab only checks when opened or refreshed. No deploy hook, personal token or Cloudflare credentials in GitHub are needed.

Keep GitHub Actions enabled and allow the workflow to write contents on the default branch. Connect that branch to Workers Builds with automatic deployments enabled and the deploy command `npm run deploy`. Check that the copy includes .github/workflows/worker-updates.yml. Private repositories use the owner's Actions allowance. A protected branch or restricted organization policy can block automated pushes.

Only enable updates if you trust [the upstream project](https://github.com/spyisme/spotify-azan) with your Worker's data. To stop updates, disable **Worker updates** in GitHub Actions. To deploy your own source edits instead of the packaged release, also switch the deploy command to npm run deploy:source.

Older copies need a one-time migration. Bring over the workflow, cloudflare directory, and package scripts from the current template. Preserve your own wrangler.jsonc and bindings. Remove obsolete deploy hooks if previously configured. New bindings and migrations may still require manual changes.

## Development

The published bundle is built from `cloudflare/entry.js`. For each Worker release, increment `cloudflare/version.js`, run `npm run package:worker` and `npm test`, then commit the generated `cloudflare/release.js` and `cloudflare/release.json` together with the source changes. Existing installations use those files for updates.

Use Node 24. Run `npm ci` and `npm test`. To run locally, add [a simulated Access identity](https://developers.cloudflare.com/changelog/post/2026-08-14-workers-access/) under `access.dev` in your local config, then run `npm run dev`. Use a separate Spotify test app with `http://127.0.0.1:8787/callback`.

For manual deployment, create a D1 database, replace the placeholder `database_id` in your local Wrangler config and run `npm run deploy`. The Worker initializes the schema automatically.

The deploy script needs permission to read and create [Access applications](https://developers.cloudflare.com/workers/configuration/cloudflare-access/). It protects only this Worker and leaves existing policies in place. The management token stays in the build environment.
