# LoRA 知识库与 Ref2VA 对比

## 接入桌面版

1. 在离线构建目录完成定制桌面移植。现有 `scripts/build-production-desktop.mjs` 使用固定的 `integrationBase`。合并时将本次相对 `cfc9d2f8` 的 `server/`、`shared/`、`web/src/` 差异加入移植流程，在定制树上检查补丁和预算。保留原有敏感分镜与写作逻辑。单独构建网页不会更新已安装的桌面程序。
2. 在现有本地转接器目录备份旧脚本和任务目录。用同一版的 `scripts/local-h3/launch-int8.mjs` 和 `scripts/local-h3/ref2va.mjs`，保持文件名和相对导入一致。旧转接器若命名为 `companion.mjs`，请同时调整启动器的导入名。保留原有工作流与 `jobs` 缓存。使用支持 `node:sqlite` 的 Node 22.19+。
3. 使用已信任的 Windows SSH 主机记录与密钥。Pod 内需要 `RUNPOD_POD_ID`、`bash`、`base64`、`realpath`、`findmnt`、`stat`、`sha256sum` 和可读取的 `/workspace/opentv/runpod-volume.sh`。执行前会对脚本字节核对 SHA256，校验通过后才交给 bash。确保 `/workspace/ComfyUI/models/loras` 位于同一网络卷内。
4. 在桌面版实际使用的 `config.json` 旁创建仅当前用户可读的 `lora-runpod.json`。请在版本库外保存。将以下占位符全部换成本机值。使用绝对路径。项目根目录应与应用中已配置的数据盘目录相同。

```json
{
  "pod": "<pod-id>",
  "volume": "<network-volume-id>",
  "login": "<pod-id>-<ssh-user-suffix>",
  "identity": "<absolute-private-key-path>",
  "projectsRoot": "<absolute-projects-root>"
}
```

5. 启用本地 H3 提供方，地址须为对应 Pod 的 HTTPS 8188 代理，备注包含 `engine=comfyui;ref2va=companion`。在旧转接器已停止且没有进行中的任务时运行 `node launch-int8.mjs "<workflow-file>" "<config-file>"`。仅监听 127.0.0.1 的 8199 端口。切换 Pod 后更新配置并重启转接器。
6. 通过有会话令牌的桌面端操作。库保存在项目根目录的 `.lora.sqlite`。升级前停止应用和转接器并备份数据库。首次读取会为 `installs` 增加 `legacy` 列。旧版登记程序只支持三列，回退时请保留新库副本，并使用升级前的数据库、应用和转接器。保留项目和任务缓存。

## 使用

1. 打开「LoRA 知识库」，点击「同步目录」。同步只取公开元数据。按文件填写中文名、说明、标签、提示词示例、笔记和评分后点击「保存」。翻译由用户手动维护。查看外部示例会连接媒体站点，默认模糊。
2. 查看许可和文件身份，再点击「下载到 RunPod 并校验」。远端使用来源路径中的原文件名。重名时只接受名称、大小和 SHA256 都相同的文件，不覆盖已有权重。旧版 `h3-<SHA256>.safetensors` 可点击「重新校验」，在同一挂载卷创建原名硬链接，保留旧项目使用的文件。若挂载卷不支持硬链接或原名冲突，保留原登记。此版本需同步更新本地 `ref2va.mjs` 才能识别旧项目别名，卷上的校验脚本无需更换。登记已有文件时填写可信来源提供的文件名、字节数和 SHA256，并确认 H3 兼容性及许可。若 ComfyUI 尚未发现文件，刷新模型后重新校验。每次实际生成前都会再次通过 SSH 核对文件及挂载卷，校验失败不会自动下载。
3. 在带本地参考的 Ref2VA 视频或独立镜头上打开 LoRA。添加已校验文件，调整顺序和强度，按需勾选原始触发词。首次添加时自动固定种子。最多启用 8 个不同摘要，强度范围为 -2 到 2。Turbo 固定为 1。保存组合后可在其他节点载入。来源版本变化后重新选择文件。
4. 对比需要单条视频、单次输出和明确的正常或敏感模式。确认最多两个任务的总秒数及运行费用，再确认引用和目标。取消会停止本地等待，远端已提交任务可能继续运行。使用相同设置重试时可复用已保存的 A。重新打开 LoRA 面板同步播放，再选用 A 或 B。历史保留在镜头和对应文件详情中。选择 A 会移除额外权重。生成时的实际提示词与种子保存在对比记录中。

## 快速测试

在已安装的文件详情点击「快速测试」。编辑示例、强度和种子，按需加入触发词。可分别上传男主和女主图片，并用「插入引用」在光标处引用角色。两张图片按男主、女主排序，只有一张时始终对应 `<Picture 1>`。无图时使用 FL2VA 文生视频，有图时使用 Ref2VA 人物参考。默认使用 Turbo、480p、16:9、3 秒、静音，生成一条视频。

点击「检查提交内容」会在项目根目录创建独立的 `lora-test-<UUID>` 项目，保存本次草稿与图片，不显示在常规项目列表中。核对目标、权重和提示词后点击「确认生成」才会提交。若结果未知，点击「重新检查」读取原任务，避免另建测试重复计费。

播放结果后返回评分并保存备注。「删除记录」仅删除当前 LoRA 的这条测试及对应的封面选择。项目、图片、视频和其他 LoRA 的记录都会保留，未生成的测试草稿也会占用本地磁盘。

## 离线检查

先构建网页并设置测试用 Chrome、FFmpeg 和 FFprobe 路径。运行以下测试，浏览器及服务使用临时项目、合成媒体和模拟提供方。

```sh
node --test --test-concurrency=1 tests/lora-library.test.ts tests/lora-render.test.ts tests/lora-browser.test.ts tests/local-h3-ref2va.test.ts tests/independent-storyboard.test.ts tests/independent-browser.test.ts
```
