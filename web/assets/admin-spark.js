(function () {
  "use strict";

  const path = window.location.pathname;
  const apiBase =
    path === "/spark" ||
    path.startsWith("/spark/") ||
    path === "/admin/spark" ||
    path.startsWith("/admin/spark/")
      ? "/spark"
      : "";
  const canvas = document.getElementById("overlay");
  const context = canvas.getContext("2d");
  const video = document.getElementById("liveVideo");
  const roiColors = {
    contact_roi: "#f04e46",
    falling_roi: "#f0a52e",
    reference_roi: "#4a9df5",
  };
  let state = { rois: {}, mode: "CALIBRATING", events: [] };
  let drawing = false;
  let startPoint = null;
  let currentBox = null;
  let toastTimer = null;

  function api(pathname, parameters) {
    const query = parameters ? "?" + new URLSearchParams(parameters).toString() : "";
    return window.fetch(apiBase + pathname + query, { cache: "no-store" }).then(async (response) => {
      if (!response.ok) throw new Error("服务离线");
      const data = await response.json();
      if (data.status === "error") throw new Error(data.msg || "操作失败");
      return data;
    });
  }

  function toast(message, error) {
    const element = document.getElementById("toast");
    element.textContent = message;
    element.className = "toast" + (error ? " error" : "");
    element.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      element.hidden = true;
    }, 3000);
  }

  function setIdleValue(id, value) {
    const element = document.getElementById(id);
    if (document.activeElement !== element) element.value = value;
  }

  function resizeCanvas() {
    const bounds = video.getBoundingClientRect();
    const width = Math.round(bounds.width);
    const height = Math.round(bounds.height);
    if (width > 0 && height > 0) {
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    } else {
      canvas.width = 960;
      canvas.height = 540;
    }
    redraw();
  }

  function redraw() {
    context.clearRect(0, 0, canvas.width, canvas.height);
    for (const [name, color] of Object.entries(roiColors)) {
      const box = (state.rois || {})[name];
      if (!box || box.length !== 4 || box[2] <= box[0] || box[3] <= box[1]) continue;
      const scaleX = canvas.width / (video.naturalWidth || 1920);
      const scaleY = canvas.height / (video.naturalHeight || 1080);
      context.strokeStyle = color;
      context.lineWidth = 2;
      context.strokeRect(box[0] * scaleX, box[1] * scaleY, (box[2] - box[0]) * scaleX, (box[3] - box[1]) * scaleY);
      context.fillStyle = color;
      context.fillText(name, box[0] * scaleX + 3, Math.max(14, box[1] * scaleY - 4));
    }
    if (currentBox) {
      context.strokeStyle = "#62e6c5";
      context.setLineDash([5, 4]);
      context.strokeRect(
        currentBox.x1,
        currentBox.y1,
        currentBox.x2 - currentBox.x1,
        currentBox.y2 - currentBox.y1
      );
      context.setLineDash([]);
    }
  }

  function pointerPoint(event) {
    const bounds = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - bounds.left) * canvas.width / bounds.width,
      y: (event.clientY - bounds.top) * canvas.height / bounds.height,
    };
  }

  function selectedBox() {
    if (!currentBox) {
      toast("请先在画面上拖拽选择区域", true);
      return null;
    }
    const scaleX = (video.naturalWidth || 1920) / canvas.width;
    const scaleY = (video.naturalHeight || 1080) / canvas.height;
    const box = {
      x1: Math.round(currentBox.x1 * scaleX),
      y1: Math.round(currentBox.y1 * scaleY),
      x2: Math.round(currentBox.x2 * scaleX),
      y2: Math.round(currentBox.y2 * scaleY),
    };
    if (box.x2 - box.x1 < 8 || box.y2 - box.y1 < 8) {
      toast("区域尺寸无效", true);
      return null;
    }
    return box;
  }

  function bindRoi(name) {
    const box = selectedBox();
    if (!box) return;
    api("/api/set_roi", { name, ...box })
      .then(() => {
        currentBox = null;
        document.getElementById("selectionStatus").textContent = "未选择区域";
        toast("区域已保存");
        refresh();
      })
      .catch((error) => toast(error.message, true));
  }

  canvas.addEventListener("pointerdown", function (event) {
    if (state.mode === "MONITORING" || event.button !== 0) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    startPoint = pointerPoint(event);
    drawing = true;
    currentBox = null;
  });
  canvas.addEventListener("pointermove", function (event) {
    if (!drawing || !startPoint) return;
    const point = pointerPoint(event);
    currentBox = {
      x1: Math.min(startPoint.x, point.x),
      y1: Math.min(startPoint.y, point.y),
      x2: Math.max(startPoint.x, point.x),
      y2: Math.max(startPoint.y, point.y),
    };
    const box = selectedBoxPreview();
    document.getElementById("selectionStatus").textContent =
      box ? `已选择 [${box.x1}, ${box.y1}] 至 [${box.x2}, ${box.y2}]` : "拖动选择区域";
    redraw();
  });
  canvas.addEventListener("pointerup", function (event) {
    drawing = false;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointercancel", function () {
    drawing = false;
  });

  function selectedBoxPreview() {
    if (!currentBox) return null;
    const scaleX = (video.naturalWidth || 1920) / canvas.width;
    const scaleY = (video.naturalHeight || 1080) / canvas.height;
    return {
      x1: Math.round(currentBox.x1 * scaleX),
      y1: Math.round(currentBox.y1 * scaleY),
      x2: Math.round(currentBox.x2 * scaleX),
      y2: Math.round(currentBox.y2 * scaleY),
    };
  }

  function render(data) {
    state = data;
    document.getElementById("headerStatus").textContent =
      data.mode === "MONITORING" ? "正式监控" : "标定模式";
    document.getElementById("statusSummary").textContent =
      `模式 ${data.mode || "-"} · 视频 ${data.source_online ? "在线" : "离线"} · ${Number(data.fps || 0).toFixed(1)} FPS`;
    const events = Array.isArray(data.events) ? data.events : [];
    document.getElementById("eventSummary").textContent =
      `异常事件 ${events.length} 条${events.length && events[0].time ? " · 最近 " + events[0].time : ""}`;
    document.getElementById("roiStatus").textContent =
      Object.entries(data.rois || {})
        .map(([name, box]) => `${name}: ${box.join(",")}`)
        .join(" · ") || "尚未标定";
    document.getElementById("relayState").textContent =
      !data.relay_trip_enabled
        ? "联动未启用"
        : (data.relay_energized ? "Y1 已通电，等待人工复位" : "Y1 已连接，等待异常事件");
    const relay = document.getElementById("relayEnabled");
    if (document.activeElement !== relay) relay.checked = Boolean(data.relay_trip_enabled);
    setIdleValue("thresholdSaturation", (data.thresholds || {}).rel_saturation ?? 0.01);
    setIdleValue("thresholdFlicker", (data.thresholds || {}).flicker ?? 0.5);
    setIdleValue("thresholdColor", (data.thresholds || {}).color_match_ratio ?? 0.5);
    setIdleValue("confirmDuration", data.confirm_duration_ms ?? 200);
    setIdleValue("cooldownSeconds", data.cooldown_sec ?? 60);
    setIdleValue("feishuUrl", (data.feishu || {}).web_monitor_url || "auto");
    document.getElementById("feishuState").textContent =
      data.feishu && data.feishu.enabled ? "已配置" : "未启用";
    redraw();
  }

  function refresh() {
    api("/api/status").then(render).catch((error) => {
      document.getElementById("headerStatus").textContent = "服务离线";
      toast(error.message, true);
    });
  }

  document.getElementById("bindContact").addEventListener("click", () => bindRoi("contact_roi"));
  document.getElementById("bindFalling").addEventListener("click", () => bindRoi("falling_roi"));
  document.getElementById("bindReference").addEventListener("click", () => bindRoi("reference_roi"));
  document.getElementById("clearRois").addEventListener("click", function () {
    if (!window.confirm("确认清空三类标定区域？")) return;
    api("/api/clear_rois").then(() => { toast("标定区域已清空"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("loadHistory").addEventListener("click", function () {
    api("/api/load_history").then(() => { toast("配置已载入"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("enterCalibration").addEventListener("click", function () {
    if (!window.confirm("进入标定模式并暂停事件检测？")) return;
    api("/api/enter_calibrate").then(() => { toast("已进入标定模式"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("startMonitoring").addEventListener("click", function () {
    api("/api/start_monitoring").then(() => { toast("已开始正式监控"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("saveParams").addEventListener("click", function () {
    api("/api/update_params", {
      rel_saturation: document.getElementById("thresholdSaturation").value,
      flicker: document.getElementById("thresholdFlicker").value,
      color_match_ratio: document.getElementById("thresholdColor").value,
      confirm_duration_ms: document.getElementById("confirmDuration").value,
      cooldown_sec: document.getElementById("cooldownSeconds").value,
    }).then(() => { toast("算法参数已保存"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("saveRelay").addEventListener("click", function () {
    const enabled = document.getElementById("relayEnabled").checked;
    api("/api/update_relay", { enabled: enabled ? "1" : "0" })
      .then(() => { toast(enabled ? "Y1 异常联动已启用" : "Y1 联动已禁用"); refresh(); })
      .catch((error) => toast(error.message, true));
  });
  document.getElementById("resetRelay").addEventListener("click", function () {
    if (!window.confirm("确认将 Y1 断电复位？")) return;
    api("/api/relay_reset").then(() => { toast("Y1 断电指令已下发"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("saveFeishu").addEventListener("click", function () {
    api("/api/set_feishu_url", {
      url: document.getElementById("feishuUrl").value || "auto",
    }).then(() => { toast("飞书链接已保存"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("testFeishu").addEventListener("click", function () {
    api("/api/feishu_test").then(() => toast("测试卡片已提交")).catch((error) => toast(error.message, true));
  });
  window.addEventListener("resize", resizeCanvas);
  video.addEventListener("load", resizeCanvas);
  video.src = apiBase + "/video_feed";
  window.setInterval(refresh, 1200);
  resizeCanvas();
  refresh();
})();
