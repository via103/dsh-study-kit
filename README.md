# 一人教研组 · DSH 学习系统套件

装上它，DSH 里会多一个「总规划」岗位，帮你把一周排开，给每科下发本周的最小任务。你可以在「一人教研组总览」查看各科的任务、沟通和会话，也可以从学科会话顶栏打开待办。学习进度保存在你的工作区，换会话仍能接上。

## 一、安装

1. 打开 DSH → 侧边栏 **插件** → **添加插件**。
2. 粘贴原仓库地址 `https://github.com/via103/dsh-study-kit`。
3. 安装完成后，**完全退出 DSH 再打开**。

需要 DSH `>= 0.2.2-rc.5`，以及 Git 和可访问的 GitHub。安装流程会获取套件依赖。仓库包含已构建的客户端产物。

无法直接从 GitHub 安装时，从仓库下载 ZIP 并解压。在「添加插件」里填 `file:` 加上包含 `package.json` 的目录，例如 `file:D:/下载/dsh-study-kit-main`。

## 二、开始使用

1. 建一个文件夹当学习根，例如 `D:\学习`。
2. 新建「总规划」会话，工作目录指到学习根，说清楚作息、目标、学校进度、科目、设备和可用时间。总规划会在学习根维护 `总规划.md`、`周日程表.md`、`变更记录.md`。
3. 新建「创造模式」会话，请它按 [建岗规程](specs/建岗规程.md) 创建学科预设。可以告诉它「帮我建一个数学伴学预设，工作目录为 `D:\学习\数学`，每轮读这个目录的学习档案与本周任务」。
4. 建好科目文件夹后，新建会话时选择对应学科预设，把工作目录指到这个文件夹。你可以先请伴学建好学习档案。

套件自带「总规划」。每个学习者可以按自己的目标建学科预设。

## 三、关联总览

在当前 DSH profile 的 `cordis.patch.yml` 中追加以下覆盖行。Windows 桌面版默认路径是 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`。总规划会话使用随包的 `study-planner`，工作目录选学习根。每个 `folder` 填学习根下面的一级目录，`preset` 填已创建预设的实际 ID。

```yaml
- id: study-overview
  config:
    overview: true
    studyRoot: 'D:/学习'
    subjects:
      math-tutor:
        folder: '数学'
        preset: 'math-tutor'
      python-tutor:
        folder: 'Python'
        preset: 'code-tutor'
```

按需选用以下键，对应各张学科或岗位卡片。

- `code-tutor`、`python-tutor`、`english-tutor`、`math-tutor`、`netsec-tutor`、`model-tutor`
- `mind-companion`、`competition-coach`

C 和 Python 可以共用一个预设 ID，各填自己的目录。已有专门的运维会话时，可在同一段 `config` 下添加 `operations: { workspace: 'D:/教研组维护', sessionId: 'session-实际会话ID', preset: 'cordis' }`。同一个预设的其他会话不会进入运维卡片。

保存后完全退出 DSH 再打开，在左侧栏进入「一人教研组总览」。总览按工作区和会话记录的预设匹配。周任务与来源只在相应会话的文件权限允许时显示。边框和连线反映 DSH 的运行、等待以及已确认的任务下发、载入和跨岗位文件更新。

## 四、常见问题

- **新会话看不到「总规划」**。确认插件已启用，完全退出 DSH 后再打开。
- **总规划再次询问基础信息**。检查会话工作目录是否有 `总规划.md`。
- **学科会话未注入档案，或没有顶栏待办**。检查会话工作目录和预设 ID 是否与绑定一致，确认文件读取权限。
- **档案写不进去**。学习档案的上限是 6144 B、60 行。可请伴学收拢内容后再写。
- **创造模式找不到规程**。请它读取插件目录下的 `specs/建岗规程.md`。桌面版通常安装在 `%USERPROFILE%\.dsh\profiles\desktop\node_modules\@local\dsh-study`。

## 从源码构建

`npm run build` 生成 `overview/dist/client.js`。从 GitHub 发布时提交生成文件，让套件可以直接安装。`npm pack --dry-run --ignore-scripts` 可查看发布包内容。
