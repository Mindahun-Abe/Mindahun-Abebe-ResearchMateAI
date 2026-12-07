/**
 * Strict Duplicate Matcher
 *
 * Enforces strict scholarly duplicate detection:
 * A pair of records is a duplicate ONLY when BOTH conditions hold:
 *   1. Both records have valid, normalized matching DOIs (e.g. `10.1234/abc`), AND
 *   2. All normalized words in their titles match in sequence (ignoring case,
 *      punctuation, diacritics, and whitespace).
 */

export interface StrictDuplicateCandidate {
  id?: string;
  title?: string | null;
  doi?: string | null;
}

/**
 * Normalizes a DOI string by stripping prefixes (`doi:`, `https://doi.org/`, `http://dx.doi.org/`),
 * trimming surrounding punctuation/whitespace, and lowercasing.
 * Returns an empty string if the value is not a valid `10.xxxx/...` DOI.
 */
export function normalizeStrictDoi(rawDoi?: string | null): string {
  if (!rawDoi) return '';
  const cleaned = String(rawDoi)
    .trim()
    .replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)/i, '')
    .replace(/^[\s.,;:()[\]{}'"]+|[\s.,;:()[\]{}'"]+$/g, '')
    .toLowerCase();

  if (!/^10\.\d{4,9}\/[^\s]+$/.test(cleaned)) {
    return '';
  }
  return cleaned;
}

/**
 * Extracts normalized alphanumeric words from a title in order,
 * stripping diacritics, punctuation, and extra whitespace.
 */
export function extractStrictTitleWords(rawTitle?: string | null): string[] {
  if (!rawTitle) return [];
  const normalized = String(rawTitle)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

  if (!normalized) return [];
  return normalized.split(/\s+/).filter(Boolean);
}

/**
 * Joins normalized title words with single spaces.
 */
export function normalizeStrictTitleKey(rawTitle?: string | null): string {
  return extractStrictTitleWords(rawTitle).join(' ');
}

/**
 * Returns true iff both titles contain at least one word, have the exact same
 * number of words, and every word matches in sequence.
 */
export function areAllTitleWordsSimilar(
  titleA?: string | null,
  titleB?: string | null
): boolean {
  const wordsA = extractStrictTitleWords(titleA);
  const wordsB = extractStrictTitleWords(titleB);
  if (wordsA.length === 0 || wordsA.length !== wordsB.length) {
    return false;
  }
  for (let i = 0; i < wordsA.length; i++) {
    if (wordsA[i] !== wordsB[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Builds a composite strict duplicate key `${doi}::${normalizedTitle}` ONLY when
 * BOTH a valid normalized DOI AND at least one normalized title word are present.
 * Returns `''` if either DOI or title is missing/invalid.
 */
export function buildStrictDuplicateKey(
  article?: StrictDuplicateCandidate | null
): string {
  if (!article) return '';
  const doiKey = normalizeStrictDoi(article.doi);
  if (!doiKey) return '';
  const titleKey = normalizeStrictTitleKey(article.title);
  if (!titleKey) return '';
  return `${doiKey}::${titleKey}`;
}

/**
 * Returns true iff BOTH records share the exact same valid normalized DOI AND
 * all words in their titles match.
 */
export function areStrictDuplicates(
  a?: StrictDuplicateCandidate | null,
  b?: StrictDuplicateCandidate | null
): boolean {
  if (!a || !b) return false;
  const doiA = normalizeStrictDoi(a.doi);
  const doiB = normalizeStrictDoi(b.doi);
  if (!doiA || !doiB || doiA !== doiB) {
    return false;
  }
  return areAllTitleWordsSimilar(a.title, b.title);
}
