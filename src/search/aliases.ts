// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Thai spellings of English developer terms, for recall queries only.
//
// Thai users write many English dev terms in Thai script (รีแอค for React,
// คอมมิต for commit). ICU splits such a word into pieces that mean nothing,
// so a query in one script never finds a card written in the other. A query
// that holds either form of an entry also searches for the other form.
//
// The list was written for Lomet from general developer vocabulary; it
// borrows from no other list or data set. Selection rule: a term is here
// only if it is a dev term, its English form is not an ordinary English word
// likely to add noise ("go" is left out entirely), and every Thai form is a
// common spelling of at least three code points that is not itself an
// ordinary Thai word. Entries are in folded form (foldForSearch).

/** One term: its English form and its common Thai spellings. */
export interface AliasEntry {
  readonly en: string;
  readonly th: readonly string[];
}

function entry(en: string, ...th: readonly string[]): AliasEntry {
  return Object.freeze({ en, th: Object.freeze(th) });
}

export const ALIASES: readonly AliasEntry[] = Object.freeze([
  // Languages, frameworks and runtimes.
  entry("react", "รีแอค", "รีแอ็ค", "รีแอคท์"),
  entry("react native", "รีแอคเนทีฟ", "รีแอ็คเนทีฟ"),
  entry("next.js", "เน็กซ์เจเอส", "เน็กซ์เจส"),
  entry("vue", "วิวเจเอส"),
  entry("angular", "แองกูลาร์", "แองกิวลาร์"),
  entry("svelte", "สเวลต์", "สเวลท์"),
  entry("node", "โหนด", "โหนดเจเอส"),
  entry("typescript", "ไทป์สคริปต์", "ไทป์สคริปท์"),
  entry("javascript", "จาวาสคริปต์", "จาวาสคริปท์"),
  entry("python", "ไพธอน", "ไพทอน"),
  entry("java", "จาวา"),
  entry("kotlin", "คอตลิน"),
  entry("swift", "สวิฟต์", "สวิฟท์"),
  entry("rust", "รัสต์"),
  entry("flutter", "ฟลัตเตอร์", "ฟลัทเทอร์"),
  entry("expo", "เอ็กซ์โป"),
  entry("php", "พีเอชพี"),
  entry("ruby", "รูบี้", "รูบี"),
  entry("django", "จังโก้", "แจงโก้"),
  entry("laravel", "ลาราเวล"),
  entry("spring boot", "สปริงบูต", "สปริงบู๊ต"),
  entry("tailwind", "เทลวินด์"),
  entry("graphql", "กราฟคิวแอล"),
  entry("webpack", "เว็บแพ็ก", "เว็บแพ็ค"),
  entry("android", "แอนดรอยด์"),
  entry("ios", "ไอโอเอส"),
  entry("html", "เอชทีเอ็มแอล"),
  entry("css", "ซีเอสเอส"),
  entry("sql", "เอสคิวแอล"),
  // Tools and infrastructure.
  entry("git", "กิต", "กิท"),
  entry("github", "กิตฮับ", "กิทฮับ"),
  entry("gitlab", "กิตแล็บ", "กิทแล็บ"),
  entry("github actions", "กิตฮับแอ็กชัน", "กิทฮับแอคชั่น"),
  entry("docker", "ด็อกเกอร์", "ด๊อกเกอร์"),
  entry("docker image", "ด็อกเกอร์อิมเมจ", "ด๊อกเกอร์อิมเมจ"),
  entry("kubernetes", "คูเบอร์เนทีส", "คูเบอร์เนตีส", "คูเบอเนติส"),
  entry("terraform", "เทอร์ราฟอร์ม", "เทอราฟอร์ม"),
  entry("ansible", "แอนซิเบิล"),
  entry("nginx", "เอ็นจิ้นเอ็กซ์", "เอ็นจินเอ็กซ์"),
  entry("redis", "เรดิส"),
  entry("postgres", "โพสต์เกรส", "โพสเกรส"),
  entry("mysql", "มายเอสคิวแอล"),
  entry("mongodb", "มองโกดีบี"),
  entry("sqlite", "เอสคิวไลต์", "เอสคิวไลท์"),
  entry("firebase", "ไฟร์เบส"),
  entry("supabase", "ซูปาเบส", "ซุปเบส"),
  entry("prisma", "พริสม่า", "พริสมา"),
  entry("kafka", "คาฟก้า", "คาฟคา"),
  entry("elasticsearch", "อีลาสติกเสิร์ช"),
  entry("vercel", "เวอร์เซล"),
  entry("cloudflare", "คลาวด์แฟลร์"),
  entry("aws", "เอดับบลิวเอส"),
  entry("azure", "อาซัวร์", "แอชัวร์"),
  entry("figma", "ฟิกม่า", "ฟิกมา"),
  entry("slack", "สแล็ก", "สแลค"),
  entry("jira", "จิร่า"),
  entry("notion", "โนชั่น", "โนชัน"),
  entry("jenkins", "เจนกินส์"),
  entry("linux", "ลินุกซ์", "ลีนุกซ์"),
  entry("ubuntu", "อูบุนตู"),
  entry("npm", "เอ็นพีเอ็ม"),
  entry("eslint", "อีเอสลินต์"),
  entry("postman", "โพสต์แมน", "โพสแมน"),
  entry("vs code", "วีเอสโค้ด"),
  entry("localhost", "โลคอลโฮสต์", "โลคัลโฮสต์"),
  // Common dev verbs and nouns.
  entry("commit", "คอมมิต", "คอมมิท"),
  entry("push", "พุช"),
  entry("pull request", "พูลรีเควสต์", "พูลรีเควส"),
  entry("merge", "เมิร์จ"),
  entry("rebase", "รีเบส"),
  entry("cherry-pick", "เชอร์รี่พิก", "เชอร์รีพิก"),
  entry("stash", "สแตช"),
  entry("branch", "แบรนช์"),
  entry("repo", "รีโป"),
  entry("repository", "รีโพสิทอรี", "รีโพซิทอรี"),
  entry("monorepo", "โมโนรีโป"),
  entry("deploy", "ดีพลอย", "ดีพลอยด์"),
  entry("rollback", "โรลแบ็ก", "โรลแบ็ค"),
  entry("build", "บิลด์", "บิวด์"),
  entry("test", "เทสต์", "เทส"),
  entry("unit test", "ยูนิตเทสต์", "ยูนิตเทส"),
  entry("lint", "ลินต์", "ลินท์"),
  entry("debug", "ดีบัก", "ดีบั๊ก"),
  entry("bug", "บั๊ก"),
  entry("refactor", "รีแฟกเตอร์", "รีแฟคเตอร์"),
  entry("code review", "โค้ดรีวิว"),
  entry("api", "เอพีไอ"),
  entry("endpoint", "เอนด์พอยต์", "เอ็นด์พอยต์", "เอนพอยต์"),
  entry("database", "ดาต้าเบส", "ดาตาเบส"),
  entry("server", "เซิร์ฟเวอร์", "เซิฟเวอร์"),
  entry("cache", "แคช"),
  entry("config", "คอนฟิก", "คอนฟิค"),
  entry("token", "โทเคน", "โทเค็น"),
  entry("framework", "เฟรมเวิร์ก", "เฟรมเวิร์ค"),
  entry("library", "ไลบรารี", "ไลบรารี่"),
  entry("package", "แพ็กเกจ", "แพ็คเกจ", "แพคเกจ"),
  entry("dependency", "ดีเพนเดนซี", "ดีเพนเดนซี่"),
  entry("version", "เวอร์ชัน", "เวอร์ชั่น"),
  entry("release", "รีลีส"),
  entry("hotfix", "ฮอตฟิกซ์", "ฮอทฟิกซ์"),
  entry("migration", "ไมเกรชัน", "ไมเกรชั่น"),
  entry("schema", "สคีมา", "สกีมา"),
  entry("query", "คิวรี", "คิวรี่", "เควรี"),
  entry("script", "สคริปต์", "สคริปท์"),
  entry("function", "ฟังก์ชัน", "ฟังก์ชั่น"),
  entry("component", "คอมโพเนนต์", "คอมโพเนนท์"),
  entry("frontend", "ฟรอนต์เอนด์", "ฟรอนท์เอนด์", "ฟร้อนท์เอนด์"),
  entry("backend", "แบ็กเอนด์", "แบ็คเอนด์", "แบคเอนด์"),
  entry("middleware", "มิดเดิลแวร์"),
  entry("container", "คอนเทนเนอร์"),
  entry("cluster", "คลัสเตอร์"),
  entry("pipeline", "ไปป์ไลน์", "ไพพ์ไลน์"),
  entry("webhook", "เว็บฮุก", "เว็บฮุค"),
  entry("microservice", "ไมโครเซอร์วิส"),
  entry("load balancer", "โหลดบาลานเซอร์"),
  entry("feature flag", "ฟีเจอร์แฟล็ก", "ฟีเจอร์แฟลก"),
  entry("cron job", "ครอนจ็อบ"),
  entry("staging", "สเตจจิ้ง", "สเตจจิง"),
  entry("production", "โปรดักชัน", "โปรดักชั่น"),
]);

