const { test } = require("node:test");
const assert = require("node:assert/strict");
const Plugin = require("../NameChangeTime.plugin.js");

function createStorage() {
    const store = new Map();
    return {
        store,
        load(_plugin, key) {
            return store.get(key);
        },
        save(_plugin, key, value) {
            store.set(key, structuredClone(value));
        },
        delete(_plugin, key) {
            store.delete(key);
        }
    };
}

function fixture({ initialName = "Vincent", userId = "user-1", patch } = {}) {
    const data = createStorage();
    global.BdApi = { Data: data, Webpack: {} };
    const plugin = new Plugin();
    const user = { id: userId, username: "vincent", globalName: initialName };
    const requests = [];
    const toasts = [];
    const dispatches = [];
    let emitCount = 0;

    plugin.userStore = {
        getCurrentUser: () => user,
        emitChange: () => { emitCount++; }
    };
    plugin.dispatcher = {
        dispatch(action) {
            dispatches.push(action);
            if (action.type === "USER_UPDATE" && action.user?.id === user.id) {
                user.globalName = action.user.global_name ?? action.user.globalName ?? null;
            }
        }
    };
    plugin.http = {
        async patch(req) {
            requests.push(req);
            if (patch) return patch(req, user);
            user.globalName = req.body.global_name;
            return { status: 200, ok: true, body: { id: user.id, global_name: req.body.global_name } };
        }
    };
    plugin.toast = (message, options = {}) => toasts.push({ message, ...options });
    return {
        plugin,
        user,
        data,
        requests,
        toasts,
        dispatches,
        get emitCount() { return emitCount; }
    };
}

test("formatDateName follows the computer's time zone by default", () => {
    const plugin = new Plugin();
    const sample = new Date(2026, 0, 5, 7, 9, 30);
    assert.match(plugin.formatDateName(sample), /^01\/05\/2026 07:09 \S+$/);
    const late = new Date(2026, 11, 24, 23, 59, 0);
    assert.match(plugin.formatDateName(late), /^12\/24\/2026 23:59 \S+$/);
});

test("an explicit zone handles daylight savings and the local date boundary", () => {
    const plugin = new Plugin();
    plugin.settings.timeZone = plugin.resolveTimeZone("America/Los_Angeles");
    assert.equal(plugin.formatDateName(new Date("2026-01-06T03:09:00Z")), "01/05/2026 19:09 PST");
    assert.equal(plugin.formatDateName(new Date("2026-07-05T07:00:00Z")), "07/05/2026 00:00 PDT");
    assert.equal(plugin.resolveTimeZone("Fake/Planet"), null);
    assert.equal(plugin.resolveTimeZone(" "), "");
});

test("captureOriginalName saves original name, normalizes empty strings, and preserves it while dirty", () => {
    const f = fixture({ initialName: "" });
    f.plugin.captureOriginalName();
    assert.equal(f.plugin.state.originalName, null);
    assert.equal(f.plugin.state.dirty, false);

    f.user.globalName = "RealName";
    f.plugin.captureOriginalName();
    assert.equal(f.plugin.state.originalName, "RealName");

    // Simulate an active clock update saved across restarts.
    f.plugin.state.dirty = true;
    f.plugin.state.lastAppliedName = "12/04/2026 17:30";
    f.user.globalName = "12/04/2026 17:30";
    f.plugin.captureOriginalName();
    assert.equal(f.plugin.state.originalName, "RealName");
    assert.equal(f.plugin.state.dirty, true);

    // An external change outside the plugin adopts the new name cleanly.
    f.user.globalName = "RenamedElsewhere";
    f.plugin.captureOriginalName();
    assert.equal(f.plugin.state.originalName, "RenamedElsewhere");
    assert.equal(f.plugin.state.dirty, false);
});

test("legacy clock leftovers are treated as unknown and cleared without false recovery", () => {
    const f = fixture({ initialName: "22:25:56" });
    f.plugin.legacyConfig = true;
    f.plugin.settings.enabled = true;
    f.plugin.captureOriginalName();
    assert.equal(f.plugin.state.originalName, null);
    assert.equal(f.plugin.state.dirty, true);
    assert.equal(f.toasts.length, 1);

    // When disabled at startup, skip the "Turning this off..." toast since restore runs immediately.
    const f2 = fixture({ initialName: "22:25:56" });
    f2.plugin.legacyConfig = true;
    f2.plugin.settings.enabled = false;
    f2.plugin.captureOriginalName();
    assert.equal(f2.plugin.state.dirty, true);
    assert.equal(f2.toasts.length, 0);
});

