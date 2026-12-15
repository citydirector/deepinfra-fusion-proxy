/**
 * The browser half's slot contract, executed rather than grepped.
 *
 * Loads client/index.js the way DSH does — through `window.__ModuleLoader__` —
 * with the runtime pieces stubbed, then runs `apply(ctx)` and inspects what it
 * registered:
 *   - the composer chip on `conversation.input.right`
 *   - the plugin's page on DSH's own Settings sidebar (`settings.section`)
 *   - and nothing on `plugins.row.config` any more.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../client/index.js', import.meta.url), 'utf8');

/** Minimal React: apply() only builds elements, it never renders them here. */
const react = {
  createElement: (type, props, ...children) => ({type, props, children}),
  useState: (value) => [value, () => {}],
  useEffect: () => {},
  useRef: (value) => ({current: value}),
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
};

/** The shared primitives, stubbed: the controller only needs this shape. */
class FakeModel {
  constructor(scope, specs) {
    this.scope = scope;
    this.specs = specs;
  }
  bind() {
    return () => ({});
  }
  shell() {
    return { writable: true, saving: false };
  }
  field() {
    return { text: "", overridden: false, invalid: false };
  }
  actions() {
    return { save: () => {}, discard: () => {}, edit: () => {}, resetField: () => {} };
  }
  dispose() {}
}
const primitives = {
  SettingsForm: "SettingsForm",
  SettingsFormModel: FakeModel,
  StateDot: "StateDot",
  Switch: "Switch",
  settingsNumberField: (field) => ({ field }),
  settingsTextField: (field) => ({ field }),
  writeClipboard: () => {},
};

function load(extra = {}) {
  let factory;
  const sandbox = {
    window: { __ModuleLoader__: { load: ({factory: fn}) => (factory = fn) } },
    document: { documentElement: { lang: "zh-CN" } },
    ...extra,
    navigator: { language: "zh-CN" },
    globalThis: {},
    console,
    setInterval: () => 0,
    setTimeout: () => 0,
    clearInterval: () => {},
    clearTimeout: () => {},
    fetch: () => Promise.reject(new Error("no network in this test")),
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, {filename: "client/index.js"});
  assert.equal(typeof factory, "function", "the bundle registers a factory");
  const mod = factory((id) => (id === "react" ? react : id === "@deepseek-ai/dsh-client-ui-primitives/client" ? primitives : {}));
  return mod;
}

/** A ctx that records every slot registration, and runs deferred callbacks at once. */
function fakeCtx() {
  const registrations = [];
  const effects = [];
  const ctx = {
    slots: {
      register: (entry, component) => {
        registrations.push({entry, component});
        return () => {};
      },
      inject: (name, fn) => {
        fn();
        return () => {};
      },
    },
    configForms: {
      get: (ns) => ({ namespace: ns }),
      whileServed: (namespaces, fn) => {
        fn();
        return () => {};
      },
    },
    effect: (fn, label) => {
      effects.push(label);
      fn();
    },
  };
  return {ctx, registrations, effects};
}

test("the browser half registers its page on DSH's Settings sidebar", () => {
  const mod = load();
  const {ctx, registrations} = fakeCtx();
  mod.apply(ctx);

  const section = registrations.find((r) => r.entry.name === "settings.section");
  assert.ok(section, "no settings.section registration");
  assert.equal(section.entry.id, "deepinfra-fusion");
  assert.equal(section.entry.order, 60);
  assert.equal(section.entry.locale, "deepinfra-proxy");
  assert.equal(typeof section.entry.label, "function");
  assert.equal(section.entry.label(), "DeepInfra");
  assert.equal(typeof section.entry.inject, "function");

  const injected = section.entry.inject();
  assert.ok(injected.hooks.dipCard, "the page receives the form snapshot store");
  assert.equal(typeof injected.save, "function");

  assert.equal(typeof section.component, "function", "the section renders a component");
});

test("the composer chip stays where it was", () => {
  const mod = load();
  const {ctx, registrations} = fakeCtx();
  mod.apply(ctx);
  const chip = registrations.find((r) => r.entry.name === "conversation.input.right");
  assert.ok(chip, "no composer chip");
  assert.equal(chip.entry.id, "deepinfra-fusion-toggle");
  assert.equal(chip.entry.order, 50);
});

test("the bundle row's config page is gone, and nothing else claims it", () => {
  const mod = load();
  const {ctx, registrations} = fakeCtx();
  mod.apply(ctx);
  assert.deepEqual(
    registrations.map((r) => r.entry.name).sort(),
    ["conversation.input.right", "settings.section"],
  );
});

