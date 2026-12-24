# Windows 桌面版提示词部署

在已安装依赖的本地仓库中双击 `Deploy-OpenTV.cmd`。脚本使用 Node.js 22.19 以上版本、Git 和 Windows PowerShell。若有生成任务，请等任务完成后保存并退出 OpenTV。脚本最多等待 5 分钟，不会强制结束进程。

此入口只编译以下两处常量，支持普通字符串或由字符串数组调用 `.join(' ')` 拼接的文本。

- `server/creative-decision.ts` 中的 `sensitiveGuidance` 用于编剧和提示词优化。
- `shared/storyboard-plan.ts` 中的 `sensitiveFraming` 用于分镜预览和视频提示词。

脚本从当前工作区读取文本，无需提前提交。它不会替你提交 Git、调用模型、重写已有分镜或修改 RunPod。要查看效果，请重新生成相应分镜或重新打开视频预览。

## 版本与检查

仅适配本机 `E:\Apps\OpenTV` 的定制版 0.1.13。脚本以 Git 提交 `d009654a` 为基线，用 TypeScript 解析器把字符串常量编译为 JavaScript 字面量，校验七个前后端文件中其余代码的哈希。不要将 0.1.3 仓库的整包覆盖到此安装目录。版本升级、基线提交缺失或其他代码改动可能需要重新适配。

只预检时在仓库根目录执行 `node scripts/deploy-opentv-prompts.mjs --check`。正常部署会检查语法、备份、替换并回读文件，然后启动桌面版并核对本机服务的进程和版本。如果没有变化，会跳过写入。

## 项目和导出目录

部署前确认 Windows 用户变量 `OPENTV_PROJECTS_DIR` 指向 `E:\OpenTV-Projects`，并检查该目录与 `E:\OpenTV-Exports` 是否可用。脚本显式传入项目目录。桌面快捷方式直接启动时也使用同一项目目录，媒体另存为默认打开导出目录。即使文件没变，脚本仍验证监听进程、版本和已认证的项目目录。发现旧进程仍在使用 C 盘时，保存并退出后重试。

## 恢复

每次实际写入前，脚本在 `E:\OpenTV-Exports\desktop-deploy\<UTC时间>\` 保存 `before` 原件、`stage` 新文件和 `manifest.json` 文件清单。写入过程中报错会尝试还原已替换文件。启动检查超时不会覆盖已部署的文件。

手动恢复时先退出桌面版，确认安装版本未升级，按时间从最近一次开始，核对清单中的 `after` 哈希与安装文件一致后，将该次 `before` 内的文件按原相对路径复制回 `E:\Apps\OpenTV\resources\`（旧清单没有 app-server 前缀时，恢复到 resources 下的 app-server 目录），核对 `before` 哈希后重新打开 OpenTV。源码不会跟随恢复，下次运行部署脚本仍会使用当前源码。