test("pushDateName applies date name, updates store, and restoreName restores original", async () => {
    const f = fixture({ initialName: "Vincent" });
    f.plugin.stopped = false;
    f.plugin.settings.enabled = true;
    f.plugin.captureOriginalName();

    assert.equal(await f.plugin.pushDateName("12/04/2026 17:34"), true);
    assert.equal(f.user.globalName, "12/04/2026 17:34");
    assert.equal(f.plugin.state.dirty, true);
    assert.equal(f.plugin.state.originalName, "Vincent");
    assert.equal(f.dispatches.at(-1).type, "USER_UPDATE");

    // Duplicate minute does not send another PATCH.
    f.plugin.formatDateName = () => "12/04/2026 17:34";
    f.plugin.applyDateName();
    assert.equal(f.requests.length, 1);

    f.plugin.settings.enabled = false;
    assert.equal(await f.plugin.restoreName(), true);
    assert.equal(f.user.globalName, "Vincent");
    assert.equal(f.plugin.state.dirty, false);
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[1].body.global_name, "Vincent");
});

test("restoreName awaits in-flight clock update before restoring", async () => {
    let releaseClock;
    const f = fixture({
        initialName: "Vincent",
        patch(req, user) {
            if (req.body.global_name !== "Vincent") {
                return new Promise(resolve => {
                    releaseClock = () => {
                        user.globalName = req.body.global_name;
                        resolve({ status: 200, ok: true, body: { id: user.id, global_name: req.body.global_name } });
                    };
                });
            }
            user.globalName = req.body.global_name;
            return { status: 200, ok: true, body: { id: user.id, global_name: req.body.global_name } };
        }
    });
    f.plugin.stopped = false;
    f.plugin.settings.enabled = true;
    f.plugin.captureOriginalName();

    const pushPromise = f.plugin.pushDateName("12/04/2026 17:35");
    f.plugin.settings.enabled = false;
    const restorePromise = f.plugin.restoreName();
    assert.equal(f.requests.length, 1);
    releaseClock();
    await pushPromise;
    assert.equal(await restorePromise, true);
    assert.equal(f.requests.length, 2);
    assert.equal(f.user.globalName, "Vincent");
});

test("handleError handles 429 retry_after, retry-after header, RATE_LIMIT field error, and captcha", () => {
    const f = fixture();
    f.plugin.stopped = false;
    f.plugin.settings.enabled = true;

    f.plugin.handleError({ status: 429, body: { retry_after: 120 } }, "clock");
    assert(f.plugin.state.cooldownUntil >= Date.now() + 119_000);
    assert.match(f.toasts.at(-1).message, /Discord paused display-name updates/);

    f.plugin.state.cooldownUntil = 0;
    f.plugin.cooldownNotified = false;
    f.plugin.handleError({
        status: 400,
        body: { code: 50035, errors: { global_name: { _errors: [{ code: "RATE_LIMIT" }] } } }
    }, "clock");
    assert(f.plugin.state.cooldownUntil >= Date.now() + 3590_000);

    f.plugin.state.cooldownUntil = 0;
    f.plugin.cooldownNotified = false;
    f.plugin.handleError({ status: 400, body: { captcha_key: ["captcha"] } }, "clock");
    assert(f.plugin.state.cooldownUntil >= Date.now() + 3590_000);
    assert.match(f.toasts.at(-1).message, /verification/i);

    const headerInfo = f.plugin.normalizeError({
        status: 429,
        headers: { "Retry-After": "45" }
    });
    assert.equal(headerInfo.retryAfter, 45);
});

test("stop never leaks restore retry timers when restore hits a rate limit", async () => {
    const f = fixture({
        initialName: "Vincent",
        patch() {
            throw { status: 429, body: { retry_after: 30 } };
        }
    });
    f.plugin.stopped = false;
    f.plugin.captureOriginalName();
    f.plugin.state.dirty = true;
    f.plugin.state.lastAppliedName = "12/04/2026 17:35";
    f.user.globalName = "12/04/2026 17:35";

    f.plugin.stop();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.plugin.restoreTimer, null);
    assert.equal(f.plugin.state.dirty, true);
});

test("a header-only wait is honored after a resolved 429 and a clock restart", async () => {
    const f = fixture({ patch: () => ({ status: 429, ok: false, headers: { "Retry-After": "90000" } }) });
    f.plugin.stopped = false;
    f.plugin.settings.enabled = true;
    f.plugin.captureOriginalName();
    assert.equal(await f.plugin.pushDateName("12/04/2026 17:35 EST"), false);
    const deadline = f.plugin.state.cooldownUntil;
    assert(deadline >= Date.now() + 89_999_000);
    f.plugin.clearClockTimer();

    const restarted = new Plugin();
    restarted.userStore = f.plugin.userStore;
    restarted.loadState();
    restarted.captureOriginalName();
    assert.equal(restarted.state.cooldownUntil, deadline);
});

