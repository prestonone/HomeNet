window.HN = (() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="/icons.svg#${name}"></use></svg>`;

  async function api(url, method = "GET", body) {
    let res;
    try {
      res = await fetch(url, {
        method,
        credentials: "same-origin",
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new Error("Can't reach the portal. Check your Wi-Fi connection.");
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.reason !== undefined && !url.includes("login")) {
      location.href = `/login${data.reason ? `?reason=${data.reason}` : ""}`;
      return new Promise(() => {});
    }
    if (!res.ok) throw new Error(data.error || "Something went wrong. Try again.");
    return data;
  }

  // SQLite stores UTC without a zone marker.
  const when = (v) => new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : `${String(v).replace(" ", "T")}Z`);

  function ago(v) {
    if (!v) return "never";
    const s = Math.max(0, (Date.now() - when(v)) / 1000);
    if (s < 90) return "just now";
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} hr ago`;
    return when(v).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  function span(minutes) {
    if (!minutes) return "No limit";
    if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? "" : "s"}`;
    if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
    return `${minutes} min`;
  }

  function timeOfDay(h = new Date().getHours()) {
    if (h >= 5 && h < 9) return "dawn";
    if (h >= 9 && h < 17) return "day";
    if (h >= 17 && h < 21) return "dusk";
    return "night";
  }

  function toast(msg, bad) {
    let box = $("#toasts");
    if (!box) {
      box = document.createElement("div");
      box.id = "toasts";
      box.setAttribute("role", "status");
      document.body.append(box);
    }
    const el = document.createElement("div");
    el.className = `toast${bad ? " bad" : ""}`;
    el.textContent = msg;
    box.append(el);
    setTimeout(() => el.remove(), 3600);
  }

  async function brand() {
    const portal = await api("/api/portal");
    document.documentElement.dataset.accent = portal.accent;
    document.querySelectorAll("[data-net]").forEach((el) => (el.textContent = portal.network_name));
    return portal;
  }

  function busy(btn, on, label) {
    if (on) {
      btn.dataset.idle = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<span class="spin"></span>${esc(label)}`;
    } else {
      btn.disabled = false;
      btn.innerHTML = btn.dataset.idle;
    }
  }

  function bindPeek(root = document) {
    root.querySelectorAll(".peek").forEach((b) =>
      b.addEventListener("click", () => {
        const input = b.parentElement.querySelector("input");
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        b.setAttribute("aria-pressed", show);
      })
    );
  }

  return { $, esc, icon, api, when, ago, span, timeOfDay, toast, brand, busy, bindPeek };
})();
