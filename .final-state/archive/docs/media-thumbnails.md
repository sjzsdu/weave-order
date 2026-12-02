> **架构 superseded（仅技术范围）**：见[现行架构](../.final-state/architecture/modules/domain.md)与[收编范围及原字节](../.final-state/architecture/sources.md)。下文保留历史、锚点与明确限定的操作/验收参考，不覆盖现行架构。

# 样品缩略图与存量媒体治理（WAN-125）

图墙首屏不再加载原图：`confirm` 成功后服务端用 `sharp` 派生两档 webp 并持久化到对象存储。

## 为什么不走 CDN 参数 / 客户端压缩

- `MEDIA_BASE_URL` 未配置时，`?w=320` 既不会缩图，还会破坏签名 URL；本地 MinIO 也没有图片处理。
- 客户端压缩只在上传前生效，管不了历史存量，也管不了别人用 presign 直传上来的原图。
- 所以缩略图必须**落盘**：稳定 key、可缓存、本地与生产同一套行为。

## 契约

| 项目   | 规则                                                                                                       |
| ------ | ---------------------------------------------------------------------------------------------------------- |
| key    | `tenant/<tenantId>/samples/<sampleId>/thumbs/<imageId>_320.webp`（图墙）与 `_640.webp`（详情抽屉）         |
| DB     | 只存 key：`thumb_320_key` / `thumb_640_key`；不存 URL                                                      |
| 状态   | `thumb_status = pending \| ready \| failed` + `thumb_error`（与 `index_status` 同一形态）                  |
| 失败   | 接口回退原图地址，但 `thumbStatus=failed` 必须显式标注，不静默假装有缩略图                                 |
| 读模型 | `thumbUrl`（就绪时是 `_320`，否则原图）、`detailUrl`（`_640`，未就绪为 null）、`thumbStatus`、`thumbError` |

派生在 `POST /api/media/confirm` 内同步完成（单图约 200ms，本地 CPU），失败不阻塞上传。
`create/update` 走 `imageKeys` 的路径也会补齐。

## 存量治理

```bash
# 干跑：读对象、算收益，但不写库、不写桶、不删对象
pnpm --filter @weave-order/api maintain:media -- --dry-run

# 全量：补派生 + 超大原图重编码（>2MB）+ 孤儿对象回收 + 查询图回收
pnpm --filter @weave-order/api maintain:media

# 只补缩略图 / 指定租户 / 调整阈值与保护期
pnpm --filter @weave-order/api maintain:media -- --skip-compress --skip-orphans --skip-uploads
pnpm --filter @weave-order/api maintain:media -- --tenant=<uuid>
pnpm --filter @weave-order/api maintain:media -- --max-original-bytes=2097152 --grace-hours=24
# 查询图（以图找样上传的 uploads/）默认保留 7 天；要调整就改这个参数（必须 > 0）
pnpm --filter @weave-order/api maintain:media -- --uploads-retention-days=7
```

四个动作都幂等：

- 补派生只处理 `thumb_status != ready`；
- 重编码只处理 `byte_size > 阈值 AND reencoded_at IS NULL`，写 `original_byte_size` 记录压缩前体积；
  **原 key 不变、覆盖写**（本任务不做图片版本管理），重编码后格式与扩展名保持一致；
- 孤儿只删 `tenant/<tid>/samples/` 下、未被 `object_key` / 两档缩略图引用、且超过保护期（默认 24h）的对象。
  保护期内的对象视为「刚 PUT、还没 confirm」，不删；`receipts/` 与 `uploads/` 不在孤儿扫描范围；
- 查询图只删 `tenant/<tid>/uploads/` 下、**未被 `sample_images` 引用**且超过保留期（默认 7 天）的对象。
  `uploads/` 不是「从不入库」：`POST /api/samples` 的 `imageKeys` 接受这个前缀（先直传、再随建样品提交），
  所以先按本租户 `object_key` / `thumb_320_key` / `thumb_640_key` 建白名单，再按年龄删；
  跳过数会打印成「仍被引用 N 个 / X MB」。
  `receipts/`（回款凭证）明确不回收。

每项都会先打印**条数与字节**再打印实际删除数，`--dry-run` 只统计不删；
所以「清理逻辑写错」在干跑输出里就能看出来，不需要靠事后排查。

**连接与租户上下文（重要）**：`sample_images` 是 FORCE RLS。CLI 为每个租户开一条
`withTenantSession`（设置 `app.tenant_id`）再执行，所以引用集合是完整的；
清理方法自身也有自检：受 RLS 约束的角色没有租户上下文时**直接拒绝执行**，
不会带着空引用集合删对象。用业务角色（`weave_app`）跑时无法列举租户（RLS 返回空），
必须 `--tenant=<uuid>` 逐个执行；`SELECT id FROM tenants` 返回空会显式报错而不是「跳过」。

注意：重编码只降字节、视觉近似，不会自动重派缩略图（`_320/_640` 本身很小，重编码收益可忽略）。
如果以后改了缩略图 `quality` / 尺寸 / 压缩策略，用 `maintain:media -- --force --skip-compress --skip-orphans`
强制重派。

## 验收

```bash
scripts/dev-storage-up.sh                     # 本地 MinIO
pnpm db:migrate
pnpm --filter @weave-order/api verify:thumbnails -- --count=50
```

实测（本地 MinIO，50 张 2400px JPEG，单张 1302 KB）：

| 口径                | 合计                       | 平均/张   |
| ------------------- | -------------------------- | --------- |
| 改前（图墙拉原图）  | 63.58 MB                   | 1302.2 KB |
| 改后（`_320.webp`） | 1.14 MB                    | 23.4 KB   |
| 降幅                | **98.2%**（节省 62.44 MB） |           |

首屏 50/50 命中 `_320.webp`；详情抽屉 `_640.webp` 合计 4.76 MB。

用例覆盖（`apps/api/test/thumbnails.test.ts`、`thumbnails.integration.test.ts`）：
key 规则、成功派生两档、失败回退标注、幂等重跑 / 强制重算、存量补派生干跑、
孤儿回收（保护期 / 引用保留 / 前缀隔离）、超大原图重编码幂等。

查询图回收的用例在 `apps/api/test/media-cleanup.test.ts`（零数据库）：
默认 7 天保留期、干跑只统计条数/字节、只删过期对象、保留期可配置、
`lastModified` 未知时保留、**被 `sample_images` 引用的 `uploads/` 对象不删**、
**受 RLS 约束但无租户上下文时拒绝执行**（BYPASSRLS 连接不受影响）、
幂等且不碰 `samples/` 与 `receipts/`。