test("the clock honors the status switcher's shared limit but can outlive an avatar-only field limit", async () => {
    const f = fixture();
    f.plugin.stopped = false;
    f.plugin.settings.enabled = true;
    f.plugin.captureOriginalName();
    const limit = { userId: f.user.id, until: Date.now() + 60_000, sharedUntil: Date.now() + 10_000 };
    const load = f.data.load;
    f.data.load = (plugin, key) => plugin === "StatusThemeSwitcher" && key === "profileCooldown" ? limit : load(plugin, key);
    assert.equal(await f.plugin.pushDateName("12/04/2026 17:35 EST"), false);
    assert.equal(f.requests.length, 0);
    limit.sharedUntil = 0;
    assert.equal(await f.plugin.pushDateName("12/04/2026 17:35 EST"), true);
    assert.equal(f.requests.length, 1);
});

test("a successful update that spends the last slot schedules the next attempt after reset", async () => {
    const f = fixture({ patch: (req, user) => ({
        status: 200,
        body: { id: user.id, global_name: req.body.global_name },
        headers: { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset-After": "120.25" }
    }) });
    f.plugin.stopped = false;
    f.plugin.settings.enabled = true;
    f.plugin.captureOriginalName();
    assert.equal(await f.plugin.pushDateName("12/04/2026 17:35 EST"), true);
    assert(f.plugin.getNextUpdateMs() >= 120_000);
    assert.equal(await f.plugin.pushDateName("12/04/2026 17:36 EST"), false);
    assert.equal(f.requests.length, 1);
    f.plugin.clearClockTimer();
});

test("restoring preserves a manually chosen name and rejects mismatched response users", async () => {
    const f = fixture({ patch: req => ({ status: 200, body: { id: "other", global_name: req.body.global_name } }) });
    f.plugin.stopped = false;
    f.plugin.captureOriginalName();
    await assert.rejects(f.plugin.updateName("Other"), /updated user/);
    f.plugin.state.dirty = true;
    f.plugin.state.lastAppliedName = "12/04/2026 17:35 EST";
    f.user.globalName = "A new name";
    assert.equal(await f.plugin.restoreName(), true);
    assert.equal(f.requests.length, 1);
    assert.equal(f.user.globalName, "A new name");
});

test("closing the app restores dirty display name before closing and skips when clean", async () => {
    const f = fixture({ initialName: "Vincent" });
    const events = [];
    const origPatch = f.plugin.http.patch;
    f.plugin.http.patch = async req => {
        events.push(`patch:${req.body.global_name}`);
        return origPatch(req);
    };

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
        window: {
            close(key) {
                events.push(`close:${key}`);
                return "closed";
            }
        }
    };
    try {
        f.plugin.stopped = false;
        f.plugin.captureOriginalName();
        f.plugin.installCloseGuard();

        // Clean state closes synchronously with zero requests.
        assert.equal(global.DiscordNative.window.close("main"), "closed");
        assert.deepEqual(events, ["close:main"]);

        // Dirty state restores original name before closing.
        events.length = 0;
        f.plugin.state.dirty = true;
        f.plugin.state.lastAppliedName = "12/04/2026 17:35";
        f.user.globalName = "12/04/2026 17:35";
        assert.equal(await global.DiscordNative.window.close("main"), "closed");
        assert.deepEqual(events, ["patch:Vincent", "close:main"]);
        assert.equal(f.user.globalName, "Vincent");
        assert.equal(f.plugin.state.dirty, false);
    } finally {
        f.plugin.uninstallCloseGuard();
        BdApi.Patcher = prevPatcher;
        global.DiscordNative = prevDiscordNative;
    }
});

test("getDiscordHTTP selects the Discord API export", () => {
    const plugin = new Plugin();
    const apiHTTP = Object.fromEntries(["get", "post", "patch", "del", "put"].map(key => [key, () => {}]));
    global.BdApi = {
        Webpack: {
            getBySource: (source, options) => {
                assert.equal(source, "rateLimitExpirationHandler");
                assert.equal(options.defaultExport, false);
                return { mangled: apiHTTP };
            },
            getByKeys: () => { throw new Error("Should not use broad lookup"); }
        }
    };
    assert.equal(plugin.getDiscordHTTP(), apiHTTP);
});
