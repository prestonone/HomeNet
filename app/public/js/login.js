(async () => {
  const { $, api, timeOfDay, brand, busy, bindPeek } = HN;
  const period = timeOfDay();
  $("#scene").dataset.time = period;
  $("#hello").textContent = { dawn: "Good morning.", day: "Hello there.", dusk: "Good evening.", night: "Still up?" }[period];
  bindPeek();

  const portal = await brand().catch(() => null);
  if (portal) {
    document.title = `Connect to ${portal.network_name}`;
    $("#tagline").textContent = portal.tagline;
    if (portal.terms) {
      $("#terms").hidden = false;
      $("#terms-text").textContent = portal.terms;
    }
  }

  const notice = $("#notice");
  const say = (msg, info) => {
    notice.textContent = msg;
    notice.className = `notice show${info ? " info" : ""}`;
  };
  const reason = {
    expired: "Your time on the network ended. Sign in again to reconnect.",
    blocked: "This account was blocked by the network owner.",
    ended: "You were signed out of this device.",
    out: "You're signed out.",
  }[new URLSearchParams(location.search).get("reason")];
  if (reason) say(reason, true);

  const tabs = document.querySelectorAll("[role=tab]");
  function choose(name) {
    tabs.forEach((t) => {
      const on = t.dataset.tab === name;
      t.setAttribute("aria-selected", on);
      t.tabIndex = on ? 0 : -1;
    });
    $("#account").hidden = name !== "account";
    $("#pass").hidden = name !== "pass";
    notice.classList.remove("show");
    try { localStorage.setItem("hn-tab", name); } catch {}
  }
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => choose(t.dataset.tab));
    t.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const next = tabs[(i + 1) % 2];
      choose(next.dataset.tab);
      next.focus();
    });
  });
  let saved = null;
  try { saved = localStorage.getItem("hn-tab"); } catch {}
  if (saved) choose(saved);

  function online(go) {
    document.body.classList.add("is-online");
    $("#forms").hidden = true;
    $("#done").hidden = false;
    setTimeout(() => (location.href = go), 1500);
  }

  async function submit(form, url, body, label, go) {
    const btn = $("button[type=submit]", form);
    notice.classList.remove("show");
    busy(btn, true, label);
    try {
      const data = await api(url, "POST", body);
      if (data.mustChangePassword) return (location.href = "/setup");
      online(go(data));
    } catch (err) {
      say(err.message);
      busy(btn, false);
    }
  }

  $("#account").addEventListener("submit", (e) => {
    e.preventDefault();
    submit(e.target, "/api/login", { username: $("#username").value.trim(), password: $("#password").value }, "Connecting…",
      (d) => (d.isAdmin ? "/admin" : "/dashboard"));
  });

  const code = $("#code");
  code.addEventListener("input", () => {
    const raw = code.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
    code.value = raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
  });
  $("#pass").addEventListener("submit", (e) => {
    e.preventDefault();
    submit(e.target, "/api/voucher", { code: code.value }, "Checking your pass…", () => "/dashboard");
  });
})();
