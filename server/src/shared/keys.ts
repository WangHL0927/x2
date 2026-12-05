import { ApiError, invalidField } from './errors.ts';

const newline = /[\r\n\u0085\u2028\u2029]/u;

export const tagLimit = 5;

export function normalizeKey(value: string) {
  if (!value.isWellFormed() || value.includes('\0') || newline.test(value)) {
    throw invalidField('tags', '标签无效', 'invalid_tag');
  }
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function textKey(value: string) {
  return normalizeKey(value.toWellFormed().replace(/[\r\n\u0085\u2028\u2029]/gu, ' '));
}

export function normalizeTags(input: unknown, allowEmpty = true) {
  if (!Array.isArray(input) || (!allowEmpty && !input.length)) {
    throw invalidField('tags', '标签无效', 'invalid_tag');
  }
  const tags = [...new Set(input.map((value: unknown) => {
    if (typeof value !== 'string') throw invalidField('tags', '标签无效', 'invalid_tag');
    const tag = normalizeKey(value);
    if (!tag || Array.from(tag).length > 32 || tag.includes(',')) {
      throw invalidField('tags', '标签无效', 'invalid_tag');
    }
    return tag;
  }))];
  if (tags.length > tagLimit) throw invalidField('tags', '标签最多 5 个', 'too_many_tags');
  return tags;
}

export function modelTags(value: unknown) {
  try {
    return normalizeTags(value, false);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return undefined;
  }
}
