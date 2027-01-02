import test from "node:test"
import assert from "node:assert/strict"
import { dictationLanguages, normalizeChatDictationLanguage } from "../src/sidepanel/voice/detect"
import { meetingLanguagesFor } from "../src/sidepanel/voice/meeting-language"
import { localSttBannerCta, mapLocalSttError } from "../src/sidepanel/voice/error-map"
import { TINYASR_MODEL_IDS, TINYASR_PACKS, tinyAsrLanguage } from "../src/shared/voice/local-stt-models"
import { modelProbeErrorLabel } from "../src/sidepanel/voice/whisper-settings-copy"

test("a local language pack only offers decodable chat and meeting languages", () => {
  for (const id of TINYASR_MODEL_IDS) {
    const { options, language } = dictationLanguages(id, "invalid")
    assert.equal(language, options[0][0])
    assert.equal(options.length, TINYASR_PACKS[id].languages.length)
    for (const [locale] of options) {
      assert.equal(normalizeChatDictationLanguage(locale), locale)
      assert.equal(dictationLanguages(id, locale).language, locale)
      assert.ok(tinyAsrLanguage(id, locale))
    }
    const meeting = meetingLanguagesFor(id)
    assert.ok(meeting.length > 0)
    for (const [locale] of meeting) assert.ok(tinyAsrLanguage(id, locale))
  }
  assert.deepEqual(meetingLanguagesFor("tinyasr-zh").map(option => option[0]), ["zh-Hans", "zh-Hant"])
  assert.equal(dictationLanguages("tinyasr-fr-de", "en-US").language, "fr-FR")
  assert.equal(dictationLanguages("small", "en-US").language, "en-US")
  assert.equal(dictationLanguages(undefined, "de-DE").language, "zh-CN")
})

test("language and runtime problems offer a relevant local remedy", () => {
  assert.match(mapLocalSttError("model_language_mismatch").message, /语言包/)
  assert.equal(localSttBannerCta("model_language_mismatch")?.kind, "open_settings")
  assert.match(modelProbeErrorLabel("tinyasr-runtime-missing") ?? "", /重新安装/)
})
