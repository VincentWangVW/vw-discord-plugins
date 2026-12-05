/**
 * @name NameChangeTime
 * @author vw
 * @description Puts the current date, time and timezone in your Discord display name.
 * @version 3.1.1
 */

module.exports = class NameChangeTime {
    constructor() {
        this.pluginName = "NameChangeTime";
        this.settings = { enabled: false, timeZone: "" };
        this.clockFormatter = null;
        this.state = this.emptyState();
        this.legacyConfig = false;

        this.stopped = true;
        this.generation = 0;
        this.closingApp = false;
        this.closePromise = null;
        this.recentReloadTs = 0;
        this.clockTimer = null;
        this.restoreTimer = null;
        this.inFlight = null;
        this.restoreInFlight = null;

        this.userStore = null;
        this.userModule = null;
        this.mergeUser = null;
        this.dispatcher = null;
        this.http = null;
        this.closeGuardUnpatch = null;
        this.boundBeforeUnload = null;
        this.boundReloadKeydown = null;

        this.cooldownNotified = false;
        this.lastToastMessage = "";
        this.lastToastAt = 0;
    }

    emptyState() {
        return {
            userId: null,
            originalName: null,
            lastAppliedName: null,
            dirty: false,
            cooldownUntil: 0
        };
    }

    start() {
        this.stopped = false;
        this.generation += 1;
        this.closingApp = false;
        this.closePromise = null;
        this.recentReloadTs = 0;
        this.loadSettings();
        this.loadState();
        this.cleanupLegacyData();
        this.resolveModules();
        this.clearClockTimer();
        this.clearRestoreTimer();
        this.captureOriginalName();
        if (this.state.userId) this.saveSettings();
        this.installCloseGuard();

        if (this.settings.enabled) this.startClock();
        else void this.restoreName();
    }

    cleanupLegacyData() {
        try {
            const legacy = BdApi.Data.load(this.pluginName, "rateLimit");
            const deadline = Math.max(Number(legacy?.rateLimitedUntil) || 0, Number(legacy?.errorBackoffUntil) || 0);
            if (this.state.userId && Number.isFinite(deadline) && deadline > this.state.cooldownUntil
                && deadline > Date.now()) {
                this.state.cooldownUntil = deadline;
                this.saveState();
            }
            if (typeof BdApi.Data.delete === "function") {
                BdApi.Data.delete(this.pluginName, "rateLimit");
            }
        } catch {
            // Older data is optional; failing to remove it is harmless.
        }
    }

    stop() {
        this.stopped = true;
        this.closingApp = false;
        this.closePromise = null;
        this.clearClockTimer();
        this.clearRestoreTimer();
        this.uninstallCloseGuard();
        if (this.state.dirty) void this.restoreName({ silent: true });
    }

    /* -------------------------------------------------------------
     * Saved settings and name state
     * ------------------------------------------------------------- */
    loadSettings() {
        const saved = BdApi.Data.load(this.pluginName, "settings") || {};
        this.legacyConfig = typeof saved.realSync === "boolean"
            || Object.prototype.hasOwnProperty.call(saved, "timezoneShift")
            || Object.prototype.hasOwnProperty.call(saved, "use24Hour")
            || Object.prototype.hasOwnProperty.call(saved, "realSyncRate");
        this.settings = {
            enabled: saved.enabled === true,
            timeZone: this.resolveTimeZone(saved.timeZone) ?? ""
        };
    }

    saveSettings() {
        try {
            BdApi.Data.save(this.pluginName, "settings", this.settings);
        } catch (error) {
            console.error(`[${this.pluginName}] Could not save settings.`, error);
        }
    }

    loadState() {
        const saved = BdApi.Data.load(this.pluginName, "state");
        if (!saved || typeof saved !== "object") return;

        const pending = saved.pendingRestore && typeof saved.pendingRestore === "object"
            ? saved.pendingRestore
            : null;
        const userId = typeof saved.userId === "string"
            ? saved.userId
            : typeof saved.originalUserId === "string"
                ? saved.originalUserId
                : typeof pending?.userId === "string"
                    ? pending.userId
                    : null;
        if (!userId) return;

        let originalName = null;
        if (saved.originalUnknown === true || pending?.originalUnknown === true) {
            originalName = null;
        } else if (typeof saved.originalName === "string") {
            originalName = saved.originalName;
        } else if (typeof saved.originalGlobalName === "string") {
            originalName = saved.originalGlobalName;
        } else if (pending && Object.prototype.hasOwnProperty.call(pending, "originalGlobalName")) {
            originalName = pending.originalGlobalName ?? null;
        }

        this.state = {
            userId,
            originalName,
            lastAppliedName: typeof saved.lastAppliedName === "string"
                ? saved.lastAppliedName
                : typeof pending?.lastAppliedName === "string"
                    ? pending.lastAppliedName
                    : null,
            dirty: saved.dirty === true || !!pending,
            cooldownUntil: Number(saved.cooldownUntil) || 0
        };
    }

    saveState() {
        try {
            BdApi.Data.save(this.pluginName, "state", { ...this.state });
        } catch (error) {
            console.error(`[${this.pluginName}] Could not save name state.`, error);
        }
    }

    clearState(preserveCooldown = false) {
        const { userId, cooldownUntil } = this.state;
        this.state = this.emptyState();
        if (preserveCooldown && cooldownUntil > Date.now()) Object.assign(this.state, { userId, cooldownUntil });
        this.clearRestoreTimer();
        this.saveState();
    }

    getCooldownUntil() {
        try {
            const saved = BdApi.Data.load("StatusThemeSwitcher", "profileCooldown");
            if (this.state.userId && saved?.userId === this.state.userId) {
                const deadline = value => Number.isFinite(value) ? value : 0;
                return Math.max(this.state.cooldownUntil, deadline(saved.sharedUntil), deadline(saved.globalUntil));
            }
        } catch { /* The status switcher is optional. */ }
        return this.state.cooldownUntil;
    }

    shareCooldown(deadline, global) {
        if (!this.state.userId) return;
        try {
            const previous = BdApi.Data.load(this.pluginName, "profileCooldown");
            const current = previous?.userId === this.state.userId ? previous : {};
            const field = global ? "globalUntil" : "sharedUntil";
            BdApi.Data.save(this.pluginName, "profileCooldown", {
                ...current, userId: this.state.userId, [field]: Math.max(Number(current[field]) || 0, deadline)
            });
        } catch { /* Keep the clock's own persisted deadline if sharing fails. */ }
    }

    /* -------------------------------------------------------------
     * Discord modules and the current user
     * ------------------------------------------------------------- */
    resolveModules() {
        try {
            const find = (...keys) => BdApi.Webpack.getByKeys(...keys, { searchExports: true });
            this.userStore = BdApi.Webpack.getStore("UserStore") || find("getCurrentUser", "getUser");
            this.userModule = find("mergeUser", "transformUser");
            this.mergeUser = typeof this.userModule?.mergeUser === "function" ? this.userModule.mergeUser : null;
            this.dispatcher = find("subscribe", "dispatch");
        } catch (error) {
            console.warn(`[${this.pluginName}] Could not find Discord user modules.`, error);
            this.userStore = null;
            this.userModule = null;
            this.mergeUser = null;
            this.dispatcher = null;
        }
        this.http = this.getDiscordHTTP();
    }

    installCloseGuard() {
        if (this.stopped) return;
        if (!this.closeGuardUnpatch && typeof DiscordNative !== "undefined"
            && DiscordNative?.window && Object.getOwnPropertyDescriptor(DiscordNative.window, "close")?.writable
            && typeof DiscordNative.window.close === "function"
            && BdApi?.Patcher?.instead) {
            try {
                this.closeGuardUnpatch = BdApi.Patcher.instead(this.pluginName, DiscordNative.window, "close",
                    (context, args, original) => this.handleWindowClose(context, args, original));
            } catch {
                this.closeGuardUnpatch = null;
            }
        }
        if (!this.boundReloadKeydown && typeof window !== "undefined" && typeof window.addEventListener === "function") {
            this.boundReloadKeydown = event => {
                if ((event.metaKey || event.ctrlKey) && typeof event.key === "string" && event.key.toLowerCase() === "r") {
                    this.recentReloadTs = Date.now();
                } else if (event.key === "F5") {
                    this.recentReloadTs = Date.now();
                }
            };
            window.addEventListener("keydown", this.boundReloadKeydown, { passive: true });
        }
        if (!this.boundBeforeUnload && typeof window !== "undefined" && typeof window.addEventListener === "function") {
            this.boundBeforeUnload = () => {
                if (this.stopped || !this.state.dirty || this.closingApp) return;
                if (Date.now() - this.recentReloadTs < 1500) return;
                this.closingApp = true;
                void this.restoreBeforeClose({ fireAndForget: true });
            };
            window.addEventListener("beforeunload", this.boundBeforeUnload);
        }
    }

    uninstallCloseGuard() {
        try {
            this.closeGuardUnpatch?.();
        } catch {
            // Best-effort unpatch on plugin stop.
        }
        this.closeGuardUnpatch = null;
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
            if (this.boundBeforeUnload) window.removeEventListener("beforeunload", this.boundBeforeUnload);
            if (this.boundReloadKeydown) window.removeEventListener("keydown", this.boundReloadKeydown);
        }
        this.boundBeforeUnload = null;
        this.boundReloadKeydown = null;
    }

    handleWindowClose(context, args, original) {
        const closeNow = () => original.apply(context, args);
        if (this.stopped || !this.state.dirty || Date.now() < this.getCooldownUntil()) return closeNow();
        if (this.closingApp) return this.closePromise || undefined;

        this.closingApp = true;
        const attempt = Promise.resolve()
            .then(() => this.restoreBeforeClose({ timeoutMs: 2500 }))
            .catch(() => {})
            .then(() => closeNow())
            .finally(() => {
                this.closingApp = false;
                if (this.closePromise === attempt) this.closePromise = null;
            });
        this.closePromise = attempt;
        return attempt;
    }

    async restoreBeforeClose({ timeoutMs = 2500, fireAndForget = false } = {}) {
        if (!this.state.dirty || Date.now() < this.getCooldownUntil()) return false;
        this.clearClockTimer();
        this.clearRestoreTimer();
        const task = this.restoreName({ silent: true, timeoutMs });
        if (fireAndForget) return false;
        let timer = null;
        await Promise.race([
            task.catch(() => false),
            new Promise(resolve => {
                timer = setTimeout(resolve, timeoutMs);
            })
        ]);
        if (timer) clearTimeout(timer);
        return true;
    }

    getDiscordHTTP() {
        if (this.http) return this.http;
        const webpack = BdApi.Webpack;
        const isHTTP = value => value
            && ["get", "post", "patch", "del", "put"].every(key => typeof value[key] === "function");
        let api = null;
        try {
            // This string is only a webpack signature for finding Discord's
            // HTTP module. It does not read or display rate-limit state.
            api = webpack.getBySource?.("rateLimitExpirationHandler", { defaultExport: false })
                || webpack.getByKeys("getAPIBaseURL", "HTTP", { searchExports: true });
        } catch {
            api = null;
        }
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

    normalizeName(name) {
        return typeof name === "string" && name.length > 0 ? name : null;
    }

    isGeneratedName(name) {
        return typeof name === "string" && (
            /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}(?: [A-Z][A-Z0-9:+-]{0,13})?$/i.test(name)
            || /^\d{1,2}:\d{2}:\d{2}(?:\s?[AP]M)?$/i.test(name)
        );
    }

    captureOriginalName() {
        const user = this.getCurrentUser();
        if (!user) return;

        if (this.state.userId && this.state.userId !== user.id) this.clearState();

        const current = this.normalizeName(user.globalName);

        if (this.state.userId === user.id) {
            // The saved clock name is still live. Keep the original name so
            // turning the toggle off can restore it.
            if (this.state.dirty) {
                if (current === this.normalizeName(this.state.lastAppliedName)) return;

                // A clock request may have reached Discord even though the
                // response was lost. Treat a generated name as ours, not as
                // the user's original name.
                if (this.isGeneratedName(current)) {
                    this.state.lastAppliedName = current;
                    this.saveState();
                    return;
                }
            }

            // The name changed outside the plugin (or a restore already
            // landed). Adopt the current value as the new original.
            this.state.originalName = current;
            this.state.lastAppliedName = current;
            this.state.dirty = false;
            this.saveState();
            return;
        }

        if (this.legacyConfig && this.isGeneratedName(current)) {
            // Older versions did not save the original display name. Never
            // treat their leftover clock value as the user's real name.
            this.state = {
                userId: user.id,
                originalName: null,
                lastAppliedName: current,
                dirty: true,
                cooldownUntil: 0
            };
            this.legacyConfig = false;
            this.saveState();
            if (this.settings.enabled) {
                this.toast("An older clock name was found. Turning this off will clear it to your username.", { type: "warning" });
            }
            return;
        }

        this.state = {
            userId: user.id,
            originalName: current,
            lastAppliedName: current,
            dirty: false,
            cooldownUntil: 0
        };
        this.legacyConfig = false;
        this.saveState();
    }

    applyServerUser(user) {
        if (!user || user.id == null) return false;

        const name = user.global_name !== undefined ? user.global_name : user.globalName;
        const payload = { ...user, globalName: name };
        if (payload.global_name === undefined) payload.global_name = name;

        if (this.mergeUser) {
            try {
                const changed = this.mergeUser.call(this.userStore || this.userModule, payload);
                if (changed !== false) {
                    this.userStore?.emitChange?.();
                    return true;
                }
            } catch {
                // Fall through to Dispatcher / direct record update.
            }
        }

        if (typeof this.dispatcher?.dispatch === "function") {
            try {
                this.dispatcher.dispatch({ type: "USER_UPDATE", user: payload });
                return true;
            } catch {
                // Fall through to the direct record update.
            }
        }

        try {
            const current = this.getCurrentUser();
            if (!current || current.id !== user.id || name === undefined) return false;
            current.globalName = name;
            this.userStore?.emitChange?.();
            return true;
        } catch {
            return false;
        }
    }

    /* -------------------------------------------------------------
     * The date name and the minute timer
     * ------------------------------------------------------------- */
    resolveTimeZone(value) {
        const timeZone = typeof value === "string" ? value.trim() : "";
        if (!timeZone) return "";
        try {
            return new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone;
        } catch {
            return null;
        }
    }

    formatDateName(date = new Date()) {
        const timeZone = this.settings.timeZone || new Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (this.clockFormatter?.resolvedOptions().timeZone !== timeZone) {
            this.clockFormatter = new Intl.DateTimeFormat("en-US", {
                timeZone, month: "2-digit", day: "2-digit", year: "numeric",
                hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short"
            });
        }
        const { month, day, year, hour, minute, timeZoneName } = Object.fromEntries(
            this.clockFormatter.formatToParts(date).map(({ type, value }) => [type, value])
        );
        return `${month}/${day}/${year} ${hour}:${minute} ${timeZoneName}`;
    }

    startClock() {
        if (this.stopped || !this.settings.enabled) return;
        this.clearClockTimer();
        this.clearRestoreTimer();

        const now = new Date();
        const secondsLeft = 60 - now.getSeconds() - now.getMilliseconds() / 1000;
        if (secondsLeft > 5) this.applyDateName();
        this.scheduleNextMinute();
    }

    scheduleNextMinute() {
        this.clearClockTimer();
        if (this.stopped || !this.settings.enabled) return;

        const delay = Math.min(86400000, this.getNextUpdateMs());
        this.clockTimer = setTimeout(() => {
            this.clockTimer = null;
            try {
                this.applyDateName();
            } catch (error) {
                console.error(`[${this.pluginName}] Minute update failed.`, error);
            }
            this.scheduleNextMinute();
        }, Math.max(250, delay));
        this.clockTimer?.unref?.();
    }

    applyDateName() {
        if (this.stopped || !this.settings.enabled || this.inFlight) return;
        if (!this.userStore || !this.http) this.resolveModules();

        const user = this.getCurrentUser();
        if (!user) return;
        if (this.state.userId && this.state.userId !== user.id) {
            this.clearState();
            this.captureOriginalName();
        }
        if (!this.state.userId) this.captureOriginalName();
        if (!this.state.userId) return;

        if (Date.now() < this.getCooldownUntil()) return;

        const name = this.formatDateName();
        if (name === this.state.lastAppliedName) return;
        void this.pushDateName(name);
    }

    pushDateName(name) {
        if (this.inFlight) return this.inFlight;
        if (this.stopped || !this.settings.enabled || Date.now() < this.getCooldownUntil()) return Promise.resolve(false);

        const generation = this.generation;
        this.state.dirty = true;
        this.saveState();

        const promise = (async () => {
            try {
                const result = await this.updateName(name);
                if (generation !== this.generation || this.getCurrentUser()?.id !== this.state.userId) return false;
                this.onClockApplied(result, name);
                return true;
            } catch (error) {
                if (generation !== this.generation || this.getCurrentUser()?.id !== this.state.userId) return false;
                this.handleError(error, "clock", { silent: this.stopped });
                return false;
            }
        })();

        this.inFlight = promise;
        const clear = () => {
            if (this.inFlight === promise) this.inFlight = null;
        };
        promise.then(clear, clear);
        return promise;
    }

    onClockApplied(result, requestedName) {
        const applied = typeof result.body?.global_name === "string"
            ? result.body.global_name
            : requestedName;

        this.state.lastAppliedName = applied;
        this.state.dirty = true;
        const resetAfter = Number(this.readHeader(result.headers, "x-ratelimit-reset-after"));
        const remaining = this.readHeader(result.headers, "x-ratelimit-remaining");
        const exhausted = (remaining === 0 || remaining === "0") && Number.isFinite(resetAfter) && resetAfter > 0;
        this.state.cooldownUntil = exhausted ? Date.now() + Math.ceil(resetAfter * 1000) : 0;
        if (exhausted) {
            this.shareCooldown(this.state.cooldownUntil, false);
            this.scheduleNextMinute();
        }
        this.cooldownNotified = false;
        this.applyServerUser(result.body);
        this.saveState();
    }

    /* -------------------------------------------------------------
     * Restore the saved name
     * ------------------------------------------------------------- */
    async enableClock() {
        this.clearRestoreTimer();
        this.cooldownNotified = false;
        if (this.restoreInFlight) {
            try {
                await this.restoreInFlight;
            } catch {
                // Starting the clock does not depend on the restore result.
            }
        }
        this.clearRestoreTimer();
        if (this.stopped || !this.settings.enabled) return;
        this.captureOriginalName();
        this.startClock();
    }

    async restoreName(options = {}) {
        if (this.restoreInFlight) return this.restoreInFlight;
        if (!this.state.userId || !this.state.dirty) return true;

        const generation = this.generation;
        const silent = options.silent === true;
        const timeoutMs = Number(options.timeoutMs) || 15000;
        const promise = (async () => {
            if (this.inFlight) {
                try {
                    await this.inFlight;
                } catch {
                    // Restore independently of the clock request's result.
                }
            }
            if (generation !== this.generation) return false;

            const user = this.getCurrentUser();
            if (!user) {
                if (!this.stopped) this.scheduleRestoreRetry(60000);
                return false;
            }
            if (user.id !== this.state.userId) {
                this.clearState();
                return false;
            }

            const originalName = this.normalizeName(this.state.originalName);
            const lastApplied = this.normalizeName(this.state.lastAppliedName);
            const currentName = this.normalizeName(user.globalName);
            if (currentName !== lastApplied && !this.isGeneratedName(currentName)
                || currentName === originalName && lastApplied === originalName) {
                this.clearState(true);
                return true;
            }

            if (Date.now() < this.getCooldownUntil()) {
                if (!this.stopped) this.scheduleRestoreRetry(this.getCooldownUntil() - Date.now() + 1000);
                return false;
            }

            try {
                const result = await this.updateName(originalName, timeoutMs);
                if (generation !== this.generation) return false;
                this.applyServerUser(result.body);
                this.clearState();
                if (!silent) this.toast("Your display name was restored.", { type: "success" });
                return true;
            } catch (error) {
                if (generation !== this.generation) return false;
                this.handleError(error, "restore", { silent });
                return false;
            }
        })();

        this.restoreInFlight = promise;
        const clear = () => {
            if (this.restoreInFlight === promise) this.restoreInFlight = null;
        };
        promise.then(clear, clear);
        return promise;
    }

    scheduleRestoreRetry(delayMs) {
        this.clearRestoreTimer();
        if (!this.state.dirty || this.stopped) return;

        const delay = Math.max(5000, Math.min(86400000, delayMs));
        this.restoreTimer = setTimeout(() => {
            this.restoreTimer = null;
            if (this.state.dirty && !this.stopped) void this.restoreName();
        }, delay);
        this.restoreTimer?.unref?.();
    }

    clearTimer(field) {
        if (!this[field]) return;
        clearTimeout(this[field]);
        this[field] = null;
    }

    clearClockTimer() {
        this.clearTimer("clockTimer");
    }

    clearRestoreTimer() {
        this.clearTimer("restoreTimer");
    }

    /* -------------------------------------------------------------
     * Discord requests and errors
     * ------------------------------------------------------------- */
    async updateName(name, timeoutMs = 15000) {
        const http = this.http || this.getDiscordHTTP();
        if (!http) throw new Error("Discord HTTP module unavailable.");
        const userId = this.getCurrentUser()?.id;
        if (!userId || userId !== this.state.userId) throw new Error("Discord account changed.");

        let response;
        try {
            response = await http.patch({
                url: "/users/@me",
                body: { global_name: name },
                retries: 0,
                timeout: timeoutMs,
                failImmediatelyWhenRateLimited: true
            });
        } catch (error) {
            throw this.asError(error);
        }

        const body = this.parseResponseBody(response?.body ?? response?.text);
        const status = Number(response?.status);
        if (response?.ok === false || (Number.isFinite(status) && status >= 400)
            || body?.id !== userId || !Object.hasOwn(body, "global_name")
            || this.getCurrentUser()?.id !== userId) {
            const error = new Error(body?.message || "Discord did not return the updated user.");
            error.status = Number.isFinite(status) ? status : 0;
            error.body = body;
            error.headers = response?.headers;
            throw error;
        }

        return { status, body, headers: response?.headers };
    }

    handleError(error, source, options = {}) {
        const info = this.normalizeError(error);
        const budgetLimit = info.fieldRateLimit && info.status !== 429;
        const clientRejection = info.captchaRequired
            || (info.status >= 400 && info.status < 500 && info.status !== 429 && !info.fieldRateLimit);
        const retry = info.retryAfter || ((budgetLimit || clientRejection) ? 3600 : 60);
        const waitMs = Math.ceil(retry * 1000);

        this.state.cooldownUntil = Math.max(this.state.cooldownUntil, Date.now() + waitMs);
        this.saveState();
        if (info.status === 429) this.shareCooldown(Date.now() + waitMs, info.global);
        if (source === "clock") this.scheduleNextMinute();

        console.warn(`[${this.pluginName}] ${source} failed ${JSON.stringify({
            status: info.status,
            retryAfter: retry,
            verificationRequired: info.captchaRequired
        })}`);

        if (source === "restore") {
            if (!this.stopped && !this.settings.enabled) {
                this.scheduleRestoreRetry(Math.max(waitMs, this.getCooldownUntil() - Date.now()) + 1000);
            }
            if (!options.silent) {
                this.toast(`Could not restore your name yet. Retrying in ${this.formatDuration(waitMs)}.`, { type: "warning" });
            }
            return;
        }

        if (!this.cooldownNotified && !options.silent) {
            this.cooldownNotified = true;
            let message;
            if (info.captchaRequired) {
                message = "Discord asked for profile verification. Finish it in profile settings; paused for 1h.";
            } else if (clientRejection) {
                message = `${info.message} Paused for ${this.formatDuration(waitMs)}.`;
            } else if (info.status === 429 || budgetLimit) {
                message = `Discord paused display-name updates. Retrying in ${this.formatDuration(waitMs)}.`;
            } else {
                message = `Could not update your display name. Retrying in ${this.formatDuration(waitMs)}.`;
            }
            this.toast(message, { type: "warning" });
        }
    }

    parseResponseBody(value) {
        if (typeof value !== "string") return value ?? null;
        try {
            return JSON.parse(value);
        } catch {
            return null;
        }
    }

    asError(value) {
        if (value instanceof Error) return value;
        const info = this.normalizeError(value);
        const error = new Error(info.message);
        error.status = info.status;
        error.body = info.body;
        error.headers = info.headers;
        error.retryAfter = info.retryAfter;
        error.fieldRateLimit = info.fieldRateLimit;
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
        const retryAfter = [
            body.retry_after, body.retryAfter, error?.retryAfter, error?.retry_after,
            error?.response?.retryAfter, error?.response?.retry_after, this.readHeader(headers, "retry-after"),
            this.readHeader(headers, "x-ratelimit-reset-after")
        ].map(Number).find(value => Number.isFinite(value) && value > 0) || 0;
        let errorsText = "";
        try {
            errorsText = JSON.stringify(body.errors || {});
        } catch {
            // Ignore bodies that cannot be serialized.
        }

        return {
            status: Number.isFinite(status) ? status : 0,
            global: body.global === true || this.readHeader(headers, "x-ratelimit-global") === "true"
                || this.readHeader(headers, "x-ratelimit-scope") === "global",
            retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 0,
            fieldRateLimit: error?.fieldRateLimit === true || errorsText.includes("RATE_LIMIT"),
            captchaRequired: Boolean(body.captcha_key || body.code === 60003),
            message: body.message || error?.message || "Discord rejected the display-name update.",
            headers,
            body
        };
    }

    readHeader(headers, name) {
        if (!headers) return null;
        try {
            if (typeof headers.get === "function") return headers.get(name);
        } catch {
            // Fall back to a plain object lookup.
        }
        const lower = name.toLowerCase();
        for (const key of Object.keys(headers)) {
            if (key.toLowerCase() === lower) return headers[key];
        }
        return null;
    }

    /* -------------------------------------------------------------
     * Small UI helpers
     * ------------------------------------------------------------- */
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

    getNextUpdateMs() {
        const now = Date.now();
        return Math.max(60000 - (now % 60000) + 250, this.getCooldownUntil() - now);
    }

    getStatus() {
        if (this.restoreInFlight) return { text: "Restoring your name…", tone: "warn" };
        if (!this.settings.enabled) {
            return this.state.dirty
                ? { text: "Restore pending — retrying automatically", tone: "warn" }
                : { text: "Off — your display name is unchanged", tone: "off" };
        }
        if (this.stopped) return { text: "Paused", tone: "off" };
        if (!this.http) return { text: "Waiting for Discord…", tone: "warn" };
        if (!this.state.userId) return { text: "Waiting for your Discord user…", tone: "warn" };
        if (this.inFlight) return { text: "Updating your display name…", tone: "on" };
        if (Date.now() < this.getCooldownUntil()) {
            return {
                text: `Paused — retrying in ${this.formatDuration(this.getCooldownUntil() - Date.now())}`,
                tone: "warn"
            };
        }
        return {
            text: `Active — next update in ${this.formatDuration(this.getNextUpdateMs())}`,
            tone: "on"
        };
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
    getSettingsPanel() {
        const panel = document.createElement("div");
        panel.className = "nct-panel";
        panel.innerHTML = `
            <style>
                .nct-panel {
                    box-sizing: border-box;
                    width: 100%;
                    max-width: 620px;
                    color: var(--text-normal, #dbdee1);
                    font-family: var(--font-primary, "gg sans", "Helvetica Neue", sans-serif);
                    font-size: 14px;
                    line-height: 1.45;
                    padding: 16px;
                }
                .nct-card {
                    background: var(--background-secondary, #2b2d31);
                    border: 1px solid var(--background-modifier-accent, #3f4147);
                    border-radius: 10px;
                }
                .nct-hero {
                    text-align: center;
                    padding: 26px 20px 22px;
                    margin-bottom: 12px;
                    background: linear-gradient(180deg, var(--background-secondary-alt, #313338), var(--background-secondary, #2b2d31));
                }
                .nct-kicker {
                    color: var(--text-muted, #949ba4);
                    font-size: 11px;
                    font-weight: 700;
                    letter-spacing: .08em;
                    text-transform: uppercase;
                    margin-bottom: 8px;
                }
                .nct-preview {
                    color: var(--header-primary, #f2f3f5);
                    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
                    font-size: clamp(22px, 5vw, 30px);
                    font-weight: 700;
                    line-height: 1.2;
                    letter-spacing: .02em;
                    font-variant-numeric: tabular-nums;
                    transition: opacity .15s ease;
                }
                .nct-preview-off { opacity: .45; }
                .nct-sub {
                    color: var(--text-muted, #949ba4);
                    font-size: 12px;
                    margin-top: 8px;
                }
                .nct-body { padding: 14px 16px 12px; }
                .nct-row {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 20px;
                }
                .nct-copy { min-width: 0; }
                .nct-title {
                    color: var(--header-primary, #f2f3f5);
                    font-size: 15px;
                    font-weight: 600;
                }
                .nct-desc {
                    color: var(--text-muted, #949ba4);
                    font-size: 12px;
                    line-height: 1.45;
                    margin-top: 3px;
                }
                .nct-switch {
                    position: relative;
                    display: inline-flex;
                    width: 42px;
                    height: 24px;
                    flex: 0 0 auto;
                    cursor: pointer;
                }
                .nct-switch input {
                    position: absolute;
                    opacity: 0;
                    width: 0;
                    height: 0;
                }
                .nct-switch-track {
                    position: absolute;
                    inset: 0;
                    background: var(--interactive-muted, #4e5058);
                    border-radius: 999px;
                    transition: background .15s ease;
                }
                .nct-switch-track::after {
                    content: "";
                    position: absolute;
                    top: 3px;
                    left: 3px;
                    width: 18px;
                    height: 18px;
                    border-radius: 50%;
                    background: #fff;
                    box-shadow: 0 1px 3px rgba(0, 0, 0, .3);
                    transition: transform .15s ease;
                }
                .nct-switch input:checked + .nct-switch-track { background: var(--brand-500, #5865f2); }
                .nct-switch input:checked + .nct-switch-track::after { transform: translateX(18px); }
                .nct-switch input:focus-visible + .nct-switch-track {
                    outline: 2px solid var(--brand-500, #5865f2);
                    outline-offset: 2px;
                }
                .nct-status {
                    display: flex;
                    align-items: center;
                    gap: 7px;
                    min-height: 18px;
                    margin-top: 13px;
                    color: var(--text-muted, #949ba4);
                    font-size: 12px;
                }
                .nct-dot {
                    width: 7px;
                    height: 7px;
                    border-radius: 50%;
                    background: var(--text-muted, #80848e);
                    flex: 0 0 auto;
                }
                .nct-dot-on { background: #23a55a; box-shadow: 0 0 0 3px rgba(35, 165, 90, .12); }
                .nct-dot-warn { background: #f0b232; box-shadow: 0 0 0 3px rgba(240, 178, 50, .12); }
                .nct-dot-off { background: var(--text-muted, #80848e); }
                .nct-last {
                    color: var(--text-muted, #949ba4);
                    font-size: 11px;
                    margin-top: 5px;
                    padding-left: 14px;
                }
                .nct-foot {
                    color: var(--text-muted, #949ba4);
                    font-size: 12px;
                    line-height: 1.5;
                    padding: 12px 2px 0;
                }
            </style>

            <div class="nct-card nct-hero">
                <div class="nct-kicker">Date in display name</div>
                <div class="nct-preview"></div>
                <div class="nct-sub">Updates automatically every minute</div>
            </div>

            <div class="nct-card nct-body">
                <div class="nct-row">
                    <div class="nct-copy">
                        <div class="nct-title">Show date in your name</div>
                        <div class="nct-desc">Changes your real Discord display name. Turn it off to restore your saved name.</div>
                    </div>
                    <label class="nct-switch" aria-label="Show the date in your Discord display name">
                        <input type="checkbox" id="nct-enabled">
                        <span class="nct-switch-track"></span>
                    </label>
                </div>
                <form class="nct-timezone" style="margin-top:14px;">
                    <label for="nct-zone">Time zone</label>
                    <div style="display:flex; gap:8px; margin-top:4px;">
                        <input type="text" id="nct-zone" placeholder="Use computer time zone" style="flex:1; min-width:0; padding:6px 8px; color:inherit; background:var(--background-primary, #202225); border:1px solid var(--background-modifier-accent, #3f4147); border-radius:4px;">
                        <button type="submit" style="padding:6px 12px; border-radius:4px; background:var(--brand-500, #5865f2); color:white;">Apply</button>
                    </div>
                    <div class="nct-desc">Enter a time zone like America/Los_Angeles or leave it blank to follow your computer.</div>
                </form>
                <div class="nct-status">
                    <span class="nct-dot"></span>
                    <span class="nct-status-text"></span>
                </div>
                <div class="nct-last"></div>
            </div>

            <div class="nct-foot">
                Discord can pause profile changes when its rate limit is reached. The plugin waits and retries automatically.
            </div>
        `;

        const enabledInput = panel.querySelector("#nct-enabled");
        const preview = panel.querySelector(".nct-preview");
        const statusText = panel.querySelector(".nct-status-text");
        const statusDot = panel.querySelector(".nct-dot");
        const lastUpdate = panel.querySelector(".nct-last");
        const zoneInput = panel.querySelector("#nct-zone");
        zoneInput.value = this.settings.timeZone;

        const render = () => {
            const status = this.getStatus();
            const lastApplied = this.state.lastAppliedName;
            const hasUpdate = typeof lastApplied === "string" && lastApplied !== this.state.originalName;
            enabledInput.checked = this.settings.enabled;
            preview.textContent = this.formatDateName();
            preview.classList.toggle("nct-preview-off", !this.settings.enabled);
            statusText.textContent = status.text;
            statusDot.className = `nct-dot nct-dot-${status.tone}`;
            lastUpdate.textContent = hasUpdate ? `Last update: ${lastApplied}` : "";
            lastUpdate.hidden = !this.settings.enabled || !hasUpdate;
        };

        enabledInput.addEventListener("change", () => {
            const enabled = enabledInput.checked;
            this.settings.enabled = enabled;
            this.saveSettings();

            if (enabled) {
                void this.enableClock();
            } else {
                this.clearClockTimer();
                void this.restoreName();
            }
            render();
        });

        zoneInput.addEventListener("input", () => zoneInput.setCustomValidity(""));
        panel.querySelector(".nct-timezone").addEventListener("submit", event => {
            event.preventDefault();
            const timeZone = this.resolveTimeZone(zoneInput.value);
            if (timeZone === null) {
                zoneInput.setCustomValidity("Enter a valid time zone such as America/Toronto.");
                zoneInput.reportValidity();
                return;
            }
            zoneInput.value = timeZone;
            this.settings.timeZone = timeZone;
            this.saveSettings();
            this.startClock();
            render();
        });

        render();
        const timer = setInterval(() => {
            if (!panel.isConnected) {
                clearInterval(timer);
                return;
            }
            render();
        }, 1000);

        return panel;
    }
};
