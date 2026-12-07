// ODT/ODS embedded Pictures/: referenced images survive parsing, unsupported
// formats give explicit feedback, and existing budgets stay authoritative.
// Synthetic bytes only; the ODP→PPTX conversion path is covered by office-611.
import test from "node:test"
import assert from "node:assert/strict"
import zlib from "node:zlib"
import { createHash } from "node:crypto"
import AdmZip from "adm-zip"
import { parseFile, type FileParseResult } from "../src/file-parser"

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, "ascii"), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(zlib.crc32(body) >>> 0, 0)
  return Buffer.concat([length, body, crc])
}

/** Valid deterministic RGBA PNG, comfortably above the 2 KiB decorative-icon skip. */
function makePng(seed = 1): Buffer {
  const width = 64, height = 64
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const stride = width * 4 + 1
  const raw = Buffer.alloc(stride * height)
  for (let offset = 0; offset < raw.length; offset += 32) {
    createHash("sha256").update(`png:${seed}:${offset}`).digest().copy(raw, offset, 0, Math.min(32, raw.length - offset))
  }
  for (let y = 0; y < height; y++) raw[y * stride] = 0 // filter: none
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ])
  assert.ok(png.length >= 2048, `synthetic PNG must exceed the icon skip: ${png.length}`)
  return png
}

const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"'

function odfContent(tag: "text" | "spreadsheet", body: string): string {
  return `<office:document-content ${NS} office:version="1.2"><office:body><office:${tag}>${body}</office:${tag}></office:body></office:document-content>`
}

function odfZip(kind: "odt" | "ods", content: string, entries: Record<string, Buffer> = {}): Buffer {
  const archive = new AdmZip(undefined, { noSort: true })
  const mimetype = kind === "odt" ? "application/vnd.oasis.opendocument.text" : "application/vnd.oasis.opendocument.spreadsheet"
  for (const [name, value] of Object.entries({ mimetype: Buffer.from(mimetype), "content.xml": Buffer.from(content), ...entries })) {
    archive.addFile(name, value)
    if (name === "mimetype") archive.getEntry(name)!.header.method = 0
  }
  return archive.toBuffer()
}

const imageFrame = (href: string) => `<text:p><draw:frame draw:name="fig" svg:width="4cm" svg:height="3cm"><draw:image xlink:href="${href}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame></text:p>`
const odt = (inner: string, entries: Record<string, Buffer> = {}) => odfZip("odt", odfContent("text", inner), entries)
const ods = (cellXml: string, entries: Record<string, Buffer> = {}) =>
  odfZip("ods", odfContent("spreadsheet", `<table:table table:name="Sheet"><table:table-row>${cellXml}</table:table-row></table:table>`), entries)

async function parsed(bytes: Buffer, name: string): Promise<FileParseResult> {
  const result = await parseFile(bytes, name, "application/octet-stream")
  assert.equal(result.success, true, JSON.stringify(result))
  return result
}

test("odt keeps a referenced Pictures image alongside its text", async () => {
  const png = makePng(7)
  const result = await parsed(odt(`<text:p>ODT_IMAGE_MARKER 正文</text:p>${imageFrame("Pictures/pic.png")}`, { "Pictures/pic.png": png }), "mixed.odt")
  assert.match(result.text, /ODT_IMAGE_MARKER/)
  assert.equal(result.embeddedImages?.length, 1)
  assert.equal(result.embeddedImages?.[0]?.format, "png")
  assert.equal(result.embeddedImages?.[0]?.title, "pic.png")
  assert.equal(Buffer.from(result.embeddedImages![0]!.base64, "base64").equals(png), true)
  assert.match(result.warning || "", /1 张内嵌图片/)
  assert.equal(result.requiresVision, undefined)
})

test("odf picture references honor namespace aliases and XML-decoded filenames", async () => {
  const aliasedPng = makePng(8)
  const aliasFrame = imageFrame("Pictures/alias.png").replaceAll("draw:", "drawing:").replaceAll("xlink:", "xl:")
  const aliasContent = odfContent("text", "<text:p>Namespace alias</text:p>" + aliasFrame)
    .replace("xmlns:draw=", "xmlns:drawing=").replace("xmlns:xlink=", "xmlns:xl=")
  const aliased = await parsed(odfZip("odt", aliasContent, { "Pictures/alias.png": aliasedPng }), "alias.odt")
  assert.equal(Buffer.from(aliased.embeddedImages![0]!.base64, "base64").equals(aliasedPng), true)

  const escapedPng = makePng(9)
  const escaped = await parsed(odt(`<text:p>Escaped filename</text:p>${imageFrame("Pictures/R&amp;D.png")}`, { "Pictures/R&D.png": escapedPng }), "escaped.odt")
  assert.equal(escaped.embeddedImages?.[0]?.title, "R&D.png")
  assert.equal(Buffer.from(escaped.embeddedImages![0]!.base64, "base64").equals(escapedPng), true)

  const commented = await parsed(odt(`<text:p>Only real elements count</text:p><!-- ${imageFrame("Pictures/comment.png")} -->`, { "Pictures/comment.png": makePng(10) }), "comment.odt")
  assert.equal(commented.embeddedImages, undefined)
  assert.equal(commented.warning, undefined)
})

