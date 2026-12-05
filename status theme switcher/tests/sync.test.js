const { test } = require("node:test");
const assert = require("node:assert/strict");
const Plugin = require("../StatusThemeSwitcher.plugin.js");

global.BdApi = { Data: { load() {}, save() {} } };
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture({ responseFormat = "object", get, patch } = {}) {
    const plugin = new Plugin();
    plugin.settings = structuredClone(plugin.defaultSettings);
    const account = { id: "test-user", username: "test", global_name: "Original", avatar: "original" };
    const requests = [], logs = [], toasts = [], prompts = [];
    let presence = "online";
    for (const status of ["online", "idle", "dnd", "invisible"]) {
        plugin.settings.profiles[status] = {
            displayName: `${status} name`, avatar: `data:image/png;base64,${status}`, statusText: `${status} text`
        };
    }
    const wrap = body => ({ status: 200, ok: true, body: responseFormat === "string" ? JSON.stringify(body) : body });
    const HTTP = {
        async get(req) {
            requests.push({ method: "get", ...req });
            return get ? get(req) : wrap({ ...account });
        },
        async patch(req) {
            requests.push({ method: "patch", ...req });
            if (patch) return patch(req);
            if (req.url === "/users/@me") {
                if (req.body.global_name) account.global_name = req.body.global_name;
                if (req.body.avatar) account.avatar = `hash-${req.body.avatar}`;
                if (Object.hasOwn(req.body, "avatar_decoration_sku_id")) {
                    if (req.body.avatar_decoration_sku_id) {
                        account.avatar_decoration_data = { sku_id: req.body.avatar_decoration_sku_id };
                    } else {
                        delete account.avatar_decoration_data;
                    }
                }
                if (Object.hasOwn(req.body, "nameplate_sku_id")) {
                    if (req.body.nameplate_sku_id) {
                        account.collectibles = { ...(account.collectibles || {}), nameplate: { sku_id: req.body.nameplate_sku_id } };
                    } else {
                        delete account.collectibles?.nameplate;
                    }
                }
                return wrap({ ...account });
            }
            return wrap(req.body);
        }
    };
    plugin.getModules = () => ({ HTTP, UserStore: { getCurrentUser: () => account },
        PresenceStore: { getStatus: () => presence }, Dispatcher: { dispatch() {} } });
    plugin.debugLog = (event, details) => logs.push({ event, ...details });
    plugin.toast = (message, options) => toasts.push({ message, ...options });
    plugin.showSyncHUD = (...args) => prompts.push(args);
    plugin.flashHUDMessage = () => {};
    plugin.saveSettings = () => {};
    return { plugin, account, requests, logs, toasts, prompts, setPresence: value => { presence = value; } };
}

function statusAction(f, initialStatus = "online") {
    const section = { status: { value: initialStatus }, showCurrentGame: true };
    const settings = { getCurrentValue: () => ({ status: section }) };
    let writes = 0;
    const original = (category, updater) => {
        assert.equal(category, "status");
        writes++;
        updater(section);
        f.setPresence(section.status.value);
        return Promise.resolve();
    };
    const update = value => f.plugin.guardStatusUpdate(settings, null,
        ["status", draft => { draft.status.value = value; }], original);
    return { section, update, settings, original, get writes() { return writes; } };
}

test("strict mode holds the status and profile during a known cooldown", async () => {
    const f = fixture();
    const action = statusAction(f);
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    let popup;
    f.plugin.showStatusCooldown = target => { popup = target; };
    await action.update("idle");
    await settle();
    assert.equal(action.writes, 0, "the native updater is suppressed until the profile can follow");
    assert.equal(action.section.status.value, "online", "the last matched status is held");
    assert.equal(f.requests.length, 0, "no blocked profile or status-only write is attempted");
    assert.equal(popup, "idle");
    assert.equal(f.plugin.scheduledStatus, null);
    assert.equal(f.plugin.pendingAutoSync, null);
    assert.equal(f.plugin.pendingStatusRequest?.status, "idle");
    assert.equal(f.plugin.pendingStatusRequest?.strictHold, true);
    assert.equal(f.plugin.desiredStatus, "idle");

    f.plugin.serverCooldownUntil = 0;
    f.plugin.pendingStatusRequest.nextAttemptAt = 0;
    f.plugin.drainStatusRequest();
    await settle();
    assert.equal(action.writes, 1, "the held status applies once the profile write is allowed");
    assert.equal(action.section.status.value, "idle");
    assert.equal(f.plugin.pendingStatusRequest, null);
    assert.equal(f.plugin.lastProfileStatus, "idle");
    assert.equal(f.plugin.lastHandledStatus, "idle");
    const accountPatch = f.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert.equal(accountPatch.body.global_name, "idle name");
    assert.equal(f.requests.at(-1).body.status, "idle");
});

test("legacy cooldown mode still applies the status now when strict matching is off", async () => {
    const f = fixture();
    const action = statusAction(f);
    f.plugin.settings.strictProfileMatching = false;
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    let popup;
    f.plugin.showStatusCooldown = target => { popup = target; };
    await action.update("idle");
    await settle();
    assert.equal(action.writes, 0);
    assert.equal(action.section.status.value, "online");
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].body.status, "idle");
    assert.equal(popup, "idle");
    assert.equal(f.plugin.pendingAutoSync?.status, "idle");
});

test("manual mode changes presence through Discord without applying any preset fields", async () => {
    for (const cooldown of [0, 60_000]) {
        const f = fixture();
        f.plugin.settings.manualSyncMode = true;
        f.plugin.serverCooldownUntil = Date.now() + cooldown;
        const action = statusAction(f);
        await action.update("idle");
        f.plugin.checkCurrentStatus();
        assert.equal(action.writes, 1);
        assert.equal(action.section.status.value, "idle");
        assert.equal(f.requests.length, 0);
        assert.equal(f.prompts.at(-1)[0], "idle");
    }
});

test("switching to manual mode releases a held presence choice without applying its preset", async () => {
    const f = fixture();
    const action = statusAction(f);
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.showStatusCooldown = () => {};
    await action.update("idle");
    f.plugin.changeSyncMode(false);
    await settle();
    assert.equal(f.plugin.pendingStatusRequest, null);
    assert.equal(f.plugin.pendingAutoSync, null);
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.requests[0].body, { status: "idle" });
});

test("Invisible is always allowed; its profile waits for the cooldown", async () => {
    const f = fixture();
    const action = statusAction(f);
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.showStatusCooldown = () => assert.fail("Invisible must not open the blocking popup");
    await action.update("invisible");
    assert.equal(action.writes, 1);
    assert.equal(action.section.status.value, "invisible");
    f.plugin.onDetectedStatusEvent("invisible", "test");
    assert.equal(f.requests.length, 0);
    assert.equal(f.plugin.pendingAutoSync.status, "invisible");
    // The name/avatar catch up once the cooldown ends, without touching the status.
    f.plugin.serverCooldownUntil = 0;
    f.plugin.pendingAutoSync.dueAt = 0;
    f.plugin.drainAutoSync();
    await settle();
    assert.equal(f.plugin.lastHandledStatus, "invisible");
    assert(!("status" in f.requests.at(-1).body));
});

test("an allowed setting change invokes the updater once and preserves other fields", async () => {
    const f = fixture();
    const action = statusAction(f);
    let calls = 0;
    await f.plugin.guardStatusUpdate(action.settings, null, ["status", draft => {
        calls++;
        draft.status.value = "dnd";
    }], action.original);
    await settle();
    assert.equal(calls, 1);
    assert.equal(action.writes, 1);
    assert.equal(action.section.status.value, "dnd");
    assert.equal(action.section.showCurrentGame, true);
});

test("editing an unrelated status preference keeps a held status choice", async () => {
    const f = fixture();
    const action = statusAction(f);
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.showStatusCooldown = () => {};
    await action.update("dnd");
    const held = f.plugin.pendingStatusRequest;
    assert.equal(held?.status, "dnd");
    f.plugin.showStatusCooldown = () => assert.fail("Unrelated preferences must remain editable");
    await f.plugin.guardStatusUpdate(action.settings, null, ["status", draft => {
        draft.showCurrentGame = false;
    }], action.original);
    assert.equal(action.section.showCurrentGame, false);
    assert.equal(action.section.status.value, "online");
    assert.equal(f.plugin.pendingStatusRequest, held);
    assert.equal(f.plugin.desiredStatus, "dnd");
});

test("explicitly scheduled changes run after cooldown, including in manual mode", async () => {
    const f = fixture();
    f.plugin.settings.manualSyncMode = true;
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.scheduleStatusChange("idle");
    assert.equal(f.requests.length, 0);
    assert.equal(f.plugin.scheduledStatus.status, "idle");
    f.plugin.serverCooldownUntil = 0;
    f.plugin.scheduledStatus.dueAt = 0;
    f.plugin.drainScheduledStatus();
    await settle();
    assert.equal(f.requests.at(-1).body.status, "idle");
    assert.equal(f.plugin.lastHandledStatus, "idle");
});

test("an explicitly scheduled switch stops retrying after persistent network errors", async () => {
    for (const manual of [true, false]) {
        const f = fixture({ get: () => { throw { status: 503 }; } });
        f.plugin.settings.manualSyncMode = manual;
        f.plugin.scheduleStatusChange("idle");
        await settle();
        for (const attempt of [1, 2]) {
            assert.equal(f.plugin.scheduledStatus.attempt, attempt);
            f.plugin.scheduledStatus.dueAt = 0;
            f.plugin.drainScheduledStatus();
            await settle();
        }
        assert.equal(f.plugin.scheduledStatus, null);
        assert.equal(f.requests.length, 3);
        assert.equal(f.toasts.length, 1);
    }
});

test("turning off the held preset's account fields releases its status during cooldown", async () => {
    const f = fixture();
    const action = statusAction(f);
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.showStatusCooldown = () => {};
    await action.update("idle");
    const pending = f.plugin.pendingStatusRequest;
    assert(pending.nextAttemptAt > Date.now());
    f.plugin.settings.profiles.idle.fields = {
        displayName: false, avatar: false, avatarDecoration: false, nameplate: false
    };
    f.plugin.drainSyncQueues();
    await settle();
    assert.equal(action.section.status.value, "idle");
    assert.equal(f.plugin.pendingStatusRequest, null);
    assert(!f.requests.some(req => req.url === "/users/@me" && req.method === "patch"));
});

test("a new Invisible choice cancels an earlier scheduled status", async () => {
    const f = fixture();
    const action = statusAction(f);
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.scheduleStatusChange("idle");
    await action.update("invisible");
    assert.equal(f.plugin.scheduledStatus, null);
    assert.equal(action.section.status.value, "invisible");
    assert.equal(f.requests.length, 0);
});

test("a presence change from another device cancels a scheduled status", () => {
    const f = fixture();
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.scheduleStatusChange("idle");
    f.setPresence("invisible");
    f.plugin.drainScheduledStatus();
    assert.equal(f.plugin.scheduledStatus, null);
    assert.equal(f.requests.length, 0);
});

