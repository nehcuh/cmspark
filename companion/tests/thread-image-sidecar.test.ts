/**
 * Thread image sidecar I/O + Message.attachments.
 * Sidecar path is companion-chosen only: `${msgId}-${n}.${ext}` under `threads/<id>.files/`.
 */
import test, { before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-thread-sidecar-"))

let initDataDir: typeof import("../src/config").initDataDir
let getConfigDir: typeof import("../src/config").getConfigDir
let ThreadManager: typeof import("../src/threads/thread-manager").ThreadManager
let writeImageSidecar: typeof import("../src/threads/image-sidecar").writeImageSidecar
let readImageSidecar: typeof import("../src/threads/image-sidecar").readImageSidecar
let readImageAttachment: typeof import("../src/threads/image-sidecar").readImageAttachment
let deleteSidecarsForMessages: typeof import("../src/threads/image-sidecar").deleteSidecarsForMessages
let copyAttachmentsToThread: typeof import("../src/threads/image-sidecar").copyAttachmentsToThread
let attachmentsDir: typeof import("../src/threads/image-sidecar").attachmentsDir
let removeAttachmentsDir: typeof import("../src/threads/image-sidecar").removeAttachmentsDir

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

// Windows (non-developer mode) cannot create symlinks (EPERM); a directory
// junction needs no privilege and hits the same lstat-isSymbolicLink refusal
// paths under test. chmod is a best-effort no-op on Windows, so POSIX mode-bit
// assertions below are guarded on process.platform.
const linkType = process.platform === "win32" ? "junction" : "dir"

before(async () => {
  process.env.HOME = tempHome
  process.env.CMSPARK_DATA_DIR = path.join(tempHome, ".cmspark-agent")
  delete process.env.DEEPSEEK_API_KEY
  const config = await import("../src/config")
  const tm = await import("../src/threads/thread-manager")
  const sidecar = await import("../src/threads/image-sidecar")
  initDataDir = config.initDataDir
  getConfigDir = config.getConfigDir
  ThreadManager = tm.ThreadManager
  writeImageSidecar = sidecar.writeImageSidecar
  readImageSidecar = sidecar.readImageSidecar
  readImageAttachment = sidecar.readImageAttachment
  deleteSidecarsForMessages = sidecar.deleteSidecarsForMessages
  copyAttachmentsToThread = sidecar.copyAttachmentsToThread
  attachmentsDir = sidecar.attachmentsDir
  removeAttachmentsDir = sidecar.removeAttachmentsDir
  await initDataDir()
})

beforeEach(() => {
  const threadsDir = path.join(getConfigDir(), "threads")
  if (fs.existsSync(threadsDir)) {
    for (const f of fs.readdirSync(threadsDir)) {
      try {
        fs.rmSync(path.join(threadsDir, f), { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }
})

function filesDir(threadId: string): string {
  return attachmentsDir(getConfigDir(), threadId)
}

test("writeImageSidecar writes threads/<id>.files/<msgId>-<n>.<ext> mode 0o600, dir 0o700", () => {
  const tm = new ThreadManager()
  const thread = tm.create("sidecar-write")
  const msg = tm.addMessage(thread.id, {
    thread_id: thread.id,
    role: "user",
    content: "pic",
    attachments: [{
      kind: "image",
      name: "shot.png",
      mime: "image/png",
      sha256: "aa",
      bytes: PNG.length,
      rel: "../../../evil.png",
    }],
  })
  const persisted = tm.getMessages(thread.id)[0]
  assert.ok(persisted.attachments)
  assert.equal(persisted.attachments!.length, 1)
  assert.equal(persisted.attachments![0]!.rel, `${msg.id}-0.png`)
  assert.equal(persisted.attachments![0]!.msg_id, msg.id)
  assert.equal(persisted.attachments![0]!.index, 0)
  assert.notEqual(persisted.attachments![0]!.rel, "../../../evil.png")

  const written = writeImageSidecar(thread.id, msg.id, 0, "image/png", PNG)
  assert.ok(written)
  assert.equal(written.rel, `${msg.id}-0.png`)

  const dir = filesDir(thread.id)
  const filePath = path.join(dir, `${msg.id}-0.png`)
  assert.ok(fs.existsSync(dir), "attachments dir must exist")
  assert.ok(fs.existsSync(filePath), "sidecar file must exist")
  assert.equal(fs.lstatSync(dir).isSymbolicLink(), false)
  assert.ok(fs.lstatSync(dir).isDirectory())
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
    assert.equal(fs.statSync(filePath).mode & 0o777, 0o600)
  }
  assert.deepEqual(fs.readFileSync(filePath), PNG)
})

test("addMessage honors reserved id so pre-written sidecar hydrates", () => {
  const tm = new ThreadManager()
  const thread = tm.create("reserved-id")
  const reserved = `${thread.id}_reserved1`
  const written = writeImageSidecar(thread.id, reserved, 0, "image/png", PNG)
  assert.ok(written)
  const msg = tm.addMessage(thread.id, {
    thread_id: thread.id,
    role: "user",
    content: "pic",
    id: reserved,
    attachments: [{
      kind: "image",
      name: "a.png",
      mime: "image/png",
      sha256: "aa",
      bytes: PNG.length,
    }],
  })
  assert.equal(msg.id, reserved)
  assert.equal(msg.attachments![0]!.rel, `${reserved}-0.png`)
  assert.deepEqual(tm.readImageAttachment(thread.id, msg.attachments![0]!), PNG)
})

test("readImageSidecar / readImageAttachment: companion names work; forged ../ rel returns null", () => {
  const tm = new ThreadManager()
  const thread = tm.create("sidecar-read")
  const msg = tm.addMessage(thread.id, {
    thread_id: thread.id,
    role: "user",
    content: "pic",
  })
  const written = writeImageSidecar(thread.id, msg.id, 0, "image/png", PNG)
  assert.ok(written)

  assert.deepEqual(readImageSidecar(thread.id, msg.id, 0, "image/png"), PNG)
  assert.deepEqual(readImageSidecar(thread.id, written.rel), PNG)

  const viaMeta = readImageAttachment(thread.id, {
    kind: "image",
    name: "shot.png",
    mime: "image/png",
    sha256: "aa",
    bytes: PNG.length,
    msg_id: msg.id,
    index: 0,
    rel: written.rel,
  })
  assert.deepEqual(viaMeta, PNG)

  // Never follow client rel as a load path.
  assert.equal(readImageSidecar(thread.id, "../config.json"), null)
  assert.equal(readImageSidecar(thread.id, `../../${msg.id}-0.png`), null)
  assert.equal(readImageSidecar(thread.id, `${msg.id}-0.png/../../../etc/passwd`), null)
  assert.equal(
    readImageAttachment(thread.id, {
      kind: "image",
      name: "x",
      mime: "image/png",
      sha256: "aa",
      bytes: 1,
      rel: "../../../etc/passwd",
    }),
    null,
  )
  assert.equal(
    readImageAttachment(thread.id, {
      kind: "image",
      name: "x",
      mime: "image/png",
      sha256: "aa",
      bytes: 1,
      msg_id: msg.id,
      index: 0,
      rel: `../${msg.id}-0.png`,
    }),
    null,
  )

  // ThreadManager maps metadata → companion name, not att.rel
  assert.deepEqual(
    tm.readImageAttachment(thread.id, {
      kind: "image",
      name: "shot.png",
      mime: "image/png",
      sha256: "aa",
      bytes: PNG.length,
      msg_id: msg.id,
      index: 0,
      rel: "../../../../tmp/pwn.png",
    }),
    null,
  )
  assert.deepEqual(
    tm.readImageAttachment(thread.id, {
      kind: "image",
      name: "shot.png",
      mime: "image/png",
      sha256: "aa",
      bytes: PNG.length,
      msg_id: msg.id,
      index: 0,
    }),
    PNG,
  )
})

test("delete(threadId) removes .files/; if .files is a symlink, refuse (do not rmSync)", () => {
  const tm = new ThreadManager()
  const thread = tm.create("sidecar-delete")
  const msg = tm.addMessage(thread.id, {
    thread_id: thread.id,
    role: "user",
    content: "pic",
  })
  assert.ok(writeImageSidecar(thread.id, msg.id, 0, "image/png", PNG))
  const dir = filesDir(thread.id)
  assert.ok(fs.existsSync(dir))

  tm.delete(thread.id)
  assert.ok(!fs.existsSync(dir), "hard delete must remove .files/")
  assert.ok(!fs.existsSync(path.join(getConfigDir(), "threads", `${thread.id}.json`)))

  // Symlink refuse: recreate thread, plant .files as a symlink to a victim dir.
  const thread2 = tm.create("sidecar-symlink")
  const msg2 = tm.addMessage(thread2.id, {
    thread_id: thread2.id,
    role: "user",
    content: "x",
  })
  assert.ok(writeImageSidecar(thread2.id, msg2.id, 0, "image/png", PNG))
  const files = filesDir(thread2.id)
  const victim = path.join(tempHome, `victim-${thread2.id}`)
  fs.mkdirSync(victim, { recursive: true })
  const keep = path.join(victim, "keep.txt")
  fs.writeFileSync(keep, "do-not-delete")
  fs.rmSync(files, { recursive: true, force: true })
  fs.symlinkSync(victim, files, linkType)

  assert.equal(removeAttachmentsDir(thread2.id), false)
  tm.delete(thread2.id)
  assert.ok(fs.existsSync(keep), "must not rmSync through a .files symlink")
  assert.equal(fs.readFileSync(keep, "utf-8"), "do-not-delete")
  assert.ok(fs.lstatSync(files).isSymbolicLink(), "refuse leaves the symlink in place")
})

test("deleteMessagesFrom deletes sidecars for removed messages", () => {
  const tm = new ThreadManager()
  const thread = tm.create("sidecar-del-from")
  const msg1 = tm.addMessage(thread.id, {
    thread_id: thread.id,
    role: "user",
    content: "one",
    attachments: [{ kind: "image", name: "a.png", mime: "image/png", sha256: "1", bytes: PNG.length }],
  })
  const msg2 = tm.addMessage(thread.id, {
    thread_id: thread.id,
    role: "user",
    content: "two",
    attachments: [{ kind: "image", name: "b.png", mime: "image/png", sha256: "2", bytes: PNG.length }],
  })
  const msg3 = tm.addMessage(thread.id, {
    thread_id: thread.id,
    role: "user",
    content: "three",
    attachments: [{ kind: "image", name: "c.png", mime: "image/png", sha256: "3", bytes: PNG.length }],
  })
  assert.ok(writeImageSidecar(thread.id, msg1.id, 0, "image/png", PNG))
  assert.ok(writeImageSidecar(thread.id, msg2.id, 0, "image/png", PNG))
  assert.ok(writeImageSidecar(thread.id, msg3.id, 0, "image/png", PNG))

  const dir = filesDir(thread.id)
  assert.equal(tm.deleteMessagesFrom(thread.id, msg2.id), true)
  assert.equal(tm.getMessages(thread.id).length, 1)
  assert.ok(fs.existsSync(path.join(dir, `${msg1.id}-0.png`)), "kept message sidecar remains")
  assert.ok(!fs.existsSync(path.join(dir, `${msg2.id}-0.png`)), "removed message sidecar deleted")
  assert.ok(!fs.existsSync(path.join(dir, `${msg3.id}-0.png`)), "suffix message sidecar deleted")
})

test("deleteSidecarsForMessages unlinks dropped rows (cap-trim calls this; do not write 1000 msgs in CI)", () => {
  const tm = new ThreadManager()
  const thread = tm.create("sidecar-cap")
  const oldMsg = tm.addMessage(thread.id, {
    thread_id: thread.id,
    role: "user",
    content: "old",
    attachments: [{ kind: "image", name: "old.png", mime: "image/png", sha256: "o", bytes: PNG.length }],
  })
  const keepMsg = tm.addMessage(thread.id, {
    thread_id: thread.id,
    role: "user",
    content: "keep",
    attachments: [{ kind: "image", name: "keep.png", mime: "image/png", sha256: "k", bytes: PNG.length }],
  })
  assert.ok(writeImageSidecar(thread.id, oldMsg.id, 0, "image/png", PNG))
  assert.ok(writeImageSidecar(thread.id, keepMsg.id, 0, "image/png", PNG))

  const dir = filesDir(thread.id)
  deleteSidecarsForMessages(thread.id, tm.getMessages(thread.id).filter((m) => m.id === oldMsg.id))
  assert.ok(!fs.existsSync(path.join(dir, `${oldMsg.id}-0.png`)))
  assert.ok(fs.existsSync(path.join(dir, `${keepMsg.id}-0.png`)))

  // addMessage cap-trim path must call deleteSidecarsForMessages (see thread-manager.ts).
  const srcCandidates = [
    path.join(__dirname, "..", "..", "src", "threads", "thread-manager.ts"),
    path.join(__dirname, "..", "src", "threads", "thread-manager.js"),
  ]
  const srcPath = srcCandidates.find((p) => fs.existsSync(p))
  assert.ok(srcPath, "thread-manager source not found for cap-trim comment check")
  assert.match(fs.readFileSync(srcPath, "utf-8"), /deleteSidecarsForMessages[\s\S]{0,40}threadId,\s*dropped/)
})

test("deleteSidecarsForMessages: deleting msg `abc` keeps `abc-1` sidecars (no prefix overmatch)", () => {
  const tm = new ThreadManager()
  const thread = tm.create("sidecar-prefix")
  assert.ok(writeImageSidecar(thread.id, "abc", 0, "image/png", PNG))
  assert.ok(writeImageSidecar(thread.id, "abc-1", 0, "image/png", PNG))

  const dir = filesDir(thread.id)
  deleteSidecarsForMessages(thread.id, [{ id: "abc" }])
  assert.ok(!fs.existsSync(path.join(dir, "abc-0.png")), "own sidecar deleted")
  assert.ok(fs.existsSync(path.join(dir, "abc-1-0.png")), "`abc-` prefix must not match `abc-1` sidecars")
})

test("soft-trash (trash()) does not delete .files/", () => {
  const tm = new ThreadManager()
  const thread = tm.create("sidecar-trash")
  const msg = tm.addMessage(thread.id, {
    thread_id: thread.id,
    role: "user",
    content: "pic",
    attachments: [{ kind: "image", name: "t.png", mime: "image/png", sha256: "t", bytes: PNG.length }],
  })
  assert.ok(writeImageSidecar(thread.id, msg.id, 0, "image/png", PNG))
  const dir = filesDir(thread.id)
  const filePath = path.join(dir, `${msg.id}-0.png`)

  const trashed = tm.trash(thread.id)
  assert.ok(trashed?.trashed_at)
  assert.ok(fs.existsSync(dir), "trash must keep .files/")
  assert.ok(fs.existsSync(filePath))
  assert.deepEqual(readImageSidecar(thread.id, msg.id, 0, "image/png"), PNG)

  // Hard purge of expired trash does remove .files/
  const cutoff = new Date(Date.now() + 40 * 86400_000)
  const purged = tm.purgeExpiredTrash(30, cutoff)
  assert.ok(purged.includes(thread.id))
  assert.ok(!fs.existsSync(dir), "purgeExpiredTrash must remove .files/")
})

test("copyAttachmentsToThread remaps sidecars and dest attachments (fork leftover)", () => {
  const tm = new ThreadManager()
  const src = tm.create("fork-src")
  const dest = tm.create("fork-dest")
  const oldMsg = tm.addMessage(src.id, {
    thread_id: src.id,
    role: "user",
    content: "pic",
    attachments: [
      { kind: "image", name: "a.png", mime: "image/png", sha256: "1", bytes: PNG.length },
      { kind: "image", name: "b.png", mime: "image/png", sha256: "2", bytes: PNG.length },
    ],
  })
  assert.ok(writeImageSidecar(src.id, oldMsg.id, 0, "image/png", PNG))
  assert.ok(writeImageSidecar(src.id, oldMsg.id, 1, "image/png", PNG))

  // Mirror thread.fork: addMessage stamps dest rel/msg_id; then copy bytes.
  const newMsg = tm.addMessage(dest.id, {
    thread_id: dest.id,
    role: "user",
    content: oldMsg.content,
    attachments: oldMsg.attachments,
  })
  const copied = copyAttachmentsToThread(src.id, dest.id, new Map([[oldMsg.id, newMsg.id]]))
  assert.equal(copied, 2)

  const destDir = filesDir(dest.id)
  assert.ok(fs.existsSync(path.join(destDir, `${newMsg.id}-0.png`)))
  assert.ok(fs.existsSync(path.join(destDir, `${newMsg.id}-1.png`)))
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(destDir).mode & 0o777, 0o700)
    assert.equal(fs.statSync(path.join(destDir, `${newMsg.id}-0.png`)).mode & 0o777, 0o600)
  }
  assert.deepEqual(fs.readFileSync(path.join(destDir, `${newMsg.id}-0.png`)), PNG)
  assert.ok(fs.existsSync(path.join(filesDir(src.id), `${oldMsg.id}-0.png`)), "source sidecar remains")

  const destPersisted = tm.getMessages(dest.id)[0]
  assert.equal(destPersisted.attachments!.length, 2)
  assert.equal(destPersisted.attachments![0]!.rel, `${newMsg.id}-0.png`)
  assert.equal(destPersisted.attachments![0]!.msg_id, newMsg.id)
  assert.equal(destPersisted.attachments![1]!.rel, `${newMsg.id}-1.png`)
  assert.equal(destPersisted.attachments![1]!.msg_id, newMsg.id)
  assert.notEqual(destPersisted.attachments![0]!.rel, oldMsg.attachments![0]!.rel)
  assert.deepEqual(tm.readImageAttachment(dest.id, destPersisted.attachments![0]!), PNG)
  assert.deepEqual(tm.readImageAttachment(dest.id, destPersisted.attachments![1]!), PNG)
})

test("copyAttachmentsToThread refuses source/dest .files symlink (no copy through link)", () => {
  const tm = new ThreadManager()
  const src = tm.create("fork-sym-src")
  const dest = tm.create("fork-sym-dest")
  const oldMsg = tm.addMessage(src.id, {
    thread_id: src.id,
    role: "user",
    content: "pic",
    attachments: [{ kind: "image", name: "a.png", mime: "image/png", sha256: "1", bytes: PNG.length }],
  })
  assert.ok(writeImageSidecar(src.id, oldMsg.id, 0, "image/png", PNG))

  const newMsg = tm.addMessage(dest.id, {
    thread_id: dest.id,
    role: "user",
    content: "pic",
    attachments: oldMsg.attachments,
  })

  // Source .files is a symlink → refuse (do not read through planted link).
  const srcFiles = filesDir(src.id)
  const victim = path.join(tempHome, `victim-fork-${src.id}`)
  fs.mkdirSync(victim, { recursive: true })
  fs.writeFileSync(path.join(victim, "keep.txt"), "secret")
  fs.rmSync(srcFiles, { recursive: true, force: true })
  fs.symlinkSync(victim, srcFiles, linkType)
  assert.equal(copyAttachmentsToThread(src.id, dest.id, { [oldMsg.id]: newMsg.id }), 0)
  assert.ok(!fs.existsSync(path.join(filesDir(dest.id), `${newMsg.id}-0.png`)))

  // Restore a real source dir and plant dest .files as a symlink.
  fs.unlinkSync(srcFiles)
  assert.ok(writeImageSidecar(src.id, oldMsg.id, 0, "image/png", PNG))
  const destFiles = filesDir(dest.id)
  const destVictim = path.join(tempHome, `victim-fork-dest-${dest.id}`)
  fs.mkdirSync(destVictim, { recursive: true })
  const planted = path.join(destVictim, `${newMsg.id}-0.png`)
  if (fs.existsSync(destFiles)) fs.rmSync(destFiles, { recursive: true, force: true })
  fs.symlinkSync(destVictim, destFiles, linkType)
  assert.equal(copyAttachmentsToThread(src.id, dest.id, new Map([[oldMsg.id, newMsg.id]])), 0)
  assert.ok(!fs.existsSync(planted), "must not write through dest .files symlink")
  assert.ok(fs.lstatSync(destFiles).isSymbolicLink())
})

test("stampAttachments caps preview_jpeg_b64 at 400K chars; normal length kept as-is", () => {
  const tm = new ThreadManager()
  const thread = tm.create("preview-cap")
  const huge = "a".repeat(500_000)
  const msg = tm.addMessage(thread.id, {
    thread_id: thread.id,
    role: "user",
    content: "pic",
    attachments: [
      { kind: "image", name: "big.png", mime: "image/png", sha256: "1", bytes: PNG.length, preview_jpeg_b64: huge },
      { kind: "image", name: "ok.png", mime: "image/png", sha256: "2", bytes: PNG.length, preview_jpeg_b64: "abc123" },
      { kind: "image", name: "none.png", mime: "image/png", sha256: "3", bytes: PNG.length },
    ],
  })
  const atts = tm.getMessages(thread.id)[0]!.attachments!
  assert.equal(atts.length, 3)
  assert.equal(atts[0]!.preview_jpeg_b64!.length, 400_000)
  assert.equal(atts[0]!.preview_jpeg_b64, huge.slice(0, 400_000))
  assert.equal(atts[1]!.preview_jpeg_b64, "abc123")
  assert.equal(atts[2]!.preview_jpeg_b64, undefined)
  // msg attachment metadata mirrors what was persisted.
  assert.equal(msg.attachments![0]!.preview_jpeg_b64!.length, 400_000)
})

test("thread.fork remaps the stored image bytes to the copied message", () => {
  const tm = new ThreadManager()
  const source = tm.create("fork-with-image")
  const input = tm.addMessage(source.id, {
    thread_id: source.id, role: "user", content: "photo",
    attachments: [{ kind: "image", name: "a.png", mime: "image/png", bytes: PNG.length, sha256: "aa" }],
  })
  assert.ok(writeImageSidecar(source.id, input.id, 0, "image/png", PNG))
  const child = tm.fork(source.id, input.id, "branch")
  assert.notEqual(child.messages[0].id, input.id)
  assert.deepEqual(readImageAttachment(child.thread.id, child.messages[0].attachments![0]), PNG)
})
