(async () => {
  const { $, esc, icon, api, when, ago, span, toast, brand, busy } = HN;
  const view = $("#view");
  const TITLES = { overview: "Overview", people: "People", passes: "Guest passes", devices: "Devices", settings: "Settings" };
  const DURATIONS = [[60, "1 hour"], [240, "4 hours"], [720, "12 hours"], [1440, "1 day"], [4320, "3 days"], [10080, "1 week"], [43200, "30 days"]];
  let tab = TITLES[location.hash.slice(1)] ? location.hash.slice(1) : "overview";
  let portal = await brand();
  let cache = {};

  const durationOptions = (selected, withNone) => {
    const list = [...(withNone ? [[0, "No limit"]] : []), ...DURATIONS];
    if (!list.some(([v]) => v === selected)) list.push([selected, span(selected)]);
    return list.map(([v, l]) => `<option value="${v}" ${v === selected ? "selected" : ""}>${esc(l)}</option>`).join("");
  };

  // ── Views ──
  const views = {
    async overview() {
      const data = await api("/api/admin/stats");
      const { stats, online, signins } = data;
      const max = Math.max(...signins.map((s) => s.count));
      const fmtDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
      const total = signins.reduce((a, s) => a + s.count, 0);
      const chart = max === 0
        ? `<div class="empty">Sign-ins will appear here.</div>`
        : `<div class="chart" role="img" aria-label="Sign-ins per day over 14 days. ${total} in total, peak of ${max} in a day.">
            <div class="max"><span>${max}</span></div>
            ${signins.map((s) => `<button class="col" aria-label="${esc(fmtDay(s.day))}: ${s.count}"><i style="height:${(s.count / max) * 100}%"></i><span class="tip">${esc(fmtDay(s.day))} · ${s.count}</span></button>`).join("")}
          </div>
          <div class="axis"><span>${esc(fmtDay(signins[0].day))}</span><span>Today</span></div>
          <table class="sr"><caption>Sign-ins per day</caption>${signins.map((s) => `<tr><th>${esc(s.day)}</th><td>${s.count}</td></tr>`).join("")}</table>`;
      return `
        ${data.gateway === "off" ? `<div class="warn">${icon("wifi")}<div><b>Preview mode.</b> People can sign in, but this machine isn't controlling internet access. Run it on your router to enforce sign-in; the README shows how.</div></div>` : ""}
        <div class="tiles">
          <div class="tile"><b>${stats.online}</b><span>Online now</span></div>
          <div class="tile"><b>${stats.people}</b><span>People</span></div>
          <div class="tile"><b>${stats.devices}</b><span>Devices</span></div>
          <div class="tile"><b>${stats.passes}</b><span>Live guest passes</span></div>
        </div>
        <div class="two">
          <section class="panel"><div class="panel-head"><h2>Sign-ins, last 14 days</h2></div>${chart}</section>
          <section class="panel"><div class="panel-head"><h2>Online now</h2></div>
            <div class="rows">${online.map((s) => `
              <div class="row"><div class="glyph on">${icon(s.kind || "laptop")}</div>
                <div class="main"><div class="title">${esc(s.is_guest ? "Guest" : s.username)}</div>
                <div class="sub">${esc(s.device_name || s.ip_address)} · ${esc(ago(s.started_at))}</div></div>
                <div class="acts"><button class="btn ghost small" data-act="kick" data-id="${esc(s.id)}">Disconnect</button></div>
              </div>`).join("") || `<div class="empty">Nobody's connected right now.</div>`}
            </div></section>
        </div>`;
    },

    async people() {
      const { users, me } = await api("/api/admin/users");
      cache.users = users;
      cache.me = me;
      return `<section class="panel"><div class="rows">${users.map((u) => `
        <div class="row">
          <div class="avatar">${esc(u.username[0].toUpperCase())}</div>
          <div class="main"><div class="title">${esc(u.username)}</div>
            <div class="sub">${u.device_count} of ${u.is_admin ? "any" : u.max_devices} devices · ${esc(span(u.session_limit_minutes))} · seen ${esc(ago(u.last_seen))}</div></div>
          <div class="acts">
            ${u.is_blocked ? `<span class="pill no">Blocked</span>` : u.online ? `<span class="pill ok">Online</span>` : ""}
            ${u.is_admin ? `<span class="pill">Owner</span>` : ""}
            <button class="iconbtn" data-act="edit-user" data-id="${esc(u.id)}" aria-label="Edit ${esc(u.username)}">${icon("pencil")}</button>
          </div>
        </div>`).join("")}</div></section>`;
    },

    async passes() {
      const { vouchers } = await api("/api/admin/vouchers");
      const status = (v) => {
        if (v.expires_at && when(v.expires_at) <= new Date()) return ["Expired", true];
        if (v.expires_at) return [`In use · ends ${when(v.expires_at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`, false];
        return ["Unused", false];
      };
      return `
        <section class="panel" style="margin-bottom:16px"><form id="voucher-form" class="grid-form">
          <div class="field"><label for="v-min">Lasts for</label><select id="v-min" class="in">${durationOptions(1440)}</select></div>
          <div class="field"><label for="v-dev">Devices each</label><input id="v-dev" class="in" type="number" min="1" max="20" value="2"></div>
          <div class="field"><label for="v-qty">How many</label><input id="v-qty" class="in" type="number" min="1" max="50" value="1"></div>
          <div class="field"><label for="v-note">Note</label><input id="v-note" class="in" maxlength="60" placeholder="Optional"></div>
          <button class="btn primary" style="min-height:48px" type="submit">${icon("plus")}Create</button>
        </form><p class="fine" style="margin-top:12px">The clock starts when a guest first uses the code.</p></section>
        ${vouchers.length ? `<div class="tickets">${vouchers.map((v) => {
          const [label, spent] = status(v);
          return `<article class="ticket ${spent ? "spent" : ""}">
            <div class="net">${icon("wifi")}<span>${esc(portal.network_name)}</span></div>
            <div class="code">${esc(v.code)}</div>
            <div class="meta">${esc(span(v.minutes))} · ${v.max_devices} device${v.max_devices === 1 ? "" : "s"}${v.note ? ` · ${esc(v.note)}` : ""}</div>
            <div class="tail"><span>${esc(label)}</span><button class="iconbtn no-print" data-act="del-pass" data-id="${esc(v.id)}" data-code="${esc(v.code)}" aria-label="Delete ${esc(v.code)}">${icon("close")}</button></div>
          </article>`;
        }).join("")}</div>` : `<section class="panel"><div class="empty">Create a pass to let a visitor online without giving them an account.</div></section>`}`;
    },

    async devices() {
      const { devices } = await api("/api/admin/devices");
      return `<section class="panel"><div class="rows">${devices.map((d) => `
        <div class="row"><div class="glyph">${icon(d.kind || "laptop")}</div>
          <div class="main"><div class="title">${esc(d.device_name || d.ip_address || "Device")}</div>
          <div class="sub">${esc(d.is_guest ? "Guest" : d.username)} · ${esc(d.ip_address || "")}${d.mac_address ? ` · ${esc(d.mac_address)}` : ""} · ${esc(ago(d.last_seen))}</div></div>
          <div class="acts"><button class="iconbtn" data-act="del-device" data-id="${esc(d.id)}" aria-label="Remove ${esc(d.device_name || "device")}">${icon("close")}</button></div>
        </div>`).join("") || `<div class="empty">No devices have joined yet.</div>`}</div></section>`;
    },

    async settings() {
      portal = await brand();
      const accents = [["ember", "#f2a65a"], ["tide", "#5fc9bd"], ["fern", "#a4cf6c"], ["rose", "#f39ab1"]];
      return `<section class="panel"><form id="settings-form" class="formstack">
        <div class="field"><label for="s-name">Network name</label><input id="s-name" class="in" maxlength="40" required value="${esc(portal.network_name)}"></div>
        <div class="field"><label for="s-tag">Welcome line</label><input id="s-tag" class="in" maxlength="120" value="${esc(portal.tagline)}"></div>
        <div class="field"><span class="label">Color</span><div class="swatches">${accents.map(([n, c]) => `<label><input type="radio" name="accent" value="${n}" ${portal.accent === n ? "checked" : ""}><i style="background:${c}"></i><span class="sr">${n}</span></label>`).join("")}</div></div>
        <div class="field"><label for="s-terms">House rules</label><textarea id="s-terms" class="in" maxlength="2000" placeholder="Optional. Shown on the sign-in page.">${esc(portal.terms)}</textarea></div>
        <div><button class="btn primary" type="submit">Save changes</button></div>
      </form></section>`;
    },
  };

  async function render() {
    document.querySelectorAll(".nav button").forEach((b) =>
      b.dataset.tab === tab ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
    $("#title").textContent = TITLES[tab];
    $("#add-user").hidden = tab !== "people";
    $("#print").hidden = tab !== "passes";
    const current = tab;
    try {
      const html = await views[current]();
      if (current === tab) view.innerHTML = html;
    } catch (err) {
      view.innerHTML = `<section class="panel"><div class="empty">${esc(err.message)}</div></section>`;
    }
  }

  // ── Dialogs ──
  const dlg = $("#dialog");
  function openDialog(html, onSubmit) {
    dlg.innerHTML = html;
    dlg.showModal();
    $("[data-close]", dlg).addEventListener("click", () => dlg.close());
    $("form", dlg).addEventListener("submit", async (e) => {
      e.preventDefault();
      const submitter = e.submitter || $("button[type=submit]", dlg);
      const err = $(".form-error", dlg);
      err.textContent = "";
      busy(submitter, true, "Working…");
      try {
        await onSubmit();
        dlg.close();
        render();
      } catch (ex) {
        err.textContent = ex.message;
        busy(submitter, false);
      }
    });
  }

  function confirmDialog(title, body, label, action) {
    openDialog(`<h2>${esc(title)}</h2><p class="muted">${esc(body)}</p><form><div class="form-error" role="alert"></div>
      <div class="dialog-acts"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn danger" type="submit">${esc(label)}</button></div></form>`, action);
  }

  function userFields(u) {
    const max = u ? u.max_devices : 3;
    const mins = u ? u.session_limit_minutes : 0;
    return `<div class="grid-form">
      <div class="field"><label for="u-dev">Devices</label><input id="u-dev" class="in" type="number" min="1" max="50" value="${max}" required></div>
      <div class="field"><label for="u-min">Time per sign-in</label><select id="u-min" class="in">${durationOptions(mins, true)}</select></div></div>`;
  }
  const limits = () => ({ max_devices: Number($("#u-dev").value), session_limit_minutes: Number($("#u-min").value) });

  $("#add-user").addEventListener("click", () => {
    openDialog(`<h2>Add a person</h2><form>
      <div class="field"><label for="u-name">Username</label><input id="u-name" class="in" required autocomplete="off" autocapitalize="none"></div>
      <div class="field"><label for="u-pass">Password</label><input id="u-pass" class="in" type="text" required minlength="8" autocomplete="off"></div>
      ${userFields()}
      <label class="check"><input id="u-admin" type="checkbox">Can manage this network</label>
      <div class="form-error" role="alert"></div>
      <div class="dialog-acts"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary" type="submit">Add person</button></div></form>`,
      async () => {
        await api("/api/admin/users", "POST", { username: $("#u-name").value.trim(), password: $("#u-pass").value, is_admin: $("#u-admin").checked, ...limits() });
        toast("Person added");
      });
  });

  function editUser(u) {
    const self = u.id === cache.me;
    openDialog(`<h2>${esc(u.username)}</h2><form>
      ${userFields(u)}
      <div class="field"><label for="u-pass">New password</label><input id="u-pass" class="in" type="text" minlength="8" autocomplete="off" placeholder="Leave blank to keep"></div>
      <div class="form-error" role="alert"></div>
      <div class="dialog-acts" style="justify-content:space-between">
        <span style="display:flex;gap:8px">${self ? "" : `<button type="button" class="btn ghost small" id="u-block">${u.is_blocked ? "Unblock" : "Block"}</button><button type="button" class="btn ghost small" id="u-del">Delete</button>`}</span>
        <span style="display:flex;gap:8px"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></span>
      </div></form>`,
      async () => {
        await api(`/api/admin/users/${u.id}`, "PATCH", { ...limits(), password: $("#u-pass").value || undefined });
        toast("Saved");
      });
    if (self) return;
    $("#u-block").addEventListener("click", async () => {
      try {
        await api(`/api/admin/users/${u.id}/block`, "PATCH", { blocked: !u.is_blocked });
        dlg.close();
        toast(u.is_blocked ? "Unblocked" : "Blocked and disconnected");
        render();
      } catch (ex) { $(".form-error", dlg).textContent = ex.message; }
    });
    $("#u-del").addEventListener("click", () =>
      confirmDialog(`Delete ${u.username}?`, "Their account and device history will be permanently removed.", "Delete", async () => {
        await api(`/api/admin/users/${u.id}`, "DELETE");
        toast("Deleted");
      }));
  }

  // ── Events ──
  view.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const { act, id } = b.dataset;
    if (act === "edit-user") return editUser(cache.users.find((u) => u.id === id));
    if (act === "kick") { await api(`/api/admin/sessions/${id}`, "DELETE").catch((x) => toast(x.message, true)); toast("Disconnected"); return render(); }
    if (act === "del-device") return confirmDialog("Remove this device?", "It'll be disconnected and count as new next time it signs in.", "Remove", () => api(`/api/admin/devices/${id}`, "DELETE"));
    if (act === "del-pass") return confirmDialog(`Delete ${b.dataset.code}?`, "Anyone using this pass goes offline straight away.", "Delete", () => api(`/api/admin/vouchers/${id}`, "DELETE"));
  });

  view.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("button[type=submit]", e.target);
    busy(btn, true, "Saving…");
    try {
      if (e.target.id === "voucher-form") {
        await api("/api/admin/vouchers", "POST", { minutes: Number($("#v-min").value), max_devices: Number($("#v-dev").value), quantity: Number($("#v-qty").value), note: $("#v-note").value });
        toast("Pass created");
      } else {
        await api("/api/admin/settings", "PUT", { network_name: $("#s-name").value, tagline: $("#s-tag").value, terms: $("#s-terms").value, accent: $("input[name=accent]:checked", e.target).value });
        await brand();
        toast("Saved");
      }
      render();
    } catch (err) {
      toast(err.message, true);
      busy(btn, false);
    }
  });

  document.querySelectorAll(".nav button").forEach((b) =>
    b.addEventListener("click", () => {
      tab = b.dataset.tab;
      history.replaceState(null, "", `#${tab}`);
      render();
    }));
  $("#print").addEventListener("click", () => print());
  document.querySelectorAll("[data-signout]").forEach((b) => b.addEventListener("click", async () => {
    await api("/api/logout", "POST").catch(() => {});
    location.href = "/login?reason=out";
  }));

  render();
  setInterval(() => {
    if (tab === "overview" && !dlg.open && document.visibilityState === "visible") render();
  }, 15000);
})();
