/**
 * @name StatusThemeSwitcher
 * @author vw
 * @description Switch your display name, avatar, avatar decoration, nameplate, and status with saved presence profiles.
 * @version 1.13.7
 */

const PROFILE_FIELD_DEFINITIONS = [
    { key: "displayName", setting: "syncDisplayName", label: "Display name" },
    { key: "avatar", setting: "syncAvatar", label: "Profile picture" },
    { key: "avatarDecoration", setting: "syncAvatarDecoration", label: "Avatar decoration" },
    { key: "nameplate", setting: "syncNameplate", label: "Nameplate" },
    { key: "statusText", setting: "syncStatusMessage", label: "Status message" }
];

module.exports = class StatusThemeSwitcher {
    constructor() {
        this.pluginName = "StatusThemeSwitcher";
        this.pluginVersion = "1.13.7";
        this.statusGuardUnpatch = null;
        this.statusGuardSource = null;
        this.closeGuardUnpatch = null;
        this.scheduledStatus = null;
        this.pendingStatusRequest = null;
        this.pendingStatusOnly = null;
        this.cooldownDialog = null;
        this.cooldownDialogTimer = null;
        this.cooldownDialogOpenTimer = null;
        this.cooldownDialogTarget = null;
        this.syncWakeTimer = null;
        this.syncRunToken = 0;
        this.debugEntries = [];
        this.debugLogView = null;
        this.syncSequence = 0;
        this.httpModule = null;
        this.modules = null;
        this.stopped = false;
        this.closingApp = false;
        this.closePromise = null;
        this.recentReloadTs = 0;
        this.boundBeforeUnload = null;
        this.boundReloadKeydown = null;
        this.syncGeneration = 0;
        this.pendingAutoSync = null;
        this.pendingSettingsRetry = null;
        this.desiredStatus = null;
        this.RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // Discord allows 2 avatar changes per 10 minutes
        this.PROFILE_CHANGE_LIMIT = 2;
        this.MAX_WAKE_DELAY_MS = 60 * 60 * 1000;

        this.syncInProgress = false;
        this.activeSyncStatus = null;
        this.statusOnlyInProgress = false;
        this.serverCooldownUntil = 0;
        this.sharedProfileCooldownUntil = 0;
        this.globalCooldownUntil = 0;
        this.estimatedCooldownMs = 0;
        this.seenRateLimitErrors = new WeakSet();
        this.settingsCooldownUntil = 0;
        this.serverCooldownEstimated = false;
        this.lastAppliedAvatar = null;
        this.lastHandledStatus = null;
        this.lastProfileStatus = null;
        this.lastObservedStatus = null;
        this.statusEchoGuard = null;
        this.internalStatusUpdaters = new WeakSet();
        this.heartbeatInterval = null;

        // Custom AFK Activity tracking
        this.lastActivityTs = Date.now();
        this.isAfkTriggered = false;
        this.boundActivityHandler = null;

        // Sync HUD & Timer tracking
        this.hudElement = null;
        this.hudCountdownInterval = null;
        this.hudTargetStatus = null;
        this.hudRemainingSeconds = 0;
        this.hudIsRateLimited = false;
        this.hudIsMinimized = false;
        this.hudDismissedStatus = null;
        this.hudMessageTimer = null;
        this.hudStylesElement = null;
        this.activeEditorElement = null;
        this.avatarUploads = new Map();
        this.ownedCollectibles = null;
        this.ownedCollectiblesPromise = null;

        this.defaultSettings = {
            debugLogging: false,
            manualSyncMode: false,
            automaticSyncMigration: 1,
            strictProfileMatching: true,
            invisibleOnClose: true,
            showSyncHUD: true,
            syncAvatar: true,
            syncDisplayName: true,
            syncAvatarDecoration: true,
            syncNameplate: true,
            syncStatusMessage: true,
            customAfkMinutes: 10, // Matches Discord's usual auto-idle timing
            hudPosition: null, // { left: '...', top: '...' }
            profiles: {
                online: {
                    displayName: "",
                    statusText: "Available",
                    avatar: null,
                    fields: { displayName: true, avatar: true, avatarDecoration: true, nameplate: true, statusText: true }
                },
                idle: {
                    displayName: "",
                    statusText: "Away",
                    avatar: null,
                    fields: { displayName: true, avatar: true, avatarDecoration: true, nameplate: true, statusText: true }
                },
                dnd: {
                    displayName: "",
                    statusText: "Busy",
                    avatar: null,
                    fields: { displayName: true, avatar: true, avatarDecoration: true, nameplate: true, statusText: true }
                },
                invisible: {
                    displayName: "",
                    statusText: "",
                    avatar: null,
                    fields: { displayName: true, avatar: true, avatarDecoration: true, nameplate: true, statusText: true }
                }
            }
        };

        this.settings = structuredClone(this.defaultSettings);
        this.avatarHistory = [];
    }

    start() {
        this.stopped = false;
        this.closingApp = false;
        this.closePromise = null;
        this.recentReloadTs = 0;
        this.syncGeneration++;
        this.syncRunToken++;
        this.syncInProgress = false;
        this.statusOnlyInProgress = false;
        this.activeSyncStatus = null;
        this.pendingStatusRequest = null;
        this.scheduledStatus = null;
        this.statusEchoGuard = null;
        this.lastHandledStatus = null;
        this.lastProfileStatus = null;
        this.pendingAutoSync = null;
        this.pendingSettingsRetry = null;
        this.pendingStatusOnly = null;
        this.desiredStatus = null;
        this.lastActivityTs = Date.now();
        this.isAfkTriggered = false;
        this.httpModule = null;
        this.modules = null;
        this.clearSyncWakeTimer();
        this.loadSettings();
        try {
            const appliedAvatar = BdApi.Data.load(this.pluginName, "lastAppliedAvatar");
            if (appliedAvatar && appliedAvatar.userId && appliedAvatar.hash) {
                this.lastAppliedAvatar = appliedAvatar;
            }
        } catch {
            this.lastAppliedAvatar = null;
        }
        this.debugLog("Plugin started");
        this.restoreProfileCooldown();
        this.logModuleAvailability();
        this.bindEvents();
        this.installStatusGuard(true);
        this.installCloseGuard();
        this.bindActivityListeners();
        if (this.lastObservedStatus) {
            this.onDetectedStatusEvent(this.lastObservedStatus, "Startup", { force: true });
        }
        console.log(`[${this.pluginName}] Started.`);
    }

    stop() {
        this.stopped = true;
        this.closingApp = false;
        this.closePromise = null;
        this.syncGeneration++;
        this.syncRunToken++;
        this.syncInProgress = false;
        this.activeSyncStatus = null;
        this.pendingAutoSync = null;
        this.pendingSettingsRetry = null;
        this.scheduledStatus = null;
        this.pendingStatusRequest = null;
        this.pendingStatusOnly = null;
        this.statusOnlyInProgress = false;
        this.statusEchoGuard = null;
        this.clearSyncWakeTimer();
        this.closeCooldownDialog();
        try {
            this.statusGuardUnpatch?.();
        } catch (error) {
            this.debugLog("Status guard cleanup failed", this.getErrorDiagnostics(error));
        }
        this.statusGuardUnpatch = null;
        this.statusGuardSource = null;
        this.uninstallCloseGuard();
        this.debugLog("Plugin stopped");
        this.debugLogView = null;
        this.unbindEvents();
        this.unbindActivityListeners();
        this.hideSyncHUD();
        if (this.heartbeatInterval) {
            clearInterval(this.heartbeatInterval);
            this.heartbeatInterval = null;
        }
        if (this.hudMessageTimer) {
            clearTimeout(this.hudMessageTimer);
            this.hudMessageTimer = null;
        }
        this.hudStylesElement?.remove();
        this.hudStylesElement = null;
        this.activeEditorElement?.remove();
        this.activeEditorElement = null;
        this.avatarUploads.clear();
        this.ownedCollectibles = null;
        this.ownedCollectiblesPromise = null;
        this.httpModule = null;
        this.modules = null;
        console.log(`[${this.pluginName}] Stopped.`);
    }

    /* -------------------------------------------------------------
     * Robust BetterDiscord UI Helpers (Compatible with BD 1.6+)
     * ------------------------------------------------------------- */
    toast(content, options = {}) {
        if (typeof BdApi?.UI?.showToast === "function") {
            BdApi.UI.showToast(content, options);
        } else if (typeof BdApi?.showToast === "function") {
            BdApi.showToast(content, options);
        } else {
            console.log(`[${this.pluginName}] Toast: ${content}`);
        }
    }

    alert(title, content) {
        if (typeof BdApi?.UI?.alert === "function") {
            BdApi.UI.alert(title, content);
        } else if (typeof BdApi?.alert === "function") {
            BdApi.alert(title, content);
        } else {
            alert(`${title}\n\n${content}`);
        }
    }

    /* Session-only diagnostics. Pass summaries here, never requests or user objects. */
    debugLog(event, details = {}) {
        if (!this.settings.debugLogging) return;
        const line = `${new Date().toISOString()} ${event} ${JSON.stringify(details)}`;
        this.debugEntries.push(line);
        if (this.debugEntries.length > 200) this.debugEntries.shift();
        console.info(`[${this.pluginName}] ${line}`);
        if (this.debugLogView?.isConnected) this.debugLogView.value = this.getDebugLog();
    }

    getDebugLog() {
        return `${this.pluginName} v${this.pluginVersion}\nDebug logging: ${this.settings.debugLogging ? "on" : "off"}\n\n`
            + (this.debugEntries.join("\n") || "No logs yet. Enable debug logging, then change your status.");
    }

    logModuleAvailability() {
        if (!this.settings.debugLogging) return;
        try {
            const modules = this.getModules();
            this.debugLog("Discord modules", {
                HTTP: typeof modules.HTTP?.patch === "function",
                apiHandler: !!this.httpModule,
                statusGuard: !!this.statusGuardUnpatch,
                Dispatcher: typeof modules.Dispatcher?.dispatch === "function",
                UserStore: !!modules.UserStore,
                PresenceStore: !!modules.PresenceStore,
                currentUser: !!modules.UserStore?.getCurrentUser()
            });
        } catch (error) {
            this.debugLog("Module lookup failed", this.getErrorDiagnostics(error));
        }
    }

    getErrorDiagnostics(error) {
        const { body, retryAfter } = this.getRateLimit(error);
        const number = value => typeof value === "number" && Number.isFinite(value) ? value : null;
        const fields = {};
        // Only retain known field names and machine codes; error prose can echo input.
        for (const field of ["global_name", "avatar", "avatar_decoration_sku_id", "nameplate_sku_id", "status", "custom_status"]) {
            const node = body.errors?.[field];
            if (!node) continue;
            const errors = [...(Array.isArray(node._errors) ? node._errors : []),
                ...(Array.isArray(node.text?._errors) ? node.text._errors : [])];
            fields[field] = errors.map(item => typeof item?.code === "string"
                && /^[A-Z][A-Z0-9_]{0,79}$/.test(item.code) ? item.code : "UNSPECIFIED");
        }
        return {
            httpStatus: number(error?.status ?? error?.response?.status),
            discordCode: number(body.code),
            retryAfterSeconds: retryAfter || null,
            verificationRequired: !!body.captcha_key || body.code === 60003,
            errorType: ["Error", "TypeError", "ReferenceError", "SyntaxError", "AbortError"].includes(error?.name) ? error.name : null,
            fields
        };
    }

    async copyDebugLog() {
        const text = this.getDebugLog();
        try {
            try {
                await navigator.clipboard.writeText(text);
            } catch {
                require("electron").clipboard.writeText(text);
            }
            this.toast("Logs copied", { type: "success" });
        } catch {
            this.toast("Could not copy. Select the log text and copy it manually.", { type: "error" });
        }
    }

    /* -------------------------------------------------------------
     * Settings and State Persistence
     * ------------------------------------------------------------- */
    loadSettings() {
        const saved = BdApi.Data.load(this.pluginName, "settings");
        this.settings = Object.assign({}, this.defaultSettings, saved || {});
        // One-time migration to the requested automatic behavior; later choices persist.
        if (!saved?.automaticSyncMigration) this.settings.manualSyncMode = false;
        this.settings.profiles = Object.assign({}, this.defaultSettings.profiles, this.settings.profiles || {});
        for (const k of ["online", "idle", "dnd", "invisible"]) {
            this.settings.profiles[k] = Object.assign({}, this.defaultSettings.profiles[k], this.settings.profiles[k] || {});
        }
        const history = BdApi.Data.load(this.pluginName, "avatarHistory");
        if (Array.isArray(history)) {
            const now = Date.now();
            this.avatarHistory = history.filter(ts => (now - ts) < this.RATE_LIMIT_WINDOW_MS);
        }
        if (!saved?.automaticSyncMigration) this.saveSettings();
    }

    saveSettings() {
        BdApi.Data.save(this.pluginName, "settings", this.settings);
    }

    restoreProfileCooldown() {
        this.serverCooldownUntil = 0;
        this.sharedProfileCooldownUntil = 0;
        this.globalCooldownUntil = 0;
        this.settingsCooldownUntil = 0;
        this.serverCooldownEstimated = false;
        this.estimatedCooldownMs = 0;
        try {
            const { UserStore } = this.getModules();
            const user = UserStore?.getCurrentUser();
            const saved = BdApi.Data.load(this.pluginName, "profileCooldown");
            if (user && saved?.userId === user.id) {
                const active = value => Number.isFinite(value) && value > Date.now() ? value : 0;
                this.serverCooldownUntil = active(saved.until);
                this.sharedProfileCooldownUntil = active(saved.sharedUntil);
                this.globalCooldownUntil = active(saved.globalUntil);
                this.settingsCooldownUntil = Math.max(active(saved.settingsUntil), this.globalCooldownUntil);
                this.serverCooldownEstimated = saved.estimated === true;
                this.estimatedCooldownMs = Number.isFinite(saved.estimatedMs) ? saved.estimatedMs : 0;
                if (this.serverCooldownUntil || this.settingsCooldownUntil) {
                    this.debugLog("Discord cooldowns restored", { seconds: this.getProfileCooldownSeconds() });
                }
            }
        } catch (error) {
            this.debugLog("Profile cooldown restore failed", this.getErrorDiagnostics(error));
        }
    }

    saveProfileCooldown() {
        try {
            const user = this.getModules().UserStore?.getCurrentUser();
            if (user) BdApi.Data.save(this.pluginName, "profileCooldown", {
                userId: user.id, until: this.serverCooldownUntil, estimated: this.serverCooldownEstimated,
                estimatedMs: this.estimatedCooldownMs, settingsUntil: this.settingsCooldownUntil,
                globalUntil: this.globalCooldownUntil, sharedUntil: this.sharedProfileCooldownUntil
            });
        } catch (error) {
            this.debugLog("Profile cooldown save failed", this.getErrorDiagnostics(error));
        }
    }

    recordAvatarChange() {
        const now = Date.now();
        this.avatarHistory.push(now);
        this.avatarHistory = this.avatarHistory.filter(ts => (now - ts) < this.RATE_LIMIT_WINDOW_MS);
        BdApi.Data.save(this.pluginName, "avatarHistory", this.avatarHistory);
    }

    // Use recent avatar writes to estimate the wait when Discord omits a deadline.
    estimateProfileCooldownMs() {
        const now = Date.now();
        const window = this.RATE_LIMIT_WINDOW_MS;
        const limit = this.PROFILE_CHANGE_LIMIT;
        const recent = this.avatarHistory.filter(ts => now - ts < window).sort((a, b) => a - b);
        const anchor = recent.length >= limit ? recent[recent.length - limit] : recent[0];
        if (anchor === undefined) return 60 * 1000;
        return Math.min(window, Math.max(60 * 1000, anchor + window - now));
    }

    clearSyncWakeTimer() {
        if (this.syncWakeTimer) clearTimeout(this.syncWakeTimer);
        this.syncWakeTimer = null;
    }

    /**
     * Discord's profile cooldown is the only thing that needs a long sleep.
     * Keep one timer for the next queued action instead of polling every
     * queue from several places. The heartbeat remains a safety net.
     */
    scheduleSyncWake() {
        this.clearSyncWakeTimer();
        if (this.stopped || this.closingApp) return;
        const now = Date.now();
        const candidates = [];
        const add = at => {
            if (Number.isFinite(at) && at > 0) candidates.push(at);
        };
        add(this.pendingAutoSync?.dueAt);
        if (this.pendingSettingsRetry) add(Math.max(this.pendingSettingsRetry.dueAt, this.settingsCooldownDeadline()));
        add(this.scheduledStatus?.dueAt);
        add(this.pendingStatusRequest?.nextAttemptAt);
        if (!candidates.length) return;
        const dueAt = Math.min(...candidates);
        // A queue that is already due can be blocked by an in-flight sync.
        // Wake again shortly instead of spinning a zero-delay timer.
        const delay = dueAt <= now ? 250 : Math.min(this.MAX_WAKE_DELAY_MS, dueAt - now);
        this.syncWakeTimer = setTimeout(() => {
            this.syncWakeTimer = null;
            if (this.stopped) return;
            try {
                this.drainSyncQueues();
            } catch (error) {
                this.debugLog("Wake timer failed", this.getErrorDiagnostics(error));
            }
            this.scheduleSyncWake();
        }, delay);
        // Node's test runner should not stay alive for a ten-minute Discord
        // cooldown. Browsers do not have unref, so this is a no-op there.
        this.syncWakeTimer?.unref?.();
    }

    drainSyncQueues() {
        if (this.stopped || this.closingApp) return;
        this.drainStatusOnly();
        this.drainStatusRequest();
        this.drainScheduledStatus();
        this.drainAutoSync();
        this.drainSettingsRetry();
    }

    clockCooldown() {
        try {
            const saved = BdApi.Data.load("NameChangeTime", "profileCooldown");
            if (saved?.userId && saved.userId === this.getModules().UserStore?.getCurrentUser()?.id) return saved;
        } catch { /* The name clock is optional. */ }
        return null;
    }

    globalCooldownDeadline(clock = this.clockCooldown()) {
        return Math.max(this.globalCooldownUntil, Number.isFinite(clock?.globalUntil) ? clock.globalUntil : 0);
    }

    profileCooldownDeadline(status = null) {
        const clock = this.clockCooldown();
        const global = this.globalCooldownDeadline(clock);
        if (status && !this.profileHasWrites(status)) return global;
        return Math.max(global, this.serverCooldownUntil, Number.isFinite(clock?.sharedUntil) ? clock.sharedUntil : 0);
    }

    settingsCooldownDeadline() {
        return Math.max(this.settingsCooldownUntil, this.globalCooldownDeadline());
    }

    getProfileCooldownSeconds(status = null) {
        return Math.max(0, Math.ceil((this.profileCooldownDeadline(status) - Date.now()) / 1000));
    }

    shouldStrictlyHoldProfile(status) {
        return this.settings.strictProfileMatching !== false
            && !this.settings.manualSyncMode
            && this.getProfileCooldownSeconds(status) > 0;
    }

    statusIsFullyHandled(status) {
        if (this.lastHandledStatus !== status) return false;
        if (!this.profileSyncEnabled() || !this.profileHasWrites(status)) return true;
        return this.lastProfileStatus === status;
    }

    pendingStatusTarget() {
        return this.pendingStatusRequest?.status
            || this.pendingStatusOnly?.status
            || this.pendingAutoSync?.status
            || this.scheduledStatus?.status
            || null;
    }

    /* -------------------------------------------------------------
     * Discord Modules Access
     * ------------------------------------------------------------- */
    getModules() {
        // Resolving these scans every Webpack module, so cache the result.
        // Callers include presence handlers that fire many times per second.
        if (this.modules?.Dispatcher && this.modules?.UserStore && this.modules?.PresenceStore && this.modules?.HTTP) {
            return this.modules;
        }
        // Discord also places these objects in named/mangled exports.
        // https://docs.betterdiscord.app/api/WebpackOptions#searchexports
        const find = (...keys) => BdApi.Webpack.getByKeys(...keys, { searchExports: true });
        const Dispatcher = find("subscribe", "dispatch");
        const UserStore = BdApi.Webpack.getStore("UserStore") || find("getCurrentUser", "getUser");
        const PresenceStore = BdApi.Webpack.getStore("PresenceStore") || find("getStatus", "getState");
        const HTTP = this.getDiscordHTTP();
        this.modules = { Dispatcher, UserStore, PresenceStore, HTTP };
        this.debugLog("Discord modules resolved", {
            Dispatcher: !!Dispatcher, UserStore: !!UserStore, PresenceStore: !!PresenceStore, HTTP: !!HTTP
        });
        return this.modules;
    }

    getDiscordHTTP() {
        if (this.httpModule) return this.httpModule;
        const webpack = BdApi.Webpack;
        const isHTTP = value => value && ["get", "post", "patch", "del", "put"].every(key => typeof value[key] === "function");
        // The generic HTTP transport has these methods too, but does not add the
        // Discord API base URL/authentication. Find the API module first.
        // https://github.com/replugged-org/replugged/blob/main/src/renderer/modules/common/api.ts
        const api = webpack.getBySource?.("rateLimitExpirationHandler", { defaultExport: false })
            || webpack.getByKeys("getAPIBaseURL", "HTTP", { searchExports: true });
        const candidates = api ? [api, ...Object.values(api)] : [];
        this.httpModule = candidates.find(isHTTP) || null;
        return this.httpModule;
    }

    getUserSettingsModule() {
        try {
            return BdApi.Webpack.getModule(value =>
                value?.ProtoClass?.typeName?.endsWith(".PreloadedUserSettings")
                && typeof value.updateAsync === "function" && typeof value.getCurrentValue === "function",
            { searchExports: true }) || null;
        } catch {
            return null;
        }
    }

    installStatusGuard(warn = false) {
        if (this.statusGuardUnpatch || this.stopped) return;
        // This is the action used by Discord's local status setting, before it
        // changes the store or sends settings to the server.
        const settings = this.getUserSettingsModule();
        if (settings && settings !== this.statusGuardSource && BdApi.Patcher?.instead) {
            this.statusGuardSource = settings;
            try {
                this.statusGuardUnpatch = BdApi.Patcher.instead(this.pluginName, settings, "updateAsync",
                    (context, args, original) => this.guardStatusUpdate(settings, context, args, original));
            } catch (error) {
                this.debugLog("Status guard patch failed", this.getErrorDiagnostics(error));
            }
        }
        if (this.statusGuardUnpatch) this.debugLog("Status guard installed");
        else if (warn) {
            this.debugLog("Status guard unavailable");
            this.toast("Status protection unavailable. Profile cooldowns still apply; copy debug logs if this persists.", { type: "error" });
        }
    }

    installCloseGuard() {
        if (this.stopped) return;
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
            this.boundBeforeUnload = event => {
                if (event?.defaultPrevented || this.stopped || !this.settings.invisibleOnClose || this.closingApp) return;
                if (Date.now() - this.recentReloadTs < 1500) return;
                this.closingApp = true;
                void this.applyInvisibleOnClose({ fireAndForget: true }).catch(error => {
                    this.closingApp = false;
                    this.debugLog("Invisible on unload failed", this.getErrorDiagnostics(error));
                });
            };
            window.addEventListener("beforeunload", this.boundBeforeUnload);
        }

        const nativeWindow = typeof DiscordNative === "undefined" ? null : DiscordNative?.window;
        if (this.closeGuardUnpatch || typeof nativeWindow?.close !== "function" || !BdApi.Patcher?.instead) return;
        // Electron's context bridge can expose a read-only window object.
        // BetterDiscord's patcher replaces the method by assignment.
        if (!Object.getOwnPropertyDescriptor(nativeWindow, "close")?.writable) {
            this.debugLog("Close guard using beforeunload", { reason: "native close is read-only" });
            return;
        }
        try {
            this.closeGuardUnpatch = BdApi.Patcher.instead(this.pluginName, nativeWindow, "close",
                (context, args, original) => this.handleWindowClose(context, args, original));
            if (this.closeGuardUnpatch) this.debugLog("Close guard installed");
            else this.debugLog("Close guard using beforeunload", { reason: "patch unavailable" });
        } catch (error) {
            this.debugLog("Close guard using beforeunload", this.getErrorDiagnostics(error));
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
        if (this.stopped || !this.settings.invisibleOnClose) return closeNow();
        if (this.closingApp) return this.closePromise || undefined;
        if (!this.needsInvisibleOnClose()) return closeNow();

        this.closingApp = true;
        const closeAttempt = Promise.resolve()
            .then(() => this.applyInvisibleOnClose({ timeoutMs: 2500 }))
            .catch(error => {
                this.debugLog("Invisible on close failed", this.getErrorDiagnostics(error));
            })
            .then(() => closeNow())
            .finally(() => {
                this.closingApp = false;
                if (this.closePromise === closeAttempt) this.closePromise = null;
            });
        this.closePromise = closeAttempt;
        return closeAttempt;
    }

    needsInvisibleOnClose() {
        const currentStatus = this.getCurrentStatus();
        const needsStatus = currentStatus !== "invisible";
        const needsProfile = this.profileSyncEnabled()
            && this.profileHasWrites("invisible")
            && this.getSyncCooldownSeconds("invisible") === 0
            && this.lastHandledStatus !== "invisible";
        const needsStatusText = this.syncFieldEnabled("invisible", "statusText")
            && this.lastHandledStatus !== "invisible";
        return needsStatus || needsProfile || needsStatusText;
    }

    async applyInvisibleOnClose({ timeoutMs = 2500, fireAndForget = false } = {}) {
        if (!this.settings.invisibleOnClose || !this.needsInvisibleOnClose()) return;

        // Supersede any in-flight syncs, timers, or open dialogs cleanly.
        this.syncGeneration++;
        this.pendingAutoSync = null;
        this.pendingSettingsRetry = null;
        this.pendingStatusRequest = null;
        this.pendingStatusOnly = null;
        this.statusOnlyInProgress = false;
        this.cancelScheduledStatus();
        this.clearSyncWakeTimer();
        this.closeCooldownDialog();
        this.hideSyncHUD();
        this.desiredStatus = "invisible";

        const { HTTP, UserStore, Dispatcher } = this.getModules();
        const currentUser = UserStore?.getCurrentUser();
        const profile = this.settings.profiles?.invisible;
        const tasks = [];
        const requestTimeout = Math.max(500, timeoutMs - 200);
        const sync = ++this.syncSequence;
        const settingsBody = { status: "invisible" };
        if (this.syncFieldEnabled("invisible", "statusText") && profile) {
            settingsBody.custom_status = this.buildCustomStatusPayload(profile);
        }

        const writeNativeStatus = async () => {
            if (this.globalCooldownDeadline() > Date.now()) return;
            try {
                const settings = this.getUserSettingsModule();
                if (settings) await this.writeNativeStatusSettings(settings, settingsBody, () => !this.stopped);
            } catch (error) {
                this.debugLog("Close native status update failed", this.getErrorDiagnostics(error));
            }
        };
        if (HTTP && this.settingsCooldownDeadline() <= Date.now()) {
            // Start the request before unload can stop Discord's deferred save.
            tasks.push(this.apiRequest(HTTP, "patch", "/users/@me/settings", settingsBody, sync, { requestTimeout })
                .then(() => {
                    this.lastObservedStatus = "invisible";
                    this.lastHandledStatus = "invisible";
                })
                .catch(error => {
                    this.rememberRateLimit(error, "status");
                    this.debugLog("Close status update failed", this.getErrorDiagnostics(error));
                    return writeNativeStatus();
                }));
        } else {
            tasks.push(writeNativeStatus());
        }

        if (profile && HTTP && currentUser && this.profileSyncEnabled()
            && this.profileHasWrites("invisible")
            && this.getSyncCooldownSeconds("invisible") === 0
            && this.lastHandledStatus !== "invisible") {
            const accountBody = this.buildAccountPatchBody(profile, currentUser, "invisible");
            if (Object.keys(accountBody).length) {
                tasks.push(
                    this.apiRequest(HTTP, "patch", "/users/@me", accountBody, sync, { requestTimeout })
                        .then(({ body: user }) => {
                            if (user.id !== currentUser.id) return;
                            if (accountBody.avatar && user.avatar) {
                                this.recordAvatarChange();
                                this.saveLastAppliedAvatar(user.id, accountBody.avatar, user.avatar);
                            }
                            this.lastProfileStatus = "invisible";
                            Dispatcher?.dispatch?.({ type: "USER_UPDATE", user });
                        })
                        .catch(error => {
                            this.rememberRateLimit(error, "profile");
                            this.debugLog("Close profile update skipped", this.getErrorDiagnostics(error));
                        })
                );
            }
        }

        if (fireAndForget) return;

        let timer = null;
        await Promise.race([
            Promise.allSettled(tasks),
            new Promise(resolve => {
                timer = setTimeout(resolve, timeoutMs);
            })
        ]);
        if (timer) clearTimeout(timer);
    }

    sameSettingValue(left, right) {
        if (Object.is(left, right)) return true;
        if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
        const keys = Object.keys(left);
        return keys.length === Object.keys(right).length
            && keys.every(key => Object.hasOwn(right, key) && this.sameSettingValue(left[key], right[key]));
    }

    async applyNativePresence(status) {
        if (this.globalCooldownDeadline() > Date.now()) return;
        try {
            const settings = this.getUserSettingsModule();
            if (!settings || this.normalizeStatus(settings.getCurrentValue()?.status?.status?.value) === status) return;
            const update = draft => {
                draft.status = { ...(draft.status || {}), value: status };
            };
            this.internalStatusUpdaters.add(update);
            await settings.updateAsync("status", update);
        } catch (error) {
            this.debugLog("Native presence update failed", this.getErrorDiagnostics(error));
        }
    }

    async writeNativeStatusSettings(settings, body, isCurrent) {
        const update = draft => {
            if (!isCurrent()) return false;
            let changed = false;
            if (body.status && draft.status?.value !== body.status) {
                draft.status = { ...draft.status, value: body.status };
                changed = true;
            }
            if (!Object.hasOwn(body, "custom_status")) return changed;

            const text = body.custom_status?.text;
            const current = draft.customStatus;
            if (!text) {
                if (current == null) return changed;
                delete draft.customStatus;
            } else {
                if (current?.text === text && !current.emojiName && !current.label
                    && Number(current.emojiId ?? 0) === 0 && Number(current.expiresAtMs ?? 0) === 0) return changed;
                draft.customStatus = {
                    text, emojiId: "0", emojiName: "", expiresAtMs: "0", createdAtMs: String(Date.now())
                };
            }
            return true;
        };
        this.internalStatusUpdaters.add(update);
        await settings.updateAsync("status", update, 0, error => {
            this.debugLog("Native status settings save failed", this.getErrorDiagnostics(error));
        });
    }

    async writeStatusSettings(HTTP, body, sync, isCurrent) {
        if (!isCurrent()) return null;
        const settings = Object.hasOwn(body, "custom_status") ? this.getUserSettingsModule() : null;
        if (!settings) return this.apiRequest(HTTP, "patch", "/users/@me/settings", body, sync);

        // Discord saves the whole status section. Updating its native draft keeps
        // a pending presence save from restoring the previous custom status.
        await this.writeNativeStatusSettings(settings, body, isCurrent);
        this.debugLog("Native status settings updated", { sync });
        return isCurrent() ? {} : null;
    }

    guardStatusUpdate(settings, context, args, original) {
        let calledOriginal = false;
        const callOriginal = nextArgs => {
            calledOriginal = true;
            return original.apply(context, nextArgs);
        };
        try {
            if (this.stopped || this.closingApp || args[0] !== "status" || typeof args[1] !== "function"
                || this.internalStatusUpdaters.has(args[1])) return callOriginal(args);
            const current = settings.getCurrentValue()?.status;
            if (!current || typeof current !== "object") {
                this.debugLog("Status guard skipped", { reason: "status settings unavailable" });
                return callOriginal(args);
            }
            // Run the updater once against a detached draft. Nothing reaches the
            // local store or server until the profile request has succeeded.
            const draft = structuredClone(current);
            const result = args[1](draft);
            // Discord's updaters normally mutate the draft, but accept a
            // returned section too so a pure updater cannot silently no-op.
            if (result && typeof result === "object" && result !== draft) Object.assign(draft, result);
            const before = this.normalizeStatus(current.status?.value) || this.getCurrentStatus();
            const target = this.normalizeStatus(draft.status?.value);
            this.debugLog("Status action", { target, before, same: !!target && target === before });
            const changed = new Set([...Object.keys(current), ...Object.keys(draft)]);
            const updates = [...changed].filter(key => !this.sameSettingValue(current[key], draft[key]));
            // Discord also runs unrelated preferences through the status section.
            const statusAction = updates.includes("status") || updates.length === 0;
            if (statusAction && target) {
                if (target !== this.statusEchoGuard?.status) this.statusEchoGuard = null;
                if (this.isAfkTriggered) {
                    this.isAfkTriggered = false;
                    this.debugLog("Manual status selected; AFK auto-return cancelled", { status: target });
                }
            }
            const nextArgs = [...args];
            nextArgs[1] = section => {
                for (const key of updates) {
                    if (Object.hasOwn(draft, key)) section[key] = draft[key];
                    else delete section[key];
                }
                return result;
            };
            if (!target || target === before) {
                const pendingTarget = this.pendingStatusTarget() || this.desiredStatus;
                if (statusAction && target && pendingTarget && pendingTarget !== target) {
                    // Clicking back to the status that is currently visible is
                    // the newest intent. It cancels a held target instead of
                    // writing the unchanged status again.
                    this.cancelScheduledStatus();
                    this.pendingStatusRequest = null;
                    this.pendingAutoSync = null;
                    this.pendingStatusOnly = null;
                    this.desiredStatus = target;
                    this.statusEchoGuard = null;
                    this.closeCooldownDialog();
                    if (this.syncInProgress || this.statusOnlyInProgress || !this.statusIsFullyHandled(target)) {
                        this.onDetectedStatusEvent(target, "Status retained", {
                            force: true, changePresence: this.syncInProgress || this.statusOnlyInProgress
                        });
                    }
                    this.scheduleSyncWake();
                    this.debugLog("Held status change cancelled", {
                        status: target, cancelled: pendingTarget
                    });
                    return Promise.resolve();
                }
                return callOriginal(nextArgs);
            }
            const desiredRequest = existing => {
                const request = existing?.status === target ? existing : {
                    status: target,
                    attempts: 0,
                    inFlight: false,
                    presenceApplied: false
                };
                request.status = target;
                request.fromStatus = before;
                request.nextAttemptAt = 0;
                request.applyPresence = async () => {
                    const applied = await callOriginal(nextArgs);
                    if (request === this.pendingStatusRequest || this.pendingStatusRequest === null) {
                        request.presenceApplied = true;
                    }
                    return applied;
                };
                return request;
            };
            if (target === "invisible") {
                // Invisible is a safety/current behavior bypass. Apply it
                // immediately; only the profile has to wait for a cooldown.
                this.cancelScheduledStatus();
                this.pendingStatusRequest = null;
                this.pendingAutoSync = null;
                this.pendingStatusOnly = null;
                this.desiredStatus = target;
                this.armStatusEchoGuard(target, before);
                this.debugLog("Invisible allowed immediately");
                return callOriginal(nextArgs);
            }
            const seconds = this.getProfileCooldownSeconds(target);
            if (this.scheduledStatus?.status === target) {
                // Clicking the status that is already scheduled must never
                // cancel or restart that schedule, in either mode.
                this.debugLog("Status already scheduled", {
                    status: target,
                    remainingSeconds: Math.max(0, Math.ceil((this.scheduledStatus.dueAt - Date.now()) / 1000))
                });
                this.showStatusCooldown(target);
                return Promise.resolve();
            }
            if (this.settings.manualSyncMode) {
                this.cancelScheduledStatus();
                this.pendingStatusRequest = null;
                this.pendingStatusOnly = null;
                this.pendingAutoSync = null;
                this.desiredStatus = target;
                this.armStatusEchoGuard(target, before);
                return callOriginal(nextArgs);
            }
            if (seconds > 0 && this.shouldStrictlyHoldProfile(target)) {
                // Strict automatic mode: keep the last matched status/profile
                // pair intact. The newest target is the only thing queued; no
                // status-only write and no intermediate profile writes happen.
                this.cancelScheduledStatus();
                this.pendingAutoSync = null;
                this.pendingStatusOnly = null;
                this.desiredStatus = target;
                const existing = this.pendingStatusRequest;
                const request = desiredRequest(existing);
                request.strictHold = true;
                request.nextAttemptAt = this.profileCooldownDeadline(request.status);
                request.waitingForProfile = true;
                this.pendingStatusRequest = request;
                this.debugLog("Status held for profile cooldown", {
                    status: target,
                    cooldownSeconds: seconds,
                    heldStatus: this.getCurrentStatus() || before || null
                });
                this.showStatusCooldown(target);
                this.scheduleSyncWake();
                return Promise.resolve();
            }
            if (seconds > 0) {
                // Legacy mode: presence may move ahead of the profile,
                // so apply the explicit status now and catch up afterward.
                this.cancelScheduledStatus();
                this.pendingStatusRequest = null;
                this.pendingStatusOnly = null;
                this.pendingAutoSync = null;
                this.desiredStatus = target;
                this.debugLog("Status change applied; profile on cooldown", {
                    status: target, cooldownSeconds: seconds
                });
                this.applyStatusOnly(target);
                this.showStatusCooldown(target, { statusRequested: true });
                return Promise.resolve();
            }
            // The user is applying this status now, so any future schedule for
            // it (or an older choice) is superseded.
            this.cancelScheduledStatus();
            this.pendingAutoSync = null;
            this.pendingStatusOnly = null;
            this.desiredStatus = target;
            this.closeCooldownDialog();
            const existingRequest = this.pendingStatusRequest;
            if (existingRequest) {
                this.debugLog("Status request superseded", {
                    previous: existingRequest.status, nextStatus: target
                });
            }
            const request = desiredRequest(existingRequest);
            request.strictHold = false;
            this.pendingStatusRequest = request;
            this.armStatusEchoGuard(target, before);
            this.drainStatusRequest();
            return Promise.resolve();
        } catch (error) {
            // A guard bug must never break Discord's own status update.
            if (calledOriginal) throw error;
            this.debugLog("Status guard recovered", this.getErrorDiagnostics(error));
            return callOriginal(args);
        }
    }

    drainStatusRequest() {
        if (this.stopped || this.syncInProgress || this.statusOnlyInProgress || !this.pendingStatusRequest) return;
        const request = this.pendingStatusRequest;
        if (request.inFlight) return;
        const seconds = this.getProfileCooldownSeconds(request.status);
        if (request.waitingForProfile && !seconds) request.nextAttemptAt = 0;
        if (request.nextAttemptAt && Date.now() < request.nextAttemptAt) {
            this.scheduleSyncWake();
            return;
        }
        if (seconds > 0 && (request.strictHold || this.shouldStrictlyHoldProfile(request.status))) {
            request.strictHold = true;
            request.waitingForProfile = true;
            request.nextAttemptAt = this.profileCooldownDeadline(request.status);
            this.scheduleSyncWake();
            this.debugLog("Status request still held", {
                status: request.status, cooldownSeconds: seconds
            });
            return;
        }
        request.attempts = (request.attempts || 0) + 1;
        request.inFlight = true;
        request.waitingForProfile = false;
        request.nextAttemptAt = 0;
        void this.executeFullSync(request.status, {
            userRequested: true,
            changePresence: false,
            applyPresence: request.applyPresence,
            request
        }).catch(error => {
            this.debugLog("Status request failed", this.getErrorDiagnostics(error));
        }).finally(() => {
            request.inFlight = false;
            if (this.pendingStatusRequest !== request) return;
            const fullyHandled = this.statusIsFullyHandled(request.status);
            if (request.presenceApplied || fullyHandled) {
                this.pendingStatusRequest = null;
                this.debugLog("Status request settled", {
                    status: request.status,
                    attempts: request.attempts,
                    reason: "applied"
                });
                this.drainAutoSync();
                return;
            }
            if (this.desiredStatus !== request.status) {
                this.pendingStatusRequest = null;
                this.debugLog("Status request superseded", {
                    status: request.status, desired: this.desiredStatus
                });
                this.drainAutoSync();
                return;
            }
            if (request.permanentFailure || request.attempts >= 3) {
                this.pendingStatusRequest = null;
                this.debugLog("Status request settled", {
                    status: request.status,
                    attempts: request.attempts,
                    reason: request.permanentFailure ? "permanent-error" : "retry-exhausted"
                });
                // Put the intent back in line with what is actually visible so
                // a later heartbeat cannot mistake the held old status for a
                // new transition.
                this.desiredStatus = this.getCurrentStatus() || this.desiredStatus;
                this.drainAutoSync();
                return;
            }
            const seconds = this.getProfileCooldownSeconds(request.status);
            request.nextAttemptAt ||= Date.now() + Math.max(2000, (seconds || 5) * 1000);
            this.debugLog("Status request retry queued", {
                status: request.status,
                attempts: request.attempts,
                delaySeconds: Math.ceil((request.nextAttemptAt - Date.now()) / 1000)
            });
            this.scheduleSyncWake();
        });
    }

    drainStatusOnly() {
        if (this.stopped || this.syncInProgress || this.statusOnlyInProgress || !this.pendingStatusOnly) return;
        const { status, includeText, syncNative } = this.pendingStatusOnly;
        this.pendingStatusOnly = null;
        const pending = this.pendingStatusRequest;
        if (pending && pending.status !== status) {
            this.debugLog("Stale status-only dropped", { status, pending: pending.status });
            return;
        }
        this.applyStatusOnly(status, { includeText, syncNative });
    }

    cancelScheduledStatus() {
        if (this.scheduledStatus) this.debugLog("Scheduled status cancelled");
        this.scheduledStatus = null;
        this.closeCooldownDialog();
    }

    scheduleStatusChange(target) {
        if (this.stopped || !this.normalizeStatus(target)) return;
        const existing = this.scheduledStatus;
        if (existing?.status === target) {
            // A second click on the same scheduled status is a confirmation,
            // not a cancellation. Keep the original due time.
            this.closeCooldownDialog();
            this.debugLog("Status already scheduled", {
                status: target,
                remainingSeconds: Math.max(0, Math.ceil((existing.dueAt - Date.now()) / 1000))
            });
            this.drainScheduledStatus();
            return;
        }
        const seconds = this.getProfileCooldownSeconds(target);
        this.pendingAutoSync = null;
        this.pendingStatusRequest = null;
        this.pendingStatusOnly = null;
        // Presence can be briefly unknown during a gateway reconnect.
        const fromStatus = this.getCurrentStatus() || this.lastObservedStatus || null;
        this.scheduledStatus = { status: target, fromStatus, dueAt: Date.now() + seconds * 1000, waitingForProfile: !!seconds };
        this.closeCooldownDialog();
        this.debugLog("Status change scheduled", { status: target, cooldownSeconds: seconds });
        this.scheduleSyncWake();
        this.drainScheduledStatus();
    }

    drainScheduledStatus() {
        if (this.stopped || this.syncInProgress || this.statusOnlyInProgress || !this.scheduledStatus) return;
        const pending = this.scheduledStatus;
        const current = this.getCurrentStatus();
        // Cancel only when a genuinely different status replaced the queued
        // one. The queued target itself may arrive after the schedule was
        // created (the status can be applied ahead of the profile), and that
        // confirmation must not cancel its own profile catch-up.
        if (pending.fromStatus && current && current !== pending.fromStatus
            && current !== pending.status) {
            this.cancelScheduledStatus();
            return;
        }
        const seconds = this.getProfileCooldownSeconds(pending.status);
        if (seconds > 0) {
            pending.waitingForProfile = true;
            pending.dueAt = this.profileCooldownDeadline(pending.status);
            this.scheduleSyncWake();
            return;
        }
        if (!pending.waitingForProfile && Date.now() < pending.dueAt) {
            this.scheduleSyncWake();
            return;
        }
        this.scheduledStatus = null;
        this.desiredStatus = pending.status;
        this.armStatusEchoGuard(pending.status, pending.fromStatus);
        // Explicitly scheduled by the user, so this also works in manual mode.
        void this.executeFullSync(pending.status, {
            changePresence: true, scheduled: true, scheduledAttempt: pending.attempt || 0
        });
    }

    closeCooldownDialog() {
        if (this.cooldownDialogOpenTimer) clearTimeout(this.cooldownDialogOpenTimer);
        this.cooldownDialogOpenTimer = null;
        if (this.cooldownDialogTimer) clearInterval(this.cooldownDialogTimer);
        this.cooldownDialogTimer = null;
        if (this.cooldownDialog?.open) this.cooldownDialog.close();
        this.cooldownDialog?.remove();
        this.cooldownDialog = null;
        this.cooldownDialogTarget = null;
    }

    showStatusCooldown(target, { statusRequested = false } = {}) {
        if (this.stopped) return;
        if (this.cooldownDialogOpenTimer) clearTimeout(this.cooldownDialogOpenTimer);
        // Open outside Discord's settings update cycle; showing a modal from
        // inside the patched updater can interrupt its render pass.
        this.cooldownDialogOpenTimer = setTimeout(() => {
            this.cooldownDialogOpenTimer = null;
            if (this.stopped) return;
            try {
                this.openStatusCooldown(target);
                if (!this.cooldownDialog) throw new Error("Cooldown dialog did not open");
            } catch (error) {
                // A dialog failure must never silently swallow the change.
                // In strict mode the queued status/profile pair is already
                // safe; in legacy mode fall back to the explicit status-only
                // path and let the profile catch up after the cooldown.
                this.debugLog("Cooldown dialog failed", this.getErrorDiagnostics(error));
                if (statusRequested) return;
                const request = this.pendingStatusRequest;
                if (request?.status === target && (request.strictHold || this.shouldStrictlyHoldProfile(target))) {
                    request.strictHold = true;
                    this.desiredStatus = target;
                    this.scheduleSyncWake();
                    this.debugLog("Strict hold retained without dialog", { status: target });
                    return;
                }
                this.debugLog("Applying status-only fallback", { status: target });
                this.desiredStatus = target;
                void this.applyStatusOnly(target);
            }
        }, 0);
    }

    openStatusCooldown(target) {
        this.closeCooldownDialog();
        if (!document.body) throw new Error("document.body is unavailable");
        const dialog = document.createElement("dialog");
        dialog.setAttribute("aria-labelledby", "sts-cooldown-title");
        Object.assign(dialog.style, {
            width: "min(440px, calc(100vw - 40px))", boxSizing: "border-box", padding: "24px",
            border: "1px solid #3f4147", borderRadius: "8px", background: "#313338", color: "#f2f3f5",
            boxShadow: "0 16px 48px #0009", font: "14px/1.5 var(--font-primary, 'gg sans', sans-serif)"
        });
        const buttonStyle = "flex:1 1 auto; padding:9px 12px; border:0; border-radius:4px; color:white; cursor:pointer; font-size:13px; white-space:nowrap; font-variant-numeric:tabular-nums;";
        dialog.innerHTML = `
            <style>dialog.sts-cooldown::backdrop { background:rgba(0,0,0,.7); }</style>
            <button type="button" aria-label="Close" style="position:absolute; top:10px; right:12px; border:0; background:none; color:#b5bac1; font-size:22px; cursor:pointer;">×</button>
            <h2 id="sts-cooldown-title" style="font-size:20px; margin:0 24px 12px 0;">Profile on cooldown</h2>
            <p style="color:#b5bac1; margin:0 0 20px;" aria-live="polite"></p>
            <div style="display:flex; flex-wrap:wrap; gap:8px;">
                <button type="button" data-action="close" style="${buttonStyle} background:#4e5058;">Close</button>
                <button type="button" data-action="status-only" style="${buttonStyle} background:#4f545c;">Change status now</button>
                <button type="button" data-action="schedule" style="${buttonStyle} background:#5865f2;"></button>
            </div>`;
        dialog.className = "sts-cooldown";
        this.cooldownDialogTarget = target;
        const names = { online: "Online", idle: "Idle", dnd: "Do Not Disturb", invisible: "Invisible" };
        const formatCountdown = seconds =>
            `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
        const update = () => {
            if (!this.cooldownDialog || this.cooldownDialog !== dialog) return;
            if (typeof dialog.isConnected === "boolean" && !dialog.isConnected) {
                this.closeCooldownDialog();
                return;
            }
            const message = dialog.querySelector("p");
            const schedule = dialog.querySelector('[data-action="schedule"]');
            if (!message || !schedule) return;
            const seconds = this.getSyncCooldownSeconds(target);
            const currentTarget = this.cooldownDialogTarget || target;
            const heldStatus = this.getCurrentStatus() || this.lastObservedStatus || null;
            const strictHold = this.settings.strictProfileMatching !== false
                && !this.settings.manualSyncMode
                && this.pendingStatusRequest?.status === currentTarget;
            // Keep the copy short and rounded; the button carries the exact time.
            const minutes = Math.max(1, Math.round(seconds / 60));
            const description = seconds > 0
                ? (strictHold
                    ? `Your status and profile are held at ${names[heldStatus] || "the previous status"} until Discord allows the switch to ${names[currentTarget]}. The newest choice will apply automatically in about ${minutes} minute${minutes === 1 ? "" : "s"}.`
                    : this.settings.manualSyncMode
                        ? `Your status is applied. Discord is limiting profile changes for about ${minutes} minute${minutes === 1 ? "" : "s"}. Schedule catch-up below or use Sync now later.`
                        : `Your status is applied. Discord is limiting profile changes, so the profile will catch up in about ${minutes} minute${minutes === 1 ? "" : "s"}.`)
                : `Profile ready to sync to ${names[currentTarget]}.`;
            if (message.textContent !== description) message.textContent = description;
            schedule.textContent = seconds > 0
                ? `Change in ${formatCountdown(seconds)}`
                : "Change now";
        };
        // Ignore clicks from a dialog that has already been replaced/closed.
        const act = fn => () => {
            if (this.cooldownDialog !== dialog) return;
            fn();
        };
        dialog.querySelector('[aria-label="Close"]').onclick = act(() => this.closeCooldownDialog());
        dialog.querySelector('[data-action="close"]').onclick = act(() => this.closeCooldownDialog());
        dialog.querySelector('[data-action="schedule"]').onclick = act(() => this.scheduleStatusChange(target));
        dialog.querySelector('[data-action="status-only"]').onclick = act(() => {
            // This is the explicit bypass: the newest choice wins over any
            // queued request or schedule.
            this.pendingStatusRequest = null;
            this.pendingStatusOnly = null;
            this.pendingAutoSync = null;
            this.cancelScheduledStatus();
            this.closeCooldownDialog();
            void this.applyStatusOnly(target);
        });
        dialog.addEventListener("cancel", event => { event.preventDefault(); this.closeCooldownDialog(); });
        dialog.addEventListener("click", event => { if (event.target === dialog) this.closeCooldownDialog(); });
        document.body.appendChild(dialog);
        try {
            dialog.showModal();
        } catch (error) {
            dialog.remove();
            throw error;
        }
        this.cooldownDialog = dialog;
        try {
            update();
            this.cooldownDialogTimer = setInterval(update, 1000);
        } catch (error) {
            this.closeCooldownDialog();
            throw error;
        }
    }

    applyStatusOnly(status, { includeText = true, syncNative = false } = {}) {
        if (this.stopped || !this.normalizeStatus(status)) return;
        // This is the user's newest explicit choice. Record it before any await
        // so an older in-flight response cannot overwrite it.
        this.desiredStatus = status;
        if (this.syncInProgress || this.statusOnlyInProgress) {
            // Never drop an explicit choice because a sync happens to be running.
            this.pendingStatusOnly = { status, includeText, syncNative };
            this.debugLog("Status-only change queued", { status });
            return;
        }
        const { HTTP } = this.getModules();
        if (!HTTP) {
            this.toast("Discord connection unavailable.", { type: "error" });
            return;
        }
        const generation = this.syncGeneration;
        const baseStatus = this.getCurrentStatus() || this.lastObservedStatus || null;
        this.armStatusEchoGuard(status, baseStatus);
        this.debugLog("Status-only bypass requested", { status });
        // Status settings can apply while the account profile is rate-limited.
        const body = { status };
        const profile = this.settings.profiles?.[status];
        if (includeText && this.syncFieldEnabled(status, "statusText") && profile) {
            body.custom_status = this.buildCustomStatusPayload(profile);
        }
        this.statusOnlyInProgress = true;
        const isCurrent = () => !this.stopped && generation === this.syncGeneration && this.desiredStatus === status;
        const write = () => {
            if (!isCurrent()) return null;
            if (this.settingsCooldownDeadline() > Date.now()) {
                this.deferSettingsRetry(status, body, 1, true);
                return null;
            }
            return this.writeStatusSettings(HTTP, body, ++this.syncSequence, isCurrent);
        };
        return (syncNative ? this.applyNativePresence(status).then(write) : Promise.resolve(write()))
            .then(response => {
                if (!response) return;
                if (this.stopped || generation !== this.syncGeneration) return;
                if (this.desiredStatus !== status) {
                    // A newer status was chosen while this write was in flight.
                    this.debugLog("Status-only superseded", { status, desired: this.desiredStatus });
                    return;
                }
                // The profile for this status is still pending, so keep the
                // "handled" marker clear until the profile catches up.
                this.lastHandledStatus = null;
                this.lastObservedStatus = status;
                this.pendingSettingsRetry = null;
                this.hudDismissedStatus = null;
                this.debugLog("Status-only bypass succeeded", { status });
                this.queueProfileCatchUp(status);
            })
            .catch(error => {
                if (this.stopped || generation !== this.syncGeneration) return;
                this.debugLog("Status-only bypass failed", this.getErrorDiagnostics(error));
                if (this.desiredStatus === status) {
                    const details = this.describeSyncError(error, { route: "status" });
                    if (this.isRetryableSyncError(error)) this.deferSettingsRetry(status, body, 1, true);
                    else {
                        this.desiredStatus = this.getCurrentStatus() || this.lastObservedStatus;
                        this.toast(`Status change failed: ${details}`, { type: "error" });
                    }
                }
            })
            .finally(() => {
                // A stop/restart may already have reset or reused the flag.
                if (generation === this.syncGeneration) {
                    this.statusOnlyInProgress = false;
                    // Apply a newer queued status immediately instead of
                    // waiting for the next heartbeat.
                    this.drainSyncQueues();
                    this.scheduleSyncWake();
                }
            });
    }

    // The status moved ahead of the profile. Queue the name, avatar, and
    // status text so they follow as soon as Discord allows the write.
    queueProfileCatchUp(status) {
        const seconds = this.getProfileCooldownSeconds(status);
        if (this.settings.manualSyncMode) {
            // The centered cooldown dialog already explains the wait and owns
            // the schedule button; do not stack a second bottom-right prompt.
            if (this.cooldownDialog || this.cooldownDialogOpenTimer) {
                this.debugLog("Profile prompt deferred to cooldown dialog", { status });
                return;
            }
            // The user explicitly chose to change the status now, so make the
            // follow-up profile prompt visible even if the HUD is normally off.
            this.showSyncHUD(status, seconds, seconds > 0, "Status changed", true);
            return;
        }
        this.deferAutoSync(status, false, seconds, 0, !!seconds);
        this.drainAutoSync();
    }

    async apiRequest(HTTP, method, url, body, sync, options = {}) {
        const globalWait = this.globalCooldownDeadline() - Date.now();
        if (globalWait > 0) {
            throw { status: 429, blockedByGlobal: true, body: { global: true, retry_after: globalWait / 1000 } };
        }
        let response;
        try {
            response = await HTTP[method]({
                url, ...(body ? { body } : {}), retries: 0, timeout: options.requestTimeout ?? 15000,
                failImmediatelyWhenRateLimited: true
            });
        } catch (error) {
            // Some transports reject with a response whose body is still JSON text.
            this.rememberRateLimit(error, url === "/users/@me/settings" ? "status"
                : url === "/users/@me" ? "profile" : "collectibles");
            throw error;
        }
        const payload = response?.body ?? response?.text;
        let parsed = payload;
        if (typeof payload === "string") {
            try { parsed = JSON.parse(payload); } catch { parsed = null; }
        }
        this.debugLog("API response", {
            sync,
            route: url === "/users/@me" ? "account"
                : url === "/users/@me/settings" ? "settings" : "collectibles",
            method,
            httpStatus: typeof response?.status === "number" ? response.status : null,
            bodyType: typeof payload,
            jsonObject: !!parsed && typeof parsed === "object" && !Array.isArray(parsed),
            jsonArray: Array.isArray(parsed),
            html: typeof payload === "string" && /^\s*(?:<!doctype html|<html)/i.test(payload)
        });
        const normalized = { status: response?.status, ok: response?.ok, headers: response?.headers, body: parsed };
        if (response) this.rememberRateLimit(normalized, url === "/users/@me/settings" ? "status"
            : url === "/users/@me" ? "profile" : "collectibles");
        this.checkResponse(response ? normalized : null);
        if (!parsed || typeof parsed !== "object" || (Array.isArray(parsed) && !options.allowArray)) {
            throw new Error("Discord returned an unexpected response instead of API data. Copy the debug logs.");
        }
        return normalized;
    }

    /* -------------------------------------------------------------
     * Custom Inactivity / Activity Listeners
     * ------------------------------------------------------------- */
    bindActivityListeners() {
        let lastThrottle = 0;
        this.boundActivityHandler = () => {
            const now = Date.now();
            if (now - lastThrottle < 1000) return;
            lastThrottle = now;
            this.lastActivityTs = now;

            if (this.isAfkTriggered) {
                const current = this.getCurrentStatus();
                if (!current) return;
                this.isAfkTriggered = false;
                if (["online", "idle"].includes(current) && ["online", "idle"].includes(this.desiredStatus)) {
                    this.debugLog("Activity resumed after AFK", { observed: current });
                    this.onDetectedStatusEvent("online", "Activity Detected (Returned)", {
                        changePresence: true, fromStatus: "idle"
                    });
                }
            }
        };

        window.addEventListener("mousemove", this.boundActivityHandler, { passive: true });
        window.addEventListener("keydown", this.boundActivityHandler, { passive: true });
        window.addEventListener("mousedown", this.boundActivityHandler, { passive: true });
        window.addEventListener("wheel", this.boundActivityHandler, { passive: true });
        window.addEventListener("focus", this.boundActivityHandler, { passive: true });
    }

    unbindActivityListeners() {
        if (this.boundActivityHandler) {
            window.removeEventListener("mousemove", this.boundActivityHandler);
            window.removeEventListener("keydown", this.boundActivityHandler);
            window.removeEventListener("mousedown", this.boundActivityHandler);
            window.removeEventListener("wheel", this.boundActivityHandler);
            window.removeEventListener("focus", this.boundActivityHandler);
            this.boundActivityHandler = null;
        }
    }

    /* -------------------------------------------------------------
     * Event Listeners and Status Tracking
     * ------------------------------------------------------------- */
    bindEvents() {
        const { Dispatcher } = this.getModules();
        this.handleDispatch = this.handleDispatch.bind(this);

        const { UserStore, PresenceStore } = this.getModules();
        const currentUser = UserStore?.getCurrentUser();
        this.lastObservedStatus = currentUser && PresenceStore?.getStatus(currentUser.id)
            ? PresenceStore.getStatus(currentUser.id)
            : null;

        if (Dispatcher && Dispatcher.subscribe) {
            Dispatcher.subscribe("IDLE", this.handleDispatch);
            Dispatcher.subscribe("SELF_PRESENCE_UPDATE", this.handleDispatch);
            Dispatcher.subscribe("PRESENCE_UPDATE", this.handleDispatch);
            Dispatcher.subscribe("USER_SETTINGS_ACCOUNT_UPDATE", this.handleDispatch);
        }

        this.heartbeatInterval = setInterval(() => {
            try {
                if (!this.statusGuardUnpatch) this.installStatusGuard();
                this.checkCustomInactivity();
                this.checkCurrentStatus();
                this.drainSyncQueues();
            } catch (error) {
                this.debugLog("Heartbeat failed", this.getErrorDiagnostics(error));
            }
        }, 2000);
    }

    unbindEvents() {
        const { Dispatcher } = this.getModules();
        if (Dispatcher && Dispatcher.unsubscribe && this.handleDispatch) {
            Dispatcher.unsubscribe("IDLE", this.handleDispatch);
            Dispatcher.unsubscribe("SELF_PRESENCE_UPDATE", this.handleDispatch);
            Dispatcher.unsubscribe("PRESENCE_UPDATE", this.handleDispatch);
            Dispatcher.unsubscribe("USER_SETTINGS_ACCOUNT_UPDATE", this.handleDispatch);
        }
    }

    checkCustomInactivity() {
        if (this.syncInProgress || this.statusOnlyInProgress || this.scheduledStatus || this.pendingStatusRequest
            || this.pendingStatusOnly || this.pendingSettingsRetry?.body.status) return;
        const afkThresholdMs = Math.max(1, this.settings.customAfkMinutes || 10) * 60 * 1000;
        const elapsed = Date.now() - this.lastActivityTs;

        if (elapsed >= afkThresholdMs && !this.isAfkTriggered && this.getCurrentStatus() === "online") {
            this.isAfkTriggered = true;
            this.onDetectedStatusEvent("idle", "Inactivity", { changePresence: true });
        }
    }

    handleDispatch(event) {
        try {
            if (!event) return;
            // PRESENCE_UPDATE fires for every visible user; only our own status matters.
            if (event.type === "PRESENCE_UPDATE" && event.user?.id) {
                const currentUser = this.getModules().UserStore?.getCurrentUser();
                if (currentUser && event.user.id !== currentUser.id) return;
            }
            // Read actual presence. IDLE events alone must not override DND/Invisible.
            this.checkCurrentStatus();
        } catch (error) {
            this.debugLog("Presence handler failed", this.getErrorDiagnostics(error));
        }
    }

    normalizeStatus(status) {
        if (status === "offline") return "invisible";
        return ["online", "idle", "dnd", "invisible"].includes(status) ? status : null;
    }

    getCurrentStatus() {
        const { UserStore, PresenceStore } = this.getModules();
        const user = UserStore?.getCurrentUser();
        return user ? this.normalizeStatus(PresenceStore?.getStatus(user.id)) : null;
    }

    checkCurrentStatus() {
        const status = this.getCurrentStatus();
        if (!status) return;
        if (status !== this.normalizeStatus(this.lastObservedStatus)) {
            if (this.onDetectedStatusEvent(status, "Status changed") !== false) this.lastObservedStatus = status;
        }
    }

    /**
     * Old presence updates can outlive the first confirmation of the new
     * status. Remember the previous status through the short settling window.
     */
    armStatusEchoGuard(target, baseStatus) {
        if (!this.normalizeStatus(target)) return;
        const base = this.normalizeStatus(baseStatus) || this.getCurrentStatus() || this.lastObservedStatus || null;
        const previous = this.statusEchoGuard;
        const priorBase = previous?.status === target && previous.until > Date.now() ? previous.baseStatus : null;
        this.statusEchoGuard = {
            status: target,
            baseStatus: base && base !== target ? base : priorBase,
            until: Date.now() + 12_000
        };
        this.debugLog("Status echo guard armed", {
            status: target,
            baseStatus: this.statusEchoGuard.baseStatus,
            seconds: Math.ceil((this.statusEchoGuard.until - Date.now()) / 1000)
        });
    }

    onDetectedStatusEvent(detectedStatus, reasonLabel, options = {}) {
        if (this.stopped || this.closingApp) return false;
        const statusKey = this.normalizeStatus(detectedStatus);
        if (!statusKey) return false;
        if (options.changePresence) {
            this.armStatusEchoGuard(statusKey, options.fromStatus || this.getCurrentStatus());
        }
        const echo = this.statusEchoGuard;
        if (echo && !options.changePresence) {
            if (Date.now() >= echo.until) {
                this.statusEchoGuard = null;
            } else if (statusKey === echo.status) {
                if (!echo.confirmed) this.debugLog("Status echo confirmed", { status: statusKey });
                echo.confirmed = true;
            } else if (echo.baseStatus && statusKey === echo.baseStatus) {
                if (!echo.ignored) {
                    this.debugLog("Stale status echo ignored", {
                        observed: statusKey, target: echo.status, remainingMs: echo.until - Date.now()
                    });
                    echo.ignored = true;
                }
                return false;
            } else {
                // A third status appeared: this is a real external change, not
                // an echo of the status we just replaced.
                this.statusEchoGuard = null;
            }
        }
        if (!this.statusEchoGuard && !options.force && statusKey === "online"
            && this.normalizeStatus(this.lastObservedStatus) === "idle" && Date.now() - this.lastActivityTs < 5000) {
            this.armStatusEchoGuard(statusKey, "idle");
        }
        if (this.scheduledStatus && statusKey !== this.scheduledStatus.fromStatus
            && statusKey !== this.scheduledStatus.status) this.cancelScheduledStatus();
        if (this.pendingStatusOnly && this.pendingStatusOnly.status !== statusKey) {
            this.debugLog("Stale status-only queue cleared", {
                queued: this.pendingStatusOnly.status, observed: statusKey
            });
            this.pendingStatusOnly = null;
        }
        const pending = this.pendingStatusRequest;
        if (pending && !options.force && statusKey !== pending.status) {
            if ((pending.strictHold && !pending.inFlight) || statusKey !== pending.fromStatus) {
                // A status other than the original or requested one came from
                // elsewhere. A held choice has no native write to echo either.
                this.pendingStatusRequest = null;
                this.closeCooldownDialog();
                this.debugLog("External presence superseded pending status", {
                    observed: statusKey, held: pending.status
                });
            } else {
                // The presence store still reports the previous status while a
                // manual change is being applied. That stale observation must
                // not overwrite the user's explicit choice.
                this.debugLog("Stale presence ignored", { observed: statusKey, pending: pending.status });
                return false;
            }
        }
        this.desiredStatus = statusKey;
        if (this.pendingSettingsRetry?.status !== statusKey) this.pendingSettingsRetry = null;
        if (!this.settings.manualSyncMode) {
            if (this.pendingSettingsRetry && !this.pendingSettingsRetry.catchUpProfile && !options.force && !options.changePresence) return;
            // Keep the latest request, even if a different profile is being saved.
            if (this.syncInProgress && this.activeSyncStatus === statusKey && !options.force && !options.changePresence) {
                if (this.pendingAutoSync?.status !== statusKey) this.pendingAutoSync = null;
                return;
            }
            if (this.pendingStatusRequest?.status === statusKey && !options.force) {
                // The explicit request already owns this target; it will apply
                // the profile and presence together when the limit allows.
                if (!this.syncInProgress) this.drainStatusRequest();
                return;
            }
            if (this.pendingAutoSync?.status === statusKey && this.pendingAutoSync.changePresence
                && !options.force && !options.changePresence) return;
            if (!this.syncInProgress && this.statusIsFullyHandled(statusKey) && !options.force
                && (!options.changePresence || this.getCurrentStatus() === statusKey)) {
                this.pendingAutoSync = null;
                return;
            }
            this.debugLog("Presence detected", { status: statusKey, manual: false });
            this.pendingAutoSync = { status: statusKey, changePresence: !!options.changePresence, dueAt: 0 };
            this.drainAutoSync();
            return;
        }
        if (options.changePresence) {
            void this.applyStatusOnly(statusKey, { includeText: false, syncNative: true });
            return;
        }
        if (this.syncInProgress || this.hudDismissedStatus === statusKey) return;
        if (this.hudElement && this.hudTargetStatus === statusKey) return;
        this.debugLog("Presence detected", { status: statusKey, manual: true });
        const seconds = this.getSyncCooldownSeconds(statusKey);
        this.showSyncHUD(statusKey, seconds, seconds > 0, reasonLabel);
    }

    deferAutoSync(status, changePresence, seconds, attempt = 0, waitingForProfile = false) {
        if (this.stopped || this.settings.manualSyncMode || this.desiredStatus !== status) return;
        this.pendingAutoSync = { status, changePresence, dueAt: Date.now() + seconds * 1000, attempt, waitingForProfile };
        this.debugLog("Automatic sync waiting", { status, cooldownSeconds: seconds, attempt });
        this.scheduleSyncWake();
    }

    drainAutoSync() {
        if (this.stopped || this.settings.manualSyncMode || this.syncInProgress || this.statusOnlyInProgress
            || this.pendingStatusRequest || this.scheduledStatus || !this.pendingAutoSync) return;
        const pending = this.pendingAutoSync;
        if (Date.now() < pending.dueAt
            && !(pending.waitingForProfile && !this.getProfileCooldownSeconds(pending.status))) {
            this.scheduleSyncWake();
            return;
        }
        this.pendingAutoSync = null;
        // executeFullSync owns cooldown/error handling and bounded retries.
        void this.executeFullSync(pending.status, {
            automatic: true, changePresence: pending.changePresence, autoAttempt: pending.attempt || 0
        });
    }

    deferSettingsRetry(status, body, attempt, catchUpProfile = false) {
        const delay = Math.max(this.settingsCooldownDeadline() - Date.now(), 5000 * 3 ** (attempt - 1));
        this.pendingSettingsRetry = { status, body, attempt, catchUpProfile, dueAt: Date.now() + delay };
        this.debugLog("Status settings retry queued", { status, attempt, delaySeconds: Math.ceil(delay / 1000) });
        this.scheduleSyncWake();
    }

    async drainSettingsRetry() {
        const pending = this.pendingSettingsRetry;
        if (this.stopped || this.syncInProgress || this.statusOnlyInProgress || !pending) return;
        const wanted = () => pending.status === (this.desiredStatus || this.getCurrentStatus());
        if (!wanted()) {
            this.pendingSettingsRetry = null;
            return;
        }
        if (Math.max(pending.dueAt, this.settingsCooldownDeadline()) > Date.now()) return;
        this.pendingSettingsRetry = null;
        const body = { ...pending.body };
        const profile = this.settings.profiles[pending.status];
        if (Object.hasOwn(body, "custom_status")) {
            if (profile && this.syncFieldEnabled(pending.status, "statusText")) {
                body.custom_status = this.buildCustomStatusPayload(profile);
            } else delete body.custom_status;
        }
        if (!Object.keys(body).length) {
            this.lastHandledStatus = pending.status;
            return;
        }
        const generation = this.syncGeneration;
        const isCurrent = () => !this.stopped && generation === this.syncGeneration && wanted();
        this.statusOnlyInProgress = true;
        try {
            if (body.status) this.armStatusEchoGuard(pending.status, this.getCurrentStatus());
            const { HTTP } = this.getModules();
            await this.writeStatusSettings(HTTP, body, ++this.syncSequence, isCurrent);
            if (!isCurrent()) return;
            this.lastHandledStatus = pending.catchUpProfile ? null : pending.status;
            if (body.status) this.lastObservedStatus = pending.status;
            if (pending.catchUpProfile) this.queueProfileCatchUp(pending.status);
            this.debugLog("Status settings retry succeeded", { status: pending.status, attempt: pending.attempt });
        } catch (error) {
            if (!isCurrent()) return;
            const details = this.describeSyncError(error, { route: "status" });
            if (pending.attempt < 2 && this.isRetryableSyncError(error)) {
                this.deferSettingsRetry(pending.status, body, pending.attempt + 1, pending.catchUpProfile);
            } else {
                this.toast(`Could not finish updating status. ${details}`, { type: "error", timeout: 10000 });
            }
        } finally {
            if (generation === this.syncGeneration) {
                this.statusOnlyInProgress = false;
                this.drainSyncQueues();
                this.scheduleSyncWake();
            }
        }
    }

    /* -------------------------------------------------------------
     * Full Sync Execution (Changes Status and Profile Together)
     * ------------------------------------------------------------- */
    avatarFingerprint(data) {
        if (!data) return null;
        let hash = 2166136261;
        for (let i = 0; i < data.length; i++) {
            hash ^= data.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return `${data.length}:${(hash >>> 0).toString(16)}`;
    }

    needsAvatarUpdate(profile, user) {
        if (!profile.avatar) return false;
        if (!this.lastAppliedAvatar) return true;
        if (this.lastAppliedAvatar.userId !== user?.id) return true;
        if (this.lastAppliedAvatar.hash !== user?.avatar) return true;
        // Fingerprints survive a plugin restart without storing a second copy
        // of the (potentially large) avatar payload.
        if (this.lastAppliedAvatar.fingerprint) {
            return this.lastAppliedAvatar.fingerprint !== this.avatarFingerprint(profile.avatar);
        }
        return this.lastAppliedAvatar.data !== profile.avatar;
    }

    hasOwn(object, key) {
        return Object.prototype.hasOwnProperty.call(object || {}, key);
    }

    normalizeSku(value) {
        if (value === null || value === undefined) return null;
        const text = String(value).trim();
        return text || null;
    }

    getProfileCollectiblePreset(profile, field) {
        // An absent field means "leave whatever Discord currently has".
        // An explicit null (or blank value) means "clear this collectible".
        if (!this.hasOwn(profile, field) || profile[field] === undefined) return undefined;
        return this.normalizeSku(profile[field]);
    }

    getUserDecorationSku(user) {
        return this.normalizeSku(
            user?.avatarDecoration?.skuId
            ?? user?.avatarDecoration?.sku_id
            ?? user?.avatar_decoration_data?.sku_id
            ?? user?.avatar_decoration_data?.skuId
        );
    }

    getUserNameplateSku(user) {
        return this.normalizeSku(
            user?.collectibles?.nameplate?.sku_id
            ?? user?.collectibles?.nameplate?.skuId
            ?? user?.nameplate?.sku_id
            ?? user?.nameplate?.skuId
        );
    }

    extractOwnedCollectibles(products) {
        const decorations = [];
        const nameplates = [];
        const seen = new Set();

        const add = (bucket, type, skuValue, name, assets) => {
            const sku = this.normalizeSku(skuValue);
            if (!sku || seen.has(`${type}:${sku}`)) return;
            seen.add(`${type}:${sku}`);
            bucket.push({
                sku,
                name: String(name || `SKU ${sku}`),
                assets: assets || null
            });
        };

        const visit = product => {
            if (!product || typeof product !== "object") return;
            const expiry = product.expires_at ?? product.expiresAt;
            const expiresAt = typeof expiry === "number"
                ? (expiry < 1e12 ? expiry * 1000 : expiry)
                : Date.parse(expiry || "");
            if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) return;

            const type = Number(product.type);
            const items = Array.isArray(product.items) ? product.items : [];
            if (type === 0 || type === 2) {
                const matching = items.find(item => Number(item?.type) === type
                    && this.normalizeSku(item?.sku_id ?? item?.skuId));
                const sku = matching?.sku_id ?? matching?.skuId ?? product.sku_id ?? product.skuId;
                add(type === 0 ? decorations : nameplates, type, sku,
                    product.name || matching?.label || matching?.name, matching?.assets || product.assets);
            } else {
                // Bundles and variant groups can contain collectible items directly.
                for (const item of items) {
                    const itemType = Number(item?.type);
                    if (itemType !== 0 && itemType !== 2) continue;
                    add(itemType === 0 ? decorations : nameplates, itemType,
                        item?.sku_id ?? item?.skuId,
                        product.name || item?.label || item?.name, item?.assets);
                }
            }

            for (const key of ["bundled_products", "bundledProducts", "variants"]) {
                if (Array.isArray(product[key])) {
                    for (const nested of product[key]) visit(nested);
                }
            }
        };

        for (const product of Array.isArray(products) ? products : []) visit(product);
        const byName = (a, b) => a.name.localeCompare(b.name);
        decorations.sort(byName);
        nameplates.sort(byName);
        return { decorations, nameplates };
    }

    async loadOwnedCollectibles(force = false) {
        if (this.ownedCollectibles && !force) return this.ownedCollectibles;
        if (this.ownedCollectiblesPromise) return this.ownedCollectiblesPromise;
        const { HTTP } = this.getModules();
        if (!HTTP) throw new Error("Discord connection unavailable.");
        const request = (async () => {
            const response = await this.apiRequest(
                HTTP, "get", "/users/@me/collectibles-purchases", null,
                ++this.syncSequence, { allowArray: true }
            );
            const body = response.body;
            const products = Array.isArray(body) ? body
                : Array.isArray(body?.collectibles) ? body.collectibles
                    : Array.isArray(body?.purchases) ? body.purchases : [];
            const owned = this.extractOwnedCollectibles(products);
            this.ownedCollectibles = owned;
            this.debugLog("Owned collectibles loaded", {
                decorations: owned.decorations.length,
                nameplates: owned.nameplates.length
            });
            return owned;
        })();
        this.ownedCollectiblesPromise = request;
        try {
            return await request;
        } finally {
            if (this.ownedCollectiblesPromise === request) this.ownedCollectiblesPromise = null;
        }
    }

    getSyncCooldownSeconds(status = null) {
        // Only Discord-confirmed limits block requests. Local avatar history is
        // diagnostic data, not a prediction of Discord's current rate limits.
        return this.getProfileCooldownSeconds(status);
    }

    profileSyncEnabled() {
        return this.settings.syncDisplayName !== false || this.settings.syncAvatar !== false
            || this.settings.syncAvatarDecoration !== false || this.settings.syncNameplate !== false;
    }

    getStatusFields(status) {
        const fields = this.settings.profiles?.[status]?.fields;
        const valid = fields && typeof fields === "object" ? fields : {};
        return Object.fromEntries(PROFILE_FIELD_DEFINITIONS.map(def => [def.key, valid[def.key] !== false]));
    }

    statusFieldEnabled(status, field) {
        if (!status) return true;
        return this.getStatusFields(status)[field] !== false;
    }

    syncFieldEnabled(status, field) {
        const definition = PROFILE_FIELD_DEFINITIONS.find(def => def.key === field);
        if (!definition || this.settings[definition.setting] === false) return false;
        return this.statusFieldEnabled(status, field);
    }

    clockControlsDisplayName() {
        try {
            return BdApi.Plugins?.isEnabled?.("NameChangeTime") === true
                && BdApi.Data.load("NameChangeTime", "settings")?.enabled === true;
        } catch {
            return false;
        }
    }

    profileHasWrites(status) {
        // A status whose preset has no account fields never writes the account,
        // so the profile cooldown must not block it.
        const profile = this.settings.profiles?.[status];
        if (!profile) return false;
        return (this.syncFieldEnabled(status, "displayName") && !this.clockControlsDisplayName()
                && (!!profile.displayName?.trim() || profile.resetDisplayName === true))
            || (this.syncFieldEnabled(status, "avatar") && !!profile.avatar)
            || (this.syncFieldEnabled(status, "avatarDecoration")
                && this.hasOwn(profile, "avatarDecorationSku") && profile.avatarDecorationSku !== undefined)
            || (this.syncFieldEnabled(status, "nameplate")
                && this.hasOwn(profile, "nameplateSku") && profile.nameplateSku !== undefined);
    }

    saveLastAppliedAvatar(userId, avatarData, hash) {
        this.lastAppliedAvatar = {
            userId,
            fingerprint: this.avatarFingerprint(avatarData),
            hash
        };
        try {
            BdApi.Data.save(this.pluginName, "lastAppliedAvatar", this.lastAppliedAvatar);
        } catch {
            // Failing to cache the avatar hash only causes a re-check after restart.
        }
    }

    buildCustomStatusPayload(profile) {
        const text = profile?.statusText?.trim();
        return text
            ? { text, emoji_name: null, emoji_id: null, expires_at: null }
            : null;
    }

    buildAccountPatchBody(profile, user, status = null) {
        const body = {};
        if (!profile || !user) return body;
        // An empty preset name means keep the current name. The explicit
        // reset flag sends global_name:null so Discord falls back to @username.
        const name = profile.displayName?.trim();
        const currentName = user.global_name ?? user.globalName ?? null;
        if (this.syncFieldEnabled(status, "displayName") && !this.clockControlsDisplayName()) {
            if (profile.resetDisplayName === true) {
                if (currentName !== null) body.global_name = null;
            } else if (name && name !== currentName) {
                body.global_name = name;
            }
        }
        if (this.syncFieldEnabled(status, "avatar") && this.needsAvatarUpdate(profile, user)) {
            body.avatar = profile.avatar;
        }

        // Collectible presets use the same account request as the name and
        // avatar. An absent preset leaves the current item alone; null
        // explicitly clears it. Only changed values are sent.
        const decorationPreset = this.syncFieldEnabled(status, "avatarDecoration")
            ? this.getProfileCollectiblePreset(profile, "avatarDecorationSku") : undefined;
        if (decorationPreset !== undefined && decorationPreset !== this.getUserDecorationSku(user)) {
            body.avatar_decoration_sku_id = decorationPreset;
        }
        const nameplatePreset = this.syncFieldEnabled(status, "nameplate")
            ? this.getProfileCollectiblePreset(profile, "nameplateSku") : undefined;
        if (nameplatePreset !== undefined && nameplatePreset !== this.getUserNameplateSku(user)) {
            body.nameplate_sku_id = nameplatePreset;
        }
        return body;
    }

    async executeFullSync(targetStatus, options = {}) {
        if (this.stopped) return false;
        if (options.request && this.pendingStatusRequest === options.request) {
            // Reassert the explicit choice: a passive presence echo may have
            // arrived since the request was queued.
            this.desiredStatus = targetStatus;
        }
        const generation = this.syncGeneration;
        const isCurrent = () => !this.stopped && generation === this.syncGeneration;
        const automatic = options.automatic === true;
        const requiresAutomatic = automatic || !!options.request;
        const changePresence = options.changePresence ?? !automatic;
        if (this.syncInProgress || this.statusOnlyInProgress) {
            this.debugLog("Sync skipped", { reason: "already running" });
            return false;
        }
        const savedProfile = this.settings.profiles[targetStatus];
        if (!savedProfile) {
            // Never swallow the status just because its preset is missing.
            this.debugLog("Sync skipped", { status: targetStatus, reason: "preset missing" });
            if (options.applyPresence) {
                try {
                    await options.applyPresence();
                } catch (error) {
                    this.debugLog("Presence apply failed", this.getErrorDiagnostics(error));
                }
            } else if (options.scheduled && this.normalizeStatus(targetStatus)) {
                this.pendingStatusOnly = { status: targetStatus };
            }
            return false;
        }
        const sync = ++this.syncSequence;
        const startedAt = Date.now();
        const profile = { ...savedProfile };
        this.debugLog("Sync started", {
            sync, status: targetStatus,
            hasName: !!profile.displayName?.trim() || profile.resetDisplayName === true,
            hasAvatar: !!profile.avatar,
            hasDecoration: this.getProfileCollectiblePreset(profile, "avatarDecorationSku") !== undefined,
            hasNameplate: this.getProfileCollectiblePreset(profile, "nameplateSku") !== undefined,
            hasStatusText: !!profile.statusText?.trim()
        });
        const runToken = ++this.syncRunToken;
        this.syncInProgress = true;
        this.activeSyncStatus = targetStatus;
        let stage = "connection";
        let accountUpdated = false;
        let presenceApplied = false;
        const settingsBody = {};
        try {
            this.logModuleAvailability();
            const { HTTP, UserStore, Dispatcher } = this.getModules();
            const currentUser = UserStore?.getCurrentUser();
            if (!HTTP || !currentUser || !Dispatcher) {
                throw new Error("Discord connection unavailable. Reload Discord and try again.");
            }
            const cooldown = this.getProfileCooldownSeconds(targetStatus);
            if (cooldown) {
                this.debugLog("Sync blocked", { sync, cooldownSeconds: cooldown });
                if (this.shouldStrictlyHoldProfile(targetStatus)) {
                    // Keep the matched pair intact and re-queue exactly one
                    // target. No request is attempted until the limit expires.
                    if (options.request) {
                        options.request.strictHold = true;
                        options.request.waitingForProfile = true;
                        options.request.nextAttemptAt = this.profileCooldownDeadline(targetStatus);
                    } else if (automatic) {
                        this.deferAutoSync(targetStatus, changePresence, cooldown, options.autoAttempt || 0, true);
                    } else if (options.scheduled) {
                        const fromStatus = this.getCurrentStatus() || this.lastObservedStatus || null;
                        this.scheduledStatus = {
                            status: targetStatus,
                            fromStatus,
                            dueAt: this.profileCooldownDeadline(targetStatus),
                            waitingForProfile: true,
                            attempt: options.scheduledAttempt || 0
                        };
                    }
                    if (!automatic) this.showStatusCooldown(targetStatus);
                    this.scheduleSyncWake();
                    return false;
                }
                if (automatic) {
                    this.deferAutoSync(targetStatus, changePresence, cooldown, options.autoAttempt || 0, true);
                } else if (options.userRequested) {
                    // A cooldown appearing between the guard check and the sync
                    // must not leave the status unchanged. Queue the status-only
                    // write; the sync finally drains it immediately.
                    this.desiredStatus = targetStatus;
                    this.pendingStatusOnly = { status: targetStatus };
                    if (this.pendingStatusRequest === options.request) this.pendingStatusRequest = null;
                    this.showStatusCooldown(targetStatus, { statusRequested: true });
                } else {
                    this.showStatusCooldown(targetStatus);
                }
                return false;
            }
            this.setSyncBusy(true);
            stage = "account check";
            // Verify the API route before writing: a generic transport can return
            // HTTP 200 with the Discord app's HTML rather than account data.
            const account = (await this.apiRequest(HTTP, "get", "/users/@me", null, sync)).body;
            if (account.id !== currentUser.id) throw new Error("Discord account check failed. No profile changes were sent.");
            if (!isCurrent() || UserStore.getCurrentUser()?.id !== currentUser.id) return false;
            if ((requiresAutomatic && this.settings.manualSyncMode) || ((automatic || options.scheduled || options.userRequested) && this.desiredStatus !== targetStatus)) return false;
            stage = "profile";

            const body = this.buildAccountPatchBody(profile, account, targetStatus);

            if (Object.keys(body).length) {
                // One account update avoids competing profile requests.
                this.debugLog("Account request", {
                    sync, name: this.hasOwn(body, "global_name"), avatar: !!body.avatar,
                    decoration: this.hasOwn(body, "avatar_decoration_sku_id"),
                    nameplate: this.hasOwn(body, "nameplate_sku_id")
                });
                const response = await this.apiRequest(HTTP, "patch", "/users/@me", body, sync);
                const user = response.body;
                this.debugLog("Account response", {
                    sync, httpStatus: typeof response.status === "number" ? response.status : null,
                    sameUser: !!user && user.id === currentUser.id,
                    nameMatches: this.hasOwn(body, "global_name")
                        ? (user?.global_name ?? null) === body.global_name : null,
                    avatarPresent: !!user?.avatar,
                    decorationMatches: this.hasOwn(body, "avatar_decoration_sku_id")
                        ? this.getUserDecorationSku(user) === body.avatar_decoration_sku_id : null,
                    nameplateMatches: this.hasOwn(body, "nameplate_sku_id")
                        ? this.getUserNameplateSku(user) === body.nameplate_sku_id : null
                });
                if (!user || user.id !== currentUser.id) {
                    throw new Error("Discord did not confirm the profile change. Check your profile before retrying.");
                }
                if (!isCurrent() || UserStore.getCurrentUser()?.id !== currentUser.id) return false;
                // Discord can normalize a display name (for example, Unicode or
                // whitespace). A normalization is still a successful change and
                // must never block the status that follows it.
                if (body.global_name && user.global_name !== body.global_name) {
                    this.debugLog("Display name normalized", { sync });
                }
                if (this.hasOwn(body, "avatar_decoration_sku_id")
                    && this.getUserDecorationSku(user) !== body.avatar_decoration_sku_id) {
                    this.debugLog("Avatar decoration not confirmed", { sync });
                }
                if (this.hasOwn(body, "nameplate_sku_id")
                    && this.getUserNameplateSku(user) !== body.nameplate_sku_id) {
                    this.debugLog("Nameplate not confirmed", { sync });
                }
                accountUpdated = true;
                // The account profile now matches this target even if the
                // presence/status text still has to follow. Tracking the
                // profile separately prevents a later return to the previous
                // status from being skipped as "already handled".
                this.lastProfileStatus = targetStatus;
                this.lastHandledStatus = null;
                if (body.avatar && user.avatar) {
                    this.recordAvatarChange();
                    this.saveLastAppliedAvatar(user.id, body.avatar, user.avatar);
                }
                stage = "profile refresh";
                // Refresh the visible profile with the full server-confirmed user
                // so Discord's stores never receive a partial user object.
                Dispatcher.dispatch({ type: "USER_UPDATE", user });
                this.debugLog("Profile refreshed", { sync });
            } else {
                this.lastProfileStatus = targetStatus;
                this.debugLog("Account request skipped", { sync, reason: "no changed account fields" });
            }

            if (!isCurrent()) return false;
            if ((requiresAutomatic && this.settings.manualSyncMode) || ((automatic || options.scheduled || options.userRequested) && this.desiredStatus !== targetStatus)) {
                this.debugLog("Sync superseded", { sync });
                return false;
            }
            // Let Discord apply the selected presence and its metadata first.
            if (options.applyPresence) {
                stage = "presence";
                // Re-arm at the moment of application: a queued request can
                // wait far longer than the original echo-guard lifetime.
                this.armStatusEchoGuard(targetStatus, this.getCurrentStatus() || this.lastObservedStatus);
                await options.applyPresence();
                presenceApplied = true;
                if (!isCurrent()) return false;
            } else if (changePresence) {
                this.armStatusEchoGuard(targetStatus, this.getCurrentStatus());
                if (automatic) {
                    await this.applyNativePresence(targetStatus);
                    if (!isCurrent()) return false;
                }
            }
            const stillWanted = () => !(automatic || options.userRequested || options.scheduled)
                || this.desiredStatus === targetStatus;
            if (!stillWanted()) {
                this.debugLog("Status write superseded", { sync, status: targetStatus, desired: this.desiredStatus });
                return false;
            }
            stage = "status";
            const text = profile.statusText?.trim();
            // Explicit changes carry presence with the status message.
            if (changePresence || options.userRequested) settingsBody.status = targetStatus;
            const syncText = this.syncFieldEnabled(targetStatus, "statusText");
            if (syncText) {
                settingsBody.custom_status = this.buildCustomStatusPayload(profile);
            }
            if (Object.keys(settingsBody).length) {
                if (this.settingsCooldownDeadline() > Date.now()) {
                    this.deferSettingsRetry(targetStatus, settingsBody, 1);
                    return false;
                }
                this.debugLog("Status request", {
                    sync, status: targetStatus, clearText: !text, syncText
                });
                const response = await this.writeStatusSettings(HTTP, settingsBody, sync,
                    () => isCurrent() && stillWanted());
                if (!response || !isCurrent() || !stillWanted()) return false;
                if (this.pendingSettingsRetry?.status === targetStatus) this.pendingSettingsRetry = null;
                this.debugLog("Status response", { sync, httpStatus: typeof response.status === "number" ? response.status : null });
            } else {
                this.debugLog("Status request skipped", { sync, reason: "status text sync is off" });
            }
            if (!isCurrent()) return false;
            this.lastHandledStatus = targetStatus;
            this.lastProfileStatus = targetStatus;
            if ((changePresence || presenceApplied) && (!automatic || this.desiredStatus === targetStatus)) {
                this.lastObservedStatus = targetStatus;
            }
            this.hudDismissedStatus = null;
            if (this.cooldownDialog && this.cooldownDialogTarget === targetStatus) this.closeCooldownDialog();
            if (!automatic && this.hudElement && this.hudTargetStatus === targetStatus) {
                if (this.settings.showSyncHUD) this.flashHUDMessage("Profile synced");
                else this.hideSyncHUD();
            }
            this.debugLog("Sync completed", { sync, elapsedMs: Date.now() - startedAt });
            return true;
        } catch (error) {
            this.debugLog("Sync failed", { sync, stage, accountUpdated, elapsedMs: Date.now() - startedAt, ...this.getErrorDiagnostics(error) });
            if (!isCurrent()) return false;
            const route = stage === "status" ? "status" : "profile";
            const details = this.describeSyncError(error, { route });
            const profileWait = this.getProfileCooldownSeconds(targetStatus);
            const profileLimited = route !== "status" && profileWait > 0;
            const retryable = this.isRetryableSyncError(error);
            if (route === "status") {
                if (this.desiredStatus && this.desiredStatus !== targetStatus) return false;
                if (retryable) this.deferSettingsRetry(targetStatus, settingsBody, 1);
                else this.toast(`Could not update status. ${details}`, { type: "error", timeout: 10000 });
                return false;
            }
            const strictConsistency = this.settings.strictProfileMatching !== false
                && !this.settings.manualSyncMode;
            const wantsTarget = this.desiredStatus === targetStatus;
            // The account already changed. Let the presence follow, otherwise
            // the profile and presence disagree until the next sync. This is
            // still consistent because the profile is now the target profile.
            let statusApplied = presenceApplied;
            if (!presenceApplied && accountUpdated && options.applyPresence && stage !== "presence" && wantsTarget) {
                try {
                    stage = "presence";
                    await options.applyPresence();
                    statusApplied = true;
                    this.debugLog("Presence applied to match the profile", { sync });
                } catch (presenceError) {
                    this.debugLog("Presence apply failed", { sync, ...this.getErrorDiagnostics(presenceError) });
                }
            }
            // Legacy/manual behavior may advance the presence ahead of the
            // profile. Strict automatic mode deliberately does not: it keeps
            // the last matched pair until the profile can be written.
            if (!statusApplied && !profileLimited && wantsTarget && stage !== "presence"
                && !strictConsistency && options.userRequested) {
                if (options.applyPresence) {
                    try {
                        stage = "presence";
                        await options.applyPresence();
                        statusApplied = true;
                        this.debugLog("Status applied after profile error", { sync });
                    } catch (presenceError) {
                        this.debugLog("Presence apply failed", { sync, ...this.getErrorDiagnostics(presenceError) });
                    }
                }
            }
            if (statusApplied) {
                if (profileLimited || retryable) {
                    // Transient failure: retry the profile/text automatically.
                    // Leave lastHandledStatus unset so a presence event cannot
                    // cancel the queued retry.
                    if (options.request) {
                        options.request.strictHold = !!profileLimited && strictConsistency;
                        options.request.nextAttemptAt = Date.now()
                            + Math.max(2000, (profileLimited ? profileWait : 5) * 1000);
                    }
                    this.debugLog(accountUpdated ? "Status text pending" : "Profile pending after status", {
                        sync, stage, retryable, profileLimited
                    });
                    this.queueProfileCatchUp(targetStatus);
                    this.scheduleSyncWake();
                } else {
                    // Permanent profile error (validation/captcha). The status
                    // still changed; report once and stop retrying.
                    this.lastHandledStatus = targetStatus;
                    this.hudDismissedStatus = null;
                    const prefix = accountUpdated ? "Profile partially updated." : "Status changed; profile not updated.";
                    this.toast(`${prefix} ${details}`, { type: "error", timeout: 10000 });
                }
                return false;
            }
            if (options.request && wantsTarget) {
                options.request.strictHold = strictConsistency;
                if (!strictConsistency && profileLimited) {
                    // Legacy fallback: status may move now, profile catches up
                    // after the confirmed limit.
                    this.desiredStatus = targetStatus;
                    this.pendingStatusOnly = { status: targetStatus };
                    if (this.pendingStatusRequest === options.request) this.pendingStatusRequest = null;
                    this.lastHandledStatus = null;
                    this.debugLog("Profile limited; status fallback queued", { sync, status: targetStatus });
                    this.showStatusCooldown(targetStatus, { statusRequested: true });
                    return false;
                }
                if (profileLimited) {
                    // Server-directed waits do not spend a transient failure attempt.
                    options.request.attempts = Math.max(0, (options.request.attempts || 0) - 1);
                    options.request.waitingForProfile = true;
                    options.request.nextAttemptAt = Date.now()
                        + Math.max(1000, profileWait * 1000);
                    this.debugLog("Status request held after rate limit", {
                        sync, status: targetStatus,
                        cooldownSeconds: profileWait
                    });
                    this.showStatusCooldown(targetStatus);
                } else if (retryable) {
                    options.request.nextAttemptAt = Date.now() + 5000;
                    this.debugLog("Status request retry scheduled", { sync, status: targetStatus });
                } else {
                    options.request.permanentFailure = true;
                    this.lastHandledStatus = null;
                    this.hudDismissedStatus = null;
                    this.toast(`Could not update ${stage}. ${details}`, { type: "error", timeout: 10000 });
                }
                this.scheduleSyncWake();
                return false;
            }
            if (options.scheduled && wantsTarget) {
                const attempt = options.scheduledAttempt || 0;
                if (profileLimited || (retryable && attempt < 2)) {
                    const seconds = profileLimited
                        ? profileWait
                        : 5 * 3 ** attempt;
                    const fromStatus = this.getCurrentStatus() || this.lastObservedStatus || null;
                    this.scheduledStatus = {
                        status: targetStatus,
                        fromStatus,
                        dueAt: Date.now() + seconds * 1000,
                        attempt: profileLimited ? attempt : attempt + 1,
                        waitingForProfile: profileLimited
                    };
                    this.scheduleSyncWake();
                    this.debugLog("Scheduled status retry queued", { sync, seconds });
                    return false;
                }
                this.toast(`Could not update ${stage}. ${details}`, { type: "error", timeout: 10000 });
                return false;
            }
            if (automatic) {
                if (profileLimited) {
                    this.deferAutoSync(targetStatus, changePresence,
                        profileWait, options.autoAttempt || 0, true);
                    return false;
                }
                const attempt = Number(options.autoAttempt) || 0;
                if (retryable && attempt < 2) {
                    const delay = 5 * Math.pow(3, attempt);
                    this.deferAutoSync(targetStatus, changePresence, delay, attempt + 1);
                    this.debugLog("Automatic sync retry", { sync, attempt: attempt + 1, delaySeconds: delay });
                    return false;
                }
                // The presence is already correct for a detected change, so do
                // not let the next presence event start the same failing sync.
                if (this.getCurrentStatus() === targetStatus) this.lastHandledStatus = targetStatus;
            }
            const prefix = accountUpdated
                ? (stage === "status" ? "Profile saved; status failed." : "Profile saved; sync could not finish.")
                : `Could not update ${stage}.`;
            this.toast(`${prefix} ${details}`, { type: "error", timeout: 10000 });
            // Keep the prompt available for a manual retry. Never log account responses.
            try {
                if (automatic) return false;
                const cooldown = this.getSyncCooldownSeconds(targetStatus);
                this.showSyncHUD(targetStatus, cooldown, cooldown > 0, "Retry");
            } catch (promptError) {
                this.debugLog("Retry prompt failed", this.getErrorDiagnostics(promptError));
            }
            return false;
        } finally {
            if (runToken === this.syncRunToken) {
                this.syncInProgress = false;
                this.activeSyncStatus = null;
                this.setSyncBusy(false);
                // A status-only fallback/choice queued during the sync must
                // not wait for the next heartbeat.
                this.drainSyncQueues();
                this.scheduleSyncWake();
            }
        }
    }

    checkResponse(response) {
        if (!response || response.ok === false || response.status >= 400) {
            throw response || new Error("Discord returned no response. Try again.");
        }
    }

    getRateLimit(error) {
        let body = error?.body ?? error?.response?.body ?? error?.response?.text ?? error;
        if (typeof body === "string") {
            try { body = JSON.parse(body); } catch { body = null; }
        }
        body = body && typeof body === "object" ? body : {};
        const status = Number(error?.status ?? error?.response?.status);
        const headers = error?.headers ?? error?.response?.headers;
        const header = name => typeof headers?.get === "function" ? headers.get(name)
            : Object.entries(headers || {}).find(([key]) => key.toLowerCase() === name)?.[1];
        const retryAfter = [body.retry_after, body.retryAfter, error?.retryAfter, header("retry-after"),
            header("x-ratelimit-reset-after")]
            .map(Number).find(value => Number.isFinite(value) && value > 0) || 0;
        const includesRateCode = node => !!node && typeof node === "object"
            && (typeof node.code === "string" && node.code.includes("RATE_LIMIT")
                || Object.values(node).some(includesRateCode));
        return {
            status, body, retryAfter,
            limited: status === 429 || includesRateCode(body.errors),
            global: body.global === true || header("x-ratelimit-global") === "true" || header("x-ratelimit-scope") === "global"
        };
    }

    rememberRateLimit(error, route) {
        const limit = this.getRateLimit(error);
        if (!limit.limited || error?.blockedByGlobal || this.seenRateLimitErrors.has(error)) return limit;
        if (typeof error === "object" && error !== null) this.seenRateLimitErrors.add(error);
        const now = Date.now();
        if (limit.global) {
            this.globalCooldownUntil = Math.max(this.globalCooldownUntil, now + (limit.retryAfter || 60) * 1000);
            this.settingsCooldownUntil = Math.max(this.settingsCooldownUntil, this.globalCooldownUntil);
            this.debugLog("Global Discord rate limit", { retryAfterSeconds: limit.retryAfter || null });
        } else if (route === "status") {
            this.settingsCooldownUntil = Math.max(this.settingsCooldownUntil, now + (limit.retryAfter || 5) * 1000);
            this.debugLog("Status route rate limited", { retryAfterSeconds: limit.retryAfter || null });
        } else if (route === "profile") {
            const wait = limit.retryAfter * 1000 || Math.max(this.estimateProfileCooldownMs(),
                Math.min(this.RATE_LIMIT_WINDOW_MS, this.estimatedCooldownMs * 2));
            const until = now + Math.ceil(wait);
            if (limit.status === 429) this.sharedProfileCooldownUntil = Math.max(this.sharedProfileCooldownUntil, until);
            if (until >= this.serverCooldownUntil) {
                this.serverCooldownUntil = until;
                this.serverCooldownEstimated = !limit.retryAfter;
                this.estimatedCooldownMs = limit.retryAfter ? 0 : wait;
            }
            if (!limit.retryAfter) this.debugLog("Cooldown estimated", { seconds: Math.ceil(wait / 1000) });
        } else return limit;
        this.saveProfileCooldown();
        this.scheduleSyncWake();
        return limit;
    }

    isRetryableSyncError(error) {
        const { status, limited } = this.getRateLimit(error);
        return limited || !Number.isFinite(status) || status <= 0 || status >= 500;
    }

    describeSyncError(error, options = {}) {
        const { body, limited, retryAfter } = this.rememberRateLimit(error, options.route || "profile");
        if (limited) return retryAfter > 0 ? `Try again in ${Math.ceil(retryAfter)} seconds.`
            : "Discord is limiting changes. Please try again later.";
        if (body.captcha_key || body.code === 60003) return "Finish verification in Discord’s profile settings, then try again.";
        const messages = [];
        const collect = (node) => {
            if (!node || typeof node !== "object") return;
            if (Array.isArray(node._errors)) {
                for (const item of node._errors) if (typeof item.message === "string") messages.push(item.message);
            }
            for (const [key, value] of Object.entries(node)) if (key !== "_errors") collect(value);
        };
        collect(body.errors);
        return messages.slice(0, 3).join(" ") || body.message || error?.message || "Discord rejected the change. Try again in profile settings.";
    }

    setSyncBusy(busy) {
        this.hudElement?.querySelectorAll("button").forEach(button => { button.disabled = busy; });
        const button = this.hudElement?.querySelector("#sts-hud-bypass");
        if (button) button.textContent = busy ? "Syncing…" : "Sync now";
    }

    changeSyncMode(automatic) {
        this.settings.manualSyncMode = !automatic;
        this.pendingAutoSync = null;
        this.hudDismissedStatus = null;
        this.saveSettings();
        this.hideSyncHUD();
        this.debugLog("Sync mode changed", { automatic });
        const request = this.pendingStatusRequest;
        if (!automatic && request) {
            this.pendingStatusRequest = null;
            this.closeCooldownDialog();
            if (!request.presenceApplied) {
                void this.applyStatusOnly(request.status, { includeText: false });
                return;
            }
        }
        if (!this.pendingStatusOnly && !this.scheduledStatus) {
            this.onDetectedStatusEvent(this.getCurrentStatus(), "Mode changed", { force: true });
        }
    }

    profileSaved(statusKey, field = null) {
        this.saveSettings();
        this.debugLog("Preset saved", { status: statusKey, field });
        if (field && !this.syncFieldEnabled(statusKey, field)) {
            // Keep the value saved, but do not burn a profile write for a
            // field that this status is configured not to apply.
            this.debugLog("Preset saved; field disabled", { status: statusKey, field });
            return;
        }
        this.hudDismissedStatus = null;
        if (!this.settings.manualSyncMode) {
            const current = this.desiredStatus || this.getCurrentStatus();
            const queued = this.pendingStatusTarget();
            if (queued && queued !== current) {
                // A profile edit is not a status change. Do not let it replace
                // a status/profile pair that is waiting for a cooldown.
                this.debugLog("Preset saved; queued status kept", { edited: statusKey, queued });
                return;
            }
            if (current === statusKey) this.onDetectedStatusEvent(statusKey, "Preset edited", { force: true,
                changePresence: this.pendingAutoSync?.changePresence ?? false });
            return;
        }
        const cooldown = this.getSyncCooldownSeconds(statusKey);
        this.showSyncHUD(statusKey, cooldown, cooldown > 0, "Profile saved", true);
    }

    /* -------------------------------------------------------------
     * Draggable and Minimizable Live Sync HUD
     * ------------------------------------------------------------- */
    showSyncHUD(targetStatus, cooldownSecs, isRateLimited, reasonLabel, force = false) {
        if (!force && !this.settings.showSyncHUD) return;
        cooldownSecs = this.getSyncCooldownSeconds(targetStatus);
        isRateLimited = cooldownSecs > 0;
        if (this.hudMessageTimer) {
            clearTimeout(this.hudMessageTimer);
            this.hudMessageTimer = null;
        }

        this.hudTargetStatus = targetStatus;
        this.hudRemainingSeconds = cooldownSecs;
        this.hudIsRateLimited = isRateLimited;

        if (this.hudCountdownInterval) {
            clearInterval(this.hudCountdownInterval);
            this.hudCountdownInterval = null;
        }

        const statusColors = {
            online: "#3ba55c",
            idle: "#faa81a",
            dnd: "#ed4245",
            invisible: "#747f8d"
        };
        const statusNames = {
            online: "ONLINE",
            idle: "IDLE / AWAY",
            dnd: "DO NOT DISTURB",
            invisible: "INVISIBLE"
        };

        const activeColor = statusColors[targetStatus] || "#5865f2";

        this.ensureHUDStyles();
        if (!this.hudElement) {
            this.hudElement = document.createElement("div");
            this.hudElement.id = "sts-sync-hud";
            document.body.appendChild(this.hudElement);
            this.makeDraggable(this.hudElement);
        }

        if (this.settings.hudPosition && this.settings.hudPosition.left && this.settings.hudPosition.top) {
            this.hudElement.style.left = this.settings.hudPosition.left;
            this.hudElement.style.top = this.settings.hudPosition.top;
            this.hudElement.style.bottom = "auto";
            this.hudElement.style.right = "auto";
        }

        const formatTime = (secs) => {
            const m = Math.floor(secs / 60);
            const s = secs % 60;
            return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
        };

        this.hudElement.style.setProperty("--sts-accent", activeColor);

        if (isRateLimited && cooldownSecs > 0) {
            this.hudCountdownInterval = setInterval(() => {
                this.hudRemainingSeconds--;
                const timeSpan = this.hudElement?.querySelector("#sts-hud-time");
                if (this.hudRemainingSeconds <= 0) {
                    clearInterval(this.hudCountdownInterval);
                    this.hudCountdownInterval = null;
                    this.hudIsRateLimited = false;
                    if (timeSpan) timeSpan.innerText = "Ready";
                } else if (timeSpan) {
                    timeSpan.innerText = formatTime(this.hudRemainingSeconds);
                }
            }, 1000);
        }

        if (this.hudIsMinimized) {
            this.renderMinimizedHUD(activeColor, targetStatus);
            return;
        }

        const subText = isRateLimited
            ? `Sync ready in <b id="sts-hud-time">${formatTime(this.hudRemainingSeconds)}</b>`
            : `Apply your ${statusNames[targetStatus]} profile`;

        this.hudElement.innerHTML = `
            <div class="sts-hud-dot"></div>
            <div class="sts-hud-copy">
                <div class="sts-hud-heading">
                    <span class="sts-hud-title">${statusNames[targetStatus]}</span>
                    <div class="sts-hud-selectors">
                        <button class="sts-hud-mini-btn" data-st="online" aria-label="Online" title="Online"></button>
                        <button class="sts-hud-mini-btn" data-st="idle" aria-label="Idle" title="Idle"></button>
                        <button class="sts-hud-mini-btn" data-st="dnd" aria-label="Do Not Disturb" title="Do Not Disturb"></button>
                        <button class="sts-hud-mini-btn" data-st="invisible" aria-label="Invisible" title="Invisible"></button>
                    </div>
                </div>
                <div class="sts-hud-subtitle">${subText}</div>
            </div>
            <button class="sts-hud-btn" id="sts-hud-bypass">Sync now</button>
            <button class="sts-hud-icon-btn" id="sts-hud-minimize" aria-label="Minimize" title="Minimize">−</button>
            <button class="sts-hud-icon-btn" id="sts-hud-dismiss" aria-label="Dismiss" title="Dismiss">×</button>
        `;

        const bypassBtn = this.hudElement.querySelector("#sts-hud-bypass");
        const minBtn = this.hudElement.querySelector("#sts-hud-minimize");
        const dismissBtn = this.hudElement.querySelector("#sts-hud-dismiss");

        minBtn.addEventListener("click", () => {
            this.hudIsMinimized = true;
            this.renderMinimizedHUD(activeColor, targetStatus);
        });

        dismissBtn.addEventListener("click", () => {
            this.hudDismissedStatus = this.hudTargetStatus;
            this.hideSyncHUD();
        });

        bypassBtn.addEventListener("click", () => {
            this.handleSyncNowClick(this.hudTargetStatus, this.hudIsRateLimited);
        });

        this.hudElement.querySelectorAll(".sts-hud-mini-btn").forEach(btn => {
            const selected = btn.getAttribute("data-st") === targetStatus;
            btn.setAttribute("aria-pressed", String(selected));
            btn.addEventListener("click", (e) => {
                const chosen = e.target.getAttribute("data-st");
                this.showSyncHUD(chosen, this.hudRemainingSeconds, this.hudIsRateLimited, "Manual Selection");
            });
        });

    }

    renderMinimizedHUD(activeColor, targetStatus) {
        this.hudElement.style.setProperty("--sts-accent", activeColor);
        this.hudElement.innerHTML = `
            <div class="sts-hud-compact">
                <div class="sts-hud-dot"></div>
                <span class="sts-hud-title">${targetStatus}</span>
                <button class="sts-hud-btn" id="sts-hud-bypass">Sync</button>
                <button class="sts-hud-icon-btn" id="sts-hud-expand" aria-label="Expand" title="Expand">+</button>
            </div>
        `;

        this.hudElement.querySelector("#sts-hud-expand").addEventListener("click", () => {
            this.hudIsMinimized = false;
            this.showSyncHUD(this.hudTargetStatus, this.hudRemainingSeconds, this.hudIsRateLimited, "Expanded");
        });

        this.hudElement.querySelector("#sts-hud-bypass").addEventListener("click", () => {
            this.handleSyncNowClick(this.hudTargetStatus, this.hudIsRateLimited);
        });
    }

    makeDraggable(el) {
        let isDragging = false;
        let startX, startY, initialLeft, initialTop;

        el.addEventListener("mousedown", (e) => {
            if (e.target.closest("button") || e.target.closest(".sts-hud-mini-btn")) return;

            isDragging = true;
            startX = e.clientX;
            startY = e.clientY;

            const rect = el.getBoundingClientRect();
            initialLeft = rect.left;
            initialTop = rect.top;

            el.style.bottom = "auto";
            el.style.right = "auto";
            el.style.left = `${initialLeft}px`;
            el.style.top = `${initialTop}px`;

            const onMouseMove = (moveEvent) => {
                if (!isDragging) return;
                const deltaX = moveEvent.clientX - startX;
                const deltaY = moveEvent.clientY - startY;

                let newLeft = Math.max(10, Math.min(window.innerWidth - el.offsetWidth - 10, initialLeft + deltaX));
                let newTop = Math.max(10, Math.min(window.innerHeight - el.offsetHeight - 10, initialTop + deltaY));

                el.style.left = `${newLeft}px`;
                el.style.top = `${newTop}px`;
            };

            const onMouseUp = () => {
                if (isDragging) {
                    isDragging = false;
                    this.settings.hudPosition = {
                        left: el.style.left,
                        top: el.style.top
                    };
                    this.saveSettings();
                }
                window.removeEventListener("mousemove", onMouseMove);
                window.removeEventListener("mouseup", onMouseUp);
            };

            window.addEventListener("mousemove", onMouseMove);
            window.addEventListener("mouseup", onMouseUp);
        });
    }

    handleSyncNowClick(targetStatus) {
        return this.executeFullSync(targetStatus);
    }

    flashHUDMessage(message, color = "#3ba55c") {
        if (!this.settings.showSyncHUD) {
            this.hideSyncHUD();
            return;
        }
        this.ensureHUDStyles();
        if (this.hudMessageTimer) clearTimeout(this.hudMessageTimer);
        if (this.hudCountdownInterval) {
            clearInterval(this.hudCountdownInterval);
            this.hudCountdownInterval = null;
        }
        if (!this.hudElement) {
            this.hudElement = document.createElement("div");
            this.hudElement.id = "sts-sync-hud";
            document.body.appendChild(this.hudElement);
            this.makeDraggable(this.hudElement);
        }

        this.hudElement.innerHTML = `
            <div class="sts-hud-compact">
                <div class="sts-hud-dot"></div>
                <span class="sts-hud-title">${this.escapeHTML(message)}</span>
            </div>
        `;
        this.hudElement.style.setProperty("--sts-accent", color);

        this.hudMessageTimer = setTimeout(() => {
            this.hudMessageTimer = null;
            this.hideSyncHUD();
        }, 2500);
    }

    hideSyncHUD() {
        if (this.hudMessageTimer) {
            clearTimeout(this.hudMessageTimer);
            this.hudMessageTimer = null;
        }
        if (this.hudCountdownInterval) {
            clearInterval(this.hudCountdownInterval);
            this.hudCountdownInterval = null;
        }
        if (this.hudElement) {
            this.hudElement.remove();
            this.hudElement = null;
        }
    }

    ensureHUDStyles() {
        if (this.hudStylesElement?.isConnected) return;
        this.hudStylesElement = document.createElement("style");
        this.hudStylesElement.id = "sts-hud-styles";
        this.hudStylesElement.textContent = `
            #sts-sync-hud { --sts-accent:#5865f2; position:fixed; z-index:99999; right:24px; bottom:24px; display:flex; align-items:center; gap:12px; max-width:min(560px, calc(100vw - 32px)); padding:12px 14px; color:#f2f3f5; background:#2b2d31; border:1px solid #3f4147; border-left:3px solid var(--sts-accent); border-radius:8px; box-shadow:0 8px 24px #0008; font:13px/1.35 var(--font-primary, "gg sans", sans-serif); user-select:none; cursor:move; }
            #sts-sync-hud .sts-hud-dot { width:10px; height:10px; flex:0 0 auto; border-radius:50%; background:var(--sts-accent); }
            #sts-sync-hud .sts-hud-copy { min-width:0; }
            #sts-sync-hud .sts-hud-heading, #sts-sync-hud .sts-hud-compact { display:flex; align-items:center; gap:9px; }
            #sts-sync-hud .sts-hud-title { color:var(--sts-accent); font-weight:700; white-space:nowrap; }
            #sts-sync-hud .sts-hud-subtitle { color:#b5bac1; margin-top:3px; font-size:12px; }
            #sts-sync-hud #sts-hud-time { color:#fff; }
            #sts-sync-hud .sts-hud-selectors { display:flex; gap:6px; }
            #sts-sync-hud .sts-hud-mini-btn { width:12px; height:12px; padding:0; border:0; border-radius:50%; cursor:pointer; background:#80848e; }
            #sts-sync-hud .sts-hud-mini-btn[data-st="online"] { background:#23a55a; }
            #sts-sync-hud .sts-hud-mini-btn[data-st="idle"] { background:#f0b232; }
            #sts-sync-hud .sts-hud-mini-btn[data-st="dnd"] { background:#f23f43; }
            #sts-sync-hud .sts-hud-mini-btn[data-st="invisible"] { background:#80848e; }
            #sts-sync-hud .sts-hud-mini-btn:hover { outline:2px solid #fff; outline-offset:2px; }
            #sts-sync-hud .sts-hud-btn { padding:8px 12px; border:0; border-radius:4px; background:var(--sts-accent); color:#fff; font-weight:600; white-space:nowrap; cursor:pointer; }
            #sts-sync-hud button:disabled { opacity:.6; cursor:wait; }
            #sts-sync-hud .sts-hud-btn:hover { filter:brightness(1.1); }
            #sts-sync-hud .sts-hud-icon-btn { padding:4px; border:0; background:transparent; color:#b5bac1; font-size:17px; cursor:pointer; }
            #sts-sync-hud .sts-hud-icon-btn:hover { color:#fff; }
            @media (max-width:560px) { #sts-sync-hud { left:12px !important; right:12px; bottom:12px; max-width:none; gap:8px; } #sts-sync-hud .sts-hud-selectors { display:none; } }
        `;
        document.head.appendChild(this.hudStylesElement);
    }

    /* -------------------------------------------------------------
     * Image Processing (Canvas for PNG/JPG, Raw Base64 for GIFs)
     * ------------------------------------------------------------- */
    processImageUpload(file, callback) {
        if (file.type === "image/gif") {
            if (file.size > 8 * 1024 * 1024) {
                this.toast("GIF exceeds Discord's 8MB avatar limit", { type: "error" });
                return;
            }
            const reader = new FileReader();
            reader.onload = (e) => {
                callback(e.target.result);
            };
            reader.onerror = () => {
                this.toast("Could not read that GIF file.", { type: "error" });
            };
            reader.readAsDataURL(file);
            return;
        }

        const reader = new FileReader();
        reader.onload = (e) => {
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement("canvas");
                const size = 256;
                canvas.width = size;
                canvas.height = size;
                const ctx = canvas.getContext("2d");

                const minSide = Math.min(img.width, img.height);
                const sx = (img.width - minSide) / 2;
                const sy = (img.height - minSide) / 2;
                ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

                const dataUrl = canvas.toDataURL("image/png", 0.9);
                callback(dataUrl);
            };
            img.onerror = () => {
                this.toast("Could not load that image. Choose a PNG, JPG, or GIF.", { type: "error" });
            };
            img.src = e.target.result;
        };
        reader.onerror = () => {
            this.toast("Could not read that image file.", { type: "error" });
        };
        reader.readAsDataURL(file);
    }

    /* -------------------------------------------------------------
     * Settings Panel UI
     * ------------------------------------------------------------- */
    escapeHTML(value) {
        return String(value ?? "").replace(/[&<>"']/g, (char) => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
        })[char]);
    }

    openTextEditor(title, currentValue, maxLength, onSave) {
        this.activeEditorElement?.remove();
        const label = title.toLowerCase();

        const overlay = document.createElement("dialog");
        overlay.className = "sts-editor-dialog";
        Object.assign(overlay.style, {
            position: "fixed", inset: "0", zIndex: "1000001", display: "grid",
            placeItems: "center", boxSizing: "border-box", width: "100vw", height: "100vh",
            maxWidth: "none", maxHeight: "none", margin: "0", padding: "20px",
            border: "0", background: "rgba(0, 0, 0, .72)", color: "inherit"
        });

        const dialog = document.createElement("div");
        dialog.setAttribute("role", "dialog");
        dialog.setAttribute("aria-modal", "true");
        dialog.setAttribute("aria-label", label);
        Object.assign(dialog.style, {
            width: "min(420px, 100%)", boxSizing: "border-box", padding: "20px",
            border: "1px solid #3f4147", borderRadius: "8px", background: "#313338",
            color: "#f2f3f5", boxShadow: "0 16px 48px #0009", font: "14px/1.4 var(--font-primary, 'gg sans', sans-serif)"
        });

        const heading = document.createElement("h2");
        heading.textContent = label;
        Object.assign(heading.style, { margin: "0 0 12px", fontSize: "18px" });

        const input = document.createElement("input");
        input.type = "text";
        input.autofocus = true;
        input.value = currentValue || "";
        input.maxLength = maxLength;
        input.setAttribute("aria-label", label);
        input.placeholder = label;
        input.autocapitalize = "off";
        Object.assign(input.style, {
            width: "100%", boxSizing: "border-box", padding: "11px 12px", borderRadius: "4px",
            border: "1px solid #1e1f22", outline: "none", background: "#1e1f22",
            color: "#f2f3f5", font: "inherit", userSelect: "text"
        });

        const actions = document.createElement("div");
        Object.assign(actions.style, { display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "16px" });
        const makeButton = (label, primary, callback) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = label;
            Object.assign(button.style, {
                padding: "8px 14px", border: "0", borderRadius: "4px", cursor: "pointer",
                background: primary ? "#5865f2" : "#4e5058", color: "#fff", fontWeight: "600"
            });
            button.addEventListener("click", callback);
            return button;
        };

        const close = () => {
            if (overlay.open) overlay.close();
            overlay.remove();
            if (this.activeEditorElement === overlay) this.activeEditorElement = null;
        };
        const save = () => {
            const validationMessage = onSave(input.value);
            if (typeof validationMessage === "string") {
                input.setCustomValidity(validationMessage);
                input.reportValidity();
                return;
            }
            close();
        };
        input.addEventListener("input", () => input.setCustomValidity(""));
        actions.append(
            makeButton("cancel", false, close),
            makeButton("save", true, save)
        );
        dialog.append(heading, input, actions);
        overlay.appendChild(dialog);
        overlay.addEventListener("click", event => {
            if (event.target === overlay) close();
        });
        overlay.addEventListener("cancel", event => {
            event.preventDefault();
            close();
        });
        overlay.addEventListener("keydown", event => {
            event.stopPropagation();
            if (event.key === "Escape") {
                event.preventDefault();
                close();
            } else if (event.key === "Enter") {
                event.preventDefault();
                save();
            }
        });
        this.activeEditorElement = overlay;
        document.body.appendChild(overlay);
        if (typeof overlay.showModal === "function") overlay.showModal();
        requestAnimationFrame(() => {
            input.focus({ preventScroll: true });
            input.select();
        });
    }

    getProfileHint() {
        return this.settings.manualSyncMode
            ? "Save your edits, then close settings and choose sync now."
            : "Saved edits apply automatically when that status is active.";
    }

    getCollectibleConfig(kind) {
        return kind === "decoration"
            ? {
                field: "avatarDecorationSku",
                list: "decorations",
                label: "Avatar decoration",
                clearLabel: "no decoration"
            }
            : {
                field: "nameplateSku",
                list: "nameplates",
                label: "Nameplate",
                clearLabel: "no nameplate"
            };
    }

    getCurrentCollectibleSku(kind) {
        try {
            const user = this.getModules().UserStore?.getCurrentUser();
            return kind === "decoration" ? this.getUserDecorationSku(user) : this.getUserNameplateSku(user);
        } catch {
            return null;
        }
    }

    renderCollectibleSelect(select, kind, statusKey) {
        const config = this.getCollectibleConfig(kind);
        const profile = this.settings.profiles?.[statusKey] || {};
        const own = this.hasOwn(profile, config.field) && profile[config.field] !== undefined;
        const saved = own ? this.normalizeSku(profile[config.field]) : undefined;
        const current = this.getCurrentCollectibleSku(kind);
        const items = Array.isArray(this.ownedCollectibles?.[config.list])
            ? this.ownedCollectibles[config.list] : [];
        const options = [
            { value: "__unset__", label: "leave unchanged" },
            { value: "__clear__", label: config.clearLabel }
        ];
        const seen = new Set(options.map(option => option.value));
        for (const item of items) {
            if (seen.has(item.sku)) continue;
            seen.add(item.sku);
            options.push({
                value: item.sku,
                label: `${item.name}${item.sku === current ? " (current)" : ""}`
            });
        }
        if (current && !seen.has(current)) {
            seen.add(current);
            options.push({ value: current, label: `current (${current})` });
        }
        if (saved && !seen.has(saved)) {
            seen.add(saved);
            options.push({ value: saved, label: `saved (${saved})` });
        }
        select.innerHTML = options.map(option =>
            `<option value="${this.escapeHTML(option.value)}">${this.escapeHTML(option.label)}</option>`).join("");
        if (!own) select.value = "__unset__";
        else if (saved === null) select.value = "__clear__";
        else if (saved) select.value = saved;
        else select.value = "__unset__";
    }

    updateCollectiblePreset(statusKey, field, value) {
        const profile = this.settings.profiles?.[statusKey];
        if (!profile) return;
        if (value === "__unset__") delete profile[field];
        else if (value === "__clear__") profile[field] = null;
        else profile[field] = value;
        this.profileSaved(statusKey, field === "avatarDecorationSku" ? "avatarDecoration" : "nameplate");
    }

    renderCollectiblePreview(preview, kind, statusKey) {
        if (!preview) return;
        const config = this.getCollectibleConfig(kind);
        const saved = this.normalizeSku(this.settings.profiles?.[statusKey]?.[config.field]);
        if (!saved) {
            preview.textContent = "";
            return;
        }
        const items = Array.isArray(this.ownedCollectibles?.[config.list]) ? this.ownedCollectibles[config.list] : [];
        const item = items.find(entry => entry.sku === saved);
        const active = saved === this.getCurrentCollectibleSku(kind);
        const label = item?.name ? `${item.name} · sku ${saved}` : `sku ${saved}`;
        preview.textContent = active ? `${label} · currently active` : label;
    }

    openCollectibleEditor(statusKey, kind, select) {
        const config = this.getCollectibleConfig(kind);
        const profile = this.settings.profiles?.[statusKey];
        if (!profile) return;
        const currentValue = this.hasOwn(profile, config.field) ? profile[config.field] : "";
        this.openTextEditor(`${config.label} SKU`, currentValue, 32, value => {
            const sku = value.trim();
            if (sku && !/^\d+$/.test(sku)) {
                return "enter a numeric sku, or leave the field blank";
            }
            if (sku) profile[config.field] = sku;
            else delete profile[config.field];
            this.renderCollectibleSelect(select, kind, statusKey);
            this.renderCollectiblePreview(select.parentElement?.querySelector(".sts-collectible-preview"), kind, statusKey);
            this.profileSaved(statusKey, config.field === "avatarDecorationSku" ? "avatarDecoration" : "nameplate");
        });
    }

    getSettingsPanel() {
        const panel = document.createElement("div");
        panel.className = "sts-panel";

        panel.innerHTML = `
            <style>
                .sts-panel { container-type: inline-size; padding: 16px; color: #dbdee1; font: 14px/1.45 var(--font-primary, "gg sans", "Helvetica Neue", sans-serif); text-transform: lowercase; }
                .sts-section { margin-bottom: 24px; padding-bottom: 18px; border-bottom: 1px solid #3f4147; }
                .sts-title { font-size: 16px; font-weight: 700; margin-bottom: 12px; color: #f2f3f5; }
                .sts-switch-row { display: flex; align-items: center; justify-content: space-between; gap: 18px; margin-bottom: 8px; background: #2b2d31; padding: 12px 14px; border-radius: 8px; }
                .sts-switch-info { min-width: 0; }
                .sts-switch-title { font-weight: 600; color: #fff; font-size: 14px; }
                .sts-switch-desc { font-size: 12px; color: #b5bac1; margin-top: 2px; line-height: 1.4; }
                .sts-switch-row input[type=checkbox] { accent-color: #5865f2; width: 18px; height: 18px; flex: 0 0 auto; }
                .sts-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
                @container (max-width: 479px) { .sts-grid { grid-template-columns: minmax(0, 1fr); } }
                .sts-card { position: relative; min-width: 0; background: #2b2d31; border-radius: 8px; padding: 14px; border: 1px solid #3f4147; }
                .sts-card-header { font-size: 15px; font-weight: 700; margin-bottom: 12px; display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
                .sts-card-heading { display: flex; align-items: center; gap: 8px; min-width: 0; }
                .sts-fields-menu { position: relative; margin-left: auto; }
                .sts-fields-trigger { display: inline-flex; align-items: center; gap: 6px; list-style: none; user-select: none; }
                .sts-fields-trigger::-webkit-details-marker { display: none; }
                .sts-fields-trigger::marker { content: ""; }
                .sts-fields-count { color: #c7ccd4; font-size: 10px; font-weight: 700; background: #1e1f22; border-radius: 999px; padding: 1px 6px; }
                .sts-fields-popover { position: absolute; top: calc(100% + 6px); right: 0; z-index: 80; width: min(230px, calc((100cqw - 12px) / 2 - 8px)); box-sizing: border-box; padding: 12px; border: 1px solid #3f4147; border-radius: 8px; background: #232428; color: #f2f3f5; box-shadow: 0 12px 32px #0009; text-align: left; }
                @container (max-width: 479px) { .sts-fields-popover { width: min(230px, calc(100cqw - 30px)); } }
                .sts-fields-title { margin-bottom: 6px; color: #b5bac1; font-size: 11px; font-weight: 700; }
                .sts-field-option { display: flex; align-items: center; gap: 8px; padding: 4px 2px; border-radius: 4px; font-size: 12px; font-weight: 500; color: #dbdee1; cursor: pointer; }
                .sts-field-option:hover { background: #2b2d31; }
                .sts-field-option input[type=checkbox] { accent-color: #5865f2; width: 15px; height: 15px; flex: 0 0 auto; }
                .sts-fields-actions { display: flex; gap: 6px; margin-top: 8px; }
                .sts-fields-note { margin-top: 8px; color: #8e9297; font-size: 10px; line-height: 1.35; }
                .sts-field-off { opacity: .55; }
                .sts-input-group { margin-bottom: 10px; transition: opacity .15s ease; }
                .sts-input-group:last-child { margin-bottom: 0; }
                .sts-profile-field { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 10px; }
                .sts-profile-actions { display: flex; flex-wrap: wrap; gap: 6px; }
                .sts-profile-value { flex: 1 1 80px; min-width: 0; color: #f2f3f5; overflow-wrap: anywhere; }
                .sts-profile-value, .sts-select, .sts-select option, .sts-collectible-preview, .sts-panel textarea { text-transform: none; }
                .sts-profile-empty { color: #80848e; font-style: italic; }
                .sts-label { font-size: 12px; font-weight: 600; color: #b9bbbe; margin-bottom: 4px; display: block; }
                .sts-input { width: 100%; box-sizing: border-box; background: #1e1f22; border: 1px solid #1e1f22; border-radius: 4px; padding: 9px 10px; color: #f2f3f5; font-size: 13px; pointer-events: auto; user-select: text; cursor: text; }
                .sts-input:focus { outline: 1px solid #5865f2; border-color: #5865f2; }
                .sts-select { width: 100%; box-sizing: border-box; background: #1e1f22; border: 1px solid #1e1f22; border-radius: 4px; padding: 8px 9px; color: #f2f3f5; font-size: 12px; cursor: pointer; pointer-events: auto; }
                .sts-select:focus { outline: 1px solid #5865f2; border-color: #5865f2; }
                .sts-collectible-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; margin-bottom: 4px; }
                .sts-collectible-header .sts-label { margin-bottom: 0; }
                .sts-collectible-preview { color: #8e9297; font-size: 11px; margin-top: 5px; overflow-wrap: anywhere; }
                .sts-collectible-preview:empty { display: none; }
                .sts-btn:disabled { opacity: .6; cursor: default; }
                .sts-avatar-wrapper { position: relative; flex: 0 0 56px; height: 56px; }
                .sts-pfp-preview { width: 50px; height: 50px; border-radius: 50%; object-fit: cover; position: absolute; top: 3px; left: 3px; background: #202225; border: 2px solid #5865f2; }
                .sts-pfp-row { display: flex; align-items: center; gap: 10px; margin-top: 8px; }
                .sts-btn { background: #5865f2; color: #fff; border: none; border-radius: 4px; padding: 8px 12px; font-size: 12px; cursor: pointer; font-weight: 600; text-transform: lowercase; }
                .sts-btn:hover { background: #4752c4; }
                .sts-btn-small { padding: 5px 8px; font-size: 11px; }
                .sts-edit-btn { flex: 0 0 auto; padding: 6px 10px; background: #4e5058; }
                .sts-btn-secondary { background: #4f545c; }
                .sts-btn-secondary:hover { background: #3c4046; }
                .sts-btn-danger { background: #ed4245; }
                .sts-btn-danger:hover { background: #c03537; }
            </style>

            <div class="sts-section">
                <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px;">
                    <div class="sts-title" style="margin-bottom: 0;">Profiles</div>
                    <button type="button" class="sts-btn sts-btn-secondary" id="sts-refresh-collectibles">Refresh owned items</button>
                </div>
                <div class="sts-switch-desc" id="sts-collectibles-status" style="margin: 0 0 12px;">Owned decorations and nameplates load from Discord.</div>
                <div class="sts-switch-desc sts-profile-hint" style="margin: 0 0 12px;">${this.getProfileHint()}</div>
                <div class="sts-grid" id="sts-cards-container"></div>
            </div>

            <div class="sts-section">
                <div class="sts-title">Sync settings</div>

                <div class="sts-switch-row" style="background: rgba(88, 101, 242, 0.1); border: 1px solid rgba(88, 101, 242, 0.3);">
                    <div class="sts-switch-info">
                        <label class="sts-switch-title" for="sts-autosync">Automatic profiles</label>
                        <div class="sts-switch-desc">Match your status. Wait during cooldowns.</div>
                    </div>
                    <input type="checkbox" id="sts-autosync" ${!this.settings.manualSyncMode ? "checked" : ""}>
                </div>

                <div class="sts-switch-row">
                    <div class="sts-switch-info">
                        <label class="sts-switch-title" for="sts-strict">Keep status and profile in sync</label>
                        <div class="sts-switch-desc">During profile rate limits, hold the last matched status/profile and apply only the newest choice when Discord allows it.</div>
                    </div>
                    <input type="checkbox" id="sts-strict" ${this.settings.strictProfileMatching !== false ? "checked" : ""}>
                </div>

                <div class="sts-switch-row">
                    <div class="sts-switch-info">
                        <div class="sts-switch-title">Idle AFK after</div>
                    <div class="sts-switch-desc">Minutes without activity. Default: 10.</div>
                    </div>
                    <input type="number" id="sts-afkminutes" min="1" max="60" value="${this.settings.customAfkMinutes || 10}" style="width: 60px; background:#202225; border:1px solid rgba(255,255,255,0.1); color:#fff; padding:6px; border-radius:4px; text-align:center;">
                </div>

                <div class="sts-switch-row">
                    <div class="sts-switch-info">
                        <div class="sts-switch-title">Show manual prompt</div>
                        <div class="sts-switch-desc">Used when automatic profiles is off.</div>
                    </div>
                    <input type="checkbox" id="sts-synchud" ${this.settings.showSyncHUD ? "checked" : ""}>
                </div>

                <div class="sts-switch-row">
                    <div class="sts-switch-info">
                        <label class="sts-switch-title" for="sts-invisible-close">Set Invisible on close</label>
                        <div class="sts-switch-desc">Switch to Invisible and apply your Invisible profile when closing Discord.</div>
                    </div>
                    <input type="checkbox" id="sts-invisible-close" ${this.settings.invisibleOnClose !== false ? "checked" : ""}>
                </div>
            </div>

            <div class="sts-section">
                <div class="sts-title">Apply per status</div>
                <div class="sts-switch-desc" style="margin: -4px 0 10px;">Global field switches. Each status card also has a Fields menu for its own choices.</div>
                <div class="sts-switch-row">
                    <div class="sts-switch-info">
                        <div class="sts-switch-title">Profile picture</div>
                        <div class="sts-switch-desc">Use each status profile's avatar.</div>
                    </div>
                    <input type="checkbox" id="sts-sync-avatar" ${this.settings.syncAvatar ? "checked" : ""}>
                </div>
                <div class="sts-switch-row">
                    <div class="sts-switch-info">
                        <div class="sts-switch-title">Display name</div>
                        <div class="sts-switch-desc">Use each status profile's display name.</div>
                    </div>
                    <input type="checkbox" id="sts-sync-name" ${this.settings.syncDisplayName ? "checked" : ""}>
                </div>
                <div class="sts-switch-row">
                    <div class="sts-switch-info">
                        <div class="sts-switch-title">Avatar decoration / border</div>
                        <div class="sts-switch-desc">Use each status profile's global avatar decoration.</div>
                    </div>
                    <input type="checkbox" id="sts-sync-decoration" ${this.settings.syncAvatarDecoration ? "checked" : ""}>
                </div>
                <div class="sts-switch-row">
                    <div class="sts-switch-info">
                        <div class="sts-switch-title">Nameplate</div>
                        <div class="sts-switch-desc">Use each status profile's global nameplate.</div>
                    </div>
                    <input type="checkbox" id="sts-sync-nameplate" ${this.settings.syncNameplate ? "checked" : ""}>
                </div>
                <div class="sts-switch-row">
                    <div class="sts-switch-info">
                        <div class="sts-switch-title">Status message</div>
                        <div class="sts-switch-desc">Use each status profile's custom status text.</div>
                    </div>
                    <input type="checkbox" id="sts-sync-status" ${this.settings.syncStatusMessage ? "checked" : ""}>
                </div>
            </div>

            <div class="sts-section" style="border-bottom:none;">
                <div class="sts-title">Troubleshooting</div>
                <div class="sts-switch-row">
                    <div class="sts-switch-info">
                        <label class="sts-switch-title" for="sts-debug">Debug logging</label>
                        <div class="sts-switch-desc">Turn on, change your status, then copy the logs.</div>
                    </div>
                    <input type="checkbox" id="sts-debug" ${this.settings.debugLogging ? "checked" : ""}>
                </div>
                <textarea id="sts-debug-log" class="sts-input" readonly aria-label="debug log" rows="8" spellcheck="false" style="font-family:monospace; font-size:11px; resize:vertical;"></textarea>
                <div style="display:flex; gap:8px; margin-top:8px;">
                    <button type="button" class="sts-btn" id="sts-copy-log">Copy logs</button>
                    <button type="button" class="sts-btn sts-btn-secondary" id="sts-clear-log">Clear</button>
                </div>
                <div class="sts-switch-desc" style="margin-top:8px;">Last 200 events, kept for this session. Excludes tokens, profile text, and image data.</div>
            </div>
        `;

        this.debugLogView = panel.querySelector("#sts-debug-log");
        this.debugLogView.value = this.getDebugLog();
        panel.querySelector("#sts-debug").addEventListener("change", event => {
            if (!event.target.checked) this.debugLog("Debug logging disabled");
            this.settings.debugLogging = event.target.checked;
            this.saveSettings();
            if (event.target.checked) {
                this.debugLog("Debug logging enabled", {
                    manualSync: this.settings.manualSyncMode,
                    showPrompt: this.settings.showSyncHUD
                });
                this.logModuleAvailability();
            }
            this.debugLogView.value = this.getDebugLog();
        });
        panel.querySelector("#sts-copy-log").addEventListener("click", () => this.copyDebugLog());
        panel.querySelector("#sts-clear-log").addEventListener("click", () => {
            this.debugEntries = [];
            this.debugLogView.value = this.getDebugLog();
        });

        panel.querySelector("#sts-autosync").addEventListener("change", (e) => {
            this.changeSyncMode(e.target.checked);
            panel.querySelector(".sts-profile-hint").textContent = this.getProfileHint();
        });

        panel.querySelector("#sts-strict").addEventListener("change", (e) => {
            this.settings.strictProfileMatching = e.target.checked;
            this.saveSettings();
            this.debugLog("Strict profile matching changed", { enabled: e.target.checked });
            if (e.target.checked) {
                // A held native choice can now move back into the strict queue.
                if (this.pendingStatusRequest) {
                    this.pendingStatusRequest.strictHold = true;
                    this.scheduleSyncWake();
                }
                return;
            }
            const request = this.pendingStatusRequest;
            if (request) {
                // The user opted into legacy behavior while a status is held.
                this.pendingStatusRequest = null;
                this.desiredStatus = request.status;
                void this.applyStatusOnly(request.status);
            }
        });

        panel.querySelector("#sts-afkminutes").addEventListener("change", (e) => {
            const val = Math.max(1, Math.min(60, parseInt(e.target.value, 10) || 10));
            e.target.value = String(val);
            this.settings.customAfkMinutes = val;
            this.saveSettings();
        });

        panel.querySelector("#sts-synchud").addEventListener("change", (e) => {
            this.settings.showSyncHUD = e.target.checked;
            this.saveSettings();
            if (!e.target.checked) this.hideSyncHUD();
        });

        panel.querySelector("#sts-invisible-close").addEventListener("change", (e) => {
            this.settings.invisibleOnClose = e.target.checked;
            this.saveSettings();
        });

        const statusFieldRefreshers = [];
        const featureToggles = [
            ["#sts-sync-avatar", "syncAvatar"],
            ["#sts-sync-name", "syncDisplayName"],
            ["#sts-sync-decoration", "syncAvatarDecoration"],
            ["#sts-sync-nameplate", "syncNameplate"],
            ["#sts-sync-status", "syncStatusMessage"]
        ];
        for (const [selector, key] of featureToggles) {
            panel.querySelector(selector).addEventListener("change", (e) => {
                this.settings[key] = e.target.checked;
                this.saveSettings();
                for (const refresh of statusFieldRefreshers) refresh();
                this.drainSyncQueues();
                // Apply the newly enabled feature to the current status.
                if (e.target.checked && !this.settings.manualSyncMode) {
                    const current = this.getCurrentStatus() || this.desiredStatus;
                    const queued = this.pendingStatusTarget();
                    if (current && (!queued || queued === current) && this.settings.profiles[current]) {
                        this.onDetectedStatusEvent(current, "Feature enabled", { force: true });
                    }
                }
            });
        }

        const cardsContainer = panel.querySelector("#sts-cards-container");
        const collectibleRefs = [];
        const renderFieldOptions = status => PROFILE_FIELD_DEFINITIONS.map(def => `
            <label class="sts-field-option">
                <input type="checkbox" class="sts-field-checkbox" data-field="${def.key}" ${this.statusFieldEnabled(status, def.key) ? "checked" : ""}>
                <span>${def.label}</span>
            </label>
        `).join("");
        const statusConfigs = [
            { key: "online", label: "online", color: "#3ba55c" },
            { key: "idle", label: "away / idle", color: "#faa81a" },
            { key: "dnd", label: "do not disturb", color: "#ed4245" },
            { key: "invisible", label: "offline / invisible", color: "#747f8d" }
        ];

        statusConfigs.forEach(cfg => {
            const prof = this.settings.profiles[cfg.key] || {};
            const card = document.createElement("div");
            card.className = "sts-card";

            card.innerHTML = `
                <div class="sts-card-header" style="color: ${cfg.color};">
                    <span class="sts-card-heading"><span style="font-size: 10px;">●</span> ${cfg.label}</span>
                    <details class="sts-fields-menu">
                        <summary class="sts-btn sts-btn-secondary sts-btn-small sts-fields-trigger" title="choose which profile fields this status applies" aria-label="choose fields for ${cfg.label}">
                            Fields <span class="sts-fields-count">${PROFILE_FIELD_DEFINITIONS.filter(def => this.statusFieldEnabled(cfg.key, def.key)).length}/${PROFILE_FIELD_DEFINITIONS.length}</span>
                        </summary>
                        <div class="sts-fields-popover">
                            <div class="sts-fields-title">Apply for this status</div>
                            ${renderFieldOptions(cfg.key)}
                            <div class="sts-fields-actions">
                                <button type="button" class="sts-btn sts-btn-secondary sts-btn-small sts-fields-all">All</button>
                                <button type="button" class="sts-btn sts-btn-secondary sts-btn-small sts-fields-none">None</button>
                            </div>
                            <div class="sts-fields-note">Unchecked fields are left unchanged for this status.</div>
                        </div>
                    </details>
                </div>

                <div class="sts-input-group" data-field-group="displayName">
                    <label class="sts-label">Display name <span style="font-size:10px; color:#8e9297;">not username</span></label>
                    <div class="sts-profile-field">
                        <span class="sts-profile-value sts-display-name ${prof.resetDisplayName || prof.displayName ? "" : "sts-profile-empty"}">${this.escapeHTML(prof.resetDisplayName ? "account name (@username)" : prof.displayName || "leave unchanged")}</span>
                        <div class="sts-profile-actions">
                            <button type="button" class="sts-btn sts-edit-btn sts-edit-name">Edit</button>
                            <button type="button" class="sts-btn sts-edit-btn sts-reset-name" aria-pressed="${prof.resetDisplayName === true}" title="reset the display name to your discord username">${prof.resetDisplayName ? "Account name ✓" : "Account name"}</button>
                        </div>
                    </div>
                </div>

                <div class="sts-input-group" data-field-group="statusText">
                    <label class="sts-label">Status message</label>
                    <div class="sts-profile-field">
                        <span class="sts-profile-value sts-status-text ${prof.statusText ? "" : "sts-profile-empty"}">${this.escapeHTML(prof.statusText || "not set")}</span>
                        <button type="button" class="sts-btn sts-edit-btn sts-edit-status">Edit</button>
                    </div>
                </div>

                <div class="sts-input-group" data-field-group="avatarDecoration">
                    <div class="sts-collectible-header">
                        <label class="sts-label" for="sts-decoration-${cfg.key}">Avatar decoration</label>
                        <button type="button" class="sts-btn sts-btn-secondary sts-btn-small sts-decoration-custom" title="enter a sku from a decoration you own">Custom SKU</button>
                    </div>
                    <select class="sts-select sts-decoration-select" id="sts-decoration-${cfg.key}" aria-label="${cfg.label} avatar decoration preset"></select>
                    <div class="sts-collectible-preview sts-decoration-preview"></div>
                </div>

                <div class="sts-input-group" data-field-group="nameplate">
                    <div class="sts-collectible-header">
                        <label class="sts-label" for="sts-nameplate-${cfg.key}">Nameplate</label>
                        <button type="button" class="sts-btn sts-btn-secondary sts-btn-small sts-nameplate-custom" title="enter a sku from a nameplate you own">Custom SKU</button>
                    </div>
                    <select class="sts-select sts-nameplate-select" id="sts-nameplate-${cfg.key}" aria-label="${cfg.label} nameplate preset"></select>
                    <div class="sts-collectible-preview sts-nameplate-preview"></div>
                </div>

                <div class="sts-input-group" data-field-group="avatar">
                    <label class="sts-label">Avatar <span style="font-size:10px; color:#8e9297;">PNG, JPG, GIF</span></label>
                    <div class="sts-pfp-row">
                        <div class="sts-avatar-wrapper">
                            <img class="sts-pfp-preview" src="${this.escapeHTML(prof.avatar || "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='48' height='48' viewBox='0 0 24 24'><rect fill='%23202225' width='24' height='24'/></svg>")}" alt="profile picture">
                        </div>
                        <div class="sts-profile-actions">
                            <input type="file" accept="image/*" class="sts-file-input" style="display: none;">
                            <button type="button" class="sts-btn sts-btn-choose">Choose image</button>
                            <button type="button" class="sts-btn sts-btn-danger sts-btn-remove" style="${prof.avatar ? "" : "display:none;"}">Remove</button>
                        </div>
                    </div>
                </div>

            `;

            const fieldsMenu = card.querySelector(".sts-fields-menu");
            const fieldsTrigger = card.querySelector(".sts-fields-trigger");
            const fieldsCount = card.querySelector(".sts-fields-count");
            const fieldsNote = card.querySelector(".sts-fields-note");
            const fieldInputs = [...card.querySelectorAll(".sts-field-checkbox")];
            const updateFieldsUi = () => {
                const flags = this.getStatusFields(cfg.key);
                const globallyOff = PROFILE_FIELD_DEFINITIONS.filter(def => this.settings[def.setting] === false);
                const globallyOffKeys = new Set(globallyOff.map(def => def.key));
                let enabledCount = 0;
                for (const input of fieldInputs) {
                    const field = input.dataset.field;
                    input.checked = flags[field];
                    if (flags[field]) enabledCount++;
                    const group = card.querySelector(`[data-field-group="${field}"]`);
                    group?.classList.toggle("sts-field-off", !flags[field] || globallyOffKeys.has(field));
                }
                fieldsCount.textContent = `${enabledCount}/${PROFILE_FIELD_DEFINITIONS.length}`;
                fieldsNote.textContent = globallyOff.length
                    ? `Also off globally: ${globallyOff.map(def => def.label).join(", ")}. Enable them in Apply per status.`
                    : "Unchecked fields are left unchanged for this status.";
            };
            const saveFieldFlags = () => {
                const before = this.getStatusFields(cfg.key);
                const profile = this.settings.profiles[cfg.key];
                profile.fields = { ...before };
                for (const input of fieldInputs) profile.fields[input.dataset.field] = input.checked;
                this.saveSettings();
                updateFieldsUi();
                const newlyEnabled = PROFILE_FIELD_DEFINITIONS.some(def =>
                    !before[def.key] && profile.fields[def.key] && this.settings[def.setting] !== false);
                const current = this.desiredStatus || this.getCurrentStatus();
                if (newlyEnabled && current === cfg.key) this.profileSaved(cfg.key);
                this.drainSyncQueues();
                this.debugLog("Status fields updated", { status: cfg.key, fields: { ...profile.fields } });
            };
            for (const input of fieldInputs) input.addEventListener("change", saveFieldFlags);
            card.querySelector(".sts-fields-all").addEventListener("click", () => {
                for (const input of fieldInputs) input.checked = true;
                saveFieldFlags();
            });
            card.querySelector(".sts-fields-none").addEventListener("click", () => {
                for (const input of fieldInputs) input.checked = false;
                saveFieldFlags();
            });
            fieldsMenu.addEventListener("toggle", () => {
                if (!fieldsMenu.open) return;
                panel.querySelectorAll(".sts-fields-menu[open]").forEach(menu => {
                    if (menu !== fieldsMenu) menu.open = false;
                });
            });
            fieldsMenu.addEventListener("keydown", event => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                fieldsMenu.open = false;
                fieldsTrigger.focus({ preventScroll: true });
            });
            statusFieldRefreshers.push(updateFieldsUi);
            updateFieldsUi();

            const nameValue = card.querySelector(".sts-display-name");
            const resetNameBtn = card.querySelector(".sts-reset-name");
            const renderNameState = (profile = this.settings.profiles[cfg.key]) => {
                const reset = profile.resetDisplayName === true;
                nameValue.textContent = reset
                    ? "account name (@username)"
                    : (profile.displayName || "leave unchanged");
                nameValue.classList.toggle("sts-profile-empty", !reset && !profile.displayName);
                resetNameBtn.textContent = reset ? "Account name ✓" : "Account name";
                resetNameBtn.setAttribute("aria-pressed", String(reset));
            };
            card.querySelector(".sts-edit-name").addEventListener("click", () => {
                this.openTextEditor("Display name", this.settings.profiles[cfg.key].displayName, 32, value => {
                    const profile = this.settings.profiles[cfg.key];
                    profile.displayName = value.trim();
                    profile.resetDisplayName = false;
                    renderNameState(profile);
                    this.profileSaved(cfg.key, "displayName");
                });
            });
            resetNameBtn.addEventListener("click", () => {
                const profile = this.settings.profiles[cfg.key];
                profile.resetDisplayName = profile.resetDisplayName !== true;
                if (profile.resetDisplayName) profile.displayName = "";
                renderNameState(profile);
                this.profileSaved(cfg.key, "displayName");
            });

            const statusValue = card.querySelector(".sts-status-text");
            card.querySelector(".sts-edit-status").addEventListener("click", () => {
                this.openTextEditor("Status message", this.settings.profiles[cfg.key].statusText, 128, value => {
                    this.settings.profiles[cfg.key].statusText = value.trim();
                    statusValue.textContent = value.trim() || "not set";
                    statusValue.classList.toggle("sts-profile-empty", !value.trim());
                    this.profileSaved(cfg.key, "statusText");
                });
            });

            const decorationSelect = card.querySelector(".sts-decoration-select");
            const nameplateSelect = card.querySelector(".sts-nameplate-select");
            const decorationPreview = card.querySelector(".sts-decoration-preview");
            const nameplatePreview = card.querySelector(".sts-nameplate-preview");
            this.renderCollectibleSelect(decorationSelect, "decoration", cfg.key);
            this.renderCollectibleSelect(nameplateSelect, "nameplate", cfg.key);
            this.renderCollectiblePreview(decorationPreview, "decoration", cfg.key);
            this.renderCollectiblePreview(nameplatePreview, "nameplate", cfg.key);
            collectibleRefs.push(
                { select: decorationSelect, kind: "decoration", statusKey: cfg.key, preview: decorationPreview },
                { select: nameplateSelect, kind: "nameplate", statusKey: cfg.key, preview: nameplatePreview }
            );

            decorationSelect.addEventListener("change", () => {
                this.updateCollectiblePreset(cfg.key, "avatarDecorationSku", decorationSelect.value);
                this.renderCollectibleSelect(decorationSelect, "decoration", cfg.key);
                this.renderCollectiblePreview(decorationPreview, "decoration", cfg.key);
            });
            nameplateSelect.addEventListener("change", () => {
                this.updateCollectiblePreset(cfg.key, "nameplateSku", nameplateSelect.value);
                this.renderCollectibleSelect(nameplateSelect, "nameplate", cfg.key);
                this.renderCollectiblePreview(nameplatePreview, "nameplate", cfg.key);
            });
            card.querySelector(".sts-decoration-custom").addEventListener("click", () =>
                this.openCollectibleEditor(cfg.key, "decoration", decorationSelect));
            card.querySelector(".sts-nameplate-custom").addEventListener("click", () =>
                this.openCollectibleEditor(cfg.key, "nameplate", nameplateSelect));

            const fileInput = card.querySelector(".sts-file-input");
            const chooseBtn = card.querySelector(".sts-btn-choose");
            const removeBtn = card.querySelector(".sts-btn-remove");
            const pfpPreview = card.querySelector(".sts-pfp-preview");

            chooseBtn.addEventListener("click", () => fileInput.click());

            fileInput.addEventListener("change", (e) => {
                const file = e.target.files[0];
                fileInput.value = "";
                if (!file) return;

                const upload = Symbol();
                this.avatarUploads.set(cfg.key, upload);
                this.processImageUpload(file, (dataUrl) => {
                    if (this.stopped || this.avatarUploads.get(cfg.key) !== upload) return;
                    this.avatarUploads.delete(cfg.key);
                    this.settings.profiles[cfg.key].avatar = dataUrl;
                    pfpPreview.src = dataUrl;
                    removeBtn.style.display = "inline-block";
                    this.profileSaved(cfg.key, "avatar");
                });
            });

            removeBtn.addEventListener("click", () => {
                fileInput.value = "";
                this.avatarUploads.delete(cfg.key);
                this.settings.profiles[cfg.key].avatar = null;
                pfpPreview.src = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='48' height='48' viewBox='0 0 24 24'><rect fill='%23202225' width='24' height='24'/></svg>";
                removeBtn.style.display = "none";
                this.profileSaved(cfg.key, "avatar");
            });

            cardsContainer.appendChild(card);
        });

        panel.addEventListener("click", event => {
            panel.querySelectorAll(".sts-fields-menu[open]").forEach(menu => {
                if (!menu.contains(event.target)) menu.open = false;
            });
        });

        const collectiblesStatus = panel.querySelector("#sts-collectibles-status");
        const refreshCollectibles = panel.querySelector("#sts-refresh-collectibles");
        let loadingCollectibles = false;
        const describeOwned = owned => {
            const decorationCount = owned?.decorations?.length || 0;
            const nameplateCount = owned?.nameplates?.length || 0;
            if (!decorationCount && !nameplateCount) {
                return "No owned decorations or nameplates were returned. Choose Current if available or enter a Custom SKU.";
            }
            return `Loaded ${decorationCount} decoration${decorationCount === 1 ? "" : "s"} and `
                + `${nameplateCount} nameplate${nameplateCount === 1 ? "" : "s"}.`;
        };
        const refreshCollectibleOptions = () => {
            for (const ref of collectibleRefs) {
                this.renderCollectibleSelect(ref.select, ref.kind, ref.statusKey);
                this.renderCollectiblePreview(ref.preview, ref.kind, ref.statusKey);
            }
        };
        const loadOwned = async force => {
            if (loadingCollectibles) return;
            if (!force && this.ownedCollectibles) {
                collectiblesStatus.textContent = describeOwned(this.ownedCollectibles);
                refreshCollectibleOptions();
                return;
            }
            loadingCollectibles = true;
            refreshCollectibles.disabled = true;
            refreshCollectibles.textContent = "Loading…";
            collectiblesStatus.textContent = "Loading owned decorations and nameplates from Discord…";
            try {
                const owned = await this.loadOwnedCollectibles(force);
                collectiblesStatus.textContent = describeOwned(owned);
                refreshCollectibleOptions();
            } catch (error) {
                collectiblesStatus.textContent = "Could not load owned items. Choose Current if available or enter a Custom SKU.";
                this.debugLog("Owned collectibles unavailable", this.getErrorDiagnostics(error));
            } finally {
                loadingCollectibles = false;
                refreshCollectibles.disabled = false;
                refreshCollectibles.textContent = "Refresh owned items";
            }
        };
        refreshCollectibles.addEventListener("click", () => void loadOwned(true));
        void loadOwned(false);

        return panel;
    }
};
