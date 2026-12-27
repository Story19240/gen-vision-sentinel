# 火花 / 水流统一界面完成报告

完成日期：2026-12-27

## 结果摘要

已完成统一入口、客户总览、两端同构只读监测页、独立 admin 页、水流异常抓拍与前后录像、事件锁存和全仓相对路径改造。底层仍由两个独立进程运行：火花后端使用 `8081`，水流后端使用 `8080`；新增的独立页面网关默认使用 `8090`，负责客户页面、管理页面、接口和录播流转发。

选用独立网关而不是让任一端后端页面兼任总览，原因是：总览和两个只读页拥有同一来源，不需要跨端 CORS；任一后端故障时网关仍能提供页面并把对应卡片显示为离线；客户固定地址不依赖后端当前由哪个页面文件提供；MJPEG 与录播文件也可以通过同一组相对网页面路径访问。网关只依赖 Python 标准库，没有增加第三方运行依赖。

## 地址与端口

| 用途 | 地址 | 进程 |
| :--- | :--- | :--- |
| 客户总览 | `http://<设备地址>:8090/` | 统一页面网关 |
| 火花只读监测 | `http://<设备地址>:8090/spark` | 统一页面网关 -> 火花 `8081` |
| 水流只读监测 | `http://<设备地址>:8090/water` | 统一页面网关 -> 水流 `8080` |
| 火花管理页 | `http://<设备地址>:8090/admin/spark` | 统一页面网关 -> 火花 `8081` |
| 水流管理页 | `http://<设备地址>:8090/admin/water` | 统一页面网关 -> 水流 `8080` |
| 火花内部接口/视频 | `8081` | `spark_monitor_server` |
| 水流内部接口/视频 | `8080` | `water_flow_analyzer` |

总览卡片的两个固定链接都使用新标签页打开（`target="_blank"`）。总览与监测页没有任何 admin 链接或配置控件；admin 页没有口令。

## 入口与进程管理

- 新增仓库根入口 `run_sentinel.sh`，从脚本自身位置推导仓库根，不依赖调用者所在目录。
- 入口分别启动火花、水流和网关，日志写入 `logs/spark.log`、`logs/water.log`、`logs/gateway.log`。
- 入口每秒检查三个子进程；哪个退出就只重启哪个，不重启另一个监测进程。
- 收到 `INT`、`TERM` 或 `HUP` 时向三个子进程发送终止信号并等待退出；普通 `EXIT` 也会清理。
- 修复 `water/src/test/run_analyzer.sh`：从脚本位置推导仓库根，在根目录编译并运行后端，并改为 `exec` 传递退出信号和命令行参数。
- 两个后端也支持被各自脚本独立启动用于调试，但客户入口统一使用 `8090`。

## 页面拆分与统一形态

- 客户监测页使用同一份 `web/assets/sentinel.css` 和 `web/assets/monitor.js`，页面主体、双缓冲视频区、8 项指标网格、单一事件预览节点和侧栏结构一致，只由 `data-service` 决定指标内容。
- 火花指标包含模式、视频源、FPS、相对饱和率、相对闪烁、颜色匹配、候选持续和录像状态。
- 水流指标包含模式、管口数、断流数、低流量数、最低/平均动能、确认与恢复时长和视觉参数。
- 两端事件区共同使用一个 `select` 和一个预览 `img`。切换或新增事件只更新当前节点，不创建事件图片列表。
- 总览同时轮询两个网关路径，按当前信号或管口状态显示正常绿、异常红；连接失败显示离线灰并继续重试。
- 监测页在后端不可达时保留页面，显示“服务离线”和重试提示，不弹出错误框，也不会白屏。
- 火花原有配置、标定、参数、继电器和飞书控件全部移到 `spark/src/admin_studio.html`；水流管口 1–6、锚点、阈值、业务/视觉参数、飞书和模拟断流全部移到 `water/src/test/admin_studio.html`。接口路径与参数语义未改变。

## 水流异常事件与录像

