import { isTinyAsrModelId, TINYASR_PACKS } from "../../shared/voice/local-stt-models"

export const meetingLanguages = [
  ["system", "跟随电脑语言"], ["zh-Hans", "中文（简体）"], ["zh-Hant", "中文（繁體）"],
  ["en", "English"], ["ja", "日本語"], ["ko", "한국어"], ["fr", "Français"],
  ["de", "Deutsch"], ["es", "Español"],
] as const

export function meetingLanguagesFor(modelId?: string): ReadonlyArray<readonly [string, string]> {
  if (!isTinyAsrModelId(modelId)) return meetingLanguages
  const codes: readonly string[] = TINYASR_PACKS[modelId].languages
  const all = [...meetingLanguages, ["yue", "粵語"], ["it", "Italiano"], ["pt", "Português"]] as const
  const matches = all.filter(([key]) => codes.includes(key.split("-")[0]))
  const fallback = matches.find(([key]) => key.split("-")[0] === codes[0])?.[1]
  return codes.length > 1 ? [["system", "跟随电脑语言，未匹配时用 " + fallback], ...matches] : matches
}
