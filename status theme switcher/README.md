# Status Theme Switcher

A BetterDiscord plugin that automatically matches your display name, avatar, avatar decoration, nameplate, and status message to Online, Idle, Do Not Disturb, or Invisible.

## Install

1. Install BetterDiscord and open **User Settings → Plugins → Open Plugins Folder**.
2. Copy `StatusThemeSwitcher.plugin.js` into that folder.
3. Enable **Status Theme Switcher** and open its settings.

## Use

- **Automatic profiles** is on by default, including when upgrading from 1.7.2. Your profile follows your current status without pressing Sync now. Turn it off if you prefer the manual prompt.
- **Set Invisible on close** is on by default. When closing Discord, the plugin sets your status to **Invisible** and applies your Invisible profile (respecting active cooldowns without opening popups) before the window finishes closing.
- **Idle AFK after** defaults to 10 minutes. Change it in settings if you prefer a different delay.
- Use **Edit** for a profile’s display name or status message, and **Choose image** for its avatar. Edits to the current profile apply automatically; other presets apply when you switch to that status. In manual mode, close settings and choose **Sync now** after saving.
- **Apply per status** lets each part be toggled independently: **Profile picture**, **Display name**, **Avatar decoration**, **Nameplate**, and **Status message**. Turning one on applies it to the current status in automatic mode (or on the next sync in manual mode); turning it off leaves that part of your Discord profile alone. With every profile field off or unset, the plugin skips the account write entirely, so there is no profile cooldown to wait for.
- A blank display name keeps your current name. A blank status message clears your custom status. Removing a preset avatar keeps your current Discord avatar.
- Each profile has **Avatar decoration** and **Nameplate** pickers for global collectibles. **Refresh owned items** loads the decorations and nameplates you own from Discord. **Leave unchanged** keeps whatever is currently equipped, while **No decoration** or **No nameplate** removes it. Selecting the current account item saves its SKU as that profile's preset. If the owned list cannot load, use **Custom SKU** with the SKU from an item you own; Discord rejects unowned or expired collectibles. Per-server collectibles, profile effects, and display-name styles are not changed.
- A status change applies the status immediately, then tries the profile. If Discord accepts the profile, the name, avatar, collectibles, and status message change together. If Discord rate-limits the profile, the status and status message still change right away and a centered dialog explains that the profile will catch up. It offers **Close**, **Change status now**, and **Change in m:ss** side by side, with a live countdown; its explanation rounds to the nearest minute. Clicking the status that is already scheduled keeps the existing schedule instead of cancelling or restarting it.
- If the cooldown dialog cannot be shown, the plugin still applies the status immediately and lets the profile catch up after the cooldown, so a UI failure never makes a manual status change do nothing.
- If the profile step fails for any other reason (a validation error, a timeout, or a Discord outage), the status change still applies. Transient failures retry the profile in the background a few times; a validation error is reported once instead of blocking the status.
- All statuses can run ahead of their profile during a cooldown; only the profile writes (name, avatar, decoration, or nameplate) wait. Invisible also applies immediately, and its profile catches up when the cooldown ends.
- If Discord accepts the profile but rejects the status text, the status still follows the saved profile so the two stay in sync; only the text retries later.
- Discord allows 2 avatar changes per rolling 10 minutes. When Discord reports a cooldown without a duration, the plugin estimates it from that window. A cooldown then applies only the latest requested profile and never repeatedly sends blocked requests. The last successfully applied avatar is remembered across plugin reloads, so restarting Discord does not upload an unchanged avatar and burn a rate-limit slot. Avatar decorations and nameplates ride the same account request; they are only sent when the preset differs from the account's current item, and they wait with the profile if a cooldown is active.
- Cooldowns appear only in the center dialog. The plugin does not add bottom-right toast notifications for status changes.
- The plugin does not undo status changes made by Discord or another device; it follows them and syncs the matching profile.
- Name, avatar, decoration, and nameplate updates are sent together through Discord’s API handler, after a read-only account check. JSON text responses are parsed, and unexpected responses fail visibly. Automatic success is quiet; errors show a message and diagnostic log.

## Notes

Settings, avatar images, and chosen collectible SKUs are stored locally through BetterDiscord. GIFs must be 8 MB or smaller; GIF animation is preserved. Other image uploads are cropped to a square PNG. The owned-collectibles list is fetched from Discord when you open settings or press **Refresh owned items**; it is not stored outside the running plugin.

## Troubleshooting

1. Open the plugin settings and enable **Troubleshooting → Debug logging**.
2. Close settings and change your status, or save an edit to the current profile. In manual mode, choose **Sync now**.
3. Reopen settings and choose **Copy logs**. Paste the result when reporting the issue.

Logs include module availability, sync steps, response checks, Discord error codes, and cooldowns. They exclude tokens, account IDs, names, status text, and image data. The last 200 events stay in memory until cleared or the plugin is reloaded; **Clear** empties the viewer. Disable debug logging when finished. The same entries also appear in the developer console with the `StatusThemeSwitcher` prefix.

## Development

Run `node --check StatusThemeSwitcher.plugin.js` and `node --test tests/sync.test.js`. Tests simulate Discord responses and status changes; live client compatibility still needs verification in Discord.
