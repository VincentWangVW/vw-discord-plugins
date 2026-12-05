# Status Theme Switcher

A BetterDiscord plugin that automatically matches your display name, avatar, avatar decoration, nameplate, and status message to Online (green), Away / Idle (yellow), Do Not Disturb (red), or Offline / Invisible (grey). It coalesces rapid transitions and keeps the newest status and profile together through Discord's profile rate limits.

## Install

1. Install BetterDiscord and open **User Settings → Plugins → Open Plugins Folder**.
2. Copy `StatusThemeSwitcher.plugin.js` into that folder.
3. Enable **Status Theme Switcher** and open its settings.

## Use

- **Automatic profiles** is on by default. The plugin treats four visual buckets as profiles: **Online** (green), **Away / Idle** (yellow, including automatic and manual idle), **Do Not Disturb** (red), and **Offline / Invisible** (grey). Discord's mobile-online, auto-idle, AFK, reconnect, expiry, and manual transitions all resolve through the same four presets.
- **Keep status and profile in sync** is on by default. If Discord is limiting profile changes, the plugin holds the last matched status/profile pair and suppresses the new native status until the profile can follow. Rapid choices are coalesced to the newest target, so only one profile and one status are applied when the limit expires. This avoids showing a red status with a green name/avatar.
- Turn **keep status and profile in sync** off to let the status move ahead while automatic profile sync waits. Turn **automatic profiles** off to change presence normally and apply a preset only when you select **Sync now** or explicitly schedule it. **Change status now** in the cooldown dialog applies presence first.
- **set invisible on close** is on by default. The plugin switches to Invisible and applies any eligible profile fields when Discord closes. On clients with a read-only native close function, it starts the update during window unload, where completion depends on how quickly Discord exits.
- **idle afk after** defaults to 10 minutes. Returning to activity cancels a queued Idle switch or brings you back Online. Delayed Idle updates during the return are ignored briefly. A status you choose from Discord takes priority immediately.
- The four presets appear in a two-by-two grid in settings and stack in narrow panels. Use **edit** for a profile’s display name or status message, and **choose image** for its avatar. Edits to enabled fields apply immediately for the current status. In manual mode, close settings and choose **Sync now** after saving.
- **Display name** changes the display name only, never the `@username`. A blank name leaves the current name unchanged. **Account name** resets the display name to the account’s username by sending `global_name: null`; click it again to leave the name unchanged instead.
- A blank status message clears your custom status. Removing a preset avatar leaves your current Discord avatar unchanged.
- **Apply per status** is the global master switch for **Profile picture**, **Display name**, **Avatar decoration / border**, **Nameplate**, and **Status message**. Each of the four profile cards also has a **Fields** popup with the same five checkboxes. Unchecking a field skips it for that status while keeping the saved value, so different statuses can apply different combinations. A field applies only when it is enabled both globally and on that status card. With no enabled account fields, the plugin skips the account write entirely, so there is no profile cooldown to wait for.
- Each profile has **Avatar decoration** and **Nameplate** pickers for global collectibles, with a selected-item preview. **Refresh owned items** loads the decorations and nameplates you own from Discord. **Leave unchanged** keeps whatever is currently equipped, while **No decoration** or **No nameplate** removes it. Selecting the current account item saves its SKU as that profile's preset. If the owned list cannot load, use **Custom SKU** with the SKU from an item you own; Discord rejects unowned or expired collectibles. Per-server collectibles, profile effects, and display-name styles are not changed.
- The plugin waits out Discord’s profile cooldown and applies the newest queued target. It remembers the last applied avatar and the active cooldown for the account across restarts. When Discord omits a duration, it estimates the wait from recent avatar changes. Avatar decorations and nameplates are sent with the account update when their presets differ from the equipped items.
- If Name Change Time is enabled and its clock is on, it owns the display name. Status profiles continue to apply the other enabled fields. The plugins share account-wide and global cooldowns for the same Discord account.
- The cooldown dialog offers **Close**, **Change status now**, and **Change in m:ss**, with a live countdown. In strict automatic mode its copy explains that the status is held, not already applied. Clicking the status that is already scheduled keeps the existing schedule instead of cancelling or restarting it. If the dialog cannot be shown, strict mode keeps the queued pair safely; legacy mode falls back to a status-only write.
- If the profile step fails for a validation error, the strict default leaves the last matched status in place and reports the error instead of advancing the status. Transient profile failures retry in the background a few times. In legacy/manual mode, the status still applies and the profile catches up or reports separately.
- When Discord rate-limits the status settings request, the plugin waits for that route’s retry time and retries just the pending status settings. The account profile stays applied and its separate cooldown still governs later profile changes.
- The plugin does not undo status changes made by Discord or another device, because those changes are already visible. It adopts the newest external status and queues only that profile catch-up. Presence events that do not change the four-bucket status are ignored.
- Cooldown details appear in the center dialog and, when enabled, the Sync HUD. The plugin does not add bottom-right toast notifications for status changes.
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