- 沿用现有断流判定和锁存点：只有管口已确诊报警且尚未锁存时才创建事件；持续异常帧不会重复创建。
- 只有达到现有恢复确认并解除 `alarmed`/事件锁存后，下一次确诊才会创建第二条事件。飞书冷却仍沿用原有 `last_alarm_time` 与 `cooldown_sec` 逻辑，事件创建不借用也不修改该冷却计时。
- 每个事件写入抓拍 JPG，并攒 10 秒前置帧、继续收 10 秒后置帧，随后由后台线程生成 MP4。编码或写盘失败记录到 `recording_error`，不会改变告警状态。
- 全部文件落在默认相对目录 `water/recordings/`，目录可由 `WATER_RECORDINGS_DIR` 覆盖。目录内继续追加 `events.jsonl`；不会自动删除抓拍、录像或日志文件。
- 内存队列使用 `deque`，最多保留最近 50 条；`/api/status` 按最新在前返回 `events`，每条包含 `name`、`time`、`level`、`timestamp_ms`、`snapshot`、`clip`、`clip_ready`，其中 `level` 带管口号和现有管口名称。
- 新增 `/recordings/<文件名>`，限制目录穿越并返回 JPG/MP4 对应类型；网关映射为 `/water/recordings/<文件名>`。火花沿用相同取文件方式。
- 检测帧差、EMA、阈值、状态机时序、继电器通道映射、总告警逻辑和飞书内容均未改动。
- 未修改本次任务明确排除的 `water/src/water_monitor_server.cpp`。

## 相对路径改造

- `run_sentinel.sh`、`spark/src/run_spark.sh`、`water/src/test/run_analyzer.sh` 都从自身位置推导仓库根。
- 页面文件由仓库根相对路径读取；网关静态路由只映射固定仓库内文件，并检查解析后的路径仍位于仓库根。
- 火花默认配置、抓拍目录、RTSP 文本文件候选分别保持仓库根相对形式；移除用户目录下的固定 RTSP 文件位置，默认改读 `spark/.rtsp_url`。
- 水流默认配置改为优先读取 `water/water_config.json`，示例底图读取 `water/images/...`，事件默认目录为 `water/recordings/`。
- `water/src/env_utils.h` 只保留从当前目录逐级向上的相对 `.env` 候选，并加入 `water/.env`、`spark/.env`。
- YOLO 辅助程序默认模型/标签路径改为仓库相对路径，并允许水流实时服务用环境变量覆盖；测试取帧文件改为当前目录相对文件。
- README、交接文档、环境矩阵和历史报告中的原工作区固定路径已改成仓库相对路径、运行时占位根或通用示例，没有删除系统工具链的编译包含路径。
- 仓库原有示例配置未作为运行时秘密或生产配置提交。

## 修改文件

入口与统一页面：

- `run_sentinel.sh`
- `sentinel_gateway.py`
- `web/overview.html`
- `web/assets/overview.js`
- `web/assets/sentinel.css`
- `web/assets/monitor.js`
- `web/assets/admin.css`
- `web/assets/admin-spark.js`
- `web/assets/admin-water.js`

火花：

- `spark/src/monitor_studio.html`
- `spark/src/admin_studio.html`
- `spark/src/spark_monitor_server.cpp`
- `spark/src/Makefile`
- `spark/src/run_spark.sh`

水流：

- `water/src/test/monitor_studio.html`
- `water/src/test/admin_studio.html`
- `water/src/test/water_flow_analyzer.cpp`
- `water/src/test/water_event_latch.h`
- `water/src/test/water_event_latch_test.cpp`
- `water/src/test/run_analyzer.sh`
- `water/src/test/Makefile`

路径清理、忽略规则与文档：

- `.gitignore`
- `README.md`
- `water/src/env_utils.h`
- `water/src/test/test_gst_app.cpp`
- `water/src/yolov8_live_server.cpp`
- `yolov8_trt_engine/src/main.cpp`
- `SPARK-HANDOFF-2026-11-25.md`
- `SPARK-VERIFY-REPORT-2026-11-19.md`
- `全局项目文档.md`
- `water/README.md`
- `water/src/README.md`
- `water/src/test/README.md`
- `yolov8_trt_engine/README.md`
- `yolov8_trt_engine/src/README.md`
- `docs/` 下与相对路径表述有关的交接、环境、部署和历史报告

验证与报告：

- `scripts/verify_unified_ui.sh`
- `scripts/browser_verify.mjs`
- `REPORT-unified-ui.md`

任务单 `ORDER-unified-ui.md` 没有加入任何提交；仓库原有无关未跟踪文件也没有加入提交。

## 验证结果

整组验证集中在 `scripts/verify_unified_ui.sh`，最终一次完整执行退出码为 0，输出 `UNIFIED_UI_VERIFY_PASS`：