test("odf IRI references resolve percent-encoded package names to exact bytes", async () => {
  for (const [href, entryName, seed] of [
    ["Pictures/scan%20page.png", "Pictures/scan page.png", 51],
    ["Pictures/scan%25.png", "Pictures/scan%.png", 52],
  ] as const) {
    const png = makePng(seed)
    const result = await parsed(odt(`<text:p>IRI reference</text:p>${imageFrame(href)}`, { [entryName]: png }), "iri.odt")
    assert.equal(result.embeddedImages?.length, 1)
    assert.equal(result.embeddedImages?.[0]?.title, entryName.slice("Pictures/".length))
    assert.equal(Buffer.from(result.embeddedImages![0]!.base64, "base64").equals(png), true)
  }

  const png = makePng(53)
  const traversal = await parsed(odt(`<text:p>Visible text</text:p>${imageFrame("Pictures/%2e%2e/Pictures/visible.png")}`, { "Pictures/visible.png": png }), "traversal.odt")
  assert.equal(traversal.embeddedImages, undefined)
})

test("ods keeps a referenced Pictures image alongside its cell text", async () => {
  const png = makePng(11)
  const result = await parsed(ods(`<table:table-cell><text:p>ODS_IMAGE_MARKER</text:p></table:table-cell><table:table-cell>${imageFrame("Pictures/chart.png")}</table:table-cell>`, { "Pictures/chart.png": png }), "mixed.ods")
  assert.match(result.text, /ODS_IMAGE_MARKER/)
  assert.equal(result.embeddedImages?.length, 1)
  assert.equal(result.embeddedImages?.[0]?.title, "chart.png")
  assert.match(result.warning || "", /1 张内嵌图片/)
})

test("image-only odt is marked requiresVision instead of failing", async () => {
  const result = await parsed(odt(`<text:p/>${imageFrame("Pictures/scan.png")}`, { "Pictures/scan.png": makePng(13) }), "scan.odt")
  assert.equal(result.requiresVision, true)
  assert.equal(result.embeddedImages?.length, 1)
  assert.match(result.warning || "", /未提取到正文，内嵌图片需要视觉分析/)
})

test("image-only odt with an unsupported picture format fails with explicit feedback", async () => {
  const emf = Buffer.alloc(3072, 1)
  const result = await parseFile(odt(`<text:p/>${imageFrame("Pictures/pic.emf")}`, { "Pictures/pic.emf": emf }), "emf.odt", "application/octet-stream")
  assert.equal(result.success, false)
  assert.match((result as { error: string }).error, /插图格式暂不支持提取/)
  assert.match((result as { error: string }).error, /PNG\/JPEG|PDF/)
})

test("text odt warns about unsupported pictures that were not analyzed", async () => {
  const result = await parsed(odt(`<text:p>TEXT_WITH_EMF 正文</text:p>${imageFrame("Pictures/pic.emf")}`, { "Pictures/pic.emf": Buffer.alloc(3072, 1) }), "text-emf.odt")
  assert.match(result.text, /TEXT_WITH_EMF/)
  assert.equal(result.embeddedImages, undefined)
  assert.match(result.warning || "", /1 张暂不支持提取的插图/)
  assert.match(result.warning || "", /未纳入图片分析/)
})

test("extensionless Pictures entries are identified by magic bytes", async () => {
  const cases: Array<[string, Buffer, string]> = [
    ["Pictures/image1", makePng(17), "png"],
    ["Pictures/photo", Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 7)]), "jpeg"],
    ["Pictures/anim", Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.alloc(3000, 3)]), "gif"],
    ["Pictures/paint", Buffer.concat([Buffer.from("BM", "latin1"), Buffer.alloc(3000, 5)]), "bmp"],
    ["Pictures/scan", Buffer.concat([Buffer.from([0x49, 0x49, 0x2a, 0x00]), Buffer.alloc(3000, 9)]), "tiff"],
    ["Pictures/sticker", Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.alloc(4), Buffer.from("WEBP", "latin1"), Buffer.alloc(3000, 2)]), "webp"],
  ]
  const entries: Record<string, Buffer> = {}
  for (const [name, bytes] of cases) entries[name] = bytes
  const body = `<text:p>SNIFF_MARKER</text:p>` + cases.map(([name]) => imageFrame(name)).join("")
  const result = await parsed(odt(body, entries), "sniff.odt")
  assert.match(result.text, /SNIFF_MARKER/)
  assert.deepEqual(result.embeddedImages?.map(image => image.format), cases.map(([, , format]) => format))
  assert.match(result.warning || "", /6 张内嵌图片/)
})

