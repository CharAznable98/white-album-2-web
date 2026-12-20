# 部署到 Cloudflare Pages

先按 [README](../README.md#本地开发) 提取资源，在项目根目录运行 `npm run build`。构建会把网页和游戏资源打包到 `dist/`。**发布后，访问者可以获取这些资源。请只部署有权公开的内容。**

## 启用云存档

只需要本机存档时可跳过此步骤。

1. 在 Cloudflare 创建 D1 数据库，在项目根目录执行以下命令初始化表结构。将 `my-saves` 换成自己的数据库名。
2. 在 Pages 项目中添加名为 `SAVES` 的 D1 绑定，选择刚才初始化的数据库。预览环境请使用独立数据库。
3. 从项目根目录部署，让 Wrangler 一并发布 [存档接口](../functions/api/save.js)。只上传静态文件不会部署这个接口。

```bash
npx wrangler d1 execute my-saves --remote --file cloud/schema.sql
```

## 发布

先在 Cloudflare 创建 Pages 直传项目。将项目名和生产分支换成自己的配置。若要使用云存档，请先完成上面的绑定。

```bash
npx wrangler pages deploy dist --project-name my-player --branch main
```

更新时重新构建并发布整个 `dist/`。保留原来的域名和 D1 绑定，方便玩家继续读取本机及云端存档。
