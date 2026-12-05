/**
 * @name EditedGaslighter
 * @author vw
 * @description Adds an invisible character to your new messages as soon as Discord confirms the send.
 * @version 1.1.0
 */

const PLUGIN = "EditedGaslighter";
const DEFAULT_ENABLED = true;
const MARK = "\u200B";
const CACHE_RECHECK_MS = 25;
const MAX_CACHE_WAIT_MS = 250;
const MIN_WRITE_GAP_MS = 500;
const SNOWFLAKE = /^\d{16,22}$/;

module.exports = class EditedGaslighter {
    constructor() {
        this.enabled = DEFAULT_ENABLED;
        this.running = false;
        this.pending = new Map();
        this.seen = new Set();
        this.timer = null;
        this.inFlight = false;
        this.cooldownUntil = 0;
        this.nextWriteAt = 0;
        this.onMessage = event => this.queueMessage(event);
    }

    start() {
        const { Webpack, Data } = BdApi;
        const saved = Data.load(PLUGIN, "enabled");
        this.enabled = typeof saved === "boolean" ? saved : DEFAULT_ENABLED;
        this.users = Webpack.getStore("UserStore");
        this.messages = Webpack.getStore("MessageStore");
        this.dispatcher = Webpack.getByKeys("subscribe", "unsubscribe", "dispatch", { searchExports: true });
        const api = Webpack.getBySource("rateLimitExpirationHandler", { defaultExport: false })
            || Webpack.getByKeys("getAPIBaseURL", "HTTP", { searchExports: true });
        this.http = api && [api, ...Object.values(api)].find(value =>
            typeof value?.patch === "function" && typeof value?.get === "function");
        this.running = !!(this.dispatcher && this.users && this.messages && this.http);
        if (this.running) {
            const cooldown = Data.load(PLUGIN, "cooldown");
            if (cooldown && cooldown.userId === this.users.getCurrentUser()?.id && Number.isFinite(cooldown.until)) {
                this.cooldownUntil = cooldown.until;
            }
            this.dispatcher.subscribe("MESSAGE_CREATE", this.onMessage);
        }
    }

    stop() {
        if (this.running) this.dispatcher.unsubscribe("MESSAGE_CREATE", this.onMessage);
        this.running = false;
        this.clearPending();
        this.seen.clear();
    }

    setEnabled(enabled) {
        this.enabled = enabled;
        BdApi.Data.save(PLUGIN, "enabled", enabled);
        if (!enabled) this.clearPending();
    }

    clearPending() {
        clearTimeout(this.timer);
        this.timer = null;
        this.pending.clear();
    }

    queueMessage(event) {
        const message = event?.message;
        if (!this.running || !this.enabled || !message || event.optimistic || message.webhook_id
            || ![0, 19].includes(message.type) || message.state && message.state !== "SENT"
            || !message.author?.id || message.author.id !== this.users.getCurrentUser()?.id
            || !SNOWFLAKE.test(message.id) || !SNOWFLAKE.test(message.channel_id)
            || typeof message.content !== "string" || !message.content.trim()
            || message.content.length >= 4000 || message.content.endsWith(MARK)
            || /<@|@everyone\b|@here\b/.test(message.content)
            || this.seen.has(message.id) || Date.now() < this.cooldownUntil || this.pending.size >= 24) return;
        this.seen.add(message.id);
        if (this.seen.size > 512) this.seen.delete(this.seen.values().next().value);
        const now = Date.now();
        this.pending.set(message.id, {
            id: message.id, channelId: message.channel_id, authorId: message.author.id,
            content: message.content, queuedAt: now, dueAt: now
        });
        this.wake();
    }

    wake() {
        if (!this.running || !this.enabled || this.timer || this.inFlight || !this.pending.size) return;
        const job = this.pending.values().next().value;
        const delay = Math.max(0, job.dueAt - Date.now(), this.nextWriteAt - Date.now());
        this.timer = setTimeout(() => {
            this.timer = null;
            void this.editNext();
        }, delay);
        this.timer?.unref?.();
    }

    async editNext() {
        if (!this.running || !this.enabled || this.inFlight || !this.pending.size) return;
        const job = this.pending.values().next().value;
        if (Date.now() < Math.max(job.dueAt, this.nextWriteAt)) {
            this.wake();
            return;
        }
        this.pending.delete(job.id);
        this.inFlight = true;
        try {
            const now = Date.now();
            if (now - job.queuedAt > 10_000 || job.authorId !== this.users.getCurrentUser()?.id) return;
            const message = this.messages.getMessage(job.channelId, job.id);
            if (!message || (message.state && message.state !== "SENT")) {
                const cacheDeadline = job.queuedAt + MAX_CACHE_WAIT_MS;
                if (now < cacheDeadline) {
                    job.dueAt = Math.min(now + CACHE_RECHECK_MS, cacheDeadline);
                    this.pending.set(job.id, job);
                }
                return;
            }
            if (message.author?.id !== job.authorId || message.content !== job.content
                || message.editedTimestamp || message.edited_timestamp) return;
            this.nextWriteAt = now + MIN_WRITE_GAP_MS;
            const response = await this.http.patch({
                url: `/channels/${job.channelId}/messages/${job.id}`,
                body: { content: job.content + MARK },
                retries: 0, timeout: 8000, failImmediatelyWhenRateLimited: true
            });
            this.handleRateLimit(response, job.authorId);
        } catch (error) {
            this.handleRateLimit(error?.response ?? error, job.authorId);
        } finally {
            this.inFlight = false;
            this.wake();
        }
    }

    handleRateLimit(response, userId) {
        const status = Number(response?.status);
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
        if (status !== 429 && !exhausted) return;
        const seconds = [body?.retry_after, response?.retryAfter, header("retry-after"), reset].map(Number)
            .find(value => Number.isFinite(value) && value > 0) || 30;
        this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + Math.ceil(seconds * 1000));
        this.clearPending();
        BdApi.Data.save(PLUGIN, "cooldown", { userId, until: this.cooldownUntil });
    }

    getSettingsPanel() {
        const panel = document.createElement("section");
        panel.style.padding = "16px";
        const label = document.createElement("label");
        const toggle = document.createElement("input");
        toggle.type = "checkbox";
        toggle.checked = this.enabled;
        toggle.addEventListener("change", () => this.setEnabled(toggle.checked));
        label.append(toggle, " Add an edited tag to my new messages");
        const hint = document.createElement("p");
        hint.textContent = this.running
            ? "Adds an invisible character as soon as Discord confirms the send. Turning this off cancels pending edits."
            : "Discord’s message modules are unavailable. Reload Discord to reconnect.";
        panel.append(label, hint);
        return panel;
    }
};
