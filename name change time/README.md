# Name Change Time

A BetterDiscord plugin that changes your **real Discord display name** to a clock, such as `14:05:09`, as often as Discord's hidden profile limit allows.

## Important: this is real-only now

Version 2 removed the local-only mode. Every clock update is a real `PATCH /users/@me` request. There is no private per-second name that only you can see.

A real display name cannot update every second. Discord controls the pace on its servers. The plugin preview updates every second, but the profile update is deliberately slowed down and backed off when Discord says no.

## Install

1. Install [BetterDiscord](https://betterdiscord.app/) if you haven't already.
2. In Discord, open **User Settings → Plugins → Open Plugins Folder**.
3. Copy `NameChangeTime.plugin.js` into that folder.
4. Enable **Name Change Time**, then open its settings.
5. Turn on **Clock name** when you are ready to change your real profile.

On macOS, the plugins folder is usually:

```text
~/Library/Application Support/BetterDiscord/plugins
```

## Settings

- **Clock name** — turns real profile updates on or off. Turning it off restores the original display name that was saved before the clock started.
- **Timezone shift** — hours to add to your local time. `0` is local, `3` is three hours ahead, `-5` is five behind. Half hours such as `5.5` work.
- **24-hour clock** — on by default. Turn it off for `2:05:09 PM`.
- **Check limit** — sends **one** no-op profile update using the current display name, then displays whatever Discord returns about the limit. It does not change the name and does not loop or probe, but Discord may still count the request against the hidden allowance.
- **Clear display name** — recovery action. Removes the display name so Discord shows your username. Turn Clock name off first.

## What Discord will tell you about the limit

Discord does **not** publish a numeric display-name limit. The public support page says display names can be changed "whenever you want – even from one minute to the next"; the **2 changes per week** rule applies to the account **username**, not the display name.

The API tells a different story. Discord staff have confirmed that `PATCH /users/@me` uses intentional non-standard profile limits, and that they do not plan to document the sub-limits. The documented API rate-limit guidance says per-route limits are not published and clients should read response headers.

There is also an important limitation for user tokens: Discord often exposes only `Retry-After`, `X-RateLimit-Global`, and `X-RateLimit-Scope`, not `X-RateLimit-Limit` / `Remaining` / `Bucket`. So **Check limit may honestly report that Discord did not reveal a bucket.** That is not a bug. A single no-op check cannot discover a hidden limit that Discord does not expose.

### What this account actually observed

The previous version made 10 rapid real updates and all 10 were accepted between `22:25:36` and `22:25:56`. A 429 arrived at `22:25:58`, and a restore attempt 20.7 seconds later was also 429.

That proves a short-window burst limit exists. It does **not** prove a bucket such as "10 per 10 minutes"; no public source verifies the display-name window. Do not repeatedly send changes just to find the boundary. Discord staff explicitly ask clients not to reverse-engineer this endpoint.

### What the plugin does about it

- Starts with a conservative **70-second** interval between real updates.
- Reads `X-RateLimit-Limit`, `Remaining`, `Reset-After`, and `Retry-After` when Discord returns them and adjusts the interval.
- Honors 429 `retry_after` and pauses until the cooldown.
- Treats a `400` / `50035` field error containing a `RATE_LIMIT` code as the hidden anti-abuse limiter and pauses for an hour instead of guessing a short retry.
- Persists the original name, the last applied clock name, dirty/restore state, and learned cooldown values across restarts.
- Shows the last accepted time when rate-limited. It never falls back to a local fake name.

Expect roughly one real update per minute at best, often slower. Server nicknames still take priority over the global display name.

## Recovery from the old version

Version 1 did not save the original display name. If your Discord profile still shows a value such as `22:25:56`, version 2 treats that clock-shaped value as an unknown leftover, **not** as your real name.

- Turning Clock name off will clear the leftover to your username instead of restoring the clock.
- If the automatic restore fails because of the rate limit, the plugin saves a pending restore and retries later.
- You can also use **Clear display name** in the settings, or set a new display name manually in Discord.

If you had a real display name before the clock and want it back, enter it manually in Discord. The old value cannot be recovered by the plugin.

## Notes and caveats

- Client mods and automated account changes are against Discord's Terms of Service. Use this at your own risk.
- A background clock changes your profile even when you are not looking at Discord. Turn it off when you do not want that.
- If you change the timezone or 12/24-hour format while the clock is running, the preview changes immediately; the real profile updates on the next allowed interval.
- The plugin uses the same authenticated Discord HTTP module as the client. If BetterDiscord cannot find that module, it reports the error and stops changing the name rather than pretending it worked.

## Sources

- [Discord Support — New Usernames & Display Names](https://support.discord.com/hc/en-us/articles/12620128861463-New-Usernames-Display-Names) — display names can change "whenever you want"; 2/week is for usernames.
- [Discord Developer Docs — Rate Limits](https://discord.com/developers/docs/topics/rate-limits) — per-route limits are not published; read response headers.
- [discord-api-docs issue #1462](https://github.com/discord/discord-api-docs/issues/1462) — Discord staff describe intentional non-standard limits on profile changes.

## Files

- `NameChangeTime.plugin.js` — the plugin source.
- `README.md` — this file.

## Development check

The plugin is plain JavaScript with no build step. A syntax check is:

```sh
node --check NameChangeTime.plugin.js
```
