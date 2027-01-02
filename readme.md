<p align="center">
  <img src="./assets/readme/rank.svg" width="100%" alt="PicPony ESS · 在 Koishi 聊天中发送 rank，查看翻译贡献排行与词库进度">
</p>

**PicPony ESS** 让 [Koishi](https://koishi.chat/) 自动解析 [PicPony](https://picpony.top/) 图片短链，在聊天里显示预览图、画师和中文标签。

## 快速开始

1. 在插件目录依次运行 `npm install` 和 `npm run build`。
2. 在 Koishi 4 项目中运行 `npm install <插件目录的绝对路径>`，启用 `http` 和 `picpony-ess`。
3. 发送 `rank` 或粘贴完整的 `https://picpony.top/s/…` 链接试用。**无需登录。**

| 命令 | 机器人回复 |
| :--- | :--- |
| `rank` | 翻译贡献前十名与词库进度 |
| `notice` | 最新公告与发布日期 |
| `help` | 命令列表 |
| `ppstatus` | 机器人登录账号的资料 |
| `code` | 开发者维护码卡片 |

启用 Puppeteer 后，分享链接默认先发送预览图，再单独发送一张包含画师、标签、评分等数据的信息卡片。预览被屏蔽或下载失败时只发卡片。未启用 Puppeteer、渲染失败或将 `shareRenderMode` 设为 `text` 时，改用图文回复。

可在插件配置中开启**新公告推送**、指定解析分享的群聊、设置预览屏蔽标签。

## 登录配置

仅 `ppstatus`、`code` 和每日维护码推送需要登录。用浏览器开发者工具查看新站的同一登录会话：

- `token`：本地存储 `user_info` 中的 `token`。
- `authBind`：只填 `auth_bind` Cookie 的值。`csrfToken` 可留空，插件会自动获取。

`code` 需要新站管理员会话和 Puppeteer。命令默认要求 Koishi 权限 ≥ 3，可在 Koishi 指令管理中调整 `code` 的「权限继承」。设为 `authority:1` 后，普通用户也能请求维护码，请仅在可信范围内开放。

无法确认 Koishi 用户身份时不会请求维护码。若加载插件时已有同名 `code` 命令，为避免误用其他插件的权限，获取维护码仍额外要求权限 ≥ 3。
