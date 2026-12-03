# 征文评审与入藏工作台

围绕一场征文活动登记来稿、办理匿名评阅、签发名额结果、核对馆藏授权并完成入藏交接；入选小说还可登记译本及其勘误版本，办理译者与原作者许可核对、分馆版本签收、撤回停用与离线凭单。示例活动和材料均为合成数据。应用使用 Node.js 22 的 SQLite，TypeScript 与类型声明通过锁文件固定。运行时无需第三方服务。

```sh
npm ci
npm run build
npm test
npm run acceptance
PRIZE_DB=./prize.sqlite PORT=8080 npm start
```

建议 Node.js 22.16 或同一主要版本的较新发行版。省略 `PRIZE_DB` 时启动临时内存台账，省略 `PRIZE_POLICY` 时读取 `src/sample.ts` 中的示例活动。要替换规程，把同一结构写成 JSON 并用 `PRIZE_POLICY` 指向文件。已有台账仅能使用内容一致的规程。台账保存稿件及内部评审材料，活动操作人员需控制本机文件、备份和服务访问权限。

## HTTP

默认只在环回地址监听。本文所列角色由本地受信操作端填写 `X-Desk-Actor`，请求中的执行人必须与它一致。挂接多用户入口时，接入方需要自行验证用户身份并设置这一请求头。

`POST /commands` 统一接收 `{action, actor, key, at, data}`。`at` 是活动规程中的整数分钟，写入顺序不能使时间倒退。每个执行人的 `key` 唯一，完全相同的操作重试返回原回执。错误返回带机器可读 `code` 的 JSON。

| 环节 | 写入操作 | 查询入口 |
| --- | --- | --- |
| 投稿 | `submit`、`withdraw` | `GET /works/{id}` 查看版本、当前决定和授权缺口 |
| 排班和评阅 | `fillPanel`、`applyAllocation`、`cast`、`recuse` | `POST /editors/allocate` 预览，`GET /reviews` 和 `/reviews/{alias}` 查看个人任务 |
| 编辑核查 | `raiseConcern`、`concludeConcern` | `GET /works/{id}/concerns?version=1`、`/editors/concerns` |
| 定选和公开 | `freeze`、`announce` | `GET /decisions`、`/decisions/{id}/handoff`、`/announcements/{id}` |
| 授权和馆藏（原稿） | `registerGrant`、`revokeGrant`、`offer`、`accept`、`acknowledgeRecall` | `POST /usage`、`GET /deposits`、`/deposits/{id}/proof`、`/deposits/manifest` |
| 译本登记与许可 | `registerTranslation`（勘误用 `previous` 接续）、`registerTranslationGrant`、`revokeTranslationGrant` | `GET /translations`、`/translations/{id}?version=n`、`POST /translations/usage`、`GET /decisions/{id}/translations` |
| 译本入藏 | `offerTranslation`、`acceptTranslation`、`acknowledgeTranslationRecall` | `GET /translation-deposits`、`/translation-deposits/{id}`、`/translation-deposits/{id}/proof`、`/translation-deposits/manifest`、`POST /verify-translation` |
| 待办与核对 | `acknowledge`、`tick` | `GET /inbox`、`/editors/replay`、`/editors/compare` |

译本环节也接受旧操作名的路由形式：`registerGrant`/`revokeGrant`/`offer`/`accept`/`acknowledgeRecall` 的数据中带 `translation`（或 `translationId`）字段时自动走译本流程；`POST /verify` 按凭单 `schema` 自动区分原稿（`schema:1`）与译本（`schema:2`）。

采用示例规程时，`Lark` 可以发起第一笔来稿，例如：

```sh
curl --fail-with-body -H 'Content-Type: application/json' -H 'X-Desk-Actor: Lark' \
  --data '{"action":"submit","actor":"Lark","key":"First","at":5,"data":{"id":"BlueStory","previous":0,"title":"海雾散去","text":"无署名正文","authors":["Lark"],"language":"zh","category":"novel"}}' \
  http://127.0.0.1:8080/commands
```

在收稿期结束后才能分配。供稿人负责移除拟匿名材料中的身份线索，评委端仅传稿件匿名材料和本人的代号。分配预览随时可能过期，确认时使用预览时的台账版本、时间和指纹。回避会撤销同一任务的旧评分，原评分仍可由编辑核查。每项取有效评分中位数后按权重合成。同分先看有效票数，再看投稿时点和稿件编号；只冻结一次正式结果，公开发布由编辑单独确认。

