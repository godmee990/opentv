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

4. 启动完成后，用 `curl -fsS http://127.0.0.1:8188/queue` 检查服务。网页中的旧任务历史来自旧进程，不会恢复。若新 Pod 地址变更，同步修改本地 OpenTV 的 8199 转接服务中指向 RunPod 的地址，再重启转接服务。不要同时从两台机器写同一个用户数据库。

## 复核和排障

- 在上述备份目录执行 `bash restore-h3.sh verify`，只检查网络盘和归档。执行 `bash restore-h3.sh test` 使用本机 18188、独立用户和输出目录。结束测试时按 Ctrl+C。
- `meta/` 内有组件版本、229 个 Python 包版本、系统软件包、插件提交、节点和模型清单、工作流摘要、启动参数和路径配置。只在原件缺失时考虑使用快照中的文件。恢复过程不会覆盖现有工作流。
- 首次验证时，测试实例与原实例各注册 1792 个同名节点，当前工作流所用 21 类节点均在。模型、编码器、LoRA、VAE 列表一致。恢复的 CUDA、PyTorch 2.11.0+cu130、Python 3.12.3、SageAttention 和 FFmpeg 可用。没有跑整条视频，也没有在另一台物理主机测试。
- 这是 ComfyUI 运行环境快照。宿主机驱动、密钥、账户配置、SSH 权限、网络代理和外部服务由新 Pod 提供。请只对可信网络盘执行恢复脚本。