test("a server rate limit holds the status and only retries the newest explicit choice", async () => {
    const f = fixture({ patch: req => {
        if (req.url === "/users/@me") throw { status: 429, body: { retry_after: 90 } };
        return { status: 200, ok: true, body: { ...req.body } };
    } });
    const action = statusAction(f);
    let popup;
    f.plugin.showStatusCooldown = target => { popup = target; };
    // Even many recent avatar changes must not predict a rate limit.
    f.plugin.avatarHistory = Array(10).fill(Date.now());
    await action.update("idle");
    await settle();
    assert.equal(f.requests.length, 2, "account check, then the rate-limited profile change");
    assert.equal(action.writes, 0);
    assert.equal(action.section.status.value, "online");
    assert.equal(popup, "idle");
    assert.equal(f.plugin.pendingStatusRequest?.status, "idle");
    assert.equal(f.plugin.pendingStatusRequest?.strictHold, true);
    assert.equal(f.plugin.pendingAutoSync, null);
    assert(f.plugin.getSyncCooldownSeconds() >= 89);
    assert.equal(f.plugin.serverCooldownEstimated, false);
    await action.update("dnd");
    await settle();
    assert.equal(f.requests.length, 2, "the known cooldown needs no profile attempt");
    assert.equal(popup, "dnd");
    assert.equal(f.plugin.pendingStatusRequest?.status, "dnd", "only the newest choice is queued");
    assert.equal(f.plugin.desiredStatus, "dnd");
});

test("a profile validation error holds the last matched status instead of advancing it", async () => {
    const f = fixture({ patch: () => { throw { status: 400, body: { code: 50035,
        errors: { global_name: { _errors: [{ code: "BASE_TYPE_MAX_LENGTH", message: "Name too long" }] } } } }; } });
    const action = statusAction(f);
    f.plugin.showStatusCooldown = () => assert.fail("Not a rate limit");
    await action.update("idle");
    await settle();
    assert.equal(action.writes, 0, "the status must not move ahead of a failed profile");
    assert.equal(action.section.status.value, "online");
    assert.equal(f.plugin.getSyncCooldownSeconds(), 0);
    assert.equal(f.plugin.pendingStatusRequest, null);
    assert.equal(f.plugin.pendingAutoSync, null, "a validation error is not retried");
    assert(f.toasts.some(toast => toast.type === "error"));
});

test("a transient profile failure holds the status and retries the explicit choice", async () => {
    let failCheck = true;
    const f = fixture({ get: () => {
        if (failCheck) {
            failCheck = false;
            throw { status: 503, body: { message: "Service unavailable" } };
        }
        return { status: 200, ok: true, body: { ...f.account } };
    } });
    const action = statusAction(f);
    await action.update("dnd");
    await settle();
    assert.equal(action.writes, 0, "the status is held while the profile is unavailable");
    assert.equal(action.section.status.value, "online");
    assert.equal(f.plugin.pendingStatusRequest?.status, "dnd");
    assert(f.plugin.pendingStatusRequest.nextAttemptAt > Date.now(), "the profile retry is delayed");

    f.plugin.pendingStatusRequest.nextAttemptAt = 0;
    f.plugin.drainStatusRequest();
    await settle();
    assert.equal(action.writes, 1);
    assert.equal(action.section.status.value, "dnd");
    assert.equal(f.plugin.lastHandledStatus, "dnd");
    const accountPatch = f.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert.equal(accountPatch.body.global_name, "dnd name");
});

test("transient settings errors retry only the settings route a bounded number of times", async () => {
    let statusWrites = 0;
    const f = fixture({ patch: request => {
        if (request.url === "/users/@me/settings") {
            statusWrites++;
            throw { status: 503, body: { message: "Service unavailable" } };
        }
        if (request.body.avatar) f.account.avatar = `hash-${request.body.avatar}`;
        return { status: 200, ok: true, body: { ...f.account } };
    } });
    f.plugin.onDetectedStatusEvent("idle", "test");
    await settle();
    assert.equal(statusWrites, 1);
    assert.equal(f.plugin.pendingSettingsRetry.attempt, 1);
    assert(f.plugin.pendingSettingsRetry.dueAt > Date.now(), "the retry is delayed");

    f.plugin.pendingSettingsRetry.dueAt = 0;
    await f.plugin.drainSettingsRetry();
    assert.equal(statusWrites, 2);
    assert.equal(f.plugin.pendingSettingsRetry.attempt, 2);

    f.plugin.pendingSettingsRetry.dueAt = 0;
    await f.plugin.drainSettingsRetry();
    assert.equal(statusWrites, 3);
    assert.equal(f.plugin.pendingSettingsRetry, null, "retries stop after three attempts");
    assert.equal(f.requests.filter(request => request.url === "/users/@me").length, 2,
        "the account is checked and updated only once");
    assert(f.toasts.some(toast => toast.type === "error"), "the final failure is reported once");
});

test("rate-limit field errors without retry_after use an explicitly estimated timer", async () => {
    const f = fixture({ patch: () => { throw { status: 400, body: {
        errors: { avatar: { _errors: [{ code: "AVATAR_RATE_LIMIT", message: "Too fast" }] } } } }; } });
    const action = statusAction(f);
    f.plugin.showStatusCooldown = () => {};
    await action.update("idle");
    await settle();
    assert.equal(action.writes, 0);
    assert.equal(f.plugin.serverCooldownEstimated, true);
    assert(f.plugin.getSyncCooldownSeconds() >= 59);
});

test("estimated cooldown waits for the 10-minute avatar window to free up", () => {
    const f = fixture();
    const now = Date.now();
    // Two changes just now: the oldest must age out of the rolling window.
    f.plugin.avatarHistory = [now - 60_000, now - 30_000];
    const seconds = f.plugin.estimateProfileCooldownMs() / 1000;
    assert(seconds >= 8 * 60, `waits for the oldest change (${seconds}s)`);
    assert(seconds <= 10 * 60);
    f.plugin.avatarHistory = [];
    assert.equal(f.plugin.estimateProfileCooldownMs(), 60_000);
});

test("an unexpired profile cooldown survives restart for the same Discord account", () => {
    const originalData = BdApi.Data;
    const values = new Map();
    BdApi.Data = { save: (_plugin, key, value) => values.set(key, value), load: (_plugin, key) => values.get(key) };
    try {
        const f = fixture();
        f.plugin.describeSyncError({ status: 429, headers: { "Retry-After": "60" } });
        const next = fixture();
        next.plugin.restoreProfileCooldown();
        assert.equal(next.plugin.serverCooldownUntil, f.plugin.serverCooldownUntil);
        assert.equal(next.plugin.serverCooldownEstimated, false);
        next.account.id = "another-user";
        next.plugin.restoreProfileCooldown();
        assert.equal(next.plugin.serverCooldownUntil, 0);
    } finally {
        BdApi.Data = originalData;
    }
});

test("a long server-directed profile cooldown is never shortened by an estimated or shorter response", () => {
    const f = fixture();
    f.plugin.describeSyncError({ response: {
        status: 429, body: '{"retry_after":7200}', headers: { "Retry-After": "2" }
    } });
    const deadline = f.plugin.serverCooldownUntil;
    assert(deadline >= Date.now() + 7_199_000);
    f.plugin.describeSyncError({ status: 429 });
    f.plugin.describeSyncError({ status: 429, body: { retry_after: 2 } });
    assert.equal(f.plugin.serverCooldownUntil, deadline);
    assert.equal(f.plugin.serverCooldownEstimated, false);
});

test("a global limit pauses even status-only writes and collectible reads", async () => {
    const f = fixture({ patch: () => ({
        status: 429, ok: false, headers: { "X-RateLimit-Scope": "global", "Retry-After": "90" }
    }) });
    await f.plugin.applyStatusOnly("online");
    assert(f.plugin.globalCooldownUntil >= Date.now() + 89_000);
    await f.plugin.applyStatusOnly("idle");
    assert.equal(f.plugin.pendingSettingsRetry.status, "idle");
    await assert.rejects(f.plugin.loadOwnedCollectibles(), error => error.blockedByGlobal === true);
    assert.equal(f.requests.length, 1);
});

test("a nested status field limit retries only the settings write", async () => {
    const f = fixture({ patch: request => request.url === "/users/@me/settings"
        ? { ok: false, status: 400, body: JSON.stringify({ errors: {
            custom_status: { text: { _errors: [{ code: "CUSTOM_STATUS_RATE_LIMIT" }] } }
        } }) }
        : { status: 200, body: { ...f.account } } });
    f.plugin.onDetectedStatusEvent("dnd", "test");
    await settle();
    assert.equal(f.plugin.pendingSettingsRetry?.status, "dnd");
    assert(f.plugin.settingsCooldownUntil > Date.now());
    assert.equal(f.plugin.serverCooldownUntil, 0);
});

test("the clock owns the name while the status switcher can still change its other fields", () => {
    const f = fixture();
    const previousData = BdApi.Data;
    const previousPlugins = BdApi.Plugins;
    BdApi.Plugins = { isEnabled: plugin => plugin === "NameChangeTime" };
    BdApi.Data = { ...previousData, load: (plugin, key) =>
        plugin === "NameChangeTime" && key === "settings" ? { enabled: true } : null };
    try {
        const profile = f.plugin.settings.profiles.online;
        let body = f.plugin.buildAccountPatchBody(profile, f.account, "online");
        assert.equal(Object.hasOwn(body, "global_name"), false);
        assert.equal(body.avatar, profile.avatar);
        BdApi.Plugins.isEnabled = () => false;
        body = f.plugin.buildAccountPatchBody(profile, f.account, "online");
        assert.equal(body.global_name, profile.displayName);
    } finally {
        BdApi.Data = previousData;
        BdApi.Plugins = previousPlugins;
    }
});

test("a shared account limit from the clock holds the profile without blocking ordinary settings", () => {
    const f = fixture();
    const previousData = BdApi.Data;
    const deadline = Date.now() + 80_000;
    BdApi.Data = { ...previousData, load: (plugin, key) =>
        plugin === "NameChangeTime" && key === "profileCooldown" ? { userId: f.account.id, sharedUntil: deadline } : null };
    try {
        assert.equal(f.plugin.profileCooldownDeadline("dnd"), deadline);
        assert.equal(f.plugin.settingsCooldownDeadline(), 0);
    } finally {
        BdApi.Data = previousData;
    }
});