授权由每名作者登记给指定版本和语言、用途、地区，时间用半开区间。只有全体作者均满足计划范围，收件馆才可凭材料摘要签收。授权撤回后，有效覆盖尚存则继续使用，否则发待办并冻结后续使用，已签收馆随后确认。凭单可离线检查内容摘要、入选与签收的版本关系、所引用的授权和区间覆盖。来源真实性依赖用户从可信渠道取得凭单。撤回不会改写先前的签收材料。

### 译本登记与入藏

已入选小说可以增收译本，但原稿入选不等于任何译稿版本都可公开。台账把三类材料分开：原稿版本（`works`，来自征文投稿）、译本版本（`translations`，`version:1` 为初译，之后用 `registerTranslation` 带 `previous` 登记的是勘误版本）、以及译本入藏事项（`translationDeposits`）。每次译本登记记录译本编号、译入语、译本标题与摘要、译稿材料的 64 位摘要、译者名单，以及对应的入选原稿 `work`/`sourceVersion` 和冻结决议 `decision`；来源版本必须在某份决议中为 `selected`，且勘误链不得更换原稿、决议或译入语。规程 `demand` 中与译入语相同的范围（示例规程里是 `en/public-catalog/Local 160–250`）是默认核对范围，邀约时也可用 `scope`/`scopes` 指定。

译本许可用 `registerTranslationGrant` 按**译本版本**登记，字段与原稿授权一致（语言、用途、地区、半开区间），许可人 `actor` 必须是该来源原稿的作者或该版译者之一。覆盖按人分别计算：一次登记可有多名作者和译者，每个人都必须用自己的许可区间拼满核对范围；某人许可前半段、另一人许可后半段不能算作覆盖全程，同一人的相邻半开区间可以拼接，凭单保留实际引用的许可编号供核对。原稿授权仍只服务原稿已指定的用途，译本许可与原稿授权、不同译本之间互不替代。

办理流程与原稿平行：编辑 `offerTranslation`（邀约摘要必须等于该译本版本登记的材料摘要，且全体作者与译者覆盖齐备）→ 目标馆 `acceptTranslation` 按本人持有的材料摘要核对签收，签收时重新复核覆盖。新勘误版登记后，已签收旧版在授权仍有效时继续使用，不会因新稿到来提前失效；**无需新的入选决定**。只有某家馆核对新版材料、新版全体许可齐备并由该馆明确签收后，该馆同一译本用途的旧版才转为 `superseded`（被替换，历史签收仍可在 `/translation-deposits/{id}/proof` 与离线凭单中核对）；两家馆独立验收，一家接收不切换另一家。旧版被停用（`recalled`）或被替换（`superseded`）后，即使事后补齐许可也不会自动恢复，重新办理须以新的入藏事项显式邀约签收；本馆已收更新版时，旧版的新签收会被 `version-replaced` 拒绝。

作者或译者撤回某范围的译本许可（`revokeTranslationGrant`）后，系统按撤回时刻之后的剩余区间重算每个相关入藏事项的覆盖，缺口随 `access.gaps` 返回具体失去支持的使用期；已签收事项转 `recalled`、邀约中事项转 `blocked` 并通知本馆，馆方用 `acknowledgeTranslationRecall` 确认停用。其他译本和原稿按各自许可继续使用。译本离线凭单 `schema:2` 包含入选决议与原稿版本、译本版本链来源、全部作者与译者、译稿摘要与材料摘要、签收回执和所引用的许可区间；`POST /verify-translation`、`POST /verify`（按 schema 分流）或 `npm run desk -- verify FILE` 可离线核验，完整性或区间覆盖不符时 `valid:false`，CLI 退出码为 2。`npm run desk -- translation-proof LIBRARY DEPOSIT`、`translation-manifest LIBRARY FROM TO`、`translation-list ACTOR`、`translation-view ACTOR TRANSLATION [VERSION]` 提供本机核对入口；`/decisions/{id}/translations` 汇总一份决议下各译本版本的许可与各馆签收状态。

## 本机台账

`npm run desk -- help` 列出命令。设置 `PRIZE_DB` 后，`apply commands.jsonl` 先检查全部记录的结构和操作号，再逐笔登记；遇业务错误停在具体行，前面已经登记的行保留。修正错误行后可以用原编号再运行，成功登记过的行返回原回执。 `replay Editor 3` 从操作日志复原第三笔后状态并核对原回执。 `compare Editor 1 3` 对比窗口两端稿件版本、签收状态及事件数量。 `verify FILE` 可直接核对离线凭单，完整性不符时返回退出码 2。
