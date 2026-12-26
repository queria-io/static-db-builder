import { checkSettings } from "../../../core/settings.js";
import { createRequire } from "node:module";
import type { Language } from "./language.js";
import { normalizer, type Normalize } from "../../../core/normalize.js";
import { callOf } from "../../../core/plugin.js";

export type JapaneseSettings = {
  /** Find words written in kanji by their reading in hiragana. Default: true. */
  readings?: boolean;
  /** Other names of a word. A search for one of them finds rows that contain the word. */
  aliases?: Readonly<Record<string, readonly string[]>>;
};

/** Raise this when a change below can give other answers. */
const version = 1;
const steps: Normalize = ["nfkc", "lowercase"];
const normalize = normalizer(steps);

const kanji = /\p{Script=Han}/u;
const katakana = /^[ァ-ヶー]{2,}$/u;
const hiragana = (text: string) =>
  text.replace(/[ァ-ヶ]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
/** 取り扱い → 取扱い */
const withoutInnerKana = (word: string) =>
  word.replace(/(\p{Script=Han})[ぁ-ゖ]+(?=\p{Script=Han})/gu, "$1");
const continues = [/[\p{Script=Latin}\p{N}]/u, /[ァ-ヶー]/u];

function aliasesOf(aliases: JapaneseSettings["aliases"] = {}) {
  return Object.entries(aliases).map(([word, names]) => {
    const list = Array.isArray(names) ? (names as readonly string[]) : [];
    if (!word.trim() || !list.length || list.some((n) => typeof n !== "string" || !n.trim()))
      throw Error(
        `japanese(): write aliases as { "word": ["other name"] }. Check ${JSON.stringify(word)}`,
      );
    const found = normalize(word);
    const spellings = list
      .map(normalize)
      .flatMap((name) => (katakana.test(name) ? [name, hiragana(name)] : [name]));
    return { found, spellings };
  });
}

/**
 * Whether a text has a word that begins at one of `starts`. 京都 is not in 東京都, and "sdb" is
 * not in "sdbx": letters, digits and katakana continue a word.
 */
function includesWord(text: string, word: string, starts: ReadonlySet<number>) {
  const last = [...word].at(-1)!;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    const continued = continues.some(
      (script) =>
        (script.test(word[0]) && script.test(text[at - 1] ?? "")) ||
        (script.test(last) && script.test(text[at + word.length] ?? "")),
    );
    if (starts.has(at) && !continued) return true;
  }
  return false;
}

async function tokenizer() {
  try {
    const { getTokenizer } = await import("kuromojin");
    const { version } = createRequire(import.meta.url)("kuromojin/package.json");
    return { analyzer: await getTokenizer(), version: version as string };
  } catch (error) {
    if (!["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"].includes((error as { code?: string }).code!))
      throw error;
    throw Error("japanese() needs the kuromojin package. Run npm install -D kuromojin");
  }
}

/**
 * Finds Japanese words by other spellings: character width and case, hiragana for words in
 * katakana or kanji, and okurigana left out. The build needs the kuromojin package. The app does not.
 */
export function japanese(settings: JapaneseSettings = {}): Language {
  checkSettings("japanese()", settings, ["readings", "aliases"]);
  const { readings = true, aliases } = settings;
  const named = aliasesOf(aliases);
  return {
    tag: "ja",
    normalize: steps,
    rules: { name: "japanese", version },
    code: callOf("static-db-builder/engine/pagefind/japanese", "japanese", settings),
    async prepare() {
      const { analyzer, version: kuromojin } = await tokenizer();
      return {
        record: { rules: version, readings, kuromojin },
        spellings(text) {
          const result = new Set<string>();
          const words = analyzer.tokenizeForSentence(text);
          const starts = new Set<number>();
          let at = 0;
          for (const [i, { surface_form: word, reading, pos }] of words.entries()) {
            starts.add(at);
            at += word.length;
            if (katakana.test(word)) result.add(hiragana(word));
            if (!kanji.test(word)) continue;
            const spellings = [withoutInnerKana(word)];
            // 絞り + 込み → 絞込み
            if (pos !== "助詞" && kanji.test(words[i + 1]?.surface_form[0] ?? ""))
              spellings.push(word.replace(/[ぁ-ゖ]+$/u, ""));
            if (readings && reading && reading !== "*") spellings.push(hiragana(reading));
            for (const spelling of spellings) if (spelling !== word) result.add(spelling);
          }
          for (const { found, spellings } of named)
            if (includesWord(text, found, starts)) for (const name of spellings) result.add(name);
          return [...result];
        },
      };
    },
  };
}
