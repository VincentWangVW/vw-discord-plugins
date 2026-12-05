# First Word Reactions

Spells the first word of incoming text messages with emoji reactions. For example, **hi my day was bad** adds 🇭 🇮. For **hello**, the second L uses 1️⃣ so it can appear as a separate reaction.

Copy `FirstWordReactions.plugin.js` into the BetterDiscord plugins folder and enable the plugin. Use the 🔤 button in the message composer to turn reactions on and off. The feature starts off and can also be controlled in plugin settings.

- **Direct messages** can be off, limited to the open DM, or enabled for all incoming DMs. Group DMs follow the same setting.
- **React in the currently open server** covers new messages in the server you are viewing. Switching to a different server or DM immediately changes the scope.

A word is attempted only when it can be spelled with distinct emoji and fits within 12 characters. The plugin skips its own messages, bots, commands, and traffic received during another reaction sequence or the brief pause between words. Changing the selected conversation or hitting a Discord error can stop a word mid-spelling. Rate-limited reactions are dropped, with no backlog. [Discord reaction API](https://docs.discord.com/developers/resources/message#create-reaction) · [Discord rate limits](https://docs.discord.com/developers/topics/rate-limits)