test("Change status only now applies the status and syncs the profile after the cooldown", async () => {
    const f = fixture();
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    await f.plugin.applyStatusOnly("idle");
    await settle();
    assert.deepEqual(f.requests.at(-1).body, {
        status: "idle",
        custom_status: { text: "idle text", emoji_name: null, emoji_id: null, expires_at: null }
    });
    assert.equal(f.plugin.desiredStatus, "idle");
    assert.equal(f.plugin.pendingAutoSync.status, "idle");
    assert.equal(f.plugin.lastHandledStatus, null, "the profile is still pending");
    assert.equal(f.toasts.length, 0, "no redundant bottom-right notification");
    const count = f.requests.length;
    f.plugin.drainAutoSync();
    await settle();
    assert.equal(f.requests.length, count, "no profile write while the cooldown is active");
    f.plugin.serverCooldownUntil = 0;
    f.plugin.pendingAutoSync.dueAt = 0;
    f.plugin.drainAutoSync();
    await settle();
    assert.equal(f.plugin.lastHandledStatus, "idle");
    const accountPatch = f.requests.find(req => req.method === "patch" && req.url === "/users/@me");
    assert.equal(accountPatch.body.global_name, "idle name");
    assert(!("status" in f.requests.at(-1).body), "the catch-up must not rewrite the status");
});

test("status-only changes in manual mode prompt for the profile later", async () => {
    const f = fixture();
    f.plugin.settings.manualSyncMode = true;
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    await f.plugin.applyStatusOnly("dnd");
    await settle();
    assert.deepEqual(f.requests.at(-1).body, {
        status: "dnd",
        custom_status: { text: "dnd text", emoji_name: null, emoji_id: null, expires_at: null }
    });
    assert.equal(f.plugin.pendingAutoSync, null);
    assert.equal(f.prompts.at(-1)[0], "dnd");
});

test("a failed status write still applies the status so the profile stays in sync", async () => {
    const f = fixture({ patch: req => {
        if (req.url === "/users/@me/settings") throw { status: 429, body: { retry_after: 30 } };
        if (req.body.global_name) f.account.global_name = req.body.global_name;
        if (req.body.avatar) f.account.avatar = `hash-${req.body.avatar}`;
        return { status: 200, ok: true, body: { ...f.account } };
    } });
    const action = statusAction(f);
    f.plugin.showStatusCooldown = () => assert.fail("the status already followed the profile");
    await action.update("dnd");
    await settle();
    assert.equal(action.writes, 1, "the status must follow the saved profile");
    assert.equal(action.section.status.value, "dnd");
    assert.equal(f.plugin.lastHandledStatus, null, "the text is still pending");
    assert.equal(f.plugin.desiredStatus, "dnd");
    assert.equal(f.plugin.pendingSettingsRetry.status, "dnd");
    assert.equal(f.toasts.length, 0, "no bottom-right notification for a pending text retry");
});

test("the legacy settings fallback follows the native presence update", async () => {
    let writesWhenTextSent = null;
    const f = fixture({ patch: req => {
        if (req.url === "/users/@me/settings") {
            writesWhenTextSent = action.writes;
            return { status: 200, ok: true, body: req.body };
        }
        if (req.body.global_name) f.account.global_name = req.body.global_name;
        if (req.body.avatar) f.account.avatar = `hash-${req.body.avatar}`;
        return { status: 200, ok: true, body: { ...f.account } };
    } });
    const action = statusAction(f);
    await action.update("dnd");
    await settle();
    assert.equal(action.writes, 1);
    assert.equal(writesWhenTextSent, 1, "presence must be applied before the text write");
    const textRequest = f.requests.find(request => request.url === "/users/@me/settings");
    assert.deepEqual(textRequest.body.custom_status, {
        text: "dnd text", emoji_name: null, emoji_id: null, expires_at: null
    });
});

test("preset status text updates Discord's native draft alongside the selected presence", async () => {
    const f = fixture();
    const action = statusAction(f);
    action.section.customStatus = {
        text: "Old status", emojiId: "123", emojiName: "old", expiresAtMs: "1234567890"
    };
    action.settings.updateAsync = (category, updater) => f.plugin.guardStatusUpdate(
        action.settings, null, [category, updater], action.original
    );
    f.plugin.getUserSettingsModule = () => action.settings;

    await action.update("dnd");
    await settle();
    assert.equal(action.section.status.value, "dnd");
    assert.equal(action.section.showCurrentGame, true);
    const { createdAtMs, ...customStatus } = action.section.customStatus;
    assert.deepEqual(customStatus, { text: "dnd text", emojiId: "0", emojiName: "", expiresAtMs: "0" });
    assert.match(createdAtMs, /^\d+$/);
    assert.equal(f.plugin.lastHandledStatus, "dnd");

    f.plugin.settings.profiles.dnd.statusText = "  Edited status  ";
    f.plugin.profileSaved("dnd", "statusText");
    await settle();
    assert.equal(action.section.customStatus.text, "Edited status");

    f.plugin.settings.profiles.dnd.statusText = "  ";
    f.plugin.profileSaved("dnd", "statusText");
    await settle();
    assert.equal(action.section.customStatus, undefined);
    assert.equal(action.section.status.value, "dnd");
    assert.equal(f.requests.some(request => request.url === "/users/@me/settings"), false);
});

test("feature toggles can skip the avatar, name, or status message independently", async () => {
    const avatarOff = fixture();
    avatarOff.plugin.settings.syncAvatar = false;
    assert.equal(await avatarOff.plugin.executeFullSync("idle"), true);
    const avatarPatch = avatarOff.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert.equal(avatarPatch.body.global_name, "idle name");
    assert(!("avatar" in avatarPatch.body), "avatar sync is off");

    const nameOff = fixture();
    nameOff.plugin.settings.syncDisplayName = false;
    assert.equal(await nameOff.plugin.executeFullSync("idle"), true);
    const namePatch = nameOff.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert(!("global_name" in namePatch.body), "name sync is off");
    assert("avatar" in namePatch.body, "the avatar still syncs");

    const textOff = fixture();
    textOff.plugin.settings.syncStatusMessage = false;
    assert.equal(await textOff.plugin.executeFullSync("idle"), true);
    const textPatch = textOff.requests.find(request => request.url === "/users/@me/settings");
    assert.deepEqual(textPatch.body, { status: "idle" }, "the status message is left untouched");
});

test("global avatar decoration and nameplate presets ride the account update", async () => {
    const f = fixture();
    f.account.avatar_decoration_data = { sku_id: "old-decoration" };
    f.account.collectibles = { nameplate: { sku_id: "old-nameplate" } };
    f.plugin.settings.profiles.idle.displayName = "";
    f.plugin.settings.profiles.idle.avatar = null;
    f.plugin.settings.profiles.idle.avatarDecorationSku = "new-decoration";
    f.plugin.settings.profiles.idle.nameplateSku = "new-nameplate";

    assert.equal(await f.plugin.executeFullSync("idle"), true);
    const accountPatch = f.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert.equal(accountPatch.body.avatar_decoration_sku_id, "new-decoration");
    assert.equal(accountPatch.body.nameplate_sku_id, "new-nameplate");
    assert.equal(f.account.avatar_decoration_data.sku_id, "new-decoration");
    assert.equal(f.account.collectibles.nameplate.sku_id, "new-nameplate");
    assert.equal(f.plugin.avatarHistory.length, 0, "collectibles are not avatar uploads");
});

test("collectible presets already current are omitted from the account update", async () => {
    const f = fixture();
    f.account.avatar_decoration_data = { sku_id: "same-decoration" };
    f.plugin.settings.profiles.idle = {
        displayName: "", avatar: null, statusText: "idle text",
        avatarDecorationSku: "same-decoration", nameplateSku: null
    };

    assert.equal(await f.plugin.executeFullSync("idle"), true);
    const accountPatch = f.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert.equal(accountPatch, undefined, "an unchanged collectible must not cause a profile write");
    assert.equal(f.requests.at(-1).body.status, "idle");
});

test("explicit collectible nulls clear the current decoration and nameplate", async () => {
    const f = fixture();
    f.account.avatar_decoration_data = { sku_id: "old-decoration" };
    f.account.collectibles = { nameplate: { sku_id: "old-nameplate" } };
    f.plugin.settings.profiles.idle.avatarDecorationSku = null;
    f.plugin.settings.profiles.idle.nameplateSku = null;

    assert.equal(await f.plugin.executeFullSync("idle"), true);
    const accountPatch = f.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert.equal(accountPatch.body.avatar_decoration_sku_id, null);
    assert.equal(accountPatch.body.nameplate_sku_id, null);
    assert.equal(f.account.avatar_decoration_data, undefined);
    assert.equal(f.account.collectibles.nameplate, undefined);
});

test("collectible feature toggles can skip decorations or nameplates independently", async () => {
    const decorationOff = fixture();
    decorationOff.plugin.settings.syncAvatarDecoration = false;
    decorationOff.plugin.settings.profiles.idle.avatarDecorationSku = "decoration";
    decorationOff.plugin.settings.profiles.idle.nameplateSku = "nameplate";
    assert.equal(await decorationOff.plugin.executeFullSync("idle"), true);
    const decorationOffPatch = decorationOff.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert(!("avatar_decoration_sku_id" in decorationOffPatch.body));
    assert.equal(decorationOffPatch.body.nameplate_sku_id, "nameplate");

    const nameplateOff = fixture();
    nameplateOff.plugin.settings.syncNameplate = false;
    nameplateOff.plugin.settings.profiles.idle.avatarDecorationSku = "decoration";
    nameplateOff.plugin.settings.profiles.idle.nameplateSku = "nameplate";
    assert.equal(await nameplateOff.plugin.executeFullSync("idle"), true);
    const nameplateOffPatch = nameplateOff.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert.equal(nameplateOffPatch.body.avatar_decoration_sku_id, "decoration");
    assert(!("nameplate_sku_id" in nameplateOffPatch.body));
});

test("collectible presets count as profile writes for cooldown protection", () => {
    const f = fixture();
    f.plugin.settings.syncDisplayName = false;
    f.plugin.settings.syncAvatar = false;
    f.plugin.settings.profiles.online = {
        displayName: "", avatar: null, statusText: "", avatarDecorationSku: "decoration"
    };
    assert.equal(f.plugin.profileHasWrites("online"), true);
    f.plugin.settings.profiles.online = { displayName: "", avatar: null, statusText: "", nameplateSku: null };
    assert.equal(f.plugin.profileHasWrites("online"), true);
    f.plugin.settings.profiles.online = { displayName: "", avatar: null, statusText: "" };
    assert.equal(f.plugin.profileHasWrites("online"), false);
});

test("owned collectibles load from Discord and flatten bundles", async () => {
    const products = [
        { sku_id: "111", type: 0, name: "Star", items: [{ type: 0, sku_id: "111", label: "Star" }] },
        { sku_id: "222", type: 2, name: "Crimson", items: [{ type: 2, sku_id: "222" }] },
        {
            sku_id: "333", type: 1000, name: "Bundle",
            bundled_products: [
                { sku_id: "444", type: 0, name: "Moon" },
                { sku_id: "555", type: 2, name: "Gold" }
            ]
        },
        { sku_id: "111", type: 0, name: "Duplicate" },
        { sku_id: "666", type: 0, name: "Expired", expires_at: "2000-01-01T00:00:00.000Z" }
    ];
    const f = fixture({ get: request => request.url === "/users/@me/collectibles-purchases"
        ? { status: 200, ok: true, body: products }
        : { status: 200, ok: true, body: { ...f.account } } });

    const owned = await f.plugin.loadOwnedCollectibles(true);
    assert.deepEqual(owned.decorations.map(item => item.sku).sort(), ["111", "444"]);
    assert.deepEqual(owned.nameplates.map(item => item.sku).sort(), ["222", "555"]);
    assert.equal(f.requests[0].url, "/users/@me/collectibles-purchases");
    assert.equal(f.requests[0].method, "get");
});

