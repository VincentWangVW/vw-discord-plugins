# Status Theme Switcher

A BetterDiscord plugin that automatically matches your display name, avatar, and status message to Online, Idle, Do Not Disturb, or Invisible.

## Install

1. Install BetterDiscord and open **User Settings → Plugins → Open Plugins Folder**.
2. Copy `StatusThemeSwitcher.plugin.js` into that folder.
3. Enable **Status Theme Switcher** and open its settings.

## Use

- **Automatic profiles** is on by default, including when upgrading from 1.7.2. Your profile follows your current status without pressing Sync now. Turn it off if you prefer the manual prompt.
- **Idle AFK after** defaults to 10 minutes. Change it in settings if you prefer a different delay.
- Use **Edit** for a profile’s display name or status message, and **Choose image** for its avatar. Edits to the current profile apply automatically; other presets apply when you switch to that status. In manual mode, close settings and choose **Sync now** after saving.
- **Apply per status** lets each part be toggled independently: **Profile picture**, **Display name**, and **Status message**. Turning one on applies it to the current status in automatic mode (or on the next sync in manual mode); turning it off leaves that part of your Discord profile alone. With name and picture both off, the profile cooldown no longer blocks status changes.
- A blank display name keeps your current name. A blank status message clears your custom status. Removing a preset avatar keeps your current Discord avatar.
- A status change tries the profile first. If Discord accepts it, the status and name/avatar change together. If Discord rate-limits it, nothing changes yet and a dialog offers **Close**, **Change status now**, or **Change in m:ss** with a live countdown. Its explanation rounds to the nearest minute.
- If the profile step fails for any other reason (a validation error, a timeout, or a Discord outage), the status change still applies. Transient failures retry the profile in the background a few times; a validation error is reported once instead of blocking the status.
- Invisible is the exception: it applies immediately even during a cooldown, and its name/avatar catch up when the cooldown ends. It is the only status allowed to run ahead of its profile.
- If Discord accepts the name/avatar but rejects the status text, the status still follows the saved profile so the two stay in sync; only the text retries later.
- Discord allows 2 avatar changes per rolling 10 minutes. When Discord reports a cooldown without a duration, the plugin estimates it from that window. A cooldown then applies only the latest requested profile and never repeatedly sends blocked requests.
- Cooldowns appear only in the center dialog. The plugin does not add bottom-right toast notifications for status changes.
- The plugin does not undo status changes made by Discord or another device; it follows them and syncs the matching profile.
- Name and avatar updates are sent together through Discord’s API handler, after a read-only account check. JSON text responses are parsed, and unexpected responses fail visibly. Automatic success is quiet; errors show a message and diagnostic log.

## Notes

Settings and avatar images are stored locally through BetterDiscord. GIFs must be 8 MB or smaller; GIF animation is preserved. Other image uploads are cropped to a square PNG.

## Troubleshooting

1. Open the plugin settings and enable **Troubleshooting → Debug logging**.
2. Close settings and change your status, or save an edit to the current profile. In manual mode, choose **Sync now**.
3. Reopen settings and choose **Copy logs**. Paste the result when reporting the issue.

Logs include module availability, sync steps, response checks, Discord error codes, and cooldowns. They exclude tokens, account IDs, names, status text, and image data. The last 200 events stay in memory until cleared or the plugin is reloaded; **Clear** empties the viewer. Disable debug logging when finished. The same entries also appear in the developer console with the `StatusThemeSwitcher` prefix.

## Development

Run `node --check StatusThemeSwitcher.plugin.js` and `node --test tests/sync.test.js`. Tests simulate Discord responses and status changes; live client compatibility still needs verification in Discord.
