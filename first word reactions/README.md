# First Word Reactions

Spells the first word of incoming text messages with emoji reactions. For example, **hi my day was bad** adds 🇭 🇮. For **hello**, the second L uses 1️⃣ so it can appear as a separate reaction.

Open **Letter emoji bank** in settings to see the lookalikes used for repeats. An elongated **hellllllllooo** uses each available L once, skips the extra Ls, and continues with the Os.

Copy `FirstWordReactions.plugin.js` into the BetterDiscord plugins folder and enable the plugin. By default, reactions are on for the open DM and the server you’re viewing. Use the 🔤 button in the message composer or the switch in plugin settings to turn reactions on and off.

- **Direct messages** can be off, limited to the open DM, or enabled for all incoming DMs. Group DMs follow the same setting.
- **React in the currently open server** covers new messages in the server you are viewing. Switching to a different server or DM immediately changes the scope.

The plugin sends up to 12 distinct reactions from the first word. It skips characters that have run out of lookalikes and continues spelling. It also skips its own messages, bots, commands, and traffic received during another reaction sequence or the brief pause between words. Changing the selected conversation can stop a word mid-spelling. Rate-limited reactions are dropped, with no backlog. [Discord reaction API](https://docs.discord.com/developers/resources/message#create-reaction) · [Discord rate limits](https://docs.discord.com/developers/topics/rate-limits)
