/**
 * Pure normalized path comparison & containment helpers for project-directory workflows.
 */
import * as path from "node:path"

export function pathsEqual(a: string, b: string): boolean {
  const left = path.normalize(a)
  const right = path.normalize(b)
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right
}

export function pathInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel))
}
