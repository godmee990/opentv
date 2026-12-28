# OpenTV 分镜诊断、E 盘项目恢复与本机部署

定制桌面程序 E:/Apps/OpenTV/OpenTV.exe 保持 0.1.13。认证 /api/health?media=0 从 PID 37116 的 C 盘目录切换到 PID 33940 的 E:/OpenTV-Projects。一键部署脚本再次运行确认 0 个文件待更新。没有推送或创建 PR。

## 本地提交

- eb4d94b9 增加启动和错误项目根目录检查。
- eb323614 按写作任务记录单份诊断，提供中文查询。
- 521517a0 编译定制版工作流、服务适配器和诊断模块。
- b97d0c15 恢复原版 Electron 归档，改在打包服务启动时设置目录。请使用最终提交。前面的归档方案启动即退出，已按备份哈希还原，当前 app.asar SHA-256 为 1949f4a539534b1035388cea65baa66bd04ba9a3d350e1b746a02bfd7f5c3155。

## 数据和诊断

桌面空闲、画布稳定后通过原生保存检查正常关闭并复制 C:/Users/KCadmin/OpenTVProjects/proj-f509a3d1 到 E:/OpenTV-Projects/proj-f509a3d1。源目录保留。复制时 25 个文件及 E 盘原有 158 个文件全部通过 SHA-256 比对。认证服务列出 13 个项目。迁入画布 revision 与源文件一致，4 个节点、10 处引用对应的 9 个不同资产均能打开，接口字节哈希与磁盘一致。恢复使用后 E 盘有新编辑，请勿再次覆盖。

在 E:/GitHub/opentv 运行 node scripts/latest-storyboard.mjs，查看最近完成请求的路径和中文原因。文件位于 E:/OpenTV-Exports/storyboard-diagnostics/storyboard-<jobId>.json。只记录写作模型请求，判定阶段提前退出不产生记录。已观察到用户在桌面上发起的两次请求返回 structured_refusal，生成 ID、系统提示词、实际模型和结束字段存在。没有读取或复制私人提示词到本报告，验证没有发起真实模型请求。

## 验证和限制

npm.cmd run verify、npm.cmd run typecheck 通过。7 个测试文件 25 项离线测试通过。定制包预部署和落盘后均以隔离目录及合成响应验证兼容接口、并发、拒绝、异常、脚本与导演节点，2 项均通过。并发用例调用源码解析器，两个节点的端到端用例直接调用安装包的执行器和解析器。未跑全仓浏览器套件或构建旧版完整安装包。证据目录 E:/GitHub/opentv/.audit/diagnostics-e-drive 未入 Git。

用户在快捷方式验证前又开始生成，停止了额外的关闭操作。实际提取已安装 server/index.mjs 中的 prepareDesktopEnvironment 做隔离测试，空值和旧 C 盘环境均选中 E 盘。快捷方式本身未改，未从旧进程再次完整冷启动。导出变量、备份和诊断均指向 E:/OpenTV-Exports。原生媒体另存为仍由 Electron 和系统对话框选择目录，未更改 Windows 下载目录。

## 回滚

保存并退出桌面版，按以下顺序核对 manifest.json。仅对当前 SHA-256 等于 after 的已修改文件，按相对路径从 before 复制回 E:/Apps/OpenTV/resources，再核对 before 哈希。

1. E:/OpenTV-Exports/desktop-deploy/2026-12-24T15-33-59.069Z 的 app-server/server/index.mjs。
2. E:/OpenTV-Exports/desktop-deploy/2026-12-24T15-31-45.449Z 的 app-server/chunks/chunk-BU3VDR2B.mjs、chunk-N2FGQYIE.mjs、chunk-V7FPSIHL.mjs。app.asar 已恢复，跳过此项，不要使用 stage 里的归档。新增的 storyboard-diagnostic.mjs 没有旧版，回滚后无引用，可留在原地。
3. 重新启动时显式传入 OPENTV_PROJECTS_DIR=E:/OpenTV-Projects。不要还原、删除或覆盖项目目录。