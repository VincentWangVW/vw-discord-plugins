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

test("a known cooldown applies the status now and opens the profile popup", async () => {
    const f = fixture();
    const action = statusAction(f);
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    let popup;
    f.plugin.showStatusCooldown = target => { popup = target; };
    await action.update("idle");
    await settle();
    assert.equal(action.writes, 0, "the native updater is still suppressed");
    assert.equal(action.section.status.value, "online");
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].url, "/users/@me/settings");
    assert.equal(f.requests[0].body.status, "idle");
    assert.equal(f.requests[0].body.custom_status.text, "idle text");
    assert.equal(popup, "idle");
    assert.equal(f.plugin.scheduledStatus, null);
    assert.equal(f.plugin.desiredStatus, "idle");
    assert.equal(f.plugin.pendingAutoSync?.status, "idle");
    f.plugin.closeCooldownDialog();
    f.plugin.drainScheduledStatus();
    assert.equal(action.writes, 0);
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

test("unrelated status-section preferences remain editable during cooldown", async () => {
    const f = fixture();
    const action = statusAction(f);
    f.plugin.serverCooldownUntil = Date.now() + 60_000;
    f.plugin.showStatusCooldown = () => assert.fail("Unrelated preferences must remain editable");
    await f.plugin.guardStatusUpdate(action.settings, null, ["status", draft => {
        draft.showCurrentGame = false;
    }], action.original);
    assert.equal(action.section.showCurrentGame, false);
    assert.equal(action.section.status.value, "online");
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

test("try first: a server rate limit falls back to the status now and opens the popup", async () => {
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
    assert.equal(f.requests.length, 3, "account check, failed profile change, then status-only");
    assert.equal(action.writes, 0);
    assert.equal(action.section.status.value, "online");
    assert.equal(f.requests.at(-1).url, "/users/@me/settings");
    assert.equal(f.requests.at(-1).body.status, "idle");
    assert.equal(f.requests.at(-1).body.custom_status.text, "idle text");
    assert.equal(popup, "idle");
    assert.equal(f.plugin.scheduledStatus, null);
    assert.equal(f.plugin.pendingAutoSync?.status, "idle");
    assert(f.plugin.getSyncCooldownSeconds() >= 89);
    assert.equal(f.plugin.serverCooldownEstimated, false);
    await action.update("dnd");
    await settle();
    assert.equal(f.requests.length, 4, "the known cooldown needs no profile attempt");
    assert.equal(f.requests.at(-1).body.status, "dnd");
    assert.equal(f.requests.at(-1).body.custom_status.text, "dnd text");
    assert.equal(popup, "dnd");
});

test("a profile validation error still applies the requested status", async () => {
    const f = fixture({ patch: () => { throw { status: 400, body: { code: 50035,
        errors: { global_name: { _errors: [{ code: "BASE_TYPE_MAX_LENGTH", message: "Name too long" }] } } } }; } });
    const action = statusAction(f);
    f.plugin.showStatusCooldown = () => assert.fail("Not a rate limit");
    await action.update("idle");
    await settle();
    assert.equal(action.writes, 1, "the status must not be lost");
    assert.equal(action.section.status.value, "idle");
    assert.equal(f.plugin.getSyncCooldownSeconds(), 0);
    assert.equal(f.plugin.pendingAutoSync, null, "a validation error is not retried");
    assert(f.toasts.some(toast => toast.type === "error"));
});

test("a transient profile failure still applies a user-requested status", async () => {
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
    assert.equal(action.writes, 1, "the status must follow even when the profile check fails");
    assert.equal(action.section.status.value, "dnd");
    assert.equal(f.plugin.pendingAutoSync.status, "dnd", "the profile is queued for retry");

    f.plugin.pendingAutoSync.dueAt = 0;
    f.plugin.drainAutoSync();
    await settle();
    assert.equal(f.plugin.lastHandledStatus, "dnd");
    const accountPatch = f.requests.find(request => request.method === "patch" && request.url === "/users/@me");
    assert.equal(accountPatch.body.global_name, "dnd name");
});

test("automatic syncs retry transient errors a bounded number of times", async () => {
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
    assert.equal(f.plugin.pendingAutoSync.attempt, 1);
    assert(f.plugin.pendingAutoSync.dueAt > Date.now(), "the retry is delayed");

    f.plugin.pendingAutoSync.dueAt = 0;
    f.plugin.drainAutoSync();
    await settle();
    assert.equal(statusWrites, 2);
    assert.equal(f.plugin.pendingAutoSync.attempt, 2);

    f.plugin.pendingAutoSync.dueAt = 0;
    f.plugin.drainAutoSync();
    await settle();
    assert.equal(statusWrites, 3);
    assert.equal(f.plugin.pendingAutoSync, null, "retries stop after three attempts");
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
    assert.equal(f.plugin.pendingAutoSync.status, "dnd");
    assert.equal(f.toasts.length, 0, "no bottom-right notification for a pending text retry");
});

test("the status write happens before the custom status text so Discord cannot revert it", async () => {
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
    assert.match(select.innerHTML, /Leave unchanged/);
    assert.match(select.innerHTML, /Star/);
    assert.match(select.innerHTML, /Current \(333\)/);

    f.plugin.settings.profiles.online.avatarDecorationSku = undefined;
    f.plugin.renderCollectibleSelect(select, "decoration", "online");
    assert.equal(select.value, "__unset__");

    f.plugin.settings.profiles.online.avatarDecorationSku = null;
    f.plugin.renderCollectibleSelect(select, "decoration", "online");
    assert.equal(select.value, "__clear__");

    f.plugin.settings.profiles.online.avatarDecorationSku = "222";
    f.plugin.renderCollectibleSelect(select, "decoration", "online");
    assert.equal(select.value, "222");
    assert.match(select.innerHTML, /Saved \(222\)/);

    f.plugin.settings.profiles.online.avatarDecorationSku = "111";
    f.plugin.renderCollectibleSelect(select, "decoration", "online");
    assert.equal(select.value, "111");
    assert.doesNotMatch(select.innerHTML, /Saved \(111\)/);

    const nameplateSelect = { innerHTML: "", value: "" };
    f.plugin.renderCollectibleSelect(nameplateSelect, "nameplate", "online");
    assert.equal(nameplateSelect.value, "__unset__");
    assert.match(nameplateSelect.innerHTML, /Current \(444\)/);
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
    assert.equal(f.requests.length, 1);
    assert.equal(f.plugin.pendingAutoSync.status, "dnd");
    assert.equal(f.plugin.lastHandledStatus, null);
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
    assert.equal(f.requests.length, 2);
    assert.equal(f.plugin.pendingAutoSync.status, "invisible");
    assert(f.logs.some(log => log.event === "Sync superseded"));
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
    assert.equal(first.settings.profiles.online.displayName, "Keep me");
    saved.automaticSyncMigration = 1;
    const next = new Plugin();
    next.loadSettings();
    assert.equal(next.settings.manualSyncMode, true);
    BdApi.Data.load = () => undefined;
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
    assert.equal(f.plugin.pendingStatusOnly, "online");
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
    assert.equal(f.plugin.statusEchoGuard, null);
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
        assert.equal(settingsSection.status.value, "invisible");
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
    global.window = {
        addEventListener(type, fn) { listeners[type] = fn; },
        removeEventListener(type, fn) { if (listeners[type] === fn) delete listeners[type]; }
    };
    try {
        f.plugin.installCloseGuard();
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
        global.window = prevWindow;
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