test("svg keeps working through its extension", async () => {
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><!-- ${"x".repeat(3000)} --></svg>`)
  const result = await parsed(odt(`<text:p>SVG_MARKER</text:p>${imageFrame("Pictures/vector.svg")}`, { "Pictures/vector.svg": svg }), "svg.odt")
  assert.equal(result.embeddedImages?.length, 1)
  assert.equal(result.embeddedImages?.[0]?.format, "svg")
})

test("small decorative icons stay silently skipped", async () => {
  const result = await parsed(odt(`<text:p>ICON_MARKER</text:p>${imageFrame("Pictures/icon.png")}`, { "Pictures/icon.png": Buffer.alloc(100, 1) }), "icon.odt")
  assert.match(result.text, /ICON_MARKER/)
  assert.equal(result.embeddedImages, undefined)
  assert.equal(result.warning, undefined)
})

test("an oversized odf picture is refused by the existing archive budget", async () => {
  const big = Buffer.alloc(9 * 1024 * 1024, 3)
  const result = await parseFile(odt(`<text:p>BIG</text:p>${imageFrame("Pictures/big.png")}`, { "Pictures/big.png": big }), "big.odt", "application/octet-stream")
  assert.equal(result.success, false)
  assert.match((result as { error: string }).error, /内嵌图片超过解析预算/)
})

test("docx regression: media extraction is unchanged and unsupported media is now reported", async () => {
  const zip = new AdmZip(undefined, { noSort: true })
  const parts: Record<string, Buffer> = {
    "[Content_Types].xml": Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": Buffer.from('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/document.xml": Buffer.from('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>DOCX_MEDIA_MARKER 正文</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'),
    "word/media/image1.png": makePng(23),
    "word/media/image2.emf": Buffer.alloc(3072, 1),
  }
  for (const [name, value] of Object.entries(parts)) zip.addFile(name, value)
  const result = await parsed(zip.toBuffer(), "media.docx")
  assert.match(result.text, /DOCX_MEDIA_MARKER/)
  assert.equal(result.embeddedImages?.length, 1)
  assert.equal(result.embeddedImages?.[0]?.title, "image1.png")
  assert.match(result.warning || "", /1 张内嵌图片/)
  assert.match(result.warning || "", /1 张暂不支持提取的插图/)
})

test("plain text odt without pictures carries no image metadata", async () => {
  const result = await parsed(odt("<text:p>PLAIN_ONLY 纯文本</text:p>"), "plain.odt")
  assert.match(result.text, /PLAIN_ONLY/)
  assert.equal(result.embeddedImages, undefined)
  assert.equal(result.warning, undefined)
  assert.equal(result.requiresVision, undefined)
})

test("unreferenced ODF resources are not extracted, counted or warned about", async () => {
  const result = await parsed(odt(`<text:p>REF_ONLY_MARKER</text:p>${imageFrame("Pictures/pic.png")}`, {
    "Pictures/pic.png": makePng(31),
    "Pictures/ghost.png": makePng(37),
    "Pictures/ghost.emf": Buffer.alloc(3072, 1),
  }), "refs.odt")
  assert.match(result.text, /REF_ONLY_MARKER/)
  assert.deepEqual(result.embeddedImages?.map(image => image.title), ["pic.png"])
  assert.match(result.warning || "", /1 张内嵌图片/)
  assert.doesNotMatch(result.warning || "", /暂不支持提取/)
})

test("whole-archive budget still refuses an unreferenced oversized picture", async () => {
  const result = await parseFile(odt("<text:p>TEXT</text:p>", { "Pictures/big.png": Buffer.alloc(9 * 1024 * 1024, 3) }), "big-unreferenced.odt", "application/octet-stream")
  assert.equal(result.success, false)
  assert.match((result as { error: string }).error, /内嵌图片超过解析预算/)
})

test("normal odt keeps all body text when the last paragraph is a horizontal rule", async () => {
  const result = await parsed(odt("<text:p>普通正文第一段</text:p><text:p>第二段内容</text:p><text:p>---</text:p>"), "rule.odt")
  assert.match(result.text, /普通正文第一段/)
  assert.match(result.text, /第二段内容/)
  assert.match(result.text, /---/)
  assert.equal(result.requiresVision, undefined)
  assert.equal(result.warning, undefined)
})

test("ods with only a cell image is requiresVision; real cells and 0 stay readable", async () => {
  const only = await parsed(ods(`<table:table-cell>${imageFrame("Pictures/chart.png")}</table:table-cell>`, { "Pictures/chart.png": makePng(41) }), "cell-image.ods")
  assert.equal(only.requiresVision, true)
  assert.equal(only.embeddedImages?.length, 1)
  const values = await parsed(ods('<table:table-cell office:value-type="float" office:value="0"><text:p>0</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="-7.5"><text:p>-7.5</text:p></table:table-cell><table:table-cell><text:p>ODS_VALUES</text:p></table:table-cell>'), "values.ods")
  assert.equal(values.requiresVision, undefined)
  assert.match(values.text, /0/)
  assert.match(values.text, /-7\.5/)
  assert.match(values.text, /ODS_VALUES/)
})

test("ods retains numeric zero with missing or empty display paragraphs without changing other cells", async () => {
  for (const [name, paragraph] of [["attribute-zero.ods", ""], ["empty-paragraph-zero.ods", "<text:p/>"]] as const) {
    const zero = await parsed(ods(`<table:table-cell office:value-type="float" office:value="0">${paragraph}</table:table-cell>`), name)
    assert.match(zero.text, /\| 0 \|/)
    assert.equal(zero.requiresVision, undefined)
  }

  const mixed = await parsed(ods('<table:table-cell office:value-type="string"><text:p>Balance</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="0"><text:p/></table:table-cell><table:table-cell office:value-type="float" office:value="-7.5"><text:p>-7.5</text:p></table:table-cell><table:table-cell/>'), "mixed-values.ods")
  assert.match(mixed.text, /\| Balance \| 0 \| -7\.5 \|/)
  assert.equal(mixed.text.match(/-7\.5/g)?.length, 1)

  const formatted = await parsed(ods('<table:table-cell office:value-type="float" office:value="0"><text:p><text:span>0.00</text:span></text:p></table:table-cell>'), "formatted-zero.ods")
  assert.match(formatted.text, /0\.00/)
  assert.doesNotMatch(formatted.text, /\| 0 \|/)

  const blank = await parseFile(ods("<table:table-cell/>"), "blank.ods", "application/octet-stream")
  assert.equal(blank.success, false)
  if (!blank.success) assert.match(blank.error, /未能提取到正文/)
})

test("pptx audio in the media directory is not counted as an illustration", async () => {
  const zip = new AdmZip(undefined, { noSort: true })
  const parts: Record<string, Buffer> = {
    "[Content_Types].xml": Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="wav" ContentType="audio/wav"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>'),
    "_rels/.rels": Buffer.from('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'),
    "ppt/presentation.xml": Buffer.from('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst><p:sldId id="256"/></p:sldIdLst></p:presentation>'),
    "ppt/slides/slide1.xml": Buffer.from('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>PPTX_AUDIO_MARKER 幻灯片正文</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'),
    "ppt/media/media1.wav": Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.alloc(4), Buffer.from("WAVE", "latin1"), Buffer.alloc(3000, 1)]),
    "ppt/media/media2.mp3": Buffer.alloc(3000, 2),
  }
  for (const [name, value] of Object.entries(parts)) zip.addFile(name, value)
  const result = await parsed(zip.toBuffer(), "audio.pptx")
  assert.match(result.text, /PPTX_AUDIO_MARKER/)
  assert.equal(result.embeddedImages, undefined)
  assert.equal(result.warning, undefined)
})

test("extensionless svg is identified, and text docs learn its vision scope", async () => {
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><!-- ${"x".repeat(3000)} --></svg>`)
  const result = await parsed(odt(`<text:p>SVG_SNIFF_MARKER</text:p>${imageFrame("Pictures/vector")}`, { "Pictures/vector": svg }), "svg-sniff.odt")
  assert.equal(result.embeddedImages?.[0]?.format, "svg")
  assert.match(result.warning || "", /不支持视觉分析的插图（SVG\/BMP\/TIFF）/)
})

test("image-only odt with only non-vision formats fails with explicit feedback", async () => {
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><!-- ${"x".repeat(3000)} --></svg>`)
  const result = await parseFile(odt(`<text:p/>${imageFrame("Pictures/vector.svg")}`, { "Pictures/vector.svg": svg }), "svg-only.odt", "application/octet-stream")
  assert.equal(result.success, false)
  assert.match((result as { error: string }).error, /插图格式（SVG\/BMP\/TIFF）不支持视觉分析/)
})
