import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(".");
const prefix = "http://127.0.0.1:";
let nextQueryId = 1;

const sparkState = {
  online: true,
  payload: {
    mode: "MONITORING",
    source_online: true,
    fps: 24.7,
    relay_trip_enabled: true,
    relay_connected: true,
    relay_energized: false,
    metrics: {
      rel_saturation: 0.0123,
      rel_flicker: 0.42,
      color_match_ratio: 0.61,
      color_type: "blue_white",
      candidate_duration_ms: 0,
      falling_bright_pixels: 7,
      candidate: false,
      level: "none",
    },
    thresholds: { rel_saturation: 0.01, flicker: 0.5, color_match_ratio: 0.5 },
    confirm_duration_ms: 200,
    cooldown_sec: 60,
    feishu: { enabled: true, web_monitor_url: "auto" },
    rois: {
      contact_roi: [10, 10, 100, 100],
      falling_roi: [110, 10, 200, 100],
      reference_roi: [210, 10, 300, 100],
    },
    recording_active: false,
    last_recording: "spark-a.mp4",
    events: [
      {
        name: "spark-a",
        time: "2026-12-27 10:00:00",
        level: "CRITICAL",
        color_type: "blue_white",
        timestamp_ms: 1000,
        snapshot: "spark-a.jpg",
        clip: "spark-a.mp4",
        clip_ready: true,
      },
      {
        name: "spark-b",
        time: "2026-12-27 09:50:00",
        level: "WARNING",
        color_type: "red",
        timestamp_ms: 900,
        snapshot: "spark-b.jpg",
        clip: "spark-b.mp4",
        clip_ready: true,
      },
      {
        name: "spark-c",
        time: "2026-12-27 09:40:00",
        level: "WARNING",
        color_type: "blue",
        timestamp_ms: 800,
        snapshot: "spark-c.jpg",
        clip: "",
        clip_ready: false,
      },
    ],
  },
};

const waterState = {
  online: true,
  payload: {
    mode: "MONITORING",
    pipe_count: 2,
    cutoff_sim: false,
    anchor_enabled: true,
    anchor_roi: [20, 20, 100, 100],
    alarm_duration_sec: 2,
    recovery_duration_sec: 2,
    cooldown_sec: 60,
    ema_alpha: 0.75,
    diff_threshold: 12,
    gaussian_blur_size: 5,
    feishu_monitor_mode: "auto",
    feishu_monitor_url: "http://device-host:8090/water",
    pipes: [
      { id: 1, name: "左侧主粗管", x1: 50, y1: 50, x2: 150, y2: 150, w: 100, h: 100, threshold: 4, energy: 5.0, state: 2 },
      { id: 2, name: "中间细管", x1: 180, y1: 50, x2: 280, y2: 150, w: 100, h: 100, threshold: 3.5, energy: 18.0, state: 0 },
    ],
    recording_active: false,
    last_recording: "",
    events: [
      {
        name: "water-a",
        time: "2026-12-27 10:00:05",
        level: "Pipe 1 · 左侧主粗管",
        timestamp_ms: 1005,
        snapshot: "water-a.jpg",
        clip: "water-a.mp4",
        clip_ready: true,
      },
      {
        name: "water-b",
        time: "2026-12-27 09:55:05",
        level: "Pipe 2 · 中间细管",
        timestamp_ms: 955,
        snapshot: "water-b.jpg",
        clip: "water-b.mp4",
        clip_ready: false,
      },
    ],
  },
};

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function listen(server, port = 0) {
  return new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolveListen(server.address().port));
  });
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => error ? reject(error) : resolvePort(port));
    });
  });
}

async function terminate(processHandle, processGroup = false) {
  if (!processHandle) return;
  if (processHandle.exitCode !== null) {
    if (processGroup) {
      try {
        process.kill(-processHandle.pid, "SIGTERM");
      } catch (_) {
        // The process group is already gone.
      }
    }
    return;
  }
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      if (processGroup) {
        try {
          process.kill(-processHandle.pid, "SIGKILL");
        } catch (_) {
          processHandle.kill("SIGKILL");
        }
      } else {
        processHandle.kill("SIGKILL");
      }
    }, 1500);
    processHandle.once("exit", () => {
      clearTimeout(timer);
      resolveExit();
    });
    if (processGroup) {
      try {
        process.kill(-processHandle.pid, "SIGTERM");
      } catch (_) {
        processHandle.kill("SIGTERM");
      }
    } else {
      processHandle.kill("SIGTERM");
    }
  });
}