test("collectible pickers represent unset, clear, saved, and current states", () => {
    const f = fixture();
    f.account.avatar_decoration_data = { sku_id: "333" };
    f.account.collectibles = { nameplate: { sku_id: "444" } };
    f.plugin.ownedCollectibles = {
        decorations: [{ sku: "111", name: "Star" }],
        nameplates: []
    };
    const select = { innerHTML: "", value: "" };

    f.plugin.renderCollectibleSelect(select, "decoration", "online");
    assert.equal(select.value, "__unset__");
    assert.match(select.innerHTML, /leave unchanged/);
    assert.match(select.innerHTML, /Star/);
    assert.match(select.innerHTML, /current \(333\)/);

    f.plugin.settings.profiles.online.avatarDecorationSku = undefined;
    f.plugin.renderCollectibleSelect(select, "decoration", "online");
    assert.equal(select.value, "__unset__");

    f.plugin.settings.profiles.online.avatarDecorationSku = null;
    f.plugin.renderCollectibleSelect(select, "decoration", "online");
    assert.equal(select.value, "__clear__");

    f.plugin.settings.profiles.online.avatarDecorationSku = "222";
    f.plugin.renderCollectibleSelect(select, "decoration", "online");
    assert.equal(select.value, "222");
    assert.match(select.innerHTML, /saved \(222\)/);

    f.plugin.settings.profiles.online.avatarDecorationSku = "111";
    f.plugin.renderCollectibleSelect(select, "decoration", "online");
    assert.equal(select.value, "111");
    assert.doesNotMatch(select.innerHTML, /saved \(111\)/);

    const nameplateSelect = { innerHTML: "", value: "" };
    f.plugin.renderCollectibleSelect(nameplateSelect, "nameplate", "online");
    assert.equal(nameplateSelect.value, "__unset__");
    assert.match(nameplateSelect.innerHTML, /current \(444\)/);
});

test("Invisible interrupts a pending normal status change", async () => {
    let release;
    const f = fixture({ get: () => new Promise(resolve => { release = resolve; }) });
    const action = statusAction(f);
    await action.update("idle");
    await action.update("invisible");
    assert.equal(action.section.status.value, "invisible");
    release({ status: 200, body: { ...f.account } });
    await settle();
    assert.equal(action.writes, 1);
    assert.equal(f.requests.length, 1);
});

test("status action preserves bigint timestamps", async () => {
    const f = fixture();
    const action = statusAction(f);
    action.section.statusExpiresAtMs = 100n;
    await action.update("dnd");
    await settle();
    assert.equal(action.section.statusExpiresAtMs, 100n);
    assert.equal(action.section.status.value, "dnd");
});

test("selects the Discord API export, never the generic HTTP transport", () => {
    const plugin = new Plugin();
    const apiHTTP = Object.fromEntries(["get", "post", "patch", "del", "put"].map(key => [key, () => {}]));
    BdApi.Webpack = {
        getBySource: (source, options) => {
            assert.equal(source, "rateLimitExpirationHandler");
            assert.equal(options.defaultExport, false);
            return { mangled: apiHTTP };
        },
        getByKeys: () => { throw new Error("Should not use broad lookup"); }
    };
    assert.equal(plugin.getDiscordHTTP(), apiHTTP);
    plugin.httpModule = null;
    BdApi.Webpack = { getBySource: () => undefined, getByKeys: () => undefined };
    assert.equal(plugin.getDiscordHTTP(), null);
});

for (const responseFormat of ["object", "string"]) {
    test(`automatic sync supports ${responseFormat} JSON responses and does not rewrite presence`, async () => {
        const f = fixture({ responseFormat });
        f.plugin.onDetectedStatusEvent("idle", "test");
        await settle();
        assert.equal(f.plugin.lastHandledStatus, "idle");
        assert.equal(f.requests[0].method, "get");
        assert.deepEqual(f.requests[1].body, { global_name: "idle name", avatar: "data:image/png;base64,idle" });
        assert(!("status" in f.requests[2].body));
        assert.equal(f.requests[2].body.custom_status.text, "idle text");
        assert.equal(f.prompts.length, 0);
        assert.equal(f.toasts.length, 0);
    });
}

test("HTTP 200 HTML or wrong account data fails before any write", async () => {
    for (const body of ["<!doctype html><html>Discord</html>", { id: "wrong-account" }, {}]) {
        const f = fixture({ get: () => ({ status: 200, body }) });
        f.plugin.onDetectedStatusEvent("idle", "test");
        await settle();
        assert.equal(f.requests.length, 1);
        assert.equal(f.plugin.lastHandledStatus, null);
        assert(f.logs.some(log => log.event === "Sync failed" && log.stage === "account check"));
        f.plugin.drainAutoSync();
        assert.equal(f.requests.length, 1, "unexpected responses must not trigger an automatic retry loop");
    }
});

test("cooldown sends nothing and later applies only the latest status", async () => {
    const f = fixture();
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.onDetectedStatusEvent("idle", "test", { changePresence: true });
    f.plugin.onDetectedStatusEvent("dnd", "test");
    assert.equal(f.requests.length, 0);
    assert.equal(f.plugin.pendingAutoSync.status, "dnd");
    assert.equal(f.prompts.length, 0);
    f.plugin.serverCooldownUntil = 0;
    f.plugin.pendingAutoSync.dueAt = 0;
    f.plugin.drainAutoSync();
    await settle();
    assert.equal(f.plugin.lastHandledStatus, "dnd");
    assert.equal(f.requests[1].body.global_name, "dnd name");
    assert(!("status" in f.requests[2].body));
});

test("server 429 waits without repeated requests or manual prompts", async () => {
    const f = fixture({ patch: () => { throw { status: 429, body: { retry_after: 30 } }; } });
    f.plugin.onDetectedStatusEvent("idle", "test");
    await settle();
    assert(f.plugin.pendingAutoSync.dueAt > Date.now());
    const count = f.requests.length;
    f.plugin.drainAutoSync();
    assert.equal(f.requests.length, count);
    assert.equal(f.prompts.length, 0);
    assert.equal(f.plugin.lastHandledStatus, null);
});

test("a newer status during the account check replaces the pending sync", async () => {
    let release;
    const f = fixture({ get: () => new Promise(resolve => { release = resolve; }) });
    f.plugin.onDetectedStatusEvent("idle", "test");
    f.plugin.onDetectedStatusEvent("dnd", "test");
    release({ status: 200, body: { ...f.account } });
    await settle();
    assert.equal(f.requests.length, 2, "the superseded sync starts only the newest target");
    assert.equal(f.requests[1].method, "get");
    assert.equal(f.plugin.activeSyncStatus, "dnd");
    assert.equal(f.plugin.pendingAutoSync, null);
    assert.equal(f.plugin.lastHandledStatus, null);
    release({ status: 200, body: { ...f.account } });
    await settle();
    assert.equal(f.plugin.lastHandledStatus, "dnd");
    assert.equal(f.plugin.lastProfileStatus, "dnd");
});

test("a newer status during an upload skips the stale presence/status write", async () => {
    let release;
    const f = fixture({ patch: req => new Promise(resolve => { release = () => resolve({ status: 200,
        body: { ...f.account, global_name: req.body.global_name, avatar: "new" } }); }) });
    f.plugin.onDetectedStatusEvent("idle", "test", { changePresence: true });
    await settle();
    assert.equal(f.requests.length, 2);
    f.plugin.onDetectedStatusEvent("invisible", "test");
    release();
    await settle();
    assert.equal(f.requests.length, 4, "the newest target starts immediately after the stale upload");
    assert.equal(f.requests[2].method, "get", "the superseded status write is never sent");
    assert.equal(f.plugin.activeSyncStatus, "invisible");
    assert.equal(f.plugin.lastProfileStatus, "idle", "the stale profile is remembered as applied");
    assert(f.logs.some(log => log.event === "Sync superseded"));
    release();
    await settle();
    release();
    await settle();
    assert.equal(f.plugin.lastHandledStatus, "invisible");
    assert.equal(f.plugin.lastProfileStatus, "invisible");
});

test("choosing the visible status during an avatar upload restores its match", async () => {
    let finishUpload;
    const f = fixture({ patch: req => {
        const apply = () => {
            if (req.url === "/users/@me") {
                f.account.global_name = req.body.global_name;
                f.account.avatar = req.body.avatar;
            }
            return { status: 200, ok: true, body: { ...f.account } };
        };
        if (req.body.global_name === "dnd name") {
            return new Promise(resolve => { finishUpload = () => resolve(apply()); });
        }
        return apply();
    } });
    const action = statusAction(f);
    f.plugin.lastProfileStatus = "online";
    f.plugin.lastHandledStatus = "online";
    await action.update("dnd");
    await settle();
    assert.equal(typeof finishUpload, "function");
    await action.update("online");
    finishUpload();
    await settle();
    assert.equal(action.writes, 0);
    assert.equal(f.account.global_name, "online name");
    assert.deepEqual(f.requests.filter(request => request.url === "/users/@me/settings").map(req => req.body.status), ["online"]);
    assert.equal(f.plugin.lastHandledStatus, "online");
});

test("manual sync still works; duplicate clicks cannot send competing requests", async () => {
    const f = fixture();
    f.plugin.settings.manualSyncMode = true;
    const first = f.plugin.executeFullSync("idle");
    assert.equal(await f.plugin.executeFullSync("online"), false);
    assert.equal(await first, true);
    assert.equal(f.requests[2].body.status, "idle");
});

test("local avatar history does not predict a cooldown or block name edits", async () => {
    const f = fixture();
    assert.equal(await f.plugin.executeFullSync("idle"), true);
    f.plugin.avatarHistory.push(Date.now());
    f.plugin.settings.profiles.idle.displayName = "Edited name";
    const start = f.requests.length;
    assert.equal(await f.plugin.executeFullSync("idle"), true);
    assert.deepEqual(f.requests[start + 1].body, { global_name: "Edited name" });
    assert.equal(f.plugin.avatarHistory.length, 2);
});

test("same-status presence events during a sync do not queue duplicate writes", async () => {
    const f = fixture();
    f.plugin.onDetectedStatusEvent("idle", "test");
    f.plugin.onDetectedStatusEvent("idle", "duplicate event");
    await settle();
    assert.equal(f.plugin.pendingAutoSync, null);
    assert.equal(f.requests.length, 3);
});

