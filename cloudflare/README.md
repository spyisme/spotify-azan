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

On Cloudflare Workers Builds, `npm run deploy` on `main` installs the latest published Worker from this repository. It tries to create a deploy hook and store it as the Worker secret `AZAN_UPDATE_HOOK`. The first dashboard visit after setup enables daily updates. Check **Settings → Worker updates** to confirm. The Cloudflare API token stays in the build environment.

To use only your own source files, choose `npm run deploy:source` as the deploy command during setup. Local `npm run deploy` also builds from source.

Open **Settings → Worker updates** to see the installed build and check for a newer release. Opening the dashboard checks the public release manifest at most once a day. **Check now** bypasses the cache. Home shows a notice when a newer build is available.

Use automatic installation only if you trust the maintainers of [the deployment repository](https://github.com/spyisme/spotify-azan) to publish code that will run with access to your Worker’s data, including Spotify credentials and webhook settings.

If Cloudflare denies hook creation or the build lacks the required permissions, the deployment can still succeed. When the dashboard shows auto-update is off and no automatic hook is available, follow these steps.

1. In Cloudflare, open your existing Worker and go to **Settings → Builds**. A Git-connected production branch is required.
2. Change the deploy command to `npm run deploy:latest`. This uses your local Wrangler configuration, Worker name, database and Durable Object bindings. It downloads the published bundle and checks its SHA-256 digest against the release manifest. Your Git files stay unchanged. Custom edits to the Worker code will no longer run.
3. In **Deploy Hooks**, create a [hook for the production branch](https://developers.cloudflare.com/workers/ci-cd/builds/deploy-hooks/). Treat its URL as a secret.
4. Paste the URL into **Settings → Worker updates → Set up auto-update** on the Spotify Azan dashboard. Select **Enable auto-update**. The encrypted hook is stored in a separate Durable Object instance. No Cloudflare management token is needed at runtime.

The first check runs after about one minute, then daily even with scheduling off. **Update now** requests a build immediately when a newer version is available. A queued build can still fail. Check the build history in Cloudflare and reload the dashboard after deployment. Each version gets one automatic build request after Cloudflare accepts it. If needed, retry manually after ten minutes.

To stop automatic checks in the background, select **Turn off auto-update**. Set `npm run deploy:source` in Cloudflare to build from your own repository again. This can revert the Worker to the code in your repository. Delete the unused hook in Cloudflare.

**Upgrading from the retired repository** requires one manual update. Use the current [main branch](https://github.com/spyisme/spotify-azan) with your existing `wrangler.jsonc` and bindings. Run `npm ci` and `npm run deploy` for the same Worker. Future releases requiring binding changes or migrations may still need a manual upgrade.

## Development

The published bundle is built from `cloudflare/entry.js`. For each Worker release, increment `cloudflare/version.js`, run `npm run package:worker` and `npm test`, then commit the generated `cloudflare/release.js` and `cloudflare/release.json` together with the source changes. Existing installations use those files for updates.

Use Node 24. Run `npm ci` and `npm test`. To run locally, add [a simulated Access identity](https://developers.cloudflare.com/changelog/post/2026-08-14-workers-access/) under `access.dev` in your local config, then run `npm run dev`. Use a separate Spotify test app with `http://127.0.0.1:8787/callback`.

For manual deployment, create a D1 database, replace the placeholder `database_id` in your local Wrangler config and run `npm run deploy`. The Worker initializes the schema automatically.

The deploy script needs permission to read and create [Access applications](https://developers.cloudflare.com/workers/configuration/cloudflare-access/). It protects only this Worker and leaves existing policies in place. The management token stays in the build environment.
