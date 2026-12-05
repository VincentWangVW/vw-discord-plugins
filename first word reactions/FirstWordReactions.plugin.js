/**
 * @name FirstWordReactions
 * @author vw
 * @description Spells the first word of incoming messages with emoji reactions in selected conversations.
 * @version 1.0.0
 */

const PLUGIN = "FirstWordReactions";
const DM_SCOPES = ["off", "open", "all"];
const SNOWFLAKE = /^\d{16,22}$/;
const ALTERNATES = {
    a: ["🅰️"], b: ["🅱️"], c: ["©️"], e: ["📧"], g: ["6️⃣"], i: ["ℹ️", "❕", "❗"],
    l: ["1️⃣", "🏒"], m: ["Ⓜ️"], o: ["🅾️", "⭕", "🔘"], p: ["🅿️"], r: ["®️"],
    s: ["💲"], t: ["✝️"], x: ["❎", "❌"], y: ["✌️"]
};
const WORD_GAP_MS = 3000;
const REACTION_GAP_MS = 350;

module.exports = class FirstWordReactions {
    constructor() {
        this.settings = { enabled: false, dmScope: "open", activeServer: false };
        this.running = false;
        this.busy = false;
        this.revision = 0;
        this.cooldownUntil = 0;
        this.nextWordAt = 0;
        this.seen = new Set();
        this.channelCooldowns = new Map();
        this.onMessage = event => void this.reactToMessage(event).catch(() => {});
        this.toolbarButton = null;
        this.observer = null;
        this.frame = null;
        this.timer = null;
        this.finishPause = null;
        this.panelToggle = null;
    }

    start() {
        const { Data, Webpack } = BdApi;
        const saved = Data.load(PLUGIN, "settings");
        this.settings = {
            enabled: saved?.enabled === true,
            dmScope: DM_SCOPES.includes(saved?.dmScope) ? saved.dmScope : "open",
            activeServer: saved?.activeServer === true
        };
        this.users = Webpack.getStore("UserStore");
        this.channels = Webpack.getStore("ChannelStore");
        this.selectedChannel = Webpack.getStore("SelectedChannelStore");
        this.dispatcher = Webpack.getByKeys("subscribe", "unsubscribe", "dispatch", { searchExports: true });
        const api = Webpack.getBySource("rateLimitExpirationHandler", { defaultExport: false })
            || Webpack.getByKeys("getAPIBaseURL", "HTTP", { searchExports: true });
        this.http = api && [api, ...Object.values(api)].find(value =>
            typeof value?.put === "function" && typeof value?.get === "function");
        this.running = !!(this.dispatcher && this.users && this.channels && this.selectedChannel && this.http);
        if (!this.running) return;
        const cooldown = Data.load(PLUGIN, "cooldown");
        if (cooldown && cooldown.userId === this.users.getCurrentUser()?.id && Number.isFinite(cooldown.until)) {
            this.cooldownUntil = cooldown.until;
        }
        this.dispatcher.subscribe("MESSAGE_CREATE", this.onMessage);
        if (typeof document !== "undefined" && document.body) this.observeComposer();
    }

    stop() {
        if (this.running) this.dispatcher.unsubscribe("MESSAGE_CREATE", this.onMessage);
        this.running = false;
        this.cancelWord();
        this.seen.clear();
        this.channelCooldowns.clear();
        this.observer?.disconnect();
        this.observer = null;
        if (this.frame !== null) cancelAnimationFrame(this.frame);
        this.frame = null;
        this.toolbarButton?.remove();
        this.toolbarButton = null;
        this.panelToggle = null;
    }

    configure(changes) {
        Object.assign(this.settings, changes);
        BdApi.Data.save(PLUGIN, "settings", this.settings);
        this.cancelWord();
        this.updateToggle();
    }

    cancelWord() {
        this.revision++;
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        this.finishPause?.();
        this.finishPause = null;
    }

    pause() {
        return new Promise(resolve => {
            this.finishPause = resolve;
            this.timer = setTimeout(() => {
                this.timer = null;
                this.finishPause = null;
                resolve();
            }, REACTION_GAP_MS);
            this.timer?.unref?.();
        });
    }

    firstWord(content) {
        if (/^\s*(?:https?:\/\/|www\.|\x60{3})/i.test(content)) return "";
        const match = content.match(/^\s*[\p{Ps}\p{Pi}"\x27*_~\x60]*([\p{L}\p{N}\p{M}]+)/u);
        return (match?.[1] || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    }

    spell(word) {
        if (!/^[a-z0-9]{1,12}$/.test(word)) return null;
        const used = new Set();
        const choices = Array.from(word, character => {
            if (/^[0-9]$/.test(character)) return [character + "️⃣"];
            const letter = String.fromCodePoint(0x1F1E6 + character.charCodeAt(0) - 97);
            return [letter, ...(ALTERNATES[character] || [])];
        });
        const select = index => {
            if (index === choices.length) return [];
            for (const emoji of choices[index]) {
                if (used.has(emoji)) continue;
                used.add(emoji);
                const rest = select(index + 1);
                if (rest) return [emoji, ...rest];
                used.delete(emoji);
            }
            return null;
        };
        return select(0);
    }

    isInScope(channelId) {
        const channel = this.channels.getChannel(channelId);
        if (!channel) return false;
        const selectedId = this.selectedChannel.getChannelId();
        if (channel.type === 1 || channel.type === 3) {
            return this.settings.dmScope === "all" || this.settings.dmScope === "open" && selectedId === channelId;
        }
        if (!this.settings.activeServer || !channel.guild_id) return false;
        const current = this.channels.getChannel(selectedId);
        return channel.guild_id === current?.guild_id;
    }

    async reactToMessage(event) {
        const message = event?.message;
        const now = Date.now();
        if (!this.running || !this.settings.enabled || this.busy || !message || event.optimistic
            || now < Math.max(this.cooldownUntil, this.nextWordAt)
            || ![0, 19].includes(message.type) || message.state && message.state !== "SENT"
            || !message.author?.id || message.author.bot || message.webhook_id
            || !SNOWFLAKE.test(message.id) || !SNOWFLAKE.test(message.channel_id)
            || typeof message.content !== "string" || this.seen.has(message.id)
            || now < (this.channelCooldowns.get(message.channel_id) || 0)) return;
        const userId = this.users.getCurrentUser()?.id;
        if (!userId || message.author.id === userId || !this.isInScope(message.channel_id)) return;
        const emoji = this.spell(this.firstWord(message.content));
        if (!emoji) return;

        this.busy = true;
        this.nextWordAt = now + WORD_GAP_MS;
        this.seen.add(message.id);
        if (this.seen.size > 512) this.seen.delete(this.seen.values().next().value);
        const revision = this.revision;
        const allowed = () => this.running && this.settings.enabled && this.revision === revision
            && this.users.getCurrentUser()?.id === userId && this.isInScope(message.channel_id);
        try {
            for (let i = 0; i < emoji.length; i++) {
                if (i > 0) await this.pause();
                if (!allowed()) return;
                let response;
                try {
                    response = await this.http.put({
                        url: `/channels/${message.channel_id}/messages/${message.id}/reactions/${encodeURIComponent(emoji[i])}/@me`,
                        retries: 0, timeout: 8000, failImmediatelyWhenRateLimited: true
                    });
                } catch (error) {
                    this.noteCooldown(error?.response ?? error, message.channel_id, userId);
                    return;
                }
                if (this.noteCooldown(response, message.channel_id, userId)
                    || !response || response.ok === false || Number(response.status) >= 400) return;
            }
        } finally {
            this.busy = false;
        }
    }

    noteCooldown(response, channelId, userId) {
        const status = Number(response?.status);
        if (status === 403) {
            this.channelCooldowns.set(channelId, Date.now() + 60_000);
            if (this.channelCooldowns.size > 64) this.channelCooldowns.delete(this.channelCooldowns.keys().next().value);
        }
        let body = response?.body;
        if (typeof body === "string") {
            try { body = JSON.parse(body); } catch { body = null; }
        }
        const headers = response?.headers;
        const header = name => typeof headers?.get === "function" ? headers.get(name)
            : Object.entries(headers || {}).find(([key]) => key.toLowerCase() === name)?.[1];
        const remaining = header("x-ratelimit-remaining");
        const reset = Number(header("x-ratelimit-reset-after"));
        const exhausted = (remaining === "0" || remaining === 0) && Number.isFinite(reset) && reset > 0;
        if (status !== 429 && !exhausted) return false;
        const seconds = [body?.retry_after, response?.retryAfter, header("retry-after"), reset].map(Number)
            .find(value => Number.isFinite(value) && value > 0) || 30;
        this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + Math.ceil(seconds * 1000));
        BdApi.Data.save(PLUGIN, "cooldown", { userId, until: this.cooldownUntil });
        return true;
    }

    observeComposer() {
        this.observer = new MutationObserver(() => {
            if (this.frame !== null) return;
            this.frame = requestAnimationFrame(() => {
                this.frame = null;
                this.mountToggle();
            });
        });
        this.observer.observe(document.body, { childList: true, subtree: true });
        this.mountToggle();
    }

    mountToggle() {
        const editor = [...document.querySelectorAll(
            'form [data-slate-editor="true"], form [role="textbox"][contenteditable="true"]'
        )].find(element => !element.closest('[role="dialog"], [role="listitem"], [id^="chat-messages-"]')
            && element.getClientRects().length);
        const form = editor?.closest("form");
        if (!form) {
            this.toolbarButton?.remove();
            return;
        }
        const composer = editor.closest('[class*="channelTextArea"]') || form;
        const toolbar = composer.querySelector('[class*="buttons_"]') || composer;
        if (!this.toolbarButton) {
            this.toolbarButton = document.createElement("button");
            this.toolbarButton.type = "button";
            this.toolbarButton.textContent = "🔤";
            this.toolbarButton.style.cssText = "flex:0 0 auto;align-self:center;margin:0 4px;padding:4px 6px;border:0;border-radius:4px;cursor:pointer;background:transparent;font-size:16px;color:inherit";
            this.toolbarButton.addEventListener("click", () => this.configure({ enabled: !this.settings.enabled }));
            this.updateToggle();
        }
        if (this.toolbarButton.parentElement !== toolbar) toolbar.appendChild(this.toolbarButton);
    }

    updateToggle() {
        if (this.panelToggle) this.panelToggle.checked = this.settings.enabled;
        if (!this.toolbarButton) return;
        const title = `First-word reactions ${this.settings.enabled ? "on" : "off"}`;
        this.toolbarButton.setAttribute("aria-label", title);
        this.toolbarButton.setAttribute("aria-pressed", String(this.settings.enabled));
        this.toolbarButton.title = title;
        this.toolbarButton.style.opacity = this.settings.enabled ? "1" : ".45";
    }

    getSettingsPanel() {
        const panel = document.createElement("section");
        panel.style.cssText = "display:grid;gap:12px;padding:16px";
        const toggle = (text, checked, change) => {
            const label = document.createElement("label");
            const input = document.createElement("input");
            input.type = "checkbox";
            input.checked = checked;
            input.addEventListener("change", () => change(input.checked));
            label.append(input, " ", text);
            panel.append(label);
            return input;
        };
        this.panelToggle = toggle("React with the first word", this.settings.enabled, enabled => this.configure({ enabled }));

        const dmLabel = document.createElement("label");
        const dmScope = document.createElement("select");
        for (const [value, text] of [["off", "off"], ["open", "only the open DM"], ["all", "all incoming DMs"]]) {
            const option = document.createElement("option");
            option.value = value;
            option.textContent = text;
            dmScope.append(option);
        }
        dmScope.value = this.settings.dmScope;
        dmScope.addEventListener("change", () => this.configure({ dmScope: dmScope.value }));
        dmLabel.append("Direct messages ", dmScope);
        panel.append(dmLabel);
        toggle("React in the currently open server", this.settings.activeServer, activeServer => this.configure({ activeServer }));
        if (!this.running) {
            const hint = document.createElement("p");
            hint.textContent = "Discord’s message modules are unavailable. Reload Discord to reconnect.";
            panel.append(hint);
        }
        return panel;
    }
};
