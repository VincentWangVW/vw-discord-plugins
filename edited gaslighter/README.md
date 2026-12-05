# The “Edited” Gaslighter

EditedGaslighter adds a zero-width space to the end of a new text message you send as soon as Discord confirms the send. Discord displays the edited marker.

Copy `EditedGaslighter.plugin.js` into the BetterDiscord plugins folder, enable it, then turn on **Add an edited tag to my new messages**. It starts off. Turning it off cancels edits that are still waiting.

It handles ordinary messages and replies and checks the cached message before editing. Deleted messages, messages you already edited, messages with mentions, and messages at the client’s length limit are skipped. The first edit has no deliberate delay. Bursts are spaced out, and a Discord cooldown drops pending pranks and pauses new ones for the reported wait. [Discord edit message API](https://docs.discord.com/developers/resources/message#edit-message) · [Discord rate limits](https://docs.discord.com/developers/topics/rate-limits)
