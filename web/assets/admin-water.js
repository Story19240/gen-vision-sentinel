(function () {
  "use strict";

  const path = window.location.pathname;
  const apiBase =
    path === "/water" ||
    path.startsWith("/water/") ||
    path === "/admin/water" ||
    path.startsWith("/admin/water/")
      ? "/water"
      : "";
  const pipeDefinitions = {
    1: ["左侧主粗管(大流量)", 4.0],
    2: ["中间细黄管(直流水)", 3.5],
    3: ["中偏右银管(散流水)", 3.5],
    4: ["右侧弯管口(直流水)", 3.5],
    5: ["最右顺壁管(贴壁细流)", 2.5],
    6: ["备用预留管", 3.0],
  };
  const pipeColors = ["#ffcc00", "#00ff80", "#00c8ff", "#ff66ff", "#64b4ff", "#ff9933"];
  const canvas = document.getElementById("overlay");
  const context = canvas.getContext("2d");
  const video = document.getElementById("liveVideo");
  let state = { pipes: [], anchor_enabled: false, anchor_roi: [0, 0, 0, 0] };
  let currentBox = null;
  let startPoint = null;
  let drawing = false;
  let toastTimer = null;
  let feishuEdited = false;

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
    canvas.width = Math.max(1, Math.round(bounds.width) || 960);
    canvas.height = Math.max(1, Math.round(bounds.height) || 540);
    redraw();
  }

  function redraw() {
    context.clearRect(0, 0, canvas.width, canvas.height);
    const scaleX = canvas.width / (video.naturalWidth || 1920);
    const scaleY = canvas.height / (video.naturalHeight || 1080);
    if (state.anchor_enabled && Array.isArray(state.anchor_roi)) {
      const [x1, y1, x2, y2] = state.anchor_roi;
      context.strokeStyle = "#a371f7";
      context.lineWidth = 2;
      context.setLineDash([6, 4]);
      context.strokeRect(x1 * scaleX, y1 * scaleY, (x2 - x1) * scaleX, (y2 - y1) * scaleY);
      context.setLineDash([]);
    }
    for (const pipe of state.pipes || []) {
      const color = pipe.state === 2 ? "#f85149" : (pipe.state === 1 ? "#d29922" : pipeColors[(pipe.id - 1) % pipeColors.length]);
      context.strokeStyle = color;
      context.lineWidth = 2;
      context.strokeRect(pipe.x1 * scaleX, pipe.y1 * scaleY, pipe.w * scaleX, pipe.h * scaleY);
      context.fillStyle = color;
      context.fillText(
        `P${pipe.id} E:${Number(pipe.energy || 0).toFixed(1)}`,
        pipe.x1 * scaleX + 3,
        Math.max(14, pipe.y1 * scaleY - 4)
      );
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
    if (box.x2 - box.x1 < 10 || box.y2 - box.y1 < 10) {
      toast("选框尺寸无效", true);
      return null;
    }
    return box;
  }

  function bindPipe(id) {
    const box = selectedBox();
    if (!box) return;
    api("/set_pipe", {
      id,
      name: pipeDefinitions[id][0],
      ...box,
      th: pipeDefinitions[id][1],
      rc: id + 2,
    }).then(() => {
      currentBox = null;
      toast(`Pipe ${id} 已绑定`);
      refresh();
    }).catch((error) => toast(error.message, true));
  }

  function setAnchor() {
    const box = selectedBox();
    if (!box) return;
    api("/set_anchor", box)
      .then(() => { currentBox = null; toast("抗抖锚点已设置"); refresh(); })
      .catch((error) => toast(error.message, true));
  }

  function updateThreshold(id, input) {
    const value = Number(input.value);
    if (!Number.isFinite(value) || value <= 0) {
      toast("阈值无效", true);
      refresh();
      return;
    }
    api("/api/set_threshold", { id, th: value })
      .then(() => { toast(`Pipe ${id} 阈值已更新`); refresh(); })
      .catch((error) => toast(error.message, true));
  }

  function renderPipeList() {
    const root = document.getElementById("pipeList");
    root.replaceChildren();
    if (!state.pipes.length) {
      const empty = document.createElement("span");
      empty.className = "muted";
      empty.textContent = "暂无管口";
      root.append(empty);
      return;
    }
    for (const pipe of state.pipes) {
      const row = document.createElement("div");
      row.className = "pipe-row";
      const label = document.createElement("span");
      label.textContent = `P${pipe.id} · ${pipe.name} · ${pipe.w}×${pipe.h}`;
      const controls = document.createElement("span");
      controls.className = "inline";
      const threshold = document.createElement("input");
      threshold.type = "number";
      threshold.min = "0.1";
      threshold.step = "0.1";
      threshold.value = pipe.threshold;
      threshold.setAttribute("aria-label", `Pipe ${pipe.id} 阈值`);
      threshold.addEventListener("change", () => updateThreshold(pipe.id, threshold));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "action danger";
      remove.textContent = "删除";
      remove.addEventListener("click", () => {
        if (!window.confirm(`确认删除 Pipe ${pipe.id}？`)) return;
        api("/delete_pipe", { id: pipe.id })
          .then(() => { toast(`Pipe ${pipe.id} 已删除`); refresh(); })
          .catch((error) => toast(error.message, true));
      });
      controls.append(threshold, remove);
      row.append(label, controls);
      root.append(row);
    }
  }

  function render(data) {
    state = data;
    document.getElementById("headerStatus").textContent =
      data.mode === "MONITORING" ? "正式监控" : "标定模式";
    document.getElementById("statusSummary").textContent =
      `模式 ${data.mode || "-"} · ${Number(data.pipe_count || 0)} 路管口`;
    const events = Array.isArray(data.events) ? data.events : [];
    document.getElementById("eventSummary").textContent =
      `异常事件 ${events.length} 条${events.length && events[0].time ? " · 最近 " + events[0].time : ""}`;
    document.getElementById("anchorStatus").textContent =
      data.anchor_enabled ? `锚点 [${data.anchor_roi.join(",")}]` : "未启用（纯静态）";
    document.getElementById("cutoffState").textContent =
      data.cutoff_sim ? "2号管模拟断流中" : "模拟断流未启用";
    setIdleValue("alarmDuration", data.alarm_duration_sec ?? 2);
    setIdleValue("recoveryDuration", data.recovery_duration_sec ?? 2);
    setIdleValue("cooldown", data.cooldown_sec ?? 60);
    setIdleValue("emaAlpha", data.ema_alpha ?? 0.75);
    setIdleValue("diffThreshold", data.diff_threshold ?? 12);
    setIdleValue("blurSize", data.gaussian_blur_size ?? 5);
    document.getElementById("feishuEffective").textContent =
      `当前生效：${data.feishu_monitor_url || "-"}`;
    if (!feishuEdited) {
      const custom = data.feishu_monitor_mode === "custom";
      document.getElementById("feishuAuto").checked = !custom;
      document.getElementById("feishuCustom").checked = custom;
      if (custom && data.feishu_monitor_url) {
        document.getElementById("feishuUrl").value = data.feishu_monitor_url;
      }
    }
    renderPipeList();
    redraw();
  }

  function refresh() {
    api("/api/status").then(render).catch((error) => {
      document.getElementById("headerStatus").textContent = "服务离线";
      toast(error.message, true);
    });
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
    const scaleX = (video.naturalWidth || 1920) / canvas.width;
    const scaleY = (video.naturalHeight || 1080) / canvas.height;
    document.getElementById("selectionStatus").textContent =
      `已选择 ${Math.round((currentBox.x2 - currentBox.x1) * scaleX)} × ` +
      `${Math.round((currentBox.y2 - currentBox.y1) * scaleY)} px`;
    redraw();
  });
  canvas.addEventListener("pointerup", function (event) {
    drawing = false;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointercancel", function () {
    drawing = false;
  });

  document.querySelectorAll(".bind-pipe").forEach((button) => {
    button.addEventListener("click", () => bindPipe(Number(button.dataset.pipeId)));
  });
  document.getElementById("setAnchor").addEventListener("click", setAnchor);
  document.getElementById("clearAnchor").addEventListener("click", function () {
    api("/clear_anchor").then(() => { toast("锚点已清空"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("clearPipes").addEventListener("click", function () {
    if (!window.confirm("确认清空所有管口？")) return;
    api("/clear_pipes").then(() => { toast("管口已清空"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("loadHistory").addEventListener("click", function () {
    api("/load_history").then(() => { toast("历史配置已载入"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("enterCalibration").addEventListener("click", function () {
    if (!window.confirm("进入标定模式并暂停报警？")) return;
    api("/enter_calibrate").then(() => { toast("已进入标定模式"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("startMonitoring").addEventListener("click", function () {
    api("/start_monitoring").then(() => { toast("已开始正式监控"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("cutoff").addEventListener("click", function () {
    api("/cutoff").then(() => { toast("2号管模拟断流状态已切换"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("saveBusiness").addEventListener("click", function () {
    api("/api/update_params", {
      alarm_dur: document.getElementById("alarmDuration").value,
      rec_dur: document.getElementById("recoveryDuration").value,
      cooldown: document.getElementById("cooldown").value,
    }).then(() => { toast("业务参数已保存"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.getElementById("saveVision").addEventListener("click", function () {
    api("/api/update_params", {
      ema_alpha: document.getElementById("emaAlpha").value,
      diff_th: document.getElementById("diffThreshold").value,
      blur_sz: document.getElementById("blurSize").value,
    }).then(() => { toast("视觉参数已保存"); refresh(); }).catch((error) => toast(error.message, true));
  });
  document.querySelectorAll('input[name="feishuMode"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      feishuEdited = true;
      if (document.getElementById("feishuCustom").checked && !document.getElementById("feishuUrl").value) {
        document.getElementById("feishuUrl").value = state.feishu_monitor_url || "";
      }
    });
  });
  document.getElementById("feishuUrl").addEventListener("input", () => {
    feishuEdited = true;
  });
  document.getElementById("saveFeishu").addEventListener("click", function () {
    const automatic = document.getElementById("feishuAuto").checked;
    const target = automatic ? "auto" : document.getElementById("feishuUrl").value.trim();
    if (!target) {
      toast("请输入自定义监测页链接", true);
      return;
    }
    api("/api/set_feishu_url", { url: target })
      .then(() => { feishuEdited = false; toast("飞书链接已保存"); refresh(); })
      .catch((error) => toast(error.message, true));
  });

  window.addEventListener("resize", resizeCanvas);
  window.addEventListener("keydown", function (event) {
    if (document.activeElement && ["INPUT", "SELECT"].includes(document.activeElement.tagName)) return;
    if (event.key >= "1" && event.key <= "6") bindPipe(Number(event.key));
    if (event.key.toLowerCase() === "a") setAnchor();
  });
  video.addEventListener("load", resizeCanvas);
  video.src = apiBase + "/video_feed";
  resizeCanvas();
  window.setInterval(refresh, 1200);
  refresh();
})();