test("the host services the browser half consumes are declared", () => {
  const mod = load();
  assert.deepEqual([...mod.inject].sort(), ["configForms", "slots"]);
});

/** Expand function components and serialise the element tree to markup, enough to assert on. */
function toHtml(node) {
  if (node === null || node === undefined || node === false) return "";
  if (Array.isArray(node)) return node.map(toHtml).join("");
  if (typeof node !== "object") return String(node);
  const {type, props, children = []} = node;
  if (typeof type === "function") return toHtml(type({...(props ?? {}), children: children.length === 1 ? children[0] : children}));
  const kebab = (k) => k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
  const attrs = Object.entries(props ?? {})
    .filter(([k, v]) => k !== "key" && k !== "ref" && (typeof v === "string" || typeof v === "number" || typeof v === "boolean"))
    .map(([k, v]) => " " + (k === "className" ? "class" : k) + '="' + v + '"')
    .join("");
  const style = props?.style
    ? ' style="' + Object.entries(props.style).filter(([, v]) => typeof v === "string").map(([k, v]) => kebab(k) + ":" + v).join(";") + '"'
    : "";
  return "<" + type + attrs + style + ">" + toHtml(children) + "</" + type + ">";
}

function renderPage(lang) {
  const doc = {documentElement: {lang}};
  const mod = load({document: doc});
  const {ctx, registrations} = fakeCtx();
  mod.apply(ctx);
  const section = registrations.find((r) => r.entry.name === "settings.section");
  const state = {
    writable: true,
    saving: false,
    enabled: {text: "true", overridden: false, invalid: false},
    port: {text: "8790", overridden: false, invalid: false},
    upstream: {text: "", overridden: false, invalid: false},
    stateDir: {text: "", overridden: false, invalid: false},
    serverPath: {text: "", overridden: false, invalid: false},
  };
  const html = toHtml({type: section.component, props: {useDipCard: (select) => select(state), save() {}, discard() {}, edit() {}, resetField() {}}, children: []});
  return {html, section};
}

test("the details are drawn as a tree, and every size follows the conversation font size", () => {
  const {html} = renderPage("zh-CN");
  assert.equal(html.match(/<style>/g)?.length, 1, "one scoped stylesheet");
  assert.ok(html.includes(".deepinfra-fusion-tree li::before"));
  assert.match(html, /data-setting-help="enabled"[\s\S]*?<ul class="deepinfra-fusion-tree"><li><span data-branch="">作用<\/span><ul class="deepinfra-fusion-tree"><li>/);
  assert.ok(html.includes("<summary"));
  assert.ok(html.includes("说明与建议"));
  for (const name of ["enabled", "port", "upstream", "stateDir", "serverPath"]) {
    assert.ok(html.includes('data-setting-help="' + name + '"'), name + " has details");
  }
  assert.doesNotMatch(html, /font-size:\d+px/);
  assert.ok(html.includes("font-size:var(--dsh-content-font-size, 14px)"));
  assert.ok(html.includes("font-size:var(--dsh-content-font-size-secondary, 13px)"));
});

test("the settings page's own source has no fixed pixel font sizes", () => {
  const page = source.slice(source.indexOf("// ---- settings page"), source.indexOf("const inject = ["));
  assert.ok(page.length > 1000);
  assert.doesNotMatch(page, /fontSize:\s*\d/);
  // Monospace text (baseURL, recent output) only renders with a live status, so check its source.
  assert.ok(page.includes('code: "var(--dsh-code-font-size, 12px)"'));
  assert.ok(page.includes("fontSize: F.code"));
});

