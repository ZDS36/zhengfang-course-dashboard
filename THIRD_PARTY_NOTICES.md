# 第三方软件声明

[返回首页](README.md)　｜　[本软件许可](LICENSE.md)

发行包提供本程序源码和 npm 依赖清单，不捆绑以下第三方软件、浏览器或其二进制文件。安装的第三方软件由各自权利人许可。其版权声明、许可及随附通知应当保留，本程序的个人非商业使用限制不替代这些许可。

| 组件 | 版本 | 用途 | 许可 |
| --- | --- | --- | --- |
| Playwright | 1.62.1 | 浏览器操作及请求会话 | Apache License 2.0 |
| playwright-core | 1.62.1 | Playwright 的浏览器控制组件 | Apache License 2.0 |
| fsevents | 2.3.2 | 上游声明的 macOS 可选依赖，Windows 安装不需要 | MIT |

Playwright 和 playwright-core 的上游通知署名为 Copyright (c) Microsoft Corporation，并说明包含源自 Puppeteer 项目的代码。安装后可在 `node_modules/playwright/` 和 `node_modules/playwright-core/` 中分别查阅 `LICENSE`、`NOTICE` 和 `ThirdPartyNotices.txt`，其中包含第三方材料的许可和归属信息。fsevents 的版权与许可详见该组件随附的许可文件。

Node.js、npm、Microsoft Edge 与 Windows 由使用者另行取得，依各自条款使用。相关名称与商标归各自权利人所有。
