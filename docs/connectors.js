// Connectors: search, browse and add what Discreto can use, like Claude, ChatGPT, Grok and Muse
// show theirs (Dec 21). Each entry says in plain words what would leave the enclave and who
// gets it. Adding one only records your yes: the enclave can reach a server only once a release
// puts it on the measured list of servers it may reach, which the verify check shows. One it can
// reach, with a sign-in of its own (Telebee, formerly ClawCall), is signed in to on its own page.
// Kept apart from app.js so its logic can be tested on its own.

export const STATUS_TEXT = {
  connected: "Connected",
  ready: "Ready",
  needs_signin: "Added, sign in to use it",
  needs_release: "Added, waiting on a release",
  needs_build: "Added, waiting on a bridge",
  available: "Not added",
  unavailable: "Not available",
};

export const PRIVACY_TONE = { enclave: "c-ok", provider: "", third_party: "c-warn" };

const fold = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

// Every word of the query has to match somewhere: name, publisher, what it does, who gets data.
export function matches(item, query) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold([item.name, item.publisher, item.summary, item.category_name, item.host,
    ...(item.to || [])].join(" "));
  return words.every((w) => hay.includes(w));
}

export function filterItems(items, query, category) {
  return items.filter((i) => (!category || i.category === category) && matches(i, query));
}

const ON = new Set(["connected", "ready", "needs_signin", "needs_release", "needs_build"]);
export const isAdded = (i) => ON.has(i.status);

// Yours first (connected or added), then what you can add, then what isn't available.
export function split(items) {
  return {
    yours: items.filter(isAdded),
    available: items.filter((i) => i.status === "available"),
    unavailable: items.filter((i) => i.status === "unavailable"),
  };
}

// Each one's tile: a letter or two on a color of its own. Not the company's logo: the page
// draws nothing it would have to fetch from someone else's server.
const HUES = {
  gmail: 4, icloud: 205, yahoo: 272, fastmail: 222, outlook: 208, proton: 262, websearch: 165, claude: 22,
  "google-calendar": 216, "google-contacts": 200, "google-drive": 142, "google-tasks": 228, notion: -1,
  dropbox: 214, todoist: 6, tavily: 190, "google-maps": 125, clawcall: 32, bluebubbles: 198, linq: 250,
  sendblue: 205, "twilio-sms": 350, "telnyx-sms": 160, agentphone: 135,
};
const LETTERS = { websearch: "S", claude: "C", bluebubbles: "iM", "twilio-sms": "Tw", "telnyx-sms": "Tx" };
export function tileFor(item) {
  const name = String(item.name || "").replace(/^Google\s+/, "").replace(/^Use\s+\S+\s+in\s+/, "");
  const letters = LETTERS[item.id] || (name.match(/[A-Za-z0-9]/) || ["?"])[0].toUpperCase();
  let hue = HUES[item.id];
  if (hue === undefined) hue = [...String(item.id || item.name || "")].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);
  return { letters, hue };
}