/**
 * Extra text to search for: for every entry the folded query names in one
 * script, the entry's forms in the other script. A Thai form names it when
 * it is a substring of the query, except where it only occurs inside a
 * longer Thai form of another entry (thaiNamedEntries); an English form
 * names it only as whole ASCII word(s). Entry order, no duplicates, nothing
 * the query already holds.
 */
export function aliasTerms(foldedQuery: string): readonly string[] {
  // One space between words, so "react  native" names "react native" too.
  const spaced = foldedQuery.split(/\s+/u).join(" ");
  const present = (form: string): boolean =>
    isThaiForm(form) ? spaced.includes(form) : containsPhrase(spaced, form);
  const thaiNamed = thaiNamedEntries(spaced);
  const extra = new Set<string>();
  for (const aliasEntry of ALIASES) {
    const { en, th } = aliasEntry;
    const others = [...(thaiNamed.has(aliasEntry) ? [en] : []), ...(present(en) ? th : [])];
    for (const form of others) {
      if (!present(form)) extra.add(form);
    }
  }
  return [...extra];
}

/**
 * Entries a Thai form of which the query holds. Thai has no spaces between
 * words, so จาวา is a substring of จาวาสคริปต์ and กิต of กิตฮับ. An
 * occurrence that lies wholly inside an occurrence of a longer matched form
 * of another entry does not count, unless the shorter entry's English form is
 * a word of the longer one's (react in react native), since then the longer
 * term is a kind of the shorter one.
 */