function createMockUpstream(state) {
  const server = createServer((request, response) => {
    if (!state.online) {
      response.writeHead(503, { "Content-Type": "application/json" });
      response.end('{"status":"error","msg":"mock_offline"}');
      return;
    }
    if (request.url.startsWith("/api/status")) {
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify(state.payload));
      return;
    }
    if (request.url.startsWith("/api/") || request.url.startsWith("/start_") ||
        request.url.startsWith("/enter_") || request.url.startsWith("/set_") ||
        request.url.startsWith("/clear_") || request.url.startsWith("/load_") ||
        request.url.startsWith("/delete_") || request.url.startsWith("/cutoff")) {
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      response.end('{"status":"ok"}');
      return;
    }
    if (request.url === "/video_feed") {
      response.writeHead(204, { "Cache-Control": "no-store" });
      response.end();
      return;
    }
    if (request.url.startsWith("/recordings/")) {
      const gif = Buffer.from(
        "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
        "base64",
      );
      response.writeHead(200, { "Content-Type": "image/gif", "Content-Length": gif.length });
      response.end(gif);
      return;
    }
    response.writeHead(404, { "Content-Type": "text/plain" });
    response.end("not found");
  });
  return server;
}

async function waitForHttp(url, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
  }
  throw lastError || new Error("HTTP endpoint did not become ready");
}

class CdpClient {
  constructor(webSocketUrl) {
    this.webSocketUrl = webSocketUrl;
    this.pending = new Map();
    this.exceptions = [];
  }

  async connect() {
    this.socket = new WebSocket(this.webSocketUrl);
    await new Promise((resolveOpen, reject) => {
      this.socket.addEventListener("open", resolveOpen, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
      } else if (message.method === "Runtime.exceptionThrown") {
        this.exceptions.push(message.params.exceptionDetails.text || "browser exception");
      }
    });
    await this.send("Page.enable");
    await this.send("Runtime.enable");
  }

