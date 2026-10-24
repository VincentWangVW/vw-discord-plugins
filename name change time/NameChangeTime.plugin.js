/**
 * @name NameChangeTime
 * @author vw
 * @description Changes your real Discord display name to a clock, paced to Discord's hidden profile rate limit.
 * @version 2.0.0
 */

module.exports = class NameChangeTime {
    constructor() {
        this.pluginName = "NameChangeTime";
        this.defaultSettings = {
            enabled: true,
            timezoneShift: 0,
            use24Hour: true
        };

        this.settings = { ...this.defaultSettings };
        this.rateLimit = this.defaultRateLimit();

        this.userStore = null;
        this.userModule = null;
        this.mergeUser = null;
        this.http = null;

        this.clockTimer = null;
        this.stopped = true;
        this.generation = 0;
        this.inFlight = null;
        this.checkRunning = false;
        this.checkPromise = null;
        this.restoreInFlight = null;
        this.restoreTimer = null;

        this.originalUserId = null;
        this.originalGlobalName = null;
        this.originalUnknown = false;
        this.lastAppliedName = null;
        this.dirty = false;
        this.pendingRestore = null;

        this.lastAttemptAt = 0;
        this.lastSuccessAt = 0;
        this.successesSinceLimit = 0;
        this.failureCount = 0;
        this.lastError = "";
        this.lastStatus = null;
        this.lastToastMessage = "";
        this.lastToastAt = 0;
        this.legacyRealSync = false;
        this.warnedAboutMerge = false;
    }

    defaultRateLimit() {
        return {
            limit: null,
            remaining: null,
            resetAfter: null,
            resetAt: 0,
            bucket: null,
            scope: null,
            intervalMs: 70000,
            observedBurst: 10,
            source: "observed",
            measuredAt: 0,
            lastAttemptAt: 0,
            rateLimitedUntil: 0,
            errorBackoffUntil: 0,
            last429: null,
            lastCheck: null,
            lastHeaders: null
        };
    }

    start() {
        this.stopped = false;
        this.loadSettings();
        if (this.legacyRealSync) this.saveSettings();
        this.loadRateLimit();
        this.loadState();
        this.resolveModules();
        this.clearRestoreTimer();
        this.captureOriginalName();

        if (this.settings.enabled) void this.beginClock();
        else void this.restoreRealName("startup");
    }

    stop() {
        this.stopped = true;
        this.generation += 1;
        this.stopClock();
        this.clearRestoreTimer();

        if (this.dirty || this.pendingRestore) void this.restoreRealName("stop");
    }

    /* -------------------------------------------------------------
     * Persistence
     * ------------------------------------------------------------- */
    loadSettings() {
        const saved = BdApi.Data.load(this.pluginName, "settings") || {};
        const shift = Number(saved.timezoneShift);
        this.legacyRealSync = typeof saved.realSync === "boolean";

        this.settings = {
            enabled: typeof saved.enabled === "boolean" ? saved.enabled : true,
            timezoneShift: Number.isFinite(shift) ? Math.max(-26, Math.min(26, shift)) : 0,
            use24Hour: typeof saved.use24Hour === "boolean" ? saved.use24Hour : true
        };
    }

    saveSettings() {
        BdApi.Data.save(this.pluginName, "settings", this.settings);
    }

    loadState() {
        const saved = BdApi.Data.load(this.pluginName, "state");
        if (!saved || typeof saved !== "object") return;

        this.originalUserId = typeof saved.originalUserId === "string" ? saved.originalUserId : null;
        this.originalGlobalName = typeof saved.originalGlobalName === "string" ? saved.originalGlobalName : null;
        this.originalUnknown = saved.originalUnknown === true;
        this.lastAppliedName = typeof saved.lastAppliedName === "string" ? saved.lastAppliedName : null;
        this.dirty = saved.dirty === true;
        this.pendingRestore = saved.pendingRestore && typeof saved.pendingRestore === "object"
            ? saved.pendingRestore
            : null;
    }

    saveState() {
        BdApi.Data.save(this.pluginName, "state", {
            originalUserId: this.originalUserId,
            originalGlobalName: this.originalGlobalName,
            originalUnknown: this.originalUnknown,
            lastAppliedName: this.lastAppliedName,
            dirty: this.dirty,
            pendingRestore: this.pendingRestore
        });
    }

    loadRateLimit() {
        const saved = BdApi.Data.load(this.pluginName, "rateLimit");
        if (!saved || typeof saved !== "object") return;

        const next = { ...this.defaultRateLimit(), ...saved };
        const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
        next.intervalMs = clamp(Number(next.intervalMs) || 70000, 30000, 3600000);
        next.observedBurst = clamp(Number(next.observedBurst) || 10, 1, 100);
        for (const key of ["rateLimitedUntil", "errorBackoffUntil", "resetAt", "measuredAt", "lastAttemptAt"]) {
            next[key] = Number(next[key]) || 0;
        }
        this.rateLimit = next;
        this.lastAttemptAt = next.lastAttemptAt;
    }

    saveRateLimit() {
        BdApi.Data.save(this.pluginName, "rateLimit", this.rateLimit);
    }

    clearState() {
        this.originalUserId = null;
        this.originalGlobalName = null;
        this.originalUnknown = false;
        this.lastAppliedName = null;
        this.dirty = false;
        this.pendingRestore = null;
        this.clearRestoreTimer();
        this.saveState();
    }

    /* -------------------------------------------------------------
     * Discord modules and identity
     * ------------------------------------------------------------- */
    resolveModules() {
        const find = (...keys) => BdApi.Webpack.getByKeys(...keys, { searchExports: true });
        this.userStore = BdApi.Webpack.getStore("UserStore") || find("getCurrentUser", "getUser");
        this.userModule = find("mergeUser", "transformUser");
        this.mergeUser = typeof this.userModule?.mergeUser === "function" ? this.userModule.mergeUser : null;
        this.http = this.getDiscordHTTP();
    }

    getDiscordHTTP() {
        if (this.http) return this.http;
        const webpack = BdApi.Webpack;
        const isHTTP = value => value
            && ["get", "post", "patch", "del", "put"].every(key => typeof value[key] === "function");
        const api = webpack.getBySource?.("rateLimitExpirationHandler", { defaultExport: false })
            || webpack.getByKeys("getAPIBaseURL", "HTTP", { searchExports: true });
        const candidates = api ? [api, ...Object.values(api)] : [];
        this.http = candidates.find(isHTTP) || null;
        return this.http;
    }

    getCurrentUser() {
        try {
            return this.userStore?.getCurrentUser() || null;
        } catch {
            return null;
        }
    }

    isClockName(name) {
        return typeof name === "string" && /^\d{1,2}:\d{2}:\d{2}(?:\s?[AP]M)?$/i.test(name);
    }

    captureOriginalName() {
        const user = this.getCurrentUser();
        if (!user) return;

        const current = user.globalName ?? null;

        if (this.originalUserId && this.originalUserId !== user.id) {
            this.clearState();
        }

        if (this.pendingRestore && this.pendingRestore.userId === user.id) {
            if (current === (this.pendingRestore.lastAppliedName ?? null)) {
                this.originalUserId = user.id;
                this.originalGlobalName = this.pendingRestore.originalGlobalName ?? null;
                this.originalUnknown = this.pendingRestore.originalUnknown === true;
                this.lastAppliedName = current;
                this.dirty = true;
                this.saveState();
                return;
            }
            this.pendingRestore = null;
            this.dirty = false;
        }

        const currentIsOurClock = this.dirty && this.lastAppliedName !== null && current === this.lastAppliedName;
        if (currentIsOurClock) {
            this.saveState();
            return;
        }

        if (this.legacyRealSync && !this.originalUserId && this.isClockName(current)) {
            // Version 1 could leave a clock value behind when its restore was
            // rate-limited. Never treat that leftover as the user's real name.
            this.originalUserId = user.id;
            this.originalGlobalName = null;
            this.originalUnknown = true;
            this.lastAppliedName = current;
            this.dirty = true;
            this.legacyRealSync = false;
            this.saveState();
            this.toast("Your previous name is a leftover clock value. Turning Clock name off will clear it to your username; set your real display name in Discord settings if needed.", { type: "warning" });
            return;
        }

        this.originalUserId = user.id;
        this.originalGlobalName = current;
        this.originalUnknown = false;
        this.lastAppliedName = current;
        this.dirty = false;
        this.pendingRestore = null;
        this.legacyRealSync = false;
        this.saveState();
    }

    applyServerUser(user) {
        if (!user || user.id == null) return false;

        const name = user.global_name !== undefined ? user.global_name : user.globalName;
        const payload = { ...user, globalName: name };
        if (payload.global_name === undefined) payload.global_name = name;

        if (this.mergeUser) {
            try {
                const receiver = this.userStore || this.userModule;
                const changed = this.mergeUser.call(receiver, payload);
                if (changed !== false) {
                    this.userStore?.emitChange?.();
                    return true;
                }
            } catch (error) {
                if (!this.warnedAboutMerge) {
                    this.warnedAboutMerge = true;
                    console.warn(`[${this.pluginName}] could not merge the server user`, error);
                }
            }
        }

        try {
            const current = this.getCurrentUser();
            if (!current || name === undefined) return false;
            current.globalName = name;
            this.userStore?.emitChange?.();
            return true;
        } catch {
            return false;
        }
    }

    /* -------------------------------------------------------------
     * Clock and scheduler
     * ------------------------------------------------------------- */
    async beginClock() {
        if (this.restoreInFlight) await this.restoreInFlight;
        if (this.stopped || !this.settings.enabled) return;
        this.clearRestoreTimer();
        this.captureOriginalName();
        this.startClock();
    }

    startClock() {
        if (this.stopped) return;
        this.stopClock();
        this.generation += 1;
        this.rateLimit.errorBackoffUntil = 0;
        this.tick();
        this.clockTimer = setInterval(() => this.tick(), 1000);
        console.info(`[${this.pluginName}] clock started; real interval ${this.getIntervalSeconds()}s`);
    }

    stopClock() {
        if (!this.clockTimer) return;
        clearInterval(this.clockTimer);
        this.clockTimer = null;
    }

    tick() {
        if (this.stopped || !this.settings.enabled || this.checkRunning) return;
        if (this.inFlight) return;

        if (!this.userStore || !this.http) this.resolveModules();
        if (!this.getCurrentUser()) return;

        const now = Date.now();
        if (now < this.rateLimit.rateLimitedUntil || now < this.rateLimit.errorBackoffUntil) return;
        if (now - this.lastAttemptAt < this.getIntervalMs()) return;

        const name = this.formatTime();
        if (this.lastAppliedName && name === this.lastAppliedName) return;
        void this.sendRealName(name);
    }

    getIntervalMs() {
        const value = Number(this.rateLimit.intervalMs);
        return Number.isFinite(value) ? Math.max(30000, Math.min(3600000, value)) : 70000;
    }

    getIntervalSeconds() {
        return Math.round(this.getIntervalMs() / 1000);
    }

    formatTime(date = new Date()) {
        const localAsUtc = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
        const shift = Number(this.settings.timezoneShift) || 0;
        const shifted = new Date(localAsUtc.getTime() + shift * 3600000);

        const minutes = String(shifted.getUTCMinutes()).padStart(2, "0");
        const seconds = String(shifted.getUTCSeconds()).padStart(2, "0");
        let hours = shifted.getUTCHours();

        if (this.settings.use24Hour) {
            return `${String(hours).padStart(2, "0")}:${minutes}:${seconds}`;
        }

        const suffix = hours >= 12 ? "PM" : "AM";
        hours = hours % 12 || 12;
        return `${hours}:${minutes}:${seconds} ${suffix}`;
    }

    /* -------------------------------------------------------------
     * Real display-name updates
     * ------------------------------------------------------------- */
    sendRealName(name) {
        if (this.inFlight) return this.inFlight;
        const http = this.http || this.getDiscordHTTP();
        if (!http) {
            this.lastError = "Discord HTTP module unavailable.";
            return Promise.resolve(false);
        }

        const now = Date.now();
        const generation = this.generation;
        this.lastAttemptAt = now;
        this.rateLimit.lastAttemptAt = now;
        this.dirty = true;
        this.saveState();
        this.saveRateLimit();

        const promise = (async () => {
            try {
                const result = await this.patchRealName(name, http);
                // Record the server-confirmed name even if the clock was
                // stopped while this request was in flight. A later restore
                // needs the exact clock value that actually landed.
                const appliedName = typeof result.body?.global_name === "string"
                    ? result.body.global_name
                    : name;
                this.lastAppliedName = appliedName;
                this.dirty = true;
                this.saveState();

                if (generation !== this.generation) {
                    // Keep the client's user record in sync with the server even
                    // when the clock stopped during this request.
                    this.applyServerUser(result.body);
                    return false;
                }
                this.onRealSuccess(result, name);
                return true;
            } catch (error) {
                if (generation !== this.generation) return false;
                this.onRealFailure(error);
                return false;
            } finally {
                if (this.inFlight === promise) this.inFlight = null;
            }
        })();

        this.inFlight = promise;
        return promise;
    }

    onRealSuccess(result, requestedName) {
        const now = Date.now();
        const appliedName = typeof result.body?.global_name === "string"
            ? result.body.global_name
            : requestedName;

        this.lastAppliedName = appliedName;
        this.lastSuccessAt = now;
        this.lastAttemptAt = now;
        this.rateLimit.lastAttemptAt = now;
        this.successesSinceLimit += 1;
        this.failureCount = 0;
        this.lastError = "";
        this.rateLimit.errorBackoffUntil = 0;
        this.lastStatus = { status: result.status, at: now, source: "update" };
        this.dirty = true;

        this.applyServerUser(result.body);
        const info = this.observeHeaders(result.headers, {
            source: this.successesSinceLimit === 1 ? "update-first" : "update"
        });

        this.saveState();
        this.saveRateLimit();

        const rateText = info.limit == null
            ? "no bucket headers"
            : `limit ${info.limit}, remaining ${info.remaining ?? "?"}, reset ${info.resetAfter ?? "?"}s`;
        console.info(`[${this.pluginName}] real update accepted (${rateText}); next in ${this.getIntervalSeconds()}s`);
    }

    onRealFailure(error) {
        const info = this.normalizeError(error);
        const now = Date.now();
        const rawHeaders = this.headersToObject(info.headers);

        this.failureCount += 1;
        this.lastError = info.message;
        this.lastAttemptAt = now;
        this.rateLimit.lastAttemptAt = now;
        this.lastStatus = { status: info.status, at: now, source: "update" };
        console.warn(`[${this.pluginName}] real update failed ${JSON.stringify({
            status: info.status,
            retryAfter: info.retryAfter,
            message: info.message,
            headers: rawHeaders
        })}`);

        if (info.status === 429 || info.fieldRateLimit) {
            // A 400/50035 field error is Discord's hidden anti-abuse limiter.
            // It has no retry_after, so back off hard instead of guessing.
            if (Object.keys(rawHeaders).length > 0) this.observeHeaders(info.headers, { source: "429" });
            const budgetLimit = info.fieldRateLimit && info.status !== 429;
            const retry = budgetLimit
                ? Math.min(86400, 3600 * Math.max(1, this.failureCount))
                : this.getRetrySeconds(info, 60);

            if (this.successesSinceLimit >= 3) {
                this.rateLimit.observedBurst = this.successesSinceLimit;
            }
            const denominator = Math.max(1, this.rateLimit.limit ?? this.rateLimit.observedBurst ?? 10);
            const candidate = Math.ceil((retry * 1000 / denominator) * 1.15);
            this.rateLimit.intervalMs = Math.max(
                this.getIntervalMs(),
                Math.min(3600000, Math.max(30000, candidate))
            );
            this.rateLimit.rateLimitedUntil = Math.max(
                this.rateLimit.rateLimitedUntil,
                now + Math.min(retry * 1000, 86400000)
            );
            this.rateLimit.source = budgetLimit ? "budget" : "429";
            this.rateLimit.measuredAt = now;
            this.rateLimit.last429 = {
                at: now,
                retryAfter: retry,
                status: info.status,
                message: info.message,
                headers: rawHeaders
            };
            this.rateLimit.lastHeaders = rawHeaders;
            this.successesSinceLimit = 0;
            this.saveRateLimit();
            this.toast(
                budgetLimit
                    ? `Discord rejected the change with its hidden name limit. Pausing for ${this.formatDuration(retry * 1000)}; your name stays at the last accepted value.`
                    : `Discord rate-limited real name updates. Next attempt in ${this.formatDuration(retry * 1000)}. Your name will stay at the last accepted time.`,
                { type: "warning" }
            );
            return;
        }

        if (info.verification) {
            this.rateLimit.errorBackoffUntil = now + 30 * 60 * 1000;
            this.lastError = "Discord wants verification before profile changes.";
            this.saveRateLimit();
            this.toast("Discord wants verification. Finish it in your profile settings, then re-enable the clock.", { type: "error" });
            return;
        }

        const backoff = Math.min(10 * 60 * 1000, Math.max(5000, 5000 * 2 ** Math.min(this.failureCount - 1, 6)));
        this.rateLimit.errorBackoffUntil = now + backoff;
        this.saveRateLimit();
        if (this.failureCount === 3) {
            this.toast(`Real name updates are failing. Paused for ${this.formatDuration(backoff)}; check the BetterDiscord console for details.`, { type: "error" });
        }
    }

    async patchRealName(name, http) {
        let response;
        try {
            response = await http.patch({
                url: "/users/@me",
                body: { global_name: name },
                retries: 0,
                timeout: 15000,
                failImmediatelyWhenRateLimited: true
            });
        } catch (error) {
            throw this.asError(error);
        }

        const body = this.parseResponseBody(response?.body ?? response?.text);
        const status = Number(response?.status);
        if (response?.ok === false || (Number.isFinite(status) && status >= 400) || !body || body.id == null) {
            const error = new Error(body?.message || "Discord did not return the updated user.");
            error.status = Number.isFinite(status) ? status : 0;
            error.body = body;
            error.headers = response?.headers;
            error.retryAfter = Number(body?.retry_after ?? body?.retryAfter) || 0;
            throw error;
        }

        return { status, body, headers: response?.headers };
    }

    asError(value) {
        if (value instanceof Error) return value;
        const normalized = this.normalizeError(value);
        const error = new Error(normalized.message);
        error.status = normalized.status;
        error.body = normalized.body;
        error.headers = normalized.headers;
        error.retryAfter = normalized.retryAfter;
        error.fieldRateLimit = normalized.fieldRateLimit;
        error.verification = normalized.verification;
        return error;
    }

    normalizeError(error) {
        let body = error?.body ?? error?.response?.body;
        if (body == null && error && typeof error === "object" && !(error instanceof Error)) body = error;
        if (typeof body === "string") {
            try {
                body = JSON.parse(body);
            } catch {
                body = null;
            }
        }
        if (!body || typeof body !== "object" || body instanceof Error) body = {};

        const headers = error?.headers ?? error?.response?.headers;
        const status = Number(error?.status ?? error?.response?.status ?? body.status ?? 0);
        const retryValue = error?.retryAfter
            ?? error?.response?.retryAfter
            ?? body.retry_after
            ?? body.retryAfter
            ?? this.readHeader(headers, "retry-after");
        const retryAfter = Number(retryValue);
        let errorsText = "";
        try {
            errorsText = JSON.stringify(body.errors || {});
        } catch {
            // Circular bodies are not useful for rate-limit detection.
        }

        return {
            status: Number.isFinite(status) ? status : 0,
            retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 0,
            fieldRateLimit: errorsText.includes("RATE_LIMIT"),
            verification: !!body.captcha_key || body.code === 60003,
            message: body.message || error?.message || "Discord rejected the display-name update.",
            headers,
            body
        };
    }

    getRetrySeconds(info, fallback = 60) {
        if (info?.retryAfter > 0) return info.retryAfter;
        const header = Number(this.readHeader(info?.headers, "retry-after"));
        if (Number.isFinite(header) && header > 0) return header;
        return fallback;
    }

    /* -------------------------------------------------------------
     * Rate-limit headers and measurement
     * ------------------------------------------------------------- */
    observeHeaders(headers, { source = "update" } = {}) {
        const raw = this.headersToObject(headers);
        const info = this.getRateLimitInfo(headers);

        this.rateLimit.lastHeaders = raw;
        if (raw && Object.keys(raw).length > 0) this.rateLimit.lastHeaders = raw;

        if (info.limit != null) this.rateLimit.limit = info.limit;
        if (info.remaining != null) this.rateLimit.remaining = info.remaining;
        if (info.resetAfter != null) {
            this.rateLimit.resetAfter = info.resetAfter;
            this.rateLimit.resetAt = Date.now() + info.resetAfter * 1000;
        }
        if (info.bucket) this.rateLimit.bucket = info.bucket;
        if (info.scope) this.rateLimit.scope = info.scope;

        if (info.limit != null && info.resetAfter != null) {
            const remaining = info.remaining != null && info.remaining > 0
                ? info.remaining
                : info.limit;
            const candidate = Math.ceil((info.resetAfter * 1000 / Math.max(1, remaining)) * 1.15);
            this.rateLimit.intervalMs = Math.max(30000, Math.min(3600000, candidate));
            this.rateLimit.observedBurst = info.limit;
            this.rateLimit.source = "headers";
            this.rateLimit.measuredAt = Date.now();
            if (info.remaining === 0) {
                this.rateLimit.rateLimitedUntil = Date.now() + info.resetAfter * 1000;
            }
        }

        this.saveRateLimit();

        if (source === "check" || source === "update-first") {
            console.info(`[${this.pluginName}] rate-limit headers ${JSON.stringify({
                source,
                headers: raw,
                info
            })}`);
        }
        return info;
    }

    getRateLimitInfo(headers) {
        const number = name => {
            const value = this.readHeader(headers, name);
            if (value == null || value === "") return null;
            const parsed = Number(value);
            return Number.isFinite(parsed) ? parsed : null;
        };

        let resetAfter = number("x-ratelimit-reset-after");
        const reset = number("x-ratelimit-reset");
        if (resetAfter == null && reset != null) {
            resetAfter = Math.max(0, reset - Date.now() / 1000);
        }

        const limit = number("x-ratelimit-limit");
        const remaining = number("x-ratelimit-remaining");
        return {
            limit: limit != null && limit > 0 ? limit : null,
            remaining: remaining != null && remaining >= 0 ? remaining : null,
            resetAfter: resetAfter != null && resetAfter >= 0 ? resetAfter : null,
            bucket: this.readHeader(headers, "x-ratelimit-bucket"),
            scope: this.readHeader(headers, "x-ratelimit-scope")
        };
    }

    readHeader(headers, name) {
        if (!headers) return null;
        try {
            if (typeof headers.get === "function") return headers.get(name);
        } catch {
            // Fall back to plain-object lookup.
        }
        const lower = name.toLowerCase();
        for (const key of Object.keys(headers)) {
            if (key.toLowerCase() === lower) return headers[key];
        }
        return null;
    }

    headersToObject(headers) {
        const out = {};
        if (!headers) return out;
        try {
            if (typeof headers.forEach === "function") {
                headers.forEach((value, key) => {
                    out[String(key).toLowerCase()] = value;
                });
                return out;
            }
            for (const [key, value] of Object.entries(headers)) {
                out[String(key).toLowerCase()] = value;
            }
        } catch {
            // Headers are diagnostic only; never break an update over them.
        }
        return out;
    }

    async checkRateLimit() {
        if (this.checkRunning) return this.checkPromise;
        if (this.restoreInFlight) {
            this.toast("A name restore is in progress. Try the limit check after it finishes.", { type: "info" });
            return null;
        }

        const http = this.http || this.getDiscordHTTP();
        if (!http) {
            this.toast("Discord HTTP module unavailable.", { type: "error" });
            return null;
        }

        this.checkRunning = true;
        let promise;
        promise = (async () => {
            try {
                if (this.inFlight) {
                    try {
                        await this.inFlight;
                    } catch {
                        // The check is independent of the previous clock update.
                    }
                }

                let currentName = this.getCurrentUser()?.globalName ?? null;
                try {
                    const response = await http.get({ url: "/users/@me", retries: 0, timeout: 15000 });
                    const body = this.parseResponseBody(response?.body ?? response?.text);
                    if (body?.id != null) currentName = body.global_name ?? null;
                } catch {
                    // The store value is a safe fallback for a same-name request.
                }

                try {
                    const result = await this.patchRealName(currentName, http);
                    const info = this.observeHeaders(result.headers, { source: "check" });
                    this.applyServerUser(result.body);
                    this.lastStatus = { status: result.status, at: Date.now(), source: "check" };
                    this.lastError = "";
                    this.rateLimit.lastCheck = {
                        at: Date.now(),
                        status: result.status,
                        info,
                        headers: this.headersToObject(result.headers)
                    };
                    this.saveRateLimit();
                    this.toast(this.buildCheckSummary(info), { type: "info" });
                    return info;
                } catch (error) {
                    const info = this.normalizeError(error);
                    const rawHeaders = this.headersToObject(info.headers);
                    this.lastStatus = { status: info.status, at: Date.now(), source: "check" };
                    this.lastError = info.message;
                    this.rateLimit.lastCheck = {
                        at: Date.now(),
                        status: info.status,
                        info,
                        headers: rawHeaders
                    };

                    if (info.status === 429 || info.fieldRateLimit) {
                        const budgetLimit = info.fieldRateLimit && info.status !== 429;
                        const retry = budgetLimit ? 3600 : this.getRetrySeconds(info, 60);
                        this.rateLimit.rateLimitedUntil = Math.max(
                            this.rateLimit.rateLimitedUntil,
                            Date.now() + Math.min(retry * 1000, 86400000)
                        );
                        this.rateLimit.source = budgetLimit ? "budget" : "429";
                        this.rateLimit.last429 = {
                            at: Date.now(),
                            retryAfter: retry,
                            status: info.status,
                            message: info.message,
                            headers: rawHeaders
                        };
                        this.toast(
                            budgetLimit
                                ? `Discord rejected the check with its hidden name limit. Retry in ${this.formatDuration(retry * 1000)}.`
                                : `Discord is still rate-limiting profile changes. Retry in ${this.formatDuration(retry * 1000)}.`,
                            { type: "warning" }
                        );
                    } else {
                        this.toast(`Rate-limit check failed: ${info.message}`, { type: "error" });
                    }
                    this.saveRateLimit();
                    return info;
                }
            } finally {
                this.lastAttemptAt = Date.now();
                this.rateLimit.lastAttemptAt = this.lastAttemptAt;
                this.checkRunning = false;
                if (this.checkPromise === promise) this.checkPromise = null;
                this.saveRateLimit();
            }
        })();

        this.checkPromise = promise;
        return promise;
    }

    buildCheckSummary(info) {
        if (info.limit != null) {
            const reset = info.resetAfter != null ? `, reset in ${Math.ceil(info.resetAfter)}s` : "";
            return `Discord reports ${info.limit} changes${reset}${info.remaining != null ? `, ${info.remaining} remaining` : ""}. Safe interval: ${this.getIntervalSeconds()}s.`;
        }
        if (Object.keys(this.rateLimit.lastHeaders || {}).length > 0) {
            return `Discord returned rate-limit headers but no bucket limit. Safe interval remains ${this.getIntervalSeconds()}s.`;
        }
        return `Discord accepted the no-op check but did not expose bucket headers. Using a conservative ${this.getIntervalSeconds()}s interval.`;
    }

    /* -------------------------------------------------------------
     * Restore and recovery
     * ------------------------------------------------------------- */
    async restoreRealName(reason = "manual") {
        if (this.restoreInFlight) return this.restoreInFlight;
        if (!this.originalUserId && !this.pendingRestore) return false;

        const http = this.http || this.getDiscordHTTP();
        if (!http) {
            this.lastError = "Discord HTTP module unavailable; cannot restore the name.";
            return false;
        }

        this.clearRestoreTimer();
        const promise = (async () => {
            let snapshot = null;
            try {
                if (this.inFlight) {
                    try {
                        await this.inFlight;
                    } catch {
                        // The restore is independent of the clock update's result.
                    }
                }
                if (this.checkPromise) {
                    try {
                        await this.checkPromise;
                    } catch {
                        // A rate-limit check never owns the name; wait so its
                        // no-op PATCH cannot land after the restore.
                    }
                }

                const user = this.getCurrentUser();
                const userId = this.originalUserId || this.pendingRestore?.userId || null;
                if (!user || !userId) return false;
                if (user.id !== userId) {
                    this.clearState();
                    return false;
                }
                if (!this.dirty && !this.pendingRestore) return true;

                const pending = this.pendingRestore;
                const originalName = pending && Object.prototype.hasOwnProperty.call(pending, "originalGlobalName")
                    ? pending.originalGlobalName
                    : this.originalGlobalName;
                const originalUnknown = pending?.originalUnknown ?? this.originalUnknown;

                if ((user.globalName ?? null) === (originalName ?? null)) {
                    this.clearState();
                    return true;
                }

                snapshot = {
                    userId,
                    originalGlobalName: originalName ?? null,
                    originalUnknown: originalUnknown === true,
                    lastAppliedName: this.lastAppliedName ?? null,
                    createdAt: Date.now()
                };

                const result = await this.patchRealName(originalName, http);
                this.applyServerUser(result.body);
                this.dirty = false;
                this.pendingRestore = null;
                this.lastError = "";
                this.lastAttemptAt = Date.now();
                this.rateLimit.lastAttemptAt = this.lastAttemptAt;
                this.lastStatus = { status: result.status, at: Date.now(), source: "restore" };
                this.saveRateLimit();
                this.clearState();
                console.info(`[${this.pluginName}] real display name restored (${reason})`);
                this.toast("Your real display name was restored.", { type: "success" });
                return true;
            } catch (error) {
                if (snapshot) {
                    this.onRestoreFailure(error, snapshot);
                } else {
                    const info = this.normalizeError(error);
                    this.lastError = `Restore failed: ${info.message}`;
                    console.warn(`[${this.pluginName}] restore failed before it could start`, info);
                }
                return false;
            }
        })();

        this.restoreInFlight = promise;
        const clear = () => {
            if (this.restoreInFlight === promise) this.restoreInFlight = null;
        };
        void promise.then(clear, clear);
        return promise;
    }

    onRestoreFailure(error, snapshot) {
        const info = this.normalizeError(error);
        const now = Date.now();
        const rawHeaders = this.headersToObject(info.headers);
        const budgetLimit = info.fieldRateLimit && info.status !== 429;
        const retry = budgetLimit ? 3600 : this.getRetrySeconds(info, 60);

        this.lastError = `Restore pending: ${info.message}`;
        this.lastAttemptAt = now;
        this.rateLimit.lastAttemptAt = now;
        this.lastStatus = { status: info.status, at: now, source: "restore" };
        this.dirty = true;
        this.pendingRestore = { ...snapshot, createdAt: now };
        this.saveState();

        console.warn(`[${this.pluginName}] could not restore the real display name ${JSON.stringify({
            status: info.status,
            retryAfter: info.retryAfter,
            message: info.message,
            headers: rawHeaders
        })}`);

        if (info.status === 429 || info.fieldRateLimit) {
            this.rateLimit.rateLimitedUntil = Math.max(
                this.rateLimit.rateLimitedUntil,
                now + Math.min(retry * 1000, 86400000)
            );
            this.rateLimit.source = budgetLimit ? "budget" : "429";
            this.rateLimit.last429 = {
                at: now,
                retryAfter: retry,
                status: info.status,
                message: info.message,
                headers: rawHeaders
            };
        } else {
            this.rateLimit.errorBackoffUntil = now + Math.min(retry * 1000, 10 * 60 * 1000);
        }
        this.saveRateLimit();
        this.scheduleRestoreRetry(retry * 1000 + 1000);
        this.toast(`Could not restore your real name yet${info.status === 429 ? ` (rate limited for ${this.formatDuration(retry * 1000)})` : ""}. It will retry automatically; your profile may still show the last clock value.`, { type: "error" });
    }

    scheduleRestoreRetry(delayMs) {
        this.clearRestoreTimer();
        if (!this.pendingRestore) return;
        const delay = Math.max(5000, Math.min(3600000, delayMs));
        this.restoreTimer = setTimeout(() => {
            this.restoreTimer = null;
            if (this.pendingRestore) void this.restoreRealName("retry");
        }, delay);
    }

    clearRestoreTimer() {
        if (!this.restoreTimer) return;
        clearTimeout(this.restoreTimer);
        this.restoreTimer = null;
    }

    async clearDisplayName() {
        if (this.settings.enabled) {
            this.toast("Turn Clock name off first, then clear the display name.", { type: "warning" });
            return false;
        }
        if (this.checkRunning) return false;

        const user = this.getCurrentUser();
        if (!user) return false;
        if ((user.globalName ?? null) === null) {
            this.toast("You are already using your username (no display name set).", { type: "info" });
            return true;
        }

        const http = this.http || this.getDiscordHTTP();
        if (!http) {
            this.toast("Discord HTTP module unavailable.", { type: "error" });
            return false;
        }

        if (this.restoreInFlight) {
            try {
                await this.restoreInFlight;
            } catch {
                // Continue with the explicit clear request.
            }
        }

        this.clearRestoreTimer();
        this.checkRunning = true;
        try {
            const result = await this.patchRealName(null, http);
            this.applyServerUser(result.body);
            this.dirty = false;
            this.pendingRestore = null;
            this.clearState();
            this.lastStatus = { status: result.status, at: Date.now(), source: "clear" };
            this.toast("Display name cleared. Discord will show your username until you set a new display name.", { type: "success" });
            return true;
        } catch (error) {
            const info = this.normalizeError(error);
            this.lastStatus = { status: info.status, at: Date.now(), source: "clear" };
            this.lastError = info.message;
            if (info.status === 429 || info.fieldRateLimit) {
                const budgetLimit = info.fieldRateLimit && info.status !== 429;
                const retry = budgetLimit ? 3600 : this.getRetrySeconds(info, 60);
                this.rateLimit.rateLimitedUntil = Math.max(
                    this.rateLimit.rateLimitedUntil,
                    Date.now() + Math.min(retry * 1000, 86400000)
                );
                this.rateLimit.source = budgetLimit ? "budget" : "429";
                this.toast(`Discord is rate-limiting profile changes. Retry in ${this.formatDuration(retry * 1000)}.`, { type: "warning" });
            } else {
                this.toast(`Could not clear the display name: ${info.message}`, { type: "error" });
            }
            this.saveRateLimit();
            return false;
        } finally {
            this.lastAttemptAt = Date.now();
            this.rateLimit.lastAttemptAt = this.lastAttemptAt;
            this.checkRunning = false;
            this.saveRateLimit();
        }
    }

    /* -------------------------------------------------------------
     * Text and status helpers
     * ------------------------------------------------------------- */
    parseResponseBody(value) {
        if (typeof value !== "string") return value ?? null;
        try {
            return JSON.parse(value);
        } catch {
            return null;
        }
    }

    formatDuration(ms) {
        const total = Math.max(0, Math.ceil(ms / 1000));
        if (total < 60) return `${total}s`;
        if (total < 3600) {
            const minutes = Math.floor(total / 60);
            const seconds = total % 60;
            return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
        }
        const hours = Math.floor(total / 3600);
        const minutes = Math.floor((total % 3600) / 60);
        return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
    }

    getRateSummary() {
        const now = Date.now();
        if (this.restoreInFlight) return "Restoring your real display name…";
        if (this.pendingRestore && !this.settings.enabled) return `Restore pending — Discord has not accepted the restore yet. It will retry.`;
        if (this.checkRunning) return "Checking Discord's rate limit…";
        if (now < this.rateLimit.rateLimitedUntil) {
            return `Discord rate limit — next attempt in ${this.formatDuration(this.rateLimit.rateLimitedUntil - now)}.`;
        }
        if (now < this.rateLimit.errorBackoffUntil) {
            return `Paused after an error — next attempt in ${this.formatDuration(this.rateLimit.errorBackoffUntil - now)}.`;
        }
        if (this.rateLimit.limit != null && this.rateLimit.resetAfter != null) {
            return `Discord reports ${this.rateLimit.limit} changes per ~${Math.ceil(this.rateLimit.resetAfter)}s. Safe interval: ${this.getIntervalSeconds()}s.`;
        }
        if (this.rateLimit.observedBurst && this.rateLimit.last429) {
            return `Discord hides this bucket. Last run accepted ${this.rateLimit.observedBurst} changes before a 429. Using ${this.getIntervalSeconds()}s.`;
        }
        return `Using a conservative ${this.getIntervalSeconds()}s interval. Discord may not expose a bucket.`;
    }

    getRateDetail() {
        if (this.rateLimit.last429) {
            const last = this.rateLimit.last429;
            const when = new Date(last.at).toLocaleTimeString();
            const label = last.status === 429 ? "429" : `HTTP ${last.status}`;
            return `Last limit response (${label}) at ${when}: ${last.retryAfter ? `retry_after ${last.retryAfter}s` : "no retry_after"}.`;
        }
        if (this.rateLimit.lastCheck) {
            const headers = this.rateLimit.lastCheck.headers || {};
            const keys = [
                "x-ratelimit-limit",
                "x-ratelimit-remaining",
                "x-ratelimit-reset-after",
                "x-ratelimit-bucket",
                "x-ratelimit-scope",
                "retry-after"
            ];
            const values = keys
                .filter(key => headers[key] != null && headers[key] !== "")
                .map(key => `${key.replace("x-ratelimit-", "")}=${headers[key]}`);
            return `Last check: HTTP ${this.rateLimit.lastCheck.status}${values.length ? ` · ${values.join(", ")}` : " · no rate-limit headers"}.`;
        }
        if (this.lastError) return this.lastError;
        return "Discord does not publish this per-route limit. The check sends one no-op update and reads whatever headers/retry_after it returns.";
    }

    toast(message, options = {}) {
        const now = Date.now();
        if (message === this.lastToastMessage && now - this.lastToastAt < 5000) return;
        this.lastToastMessage = message;
        this.lastToastAt = now;
        if (typeof BdApi?.UI?.showToast === "function") BdApi.UI.showToast(message, options);
        else if (typeof BdApi?.showToast === "function") BdApi.showToast(message, options);
        else console.info(`[${this.pluginName}] ${message}`);
    }

    /* -------------------------------------------------------------
     * Settings panel
     * ------------------------------------------------------------- */
    confirmAction(title, message, onConfirm) {
        if (typeof BdApi?.UI?.showConfirmationModal === "function") {
            BdApi.UI.showConfirmationModal(title, message, {
                danger: true,
                confirmText: "Continue",
                cancelText: "Cancel",
                onConfirm
            });
            return;
        }
        if (typeof window !== "undefined" && window.confirm(`${title}\n\n${message}`)) onConfirm();
    }

    getSettingsPanel() {
        const panel = document.createElement("div");
        panel.className = "nct-panel";
        panel.innerHTML = `
            <style>
                .nct-panel { color: #dbdee1; font: 14px/1.45 var(--font-primary, "gg sans", "Helvetica Neue", sans-serif); padding: 16px; max-width: 680px; }
                .nct-preview { background: #2b2d31; border: 1px solid #3f4147; border-radius: 8px; padding: 22px 18px; text-align: center; margin-bottom: 16px; }
                .nct-label { color: #b5bac1; font-size: 12px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; margin-bottom: 8px; }
                .nct-clock { color: #f2f3f5; font: 700 38px/1.15 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: .04em; font-variant-numeric: tabular-nums; }
                .nct-clock-off { color: #80848e; }
                .nct-caption { color: #b5bac1; font-size: 12px; margin-top: 8px; }
                .nct-row { display: flex; align-items: center; justify-content: space-between; gap: 18px; background: #2b2d31; border-radius: 8px; padding: 12px 14px; margin-bottom: 8px; }
                .nct-info { min-width: 0; }
                .nct-title { color: #f2f3f5; font-size: 14px; font-weight: 600; }
                .nct-desc { color: #b5bac1; font-size: 12px; line-height: 1.4; margin-top: 2px; }
                .nct-rate-status { color: #949ba4; margin-top: 5px; }
                .nct-rate-detail { color: #777d86; margin-top: 3px; }
                .nct-row input[type="checkbox"] { accent-color: #5865f2; width: 18px; height: 18px; flex: 0 0 auto; cursor: pointer; }
                .nct-offset { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; color: #b5bac1; }
                .nct-offset input { box-sizing: border-box; width: 70px; text-align: center; background: #1e1f22; border: 1px solid #1e1f22; border-radius: 4px; padding: 7px 8px; color: #f2f3f5; font-size: 13px; }
                .nct-offset input:focus { outline: 1px solid #5865f2; border-color: #5865f2; }
                .nct-button { flex: 0 0 auto; border: 0; border-radius: 4px; background: #5865f2; color: #fff; font-size: 13px; font-weight: 600; padding: 9px 13px; cursor: pointer; }
                .nct-button:hover { background: #4752c4; }
                .nct-button:disabled { opacity: .45; cursor: not-allowed; }
                .nct-button-danger { background: #da373c; }
                .nct-button-danger:hover { background: #a12828; }
                .nct-note { color: #949ba4; font-size: 12px; line-height: 1.5; padding: 4px 2px 0; }
                .nct-note strong { color: #b5bac1; }
            </style>

            <div class="nct-preview">
                <div class="nct-label">Time preview</div>
                <div class="nct-clock">00:00:00</div>
                <div class="nct-caption">Preview only. Your real profile is updated on Discord's allowed interval.</div>
            </div>

            <div class="nct-row">
                <div class="nct-info">
                    <label class="nct-title" for="nct-enabled">Clock name</label>
                    <div class="nct-desc">Changes your real Discord display name. There is no local-only mode.</div>
                </div>
                <input type="checkbox" id="nct-enabled" aria-label="Change your real display name to the current time">
            </div>

            <div class="nct-row">
                <div class="nct-info">
                    <label class="nct-title" for="nct-offset">Timezone shift</label>
                    <div class="nct-desc">Hours to add to your local time. 0 is local, +3 is three hours ahead. Halves work too.</div>
                </div>
                <div class="nct-offset">
                    <input type="number" id="nct-offset" min="-26" max="26" step="0.5" aria-label="Timezone shift in hours">
                    <span>h</span>
                </div>
            </div>

            <div class="nct-row">
                <div class="nct-info">
                    <label class="nct-title" for="nct-24h">24-hour clock</label>
                    <div class="nct-desc">Turn off to use AM/PM.</div>
                </div>
                <input type="checkbox" id="nct-24h" aria-label="Use 24-hour time">
            </div>

            <div class="nct-row">
                <div class="nct-info">
                    <label class="nct-title">Discord rate limit</label>
                    <div class="nct-desc nct-rate-status"></div>
                    <div class="nct-desc nct-rate-detail"></div>
                </div>
                <button type="button" class="nct-button" id="nct-check">Check limit</button>
            </div>

            <div class="nct-row">
                <div class="nct-info">
                    <label class="nct-title">Clear display name</label>
                    <div class="nct-desc">Recovery only. Sets your display name to empty so Discord shows your username. Turn Clock name off first.</div>
                </div>
                <button type="button" class="nct-button nct-button-danger" id="nct-clear">Clear</button>
            </div>

            <div class="nct-note">
                <strong>Real only.</strong> Discord does not publish a numeric display-name limit. The API uses an undocumented per-route sublimit and returns 429 with <code>retry_after</code>. A real name cannot update every second; expect one update per minute or slower. Server nicknames take priority. Client mods and automated account changes are against Discord's terms — use at your own risk.
            </div>
        `;

        const enabledInput = panel.querySelector("#nct-enabled");
        const offsetInput = panel.querySelector("#nct-offset");
        const formatInput = panel.querySelector("#nct-24h");
        const checkButton = panel.querySelector("#nct-check");
        const clearButton = panel.querySelector("#nct-clear");
        const rateStatus = panel.querySelector(".nct-rate-status");
        const rateDetail = panel.querySelector(".nct-rate-detail");
        const clock = panel.querySelector(".nct-clock");

        enabledInput.checked = this.settings.enabled;
        offsetInput.value = String(this.settings.timezoneShift);
        formatInput.checked = this.settings.use24Hour;

        const updatePreview = () => {
            clock.textContent = this.formatTime();
            clock.classList.toggle("nct-clock-off", !this.settings.enabled);
            rateStatus.textContent = this.getRateSummary();
            rateDetail.textContent = this.getRateDetail();
            checkButton.disabled = this.checkRunning || !!this.restoreInFlight;
            checkButton.textContent = this.checkRunning ? "Checking…" : "Check limit";
            clearButton.disabled = this.settings.enabled || this.checkRunning || !!this.restoreInFlight;
        };

        enabledInput.addEventListener("change", () => {
            const enabled = enabledInput.checked;
            this.settings.enabled = enabled;
            this.saveSettings();

            if (enabled) {
                void this.beginClock();
            } else {
                this.stopClock();
                this.generation += 1;
                void this.restoreRealName("clock-off");
            }
            updatePreview();
        });

        const applyFormatting = () => {
            const value = Number(offsetInput.value);
            if (!Number.isFinite(value)) return;
            this.settings.timezoneShift = Math.max(-26, Math.min(26, value));
            this.saveSettings();
            updatePreview();
        };

        offsetInput.addEventListener("input", () => {
            if (offsetInput.value.trim() !== "") applyFormatting();
        });
        offsetInput.addEventListener("change", () => {
            offsetInput.value = String(this.settings.timezoneShift);
            applyFormatting();
        });
        formatInput.addEventListener("change", () => {
            this.settings.use24Hour = formatInput.checked;
            this.saveSettings();
            updatePreview();
        });

        checkButton.addEventListener("click", () => {
            this.confirmAction(
                "Check Discord's rate limit?",
                "This sends one no-op profile update using your current display name, then reads the rate-limit headers and retry_after. It does not change the name, but it consumes the hidden profile-change allowance and can trigger a 429.",
                () => {
                    void this.checkRateLimit().finally(updatePreview);
                }
            );
        });

        clearButton.addEventListener("click", () => {
            this.confirmAction(
                "Clear your display name?",
                "This sends one real profile update that removes your display name, so Discord will show your username. It is rate-limited like any other profile change.",
                () => {
                    void this.clearDisplayName().finally(updatePreview);
                }
            );
        });

        updatePreview();
        const previewTimer = setInterval(() => {
            if (!panel.isConnected) {
                clearInterval(previewTimer);
                return;
            }
            updatePreview();
        }, 1000);

        return panel;
    }
};