test("saving the active preset applies automatically; inactive edits stay saved", async () => {
    const f = fixture();
    f.plugin.profileSaved("dnd");
    assert.equal(f.requests.length, 0);
    f.plugin.profileSaved("online");
    await settle();
    assert.equal(f.plugin.lastHandledStatus, "online");
    assert.equal(f.prompts.length, 0);
});

test("late responses from an earlier plugin run do not continue writing", async () => {
    let release;
    const f = fixture({ get: () => new Promise(resolve => { release = resolve; }) });
    f.plugin.onDetectedStatusEvent("idle", "test");
    f.plugin.syncGeneration++;
    release({ status: 200, body: { ...f.account } });
    await settle();
    assert.equal(f.requests.length, 1);
});

test("custom inactivity respects DND and Invisible", () => {
    for (const status of ["dnd", "invisible"]) {
        const f = fixture();
        f.setPresence(status);
        f.plugin.lastActivityTs = 0;
        f.plugin.checkCustomInactivity();
        assert.equal(f.requests.length, 0);
        assert.equal(f.plugin.pendingAutoSync, null);
    }
});

test("stopping or disabling automation during account check prevents writes", async () => {
    for (const stop of [true, false]) {
        let release;
        const f = fixture({ get: () => new Promise(resolve => { release = resolve; }) });
        f.plugin.onDetectedStatusEvent("idle", "test");
        if (stop) f.plugin.stopped = true;
        else f.plugin.settings.manualSyncMode = true;
        release({ status: 200, body: { ...f.account } });
        await settle();
        assert.equal(f.requests.length, 1);
    }
});

test("automatic default migrates once and preserves subsequent manual choices", () => {
    const saved = { manualSyncMode: true, profiles: { online: { displayName: "Keep me" } } };
    BdApi.Data.load = (_, key) => key === "settings" ? saved : [];
    const first = new Plugin();
    first.loadSettings();
    assert.equal(first.settings.manualSyncMode, false);
    assert.equal(first.settings.strictProfileMatching, true, "strict matching defaults on");
    assert.equal(first.settings.profiles.online.displayName, "Keep me");
    saved.automaticSyncMigration = 1;
    const next = new Plugin();
    next.loadSettings();
    assert.equal(next.settings.manualSyncMode, true);
    assert.equal(next.settings.strictProfileMatching, true);
    BdApi.Data.load = () => undefined;
});

test("per-status field flags default on and honor explicit offs", () => {
    const f = fixture();
    assert.deepEqual(f.plugin.getStatusFields("online"), {
        displayName: true,
        avatar: true,
        avatarDecoration: true,
        nameplate: true,
        statusText: true
    });
    f.plugin.settings.profiles.online.fields = { avatar: false, statusText: false };
    const fields = f.plugin.getStatusFields("online");
    assert.equal(fields.avatar, false);
    assert.equal(fields.statusText, false);
    assert.equal(fields.nameplate, true);
});

test("per-status field choices persist through settings load", () => {
    const saved = {
        profiles: {
            online: {
                displayName: "Keep me",
                fields: { displayName: false, avatar: false }
            }
        }
    };
    BdApi.Data.load = (_, key) => key === "settings" ? saved : undefined;
    const plugin = new Plugin();
    plugin.loadSettings();
    assert.equal(plugin.statusFieldEnabled("online", "displayName"), false);
    assert.equal(plugin.statusFieldEnabled("online", "avatar"), false);
    assert.equal(plugin.statusFieldEnabled("online", "statusText"), true, "missing fields stay enabled");
    assert.equal(plugin.settings.profiles.online.displayName, "Keep me");
    BdApi.Data.load = () => undefined;
});

test("loading a saved preset preserves a custom message that matches an earlier default", () => {
    const originalData = BdApi.Data;
    BdApi.Data = {
        load: (_plugin, key) => key === "settings"
            ? { automaticSyncMigration: 1, profiles: { dnd: { statusText: "Do Not Disturb" } } }
            : undefined,
        save() {}
    };
    try {
        const f = fixture();
        f.plugin.loadSettings();
        assert.equal(f.plugin.settings.profiles.dnd.statusText, "Do Not Disturb");
        assert.equal(f.plugin.settings.profiles.idle.statusText, "Away");
    } finally {
        BdApi.Data = originalData;
    }
});

test("clicking an already scheduled status keeps the existing schedule", async () => {
    const f = fixture();
    const action = statusAction(f);
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    let popup = null;
    f.plugin.showStatusCooldown = target => { popup = target; };
    f.plugin.scheduleStatusChange("dnd");
    const dueAt = f.plugin.scheduledStatus.dueAt;
    await action.update("dnd");
    assert.equal(f.plugin.scheduledStatus?.status, "dnd", "the schedule must survive a repeated click");
    assert.equal(f.plugin.scheduledStatus?.dueAt, dueAt, "the due time must not be restarted");
    assert.equal(action.writes, 0);
    assert.equal(f.requests.length, 0);
    assert.equal(popup, "dnd");
    assert(f.logs.some(entry => entry.event === "Status already scheduled"));
});

test("the applied status echo does not cancel its profile catch-up schedule", async () => {
    const f = fixture();
    f.setPresence("online");
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    await f.plugin.applyStatusOnly("idle");
    await settle();
    f.plugin.scheduleStatusChange("idle");
    assert.equal(f.plugin.scheduledStatus?.status, "idle");
    // The fixture still reports the old status until the echo; the idle
    // confirmation must not cancel the profile scheduled for later.
    f.plugin.onDetectedStatusEvent("idle", "confirmed");
    assert.equal(f.plugin.scheduledStatus?.status, "idle");
    f.setPresence("idle");
    f.plugin.drainScheduledStatus();
    assert.equal(f.plugin.scheduledStatus?.status, "idle");
});

test("a stale presence event cannot override a pending manual status", async () => {
    let release;
    const f = fixture({ get: () => new Promise(resolve => { release = resolve; }) });
    const action = statusAction(f);
    await action.update("dnd");
    await settle();
    assert.equal(f.plugin.pendingStatusRequest?.status, "dnd");
    assert.equal(typeof release, "function");
    f.plugin.onDetectedStatusEvent("online", "stale");
    assert.equal(f.plugin.desiredStatus, "dnd");
    assert.equal(f.plugin.pendingStatusRequest?.status, "dnd");
    release({ status: 200, body: { ...f.account } });
    await settle();
    assert.equal(action.section.status.value, "dnd");
    assert.equal(action.writes, 1);
    assert.equal(f.plugin.pendingStatusRequest, null);
    assert.equal(f.plugin.lastObservedStatus, "dnd");
    assert(f.logs.some(entry => entry.event === "Stale status echo ignored"
        || entry.event === "Stale presence ignored"));
});

test("a manual status click during a running sync is applied afterward", async () => {
    let release;
    const f = fixture({ get: () => new Promise(resolve => { release = resolve; }) });
    const action = statusAction(f);
    f.plugin.onDetectedStatusEvent("idle", "test");
    await settle();
    assert.equal(f.plugin.syncInProgress, true);
    await action.update("dnd");
    assert.equal(f.plugin.pendingStatusRequest?.status, "dnd");
    assert.equal(action.writes, 0);
    // The superseded automatic sync must finish without applying presence.
    release({ status: 200, body: { ...f.account } });
    await settle();
    assert.equal(action.writes, 0);
    assert.equal(f.plugin.pendingStatusRequest?.status, "dnd");
    f.plugin.drainStatusRequest();
    await settle();
    release({ status: 200, body: { ...f.account } });
    await settle();
    assert.equal(action.section.status.value, "dnd");
    assert.equal(action.writes, 1);
    assert.equal(f.plugin.pendingStatusRequest, null);
});

test("a newer status-only choice wins over an older in-flight write", async () => {
    let releaseFirst;
    const f = fixture({ patch: req => {
        if (req.url === "/users/@me/settings" && !releaseFirst) {
            return new Promise(resolve => {
                releaseFirst = () => resolve({ status: 200, ok: true, body: {} });
            });
        }
        return { status: 200, ok: true, body: {} };
    } });
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.applyStatusOnly("idle");
    await settle();
    assert.equal(typeof releaseFirst, "function");
    f.plugin.applyStatusOnly("online");
    assert.equal(f.plugin.pendingStatusOnly?.status, "online");
    releaseFirst();
    await settle();
    await settle();
    assert.equal(f.plugin.desiredStatus, "online");
    assert.equal(f.requests.at(-1).body.status, "online");
    assert.equal(f.plugin.pendingStatusOnly, null);
});

test("a failed cooldown dialog falls back to applying the status now", async () => {
    const f = fixture();
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.openStatusCooldown = () => { throw new Error("dialog unavailable"); };
    f.plugin.showStatusCooldown("dnd");
    await new Promise(resolve => setTimeout(resolve, 10));
    await settle();
    assert.deepEqual(f.requests.at(-1).body, {
        status: "dnd",
        custom_status: { text: "dnd text", emoji_name: null, emoji_id: null, expires_at: null }
    });
    assert.equal(f.plugin.desiredStatus, "dnd");
    assert(f.logs.some(entry => entry.event === "Applying status-only fallback"));
});

test("an applied avatar is remembered and not uploaded again", async () => {
    const f = fixture();
    const action = statusAction(f);
    await action.update("idle");
    await settle();
    const accountPatch = f.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert.equal(accountPatch.body.avatar, f.plugin.settings.profiles.idle.avatar);
    assert.equal(f.plugin.needsAvatarUpdate(f.plugin.settings.profiles.idle, f.account), false);
    assert.equal(f.plugin.lastAppliedAvatar.fingerprint,
        f.plugin.avatarFingerprint(f.plugin.settings.profiles.idle.avatar));
    f.plugin.settings.profiles.idle.avatar = "data:image/png;base64,changed";
    assert.equal(f.plugin.needsAvatarUpdate(f.plugin.settings.profiles.idle, f.account), true);
});

test("a stale presence echo after a manual sync does not revert the status", async () => {
    const f = fixture();
    f.setPresence("dnd");
    const action = statusAction(f, "dnd");
    await action.update("online");
    await settle();
    assert.equal(action.section.status.value, "online");
    assert.equal(f.plugin.lastObservedStatus, "online");
    const desired = f.plugin.desiredStatus;
    const pending = f.plugin.pendingAutoSync;
    f.plugin.onDetectedStatusEvent("dnd", "stale");
    assert.equal(f.plugin.desiredStatus, desired);
    assert.equal(f.plugin.pendingAutoSync, pending, "the old status must not queue an auto-sync");
    assert.equal(action.section.status.value, "online");
    assert.equal(action.writes, 1);
    assert(f.logs.some(entry => entry.event === "Stale status echo ignored"));
    f.plugin.onDetectedStatusEvent("online", "confirmed");
    f.plugin.onDetectedStatusEvent("dnd", "delayed echo after confirmation");
    assert.equal(f.plugin.desiredStatus, "online");
});

