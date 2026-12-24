const MONTH = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
const WORDS = new RegExp(`"([^"]*)"?|((?:${MONTH})\\s+\\d{1,2})(?!\\S)|[^\\s"]+`, "g");

/** What to search for: the words, with "words in quotes" and a date like Dec 24 kept together */
export const getWords = (search: string): string[] =>
	Array.from(search.toLowerCase().replace(/[“”„]/g, "\"").matchAll(WORDS), ([word, quoted, date]) =>
		(quoted ?? date?.replace(/\s(\d)$/, " 0$1") ?? word).replace(/\s+/g, " ").trim()
	).filter((word) => word !== "");

/** For events that just happened. The controller searches the log the same way, see get_matcher in controller/eventlog.py */
export const hasWords = (text: string, words: string[]) => words.every((word) => {
	const start = /^[\p{L}\p{N}]/u.test(word) ? "(?:^|[^\\p{L}\\p{N}])(?:0x)?" : "";
	return new RegExp(start + word.replace(/[\^$.*+?()[\]{}|\\/]/g, "\\$&"), "u").test(text.toLowerCase());
});
