(async () => {
  const { $, api, timeOfDay, brand, busy, bindPeek } = HN;
  $("#scene").dataset.time = timeOfDay();
  bindPeek();
  const portal = await brand();
  const creating = portal.setup === "create";
  $("#create").hidden = !creating;
  $("#change").hidden = creating;
  $("#heading").textContent = creating ? "Make it yours" : "One quick thing";
  $("#lead").textContent = creating
    ? "Create the owner account that runs this network. Do this before sharing the Wi-Fi."
    : "This account still uses the factory password, which anyone could guess. Choose your own to continue.";

  const notice = $("#notice");
  async function run(form, url, body, go) {
    const btn = $("button[type=submit]", form);
    notice.classList.remove("show");
    busy(btn, true, "Saving…");
    try {
      await api(url, "POST", body);
      location.href = go;
    } catch (err) {
      notice.textContent = err.message;
      notice.classList.add("show");
      busy(btn, false);
    }
  }
  $("#create").addEventListener("submit", (e) => {
    e.preventDefault();
    run(e.target, "/api/setup", { username: $("#new-user").value.trim(), password: $("#new-pass").value }, "/admin");
  });
  $("#change").addEventListener("submit", (e) => {
    e.preventDefault();
    run(e.target, "/api/me/password", { current: $("#current").value, next: $("#next").value }, "/");
  });
})();
