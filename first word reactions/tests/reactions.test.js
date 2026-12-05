const assert = require("node:assert/strict");
const { test } = require("node:test");
const Plugin = require("../FirstWordReactions.plugin.js");

const DM = "100000000000000001";
const GROUP = "100000000000000002";
const CHANNEL = "100000000000000003";
const OTHER_CHANNEL = "100000000000000004";
const OTHER_SERVER = "100000000000000005";
const SELF = "100000000000000040";
const SENDER = "100000000000000041";
const MESSAGE_ID = "100000000000000099";
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, response) {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
    let selected = DM;
    const subscriptions = new Map();
    const calls = [];
    const saved = new Map();
    const stores = {
        UserStore: { getCurrentUser: () => ({ id: SELF }) },
        SelectedChannelStore: { getChannelId: () => selected },
        ChannelStore: {
            getChannel: id => ({
                [DM]: { type: 1 }, [GROUP]: { type: 3 },
                [CHANNEL]: { type: 0, guild_id: "server-a" },
                [OTHER_CHANNEL]: { type: 0, guild_id: "server-a" },
                [OTHER_SERVER]: { type: 0, guild_id: "server-b" }
            })[id]
        }
    };
    const http = {
        get() {},
        async put(request) {
            calls.push(request);
            return response?.(request) || { status: 204, ok: true };
        }
    };
    global.BdApi = {
        Data: { load: (_plugin, key) => saved.get(key), save: (_plugin, key, value) => saved.set(key, value) },
        Webpack: {
            getStore: name => stores[name],
            getByKeys: () => ({
                subscribe: (event, callback) => subscriptions.set(event, callback),
                unsubscribe: event => subscriptions.delete(event), dispatch() {}
            }),
            getBySource: () => ({ http })
        }
    };
    const plugin = new Plugin();
    plugin.start();
    t.after(() => plugin.stop());
    return {
        plugin, calls, saved, subscriptions,
        select: id => { selected = id; },
        send: (channelId = DM, extra = {}) => plugin.reactToMessage({
            message: { id: MESSAGE_ID, channel_id: channelId, type: 0, author: { id: SENDER }, content: "hi my day was bad", ...extra }
        })
    };
}

test("spells hello with a separate reaction for the second L and handles formatted text", () => {
    const plugin = new Plugin();
    assert.equal(plugin.firstWord('  **Héllo** everyone'), "hello");
    assert.deepEqual(plugin.spell("hello"), ["🇭", "🇪", "🇱", "1️⃣", "🇴"]);
    assert.equal(plugin.firstWord("https://example.com hi"), "");
    assert.deepEqual(plugin.spell("abcdefghijklmnopqrstuvwxyz"),
        ["🇦", "🇧", "🇨", "🇩", "🇪", "🇫", "🇬", "🇭", "🇮", "🇯", "🇰", "🇱"]);
});

test("spells as many repeated letters as the bank allows and continues with later letters", () => {
    const plugin = new Plugin();
    assert.deepEqual(plugin.spell("hellllllllooo"), ["🇭", "🇪", "🇱", "1️⃣", "🏒", "📏", "🦿", "🇴", "🅾️", "⭕"]);
    assert.deepEqual(plugin.spell("ll1ooo0"), ["🇱", "🏒", "1️⃣", "🇴", "🅾️", "⭕", "0️⃣"]);
    assert.deepEqual(plugin.spell("Ω字"), []);
    assert.deepEqual(plugin.spell("a".repeat(200) + "z"), ["🇦", "🅰️", "🔺", "🇿"]);
});

test("defaults to reacting in the open DM and current server and preserves saved choices", t => {
    const f = fixture(t);
    assert.deepEqual(f.plugin.settings, { enabled: true, dmScope: "open", activeServer: true });
    f.plugin.stop();
    f.saved.set("settings", { enabled: false, dmScope: "off", activeServer: false });
    f.plugin.start();
    assert.deepEqual(f.plugin.settings, { enabled: false, dmScope: "off", activeServer: false });
    f.plugin.stop();
    f.saved.set("settings", { dmScope: "all", activeServer: false });
    f.plugin.start();
    assert.deepEqual(f.plugin.settings, { enabled: true, dmScope: "all", activeServer: false });
});

