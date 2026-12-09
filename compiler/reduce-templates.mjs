// Inlined at build time into the pinned checker. Its input is TypeScript's sorted, unique type set.
export function reduceTemplates(types, templates, matches) {
  const heads = new Map();
  const tails = new Map();
  const general = [];
  for (const template of templates) {
    const parts = template.texts;
    const head = parts?.[0] ?? '';
    const tail = parts?.at(-1) ?? '';
    if (!head && !tail) {
      general.push(template);
      continue;
    }
    const suffix = tail.length > head.length;
    const anchor = suffix ? tail : head;
    let trie = suffix ? tails : heads;
    // A shorter necessary anchor only admits extra candidates. Bound storage for very long keys.
    for (let i = 0; i < Math.min(anchor.length, 64); i++) {
      const code = anchor.charCodeAt(suffix ? anchor.length - i - 1 : i);
      let child = trie.get(code);
      if (!child) trie.set(code, (child = new Map()));
      trie = child;
    }
    let bucket = trie.get(-1);
    if (!bucket) trie.set(-1, (bucket = []));
    bucket.push(template);
  }

  const buckets = [];
  const offsets = [];
  function collect(trie, value, suffix) {
    for (let i = 0; i < value.length; i++) {
      trie = trie.get(value.charCodeAt(suffix ? value.length - i - 1 : i));
      if (!trie) break;
      const bucket = trie.get(-1);
      if (bucket) buckets.push(bucket);
    }
  }

  function matched(type) {
    buckets.length = 0;
    if (general.length) buckets.push(general);
    collect(heads, type.value, false);
    collect(tails, type.value, true);
    offsets.length = buckets.length;
    offsets.fill(0);
    // Merge at most 129 sorted buckets lazily: a broad first match must stay an early exit.
    while (buckets.length > 1) {
      let first = 0;
      for (let j = 1; j < buckets.length; j++) {
        if (buckets[j][offsets[j]].id < buckets[first][offsets[first]].id) first = j;
      }
      if (matches(type, buckets[first][offsets[first]++])) return true;
      if (offsets[first] === buckets[first].length) {
        const last = buckets.length - 1;
        buckets[first] = buckets[last];
        offsets[first] = offsets[last];
        buckets.pop();
      }
    }
    if (buckets.length) {
      const remaining = buckets[0];
      for (let j = offsets[0]; j < remaining.length; j++) {
        if (matches(type, remaining[j])) return true;
      }
    }
    return false;
  }

  let keep = types.length;
  for (let i = types.length - 1; i >= 0; i--) {
    const type = types[i];
    if (type.flags & 128 /* TypeFlags.StringLiteral */ && matched(type)) continue;
    types[--keep] = type;
  }
  if (keep) {
    types.copyWithin(0, keep);
    types.length -= keep;
  }
}