test("a manual status sync writes the presence to the server explicitly", async () => {
    const f = fixture();
    f.setPresence("dnd");
    const action = statusAction(f, "dnd");
    await action.update("online");
    await settle();
    const settingsPatch = f.requests.find(request => request.method === "patch" && request.url === "/users/@me/settings");
    assert.equal(settingsPatch.body.status, "online");
    assert.equal(settingsPatch.body.custom_status.text, "online text");
});

test("a stale echo after Change status now keeps the requested status", async () => {
    const f = fixture();
    f.setPresence("dnd");
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    await f.plugin.applyStatusOnly("online");
    await settle();
    assert.equal(f.plugin.statusEchoGuard?.status, "online");
    assert.equal(f.plugin.pendingAutoSync?.status, "online");
    f.plugin.onDetectedStatusEvent("dnd", "stale");
    assert.equal(f.plugin.desiredStatus, "online");
    assert.equal(f.plugin.pendingAutoSync?.status, "online");
    assert(f.logs.some(entry => entry.event === "Stale status echo ignored"));
});

test("closing the app sets status to invisible, applies the invisible profile, and then closes", async () => {
    const f = fixture();
    const events = [];
    const origPatch = f.plugin.getModules().HTTP.patch;
    const baseModules = f.plugin.getModules();
    const wrappedHTTP = {
        ...baseModules.HTTP,
        async patch(req) {
            events.push(`patch:${req.url}`);
            return origPatch(req);
        }
    };
    const settingsSection = { status: { value: "online" } };
    const prevWebpack = BdApi.Webpack;
    const prevPatcher = BdApi.Patcher;
    const prevDiscordNative = global.DiscordNative;
    BdApi.Webpack = {
        getModule: () => ({
            ProtoClass: { typeName: "discord.PreloadedUserSettings" },
            getCurrentValue: () => ({ status: settingsSection }),
            updateAsync: (_cat, fn) => {
                events.push("settings:updateAsync");
                fn(settingsSection);
                return Promise.resolve();
            }
        })
    };
    BdApi.Patcher = {
        instead(_id, target, key, wrapper) {
            const orig = target[key];
            target[key] = function (...args) {
                return wrapper(this, args, orig);
            };
            return () => { target[key] = orig; };
        }
    };
    global.DiscordNative = {
        window: {
            close(key) {
                events.push(`close:${key}`);
                return "closed";
            }
        }
    };
    try {
        f.plugin.getModules = () => ({ ...baseModules, HTTP: wrappedHTTP });
        f.plugin.installCloseGuard();
        const result = await global.DiscordNative.window.close("main");
        assert.equal(result, "closed");
        assert.equal(settingsSection.status.value, "online", "a successful API write skips the native fallback");
        assert.equal(events.filter(event => event === "patch:/users/@me/settings").length, 1);
        const accountPatch = f.requests.find(r => r.method === "patch" && r.url === "/users/@me");
        assert.equal(accountPatch.body.global_name, "invisible name");
        assert.equal(accountPatch.body.avatar, "data:image/png;base64,invisible");
        const settingsPatch = f.requests.find(r => r.method === "patch" && r.url === "/users/@me/settings");
        assert.equal(settingsPatch.body.status, "invisible");
        assert.equal(settingsPatch.body.custom_status.text, "invisible text");
        assert.equal(events.at(-1), "close:main", "close must run only after invisible updates finish");
        assert.equal(f.plugin.closingApp, false);
    } finally {
        f.plugin.uninstallCloseGuard();
        BdApi.Webpack = prevWebpack;
        BdApi.Patcher = prevPatcher;
        global.DiscordNative = prevDiscordNative;
    }
});

test("closing falls back to Discord's native status action after the settings API fails", async () => {
    const f = fixture({ patch: req => {
        if (req.url === "/users/@me/settings") return { status: 503, ok: false, body: {} };
        return { status: 200, ok: true, body: { ...f.account } };
    } });
    const section = { status: { value: "online" } };
    let nativeWrites = 0;
    f.plugin.getUserSettingsModule = () => ({
        updateAsync(_category, updater) {
            nativeWrites++;
            updater(section);
        }
    });
    await f.plugin.applyInvisibleOnClose();
    assert.equal(nativeWrites, 1);
    assert.equal(section.status.value, "invisible");
    assert.equal(section.customStatus.text, "invisible text");
});

test("closing during a profile cooldown still sets invisible status without opening popups", async () => {
    const f = fixture();
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    let popupOpened = false;
    f.plugin.showStatusCooldown = () => { popupOpened = true; };
    const closed = [];
    const prevPatcher = BdApi.Patcher;
    const prevDiscordNative = global.DiscordNative;
    BdApi.Patcher = {
        instead(_id, target, key, wrapper) {
            const orig = target[key];
            target[key] = function (...args) { return wrapper(this, args, orig); };
            return () => { target[key] = orig; };
        }
    };
    global.DiscordNative = {
        window: { close(key) { closed.push(key); } }
    };
    try {
        f.plugin.installCloseGuard();
        await global.DiscordNative.window.close("main");
        assert.equal(popupOpened, false);
        assert.equal(f.requests.some(r => r.url === "/users/@me"), false, "profile write skipped during cooldown");
        const settingsPatch = f.requests.find(r => r.url === "/users/@me/settings");
        assert.equal(settingsPatch.body.status, "invisible");
        assert.deepEqual(closed, ["main"]);
    } finally {
        f.plugin.uninstallCloseGuard();
        BdApi.Patcher = prevPatcher;
        global.DiscordNative = prevDiscordNative;
    }
});

test("closing when already invisible and handled closes immediately without requests", () => {
    const f = fixture();
    f.setPresence("invisible");
    f.plugin.lastHandledStatus = "invisible";
    let closed = false;
    const prevPatcher = BdApi.Patcher;
    const prevDiscordNative = global.DiscordNative;
    BdApi.Patcher = {
        instead(_id, target, key, wrapper) {
            const orig = target[key];
            target[key] = function (...args) { return wrapper(this, args, orig); };
            return () => { target[key] = orig; };
        }
    };
    global.DiscordNative = {
        window: { close() { closed = true; return "sync-close"; } }
    };
    try {
        f.plugin.installCloseGuard();
        const res = global.DiscordNative.window.close();
        assert.equal(res, "sync-close");
        assert.equal(closed, true);
        assert.equal(f.requests.length, 0);
    } finally {
        f.plugin.uninstallCloseGuard();
        BdApi.Patcher = prevPatcher;
        global.DiscordNative = prevDiscordNative;
    }
});

test("closing with invisibleOnClose disabled closes immediately without requests", () => {
    const f = fixture();
    f.plugin.settings.invisibleOnClose = false;
    let closed = false;
    const prevPatcher = BdApi.Patcher;
    const prevDiscordNative = global.DiscordNative;
    BdApi.Patcher = {
        instead(_id, target, key, wrapper) {
            const orig = target[key];
            target[key] = function (...args) { return wrapper(this, args, orig); };
            return () => { target[key] = orig; };
        }
    };
    global.DiscordNative = {
        window: { close() { closed = true; return "immediate"; } }
    };
    try {
        f.plugin.installCloseGuard();
        assert.equal(global.DiscordNative.window.close(), "immediate");
        assert.equal(closed, true);
        assert.equal(f.requests.length, 0);
    } finally {
        f.plugin.uninstallCloseGuard();
        BdApi.Patcher = prevPatcher;
        global.DiscordNative = prevDiscordNative;
    }
});

test("closing still finishes on timeout even if Discord HTTP hangs", async () => {
    const f = fixture({ patch: () => new Promise(() => {}) });
    let closed = false;
    const origApply = f.plugin.applyInvisibleOnClose.bind(f.plugin);
    f.plugin.applyInvisibleOnClose = () => origApply({ timeoutMs: 30 });
    const prevPatcher = BdApi.Patcher;
    const prevDiscordNative = global.DiscordNative;
    BdApi.Patcher = {
        instead(_id, target, key, wrapper) {
            const orig = target[key];
            target[key] = function (...args) { return wrapper(this, args, orig); };
            return () => { target[key] = orig; };
        }
    };
    global.DiscordNative = {
        window: { close() { closed = true; } }
    };
    try {
        f.plugin.installCloseGuard();
        await global.DiscordNative.window.close();
        assert.equal(closed, true);
    } finally {
        f.plugin.uninstallCloseGuard();
        BdApi.Patcher = prevPatcher;
        global.DiscordNative = prevDiscordNative;
    }
});

test("beforeunload ignores reload shortcuts and sets invisible on real window unload", async () => {
    const f = fixture();
    const listeners = {};
    const prevWindow = global.window;
    const prevPatcher = BdApi.Patcher;
    const prevDiscordNative = global.DiscordNative;
    BdApi.Patcher = {
        instead() { assert.fail("The close guard must skip a read-only native bridge"); }
    };
    global.DiscordNative = { window: Object.freeze({ close() {} }) };
    global.window = {
        addEventListener(type, fn) { listeners[type] = fn; },
        removeEventListener(type, fn) { if (listeners[type] === fn) delete listeners[type]; }
    };
    try {
        f.plugin.installCloseGuard();
        assert(f.logs.some(entry => entry.reason === "native close is read-only"));
        listeners.keydown({ metaKey: true, key: "r" });
        listeners.beforeunload();
        await settle();
        assert.equal(f.requests.length, 0, "Cmd+R reload must not trigger invisible");

        f.plugin.recentReloadTs = 0;
        listeners.beforeunload();
        await settle();
        assert(f.requests.some(r => r.url === "/users/@me/settings" && r.body.status === "invisible"));
    } finally {
        f.plugin.uninstallCloseGuard();
        assert.deepEqual(listeners, {});
        global.window = prevWindow;
        BdApi.Patcher = prevPatcher;
        global.DiscordNative = prevDiscordNative;
    }
});

test("the heartbeat does not retry a failed native close patch", t => {
    const f = fixture();
    const prevPatcher = BdApi.Patcher;
    const prevDiscordNative = global.DiscordNative;
    let attempts = 0;
    BdApi.Patcher = { instead() { attempts++; throw new TypeError("close hook unavailable"); } };
    global.DiscordNative = { window: { close() {} } };
    t.mock.timers.enable({ apis: ["setInterval"] });
    f.plugin.installStatusGuard = () => {};
    f.plugin.checkCurrentStatus = () => {};
    f.plugin.bindEvents();
    try {
        f.plugin.installCloseGuard();
        t.mock.timers.tick(6000);
        assert.equal(attempts, 1);
        assert.equal(f.logs.filter(entry => entry.event === "Close guard using beforeunload").length, 1);
    } finally {
        clearInterval(f.plugin.heartbeatInterval);
        f.plugin.uninstallCloseGuard();
        BdApi.Patcher = prevPatcher;
        global.DiscordNative = prevDiscordNative;
    }
});

