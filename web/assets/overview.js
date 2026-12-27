(function () {
  "use strict";

  const cards = Array.from(document.querySelectorAll("[data-service-card]"));
  let polling = false;

  function statusOf(service, data) {
    if (service === "spark") {
      const metrics = data.metrics || {};
      return metrics.candidate || data.relay_energized ? "abnormal" : "online";
    }
    return Array.isArray(data.pipes) && data.pipes.some((pipe) => pipe.state === 2)
      ? "abnormal"
      : "online";
  }

  function labelOf(state) {
    return { online: "正常", abnormal: "异常", offline: "离线" }[state];
  }

  function applyCard(card, state, data) {
    card.dataset.state = state;
    card.classList.remove("online", "abnormal", "offline");
    card.classList.add(state);
    const stateBadge = card.querySelector(".state");
    stateBadge.className = "state " + state;
    stateBadge.textContent = labelOf(state);
    const latest = card.querySelector("[data-latest-event]");
    const events = data && Array.isArray(data.events) ? data.events : [];
    if (state === "offline") {
      latest.textContent = "服务离线，正在自动重试";
    } else if (events.length && events[0].time) {
      latest.textContent = events[0].time;
    } else {
      latest.textContent = "暂无异常记录";
    }
  }

  async function fetchService(service) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 2200);
    try {
      const response = await window.fetch(`/${service}/api/status`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("offline");
      const data = await response.json();
      return { service, ok: true, data };
    } catch (_) {
      return { service, ok: false, data: null };
    } finally {
      window.clearTimeout(timeout);
    }
  }

  async function refresh() {
    if (polling || document.hidden) return;
    polling = true;
    const results = await Promise.all([fetchService("spark"), fetchService("water")]);
    for (const result of results) {
      const card = document.querySelector(`[data-service-card="${result.service}"]`);
      if (!card) continue;
      const state = result.ok ? statusOf(result.service, result.data) : "offline";
      applyCard(card, state, result.data);
    }
    polling = false;
  }

  document.addEventListener("visibilitychange", refresh);
  window.setInterval(refresh, 1500);
  refresh();
})();