1. `bash -n` 检查统一入口、两端启动脚本和验证脚本；Python 编译检查网关源码。
2. `node --check` 检查总览、监测和两端 admin 的全部浏览器 JavaScript。
3. 用独立 g++ 轻量测试编译运行 `WaterEventLatch`：同一异常锁存连续调用 1000 次只放行首条，解除后可放行第二条；同时断言水流主循环在原有首次确诊分支调用锁存并进入事件记录函数。
4. 全仓文本扫描使用系统自带的 `grep -RInE`，不依赖 `rg`；以 `--exclude` 保留任务单、二进制媒体和生成缓存的排除范围，并用 `--exclude-dir` 排除版本库元数据。扫描未发现工作区固定路径、用户主目录固定路径或 Windows 盘符路径。
5. 检查三个入口/网关文件具有执行权限。
6. 无头 Chromium 使用模拟的火花与水流接口完成了以下断言：
   - 总览显示火花正常、水流异常及各自最近事件时间；
   - 点火花卡片后新增一个浏览器标签页，目标固定为 `/spark`；
   - 水流离线后只把水流卡片标为离线，火花继续保持正常；
   - `/spark` 与 `/water` 都有双缓冲图片、8 项指标、相同侧栏结构和事件下拉框；
   - 水流事件从 2 条增到 8 条后，选择框更新但整页图片节点总数不变，预览区始终只有一个 `img`，且只选中一条；
   - 两个监测页没有 admin 链接，也没有标定、参数、断流演练等控件；
   - 水流监测页处于离线时仍保留完整 DOM，并显示离线状态和提示；
   - `/admin/spark` 的 ROI、历史、模式、算法、继电器、飞书控件齐全；
   - `/admin/water` 的 6 个管口绑定、锚点、管口阈值、业务/视觉参数、飞书和断流演练控件齐全。

轻量网关也通过了模拟上游的 HTTP/JSON 与页面路由检查；其非流式代理会先读取完整响应并按实际长度回写，兼容采用分块编码的上游。

## 未验证项

- 本机未执行火花和水流的生产编译。原因：本机没有 GStreamer 开发包，且任务要求不在当前 8GB 无 swap 工作站跑重型编译；最终编译仍需在项目主本地或 Jetson 工具链环境完成。
- 未启动真实摄像头、未读取真实 RTSP 流，因此没有实机验证硬件解码、视频源掉线重连和真实帧率。
- 未实际生成并播放水流 MP4；事件锁存逻辑和无头页面已测，但 OpenCV 录播写盘、编码器可用性和文件后处理状态需要在具备工具链的机器上验证。
- 未连接真实继电器或发送真实飞书消息；本次没有改动既有报警内容、通道映射或发送实现。
- 未运行统一入口去拉起已编译的两个生产进程；已验证脚本语法和入口权限，进程监管、板端端口占用和系统服务集成留待板端验收。

## 板端启动与验收步骤

在项目主具备工具链的机器的仓库根目录执行：

```bash
bash run_sentinel.sh
```

另开终端观察日志：

```bash
tail -f logs/spark.log logs/water.log logs/gateway.log
```

验收时按以下顺序操作：

1. 打开 `http://<设备地址>:8090/`，确认两张卡片均可访问，点击后在新标签页打开 `/spark` 和 `/water`。
2. 在两端 admin 页确认现有标定、参数和飞书控件可用，确认客户页没有任何 admin 入口。
3. 打开水流管理页，先完成至少一根管口标定并进入监控，再切换到模拟断流。
4. 持续观察多帧，确认只新增一条事件、一张抓拍和一个处理中录像；等待前后录像完成后点击链接能播放。
5. 恢复正常并等待原有恢复确认时长，再次模拟断流，确认出现第二条事件；期间不要删除管理页配置。
6. 分别停止火花或水流后端进程，确认入口只拉起退出者，总览对应卡片短暂变灰后恢复，另一个监测页不受影响。
7. 向入口发送终止信号，确认两个后端和网关一起退出，端口不再监听。

## 提交列表

- `23ab0c7` `feat(ui): unify sentinel entry and read-only views`
- `b23f37e` `feat(water): capture latched flow alarm events`
- `f63fe14` `chore(paths): use relative repository paths`
- `f726f51` `test(ui): add unified browser verification`

本报告与最终提交在同一提交中交付，因此不把该提交自身哈希写入正文；推送后可在 `git log -5 --oneline` 查看完整五项。
