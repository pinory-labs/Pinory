# 项目路径与执行环境合同

[English](project-paths.md) · **简体中文**

本文定义项目相对路径、原生执行路径与宿主路径之间的边界，以及界面、Agent 和扩展共同使用的规则。

## 稳定路径语义

| 用途 | 表示与规则 |
| --- | --- |
| 项目根 | . |
| 项目文件 | reports/result.csv、.pi/AGENTS.md；相对当前项目根 |
| 等价输入 | ./reports/result.csv 与 reports/result.csv 相同，不具有不同授权 |
| 宿主生成引用 | 项目内使用不带 ./ 的相对路径、/ 分隔；这是规范输出，不拒绝等价输入 |
| 包内资源 | 宿主提供 packageDir/PINORY_PACKAGE_DIR 后定位包内文件，不假定 cwd 在包目录 |
| 扩展私有数据 | 使用 host.data/PINORY_DATA_DIRS 的分配位置或稳定引用，不猜其他扩展的物理目录 |
| 当前共享 | pinory-share://<share-id>/... 为受管引用；不是携带授权的凭据，也不是原生fs路径 |
| 临时文件 | 当前环境分配的临时位置；持久内容写项目或分配数据区 |

普通扩展直接用语言标准库读写相对项目文件，不必拼接 PINORY_PROJECT_DIR，也不自行判断宿主和容器路径。Node、Python、Go等共享同一cwd语义。项目资源身份由可信调用上下文绑定，路径转换不能增加授权。

## 本机与隔离

本机扩展模块按活动项目惰性启动项目Node进程，内部沿用模块Worker；进程cwd固定到该项目根，不并发切换Core的process.cwd。最后一个模块释放后项目进程结束，登记项目本身不创建进程。后台Worker也按项目归属，不跨项目共享裸相对路径环境。

严格隔离由项目Docker与Supervisor提供进程和文件视图，当前项目执行目录为/workspace。用户界面、持久项目引用和普通扩展无需依赖这个实现目录；宿主在跨边界处统一使用ExecutionPathContext/ExecutionPathMapper，不逐文件复制或字符串替换。

/reports/result.csv 保持当前操作系统绝对路径语义，不被重解释为项目根；/workspace/... 和Windows盘符路径不应作为跨模式持久业务引用。诊断可查询真实cwd和挂载信息，不隐瞒执行环境。项目内展示统一相对路径，隔离项目外资源显示真实来源标签，不伪装成项目内文件。

文件范围与执行cwd分别授权：只授权读一个文件不能把合法进程cwd误判为越界；也不能因cwd合法而允许读任意文件。符号链接、路径替换和大小写规则在已有路径/授权实现统一处理，调用方不要自写另一套转换。

## Pi 与扩展入口

App、插件、独立Skill脚本、MCP声明和后台执行沿用相同项目路径合同；包资源/依赖准备的位置与业务cwd分开。依赖准备不能把业务cwd改成node_modules副本。

第三方runtimeEntries通过可信代理向原生Pi注册工具、命令及限定事件，回调在项目Worker/隔离Runner执行；execute、进度与取消保留原执行身份。JSON子集及未支持的同步SessionManager、Provider、会话控制和TUI能力见[Pi运行合同](pi-runtime.zh-CN.md#新版入口取舍)。不支持的调用明确失败，不回退Core执行第三方代码；可信内置组件与第三方包的信任边界不同。

共享可经files.request访问原件；需要原生目录时，绑定执行调用files.path将pinory-share引用转换为当前进程路径。本机返回已授权原件路径，Docker绑定Worker惰性取得专属WebDAV/FUSE来源视图。稳定引用不能直接传给Shell/fs，转换结果也不能保存为跨模式引用。隔离HTTP没有绑定原生视图时明确失败；独立命令不自动继承另一执行的挂载。权限、撤销及资源合同见[文件来源](file-sources.zh-CN.md)。

## 项目资源预算

现有可信ProjectResourceBudgetProvider返回cpuCores、memoryBytes，省略表示不限制；普通扩展不能自己设定配额来源。项目Docker预算原位更新，CPU/内存变化不加入容器身份哈希，不触发新容器、路径或边界换代。更新失败报告错误，不悄悄退回无限制或重建。

该预算作用于整个项目容器，多个 Agent 和扩展共用同一限额，不是逐 Worker 内存限额。实际限制由当前容器执行器落实；策略更新只有在执行器确认成功后才算生效。

## 实现与相关文档

主要入口：app/core/extension-project-worker.ts、app/core/security/execution-path-context.ts、app/core/security/sandbox/、resources/extension-runtime/project-paths.mjs、app/core/project-display-path.ts。具体类型以当前源码为准，不把内部路径映射器当作要求第三方导入的SDK。

参阅[目录规范](directories.zh-CN.md)、[运行环境](runtime-environments.zh-CN.md)、[权限](security.zh-CN.md)、[扩展合同](extension-contract.zh-CN.md)和[公开接口](extension-api.zh-CN.md)。
