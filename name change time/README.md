# Name Change Time

A BetterDiscord plugin that puts the date and time in your **real Discord display name**:

```text
10/23/2026 23:25
```

The format is fixed to `MM/DD/YYYY HH:MM`, using local time and a 24-hour clock. The plugin updates at every minute boundary.

## Install

1. Install [BetterDiscord](https://betterdiscord.app/) if you do not already have it.
2. In Discord, open **User Settings → Plugins → Open Plugins Folder**.
3. Copy `NameChangeTime.plugin.js` into that folder.
4. Enable **Name Change Time**.
5. Open its settings and turn on **Show date in your name**.

On macOS, the plugins folder is usually:

```text
~/Library/Application Support/BetterDiscord/plugins
```

## Use

There is one switch.

- **On** — saves your current Discord display name, then updates it to the current date and time every minute.
- **Off** — restores the display name that was saved when you turned it on.

The settings panel also shows a live preview, the next update time, and the last date name Discord accepted.

The plugin only changes your real Discord profile. There is no local-only mode, and no separate rate-limit checker.

## Discord limits

Discord does not publish a numeric limit for display-name changes. The plugin tries once per minute, but Discord may pause profile changes if its internal limit is reached. When that happens, the plugin waits for the cooldown and retries automatically instead of hammering the endpoint.

A server nickname still takes priority over your global display name in that server.

## Upgrading from an older clock version

Older versions did not always save the original display name. If a leftover clock value such as `22:25:56` is detected, the plugin treats it as unknown instead of saving it as your real name. Turning the switch off will clear that leftover to your username.

If you had a real display name before the clock and it was never saved, it cannot be recovered by the plugin. Set it manually in Discord.

## Notes

- Client mods and automated account changes are against Discord's Terms of Service. Use this at your own risk.
- The plugin runs while Discord is open and updates your real profile in the background.
- Closing Discord or turning the switch off restores your saved display name (when not rate-limited). Turn the switch off before removing the plugin as well.
- If BetterDiscord cannot find Discord's HTTP module, the plugin reports the problem and does not pretend the name changed.

## Files

- `NameChangeTime.plugin.js` — the plugin.
- `tests/clock.test.js` — unit tests.
- `README.md` — this file.

## Development check

The plugin is plain JavaScript with no build step.

```sh
node --check NameChangeTime.plugin.js
node --test tests/clock.test.js
```
