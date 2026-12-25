# RunPod H3 环境恢复

备份位于网络盘 `q3gzmbb472` 的 `/workspace/opentv/backups/gs2-20261225-0002`。保留整个网络盘。模型、工作流、用户设置、输入和输出仍使用 `/workspace/ComfyUI` 中的原件。该备份不包含第二份模型或成片，不能用于恢复已删除的网络盘。

## 在新 Pod 启动

1. 将同一网络盘挂载到 `/workspace`。优先选择 Ubuntu 24.04 x86_64、支持 CUDA 13 的 NVIDIA 驱动、足够显存和内存，建议容器盘至少 50 GiB。脚本要求 `/opt` 下至少 22 GiB 可用空间、root、Bash、GNU tar、gzip、findmnt 和 sha256sum。原机为 RTX 5090，驱动 595.112.13。
2. 配好 8188 的受控访问。如果镜像自动启动了其他 ComfyUI，先确认没有任务，再正常退出那个实例。恢复脚本不会抢占端口。
3. 在 Pod 的终端执行以下命令。首次启动校验归档并解包到本机 `/opt/opentv-gs2-20261225-0002`，不会覆盖镜像的 `/ComfyUI` 或 `/opt/venv`。

```bash
cd /workspace/opentv/backups/gs2-20261225-0002 || exit 1
echo '0ed3107d1d40a03d815dceb9080325e8b06e15607d3396be1776da71a8efb633  restore-h3.sh' | sha256sum -c - || exit 1
nohup bash restore-h3.sh start > "/workspace/opentv/restore-$(date +%s).log" 2>&1 </dev/null &
```

4. 启动完成后，用 `curl -fsS http://127.0.0.1:8188/queue` 检查服务。网页中的旧任务历史来自旧进程，不会恢复。不要同时从两台机器写同一个用户数据库。

## 切换本地 OpenTV

1. 在 OpenTV 的 `local-minimax-h3` 提供商设置中，将 `baseUrl` 更新为新 Pod 的 `https://<pod-id>-8188.proxy.runpod.net`。保留 `ref2va=companion`。只在桌面关闭时直接修改配置文件，保留原件，勿将配置文件提交到 Git。
2. 确认没有生成任务，回到运行 8199 的终端，按 Ctrl+C 后执行 `node E:/OpenTV-Exports/mixed-dec24/launch-int8.mjs`。保持该终端运行。转接服务每次启动读取 OpenTV 的地址，运行期间不会自动重载。已安装的启动器沿用该目录的 `companion.mjs` 和任务缓存，保留附件哈希记录。
3. 如需重建转接目录，将仓库 `scripts/local-h3/` 下的 `launch-int8.mjs` 和 `ref2va.mjs` 一起复制到独立可写目录。执行 `node launch-int8.mjs E:/OpenTV-Exports/ref2va/workflow-original-int8.json`。此版本使用标准转接服务，任务保存在启动器旁的 `jobs` 下。不要同时启动两个实例。
4. 在另一个 PowerShell 窗口运行以下命令。确认 `origin` 和 `activeEndpoint` 均为新地址且 `canRunLocally` 为真。

```powershell
Invoke-RestMethod http://127.0.0.1:8199/api/ref2va
$env:OPENTV_DOCTOR_DISPLAY_NAME = 'OpenTV'
node E:/Apps/OpenTV/resources/app-server/scripts/local-h3/doctor-h3.mjs --json |
  ConvertFrom-Json | Select-Object activeEndpoint,canRunLocally,summary
```

## 复核和排障

- 在上述备份目录执行 `bash restore-h3.sh verify`，只检查网络盘和归档。执行 `bash restore-h3.sh test` 使用本机 18188、独立用户和输出目录。结束测试时按 Ctrl+C。
- `meta/` 内有组件版本、229 个 Python 包版本、系统软件包、插件提交、节点和模型清单、工作流摘要、启动参数和路径配置。只在原件缺失时考虑使用快照中的文件。恢复过程不会覆盖现有工作流。
- 2026-12-25 换 Pod 复核通过。隔离端口 18188 和正式端口 8188 都注册了与备份一致的 1792 个节点，包含工作流要求的 21 类节点。确认 H3 INT8、编码器、LoRA、VAE 可见，PyTorch 2.11.0+cu130 和 Python 3.12.3 识别 RTX 5090。已验证公网代理、8199 转接与安装版诊断，未提交视频任务。
- 这是 ComfyUI 运行环境快照。宿主机驱动、密钥、账户配置、SSH 权限、网络代理和外部服务由新 Pod 提供。请只对可信网络盘执行恢复脚本。
