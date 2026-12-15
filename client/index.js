/**
 * deepinfra-fusion-proxy, browser half (the package's "./client" export):
 *
 *  1. the per-session Standard/Flex chip in the composer tool row
 *     (`conversation.input.right`), which drives the proxy core's runtime
 *     state through the host's `/__dfusion/` bridge; and
 *  2. the plugin's page in DSH's own Settings dialog (`settings.section`,
 *     id `deepinfra-fusion`): a status card first — is the core running, why
 *     not, the baseURL to give llm-pi-ai, whether magpie's DeepInfra route
 *     goes through us, the version — then the host plugin's live Config over
 *     the shared `configForms` service.
 *
 * Effective mode for the current session:
 *   cooldown lock active            -> "standard" (until lock expires or unlocked)
 *   sessions[sessionId] set         -> that value (per-session override)
 *   otherwise                       -> defaultMode (global default)
 *
 * Wait policy (per-session, waitModes[sessionId] || defaultWait):
 *   failfast -> busy returns HTTP 429 immediately (triggers fallback/cooldown)
 *   wait     -> queue instead (DeepInfra official cap ~10 min); only affects flex
 *
 * Updates are managed by the DSH Plugins page through npm.
 */
window.__ModuleLoader__.load({
  id: "deepinfra-fusion-proxy",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    let react = require("react");
    const {
      SettingsForm,
      SettingsFormModel,
      StateDot,
      Switch,
      settingsNumberField,
      settingsTextField,
      writeClipboard,
    } = require("@deepseek-ai/dsh-client-ui-primitives/client");
    const h = react.createElement;

    function hostBase() {
      const origin = globalThis.location && globalThis.location.origin;
      return origin !== undefined && origin !== "null" ? origin : "http://dsh.internal";
    }

    // DSH theme tokens (documented ones preferred; a couple are runtime-exists,
    // used by shipped components even if not in the queryable token list).
    const T = {
      bg2: "var(--dsw-alias-bg-layer-2)", // secondary nested surface
      bgOverlay: "var(--dsw-alias-bg-overlay)", // overlay / popover background
      border: "var(--dsw-alias-border-l2)",
      label1: "var(--dsw-alias-label-primary)",
      label2: "var(--dsw-alias-label-secondary)",
      label3: "var(--dsw-alias-label-tertiary)", // runtime-exists (shipped uses it)
      hover: "var(--dsw-alias-interactive-bg-hover)", // runtime-exists (shipped uses it)
      error: "var(--dsw-alias-state-error-primary)",
      flex: "#d98c1f", // amber accent for the flex (cheaper / less stable) state
    };

    const focusRing = { outline: "none", boxShadow: "0 0 0 2px var(--dsw-alias-bg-overlay), 0 0 0 4px var(--dsw-alias-brand-primary)" };

    function FusionChip(props) {
      const key = props.sessionId !== undefined ? String(props.sessionId) : "default";
      const [state, setState] = react.useState(null);
      const [error, setError] = react.useState("");
      const [open, setOpen] = react.useState(false);
      const rootRef = react.useRef(null);
      const base = hostBase();

      /** A bridge answer as JSON; a non-2xx answer (401 after a logout, 502 while the core restarts) is an error, not state. */
      const answer = (r) => r.json().catch(() => ({})).then((body) => {
        if (!r.ok) throw new Error((body && body.error) || "HTTP " + r.status);
        return body;
      });

      const load = react.useCallback(() => {
        if (typeof document !== "undefined" && document.hidden) return;
        fetch(base + "/__dfusion/state", { credentials: "same-origin", cache: "no-store" })
          .then(answer)
          .then((next) => {
            setState(next);
            // A recovered bridge clears the old error instead of showing it forever.
            setError("");
          })
          .catch((e) => setError(String((e && e.message) || e)));
      }, [base]);

      react.useEffect(() => {
        load();
        const t = setInterval(load, 3000);
        const onVisible = () => load();
        document.addEventListener("visibilitychange", onVisible);
        return () => {
          clearInterval(t);
          document.removeEventListener("visibilitychange", onVisible);
        };
      }, [load]);

      // Close the popover on outside click or Escape.
      react.useEffect(() => {
        if (!open) return;
        const onDown = (e) => {
          if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
        };
        const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
        document.addEventListener("mousedown", onDown);
        document.addEventListener("keydown", onKey);
        return () => {
          document.removeEventListener("mousedown", onDown);
          document.removeEventListener("keydown", onKey);
        };
      }, [open]);

      const post = (path, payload) =>
        fetch(base + path, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        })
          .then(answer)
          .then(() => load())
          .catch((e) => setError(String((e && e.message) || e)));

      const setMode = (mode) => post("/__dfusion/config", { sessions: { [key]: mode } });
      const setWait = (w) => post("/__dfusion/config", { waitModes: { [key]: w } });
      const setCool = (e) => {
        const n = parseInt(e.target.value, 10);
        if (Number.isNaN(n) || n < 0 || n > 99) return;
        post("/__dfusion/config", { coolLockRounds: n });
      };
      const setFallback = (e) => post("/__dfusion/config", { fallbackAction: e.target.value });
      const unlock = () => post("/__dfusion/unlock", { sessionId: key });

      const sessions = (state && state.sessions) || {};
      const locks = (state && state.locks) || {};
      const lock = locks[key] || 0;
      const eff = lock > 0
        ? "standard"
        : sessions[key]
          ? sessions[key]
          : state
            ? state.defaultMode
            : "standard";
      const fallbackAction = state ? state.fallbackAction : "stay";
      const waitModes = (state && state.waitModes) || {};
      const effWait = waitModes[key] || (state ? state.defaultWait : "failfast");
      const isWait = effWait === "wait";
      const isFlex = eff === "flex";

      const dotColor = isFlex ? T.flex : T.label3;
      const accentBg = isFlex ? "rgba(217,140,31,0.16)" : "transparent";

      // Chip: display-only (mode + lock + wait state); all changes happen in the popover.
      const chip = react.createElement(
        "div",
        {
          title: "DeepInfra " + (isFlex ? "Flex" : "Standard") + (isWait ? " · 排队" : " · 满即429") + (lock > 0 ? " · 冷却 " + lock : ""),
          style: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            height: 28,
            padding: "0 12px",
            borderRadius: 999,
            border: "1px solid " + T.border,
            background: accentBg,
            color: T.label1,
            fontSize: 12,
            fontWeight: 600,
            lineHeight: 1,
            whiteSpace: "nowrap",
            flex: "0 0 auto",
            boxSizing: "border-box",
          },
        },
        react.createElement("span", {
          style: {
            display: "inline-block",
            width: 7,
            height: 7,
            borderRadius: "50%",
            background: dotColor,
            boxShadow: isFlex ? "0 0 0 3px rgba(217,140,31,0.18)" : "none",
            flex: "none",
            lineHeight: 0,
          },
        }),
        lock > 0 ? react.createElement("span", { style: { display: "inline-block", color: T.flex, lineHeight: 1, fontSize: 12 } }, "\u23F3" + lock) : null,
        isWait ? react.createElement("span", { style: { display: "inline-block", lineHeight: 1, fontSize: 12, color: T.label3 } }, "\u23F3") : null,
        react.createElement("span", { style: { display: "inline-block", lineHeight: 1, fontSize: 12 } }, isFlex ? "Flex" : "Standard"),
      );

      const chevron = react.createElement(
        "button",
        {
          type: "button",
          onClick: () => setOpen(!open),
          "aria-expanded": open,
          title: "展开详细设置",
          style: {
            cursor: "pointer",
            height: 28,
            padding: "0 10px",
            border: "none",
            background: "transparent",
            color: T.label3,
            fontSize: 12,
            fontWeight: 600,
            lineHeight: 1,
            borderRadius: 8,
            transition: "transform .15s, color .15s",
          },
          onMouseEnter: (e) => (e.currentTarget.style.color = T.label1),
          onMouseLeave: (e) => (e.currentTarget.style.color = T.label3),
          onFocus: (e) => Object.assign(e.currentTarget.style, focusRing),
          onBlur: (e) => { e.currentTarget.style.boxShadow = "none"; e.currentTarget.style.outline = "none"; },
        },
        "\u25BE",
      );

      // Segmented Standard/Flex control.
      const segOption = (mode, label, desc) => {
        const active = eff === mode;
        return react.createElement(
          "button",
          {
            type: "button",
            onClick: () => setMode(mode),
            title: desc,
            style: {
              flex: 1,
              cursor: "pointer",
              padding: "6px 10px",
              borderRadius: 8,
              border: "none",
              background: active ? "var(--dsw-alias-bg-layer-1)" : "transparent",
              color: active ? T.label1 : T.label2,
              fontSize: 12,
              fontWeight: active ? 600 : 400,
              textAlign: "left",
            },
            onMouseEnter: (e) => { if (!active) e.currentTarget.style.background = T.hover; },
            onMouseLeave: (e) => { if (!active) e.currentTarget.style.background = "transparent"; },
            onFocus: (e) => Object.assign(e.currentTarget.style, focusRing),
            onBlur: (e) => { e.currentTarget.style.boxShadow = "none"; e.currentTarget.style.outline = "none"; },
          },
          react.createElement("div", null, label),
          react.createElement("div", { style: { color: T.label3, fontSize: 11, fontWeight: 400, marginTop: 2 } }, desc),
        );
      };

      const fieldLabel = react.createElement("span", { style: { color: T.label2, fontSize: 12, minWidth: 52 } }, "冷却轮数");

      const popover = open
        ? react.createElement(
            "div",
            {
              role: "dialog",
              style: {
                position: "absolute",
                bottom: "calc(100% + 8px)",
                left: 0,
                zIndex: 300,
                width: 320,
                padding: "4px",
                borderRadius: 12,
                border: "1px solid " + T.border,
                background: T.bgOverlay,
                boxShadow: "0 12px 32px rgba(0,0,0,.22), 0 2px 8px rgba(0,0,0,.08)",
              },
            },
            // header
            react.createElement("div", {
              style: { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 10px 8px" },
            },
              react.createElement("div", { style: { display: "flex", alignItems: "center", gap: 6 } },
                react.createElement("span", { style: { width: 7, height: 7, borderRadius: "50%", background: dotColor } }),
                react.createElement("span", { style: { color: T.label1, fontSize: 13, fontWeight: 600 } }, "DeepInfra 路由模式"),
              ),
              react.createElement("button", {
                type: "button",
                onClick: () => setOpen(false),
                title: "关闭",
                style: {
                  cursor: "pointer", border: "none", background: "transparent", color: T.label3,
                  fontSize: 18, fontWeight: 400, lineHeight: 1, borderRadius: 8, width: 30, height: 30, padding: 0,
                },
                onMouseEnter: (e) => { e.currentTarget.style.color = T.label1; e.currentTarget.style.background = T.hover; },
                onMouseLeave: (e) => { e.currentTarget.style.color = T.label3; e.currentTarget.style.background = "transparent"; },
              }, "\u00D7"),
            ),
            // segmented
            react.createElement("div", {
              style: { display: "flex", gap: 4, padding: "0 6px 6px" },
            },
              segOption("standard", "Standard", "稳定，不吃 flex"),
              segOption("flex", "Flex", "便宜，容量不定"),
            ),
            // divider
            react.createElement("div", { style: { height: 1, background: T.border, margin: "0 6px" } }),
            // wait policy row
            react.createElement("div", { style: { display: "flex", alignItems: "center", gap: 8, padding: "10px 10px 2px" } },
              react.createElement("span", { style: { color: T.label2, fontSize: 12, minWidth: 52 } }, "等待策略"),
              react.createElement("div", { style: { flex: 1, display: "flex", gap: 4, padding: 2, borderRadius: 10, background: T.bg2 } },
                react.createElement("button", {
                  type: "button",
                  onClick: () => setWait("failfast"),
                  title: "容量满时立即返回 HTTP 429，触发回退/冷却",
                  style: {
                    flex: 1, cursor: "pointer", padding: "5px 6px", borderRadius: 8, border: "none",
                    background: effWait === "failfast" ? T.bg2 : "transparent",
                    color: effWait === "failfast" ? T.label1 : T.label2, fontSize: 11, fontWeight: effWait === "failfast" ? 600 : 400,
                  },
                }, "满即429"),
                react.createElement("button", {
                  type: "button",
                  onClick: () => setWait("wait"),
                  title: "容量满时排队等待，DeepInfra 上限约 10 分钟",
                  style: {
                    flex: 1, cursor: "pointer", padding: "5px 6px", borderRadius: 8, border: "none",
                    background: effWait === "wait" ? T.bg2 : "transparent",
                    color: effWait === "wait" ? T.label1 : T.label2, fontSize: 11, fontWeight: effWait === "wait" ? 600 : 400,
                  },
                }, "排队等待"),
              ),
            ),
            react.createElement("div", { style: { padding: "0 10px 2px", color: T.label3, fontSize: 10, lineHeight: 1.5 } },
              "仅 Flex 生效：" + (isFlex ? "当前正按此策略发送请求。" : "当前 Standard，切到 Flex 后生效。")),
            // cooldown row
            react.createElement("div", { style: { display: "flex", alignItems: "center", gap: 8, padding: "10px 10px 2px" } },
              fieldLabel,
              react.createElement("input", {
                type: "number", min: 0, max: 99,
                value: state ? state.coolLockRounds : 4,
                onChange: setCool,
                style: {
                  width: 56,
                  height: 26,
                  fontSize: 12,
                  border: "1px solid " + T.border,
                  borderRadius: 8,
                  background: T.bg2,
                  color: T.label1,
                  padding: "0 8px",
                },
              }),
              react.createElement("span", { style: { color: T.label3, fontSize: 11 } }, "轮 (0-99)"),
            ),
            // fallback row
            react.createElement("div", { style: { display: "flex", alignItems: "center", gap: 8, padding: "8px 10px 4px" } },
              react.createElement("span", { style: { color: T.label2, fontSize: 12, minWidth: 52 } }, "回退方式"),
              react.createElement("div", { style: { flex: 1, display: "flex", gap: 4, padding: 2, borderRadius: 10, background: T.bg2 } },
                react.createElement("button", {
                  type: "button",
                  onClick: () => setFallback({ target: { value: "stay" } }),
                  title: "429 后停在 Standard，直到你手动切回 Flex",
                  style: {
                    flex: 1, cursor: "pointer", padding: "5px 6px", borderRadius: 8, border: "none",
                    background: fallbackAction === "stay" ? T.bg2 : "transparent",
                    color: fallbackAction === "stay" ? T.label1 : T.label2, fontSize: 11, fontWeight: fallbackAction === "stay" ? 600 : 400,
                  },
                }, "固定 Standard"),
                react.createElement("button", {
                  type: "button",
                  onClick: () => setFallback({ target: { value: "cooldown" } }),
                  title: "临时冷却锁，到期自动回 Flex",
                  style: {
                    flex: 1, cursor: "pointer", padding: "5px 6px", borderRadius: 8, border: "none",
                    background: fallbackAction === "cooldown" ? T.bg2 : "transparent",
                    color: fallbackAction === "cooldown" ? T.label1 : T.label2, fontSize: 11, fontWeight: fallbackAction === "cooldown" ? 600 : 400,
                  },
                }, "冷却后回 Flex"),
              ),
            ),
            // locked notice + unlock
            lock > 0
              ? react.createElement("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "8px 10px 6px" } },
                  react.createElement("span", { style: { color: T.label3, fontSize: 11 } }, "冷却中：本会话固定 Standard（剩 " + lock + " 轮）"),
                  react.createElement("button", {
                    type: "button",
                    onClick: unlock,
                    style: {
                      cursor: "pointer", height: 24, padding: "0 10px", borderRadius: 999,
                      border: "1px solid " + T.border, background: "transparent", color: T.error, fontSize: 11, fontWeight: 600,
                    },
                    onMouseEnter: (e) => (e.currentTarget.style.background = "rgba(229,72,77,0.08)"),
                    onMouseLeave: (e) => (e.currentTarget.style.background = "transparent"),
                  }, "立即解锁"),
                )
              : null,
            error
              ? react.createElement("div", { style: { padding: "8px 10px 6px", color: T.error, fontSize: 11 } }, error)
              : null,
            // footnote
            react.createElement("div", { style: { padding: "6px 10px 8px", color: T.label3, fontSize: 10, lineHeight: 1.5 } },
              "本会话独立生效；等待策略、429 回退策略与冷却轮数写入代理配置，重启 DSH 仍保留。"),
          )
        : null;

      return react.createElement(
        "div",
        { ref: rootRef, style: { position: "relative", display: "inline-flex", alignItems: "center", gap: 2, flex: "0 0 auto" } },
        chip,
        chevron,
        popover,
      );
    }

    // ---- settings page (DSH Settings dialog -> sidebar) ----------------------
    /** Settings namespace — the host row's profile entry id, not a separate registration. */
    const NS = "deepinfra-proxy";
    /** Host status route, relative to the page's `<base href>` so it also works behind a proxy. */
    const STATUS_URL = "api/deepinfra-proxy/status";
    const POLL_MS = 3000;

    const COPY = {
      zh: {
        nav: "DeepInfra",
        more: "说明与建议",
        summary: "为 llm-pi-ai 的 deepinfra 路由注入 service_tier / fail_fast，并按会话在 Standard 与 Flex 间自动回退",
        running: "运行中",
        starting: "启动中…",
        disabled: "已关闭",
        error: "没有运行",
        unreachable: "读不到状态（DSH 正在重启？）",
        unknown: "读取状态…",
        retrying: "正在自动重试…",
        gaveUp: "已停止重试；改好配置后点「保存」会重新启动。",
        baseURL: "llm-pi-ai 的 deepinfra 路由 baseURL",
        copy: "复制",
        copied: "已复制",
        recent: "最近输出",
        magpie: {
          viaProxy: "magpie 的 DeepInfra 通道经本代理（agent → magpie → 本代理 → DeepInfra）",
          direct: "magpie 的 DeepInfra 通道仍直连：{url}。在 magpie 里把它改成上面的 baseURL，档位才会覆盖这条通道",
          none: "magpie 已安装，但没有配置 DeepInfra 通道",
        },
        reasons: {
          "port-in-use": "端口 {port} 已被占用：换一个端口，或关掉占用它的程序（另一个 DSH，或上次没退干净的代理）",
          "server-missing": "找不到代理内核 server.js：{error}。「内核路径」留空即可使用插件自带的内核",
          "state-dir": "状态目录不可用：{error}",
          crashed: "代理内核意外退出（{error}）",
        },
        fields: {
          enabled: ["启用代理", "关闭后停止代理内核（llm-pi-ai 的 deepinfra 路由会失去 baseURL）"],
          port: ["监听端口", "代理只监听 127.0.0.1；改了端口要同步改 llm-pi-ai 里的 baseURL"],
          upstream: ["上游地址", "上游 DeepInfra OpenAI 兼容入口（默认 https://api.deepinfra.com/v1/openai）"],
          stateDir: ["状态目录", "config.json / locks.json 的落点；默认 $DSH_HOME/deepinfra-proxy"],
          serverPath: ["内核路径", "代理内核 server.js；默认用插件自带的，通常不必改"],
        },
        form: {
          unavailable: "配置暂不可用（宿主未提供该命名空间）",
          readOnly: "配置只读（本部署以只读方式存储设置）",
          saveFailed: "保存未生效，请检查输入",
          saving: "保存中…",
          save: "保存",
        },
        overridden: "已修改",
        reset: "恢复默认",
        invalid: "输入无效",
        invalidNumber: "请填数字；留空恢复默认",
      },
      en: {
        nav: "DeepInfra",
        more: "Details and advice",
        summary: "Injects service_tier / fail_fast for llm-pi-ai's deepinfra route and falls back between Standard and Flex per session",
        running: "Running",
        starting: "Starting…",
        disabled: "Off",
        error: "Not running",
        unreachable: "Can't read the status (is DSH restarting?)",
        unknown: "Reading status…",
        retrying: "Retrying automatically…",
        gaveUp: "Stopped retrying; fix the configuration and Save to start again.",
        baseURL: "baseURL for llm-pi-ai's deepinfra route",
        copy: "Copy",
        copied: "Copied",
        recent: "Recent output",
        magpie: {
          viaProxy: "magpie's DeepInfra route goes through this proxy (agent → magpie → proxy → DeepInfra)",
          direct: "magpie's DeepInfra route still goes direct: {url}. Point it at the baseURL above so tiers cover that route",
          none: "magpie is installed but has no DeepInfra provider",
        },
        reasons: {
          "port-in-use": "Port {port} is already in use: pick another port, or close what holds it (another DSH, or a proxy left over from an unclean exit)",
          "server-missing": "The proxy core server.js was not found: {error}. Leave Core path empty to use the one the plugin ships",
          "state-dir": "The state folder is unusable: {error}",
          crashed: "The proxy core exited unexpectedly ({error})",
        },
        fields: {
          enabled: ["Enable the proxy", "Off stops the proxy core (llm-pi-ai's deepinfra route loses its baseURL)"],
          port: ["Listen port", "The proxy listens on 127.0.0.1 only; change llm-pi-ai's baseURL along with it"],
          upstream: ["Upstream", "DeepInfra's OpenAI-compatible endpoint (default https://api.deepinfra.com/v1/openai)"],
          stateDir: ["State folder", "Where config.json / locks.json live; default $DSH_HOME/deepinfra-proxy"],
          serverPath: ["Core path", "The proxy core server.js; the plugin's own by default, rarely worth changing"],
        },
        form: {
          unavailable: "Configuration unavailable (the host does not serve this namespace)",
          readOnly: "Configuration is read-only in this deployment",
          saveFailed: "The save did not apply; check the values",
          saving: "Saving…",
          save: "Save",
        },
        overridden: "Changed",
        reset: "Reset",
        invalid: "Invalid value",
        invalidNumber: "Enter a number; leave empty for the default",
      },
    };
    /** The page language: Chinese when the document language starts with zh, otherwise English. */
    function pageLang() {
      const lang = (document.documentElement.lang || navigator.language || "en").toLowerCase();
      return lang.startsWith("zh") ? "zh" : "en";
    }
    function copy() {
      return COPY[pageLang()];
    }

    /** The Config default of `upstream`; a different value gets its own hint. */
    const DEFAULT_UPSTREAM = "https://api.deepinfra.com/v1/openai";

    /**
     * One-line hint for the field's current value (staged text, so it follows
     * edits before Save). Falls back to the field's static hint.
     */
    function valueHint(name, text, lang) {
      const zh = lang === "zh";
      const value = String(text ?? "").trim();
      if (name === "enabled") {
        if (value === "true") return zh ? "开：随 DSH 启动代理内核，异常退出会自动重启。" : "On: the proxy core starts with DSH and restarts itself after an unexpected exit.";
        if (value === "false") return zh ? "关：停止代理内核，llm-pi-ai 的 deepinfra 路由会失去 baseURL。" : "Off: the proxy core is stopped; llm-pi-ai's deepinfra route loses its baseURL.";
      }
      if (name === "port") {
        const n = Number(value);
        if (value !== "" && n >= 1 && n <= 65535) {
          return zh
            ? "代理只监听 127.0.0.1:" + value + "；llm-pi-ai 的 baseURL 要同步指向 http://127.0.0.1:" + value + "/v1/openai。"
            : "The proxy listens on 127.0.0.1:" + value + " only; point llm-pi-ai's baseURL at http://127.0.0.1:" + value + "/v1/openai.";
        }
      }
      if (name === "upstream" && value !== "" && value !== DEFAULT_UPSTREAM) {
        return zh ? "请求转发到自定义上游：" + value : "Requests are forwarded to a custom upstream: " + value;
      }
      return COPY[lang].fields[name][1];
    }

    /**
     * Longer explanations, drawn as a tree. A node is a leaf string, or
     * [heading, children]. Branch order: what it does, values, related,
     * not affected, advice (advice is always last).
     */
    const FIELD_HELP = {
      enabled: {
        zh: [
          ["作用", [
            "开：DSH 启动时拉起代理内核（server.js 子进程）并监督它；内核异常退出会自动重启，间隔 1 秒、2 秒……最长 5 秒，最多重试 5 次。",
            "关：停止内核，状态显示「已关闭」。",
          ]],
          ["取值", ["开（默认）或关。"]],
          ["关联", [
            "关闭后 llm-pi-ai 的 deepinfra 路由失去 baseURL。",
            "会话区的 Standard/Flex 卡片通过内核生效；内核不在时它的请求返回 502。",
          ]],
          ["例外", [
            "DSH 退出时内核会随之退出，与本开关无关。",
            "重试 5 次仍失败后不再自动重试；改好配置点「保存」会重新启动。",
          ]],
          ["建议", ["平时保持开启。只有想临时绕开代理、让 llm-pi-ai 直连 DeepInfra 时才关，并同步把 llm-pi-ai 的 baseURL 改回上游。"]],
        ],
        en: [
          ["What it does", [
            "On: the proxy core (a server.js child process) starts with DSH and is supervised; after an unexpected exit it restarts after 1 s, 2 s … up to 5 s, at most 5 times.",
            "Off: the core is stopped and the status reads Off.",
          ]],
          ["Values", ["On (default) or off."]],
          ["Related", [
            "With it off, llm-pi-ai's deepinfra route loses its baseURL.",
            "The composer's Standard/Flex chip works through the core; while the core is down its requests return 502.",
          ]],
          ["Not affected", [
            "The core leaves together with DSH, whatever this switch says.",
            "After 5 failed retries it stops retrying; fix the configuration and Save to start it again.",
          ]],
          ["Advice", ["Keep it on. Turn it off only to bypass the proxy for a while and let llm-pi-ai talk to DeepInfra directly, and point llm-pi-ai's baseURL back at the upstream."]],
        ],
      },
      port: {
        zh: [
          ["作用", [
            "内核监听 127.0.0.1 上的这个端口，只接受本机连接。",
            "llm-pi-ai 的 deepinfra 路由 baseURL 形如 http://127.0.0.1:<端口>/v1/openai；状态面板里有可复制的完整地址。",
          ]],
          ["取值", ["1–65535 的数字，默认 8790。"]],
          ["关联", [
            "改端口会重启内核。",
            "llm-pi-ai 里的 baseURL 要同步改；magpie 的 DeepInfra 通道是否经本代理，状态面板按这个地址判断。",
          ]],
          ["例外", ["端口被占用时不会自动换端口：状态显示「没有运行」并说明端口已被占用，随后按重试规则再试；请换一个端口，或关掉占用它的程序。"]],
          ["建议", ["没有冲突就保持默认；改了之后核对状态面板里的 baseURL。"]],
        ],
        en: [
          ["What it does", [
            "The core listens on this port of 127.0.0.1 and accepts local connections only.",
            "llm-pi-ai's deepinfra baseURL looks like http://127.0.0.1:<port>/v1/openai; the status panel shows the full address with a copy button.",
          ]],
          ["Values", ["A number from 1 to 65535; default 8790."]],
          ["Related", [
            "Changing the port restarts the core.",
            "Change llm-pi-ai's baseURL along with it; the status panel uses this address to tell whether magpie's DeepInfra route goes through the proxy.",
          ]],
          ["Not affected", ["A busy port is not swapped for another one: the status reads Not running and says the port is in use, then the core retries as above. Pick another port or close what holds it."]],
          ["Advice", ["Keep the default unless it clashes; after a change, check the baseURL in the status panel."]],
        ],
      },
      upstream: {
        zh: [
          ["作用", ["内核把请求转发到这个地址（DeepInfra 的 OpenAI 兼容入口），并在请求里注入 service_tier / fail_fast。"]],
          ["取值", ["一个 URL，默认 https://api.deepinfra.com/v1/openai。"]],
          ["关联", ["改动后内核会重启，之后才用新地址。"]],
          ["建议", ["一般不改；只有经另一个兼容网关访问 DeepInfra 时才需要。"]],
        ],
        en: [
          ["What it does", ["The core forwards requests to this address (DeepInfra's OpenAI-compatible endpoint) and injects service_tier / fail_fast into them."]],
          ["Values", ["A URL; default https://api.deepinfra.com/v1/openai."]],
          ["Related", ["A change restarts the core; the new address applies after that."]],
          ["Advice", ["Rarely worth changing; only when DeepInfra is reached through another compatible gateway."]],
        ],
      },
      stateDir: {
        zh: [
          ["作用", [
            "内核的运行状态放在这里：config.json（默认模式、等待策略、冷却轮数、按会话的覆盖）和 locks.json（冷却锁）。",
            "内核也以它为工作目录；目录不存在会自动创建。",
          ]],
          ["取值", ["目录路径；默认 $DSH_HOME/deepinfra-proxy（没有 DSH_HOME 时用用户主目录下的 .dsh/deepinfra-proxy）。"]],
          ["关联", ["会话区卡片里改的等待策略、回退方式、冷却轮数写入这里的 config.json，重启 DSH 仍保留。"]],
          ["例外", ["创建目录失败时状态显示「没有运行」并提示状态目录不可用，内核不会启动。"]],
          ["建议", ["保持默认；要换位置时先确认目标目录可写。"]],
        ],
        en: [
          ["What it does", [
            "The core keeps its runtime state here: config.json (default mode, wait policy, cooldown rounds, per-session overrides) and locks.json (cooldown locks).",
            "It is also the core's working directory; a missing folder is created.",
          ]],
          ["Values", ["A folder path; default $DSH_HOME/deepinfra-proxy (.dsh/deepinfra-proxy under the user's home when DSH_HOME is unset)."]],
          ["Related", ["The wait policy, fallback mode and cooldown rounds changed in the composer chip are written to config.json here and survive a DSH restart."]],
          ["Not affected", ["If the folder cannot be created, the status reads Not running with a state-folder message and the core does not start."]],
          ["Advice", ["Keep the default; before moving it, make sure the target folder is writable."]],
        ],
      },
      serverPath: {
        zh: [
          ["作用", [
            "要运行的代理内核 server.js，由 DSH 自带的 Node 启动。",
            "默认用插件自带的 server.js。",
          ]],
          ["取值", ["server.js 的文件路径。"]],
          ["关联", ["改动后内核会重启，换成新内核。"]],
          ["例外", ["文件不存在时状态显示「没有运行」并提示找不到代理内核，随后按重试规则再试。"]],
          ["建议", ["通常不改；只有要试另一个内核构建时才指向它。"]],
        ],
        en: [
          ["What it does", [
            "The proxy core server.js to run, started with DSH's own Node.",
            "By default the one the plugin ships.",
          ]],
          ["Values", ["A path to server.js."]],
          ["Related", ["A change restarts the core with the new file."]],
          ["Not affected", ["If the file does not exist, the status reads Not running with a core-not-found message, then the core retries as above."]],
          ["Advice", ["Rarely worth changing; only to try another build of the core."]],
        ],
      },
    };

    /**
     * The details are drawn like the output of `tree`. Pseudo-elements cannot
     * be inline styles, so the rules live in one scoped stylesheet rendered
     * with the page.
     */
    const TREE_CLASS = "deepinfra-fusion-tree";
    const TREE_RULE = "var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 20%, transparent))";
    const TREE_CSS = [
      "." + TREE_CLASS + "{list-style:none;margin:6px 0 2px;padding:0;line-height:1.6}",
      "." + TREE_CLASS + " ." + TREE_CLASS + "{margin:0}",
      "." + TREE_CLASS + " li{position:relative;padding-left:1.3em}",
      "." + TREE_CLASS + " li::before{content:'';position:absolute;left:.35em;top:0;bottom:0;border-left:1px solid " + TREE_RULE + "}",
      "." + TREE_CLASS + " li:last-child::before{bottom:auto;height:.8em}",
      "." + TREE_CLASS + " li::after{content:'';position:absolute;left:.35em;top:.8em;width:.65em;border-top:1px solid " + TREE_RULE + "}",
      "." + TREE_CLASS + " [data-branch]{color:var(--dsw-alias-label-primary, FieldText);font-weight:600}",
    ].join("");

    // Pseudo-classes cannot be inline styles; focus rings for the drawn inputs and buttons live in the page stylesheet.
    const FIELD_CLASS = "deepinfra-fusion-field";
    const FIELD_CSS =
      "." + FIELD_CLASS + "-input:focus-visible,." + FIELD_CLASS + "-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary, Highlight);outline-offset:1px}" +
      "." + FIELD_CLASS + "-input:disabled{opacity:.6}" +
      "." + FIELD_CLASS + "-btn:disabled{opacity:.6;cursor:default}";

    function helpTree(nodes, key) {
      return h(
        "ul",
        { className: TREE_CLASS },
        ...nodes.map((node, i) =>
          typeof node === "string"
            ? h("li", { key: key + "-" + i }, node)
            : h("li", { key: key + "-" + i }, h("span", { "data-branch": "" }, node[0]), helpTree(node[1], key + "-" + i)),
        ),
      );
    }

    /** The collapsed details under a field's one-line hint. */
    function Details(props) {
      const help = FIELD_HELP[props.name] && FIELD_HELP[props.name][props.lang];
      if (!help || help.length === 0) return null;
      return h(
        "details",
        { style: S.more, "data-setting-help": props.name },
        h("summary", { style: S.summary }, COPY[props.lang].more),
        helpTree(help, props.name),
      );
    }

    /** A two-state field; the card renders it as a Switch rather than a text box. */
    const booleanField = (field) => ({
      field,
      format: (value) => (value === true ? "true" : "false"),
      parse: (text) => ({ kind: "set", value: text === "true" }),
    });

    /** Every field the host Config declares, in card order. */
    const FIELDS = [
      { spec: booleanField("enabled"), kind: "boolean" },
      { spec: settingsNumberField("port"), kind: "number" },
      { spec: settingsTextField("upstream"), kind: "text" },
      { spec: settingsTextField("stateDir"), kind: "text" },
      { spec: settingsTextField("serverPath"), kind: "text" },
    ];

    /**
     * Bridges this page onto the shared form of one Host entry: field reads,
     * staged drafts, and the single revision-fenced write a save performs.
     */
    class DeepInfraProxyCardController {
      constructor(scope) {
        this.form = new SettingsFormModel(scope, FIELDS.map((entry) => entry.spec));
        this.store = this.form.bind(() => this.projection());
        /** The plugin manager Remote and whether this page runs on the Host's machine; set once served. */
      }
      projection() {
        const out = { ...this.form.shell() };
        for (const entry of FIELDS) out[entry.spec.field] = this.form.field(entry.spec.field);
        return out;
      }
      /** The face the page's slot entry injects: one snapshot store plus the form actions. */
      inject() {
        return { hooks: { dipCard: this.store }, ...this.form.actions() };
      }
      dispose() {
        this.form.dispose();
      }
    }

    /** Poll the host plugin's status route while the page is open. */
    function useProxyStatus(refreshKey) {
      const [status, setStatus] = react.useState(undefined);
      react.useEffect(() => {
        const onFresh = (event) => setStatus(event.detail);
        window.addEventListener("dip-status", onFresh);
        return () => window.removeEventListener("dip-status", onFresh);
      }, []);
      react.useEffect(() => {
        let alive = true;
        let timer;
        const read = async () => {
          try {
            const response = await fetch(STATUS_URL, { credentials: "same-origin", cache: "no-store" });
            const next = response.ok ? await response.json() : { state: "unreachable" };
            if (alive) setStatus(next);
          } catch (_error) {
            if (alive) setStatus({ state: "unreachable" });
          }
          if (alive) timer = setTimeout(read, POLL_MS);
        };
        void read();
        return () => {
          alive = false;
          clearTimeout(timer);
        };
      }, [refreshKey]);
      return status;
    }

    /**
     * Type sizes follow the Host's conversation font size (`--dsh-content-font-size`, set on <body>
     * from Settings), so the page reads at the size the user chose. The secondary and code sizes are
     * the Host's derived tokens. Fallbacks are the Host defaults.
     */
    const F = {
      body: "var(--dsh-content-font-size, 14px)",
      small: "var(--dsh-content-font-size-secondary, 13px)",
      tiny: "calc(var(--dsh-content-font-size-secondary, 13px) - 1px)",
      title: "calc(var(--dsh-content-font-size, 14px) + 1px)",
      code: "var(--dsh-code-font-size, 12px)",
    };

    const S = {
      section: { display: "flex", flexDirection: "column", gap: 16, minWidth: 0 },
      title: { margin: 0, fontSize: F.title, fontWeight: 600, lineHeight: 1.5, color: "var(--dsw-alias-label-primary)" },
      panel: { display: "flex", flexDirection: "column", gap: 10, padding: 16, borderRadius: 12, border: "0.5px solid var(--dsw-alias-border-l3)", background: "var(--dsw-alias-bg-layer-1)" },
      statusLine: { display: "flex", alignItems: "center", gap: 8, fontSize: F.body, fontWeight: 500, color: "var(--dsw-alias-label-primary)" },
      reason: { margin: 0, fontSize: F.small, lineHeight: 1.5, color: "var(--dsw-alias-state-error-primary)", overflowWrap: "anywhere" },
      label: { margin: "6px 0 0", fontSize: F.small, fontWeight: 500, color: "var(--dsw-alias-label-secondary)" },
      urlRow: { display: "flex", alignItems: "center", gap: 8 },
      url: { flex: 1, minWidth: 0, padding: "6px 10px", borderRadius: 8, background: "var(--dsw-alias-bg-layer-3)", fontFamily: "var(--dsw-font-mono, ui-monospace, monospace)", fontSize: F.code, color: "var(--dsw-alias-label-primary)", overflowWrap: "anywhere", userSelect: "all" },
      note: { margin: 0, fontSize: F.small, lineHeight: 1.5, color: "var(--dsw-alias-label-tertiary)" },
      warn: { margin: 0, fontSize: F.small, lineHeight: 1.5, color: "var(--dsw-alias-state-warn-label, var(--dsw-alias-label-secondary))" },
      field: { display: "flex", flexDirection: "column", gap: 6, padding: "12px 0", borderTop: "1px solid var(--dsw-alias-border-l2)" },
      head: { display: "flex", alignItems: "center", gap: 8 },
      fieldLabel: { flex: 1, fontSize: F.body, fontWeight: 500, color: "var(--dsw-alias-label-primary)" },
      badges: { display: "inline-flex", alignItems: "center", gap: 8 },
      resetBtn: { cursor: "pointer", background: "none", border: 0, padding: 0, fontFamily: "inherit", fontSize: F.small, color: "var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 80%, transparent))" },
      hint: { color: "var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 65%, transparent))", fontSize: F.small, lineHeight: 1.5, margin: 0 },
      error: { color: "var(--dsw-alias-state-error-primary, #b3261e)", fontSize: F.small, lineHeight: 1.5, margin: 0 },
      // Drawn here rather than taken from the host's field, badge and button controls, whose font sizes are fixed and ignore the conversation font size.
      badge: { fontSize: F.tiny, lineHeight: 1.5, padding: "0 6px", borderRadius: 4, color: "var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 80%, transparent))", border: "1px solid var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 20%, transparent))" },
      btn: { flex: "none", cursor: "pointer", fontFamily: "inherit", fontSize: F.small, lineHeight: 1.5, padding: "3px 10px", borderRadius: 8, color: "var(--dsw-alias-label-primary, ButtonText)", background: "var(--dsw-alias-bg-layer-3, ButtonFace)", border: "1px solid var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 20%, transparent))" },
      input: { width: "100%", boxSizing: "border-box", fontFamily: "inherit", fontSize: F.body, lineHeight: 1.5, padding: "4px 10px", borderRadius: 8, color: "var(--dsw-alias-label-primary, FieldText)", background: "var(--dsw-alias-bg-layer-3, Field)", border: "1px solid var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 20%, transparent))" },
      ok: { margin: 0, fontSize: F.small, lineHeight: 1.5, color: "var(--dsw-alias-state-success-primary, var(--dsw-alias-label-primary))" },
      pre: { margin: 0, maxHeight: 180, overflow: "auto", padding: "8px 10px", borderRadius: 8, background: "var(--dsw-alias-bg-layer-3)", fontFamily: "var(--dsw-font-mono, ui-monospace, monospace)", fontSize: F.code, whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: "var(--dsw-alias-label-secondary)" },
      more: { marginTop: 4, fontSize: F.small, color: "var(--dsw-alias-label-secondary)" },
      summary: { cursor: "pointer", color: "var(--dsw-alias-link, LinkText)", width: "fit-content" },
    };

    /** The baseURL with its copy button. */
    function CopyLine(props) {
      const t = props.t;
      const [copied, setCopied] = react.useState(false);
      return h(
        "div",
        { style: S.urlRow },
        h("code", { style: S.url }, props.text),
        h("button", {
          type: "button",
          className: FIELD_CLASS + "-btn",
          style: S.btn,
          onClick: async () => {
            try {
              await writeClipboard(props.text);
            } catch (_error) {
              /* the text stays selectable */
            }
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          },
        }, copied ? t.copied : t.copy),
      );
    }

    /** "Is it running, and what do I point llm-pi-ai at?" — then the version. */
    function StatusPanel(props) {
      const { t, status } = props;
      const state = status === undefined ? "unknown" : status.state;
      const dot = state === "running" ? "done" : state === "error" || state === "unreachable" ? "error" : state === "disabled" ? "idle" : "ongoing";
      const label = (t[state] ?? state) + (state === "running" && status.port ? " · 127.0.0.1:" + status.port : "");
      const children = [h("div", { key: "line", style: S.statusLine }, h(StateDot, { state: dot }), h("span", null, label))];
      if (state === "error") {
        const template = t.reasons[status.code];
        const text = template === undefined ? status.error : template.replace("{port}", String(status.port)).replace("{error}", String(status.error ?? ""));
        children.push(h("p", { key: "reason", style: S.reason, title: status.error }, text));
        children.push(h("p", { key: "retry", style: S.note }, status.gaveUp ? t.gaveUp : t.retrying));
        if (Array.isArray(status.tail) && status.tail.length > 0) {
          children.push(h("details", { key: "tail" }, h("summary", { style: S.note }, t.recent), h("pre", { style: S.pre }, status.tail.join("\n"))));
        }
      }
      if ((state === "running" || state === "starting") && status.baseURL) {
        children.push(h("p", { key: "label", style: S.label }, t.baseURL));
        children.push(h(CopyLine, { key: "url", text: status.baseURL, t }));
      }
      if (status?.version) children.push(h("p", { key: "version", style: S.note }, "v" + status.version));
      const magpie = status?.magpie;
      if (magpie && magpie.found) {
        if (magpie.viaProxy) children.push(h("p", { key: "magpie", style: S.ok }, t.magpie.viaProxy));
        else if (magpie.deepinfra) children.push(h("p", { key: "magpie", style: S.warn }, t.magpie.direct.replace("{url}", String(magpie.deepinfra))));
        else children.push(h("p", { key: "magpie", style: S.note }, t.magpie.none));
      }
      return h("section", { style: S.panel, "data-dip-status": state }, children);
    }

    /**
     * Text/number input row. Drawn here (label, input, changed badge, reset, hint or error) instead of
     * through the host's field control so every size follows the conversation font size. The label is tied
     * to the input by id, the hint line is its description, and an invalid draft swaps the hint for the
     * error text and sets aria-invalid, as the host control does.
     */
    function ValueField(props) {
      const { id, label, hint, state, disabled, numeric, onEdit, onReset, t, lang, name } = props;
      const invalid = state.invalid === true;
      const hintId = id + "-hint";
      return h(
        "div",
        { style: S.field, "data-dip-field": name },
        h(
          "div",
          { style: S.head },
          h("label", { htmlFor: id, style: S.fieldLabel }, label),
          state.overridden
            ? h(
                "span",
                { style: S.badges },
                h("span", { style: S.badge }, t.overridden),
                h("button", { type: "button", className: FIELD_CLASS + "-btn", style: S.resetBtn, disabled, onClick: () => onReset() }, t.reset),
              )
            : null,
        ),
        h("input", {
          id,
          className: FIELD_CLASS + "-input",
          type: "text",
          inputMode: numeric ? "numeric" : undefined,
          autoComplete: "off",
          spellCheck: false,
          value: state.text,
          disabled,
          "aria-invalid": invalid || undefined,
          "aria-describedby": hintId,
          style: invalid ? { ...S.input, borderColor: T.error } : S.input,
          onChange: (event) => onEdit(event.target.value),
        }),
        h("p", { id: hintId, style: invalid ? S.error : S.hint, role: invalid ? "alert" : undefined }, invalid ? (numeric ? t.invalidNumber : t.invalid) : hint),
        h(Details, { name, lang }),
      );
    }

    /** Boolean toggle row; the shared primitives ship no boolean field control. */
    function ToggleField(props) {
      const { label, hint, state, disabled, onEdit, onReset, t, lang, name } = props;
      return h(
        "div",
        { style: S.field },
        h(
          "div",
          { style: S.head },
          h("label", { style: S.fieldLabel }, label),
          state.overridden
            ? h(
                "span",
                { style: S.badges },
                h("span", { style: S.badge }, t.overridden),
                h("button", { type: "button", className: FIELD_CLASS + "-btn", style: S.resetBtn, disabled, onClick: () => onReset() }, t.reset),
              )
            : null,
          h(Switch, { checked: state.text === "true", disabled, label, onChange: (next) => onEdit(next ? "true" : "false") }),
        ),
        hint ? h("p", { style: S.hint }, hint) : null,
        h(Details, { name, lang }),
      );
    }

    /** The page: the live status, then the form over the host Config. */
    function DeepInfraProxySection(props) {
      const lang = pageLang();
      const t = COPY[lang];
      const state = props.useDipCard((snapshot) => snapshot);
      // Re-read the status right after a save lands (the core restarts in place).
      const status = useProxyStatus(state.saving ? 1 : 0);
      const fields = FIELDS.map((entry) => {
        const fieldName = entry.spec.field;
        const fieldState = state[fieldName] ?? { text: "", overridden: false, invalid: false };
        const label = t.fields[fieldName][0];
        const hint = valueHint(fieldName, fieldState.text, lang);
        const shared = {
          key: fieldName,
          id: "plugin-config-deepinfra-" + fieldName,
          label,
          hint,
          t,
          lang,
          name: fieldName,
          state: fieldState,
          disabled: !state.writable,
          onReset: () => props.resetField(fieldName),
          onEdit: (value) => props.edit(fieldName, value),
        };
        return entry.kind === "boolean" ? h(ToggleField, shared) : h(ValueField, { ...shared, numeric: entry.kind === "number" });
      });
      return h(
        "div",
        { style: S.section, "data-dip-settings": "page" },
        h("style", { key: "tree-css" }, TREE_CSS + FIELD_CSS),
        h("h3", { style: S.title }, t.nav),
        h(StatusPanel, { status, t }),
        h(SettingsForm, { labels: t.form, state, onSave: props.save, onDiscard: props.discard }, fields),
      );
    }

    const inject = ["slots", "configForms"];

    // Client halves fail silently in production: a throw inside apply() leaves the
    // composer chip and the settings page both missing, with nothing in the UI to
    // show why. Each registration is therefore isolated, and every failure is
    // announced on the console under one greppable prefix.
    function report(stage, error) {
      const message = error instanceof Error ? error.message : String(error);
      globalThis.console?.error?.("deepinfra-fusion-proxy: " + stage + " failed — " + message);
    }

    function apply(ctx) {
      // 1) the live per-session Standard/Flex chip, in the composer tool row.
      try {
        ctx.slots.inject("conversation.input.right", () =>
          ctx.slots.register(
            { name: "conversation.input.right", id: "deepinfra-fusion-toggle", order: 50, label: "DeepInfra" },
            (props) => react.createElement(FusionChip, { sessionId: props.sessionId }),
          ),
        );
      } catch (error) {
        report("composer chip", error);
      }

      // 2) the page in DSH's Settings dialog, while the Host serves the namespace.
      try {
        const card = new DeepInfraProxyCardController(ctx.configForms.get(NS));
        ctx.effect(() => () => card.dispose(), "deepinfra-fusion-proxy: form subscription");
        ctx.effect(() => {
          let dispose = () => {};
          // The entry holds its label, so a language change re-registers it.
          const register = () => {
            dispose();
            dispose = ctx.configForms.whileServed([NS], () => {
              globalThis.console?.info?.("deepinfra-fusion-proxy: settings namespace served");
              return ctx.slots.inject("settings.section", () =>
                ctx.slots.register(
                  {
                    name: "settings.section",
                    id: "deepinfra-fusion",
                    order: 60,
                    label: () => copy().nav,
                    locale: NS,
                    inject: () => card.inject(),
                  },
                  DeepInfraProxySection,
                ),
              );
            });
          };
          register();
          const root = globalThis.document && globalThis.document.documentElement;
          const Observer = globalThis.MutationObserver;
          const observer = Observer && root ? new Observer(register) : undefined;
          if (observer) observer.observe(root, { attributes: true, attributeFilter: ["lang"] });
          return () => {
            if (observer) observer.disconnect();
            dispose();
          };
        }, "deepinfra-fusion-proxy: settings page");
      } catch (error) {
        report("settings page", error);
      }
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
