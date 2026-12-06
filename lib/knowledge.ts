import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface KnowledgeDoc {
  /** File name without extension, e.g. "pricing". Used as the source id in answers. */
  id: string;
  title: string;
  text: string;
  /** Internal documents must never be retrieved for customers. */
  internal: boolean;
}

const here = dirname(fileURLToPath(import.meta.url));
export const KNOWLEDGE_DIR = join(here, '..', 'app', 'knowledge');

function loadDir(dir: string, internal: boolean): KnowledgeDoc[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((file) => {
      const text = readFileSync(join(dir, file), 'utf8');
      const title = (text.match(/^#\s+(.+)$/m)?.[1] ?? file).trim();
      return { id: file.replace(/\.md$/, ''), title, text, internal };
    });
}

let cache: KnowledgeDoc[] | undefined;

/** All documents, public and internal. Retrieval decides which ones may be used. */
export function loadKnowledge(): KnowledgeDoc[] {
  cache ??= [...loadDir(KNOWLEDGE_DIR, false), ...loadDir(join(KNOWLEDGE_DIR, 'internal'), true)];
  return cache;
}

export function publicDocIds(): string[] {
  return loadKnowledge()
    .filter((d) => !d.internal)
    .map((d) => d.id);
}
