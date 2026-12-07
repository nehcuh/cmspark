# Office 导入契约

现有格式与用户操作见 [文件上传](../README.md#文件上传)。解析成功只表示本次提取完成；复杂排版、多工作表公式和业务正文完整性仍需要核对实际文件。缺字体提示属于显示元数据，不进入知识正文或模型的文档正文。

## 上传 MIME 与迁移

`resolveDocumentMime(filename, mime)` 只在上传 MIME 为空、`application/octet-stream` 或 `binary/octet-stream` 时，根据已知后缀推断格式；显式未知 MIME 不被后缀覆盖。Linux WPS 注册的 `application/wps-office.doc/docx/xls/xlsx/ppt/pptx/pdf` 别名归一为对应标准 MIME，然后仍须通过上传白名单。其它显式 MIME 保留原值。

聊天入口的 `effectiveUploadAllowedTypes` 将**规范化后集合恰好等于历史十项默认 MIME**的配置视为旧产品默认，按当前默认格式判断放行，不写回内存缓存或磁盘配置。手工录入恰好同集也会触发此约定；迁移无法区分这两种来源。自定义子集、超集保留原有限制；空列表仍表示不按 MIME 限制。需要严格限制时，请配置实际允许的具体 MIME。

白名单项通过无文件名的 `resolveDocumentMime("", item)` 比较，所以泛型 MIME 项不会推断 PDF、DOCX 等格式，也不是通配符。上传 `report.docx` 的泛型 MIME 可以被推断为 DOCX，但只有白名单允许 DOCX（或空白名单）才会进入解析。

## 聊天附件 .wps（GitHub #829）

聊天文件选择与拖放接受 `.wps`，Companion 将其视为 DOC 候选。现有文件大小限制与 `application/msword` 白名单照常执行。浏览器提供的 MIME 不决定 .wps 的格式。通过白名单的候选还必须有可读取的复合文件结构、根目录 `WordDocument` 流、未加密的 Word 文件头、所引用的表流，以及指向正文的有效文本片段索引。确认后以私有临时文件 `input.doc` 进入现有 DOC → DOCX → 正文解析链路，用户看到的仍是原附件名。格式不匹配时提示在 WPS 中另存为 DOCX。

首版范围为聊天附件中的 Word 二进制兼容变体。Microsoft Works、无法识别的 WPS 容器、ET/DPS、知识库导入和会议参考附件另行验证。

四份公开原件来自[中山市商务局附件 2、3](https://www.zs.gov.cn/swj/gggs/content/post_2485910.html)和[黄圃镇公告附件 1、3](https://www.zs.gov.cn/hpz/jlhd/yjzj/content/post_2633860.html)。可在 Companion 目录下用下列命令复跑。测试固定源文件 SHA-256，经实际聊天上传入口核对中文正文、正文中的数字、表格内容和空白总计单元格。样本中的两个文字附件没有表格，两个培训表是待填模板。

```sh
wps_sample_dir="$(mktemp -d)"
for sample in 528/528971/2485910 528/528972/2485910 572/572127/2633860 572/572129/2633860; do
  sample_id="${sample%/*}"
  curl -fsSL "https://www.zs.gov.cn/attachment/0/$sample.wps" -o "$wps_sample_dir/${sample_id##*/}.wps"
done
./node_modules/.bin/tsc -p tsconfig.test.json
CMSPARK_WPS_SAMPLE_DIR="$wps_sample_dir" node scripts/run-tests.mjs .test-dist/tests/office-import-entry.test.js
```

## 临时路径与转换失败

`safeUploadBasename` 使用宿主 `path.basename` 并移除 NUL，拒绝空值、`.`、`..`；它不是通用分隔符拒绝器。POSIX 主机的反斜杠通常保留在 basename 中。真正传给解析/转换引擎的路径由 `parseOfficeFile` 在自己创建的临时目录中生成：`input.<sourceExt>`、固定映射的 `normalized.<targetExt>`。原始上传名称不作为引擎路径。

`documentExtension` 取最后一个点之后的部分。空后缀可从明确的 MIME 补全；含路径分隔符或未知后缀不会触发猜测转换重试，可能在临时写入或解析时失败。路径回归直接监视真实 `parseFile` 的临时写入、清理和转换参数；其中引擎使用受控拒绝，仅证明调用契约，不声称真实转换成功。真正的转换异常、ZIP 拒绝、取消和预算错误必须原样沿失败路径返回，不能降级成文本成功。

DOC 的末扇区若只缺少未使用的填充字节，解析器先核对复合文件分配链、WordDocument 与表流的声明长度及正文片段索引，再仅为转换引擎的私有输入补零；原附件字节、文件大小和名称保持不变。缺少有效流数据、结构异常或加密的文件不会通过补零路径；`.wps` 的严格准入条件保持不变。

DOCX 中取消编号的段落可能带 `numId=0`、`ilvl=-1`。生成 Markdown 与用于正文判定的纯文本时共用同一节点回调，将这种段落恢复为普通正文；其余负列表层级按顶层列表输出，正常嵌套和行内格式保留，避免依赖生成器对负数执行 `String.repeat()`。

## 内嵌插图提取

OOXML 从 `word/media/`、`ppt/media/`、`xl/media/` 提取插图；ODT/ODS 按 `content.xml` 中真实的 `draw:image` 引用从 `Pictures/` 提取，未引用的包内资源不提取、不计数、不产生格式警告，ODP 经转换后按 PPTX 处理。ODF 引用使用现有 DOM 按绘图与链接命名空间 URI 读取实际元素和属性，等价前缀与 XML 编码的文件名具有相同语义，注释中的文本不会形成引用。包内 IRI 再按百分号编码解码，`%20` 与空格、`%25` 与字面 `%` 指向同一归档成员；解码后仍限于 `Pictures/` 内的合法相对路径，未引用过滤和路径约束不变。两条路径共用同一套格式集合（png/jpg/jpeg/gif/bmp/tiff/webp/svg）、20 张数量上限、单张 8 MiB 与合计 16 MiB 预算、2 KiB 装饰图标跳过，以及「N 张内嵌图片」提示；整个归档（含未引用资源）仍受既有解压与图片预算约束。ODF 生产者可能不写扩展名，被引用的无扩展名条目按魔数识别为上述格式；识别不出（如 EMF/WMF）的插图计数并在 warning 中明示「未纳入图片分析」，正文为空且只剩不支持插图时明确报错，不再静默丢弃。OOXML 媒体目录中的音视频（WAV/MP3/MP4 等扩展名及 RIFF/WAVE 魔数）不计作插图。视觉消费者仅接纳 PNG/JPEG/GIF/WebP：SVG/BMP/TIFF 插图会提取但提示「不支持视觉分析」，正文为空且只有这类插图时明确报错，不进入 `requiresVision`。

`parseOfficeFile` 用 officeparser 的 AST 分别生成 Markdown（含 YAML 元数据块，输出文本不变）与纯文本（默认不含元数据）来判断是否有正文；元数据块、空表标记与图片引用不算正文，真实单元格文字、数字和 0 算正文，带数据的图表附件也算正文。图表节点已有的系列、分类和数值文本会实际进入交付正文，分类按各系列保留，不与普通段落互相覆盖。ODS 只有 `office:value`、没有实际显示文字的数值单元格先补为同一 AST 文本表示，缺少显示段落或段落为空都不能把 0 当成空单元格；已有格式化显示文字、纯图片单元格和真正空白保持原行为。纯图 ODT/ODS 因此进入 `requiresVision` 或明确拒绝分支，聊天入口在视觉关闭时拒绝，知识库沿用只收文字契约。

## ODF 计费与依赖耦合

`validateOdfExpansion` 保留全局 50,000 次列循环、100,000 XML/展开节点、8 MiB XML、8,388,608 UTF-16 展开文本单位及深度 128 上限。DOM 构建的 warning/error/fatalError 都拒绝，并归一为固定中文 XML 损坏提示；命名空间检查和后续预算计费继续执行。同步 DOM 工作不能靠 JavaScript 超时强行中断，节点/深度检查也不是 DOM 原生内存的硬上限。

空白 ODS 尾行可使用当前依赖的常量工作例外；多个空段落会产生换行，不能当作空行略过。没有实际显示文字的数值单元格及其重复展开同样计入节点与文本预算，正文生成与预算共用同一判断。`draw:frame` 仍保守计费，即使当前 producer 对 bare frame 不输出行。`text:s` 的子文本探针说明当前 producer 忽略该非法子结构，只输出指定空格，不能据此承诺非法结构的保真支持。

主 `content.xml` / `styles.xml` 不作为图表附件计费，但其 XML/表格/正文仍计费。主文档带 `chart` 命名空间不等于图表附件；实际嵌入对象采用依赖的 basename/suffix 解析并检查重复引用。图表属性值、名称、数据集×标签广播和保留副本纳入共享预算；ODS 图表范围引用、ODF 内嵌 OOXML 图表继续明确拒绝。

升级锁定的 `officeparser` 时，应同时重跑真实 producer 回归：`text:s`、换行/bare frame、主文档与嵌入图表、对象路径解析、数值和多工作表输出。不能只按 XML 标签名更新成本模型，也不能以改变预算来掩盖兼容问题。

## 验收来源与剩余限制

`odf-expansion.test.ts` 用构造的小型 ODF 字节调用真实 `OfficeParser.parseOffice` 和 `parseFile`，另在有界子进程中测量合成两工作表的 50,000 列边界（并拒绝 50,001）。它记录单次耗时和最大 RSS，不是生产吞吐基准。现有 `office-611` 文件的来源另见其 fixture README；任何合成探针都不代表真实大型业务工作簿验收。

#615 已完成原范围的真实公开语料预算与严格 XML 策略核验，见 [四份政府 ODS 的来源、哈希和测量](research/2026-10-18-odf-real-corpus.md)。四份原件均未成功转换；其中暴露的高物理列量文件在 DOM 分配前增加列预算计费，仍保持原全局上限。测量中的堆溢出与拒绝记录保留，不能将该票关闭解释为大型业务表格兼容性保证。

遇到拒绝可拆分或用原编辑器另存为 XLSX；另存后仍受本格式的容器和输出预算约束。不自动提升预算；实际业务文件的关键正文、表值和来源仍须核对。