  send(method, params = {}) {
    const id = nextQueryId++;
    return new Promise((resolveCommand, reject) => {
      this.pending.set(id, { resolve: resolveCommand, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || "evaluation failed");
    }
    return result.result.value;
  }

  async navigate(url) {
    await this.send("Page.navigate", { url });
    await this.waitFor("document.readyState === 'complete'", `page did not load: ${url}`);
  }

  async waitFor(expression, message, timeoutMs = 6000) {
    const deadline = Date.now() + timeoutMs;
    let lastValue;
    while (Date.now() < deadline) {
      try {
        lastValue = await this.evaluate(expression);
        if (lastValue) return;
      } catch (error) {
        lastValue = error.message;
        // Navigation can briefly invalidate the execution context.
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    }
    let snapshot = "";
    try {
      snapshot = await this.evaluate(`(() => ({
        state: document.body && document.body.innerText.slice(0, 600),
        cards: [...document.querySelectorAll('[data-service-card]')].map((card) => ({
          service: card.dataset.serviceCard,
          className: card.className,
          state: card.dataset.state || "",
        })),
      }))()`);
    } catch (_) {
      // Keep the original condition failure if the page is unavailable.
    }
    throw new Error(
      `${message}; last=${JSON.stringify(lastValue)}; snapshot=${JSON.stringify(snapshot)}; ` +
      `exceptions=${JSON.stringify(this.exceptions)}`
    );
  }

  async click(selector) {
    const box = await this.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    assert(box, `missing clickable element ${selector}`);
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1,
    });
  }

  close() {
    this.socket.close();
  }
}

async function main() {
  const sparkServer = createMockUpstream(sparkState);
  const waterServer = createMockUpstream(waterState);
  const sparkPort = await listen(sparkServer);
  const waterPort = await listen(waterServer);
  const gatewayPort = await freePort();
  const debugPort = await freePort();
  const profile = await mkdtemp(join(tmpdir(), "sentinel-chromium-"));
  const gatewayLog = [];

  const gateway = spawn(
    "python3",
    [
      "sentinel_gateway.py",
      "--host", "127.0.0.1",
      "--port", String(gatewayPort),
      "--spark-upstream", `127.0.0.1:${sparkPort}`,
      "--water-upstream", `127.0.0.1:${waterPort}`,
    ],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
  );
  gateway.stdout.on("data", (chunk) => gatewayLog.push(String(chunk)));
  gateway.stderr.on("data", (chunk) => gatewayLog.push(String(chunk)));

  let chromium;
  let client;
  try {
    await waitForHttp(`${prefix}${gatewayPort}/healthz`);
    chromium = spawn(
      "chromium",
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${profile}`,
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"], detached: true },
    );
    await waitForHttp(`${prefix}${debugPort}/json/version`);
    const targets = await fetch(`${prefix}${debugPort}/json/list`).then((response) => response.json());
    const pageTarget = targets.find((target) => target.type === "page");
    assert(pageTarget, "Chromium did not create a page target");
    client = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await client.connect();

    await client.navigate(`${prefix}${gatewayPort}/`);
    await client.waitFor(
      `document.querySelector('[data-service-card="spark"]').classList.contains('online') &&
       document.querySelector('[data-service-card="water"]').classList.contains('abnormal')`,
      "overview did not show spark normal and water abnormal",
    );
    const overview = await client.evaluate(`(() => {
      const spark = document.querySelector('[data-service-card="spark"]');
      const water = document.querySelector('[data-service-card="water"]');
      return {
        sparkState: spark.querySelector('.state').textContent,
        waterState: water.querySelector('.state').textContent,
        sparkLatest: spark.querySelector('[data-latest-event]').textContent,
        waterLatest: water.querySelector('[data-latest-event]').textContent,
        sparkTarget: spark.target,
        waterTarget: water.target,
        sparkHref: spark.getAttribute('href'),
        waterHref: water.getAttribute('href'),
      };
    })()`);
    assert(overview.sparkState === "正常", "overview spark status label is wrong");
    assert(overview.waterState === "异常", "overview water status label is wrong");
    assert(overview.sparkLatest.includes("10:00:00"), "overview latest spark event is missing");
    assert(overview.waterLatest.includes("10:00:05"), "overview latest water event is missing");
    assert(overview.sparkTarget === "_blank" && overview.waterTarget === "_blank", "overview cards must open in new tabs");
    assert(overview.sparkHref === "/spark" && overview.waterHref === "/water", "overview fixed routes are wrong");

    const beforeTargets = await fetch(`${prefix}${debugPort}/json/list`).then((response) => response.json());
    const beforeSparkTargets = beforeTargets.filter((target) => target.type === "page" && target.url.endsWith("/spark")).length;
    await client.click('[data-service-card="spark"]');
    const popupDeadline = Date.now() + 4000;
    let openedSpark = false;
    while (Date.now() < popupDeadline) {
      const currentTargets = await fetch(`${prefix}${debugPort}/json/list`).then((response) => response.json());
      const sparkTargets = currentTargets.filter((target) => target.type === "page" && target.url.endsWith("/spark")).length;
      if (sparkTargets > beforeSparkTargets) {
        openedSpark = true;
        break;
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    }
    assert(openedSpark, "clicking the overview card did not open a new browser tab");
    await client.send("Page.bringToFront");

    waterState.online = false;
    await client.waitFor(
      `document.querySelector('[data-service-card="water"]').classList.contains('offline')`,
      "overview water card did not become offline",
    );
    const offlineOverview = await client.evaluate(`(() => {
      const spark = document.querySelector('[data-service-card="spark"]');
      const water = document.querySelector('[data-service-card="water"]');
      return {
        sparkOffline: spark.classList.contains('offline'),
        waterLabel: water.querySelector('.state').textContent,
        waterLatest: water.querySelector('[data-latest-event]').textContent,
      };
    })()`);
    assert(!offlineOverview.sparkOffline, "water outage incorrectly marked spark offline");
    assert(offlineOverview.waterLabel === "离线", "overview water offline label is wrong");
    assert(offlineOverview.waterLatest.includes("离线"), "overview water offline text is missing");

    waterState.online = true;
    await client.navigate(`${prefix}${gatewayPort}/water`);
    await client.waitFor(
      `document.querySelectorAll('#eventSelect option').length === 2 &&
       document.getElementById('serviceState').classList.contains('abnormal')`,
      "water monitor page did not render initial events and abnormal state",
    );
    const imgCountBefore = await client.evaluate(`document.querySelectorAll('img').length`);
    const waterMonitor = await client.evaluate(`(() => ({
      layout: !!document.querySelector('.layout'),
      videoLayers: document.querySelectorAll('.video-stage .stream-layer').length,
      metricCount: document.querySelectorAll('#metrics .metric').length,
      panelCount: document.querySelectorAll('.sidebar .panel').length,
      snapshotNodes: document.querySelectorAll('#eventSnapshot').length,
      selectedIndex: document.getElementById('eventSelect').selectedIndex,
      adminLinks: document.querySelectorAll('a[href*="/admin"]').length,
      adminText: /(保存参数|绑定接触区|模拟断流|标定锚点|清空区域)/.test(document.body.innerText),
    }))()`);
    assert(waterMonitor.layout, "water monitor is missing the unified layout");
    assert(waterMonitor.videoLayers === 2, "water monitor is not double buffered");
    assert(waterMonitor.metricCount === 8, "water monitor metric count is wrong");
    assert(waterMonitor.panelCount === 2, "water monitor sidebar layout is inconsistent");
    assert(waterMonitor.snapshotNodes === 1, "water monitor has more than one event preview image");
    assert(waterMonitor.selectedIndex === 0, "water monitor did not select the newest event");
    assert(waterMonitor.adminLinks === 0 && !waterMonitor.adminText, "water monitor exposes admin controls");

    waterState.payload.events = Array.from({ length: 8 }, (_, index) => ({
      name: `water-${index}`,
      time: `2026-12-27 10:0${7 - index}:05`,
      level: `Pipe ${(index % 2) + 1} · 测试管口`,
      timestamp_ms: 2000 - index,
      snapshot: `water-${index}.jpg`,
      clip: `water-${index}.mp4`,
      clip_ready: index % 2 === 0,
    }));
    await client.waitFor(
      `document.querySelectorAll('#eventSelect option').length === 8`,
      "water event selector did not refresh",
    );
    const afterGrowth = await client.evaluate(`(() => ({
      imgNodes: document.querySelectorAll('img').length,
      snapshotNodes: document.querySelectorAll('#eventSnapshot').length,
      previewImages: document.querySelectorAll('.event-preview img').length,
      selectedIndex: document.getElementById('eventSelect').selectedIndex,
      selectedValue: document.getElementById('eventSelect').value,
    }))()`);
    assert(afterGrowth.imgNodes === imgCountBefore, "event updates increased DOM image node count");
    assert(afterGrowth.snapshotNodes === 1 && afterGrowth.previewImages === 1, "event preview is not a single reused image");
    assert(afterGrowth.selectedIndex === 0 && afterGrowth.selectedValue === "water-0", "event selector did not keep one selected event");

    await client.navigate(`${prefix}${gatewayPort}/spark`);
    await client.waitFor(
      `document.querySelectorAll('#eventSelect option').length === 3 &&
       document.getElementById('serviceState').classList.contains('online')`,
      "spark monitor page did not render events",
    );
    const sparkMonitor = await client.evaluate(`(() => ({
      videoLayers: document.querySelectorAll('.video-stage .stream-layer').length,
      metricCount: document.querySelectorAll('#metrics .metric').length,
      panelCount: document.querySelectorAll('.sidebar .panel').length,
      eventSelectCount: document.querySelectorAll('#eventSelect').length,
      snapshotNodes: document.querySelectorAll('#eventSnapshot').length,
      adminLinks: document.querySelectorAll('a[href*="/admin"]').length,
      adminText: /(保存参数|绑定接触区|模拟断流|标定锚点|清空区域)/.test(document.body.innerText),
      metrics: document.querySelectorAll('#metrics .metric').length,
    }))()`);
    assert(sparkMonitor.videoLayers === 2, "spark monitor is not double buffered");
    assert(sparkMonitor.metricCount === 8, "spark monitor metric count is wrong");
    assert(sparkMonitor.panelCount === 2, "spark monitor sidebar layout is inconsistent");
    assert(sparkMonitor.eventSelectCount === 1 && sparkMonitor.snapshotNodes === 1, "spark event viewer is inconsistent");
    assert(sparkMonitor.adminLinks === 0 && !sparkMonitor.adminText, "spark monitor exposes admin controls");

    waterState.online = false;
    await client.navigate(`${prefix}${gatewayPort}/water`);
    await client.waitFor(
      `document.getElementById('serviceState').classList.contains('offline') &&
       !document.getElementById('offlineBanner').hidden`,
      "water monitor does not show offline state",
    );
    const waterOffline = await client.evaluate(`({
      stateText: document.getElementById('connectionState').textContent,
      banner: document.getElementById('offlineBanner').textContent,
      bodyLength: document.body.innerText.length
    })`);
    assert(waterOffline.stateText === "服务离线", "water monitor offline pill is wrong");
    assert(waterOffline.banner.includes("服务离线"), "water monitor offline banner is missing");
    assert(waterOffline.bodyLength > 50, "water monitor became blank while offline");

    waterState.online = true;
    await client.navigate(`${prefix}${gatewayPort}/admin/spark`);
    await client.waitFor(
      `document.getElementById('headerStatus').textContent !== '正在读取状态'`,
      "spark admin page did not initialize",
    );
    const sparkAdmin = await client.evaluate(`(() => {
      const ids = [
        'bindContact','bindFalling','bindReference','clearRois','loadHistory',
        'enterCalibration','startMonitoring','thresholdSaturation','thresholdFlicker',
        'thresholdColor','confirmDuration','cooldownSeconds','saveParams',
        'relayEnabled','saveRelay','resetRelay','feishuUrl','saveFeishu','testFeishu'
      ];
      return ids.filter((id) => !document.getElementById(id));
    })()`);
    assert(sparkAdmin.length === 0, `spark admin controls missing: ${sparkAdmin.join(", ")}`);

    await client.navigate(`${prefix}${gatewayPort}/admin/water`);
    await client.waitFor(
      `document.getElementById('headerStatus').textContent !== '正在读取状态'`,
      "water admin page did not initialize",
    );
    const waterAdmin = await client.evaluate(`(() => {
      const ids = [
        'setAnchor','clearAnchor','clearPipes','loadHistory','enterCalibration',
        'startMonitoring','cutoff','alarmDuration','recoveryDuration','cooldown',
        'saveBusiness','emaAlpha','diffThreshold','blurSize','saveVision',
        'feishuAuto','feishuCustom','feishuUrl','saveFeishu'
      ];
      return {
        missingIds: ids.filter((id) => !document.getElementById(id)),
        bindButtons: document.querySelectorAll('.bind-pipe').length,
        pipeRows: document.querySelectorAll('#pipeList .pipe-row').length,
      };
    })()`);
    assert(waterAdmin.missingIds.length === 0, `water admin controls missing: ${waterAdmin.missingIds.join(", ")}`);
    assert(waterAdmin.bindButtons === 6, "water admin does not expose all six pipe bindings");
    assert(waterAdmin.pipeRows === 2, "water admin does not render per-pipe threshold controls");

    assert(client.exceptions.length === 0, `browser exceptions: ${client.exceptions.join("; ")}`);
    console.log("browser verification: PASS");
  } catch (error) {
    if (gatewayLog.length) console.error(gatewayLog.join(""));
    throw error;
  } finally {
    if (client) client.close();
    await terminate(chromium, true);
    await terminate(gateway);
    sparkServer.close();
    waterServer.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

main().catch((error) => {
  console.error(error.stack || error.message || String(error));
  process.exitCode = 1;
});