test("the settings page draws its own fields, badges and buttons", () => {
  const page = source.slice(source.indexOf("// ---- settings page"), source.indexOf("const inject = ["));
  // The host controls fix their own font sizes; none of them may be used or even destructured.
  assert.doesNotMatch(source, /\b(SettingsValueField|Tag|Button)\b/);
  // Every drawn control sizes its text from the F constants, never a literal.
  assert.doesNotMatch(page, /fontSize:\s*["']?\d/);
  assert.doesNotMatch(page, /font-size:\s*\d+px/);
  for (const key of ["badge", "btn", "input", "error", "hint", "fieldLabel"]) {
    assert.match(page, new RegExp("\\b" + key + ":\\s*\\{[^}]*fontSize: F\\.(body|small|tiny|code)"), key + " uses an F size");
  }
});

test("a value field keeps its label, hint, changed badge, reset and invalid state", () => {
  const mod = load();
  const {ctx, registrations} = fakeCtx();
  mod.apply(ctx);
  const section = registrations.find((r) => r.entry.name === "settings.section");
  const state = {
    writable: true,
    saving: false,
    enabled: {text: "true", overridden: false, invalid: false},
    port: {text: "abc", overridden: true, invalid: true},
    upstream: {text: "https://example.test", overridden: true, invalid: false},
    stateDir: {text: "", overridden: false, invalid: false},
    serverPath: {text: "", overridden: false, invalid: false},
  };
  const render = (writable) => toHtml({type: section.component, props: {useDipCard: (select) => select({...state, writable}), save() {}, discard() {}, edit() {}, resetField() {}}, children: []});
  const html = render(true);
  // The label targets the input; the input points at its hint line.
  assert.match(html, /<label[^>]*htmlFor="plugin-config-deepinfra-port"/);
  assert.match(html, /<input[^>]*id="plugin-config-deepinfra-port"[^>]*aria-describedby="plugin-config-deepinfra-port-hint"/);
  assert.match(html, /<p[^>]*id="plugin-config-deepinfra-port-hint"/);
  // Numeric field: numeric keypad; text field: none. Never a masked or hidden type.
  assert.match(html, /<input[^>]*id="plugin-config-deepinfra-port"[^>]*inputMode="numeric"/);
  assert.doesNotMatch(html, /<input[^>]*id="plugin-config-deepinfra-upstream"[^>]*inputMode/);
  // Invalid draft: aria-invalid and the original error copy in place of the hint.
  assert.match(html, /<input[^>]*id="plugin-config-deepinfra-port"[^>]*aria-invalid="true"/);
  assert.ok(html.includes("请填数字；留空恢复默认"));
  assert.doesNotMatch(html, /<input[^>]*id="plugin-config-deepinfra-upstream"[^>]*aria-invalid/);
  // Changed badge and reset appear for overridden fields only (port, upstream; enabled is clean).
  // Counted by element text, because the numeric error copy also contains the words "恢复默认".
  assert.equal(html.match(/<span[^>]*>已修改<\/span>/g)?.length, 2);
  assert.equal(html.match(/<button[^>]*>恢复默认<\/button>/g)?.length, 2);
  // Read-only page: every input and reset button is disabled.
  const locked = render(false);
  assert.equal(locked.match(/<input[^>]*disabled="true"/g)?.length, 4);
  assert.equal(locked.match(/<button[^>]*disabled="true"/g)?.length, 2);
});

test("the page text follows the interface language", () => {
  const zh = renderPage("zh-CN");
  const en = renderPage("en-US");
  assert.ok(zh.html.includes("启用代理"));
  assert.ok(en.html.includes("Enable the proxy"));
  assert.ok(en.html.includes("Details and advice"));
  assert.ok(en.html.includes("What it does"));
  assert.ok(en.html.includes("Advice"));
  assert.doesNotMatch(en.html, /说明与建议|作用/);
  assert.equal(en.section.entry.label(), "DeepInfra");
  // The one-line hint follows the staged value.
  assert.ok(zh.html.includes("127.0.0.1:8790"));
});

test("a change of the document language re-registers the page", () => {
  const doc = {documentElement: {lang: "zh-CN"}};
  let callback;
  const observed = [];
  class FakeObserver {
    constructor(cb) { callback = cb; }
    observe(target, options) { observed.push({target, options}); }
    disconnect() { observed.push("disconnect"); }
  }
  const mod = load({document: doc, MutationObserver: FakeObserver});
  const disposed = [];
  let registered = 0;
  const {ctx} = fakeCtx();
  ctx.slots.register = (entry) => {
    registered += 1;
    const n = registered;
    return () => disposed.push(n);
  };
  // Pass the inner disposer through, as the host does.
  ctx.slots.inject = (name, fn) => fn();
  ctx.configForms.whileServed = (namespaces, fn) => fn();
  mod.apply(ctx);
  const total = registered; // the composer chip plus the first settings entry
  assert.equal(total, 2);
  // The options object is created inside the vm context, so compare by value, not prototype.
  assert.equal(JSON.stringify(observed[0].options), JSON.stringify({attributes: true, attributeFilter: ["lang"]}));
  doc.documentElement.lang = "en";
  callback();
  assert.equal(registered, total + 1, "registered again");
  assert.equal(disposed.length, 1, "the previous settings entry was withdrawn");
});
