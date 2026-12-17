# 站点部署测算

在地图上圈选区域，结合地形、道路和水系估算地面站的位置与数量，对比卫星过境和无人机巡航带来的覆盖变化。支持二维、三维查看和导出 PDF、CSV、GeoJSON、PNG。结果用于方案比较，现场部署前需实测复核。

## 在 Windows 上部署

1. 准备 Windows 10/11 x64，安装 [Python 3.11 x64](https://www.python.org/downloads/windows/)（含 `py` 启动器）、[Node.js 24](https://nodejs.org/) 和 [Git](https://git-scm.com/download/win)。建议预留 20 GB 磁盘空间。
2. 在可写目录打开 PowerShell，依次运行以下命令。首次部署需联网，约下载 7 GB 地图数据。

```powershell
git clone https://github.com/yishi170336/siteplan.git
cd siteplan
py -3.11 -X utf8 scripts\setup.py
.\启动测算系统.cmd
```

部署脚本会创建虚拟环境、安装依赖、构建网页、下载高程和底图，并生成道路与地名索引。下载中断后可重跑第三条命令。若指定的道路快照已下架，可将 [Geofabrik 中国数据](https://download.geofabrik.de/asia/china-latest.osm.pbf) 保存为 `raw/cn.osm.pbf` 后重试，测算结果可能随数据版本变化。

## 启动与验证

浏览器会打开 [本地网站](http://127.0.0.1:8731/)。首次生成示例需要一些时间。点击「本地数据」，确认高程图幅数量与总数一致，地名、道路及水系显示「已加载」。在地图上圈选区域，点击「开始部署测算」。

以后可离线双击 `启动测算系统.cmd`。使用期间保留命令窗口，结束时按 `Ctrl+C` 或双击 `停止测算系统.cmd`。测算记录保存在本机 `cache/plans.sqlite`。

[使用说明](使用说明.md) · [模型与数据来源](模型说明.md) · [实测数据接入](实时接入.md)