test("the three DM modes and active-server selection have independent scopes", t => {
    const f = fixture(t);
    assert(f.plugin.isInScope(DM));
    assert.equal(f.plugin.isInScope(GROUP), false);
    f.plugin.configure({ dmScope: "all", activeServer: true });
    assert(f.plugin.isInScope(GROUP));
    assert.equal(f.plugin.isInScope(CHANNEL), false);
    f.select(CHANNEL);
    assert(f.plugin.isInScope(OTHER_CHANNEL));
    assert.equal(f.plugin.isInScope(OTHER_SERVER), false);
    assert(f.plugin.isInScope(DM));
    f.plugin.configure({ dmScope: "off" });
    assert.equal(f.plugin.isInScope(DM), false);
    f.select(OTHER_SERVER);
    assert.equal(f.plugin.isInScope(CHANNEL), false);
    assert(f.plugin.isInScope(OTHER_SERVER));
});

test("sends the letters in order, ignores self and bot messages, and skips duplicate traffic", async t => {
    const f = fixture(t);
    f.plugin.configure({ enabled: false });
    await f.send();
    assert.equal(f.calls.length, 0);
    f.plugin.configure({ enabled: true });
    await f.send(DM, { author: { id: SELF } });
    await f.send(DM, { author: { id: SENDER, bot: true } });
    assert.equal(f.calls.length, 0);
    const word = f.send();
    await settle();
    assert.equal(f.calls.length, 1);
    await f.send(DM, { id: "100000000000000097" });
    t.mock.timers.tick(350);
    await word;
    assert.deepEqual(f.calls.map(call => decodeURIComponent(call.url.split("/").at(-2))), ["🇭", "🇮"]);
    t.mock.timers.tick(4000);
    await f.send();
    assert.equal(f.calls.length, 2);
});

test("changing the selected DM stops a partially sent word", async t => {
    const f = fixture(t);
    f.plugin.configure({ enabled: true });
    const word = f.send();
    await settle();
    f.select(GROUP);
    t.mock.timers.tick(350);
    await word;
    assert.equal(f.calls.length, 1);
});

test("the composer setting stops the pending letters immediately", async t => {
    const f = fixture(t);
    f.plugin.configure({ enabled: true });
    const word = f.send();
    await settle();
    f.plugin.configure({ enabled: false });
    await word;
    assert.equal(f.calls.length, 1);
    assert.equal(f.plugin.busy, false);
});

test("honors Retry-After and drops the rest of a rate-limited word", async t => {
    const f = fixture(t, () => ({ status: 429, body: '{"retry_after":5}' }));
    f.plugin.configure({ enabled: true });
    await f.send();
    assert.equal(f.calls.length, 1);
    assert.equal(f.saved.get("cooldown").until, 6000);
    t.mock.timers.tick(4999);
    await f.send(DM, { id: "100000000000000098" });
    assert.equal(f.calls.length, 1);
    t.mock.timers.tick(1);
    await f.send(DM, { id: "100000000000000097" });
    assert.equal(f.calls.length, 2);
});

test("stops spelling when a successful reaction exhausts the bucket", async t => {
    const f = fixture(t, () => ({ status: 204, headers: {
        "X-RateLimit-Remaining": 0, "X-RateLimit-Reset-After": "3.5"
    } }));
    f.plugin.configure({ enabled: true });
    await f.send();
    assert.equal(f.calls.length, 1);
    assert.equal(f.plugin.cooldownUntil, 4500);
});

test("skips an emoji Discord rejects and continues to the next letter", async t => {
    const f = fixture(t, request => {
        if (decodeURIComponent(request.url.split("/").at(-2)) === "🇭") {
            throw { response: { status: 400, body: '{"code":10014}' } };
        }
    });
    f.plugin.configure({ enabled: true });
    const word = f.send();
    await settle();
    t.mock.timers.tick(350);
    await word;
    assert.deepEqual(f.calls.map(call => decodeURIComponent(call.url.split("/").at(-2))), ["🇭", "🇮"]);
    assert.deepEqual(f.plugin.spell("hi"), ["♓", "🇮"]);
});