test("startup with no logged-in user does not emit a spurious error toast", () => {
    const f = fixture();
    const baseModules = f.plugin.getModules();
    f.plugin.getModules = () => ({ ...baseModules, UserStore: { getCurrentUser: () => null }, Dispatcher: { subscribe() {}, unsubscribe() {}, dispatch() {} } });
    f.plugin.loadSettings = () => {};
    f.plugin.installStatusGuard = () => {};
    f.plugin.installCloseGuard = () => {};
    f.plugin.bindActivityListeners = () => {};
    f.plugin.start();
    clearInterval(f.plugin.heartbeatInterval);
    f.plugin.heartbeatInterval = null;
    assert.equal(f.plugin.lastObservedStatus, null);
    assert.equal(f.requests.length, 0);
    assert.equal(f.toasts.length, 0);
});

test("manual Sync now flashes HUD confirmation on completion", async () => {
    const f = fixture();
    f.plugin.settings.manualSyncMode = true;
    const flashed = [];
    f.plugin.flashHUDMessage = message => flashed.push(message);
    f.plugin.hudElement = { querySelectorAll: () => [], querySelector: () => null };
    f.plugin.hudTargetStatus = "idle";
    assert.equal(await f.plugin.handleSyncNowClick("idle"), true);
    assert.deepEqual(flashed, ["Profile synced"]);
});

test("rapid churn during a cooldown applies only the newest target once", async () => {
    const f = fixture();
    const action = statusAction(f);
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.showStatusCooldown = () => {};
    await action.update("dnd");
    await action.update("online");
    await action.update("idle");
    await settle();
    assert.equal(action.writes, 0);
    assert.equal(action.section.status.value, "online", "the last matched green status is held");
    assert.equal(f.requests.length, 0, "no intermediate profile or status writes");
    assert.equal(f.plugin.pendingStatusRequest?.status, "idle");
    assert.equal(f.plugin.desiredStatus, "idle");

    f.plugin.serverCooldownUntil = 0;
    f.plugin.pendingStatusRequest.nextAttemptAt = 0;
    f.plugin.drainStatusRequest();
    await settle();
    assert.equal(action.writes, 1);
    assert.equal(action.section.status.value, "idle");
    assert.equal(f.plugin.lastProfileStatus, "idle");
    assert.equal(f.plugin.lastHandledStatus, "idle");
    assert.equal(f.requests.filter(request => request.method === "patch" && request.url === "/users/@me").length, 1);
    const accountPatch = f.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert.equal(accountPatch.body.global_name, "idle name");
    assert(!f.requests.some(request => request.body?.global_name === "dnd name"));
    assert(!f.requests.some(request => request.body?.global_name === "online name"));
});

test("returning to an earlier status reapplies its profile after a partial sync", async () => {
    const f = fixture();
    f.setPresence("dnd");
    f.plugin.lastObservedStatus = "dnd";
    f.plugin.lastHandledStatus = "online";
    f.plugin.lastProfileStatus = "dnd";
    f.setPresence("online");
    f.plugin.checkCurrentStatus();
    await settle();
    assert.equal(f.plugin.desiredStatus, "online");
    assert.equal(f.plugin.lastProfileStatus, "online");
    assert.equal(f.plugin.lastHandledStatus, "online");
    const accountPatch = f.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert.equal(accountPatch?.body.global_name, "online name");
});

test("all distinguishable bucket transitions apply their matching profile", async () => {
    const transitions = [
        ["online", "idle"], ["online", "dnd"], ["online", "invisible"], ["online", "offline"],
        ["idle", "online"], ["idle", "dnd"], ["idle", "invisible"], ["idle", "offline"],
        ["dnd", "online"], ["dnd", "idle"], ["dnd", "invisible"], ["dnd", "offline"],
        ["invisible", "online"], ["invisible", "idle"], ["invisible", "dnd"],
        ["offline", "online"], ["offline", "idle"], ["offline", "dnd"]
    ];
    for (const [from, to] of transitions) {
        const f = fixture();
        const fromKey = f.plugin.normalizeStatus(from);
        const toKey = f.plugin.normalizeStatus(to);
        f.setPresence(fromKey);
        f.plugin.lastObservedStatus = fromKey;
        f.plugin.lastHandledStatus = fromKey;
        f.plugin.lastProfileStatus = fromKey;
        f.plugin.onDetectedStatusEvent(to, `${from}->${to}`);
        await settle();
        assert.equal(f.plugin.lastHandledStatus, toKey, `${from} -> ${to}`);
        assert.equal(f.plugin.lastProfileStatus, toKey, `${from} -> ${to} profile`);
        const accountPatch = f.requests.find(request => request.method === "patch"
            && request.url === "/users/@me" && request.body.global_name === `${toKey} name`);
        assert(accountPatch, `${from} -> ${to} sent the target display name`);
    }
});

test("Discord's status picker covers every pair in automatic and manual mode, with and without a cooldown", async () => {
    const statuses = ["online", "idle", "dnd", "invisible"];
    for (const manual of [false, true]) {
        for (const limited of [false, true]) {
            for (const from of statuses) {
                for (const to of statuses.filter(key => key !== from)) {
                    const f = fixture();
                    f.plugin.settings.manualSyncMode = manual;
                    f.plugin.serverCooldownUntil = limited ? Date.now() + 60_000 : 0;
                    f.plugin.showStatusCooldown = () => {};
                    f.setPresence(from);
                    f.plugin.lastObservedStatus = from;
                    const action = statusAction(f, from);
                    const held = !manual && limited && to !== "invisible";
                    const label = `${from} → ${to}, manual=${manual}, cooldown=${limited}`;
                    await action.update(to);
                    await settle();
                    assert.equal(action.section.status.value, held ? from : to, label);
                    if (manual) assert.equal(f.requests.length, 0, label);
                    else if (limited) assert.equal(f.requests.length, 0, label);
                    else if (to !== "invisible") assert.equal(f.plugin.lastProfileStatus, to, label);
                    if (held) {
                        assert.equal(f.plugin.pendingStatusRequest.status, to, label);
                        f.plugin.serverCooldownUntil = 0;
                        f.plugin.drainStatusRequest();
                        await settle();
                        assert.equal(action.section.status.value, to, label);
                        assert.equal(f.plugin.lastProfileStatus, to, label);
                    }
                    if (!manual && to === "invisible") {
                        f.plugin.checkCurrentStatus();
                        f.plugin.serverCooldownUntil = 0;
                        f.plugin.drainAutoSync();
                        await settle();
                        assert.equal(f.plugin.lastProfileStatus, to, label);
                    }
                }
            }
        }
    }
});

test("Invisible to Offline and Offline to Invisible are ignored as the same grey bucket", async () => {
    for (const [from, to] of [["invisible", "offline"], ["offline", "invisible"]]) {
        const f = fixture();
        const fromKey = f.plugin.normalizeStatus(from);
        f.setPresence(fromKey);
        f.plugin.lastObservedStatus = fromKey;
        f.plugin.lastHandledStatus = fromKey;
        f.plugin.lastProfileStatus = fromKey;
        f.plugin.onDetectedStatusEvent(to, `${from}->${to}`);
        await settle();
        assert.equal(f.requests.length, 0, `${from} -> ${to} must not cause a profile write`);
        assert.equal(f.plugin.pendingAutoSync, null);
    }
});

test("a manual Idle choice cancels the automatic AFK return", async () => {
    const f = fixture();
    const action = statusAction(f, "idle");
    f.setPresence("idle");
    f.plugin.isAfkTriggered = true;
    f.plugin.desiredStatus = "idle";
    await action.update("idle");
    assert.equal(f.plugin.isAfkTriggered, false);
    assert(f.logs.some(entry => entry.event === "Manual status selected; AFK auto-return cancelled" && entry.status === "idle"));
});

test("automatic inactivity still switches presence in manual mode and leaves the profile alone", async () => {
    const f = fixture();
    f.plugin.settings.manualSyncMode = true;
    f.plugin.lastActivityTs = 0;
    f.plugin.checkCustomInactivity();
    await settle();
    assert.deepEqual(f.requests.map(req => req.body), [{ status: "idle" }]);
    assert.equal(f.plugin.isAfkTriggered, true);
    f.plugin.onDetectedStatusEvent("online", "Activity returned", { changePresence: true });
    await settle();
    assert.deepEqual(f.requests.map(req => req.body), [{ status: "idle" }, { status: "online" }]);
});

test("automatic AFK applies the yellow profile and holds green under a cooldown", async () => {
    const f = fixture();
    f.plugin.lastActivityTs = 0;
    f.plugin.checkCustomInactivity();
    await settle();
    assert.equal(f.plugin.isAfkTriggered, true);
    assert.equal(f.plugin.lastHandledStatus, "idle");
    assert.equal(f.plugin.lastProfileStatus, "idle");
    const settingsPatch = f.requests.find(request => request.url === "/users/@me/settings");
    assert.equal(settingsPatch.body.status, "idle");

    const held = fixture();
    held.plugin.lastActivityTs = 0;
    held.plugin.serverCooldownUntil = Date.now() + 60_000;
    held.plugin.checkCustomInactivity();
    await settle();
    assert.equal(held.requests.length, 0, "green stays applied until the profile can follow");
    assert.equal(held.plugin.pendingAutoSync?.status, "idle");
    assert.equal(held.plugin.lastHandledStatus, null);

    // Activity returns before the cooldown expires. The newest intent is
    // green again, so the queued yellow transition is discarded.
    held.plugin.onDetectedStatusEvent("online", "Activity Detected (Returned)", { changePresence: true });
    await settle();
    assert.equal(held.plugin.pendingAutoSync?.status, "online");
    assert.equal(held.plugin.desiredStatus, "online");
    held.plugin.serverCooldownUntil = 0;
    held.plugin.pendingAutoSync.dueAt = 0;
    held.plugin.drainAutoSync();
    await settle();
    assert.equal(held.plugin.lastHandledStatus, "online");
    assert.equal(held.plugin.lastProfileStatus, "online");
    assert(!held.requests.some(request => request.body?.global_name === "idle name"));
});

