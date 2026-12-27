(function () {
  "use strict";

  const service = document.body.dataset.service;
  const serviceNames = { spark: "碳刷火花监测", water: "冷却水流监测" };
  const path = window.location.pathname;
  const gatewayPath =
    path === "/" + service ||
    path.startsWith("/" + service + "/") ||
    path === "/admin/" + service ||
    path.startsWith("/admin/" + service + "/");
  const apiBase = gatewayPath ? "/" + service : "";
  const stateText = document.getElementById("connectionState");
  const statePill = document.getElementById("serviceState");
  const sourceText = document.getElementById("source");
  const offlineBanner = document.getElementById("offlineBanner");
  const metricsRoot = document.getElementById("metrics");
  const eventSelect = document.getElementById("eventSelect");
  const eventCount = document.getElementById("eventCount");
  const eventsEmpty = document.getElementById("eventsEmpty");
  const eventViewer = document.getElementById("eventViewer");
  const eventSnapshot = document.getElementById("eventSnapshot");
  const eventSnapshotHint = document.getElementById("eventSnapshotHint");
  const eventMeta = document.getElementById("eventMeta");
  const snapshotLink = document.getElementById("snapshotLink");
  const clipLink = document.getElementById("clipLink");
  const clipStatus = document.getElementById("clipStatus");
  const maxEvents = 50;
  let latestData = null;
  let eventList = [];
  let selectedEventKey = "";
  let optionsSignature = "";
  let activeSnapshotUrl = "";
  let frontImage = document.getElementById("streamFront");
  let backImage = document.getElementById("streamBack");

  const sparkMetrics = [
    ["mode", "运行模式", (data) => data.mode === "MONITORING" ? "正式监控" : "标定中"],
    ["source", "视频源", (data) => data.source_online ? "在线" : "离线"],
    ["fps", "实时帧率", (data) => `${Number(data.fps || 0).toFixed(1)} FPS`],
    ["saturation", "相对饱和率", (data) => Number((data.metrics || {}).rel_saturation || 0).toFixed(5)],
    ["flicker", "相对闪烁", (data) => Number((data.metrics || {}).rel_flicker || 0).toFixed(4)],
    ["color", "颜色匹配", (data) => {
      const value = data.metrics || {};
      return `${Number(value.color_match_ratio || 0).toFixed(3)} / ${value.color_type || "none"}`;
    }],
    ["duration", "候选持续", (data) => `${Number((data.metrics || {}).candidate_duration_ms || 0)} ms`],
    ["recording", "录像状态", (data) => data.recording_active ? "录制中" : (data.last_recording || "待机")],
  ];

  const waterMetrics = [
    ["mode", "运行模式", (data) => data.mode === "MONITORING" ? "正式监控" : "标定中"],
    ["pipeCount", "监控管口", (data) => `${Number(data.pipe_count || 0)} 路`],
    ["alarmCount", "断流报警", (data) => `${waterPipes(data).filter((pipe) => pipe.state === 2).length} 路`],
    ["warningCount", "低流量预警", (data) => `${waterPipes(data).filter((pipe) => pipe.state === 1).length} 路`],
    ["minimum", "最低动能", (data) => formatEnergy(minimumEnergy(data))],
    ["average", "平均动能", (data) => formatEnergy(averageEnergy(data))],
    ["confirm", "确认 / 恢复", (data) => `${data.alarm_duration_sec ?? "-"} / ${data.recovery_duration_sec ?? "-"} s`],
    ["vision", "视觉参数", (data) => `EMA ${data.ema_alpha ?? "-"} · 差分 ${data.diff_threshold ?? "-"} · ${data.gaussian_blur_size ?? "-"}²`],
  ];

  function waterPipes(data) {
    return Array.isArray(data.pipes) ? data.pipes : [];
  }

  function minimumEnergy(data) {
    const values = waterPipes(data).map((pipe) => Number(pipe.energy || 0));
    return values.length ? Math.min.apply(null, values) : 0;
  }

  function averageEnergy(data) {
    const values = waterPipes(data).map((pipe) => Number(pipe.energy || 0));
    if (!values.length) return 0;
    return values.reduce((total, value) => total + value, 0) / values.length;
  }

  function formatEnergy(value) {
    return `${Number(value || 0).toFixed(1)}%`;
  }

  function sparkAbnormal(data) {
    const metrics = data.metrics || {};
    return Boolean(metrics.candidate || data.relay_energized);
  }

  function waterAbnormal(data) {
    return waterPipes(data).some((pipe) => pipe.state === 2);
  }

  function latestEventTime(data) {
    const events = Array.isArray(data.events) ? data.events : [];
    return events.length && events[0].time ? events[0].time : "暂无异常";
  }

  function setState(kind, text) {
    statePill.className = "state " + kind;
    stateText.textContent = text;
  }

  function ensureMetrics() {
    if (metricsRoot.children.length) return;
    const definitions = service === "water" ? waterMetrics : sparkMetrics;
    const fragment = document.createDocumentFragment();
    for (const [id, label] of definitions) {
      const item = document.createElement("div");
      item.className = "metric";
      const title = document.createElement("label");
      title.textContent = label;
      const value = document.createElement("strong");
      value.id = "metric-" + id;
      value.textContent = "-";
      item.append(title, value);
      fragment.append(item);
    }
    metricsRoot.append(fragment);
  }

  function renderMetrics(data) {
    const definitions = service === "water" ? waterMetrics : sparkMetrics;
    for (const [id, , formatter] of definitions) {
      const element = document.getElementById("metric-" + id);
      if (element) element.textContent = formatter(data);
    }
  }

  function eventKey(event) {
    if (!event || typeof event !== "object") return "";
    return String(
      event.name ||
      event.snapshot ||
      [event.time || "", event.timestamp_ms ?? "", event.level || ""].join("_")
    );
  }

  function normalizeEvents(raw) {
    if (!Array.isArray(raw)) return { items: [], total: 0 };
    const seen = new Set();
    const items = [];
    for (const event of raw) {
      if (!event || typeof event !== "object") continue;
      const key = eventKey(event);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      items.push(event);
    }
    return { items: items.slice(0, maxEvents), total: items.length };
  }

  function safeRecordingUrl(filename) {
    if (!filename) return "";
    const name = String(filename);
    if (name.includes("..") || name.includes("/") || name.includes("\\")) return "";
    return apiBase + "/recordings/" + encodeURIComponent(name);
  }

  function eventLabel(event, index) {
    const parts = [];
    if (index === 0) parts.push("[最新]");
    parts.push(event.time || event.name || "未知时间");
    parts.push(event.level || "异常");
    if (event.timestamp_ms !== undefined && event.timestamp_ms !== null) {
      parts.push(`${event.timestamp_ms} ms`);
    }
    return parts.join(" · ");
  }

  function clearSnapshot(hint) {
    activeSnapshotUrl = "";
    eventSnapshot.hidden = true;
    eventSnapshot.removeAttribute("src");
    eventSnapshotHint.textContent = hint || "";
    eventSnapshotHint.hidden = !hint;
  }

  function renderSelectedEvent() {
    if (!eventList.length) {
      clearSnapshot("");
      eventMeta.textContent = "";
      snapshotLink.hidden = true;
      clipLink.hidden = true;
      clipStatus.textContent = "";
      eventSelect.title = "";
      return;
    }
    let index = eventList.findIndex((event) => eventKey(event) === selectedEventKey);
    if (index < 0) {
      index = 0;
      selectedEventKey = eventKey(eventList[0]);
    }
    const event = eventList[index];
    const label = eventLabel(event, index);
    eventSelect.value = selectedEventKey;
    eventSelect.title = label;
    const meta = [
      event.camera ? `相机 ${event.camera}` : "",
      event.time ? `时间 ${event.time}` : "",
      event.level ? `事件 ${event.level}` : "",
      event.timestamp_ms !== undefined && event.timestamp_ms !== null
        ? `帧时刻 ${event.timestamp_ms} ms`
        : "",
    ].filter(Boolean);
    eventMeta.textContent = meta.join(" · ") || "异常事件";

    const snapshotUrl = safeRecordingUrl(event.snapshot);
    if (snapshotUrl) {
      if (activeSnapshotUrl !== snapshotUrl) {
        activeSnapshotUrl = snapshotUrl;
        eventSnapshot.hidden = true;
        eventSnapshotHint.textContent = "正在加载抓拍...";
        eventSnapshotHint.hidden = false;
        eventSnapshot.src = snapshotUrl;
      }
      snapshotLink.href = snapshotUrl;
      snapshotLink.hidden = false;
    } else {
      clearSnapshot("该记录没有抓拍图片");
      snapshotLink.hidden = true;
    }

    const clipUrl = safeRecordingUrl(event.clip);
    if (clipUrl && event.clip_ready) {
      clipLink.href = clipUrl;
      clipLink.hidden = false;
      clipStatus.textContent = "";
    } else if (clipUrl) {
      clipLink.hidden = true;
      clipStatus.textContent = "录像处理中";
    } else {
      clipLink.hidden = true;
      clipStatus.textContent = "未单独录像";
    }
  }

  function renderEvents(raw) {
    const normalized = normalizeEvents(raw);
    eventCount.textContent = normalized.total > normalized.items.length
      ? `最近 ${normalized.items.length} / ${normalized.total} 条`
      : `${normalized.items.length} 条`;
    if (!normalized.items.length) {
      eventList = [];
      selectedEventKey = "";
      optionsSignature = "";
      eventSelect.replaceChildren();
      eventsEmpty.hidden = false;
      eventViewer.hidden = true;
      renderSelectedEvent();
      return;
    }

    eventList = normalized.items;
    const labels = eventList.map((event, index) => ({
      key: eventKey(event),
      text: eventLabel(event, index),
    }));
    const signature = labels.map((item) => item.key + "\0" + item.text).join("\n");
    if (signature !== optionsSignature) {
      while (eventSelect.options.length > labels.length) {
        eventSelect.remove(eventSelect.options.length - 1);
      }
      for (let index = 0; index < labels.length; index += 1) {
        let option = eventSelect.options[index];
        if (!option) {
          option = document.createElement("option");
          eventSelect.add(option);
        }
        option.value = labels[index].key;
        option.textContent = labels[index].text;
      }
      optionsSignature = signature;
    }
    if (!eventList.some((event) => eventKey(event) === selectedEventKey)) {
      selectedEventKey = eventKey(eventList[0]);
    }
    eventsEmpty.hidden = true;
    eventViewer.hidden = false;
    renderSelectedEvent();
  }

  function renderOffline() {
    setState("offline", "服务离线");
    sourceText.textContent = "连接中断，正在自动重试";
    offlineBanner.hidden = false;
    offlineBanner.textContent = `${serviceNames[service]}服务离线，页面会保留并在恢复后自动重连。`;
  }

  function renderOnline(data) {
    latestData = data;
    ensureMetrics();
    renderMetrics(data);
    renderEvents(data.events);
    const abnormal = service === "water" ? waterAbnormal(data) : sparkAbnormal(data);
    setState(abnormal ? "abnormal" : "online", abnormal ? "异常" : "正常");
    sourceText.textContent = `${latestEventTime(data)} · 最近异常`;
    offlineBanner.hidden = true;
  }

  async function refresh() {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 2500);
    try {
      const response = await window.fetch(apiBase + "/api/status", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("service offline");
      renderOnline(await response.json());
    } catch (_) {
      renderOffline();
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function activateImage(image, visible) {
    image.style.zIndex = visible ? "2" : "1";
    image.style.opacity = visible ? "1" : "0";
  }

  function swapDoubleBufferedStream() {
    if (document.hidden || !backImage) return;
    backImage.onload = function () {
      backImage.onload = null;
      activateImage(backImage, true);
      activateImage(frontImage, false);
      const previous = frontImage;
      frontImage = backImage;
      backImage = previous;
      window.setTimeout(() => {
        if (previous !== frontImage) previous.removeAttribute("src");
      }, 120);
    };
    backImage.onerror = function () {
      backImage.onerror = null;
      window.setTimeout(swapDoubleBufferedStream, 1000);
    };
    backImage.src = apiBase + "/video_feed?t=" + Date.now();
  }

  eventSelect.addEventListener("change", function () {
    selectedEventKey = eventSelect.value;
    renderSelectedEvent();
  });
  eventSnapshot.addEventListener("load", function () {
    if (activeSnapshotUrl && eventSnapshot.getAttribute("src") === activeSnapshotUrl) {
      eventSnapshotHint.hidden = true;
      eventSnapshot.hidden = false;
    }
  });
  eventSnapshot.addEventListener("error", function () {
    if (activeSnapshotUrl && eventSnapshot.getAttribute("src") === activeSnapshotUrl) {
      eventSnapshot.hidden = true;
      eventSnapshotHint.textContent = "抓拍文件不可用";
      eventSnapshotHint.hidden = false;
    }
  });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) refresh();
  });

  activateImage(frontImage, true);
  activateImage(backImage, false);
  frontImage.src = apiBase + "/video_feed";
  window.setInterval(refresh, 1500);
  window.setInterval(swapDoubleBufferedStream, 60000);
  refresh();
})();
