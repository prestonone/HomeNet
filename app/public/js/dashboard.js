(async () => {
  const { $, esc, icon, api, when, ago, span, timeOfDay, toast, brand, busy, bindPeek } = HN;
  $("#hero").dataset.time = timeOfDay();
  bindPeek();
  await brand().catch(() => {});

  let me;
  const RING = 2 * Math.PI * 66;

  function tick() {
    if (!me) return;
    const { started_at, expires_at } = me.session;
    if (!expires_at) return;
    const end = when(expires_at).getTime();
    const left = end - Date.now();
    if (left <= 0) return (location.href = "/login?reason=expired");
    const total = end - when(started_at).getTime();
    $("#ring").style.strokeDashoffset = RING * (1 - Math.min(1, left / total));
    const m = Math.floor(left / 60000);
    const h = Math.floor(m / 60);
    const d = Math.floor(h / 24);
    $("#left").textContent = d >= 1 ? `${d}d ${h % 24}h` : h >= 1 ? `${h}h ${m % 60}m` : `${m}:${String(Math.floor(left / 1000) % 60).padStart(2, "0")}`;
  }

  function draw() {
    const { user, devices, session } = me;
    const guest = !!user.is_guest;
    const name = guest ? "guest" : user.username;
    $("#who").textContent = guest ? "Guest pass" : user.username;
    $("#avatar").textContent = name[0].toUpperCase();
    $("#admin-link").hidden = !user.is_admin;
    $("#password-panel").hidden = guest;

    $("#clock").hidden = !session.expires_at;
    $("#hero-note").textContent = session.expires_at
      ? `Your connection ends ${when(session.expires_at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}.`
      : "No time limit. You'll stay connected until you sign out.";

    const limit = user.is_admin ? null : user.max_devices;
    $("#slots").textContent = limit ? `${devices.length} of ${limit}` : devices.length;
    $("#slot-meter").hidden = !limit;
    if (limit) $("#slot-fill").style.width = `${Math.min(100, (devices.length / limit) * 100)}%`;

    $("#devices").innerHTML = devices.map((d) => `
      <div class="row">
        <div class="glyph ${d.online ? "on" : ""}">${icon(d.kind || "laptop")}</div>
        <div class="main">
          <div class="title">${esc(d.device_name || "Unnamed device")}</div>
          <div class="sub">${d.current ? "This device" : d.online ? "Online now" : `Last seen ${esc(ago(d.last_seen))}`}</div>
        </div>
        <div class="acts">
          <button class="iconbtn" data-rename="${esc(d.id)}" aria-label="Rename ${esc(d.device_name || "device")}">${icon("pencil")}</button>
          ${d.current ? "" : `<button class="iconbtn" data-remove="${esc(d.id)}" aria-label="Remove ${esc(d.device_name || "device")}">${icon("close")}</button>`}
        </div>
      </div>`).join("") || `<div class="empty">No devices yet.</div>`;

    $("#facts").innerHTML = [
      ["Signed in", ago(session.started_at)],
      ["Session length", span(user.session_limit_minutes && !guest ? user.session_limit_minutes : 0) === "No limit" && !session.expires_at ? "No limit" : span(Math.round((when(session.expires_at) - when(session.started_at)) / 60000))],
      ["Address", (devices.find((d) => d.current) || {}).ip_address || "Unknown"],
    ].map(([k, v]) => `<div class="kv"><span class="muted">${esc(k)}</span><b>${esc(v)}</b></div>`).join("");
    tick();
  }

  async function load() {
    me = await api("/api/me");
    draw();
  }

  $("#devices").addEventListener("click", async (e) => {
    const rename = e.target.closest("[data-rename]");
    const remove = e.target.closest("[data-remove]");
    try {
      if (rename) {
        const d = me.devices.find((x) => x.id === rename.dataset.rename);
        const name = prompt("Name this device", d.device_name || "");
        if (name && name.trim()) await api(`/api/me/devices/${d.id}`, "PATCH", { name });
      } else if (remove) {
        const d = me.devices.find((x) => x.id === remove.dataset.remove);
        if (!confirm(`Remove ${d.device_name || "this device"}? It will be disconnected and need to sign in again.`)) return;
        await api(`/api/me/devices/${d.id}`, "DELETE");
        toast("Device removed");
      } else return;
      load();
    } catch (err) {
      toast(err.message, true);
    }
  });

  $("#signout").addEventListener("click", async () => {
    await api("/api/logout", "POST").catch(() => {});
    location.href = "/login?reason=out";
  });

  $("#password-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("button[type=submit]", e.target);
    busy(btn, true, "Saving…");
    try {
      await api("/api/me/password", "POST", { current: $("#pw-current").value, next: $("#pw-next").value });
      e.target.reset();
      toast("Password updated");
    } catch (err) {
      toast(err.message, true);
    }
    busy(btn, false);
  });

  await load();
  setInterval(tick, 1000);
  setInterval(() => load().catch(() => {}), 30000);
})();
