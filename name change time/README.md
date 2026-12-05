# Name Change Time

A BetterDiscord plugin that puts the date and time in your **real Discord display name**:

```text
10/23/2026 23:25 EDT
```

The format is `MM/DD/YYYY HH:MM TIMEZONE` with a 24-hour clock. The plugin defaults to your computer’s time zone. Enter a zone such as `America/Los_Angeles` to display its local time and daylight-saving abbreviation. Some zones are shown as a GMT offset.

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

- Turn **Show date in your name** on to save your current display name and start the clock.
- Turn it off to restore the saved display name. A name you set yourself in the meantime is kept.

The settings panel also shows a live preview, the next update time, and the last date name Discord accepted.

The plugin only changes your real Discord profile. There is no local-only mode, and no separate rate-limit checker.

## Discord limits

Discord describes display names as changeable minute to minute. Its public guidance gives no fixed profile-write quota. The clock attempts one update per minute and honors the exact retry deadline Discord returns, including after a restart. If a name limit arrives without a retry time, the clock waits an hour before trying again. It formats the current minute when it resumes. [Discord display names](https://support.discord.com/hc/en-us/articles/12620128861463-New-Usernames-Display-Names) · [Discord rate limits](https://docs.discord.com/developers/topics/rate-limits)

A server nickname still takes priority over your global display name in that server.

While the clock is on, Status Theme Switcher lets the clock control the display name. The plugins share account-wide cooldowns for the same Discord account.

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
