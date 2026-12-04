/**
 * @name StatusThemeSwitcher
 * @author vw
 * @description Switch your display name, avatar, avatar decoration, nameplate, and status with saved presence profiles.
 * @version 1.11.0
 */

module.exports = class StatusThemeSwitcher {
    constructor() {
        this.pluginName = "StatusThemeSwitcher";
        this.pluginVersion = "1.11.0";
        this.statusGuardUnpatch = null;
        this.closeGuardUnpatch = null;
        this.scheduledStatus = null;
        this.pendingStatusRequest = null;
        this.pendingStatusOnly = null;
        this.cooldownDialog = null;
        this.cooldownDialogTimer = null;
        this.cooldownDialogOpenTimer = null;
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
        this.desiredStatus = null;
        this.RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // Discord allows 2 avatar changes per 10 minutes
        this.PROFILE_CHANGE_LIMIT = 2;
        this.MAX_COOLDOWN_MS = 60 * 60 * 1000; // Re-check after an hour even if Discord reports longer

        this.syncInProgress = false;
        this.activeSyncStatus = null;
        this.statusOnlyInProgress = false;
        this.serverCooldownUntil = 0;
        this.serverCooldownEstimated = false;
        this.lastAppliedAvatar = null;
        this.lastHandledStatus = null;
        this.lastObservedStatus = null;
        this.statusEchoGuard = null;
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
        this.ownedCollectibles = null;
        this.ownedCollectiblesPromise = null;

        this.defaultSettings = {
            debugLogging: false,
            manualSyncMode: false,
            automaticSyncMigration: 1,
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
                    avatar: null
                },
                idle: {
                    displayName: "",
                    statusText: "Away",
                    avatar: null
                },
                dnd: {
                    displayName: "",
                    statusText: "Busy",
                    avatar: null
                },
                invisible: {
                    displayName: "",
                    statusText: "",
                    avatar: null
                }
            }
        };

        this.settings = this.defaultSettings;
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
        this.pendingAutoSync = null;
        this.pendingStatusOnly = null;
        this.desiredStatus = null;
        this.lastActivityTs = Date.now();
        this.isAfkTriggered = false;
        this.httpModule = null;
        this.modules = null;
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
        this.scheduledStatus = null;
        this.pendingStatusRequest = null;
        this.pendingStatusOnly = null;
        this.statusOnlyInProgress = false;
        this.statusEchoGuard = null;
        this.closeCooldownDialog();
        this.statusGuardUnpatch?.();
        this.statusGuardUnpatch = null;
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
        const body = error?.body || error?.response?.body || error || {};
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
            retryAfterSeconds: number(body.retry_after ?? body.retryAfter),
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
        const oldDefaultMessages = { online: "Online and Active", idle: "Away from desk", dnd: "Do Not Disturb" };
        for (const [key, oldMessage] of Object.entries(oldDefaultMessages)) {
            if (this.settings.profiles[key].statusText === oldMessage) {
                this.settings.profiles[key].statusText = this.defaultSettings.profiles[key].statusText;
            }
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

    recordAvatarChange() {
        const now = Date.now();
        this.avatarHistory.push(now);
        this.avatarHistory = this.avatarHistory.filter(ts => (now - ts) < this.RATE_LIMIT_WINDOW_MS);
        BdApi.Data.save(this.pluginName, "avatarHistory", this.avatarHistory);
    }

    // Discord's avatar limit is 2 per rolling 10-minute window. When it reports
    // a limit without a retry_after, wait until one of our recorded changes
    // leaves that window instead of retrying blindly a minute later.
    estimateProfileCooldownMs() {
        const now = Date.now();
        const window = this.RATE_LIMIT_WINDOW_MS;
        const limit = this.PROFILE_CHANGE_LIMIT;
        const recent = this.avatarHistory.filter(ts => now - ts < window).sort((a, b) => a - b);
        const anchor = recent.length >= limit ? recent[recent.length - limit] : recent[0];
        if (anchor === undefined) return 60 * 1000;
        return Math.min(window, Math.max(60 * 1000, anchor + window - now));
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
        if (settings && BdApi.Patcher?.instead) {
            this.statusGuardUnpatch = BdApi.Patcher.instead(this.pluginName, settings, "updateAsync",
                (context, args, original) => this.guardStatusUpdate(settings, context, args, original));
        }
        if (this.statusGuardUnpatch) this.debugLog("Status guard installed");
        else if (warn) {
            this.debugLog("Status guard unavailable");
            this.toast("Status protection unavailable. Profile cooldowns still apply; copy debug logs if this persists.", { type: "error" });
        }
    }

    installCloseGuard() {
        if (this.stopped) return;
        if (!this.closeGuardUnpatch && typeof DiscordNative !== "undefined"
            && DiscordNative?.window && typeof DiscordNative.window.close === "function"
            && BdApi?.Patcher?.instead) {
            try {
                this.closeGuardUnpatch = BdApi.Patcher.instead(this.pluginName, DiscordNative.window, "close",
                    (context, args, original) => this.handleWindowClose(context, args, original));
                if (this.closeGuardUnpatch) this.debugLog("Close guard installed");
            } catch (error) {
                this.debugLog("Close guard unavailable", this.getErrorDiagnostics(error));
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
                if (this.stopped || !this.settings.invisibleOnClose || this.closingApp) return;
                if (Date.now() - this.recentReloadTs < 1500) return;
                this.closingApp = true;
                void this.applyInvisibleOnClose({ fireAndForget: true });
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
        const needsStatusText = this.settings.syncStatusMessage !== false
            && this.lastHandledStatus !== "invisible";
        return needsStatus || needsProfile || needsStatusText;
    }

    async applyInvisibleOnClose({ timeoutMs = 2500, fireAndForget = false } = {}) {
        if (!this.settings.invisibleOnClose || !this.needsInvisibleOnClose()) return;

        // Supersede any in-flight syncs, timers, or open dialogs cleanly.
        this.syncGeneration++;
        this.pendingAutoSync = null;
        this.pendingStatusRequest = null;
        this.pendingStatusOnly = null;
        this.cancelScheduledStatus();
        this.closeCooldownDialog();
        this.hideSyncHUD();
        this.desiredStatus = "invisible";

        const { HTTP, UserStore, Dispatcher } = this.getModules();
        const currentUser = UserStore?.getCurrentUser();
        const profile = this.settings.profiles?.invisible;
        const tasks = [];

        if (profile && HTTP && currentUser && this.profileSyncEnabled()
            && this.profileHasWrites("invisible")
            && this.getSyncCooldownSeconds("invisible") === 0
            && this.lastHandledStatus !== "invisible") {
            const accountBody = this.buildAccountPatchBody(profile, currentUser);
            if (Object.keys(accountBody).length) {
                const requestTimeout = Math.max(500, timeoutMs - 200);
                tasks.push(
                    HTTP.patch({ url: "/users/@me", body: accountBody, retries: 0, timeout: requestTimeout })
                        .then(response => {
                            const raw = response?.body ?? response?.text;
                            let user = raw;
                            if (typeof raw === "string") {
                                try { user = JSON.parse(raw); } catch { user = null; }
                            }
                            if (!user || user.id !== currentUser.id) return;
                            if (accountBody.avatar && user.avatar) {
                                this.recordAvatarChange();
                                this.saveLastAppliedAvatar(user.id, accountBody.avatar, user.avatar);
                            }
                            Dispatcher?.dispatch?.({ type: "USER_UPDATE", user });
                        })
                        .catch(error => {
                            this.debugLog("Close profile update skipped", this.getErrorDiagnostics(error));
                        })
                );
            }
        }

        const settingsModule = this.getUserSettingsModule();
        if (settingsModule && typeof settingsModule.updateAsync === "function") {
            try {
                tasks.push(Promise.resolve(settingsModule.updateAsync("status", draft => {
                    if (!draft || typeof draft !== "object") return;
                    draft.status = { ...(draft.status || {}), value: "invisible" };
                })).catch(() => {}));
            } catch {
                // Continue with direct settings API update below.
            }
        }

        if (HTTP) {
            const settingsBody = { status: "invisible" };
            if (this.settings.syncStatusMessage && profile) {
                settingsBody.custom_status = this.buildCustomStatusPayload(profile);
            }
            const requestTimeout = Math.max(500, timeoutMs - 200);
            tasks.push(
                HTTP.patch({ url: "/users/@me/settings", body: settingsBody, retries: 0, timeout: requestTimeout })
                    .then(() => {
                        this.lastObservedStatus = "invisible";
                        this.lastHandledStatus = "invisible";
                    })
                    .catch(error => {
                        this.debugLog("Close status update skipped", this.getErrorDiagnostics(error));
                    })
            );
        }

        if (!tasks.length || fireAndForget) return;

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

    guardStatusUpdate(settings, context, args, original) {
        const callOriginal = nextArgs => original.apply(context, nextArgs);
        try {
            if (this.stopped || this.closingApp || args[0] !== "status" || typeof args[1] !== "function") return callOriginal(args);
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
            const nextArgs = [...args];
            nextArgs[1] = section => {
                for (const key of updates) {
                    if (Object.hasOwn(draft, key)) section[key] = draft[key];
                    else delete section[key];
                }
                return result;
            };
            if (!target || target === before) return callOriginal(nextArgs);
            const alreadyScheduled = this.scheduledStatus?.status === target;
            if (target === "invisible") {
                this.cancelScheduledStatus();
                this.pendingStatusRequest = null;
                this.pendingAutoSync = null;
                this.pendingStatusOnly = null;
                this.desiredStatus = target;
                this.armStatusEchoGuard(target, before);
                this.debugLog("Invisible allowed immediately");
                return callOriginal(nextArgs);
            }
            const seconds = this.profileSyncEnabled() && this.profileHasWrites(target)
                ? this.getSyncCooldownSeconds(target)
                : 0;
            if (seconds > 0) {
                if (alreadyScheduled) {
                    // Clicking the status that is already scheduled must never
                    // cancel or restart that schedule.
                    this.debugLog("Status already scheduled", {
                        status: target,
                        remainingSeconds: Math.max(0, Math.ceil((this.scheduledStatus.dueAt - Date.now()) / 1000))
                    });
                    this.showStatusCooldown(target);
                    return Promise.resolve();
                }
                // The newest explicit choice wins. Apply the status now; only
                // the profile has to wait for Discord's limit.
                this.cancelScheduledStatus();
                this.pendingStatusRequest = null;
                this.pendingStatusOnly = null;
                this.pendingAutoSync = null;
                this.desiredStatus = target;
                this.debugLog("Status change applied; profile on cooldown", {
                    status: target, cooldownSeconds: seconds
                });
                this.applyStatusOnly(target);
                this.showStatusCooldown(target);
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
            if (existingRequest?.status === target) {
                // Duplicate click: keep the queued request instead of
                // replacing it and potentially sending a second write.
                this.drainStatusRequest();
                return Promise.resolve();
            }
            if (existingRequest) {
                this.debugLog("Status request superseded", {
                    previous: existingRequest.status, nextStatus: target
                });
            }
            this.pendingStatusRequest = {
                status: target,
                attempts: 0,
                inFlight: false,
                presenceApplied: false
            };
            const request = this.pendingStatusRequest;
            request.applyPresence = async () => {
                const result = await callOriginal(nextArgs);
                request.presenceApplied = true;
                return result;
            };
            this.armStatusEchoGuard(target, before);
            this.drainStatusRequest();
            return Promise.resolve();
        } catch (error) {
            // A guard bug must never break Discord's own status update.
            this.debugLog("Status guard recovered", this.getErrorDiagnostics(error));
            return callOriginal(args);
        }
    }

    drainStatusRequest() {
        if (this.stopped || this.syncInProgress || this.statusOnlyInProgress || !this.pendingStatusRequest) return;
        const request = this.pendingStatusRequest;
        if (request.inFlight) return;
        request.attempts = (request.attempts || 0) + 1;
        request.inFlight = true;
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
            const applied = request.presenceApplied || this.getCurrentStatus() === request.status;
            const coolingDown = this.getSyncCooldownSeconds(request.status) > 0;
            if (applied || coolingDown || request.attempts >= 3) {
                // Keep the request until it actually lands (or the dialog
                // provides an escape hatch), so an early return cannot drop
                // the user's manual choice.
                this.pendingStatusRequest = null;
                this.debugLog("Status request settled", {
                    status: request.status,
                    attempts: request.attempts,
                    reason: applied ? "applied" : coolingDown ? "cooldown" : "retry-exhausted"
                });
            }
        });
    }

    drainStatusOnly() {
        if (this.stopped || this.syncInProgress || this.statusOnlyInProgress || !this.pendingStatusOnly) return;
        const status = this.pendingStatusOnly;
        this.pendingStatusOnly = null;
        const pending = this.pendingStatusRequest;
        if (pending && pending.status !== status) {
            this.debugLog("Stale status-only dropped", { status, pending: pending.status });
            return;
        }
        this.applyStatusOnly(status);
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
        const seconds = this.getSyncCooldownSeconds(target);
        this.pendingAutoSync = null;
        this.pendingStatusRequest = null;
        this.pendingStatusOnly = null;
        // Presence can be briefly unknown during a gateway reconnect.
        const fromStatus = this.getCurrentStatus() || this.lastObservedStatus || null;
        this.scheduledStatus = { status: target, fromStatus, dueAt: Date.now() + seconds * 1000 };
        this.closeCooldownDialog();
        this.debugLog("Status change scheduled", { status: target, cooldownSeconds: seconds });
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
        if (Date.now() < pending.dueAt) return;
        const seconds = this.getSyncCooldownSeconds(pending.status);
        if (seconds > 0) {
            pending.dueAt = Date.now() + seconds * 1000;
            return;
        }
        this.scheduledStatus = null;
        this.desiredStatus = pending.status;
        this.armStatusEchoGuard(pending.status, pending.fromStatus);
        // Explicitly scheduled by the user, so this also works in manual mode.
        void this.executeFullSync(pending.status, { changePresence: true, scheduled: true });
    }

    closeCooldownDialog() {
        if (this.cooldownDialogOpenTimer) clearTimeout(this.cooldownDialogOpenTimer);
        this.cooldownDialogOpenTimer = null;
        if (this.cooldownDialogTimer) clearInterval(this.cooldownDialogTimer);
        this.cooldownDialogTimer = null;
        if (this.cooldownDialog?.open) this.cooldownDialog.close();
        this.cooldownDialog?.remove();
        this.cooldownDialog = null;
    }

    showStatusCooldown(target) {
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
                // A dialog failure must never silently swallow the status
                // change. Fall back to the explicit status-only path and let
                // the profile catch up after the cooldown.
                this.debugLog("Cooldown dialog failed", this.getErrorDiagnostics(error));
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
        const buttonStyle = "flex:1 1 0; padding:9px 12px; border:0; border-radius:4px; color:white; cursor:pointer; font-size:13px; white-space:nowrap; font-variant-numeric:tabular-nums;";
        dialog.innerHTML = `
            <style>dialog.sts-cooldown::backdrop { background:rgba(0,0,0,.7); }</style>
            <button type="button" aria-label="Close" style="position:absolute; top:10px; right:12px; border:0; background:none; color:#b5bac1; font-size:22px; cursor:pointer;">×</button>
            <h2 id="sts-cooldown-title" style="font-size:20px; margin:0 24px 12px 0;">Profile on cooldown</h2>
            <p style="color:#b5bac1; margin:0 0 20px;" aria-live="polite"></p>
            <div style="display:flex; gap:8px;">
                <button type="button" data-action="close" style="${buttonStyle} background:#4e5058;">Close</button>
                <button type="button" data-action="status-only" style="${buttonStyle} background:#4f545c;">Change status now</button>
                <button type="button" data-action="schedule" style="${buttonStyle} background:#5865f2;"></button>
            </div>`;
        dialog.className = "sts-cooldown";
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
            // Keep the copy short and rounded; the button carries the exact time.
            const minutes = Math.max(1, Math.round(seconds / 60));
            message.textContent = seconds > 0
                ? (this.settings.manualSyncMode
                    ? `Your status is applied. Discord is limiting profile changes for about ${minutes} minute${minutes === 1 ? "" : "s"}. Schedule catch-up below or use Sync now later.`
                    : `Your status is applied. Discord is limiting profile changes, so the profile will catch up in about ${minutes} minute${minutes === 1 ? "" : "s"}.`)
                : `Profile ready to sync to ${names[target]}.`;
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

    applyStatusOnly(status) {
        if (this.stopped || !this.normalizeStatus(status)) return;
        // This is the user's newest explicit choice. Record it before any await
        // so an older in-flight response cannot overwrite it.
        this.desiredStatus = status;
        if (this.syncInProgress || this.statusOnlyInProgress) {
            // Never drop an explicit choice because a sync happens to be running.
            this.pendingStatusOnly = status;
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
        this.statusOnlyInProgress = true;
        this.armStatusEchoGuard(status, baseStatus);
        this.debugLog("Status-only bypass requested", { status });
        // Status-only changes go directly to the settings endpoint without
        // touching the profile. Discord allows status updates even while the
        // profile remains rate-limited. Keep the per-status custom text in
        // sync at the same time.
        const body = { status };
        const profile = this.settings.profiles?.[status];
        if (this.settings.syncStatusMessage && profile) {
            body.custom_status = this.buildCustomStatusPayload(profile);
        }
        void this.apiRequest(HTTP, "patch", "/users/@me/settings", body, ++this.syncSequence)
            .then(() => {
                if (this.stopped || generation !== this.syncGeneration) return;
                if (this.desiredStatus !== status) {
                    // A newer status was chosen while this write was in flight.
                    this.debugLog("Status-only superseded", { status, desired: this.desiredStatus });
                    return;
                }
                // The profile for this status is still pending, so keep the
                // "handled" marker clear until the profile catches up.
                this.lastHandledStatus = null;
                this.hudDismissedStatus = null;
                this.debugLog("Status-only bypass succeeded", { status });
                this.queueProfileCatchUp(status);
            })
            .catch(error => {
                if (this.stopped || generation !== this.syncGeneration) return;
                this.debugLog("Status-only bypass failed", this.getErrorDiagnostics(error));
                if (this.desiredStatus === status) {
                    this.toast(`Status change failed: ${this.describeSyncError(error)}`, { type: "error" });
                }
            })
            .finally(() => {
                // A stop/restart may already have reset or reused the flag.
                if (generation === this.syncGeneration) {
                    this.statusOnlyInProgress = false;
                    // Apply a newer queued status immediately instead of
                    // waiting for the next heartbeat.
                    this.drainStatusOnly();
                    this.drainStatusRequest();
                }
            });
    }

    // The status moved ahead of the profile. Queue the name, avatar, and
    // status text so they follow as soon as Discord allows the write.
    queueProfileCatchUp(status) {
        const seconds = this.getSyncCooldownSeconds(status);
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
        this.deferAutoSync(status, false, seconds);
        this.drainAutoSync();
    }

    async apiRequest(HTTP, method, url, body, sync, options = {}) {
        let response;
        try {
            response = await HTTP[method]({ url, ...(body ? { body } : {}), retries: 0, timeout: 15000 });
        } catch (error) {
            // Some transports reject with a response whose body is still JSON text.
            if (typeof error?.body === "string") {
                let parsed;
                try { parsed = JSON.parse(error.body); } catch { /* Preserve the original error. */ }
                if (parsed) throw { status: error.status, body: parsed };
            }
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
        const normalized = { status: response?.status, ok: response?.ok, body: parsed };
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
                this.isAfkTriggered = false;
                console.log(`[${this.pluginName}] Activity detected. Resetting AFK state.`);
                if (this.desiredStatus === "idle" && ["online", "idle"].includes(this.getCurrentStatus())) {
                    this.onDetectedStatusEvent("online", "Activity Detected (Returned)", { changePresence: true });
                }
            }
        };

        window.addEventListener("mousemove", this.boundActivityHandler, { passive: true });
        window.addEventListener("keydown", this.boundActivityHandler, { passive: true });
        window.addEventListener("mousedown", this.boundActivityHandler, { passive: true });
        window.addEventListener("wheel", this.boundActivityHandler, { passive: true });
    }

    unbindActivityListeners() {
        if (this.boundActivityHandler) {
            window.removeEventListener("mousemove", this.boundActivityHandler);
            window.removeEventListener("keydown", this.boundActivityHandler);
            window.removeEventListener("mousedown", this.boundActivityHandler);
            window.removeEventListener("wheel", this.boundActivityHandler);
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
                if (!this.closeGuardUnpatch) this.installCloseGuard();
                this.checkCustomInactivity();
                this.checkCurrentStatus();
                this.drainStatusRequest();
                this.drainStatusOnly();
                this.drainScheduledStatus();
                this.drainAutoSync();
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
        if (this.scheduledStatus || this.cooldownDialog) return;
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
            this.lastObservedStatus = status;
            this.onDetectedStatusEvent(status, "Status changed");
        }
    }

    /**
     * Discord can briefly echo the previous presence while a manual status
     * write is still being saved. Protect the explicit choice for a few
     * seconds so a stale echo cannot queue an automatic sync back to the old
     * profile (which is what made the status flip from green back to red).
     */
    armStatusEchoGuard(target, baseStatus) {
        if (!this.normalizeStatus(target)) return;
        const base = this.normalizeStatus(baseStatus) || this.getCurrentStatus() || this.lastObservedStatus || null;
        this.statusEchoGuard = {
            status: target,
            baseStatus: base && base !== target ? base : null,
            until: Date.now() + 12_000
        };
        this.debugLog("Status echo guard armed", {
            status: target,
            baseStatus: this.statusEchoGuard.baseStatus,
            seconds: Math.ceil((this.statusEchoGuard.until - Date.now()) / 1000)
        });
    }

    onDetectedStatusEvent(detectedStatus, reasonLabel, options = {}) {
        if (this.stopped) return;
        const statusKey = this.normalizeStatus(detectedStatus);
        if (!statusKey) return;
        const echo = this.statusEchoGuard;
        if (echo) {
            if (Date.now() >= echo.until) {
                this.statusEchoGuard = null;
            } else if (statusKey === echo.status) {
                // Discord confirmed the requested status; stop protecting it.
                this.statusEchoGuard = null;
                this.debugLog("Status echo confirmed", { status: statusKey });
            } else if (echo.baseStatus && statusKey === echo.baseStatus) {
                this.debugLog("Stale status echo ignored", {
                    observed: statusKey,
                    target: echo.status,
                    remainingMs: echo.until - Date.now()
                });
                return;
            } else {
                // A third status appeared: this is a real external change, not
                // an echo of the status we just replaced.
                this.statusEchoGuard = null;
            }
        }
        if (this.scheduledStatus && statusKey !== this.scheduledStatus.fromStatus
            && statusKey !== this.scheduledStatus.status) this.cancelScheduledStatus();
        const pending = this.pendingStatusRequest;
        if (pending && !options.force && statusKey !== pending.status) {
            // The presence store still reports the previous status while a
            // manual change is being applied. That stale observation must not
            // overwrite the user's explicit choice.
            this.debugLog("Stale presence ignored", { observed: statusKey, pending: pending.status });
            return;
        }
        this.desiredStatus = statusKey;
        if (!this.settings.manualSyncMode) {
            // Keep the latest request, even if a different profile is being saved.
            if (this.syncInProgress && this.activeSyncStatus === statusKey && !options.force) {
                if (this.pendingAutoSync?.status !== statusKey) this.pendingAutoSync = null;
                return;
            }
            if (!this.syncInProgress && this.lastHandledStatus === statusKey && !options.force) {
                this.pendingAutoSync = null;
                return;
            }
            this.debugLog("Presence detected", { status: statusKey, manual: false });
            this.pendingAutoSync = { status: statusKey, changePresence: !!options.changePresence, dueAt: 0 };
            this.drainAutoSync();
            return;
        }
        if (this.syncInProgress || this.hudDismissedStatus === statusKey) return;
        if (this.hudElement && this.hudTargetStatus === statusKey) return;
        this.debugLog("Presence detected", { status: statusKey, manual: true });
        const seconds = this.getSyncCooldownSeconds(statusKey);
        this.showSyncHUD(statusKey, seconds, seconds > 0, reasonLabel);
    }

    deferAutoSync(status, changePresence, seconds, attempt = 0) {
        if (this.stopped || this.settings.manualSyncMode || this.desiredStatus !== status) return;
        this.pendingAutoSync = { status, changePresence, dueAt: Date.now() + seconds * 1000, attempt };
        this.debugLog("Automatic sync waiting", { status, cooldownSeconds: seconds, attempt });
    }

    drainAutoSync() {
        if (this.stopped || this.settings.manualSyncMode || this.syncInProgress || this.statusOnlyInProgress
            || this.pendingStatusRequest || this.scheduledStatus || this.cooldownDialog || !this.pendingAutoSync) return;
        const pending = this.pendingAutoSync;
        if (Date.now() < pending.dueAt) return;
        this.pendingAutoSync = null;
        // executeFullSync owns cooldown/error handling and bounded retries.
        void this.executeFullSync(pending.status, {
            automatic: true, changePresence: pending.changePresence, autoAttempt: pending.attempt || 0
        });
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

    getSyncCooldownSeconds() {
        // Only Discord-confirmed limits block requests. Local avatar history is
        // diagnostic data, not a prediction of Discord's current rate limits.
        return Math.max(0, Math.ceil((this.serverCooldownUntil - Date.now()) / 1000));
    }

    profileSyncEnabled() {
        return this.settings.syncDisplayName !== false || this.settings.syncAvatar !== false
            || this.settings.syncAvatarDecoration !== false || this.settings.syncNameplate !== false;
    }

    profileHasWrites(status) {
        // A status whose preset has no account fields never writes the account,
        // so the profile cooldown must not block it.
        const profile = this.settings.profiles?.[status];
        if (!profile) return false;
        return (this.settings.syncDisplayName !== false && !!profile.displayName?.trim())
            || (this.settings.syncAvatar !== false && !!profile.avatar)
            || (this.settings.syncAvatarDecoration !== false
                && this.hasOwn(profile, "avatarDecorationSku") && profile.avatarDecorationSku !== undefined)
            || (this.settings.syncNameplate !== false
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

    buildAccountPatchBody(profile, user) {
        const body = {};
        if (!profile || !user) return body;
        // An empty preset name means keep the current name.
        const name = profile.displayName?.trim();
        const currentName = user.global_name ?? user.globalName ?? null;
        if (this.settings.syncDisplayName && name && name !== currentName) body.global_name = name;
        if (this.settings.syncAvatar && this.needsAvatarUpdate(profile, user)) body.avatar = profile.avatar;

        // Collectible presets use the same account request as the name and
        // avatar. An absent preset leaves the current item alone; null
        // explicitly clears it. Only changed values are sent.
        const decorationPreset = this.settings.syncAvatarDecoration !== false
            ? this.getProfileCollectiblePreset(profile, "avatarDecorationSku") : undefined;
        if (decorationPreset !== undefined && decorationPreset !== this.getUserDecorationSku(user)) {
            body.avatar_decoration_sku_id = decorationPreset;
        }
        const nameplatePreset = this.settings.syncNameplate !== false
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
        const changePresence = options.changePresence ?? !automatic;
        if (this.syncInProgress) {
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
                this.pendingStatusOnly = targetStatus;
            }
            return false;
        }
        const sync = ++this.syncSequence;
        const startedAt = Date.now();
        const profile = { ...savedProfile };
        this.debugLog("Sync started", {
            sync, status: targetStatus,
            hasName: !!profile.displayName?.trim(), hasAvatar: !!profile.avatar,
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
        try {
            this.logModuleAvailability();
            const { HTTP, UserStore, Dispatcher } = this.getModules();
            const currentUser = UserStore?.getCurrentUser();
            if (!HTTP || !currentUser || !Dispatcher) {
                throw new Error("Discord connection unavailable. Reload Discord and try again.");
            }
            const cooldown = this.profileSyncEnabled() && this.profileHasWrites(targetStatus)
                ? this.getSyncCooldownSeconds(targetStatus)
                : 0;
            if (cooldown) {
                this.debugLog("Sync blocked", { sync, cooldownSeconds: cooldown });
                if (automatic) {
                    this.deferAutoSync(targetStatus, changePresence, cooldown);
                } else if (options.userRequested) {
                    // A cooldown appearing between the guard check and the sync
                    // must not leave the status unchanged. Queue the status-only
                    // write; the sync finally drains it immediately.
                    this.desiredStatus = targetStatus;
                    this.pendingStatusOnly = targetStatus;
                    this.showStatusCooldown(targetStatus);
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
            if (!isCurrent()) return false;
            if ((automatic && this.settings.manualSyncMode) || ((automatic || options.scheduled || options.userRequested) && this.desiredStatus !== targetStatus)) return false;
            stage = "profile";

            const body = this.buildAccountPatchBody(profile, account);

            if (Object.keys(body).length) {
                // One account update avoids competing profile requests.
                this.debugLog("Account request", {
                    sync, name: !!body.global_name, avatar: !!body.avatar,
                    decoration: this.hasOwn(body, "avatar_decoration_sku_id"),
                    nameplate: this.hasOwn(body, "nameplate_sku_id")
                });
                const response = await this.apiRequest(HTTP, "patch", "/users/@me", body, sync);
                const user = response.body;
                this.debugLog("Account response", {
                    sync, httpStatus: typeof response.status === "number" ? response.status : null,
                    sameUser: !!user && user.id === currentUser.id,
                    nameMatches: body.global_name ? user?.global_name === body.global_name : null,
                    avatarPresent: !!user?.avatar,
                    decorationMatches: this.hasOwn(body, "avatar_decoration_sku_id")
                        ? this.getUserDecorationSku(user) === body.avatar_decoration_sku_id : null,
                    nameplateMatches: this.hasOwn(body, "nameplate_sku_id")
                        ? this.getUserNameplateSku(user) === body.nameplate_sku_id : null
                });
                if (!user || user.id !== currentUser.id) {
                    throw new Error("Discord did not confirm the profile change. Check your profile before retrying.");
                }
                // Discord can normalize a display name (for example, Unicode or
                // whitespace). A normalization is still a successful change and
                // must never block the status that follows it.
                if (body.global_name && user.global_name !== body.global_name) {
                    this.debugLog("Display name normalized", { sync, requested: body.global_name, returned: user.global_name });
                }
                if (body.avatar && !user.avatar) {
                    this.debugLog("Avatar not confirmed", { sync });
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
                this.lastHandledStatus = null;
                if (body.avatar && user.avatar) {
                    this.recordAvatarChange();
                    this.saveLastAppliedAvatar(user.id, body.avatar, user.avatar);
                }
                if (!isCurrent()) return false;
                stage = "profile refresh";
                // Refresh the visible profile with the full server-confirmed user
                // so Discord's stores never receive a partial user object.
                Dispatcher.dispatch({ type: "USER_UPDATE", user });
                this.debugLog("Profile refreshed", { sync });
            } else {
                this.debugLog("Account request skipped", { sync, reason: "no changed account fields" });
            }

            if (!isCurrent()) return false;
            if ((automatic && this.settings.manualSyncMode) || ((automatic || options.scheduled || options.userRequested) && this.desiredStatus !== targetStatus)) {
                this.debugLog("Sync superseded", { sync });
                return false;
            }
            // Apply the presence before writing the custom status. Discord's
            // own status write persists the whole status section, including the
            // old custom_status, so writing the text first would be overwritten.
            if (options.applyPresence) {
                stage = "presence";
                await options.applyPresence();
                presenceApplied = true;
                if (!isCurrent()) return false;
            }
            const stillWanted = !(automatic || options.userRequested || options.scheduled)
                || this.desiredStatus === targetStatus;
            if (!stillWanted) {
                this.debugLog("Status write superseded", { sync, status: targetStatus, desired: this.desiredStatus });
                return false;
            }
            stage = "status";
            const text = profile.statusText?.trim();
            const settingsBody = {};
            // Manual changes repeat the presence here so the server value is
            // authoritative even if Discord's deferred status-section save is
            // still catching up after the profile write.
            if (changePresence || options.userRequested) settingsBody.status = targetStatus;
            if (this.settings.syncStatusMessage) {
                settingsBody.custom_status = this.buildCustomStatusPayload(profile);
            }
            if (Object.keys(settingsBody).length) {
                this.debugLog("Status request", {
                    sync, status: targetStatus, clearText: !text,
                    syncText: this.settings.syncStatusMessage
                });
                const response = await this.apiRequest(HTTP, "patch", "/users/@me/settings", settingsBody, sync);
                if (!isCurrent()) return false;
                this.debugLog("Status response", { sync, httpStatus: typeof response.status === "number" ? response.status : null });
            } else {
                this.debugLog("Status request skipped", { sync, reason: "status text sync is off" });
            }
            if (!isCurrent()) return false;
            this.lastHandledStatus = targetStatus;
            if ((changePresence || presenceApplied) && (!automatic || this.desiredStatus === targetStatus)) {
                this.lastObservedStatus = targetStatus;
            }
            this.hudDismissedStatus = null;
            if (!automatic && this.hudElement && this.hudTargetStatus === targetStatus) {
                if (this.settings.showSyncHUD) this.flashHUDMessage("Profile synced");
                else this.hideSyncHUD();
            }
            this.debugLog("Sync completed", { sync, elapsedMs: Date.now() - startedAt });
            return true;
        } catch (error) {
            this.debugLog("Sync failed", { sync, stage, accountUpdated, elapsedMs: Date.now() - startedAt, ...this.getErrorDiagnostics(error) });
            if (!isCurrent()) return false;
            const details = this.describeSyncError(error);
            const limited = this.serverCooldownUntil > Date.now();
            const retryable = this.isRetryableSyncError(error);
            // The account already changed. Let the status follow, otherwise the
            // profile and presence disagree until the next sync.
            let statusApplied = presenceApplied;
            if (!presenceApplied && accountUpdated && options.applyPresence && stage !== "presence" && this.desiredStatus === targetStatus) {
                try {
                    stage = "presence";
                    await options.applyPresence();
                    statusApplied = true;
                    this.debugLog("Presence applied to match the profile", { sync });
                } catch (presenceError) {
                    this.debugLog("Presence apply failed", { sync, ...this.getErrorDiagnostics(presenceError) });
                }
            }
            // A user-requested or scheduled change must not be lost because a
            // profile request failed. Cooldowns are the exception: keep the
            // status and profile together and let the dialog/schedule handle it.
            if (!statusApplied && !limited && this.desiredStatus === targetStatus
                && stage !== "presence" && (options.userRequested || options.scheduled)) {
                if (options.applyPresence) {
                    try {
                        stage = "presence";
                        await options.applyPresence();
                        statusApplied = true;
                        this.debugLog("Status applied after profile error", { sync });
                    } catch (presenceError) {
                        this.debugLog("Presence apply failed", { sync, ...this.getErrorDiagnostics(presenceError) });
                    }
                } else if (options.scheduled) {
                    // Scheduled changes have no original updater. Queue the
                    // status-only write; the heartbeat runs it after this sync.
                    this.pendingStatusOnly = targetStatus;
                    statusApplied = true;
                    this.debugLog("Status-only fallback queued", { sync });
                }
            }
            if (statusApplied) {
                if (limited || retryable) {
                    // Transient failure: retry the profile/text automatically.
                    // Leave lastHandledStatus unset so a presence event cannot
                    // cancel the queued retry.
                    this.debugLog(accountUpdated ? "Status text pending" : "Profile pending after status", {
                        sync, stage, retryable, limited
                    });
                    this.queueProfileCatchUp(targetStatus);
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
            if (options.userRequested && this.desiredStatus === targetStatus && limited) {
                // The profile hit Discord's limit. Never drop the user's status
                // choice: queue the status-only write so it is
                // applied as soon as this sync unwinds, and let the profile
                // catch up when Discord allows it.
                this.desiredStatus = targetStatus;
                this.pendingStatusOnly = targetStatus;
                this.lastHandledStatus = null;
                this.debugLog("Profile limited; status fallback queued", { sync, status: targetStatus });
                this.showStatusCooldown(targetStatus);
                return false;
            }
            if (options.scheduled && this.desiredStatus === targetStatus && limited) {
                this.scheduleStatusChange(targetStatus);
                return false;
            }
            if (automatic) {
                if (limited) {
                    this.deferAutoSync(targetStatus, changePresence, Math.ceil((this.serverCooldownUntil - Date.now()) / 1000));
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
                this.drainStatusOnly();
                this.drainStatusRequest();
            }
        }
    }

    checkResponse(response) {
        if (!response || response.ok === false || response.status >= 400) {
            throw response || new Error("Discord returned no response. Try again.");
        }
    }

    isRetryableSyncError(error) {
        const status = Number(error?.status ?? error?.response?.status);
        // Network/timeout failures and Discord server errors are transient.
        if (!Number.isFinite(status) || status <= 0) return true;
        // 429 retries after the cooldown recorded by describeSyncError.
        if (status === 429) return true;
        return status >= 500;
    }

    describeSyncError(error) {
        const body = error?.body || error?.response?.body || error || {};
        const retryValue = Number(body.retry_after ?? body.retryAfter);
        const retryAfter = Number.isFinite(retryValue) && retryValue > 0 ? retryValue : 0;
        if (retryAfter > 0) {
            this.serverCooldownUntil = Date.now() + Math.min(Math.ceil(retryAfter * 1000), this.MAX_COOLDOWN_MS);
            this.serverCooldownEstimated = false;
        }
        const fieldRateLimit = Object.values(body.errors || {}).some(field =>
            Array.isArray(field?._errors) && field._errors.some(item =>
                typeof item.code === "string" && item.code.includes("RATE_LIMIT")));
        if ((error?.status ?? error?.response?.status) === 429 || fieldRateLimit) {
            if (!retryAfter) {
                // Discord confirmed a limit but gave no duration. Estimate it
                // from our own history and label that estimate in the UI.
                this.serverCooldownUntil = Date.now() + this.estimateProfileCooldownMs();
                this.serverCooldownEstimated = true;
                this.debugLog("Cooldown estimated", {
                    seconds: Math.ceil((this.serverCooldownUntil - Date.now()) / 1000),
                    recentChanges: this.avatarHistory.length
                });
            }
            return retryAfter > 0 ? `Try again in ${Math.ceil(retryAfter)} seconds.` : "Discord is limiting changes. Please try again later.";
        }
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

    profileSaved(statusKey) {
        this.saveSettings();
        this.debugLog("Preset saved", { status: statusKey });
        this.hudDismissedStatus = null;
        if (!this.settings.manualSyncMode) {
            const current = this.desiredStatus || this.getCurrentStatus();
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
        dialog.setAttribute("aria-label", title);
        Object.assign(dialog.style, {
            width: "min(420px, 100%)", boxSizing: "border-box", padding: "20px",
            border: "1px solid #3f4147", borderRadius: "8px", background: "#313338",
            color: "#f2f3f5", boxShadow: "0 16px 48px #0009", font: "14px/1.4 var(--font-primary, 'gg sans', sans-serif)"
        });

        const heading = document.createElement("h2");
        heading.textContent = title;
        Object.assign(heading.style, { margin: "0 0 12px", fontSize: "18px" });

        const input = document.createElement("input");
        input.type = "text";
        input.autofocus = true;
        input.value = currentValue || "";
        input.maxLength = maxLength;
        input.setAttribute("aria-label", title);
        input.placeholder = title;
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
            onSave(input.value);
            close();
        };
        actions.append(
            makeButton("Cancel", false, close),
            makeButton("Save", true, save)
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
            ? "Save, close settings, then Sync now. Blank name keeps your name."
            : "Applies automatically for this status. Blank name keeps your name.";
    }

    getCollectibleConfig(kind) {
        return kind === "decoration"
            ? {
                field: "avatarDecorationSku",
                list: "decorations",
                label: "Avatar decoration",
                clearLabel: "No decoration"
            }
            : {
                field: "nameplateSku",
                list: "nameplates",
                label: "Nameplate",
                clearLabel: "No nameplate"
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
            { value: "__unset__", label: "Leave unchanged" },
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
            options.push({ value: current, label: `Current (${current})` });
        }
        if (saved && !seen.has(saved)) {
            seen.add(saved);
            options.push({ value: saved, label: `Saved (${saved})` });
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
        this.profileSaved(statusKey);
    }

    openCollectibleEditor(statusKey, kind, select) {
        const config = this.getCollectibleConfig(kind);
        const profile = this.settings.profiles?.[statusKey];
        if (!profile) return;
        const currentValue = this.hasOwn(profile, config.field) ? profile[config.field] : "";
        this.openTextEditor(`${config.label} SKU`, currentValue, 32, value => {
            const sku = value.trim();
            if (sku && !/^\d+$/.test(sku)) {
                this.toast("Enter a numeric collectible SKU, or choose Leave unchanged.", { type: "error" });
                return;
            }
            if (sku) profile[config.field] = sku;
            else delete profile[config.field];
            this.renderCollectibleSelect(select, kind, statusKey);
            this.profileSaved(statusKey);
        });
    }

    getSettingsPanel() {
        const panel = document.createElement("div");
        panel.className = "sts-panel";

        panel.innerHTML = `
            <style>
                .sts-panel { padding: 16px; color: #dbdee1; font: 14px/1.45 var(--font-primary, "gg sans", "Helvetica Neue", sans-serif); }
                .sts-section { margin-bottom: 24px; padding-bottom: 18px; border-bottom: 1px solid #3f4147; }
                .sts-title { font-size: 16px; font-weight: 700; margin-bottom: 12px; color: #f2f3f5; }
                .sts-switch-row { display: flex; align-items: center; justify-content: space-between; gap: 18px; margin-bottom: 8px; background: #2b2d31; padding: 12px 14px; border-radius: 8px; }
                .sts-switch-info { min-width: 0; }
                .sts-switch-title { font-weight: 600; color: #fff; font-size: 14px; }
                .sts-switch-desc { font-size: 12px; color: #b5bac1; margin-top: 2px; line-height: 1.4; }
                .sts-switch-row input[type=checkbox] { accent-color: #5865f2; width: 18px; height: 18px; flex: 0 0 auto; }
                .sts-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
                .sts-card { background: #2b2d31; border-radius: 8px; padding: 16px; border: 1px solid #3f4147; }
                .sts-card-header { font-size: 15px; font-weight: 700; margin-bottom: 12px; display: flex; align-items: center; gap: 8px; }
                .sts-input-group { margin-bottom: 12px; }
                .sts-profile-hint { color: #b5bac1; font-size: 12px; margin: -2px 0 12px; }
                .sts-profile-field { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
                .sts-profile-value { color: #f2f3f5; overflow-wrap: anywhere; }
                .sts-profile-empty { color: #80848e; font-style: italic; }
                .sts-edit-btn { flex: 0 0 auto; padding: 6px 10px; background: #4e5058; }
                .sts-label { font-size: 12px; font-weight: 600; color: #b9bbbe; margin-bottom: 4px; display: block; }
                .sts-input { width: 100%; box-sizing: border-box; background: #1e1f22; border: 1px solid #1e1f22; border-radius: 4px; padding: 9px 10px; color: #f2f3f5; font-size: 13px; pointer-events: auto; user-select: text; cursor: text; }
                .sts-input:focus { outline: 1px solid #5865f2; border-color: #5865f2; }
                .sts-select { width: 100%; box-sizing: border-box; background: #1e1f22; border: 1px solid #1e1f22; border-radius: 4px; padding: 8px 9px; color: #f2f3f5; font-size: 12px; cursor: pointer; pointer-events: auto; }
                .sts-select:focus { outline: 1px solid #5865f2; border-color: #5865f2; }
                .sts-collectible-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 6px; }
                .sts-btn-small { padding: 5px 8px; font-size: 11px; }
                .sts-btn:disabled { opacity: .6; cursor: default; }
                .sts-avatar-wrapper { position: relative; width: 56px; height: 56px; }
                .sts-pfp-preview { width: 50px; height: 50px; border-radius: 50%; object-fit: cover; position: absolute; top: 3px; left: 3px; background: #202225; border: 2px solid #5865f2; }
                .sts-pfp-row { display: flex; align-items: center; gap: 14px; margin-top: 8px; }
                .sts-btn { background: #5865f2; color: #fff; border: none; border-radius: 4px; padding: 8px 12px; font-size: 12px; cursor: pointer; font-weight: 600; }
                .sts-btn:hover { background: #4752c4; }
                .sts-btn-secondary { background: #4f545c; }
                .sts-btn-secondary:hover { background: #3c4046; }
                .sts-btn-danger { background: #ed4245; }
                .sts-btn-danger:hover { background: #c03537; }
            </style>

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
                        <div class="sts-switch-title">Avatar decoration</div>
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

            <div class="sts-section" style="border-bottom: none;">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px;">
                    <div class="sts-title" style="margin-bottom: 0;">Profiles</div>
                    <button type="button" class="sts-btn sts-btn-secondary" id="sts-refresh-collectibles">Refresh owned items</button>
                </div>
                <div class="sts-switch-desc" id="sts-collectibles-status" style="margin: 0 0 12px;">Owned decorations and nameplates load from Discord.</div>
                <div class="sts-grid" id="sts-cards-container"></div>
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
                <textarea id="sts-debug-log" class="sts-input" readonly aria-label="Debug log" rows="8" spellcheck="false" style="font-family:monospace; font-size:11px; resize:vertical;"></textarea>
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
            this.settings.manualSyncMode = !e.target.checked;
            this.pendingAutoSync = null;
            this.hudDismissedStatus = null;
            this.saveSettings();
            this.hideSyncHUD();
            this.debugLog("Sync mode changed", { automatic: e.target.checked });
            this.onDetectedStatusEvent(this.getCurrentStatus(), "Mode changed", { force: true });
            panel.querySelectorAll(".sts-profile-hint").forEach(hint => {
                hint.textContent = this.getProfileHint();
            });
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
                // Apply the newly enabled feature to the current status.
                if (e.target.checked && !this.settings.manualSyncMode) {
                    const current = this.getCurrentStatus() || this.desiredStatus;
                    if (current && this.settings.profiles[current]) {
                        this.onDetectedStatusEvent(current, "Feature enabled", { force: true });
                    }
                }
            });
        }

        const cardsContainer = panel.querySelector("#sts-cards-container");
        const collectibleRefs = [];
        const statusConfigs = [
            { key: "online", label: "Online", color: "#3ba55c" },
            { key: "idle", label: "Idle / Away", color: "#faa81a" },
            { key: "dnd", label: "Do Not Disturb", color: "#ed4245" },
            { key: "invisible", label: "Invisible", color: "#747f8d" }
        ];

        statusConfigs.forEach(cfg => {
            const prof = this.settings.profiles[cfg.key] || {};
            const card = document.createElement("div");
            card.className = "sts-card";

            card.innerHTML = `
                <div class="sts-card-header" style="color: ${cfg.color};">
                    <span style="font-size: 10px;">●</span> ${cfg.label}
                </div>

                <div class="sts-input-group">
                    <label class="sts-label">Display Name</label>
                    <div class="sts-profile-field">
                        <span class="sts-profile-value sts-display-name ${prof.displayName ? "" : "sts-profile-empty"}">${this.escapeHTML(prof.displayName || "Not set")}</span>
                        <button type="button" class="sts-btn sts-edit-btn sts-edit-name">Edit</button>
                    </div>
                </div>

                <div class="sts-input-group">
                    <label class="sts-label">Status message</label>
                    <div class="sts-profile-field">
                        <span class="sts-profile-value sts-status-text ${prof.statusText ? "" : "sts-profile-empty"}">${this.escapeHTML(prof.statusText || "Not set")}</span>
                        <button type="button" class="sts-btn sts-edit-btn sts-edit-status">Edit</button>
                    </div>
                </div>

                <div class="sts-input-group">
                    <label class="sts-label" for="sts-decoration-${cfg.key}">Avatar decoration</label>
                    <select class="sts-select sts-decoration-select" id="sts-decoration-${cfg.key}" aria-label="${cfg.label} avatar decoration preset"></select>
                    <div class="sts-collectible-actions">
                        <button type="button" class="sts-btn sts-btn-secondary sts-btn-small sts-decoration-custom" title="Enter a SKU from a decoration you own.">Custom SKU</button>
                    </div>
                </div>

                <div class="sts-input-group">
                    <label class="sts-label" for="sts-nameplate-${cfg.key}">Nameplate</label>
                    <select class="sts-select sts-nameplate-select" id="sts-nameplate-${cfg.key}" aria-label="${cfg.label} nameplate preset"></select>
                    <div class="sts-collectible-actions">
                        <button type="button" class="sts-btn sts-btn-secondary sts-btn-small sts-nameplate-custom" title="Enter a SKU from a nameplate you own.">Custom SKU</button>
                    </div>
                </div>

                <div class="sts-profile-hint">${this.getProfileHint()}</div>

                <div class="sts-input-group">
                    <label class="sts-label">Avatar <span style="font-size:10px; color:#8e9297;">PNG, JPG, GIF</span></label>
                    <div class="sts-pfp-row">
                        <div class="sts-avatar-wrapper">
                            <img class="sts-pfp-preview" src="${prof.avatar || "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='48' height='48' viewBox='0 0 24 24'><rect fill='%23202225' width='24' height='24'/></svg>"}" alt="PFP">
                        </div>
                        <div>
                            <input type="file" accept="image/*" class="sts-file-input" style="display: none;">
                            <button class="sts-btn sts-btn-choose">Choose image</button>
                            <button class="sts-btn sts-btn-danger sts-btn-remove" style="${prof.avatar ? "" : "display:none;"}">Remove</button>
                        </div>
                    </div>
                </div>

            `;

            const nameValue = card.querySelector(".sts-display-name");
            card.querySelector(".sts-edit-name").addEventListener("click", () => {
                this.openTextEditor("Display name", this.settings.profiles[cfg.key].displayName, 32, value => {
                    this.settings.profiles[cfg.key].displayName = value.trim();
                    nameValue.textContent = value.trim() || "Not set";
                    nameValue.classList.toggle("sts-profile-empty", !value.trim());
                    this.profileSaved(cfg.key);
                });
            });

            const statusValue = card.querySelector(".sts-status-text");
            card.querySelector(".sts-edit-status").addEventListener("click", () => {
                this.openTextEditor("Status message", this.settings.profiles[cfg.key].statusText, 128, value => {
                    this.settings.profiles[cfg.key].statusText = value.trim();
                    statusValue.textContent = value.trim() || "Not set";
                    statusValue.classList.toggle("sts-profile-empty", !value.trim());
                    this.profileSaved(cfg.key);
                });
            });

            const decorationSelect = card.querySelector(".sts-decoration-select");
            const nameplateSelect = card.querySelector(".sts-nameplate-select");
            this.renderCollectibleSelect(decorationSelect, "decoration", cfg.key);
            this.renderCollectibleSelect(nameplateSelect, "nameplate", cfg.key);
            collectibleRefs.push(
                { select: decorationSelect, kind: "decoration", statusKey: cfg.key },
                { select: nameplateSelect, kind: "nameplate", statusKey: cfg.key }
            );

            decorationSelect.addEventListener("change", () => {
                this.updateCollectiblePreset(cfg.key, "avatarDecorationSku", decorationSelect.value);
                this.renderCollectibleSelect(decorationSelect, "decoration", cfg.key);
            });
            nameplateSelect.addEventListener("change", () => {
                this.updateCollectiblePreset(cfg.key, "nameplateSku", nameplateSelect.value);
                this.renderCollectibleSelect(nameplateSelect, "nameplate", cfg.key);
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

                this.processImageUpload(file, (dataUrl) => {
                    this.settings.profiles[cfg.key].avatar = dataUrl;
                    pfpPreview.src = dataUrl;
                    removeBtn.style.display = "inline-block";
                    this.profileSaved(cfg.key);
                });
            });

            removeBtn.addEventListener("click", () => {
                fileInput.value = "";
                this.settings.profiles[cfg.key].avatar = null;
                pfpPreview.src = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='48' height='48' viewBox='0 0 24 24'><rect fill='%23202225' width='24' height='24'/></svg>";
                removeBtn.style.display = "none";
                this.profileSaved(cfg.key);
            });

            cardsContainer.appendChild(card);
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