function thaiNamedEntries(spaced: string): ReadonlySet<AliasEntry> {
  const matched = ALIASES.flatMap((aliasEntry) =>
    aliasEntry.th.filter((form) => spaced.includes(form)).map((form) => ({ aliasEntry, form })),
  );
  const named = new Set<AliasEntry>();
  for (const shorter of matched) {
    if (named.has(shorter.aliasEntry)) continue;
    const coveringForms = matched
      .filter(
        (longer) =>
          longer.aliasEntry !== shorter.aliasEntry &&
          longer.form !== shorter.form &&
          longer.form.includes(shorter.form) &&
          !containsPhrase(longer.aliasEntry.en, shorter.aliasEntry.en),
      )
      .map((longer) => longer.form);
    if (hasUncoveredOccurrence(spaced, shorter.form, coveringForms)) named.add(shorter.aliasEntry);
  }
  return named;
}

/** Whether `form` occurs in `text` at least once outside every occurrence of `coveringForms`. */
function hasUncoveredOccurrence(
  text: string,
  form: string,
  coveringForms: readonly string[],
): boolean {
  for (let at = text.indexOf(form); at >= 0; at = text.indexOf(form, at + 1)) {
    if (!coveringForms.some((longer) => coversAt(text, longer, form, at))) return true;
  }
  return false;
}

/** Whether an occurrence of `longer` in `text` spans the occurrence of `form` at `at`. */
function coversAt(text: string, longer: string, form: string, at: number): boolean {
  for (let offset = longer.indexOf(form); offset >= 0; offset = longer.indexOf(form, offset + 1)) {
    if (offset <= at && text.startsWith(longer, at - offset)) return true;
  }
  return false;
}

function isThaiForm(form: string): boolean {
  const code = form.codePointAt(0) ?? 0;
  return code >= 0x0e00 && code <= 0x0e7f;
}

/** Whether `phrase` occurs in `text` with no ASCII letter or digit on either side. */
function containsPhrase(text: string, phrase: string): boolean {
  for (let at = text.indexOf(phrase); at >= 0; at = text.indexOf(phrase, at + 1)) {
    if (!isAsciiWordChar(text[at - 1]) && !isAsciiWordChar(text[at + phrase.length])) {
      return true;
    }
  }
  return false;
}

function isAsciiWordChar(char: string | undefined): boolean {
  if (char === undefined) return false;
  return (char >= "a" && char <= "z") || (char >= "0" && char <= "9");
}