// "Learn more": the service's own public page, https only.
export function siteOf(item) {
  const s = String(item.site || "");
  if (!/^https:\/\/[a-z0-9.-]+(\/[^\s"'<>]*)?$/i.test(s)) return null;
  return { url: s, host: s.replace(/^https:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "") };
}

// Back from a service's sign-in page: #connector=<one-time value> when it worked, or
// #connector-failed=<why>. The words for each why are ours; the address only picks one.
const SIGNIN_WHY = {
  cancelled: "You cancelled it there.", refused: "The service refused it.", expired: "It took too long.",
  "not-allowed": "Discreto wasn't given what it needs. Allow both permissions there.",
  "wrong-server": "The answer came from the wrong server, so Discreto stopped.",
};
export function signInBack(hash) {
  const ok = /(?:^#|&)connector=([A-Za-z0-9_-]{20,100})(?:&|$)/.exec(hash || "");
  if (ok) return { done: ok[1] };
  const bad = /(?:^#|&)connector-failed=([a-z-]{1,20})(?:&|$)/.exec(hash || "");
  return bad ? { failed: `The sign-in didn't finish. ${SIGNIN_WHY[bad[1]] || "Try again."}` } : null;
}

// The service's own sign-in page, only when it is https on the connector's own server.
export function signInPage(url, item) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === item.host && !u.username && !u.port ? u.href : null;
  } catch { return null; }
}

// The address Claude needs to reach this Discreto as a connector.
export const mcpAddress = (enclaveUrl) => `${String(enclaveUrl || "").replace(/\/+$/, "")}/mcp`;

export function renderConnectors(root, view, ui) {
  const { el, button, api, showToast, armTwoTaps, showTab, enclaveUrl, reload, go, origin } = ui;
  const cats = Object.fromEntries((view.categories || []).map((c) => [c.id, c.name]));
  const items = (view.items || []).map((i) => ({ ...i, category_name: cats[i.category] || "" }));
  let query = "", category = "";

  root.replaceChildren();
  root.append(el("p", "Sources Discreto can use. Each one says what would leave the verified enclave, and who gets it. "
    + "Adding one changes nothing until a release lets the enclave reach it, and anything that sends data "
    + "to an outside company stays off until you say yes.", "meta intro"));

  const search = el("input");
  search.type = "search";
  search.placeholder = "Search connectors";
  search.autocomplete = "off";
  search.id = "connectors-q";
  search.setAttribute("aria-label", "Search connectors");
  const chips = el("div", null, "conn-cats");
  chips.setAttribute("role", "tablist");
  const list = el("div", null, "conn-list");
  root.append(search, chips, list);

  const paintChips = () => {
    chips.replaceChildren();
    for (const [id, name] of [["", "All"], ...Object.entries(cats)]) {
      const b = button(name, () => { category = id; paintChips(); paint(); }, `conn-cat${id === category ? " on" : ""}`);
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(id === category));
      chips.append(b);
    }
  };

  const tile = (i) => {
    const { letters, hue } = tileFor(i);
    const t = el("span", letters, "conn-ico");
    t.setAttribute("aria-hidden", "true");
    // Set through the style object: the page's CSP refuses style attributes.
    if (t.style?.setProperty) {
      t.style.setProperty("--h", String(Math.max(0, hue)));
      if (hue < 0) t.style.setProperty("--s", "0%");
    }
    return t;
  };

  const privacyChip = (i) => el("span", i.privacy_label || "", `chip ${PRIVACY_TONE[i.privacy] || ""}`);

  function detail(i) {
    const box = el("div", null, "conn-detail");
    const site = siteOf(i);
    if (site) {
      // Opened only when tapped, in a new tab, with no referrer.
      const a = el("a", `Learn more at ${site.host}`, "conn-site");
      a.href = site.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      box.append(a);
    }
    const facts = el("dl", null, "conn-facts");
    const fact = (k, v) => { if (v) facts.append(el("dt", k), el("dd", v)); };
    fact("What leaves the enclave", i.data_out);
    fact("Who gets it", (i.to || []).join(", ") || "Nobody");
    fact("Can it change things", i.writes || "No, it only reads.");
    fact("Cost", i.cost);
    fact("Worth knowing", i.note);
    if (i.host) fact("Server", `${i.host}${i.on_allowlist ? ", which the enclave can reach" : ", which the enclave can't reach yet"}`);
    if (i.detail && isAdded(i)) fact("Now", i.detail);
    box.append(facts);

    if (i.kind === "builtin" && i.category === "mail" && i.status !== "unavailable") {
      box.append(button(i.status === "connected" ? "Manage in Settings" : "Set up in Settings", () => showTab("settings"), "link"));
    } else if (i.kind === "outbound") {
      const how = el("p", i.how || "", "meta");
      const addr = el("code", mcpAddress(enclaveUrl), "conn-addr");
      box.append(how, addr);
    } else if (i.signin && i.on_allowlist && i.status !== "unavailable") {
      box.append(i.status === "connected" ? signOutRow(i) : signInRow(i));
    } else if ((i.kind === "mcp" || i.kind === "api") && i.status === "available") {
      const label = el("label", null, "conn-yes");
      const cb = el("input");
      cb.type = "checkbox";
      label.append(cb, i.needs_yes
        ? ` I've read what goes to ${(i.to || []).slice(0, 3).join(", ")}${(i.to || []).length > 3 ? " and others" : ""}. Add it, still off until a release.`
        : " I've read what leaves the enclave. Add it, still off until a release.");
      const add = button("Add", async () => {
        if (!cb.checked) { showToast("Tick the box first, so it's your choice."); return; }
        add.disabled = true;
        try {
          await api(`/api/connectors/${encodeURIComponent(i.id)}/add`, { method: "POST", body: { confirm: true } });
          showToast(`${i.name} added. Nothing is sent until a release lets the enclave reach it.`);
          reload();
        } catch (err) { showToast(err.message); add.disabled = false; }
      }, "primary");
      add.disabled = true;
      cb.addEventListener("change", () => { add.disabled = !cb.checked; });
      box.append(label, add);
    } else if ((i.kind === "mcp" || i.kind === "api") && isAdded(i)) {
      box.append(removeButton(i));
    }
    return box;
  }

  // Signing in: the box first, then the service's own page. Adding it earlier isn't this yes: what
  // it sends, and to whom, may have changed since.
  function signInRow(i) {
    const row = el("div");
    const label = el("label", null, "conn-yes");
    const cb = el("input");
    cb.type = "checkbox";
    label.append(cb, " I've read what goes out and who gets it.");
    const b = button(`Sign in to ${i.publisher}`, async () => {
      if (!cb.checked) { showToast("Tick the box first, so it's your choice."); return; }
      b.disabled = true;
      try {
        const out = await api(`/api/connectors/${encodeURIComponent(i.id)}/signin`, { method: "POST", body: { confirm: true, origin } });
        const page = signInPage(out.url, i);
        if (!page) throw new Error(`Discreto got a sign-in address that isn't ${i.publisher}'s, so it stopped.`);
        go(page);
      } catch (err) { showToast(err.message); b.disabled = !cb.checked; }
    }, "primary");
    b.disabled = true;
    cb.addEventListener("change", () => { b.disabled = !cb.checked; });
    row.append(label, el("p", `Opens ${i.publisher}'s own page. Discreto never sees your password.`, "meta"), b);
    if (isAdded(i)) row.append(removeButton(i));
    return row;
  }

  function signOutRow(i) {
    const b = button("Sign out", () => {}, "link");
    armTwoTaps(b, "Tap again to sign out", async () => {
      try {
        const out = await api(`/api/connectors/${encodeURIComponent(i.id)}/signin`, { method: "DELETE" });
        showToast(out.ended_there ? `Signed out of ${i.publisher}.`
          : `Discreto forgot the sign-in, but ${i.publisher} didn't confirm. You can end it in your account there too.`);
        reload();
      } catch (err) { showToast(err.message); }
    });
    return b;
  }

  function removeButton(i) {
    const off = button("Remove", () => {}, "link");
    armTwoTaps(off, "Tap again to remove", async () => {
      try { await api(`/api/connectors/${encodeURIComponent(i.id)}`, { method: "DELETE" }); showToast(`${i.name} removed.`); reload(); }
      catch (err) { showToast(err.message); }
    });
    return off;
  }

  function card(i) {
    const c = el("details", null, `conn-card s-${i.status}`);
    const sum = el("summary");
    const head = el("div", null, "conn-head");
    head.append(el("strong", i.name), el("span", STATUS_TEXT[i.status] || i.status, `chip${i.status === "connected" ? " c-ok" : ""}`));
    const meta = el("div", null, "conn-meta");
    meta.append(el("span", i.publisher || "", "meta"), privacyChip(i));
    if (i.status === "unavailable" && i.detail) meta.append(el("span", i.detail, "meta"));
    const body = el("div", null, "conn-body");
    body.append(head, el("span", i.summary || "", "conn-sum"), meta);
    const row = el("div", null, "conn-row");
    row.append(tile(i), body);
    sum.append(row);
    c.append(sum);
    let shown = false;   // the detail is built the first time the card opens
    c.addEventListener("toggle", () => { if (c.open && !shown) { shown = true; c.append(detail(i)); } });
    return c;
  }

  function paint() {
    list.replaceChildren();
    const shown = filterItems(items, query, category);
    const { yours, available, unavailable } = split(shown);
    const group = (title, rows) => {
      if (!rows.length) return;
      const g = el("section", null, "conn-group");
      g.append(el("h3", title), ...rows.map(card));
      list.append(g);
    };
    // Yours on top, then the rest by category, what can be added before what can't.
    group("Yours", yours);
    for (const [id, name] of Object.entries(cats)) {
      group(name, [...available, ...unavailable].filter((i) => i.category === id));
    }
    group("Other", [...available, ...unavailable].filter((i) => !cats[i.category]));
    if (!shown.length) list.append(el("p", "Nothing matches. You can add any server by its address below.", "meta"));
  }

  // Custom servers, by address, like Claude's and ChatGPT's custom connectors.
  function customBox() {
    const sec = el("section", null, "conn-group conn-custom");
    sec.append(el("h3", "Your own servers"));
    for (const x of view.custom || []) {
      const row = el("div", null, "conn-card");
      const head = el("div", null, "conn-head");
      head.append(el("strong", x.name), el("span", STATUS_TEXT[x.status] || x.status, "chip"));
      row.append(head, el("span", x.url, "meta conn-url"), el("p", x.data_out, "meta"));
      if (x.checked) row.append(el("p", `Checked: ${x.checked.tools} tools, ${x.checked.writes} of them can change things.`, "meta"));
      const acts = el("div", null, "row");
      if (x.on_allowlist && x.auth !== "oauth") {
        acts.append(button("Check connection", async () => {
          try {
            const got = await api(`/api/connectors/custom/${encodeURIComponent(x.id)}/check`, { method: "POST" });
            showToast(`${got.server || x.host}: ${got.tools.length} tools.`);
            reload();
          } catch (err) { showToast(err.message); }
        }, "link"));
      }
      const off = button("Remove", () => {}, "link");
      armTwoTaps(off, "Tap again to remove", async () => {
        try { await api(`/api/connectors/custom/${encodeURIComponent(x.id)}`, { method: "DELETE" }); showToast(`${x.name} removed.`); reload(); }
        catch (err) { showToast(err.message); }
      });
      acts.append(off);
      row.append(acts);
      sec.append(row);
    }
    const form = el("details", null, "conn-add");
    form.append(el("summary", "Add a server by its address"));
    const f = el("form");
    const name = el("input"); name.placeholder = "Name (optional)"; name.maxLength = 60;
    const url = el("input"); url.type = "url"; url.placeholder = "Server address, starting with https://"; url.required = true;
    const auth = el("select");
    for (const [v, t] of [["none", "No sign-in"], ["api_key", "API key"], ["oauth", "Sign in with the service (OAuth)"]]) {
      const o = el("option", t); o.value = v; auth.append(o);
    }
    const key = el("input"); key.type = "password"; key.placeholder = "API key"; key.autocomplete = "off"; key.hidden = true;
    auth.addEventListener("change", () => { key.hidden = auth.value !== "api_key"; });
    const yes = el("label", null, "conn-yes");
    const cb = el("input"); cb.type = "checkbox";
    yes.append(cb, " I understand that what Discreto asks this server, which can include parts of my mail, goes to it, and that nobody has reviewed how it handles that.");
    const go = el("button", "Add server", "primary"); go.type = "submit";
    f.append(name, url, auth, key, yes, go,
      el("p", view.can_save_keys ? "An API key is kept only on your encrypted storage." : "Unlock storage first to save an API key.", "meta"));
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!cb.checked) { showToast("Tick the box first, so it's your choice."); return; }
      try {
        await api("/api/connectors/custom", { method: "POST", body: { name: name.value, url: url.value, auth: auth.value, api_key: key.value, confirm: true } });
        key.value = "";
        showToast("Server added. The enclave reaches it only after a release lists it.");
        reload();
      } catch (err) { showToast(err.message); }
    });
    form.append(f);
    sec.append(form);
    return sec;
  }

  function releaseBox() {
    const hosts = view.release_hosts || [];
    if (!hosts.length) return null;
    const sec = el("section", null, "conn-group conn-release");
    sec.append(el("h3", "Waiting on a release"),
      el("p", "The enclave can only reach servers on its published, verified list. These are added by you and not on it yet. "
        + "A new release would add them, and the verify check would then show them.", "meta"));
    const ul = el("ul", null, "conn-hosts");
    for (const h of hosts) ul.append(el("li", h));
    sec.append(ul);
    return sec;
  }

  search.addEventListener("input", () => { query = search.value; paint(); });
  paintChips();
  paint();
  root.append(customBox());
  const rel = releaseBox();
  if (rel) root.append(rel);
}
