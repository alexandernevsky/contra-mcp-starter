import { isDeepStrictEqual } from 'node:util';

function parsed(text) { try { return JSON.parse(text); } catch { return text; } }
const blocks = (result) => (Array.isArray(result?.content) ? result.content : []);

// Convenient SDK view. Falls back to the whole result instead of dropping text.
export function primaryValue(result) {
  if (result.structuredContent !== undefined) return result.structuredContent;
  // Contra lists resource links before the JSON text. They only point at the same data;
  // callToolRaw and --full still return them. Any other extra block keeps the whole result.
  const main = blocks(result).filter((item) => item?.type !== 'resource_link');
  return main.length === 1 && main[0]?.type === 'text' ? parsed(main[0].text) : result;
}

function describe(item) {
  if (item?.type === 'text') return { value: { type: 'text', value: parsed(item.text) } };
  if (item?.type === 'resource_link') {
    const { _meta, ...link } = item;
    return { value: link };
  }
  if (item?.type === 'resource' && typeof item.resource?.text === 'string') {
    return { value: { type: 'resource', uri: item.resource.uri, text: item.resource.text } };
  }
  return { hidden: true, value: { type: item?.type ?? 'unknown', mimeType: item?.mimeType ?? item?.resource?.mimeType, notShown: true } };
}

// Everything the server returned, in order. `complete` is false when a block
// (an image, a blob, an unknown type) cannot be shown in a terminal.
export function completeValue(result) {
  const items = blocks(result);
  if ((result.content !== undefined && !Array.isArray(result.content)) ||
      items.some((item) => !item || (item.type === 'text' && typeof item.text !== 'string'))) {
    throw new Error('Malformed tool content. Inspect account state before retrying.');
  }
  const { structuredContent } = result;
  const values = items.map((item) => (item.type === 'text' ? parsed(item.text) : undefined));
  if (structuredContent !== undefined && values.every((value) => isDeepStrictEqual(value, structuredContent))) {
    return { complete: true, value: structuredContent };
  }
  if (structuredContent === undefined && items.length === 1 && items[0].type === 'text') return { complete: true, value: values[0] };
  const described = items.map(describe);
  return {
    complete: items.length + (structuredContent === undefined ? 0 : 1) > 0 && !described.some((item) => item.hidden),
    value: { ...(structuredContent === undefined ? {} : { structuredContent }), content: described.map((item) => item.value) },
  };
}

// Server text must not drive the terminal: escape control and bidi override characters.
// Inside JSON output the replacement is an equivalent JSON escape.
export function safeText(text) {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