test("returning from AFK ignores delayed Idle after Discord has already shown Online", async () => {
    const f = fixture();
    const before = global.window;
    const listeners = new Map();
    global.window = {
        addEventListener: (name, handler) => listeners.set(name, handler),
        removeEventListener: name => listeners.delete(name)
    };
    const nativeStatus = { status: { value: "online" } };
    const nativeWrites = [];
    const native = {
        getCurrentValue: () => ({ status: nativeStatus }),
        updateAsync(category, updater) {
            return f.plugin.guardStatusUpdate(native, native, [category, updater], (_category, update) => {
                if (update(nativeStatus) === false) return Promise.resolve();
                nativeWrites.push([nativeStatus.status.value, nativeStatus.customStatus?.text]);
                f.setPresence(nativeStatus.status.value);
                f.plugin.checkCurrentStatus();
                return Promise.resolve();
            });
        }
    };
    f.plugin.getUserSettingsModule = () => native;
    try {
        f.plugin.bindActivityListeners();
        f.plugin.lastActivityTs = 0;
        f.plugin.checkCustomInactivity();
        await settle();
        assert.equal(f.plugin.isAfkTriggered, true);
        assert.equal(f.plugin.lastHandledStatus, "idle");
        f.setPresence("idle");
        listeners.get("keydown")();
        await settle();
        assert.equal(f.plugin.isAfkTriggered, false);
        assert.equal(f.plugin.lastHandledStatus, "online");
        f.setPresence("online");
        f.plugin.checkCurrentStatus();

        const oldRequestCount = f.requests.length;
        f.setPresence("idle");
        f.plugin.checkCurrentStatus();
        await settle();
        assert.equal(f.plugin.desiredStatus, "online");
        assert.equal(f.plugin.lastObservedStatus, "online", "an ignored observation is not accepted as current");
        assert.equal(f.requests.length, oldRequestCount, "the late echo doesn't upload the Idle profile");
        assert.deepEqual(nativeWrites, [
            ["idle", undefined], ["idle", "idle text"], ["online", "idle text"], ["online", "online text"]
        ], "Discord's presence and custom status follow both AFK transitions");

        await native.updateAsync("status", draft => { draft.status.value = "idle"; });
        await settle();
        assert.equal(f.plugin.lastHandledStatus, "idle", "choosing Idle explicitly still works immediately");
    } finally {
        f.plugin.unbindActivityListeners();
        global.window = before;
    }
});

test("a native return to Online during recent activity also ignores a delayed Idle echo", async () => {
    const f = fixture();
    f.plugin.lastObservedStatus = "idle";
    f.plugin.desiredStatus = "idle";
    f.setPresence("online");
    f.plugin.checkCurrentStatus();
    await settle();
    f.setPresence("idle");
    f.plugin.checkCurrentStatus();
    await settle();
    assert.equal(f.plugin.lastHandledStatus, "online");
    assert(!f.requests.some(request => request.body?.global_name === "idle name"));

    f.plugin.statusEchoGuard.until = Date.now() - 1;
    f.plugin.checkCurrentStatus();
    await settle();
    assert.equal(f.plugin.lastHandledStatus, "idle", "a persistent change is accepted when the echo window ends");
});

test("an Online observation preserves the queued AFK return during a profile cooldown", async () => {
    const f = fixture();
    f.setPresence("idle");
    f.plugin.lastObservedStatus = "idle";
    f.plugin.desiredStatus = "idle";
    f.plugin.lastHandledStatus = "idle";
    f.plugin.lastProfileStatus = "idle";
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.onDetectedStatusEvent("online", "Activity resumed", { changePresence: true, fromStatus: "idle" });
    const queued = f.plugin.pendingAutoSync;
    assert.equal(queued.status, "online");
    assert.equal(queued.changePresence, true);
    f.setPresence("online");
    f.plugin.checkCurrentStatus();
    f.setPresence("idle");
    f.plugin.checkCurrentStatus();
    assert.equal(f.plugin.pendingAutoSync, queued, "neither store update rewrites the queued return");
    assert.equal(f.requests.length, 0, "the profile cooldown is still respected");

    f.setPresence("dnd");
    f.plugin.checkCurrentStatus();
    await settle();
    assert.equal(f.plugin.desiredStatus, "dnd", "another status supersedes the queued return");
    assert.equal(f.plugin.pendingAutoSync?.status, "dnd");
});

test("an external status change supersedes a strictly held choice", async () => {
    const f = fixture();
    const action = statusAction(f);
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.showStatusCooldown = () => {};
    await action.update("dnd");
    assert.equal(f.plugin.pendingStatusRequest?.status, "dnd");
    f.setPresence("idle");
    f.plugin.onDetectedStatusEvent("idle", "Other device");
    await settle();
    assert.equal(f.plugin.pendingStatusRequest, null, "the held dnd choice is discarded");
    assert.equal(f.plugin.desiredStatus, "idle");
    assert.equal(f.plugin.pendingAutoSync?.status, "idle");
    assert.equal(action.writes, 0);

    f.plugin.serverCooldownUntil = 0;
    f.plugin.pendingAutoSync.dueAt = 0;
    f.plugin.drainAutoSync();
    await settle();
    assert.equal(f.plugin.lastHandledStatus, "idle");
    assert.equal(f.plugin.lastProfileStatus, "idle");
    const accountPatch = f.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert.equal(accountPatch.body.global_name, "idle name");
    assert(!f.requests.some(request => request.body?.global_name === "dnd name"));
});

test("a profile-route 429 is not confused with a status-text 429", async () => {
    let limited = true;
    const f = fixture({ patch: req => {
        if (req.url === "/users/@me/settings" && limited) throw { status: 429, body: { retry_after: 30 } };
        if (req.body.global_name) f.account.global_name = req.body.global_name;
        if (req.body.avatar) f.account.avatar = `hash-${req.body.avatar}`;
        return { status: 200, ok: true, body: { ...f.account } };
    } });
    const action = statusAction(f);
    await action.update("dnd");
    await settle();
    assert.equal(action.writes, 1, "the profile and presence applied before the text failure");
    assert.equal(f.plugin.getSyncCooldownSeconds(), 0, "a settings 429 must not start a profile cooldown");
    assert.equal(Number(f.plugin.serverCooldownUntil) || 0, 0);
    assert.equal(f.plugin.pendingStatusRequest, null);
    assert.equal(f.plugin.pendingSettingsRetry?.status, "dnd", "only the newest text catch-up remains");
    assert(f.plugin.pendingSettingsRetry.dueAt >= Date.now() + 29_000);
    await f.plugin.drainSettingsRetry();
    assert.equal(f.requests.filter(req => req.url === "/users/@me/settings").length, 1);
    f.plugin.settings.profiles.dnd.statusText = "Edited during cooldown";
    limited = false;
    f.plugin.settingsCooldownUntil = 0;
    f.plugin.pendingSettingsRetry.dueAt = 0;
    await f.plugin.drainSettingsRetry();
    assert.equal(f.requests.at(-1).body.custom_status.text, "Edited during cooldown");
    assert.equal(f.requests.filter(req => req.url === "/users/@me").length, 2);
    assert.equal(f.plugin.lastHandledStatus, "dnd");
    assert(f.logs.some(entry => entry.event === "Status route rate limited"));
});

test("display names can reset to the account username for any bucket", async () => {
    const f = fixture();
    f.plugin.settings.profiles.idle = {
        displayName: "", resetDisplayName: true, avatar: null, statusText: "idle text"
    };
    assert.equal(f.plugin.profileHasWrites("idle"), true);
    assert.equal(await f.plugin.executeFullSync("idle"), true);
    const accountPatch = f.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert(Object.hasOwn(accountPatch.body, "global_name"));
    assert.equal(accountPatch.body.global_name, null);

    f.account.global_name = null;
    const alreadyReset = fixture();
    alreadyReset.account.global_name = null;
    alreadyReset.plugin.settings.profiles.idle = {
        displayName: "", resetDisplayName: true, avatar: null, statusText: "idle text"
    };
    assert.equal(await alreadyReset.plugin.executeFullSync("idle"), true);
    assert.equal(alreadyReset.requests.some(request => request.method === "patch" && request.url === "/users/@me"), false);
});

test("per-status Fields choices skip unchecked account fields and status text", async () => {
    const f = fixture();
    const profile = f.plugin.settings.profiles.dnd;
    profile.fields = {
        displayName: false,
        avatar: true,
        avatarDecoration: false,
        nameplate: false,
        statusText: false
    };
    const body = f.plugin.buildAccountPatchBody(profile, { ...f.account }, "dnd");
    assert.equal(Object.hasOwn(body, "global_name"), false);
    assert.equal(body.avatar, profile.avatar);
    assert.equal(f.plugin.profileHasWrites("dnd"), true);

    f.plugin.desiredStatus = "dnd";
    assert.equal(await f.plugin.executeFullSync("dnd", { changePresence: true, userRequested: true }), true);
    const settings = f.requests.filter(request => request.method === "patch" && request.url === "/users/@me/settings").at(-1);
    assert.deepEqual(settings.body, { status: "dnd" });
    assert.equal(f.plugin.lastHandledStatus, "dnd");
});

test("saving a field that a status disables does not trigger a sync", async () => {
    const f = fixture();
    f.plugin.settings.profiles.online.fields = {
        displayName: false,
        avatar: true,
        avatarDecoration: true,
        nameplate: true,
        statusText: true
    };
    f.plugin.desiredStatus = "online";
    f.plugin.profileSaved("online", "displayName");
    await settle();
    assert.equal(f.requests.length, 0);
    assert.equal(f.plugin.pendingAutoSync, null);
    assert(f.logs.some(entry => entry.event === "Preset saved; field disabled"));
});

test("a status with no enabled account fields does not wait for a profile cooldown", async () => {
    const f = fixture();
    f.plugin.settings.profiles.idle.fields = {
        displayName: false,
        avatar: false,
        avatarDecoration: false,
        nameplate: false,
        statusText: true
    };
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    const action = statusAction(f);
    f.plugin.showStatusCooldown = () => assert.fail("No profile write means no strict hold");
    await action.update("idle");
    await settle();
    assert.equal(action.writes, 1, "the status and enabled text apply immediately");
    assert.equal(f.plugin.pendingStatusRequest, null);
    assert.equal(f.plugin.lastHandledStatus, "idle");
    assert.equal(f.requests.some(request => request.method === "patch" && request.url === "/users/@me"), false);
    const settings = f.requests.filter(request => request.method === "patch" && request.url === "/users/@me/settings").at(-1);
    assert.equal(settings.body.status, "idle");
    assert.equal(settings.body.custom_status.text, "idle text");
});

test("every bucket has independent display name, PFP, decoration, and nameplate values", () => {
    const f = fixture();
    const user = {
        id: "test-user", global_name: "Current", avatar: "current",
        avatar_decoration_data: { sku_id: "current-decoration" },
        collectibles: { nameplate: { sku_id: "current-nameplate" } }
    };
    const bodies = {};
    for (const status of ["online", "idle", "dnd", "invisible"]) {
        f.plugin.settings.profiles[status] = {
            displayName: `${status} distinct`,
            avatar: `data:image/png;base64,${status}-distinct`,
            avatarDecorationSku: `${status}-decoration`,
            nameplateSku: `${status}-nameplate`,
            statusText: `${status} text`
        };
        f.plugin.lastAppliedAvatar = null;
        bodies[status] = f.plugin.buildAccountPatchBody(f.plugin.settings.profiles[status], user);
    }
    for (const status of Object.keys(bodies)) {
        assert.equal(bodies[status].global_name, `${status} distinct`);
        assert.equal(bodies[status].avatar, `data:image/png;base64,${status}-distinct`);
        assert.equal(bodies[status].avatar_decoration_sku_id, `${status}-decoration`);
        assert.equal(bodies[status].nameplate_sku_id, `${status}-nameplate`);
    }
    assert.equal(new Set(Object.values(bodies).map(body => body.global_name)).size, 4);
});
