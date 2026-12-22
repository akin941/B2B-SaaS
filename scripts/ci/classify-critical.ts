/**
 * Says whether a change touches a critical path.
 * stdin: changed file paths, one per line (a rename contributes its old and its new path).
 * stdout: {"critical": boolean, "matches": [{"path", "pattern"}]}
 * argv[2]: pattern file (default: critical-paths.txt next to this script).
 * Fails closed: a bad pattern file or bad input is an error, never "not critical".
 *
 * Pattern syntax, anchored at the repository root and matched ignoring case:
 * `*` and `?` stay within one segment, `**` + `/` is any number of directories (also none),
 * a trailing `/` + `**` is the directory entry itself (also a symlink or submodule there) and
 * everything below it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Pattern {
  source: string;
  regex: RegExp;
}

function toRegex(glob: string): RegExp {
  const body = glob.replace(/\*\*\/|\/\*\*$|\*\*|\*|\?|[.+^$()|]/g, (token) => {
    switch (token) {
      case '**/':
        return '(?:.*/)?';
      case '/**':
        return '(?:/.*)?';
      case '**':
        return '.*';
      case '*':
        return '[^/]*';
      case '?':
        return '[^/]';
      default:
        return `\\${token}`;
    }
  });
  return new RegExp(`^${body}$`, 'is');
}

function readPatterns(file: string): Pattern[] {
  const patterns: Pattern[] = [];
  for (const [index, line] of readFileSync(file, 'utf8').split('\n').entries()) {
    const source = line.replace(/(^|\s)#.*$/, '').trim();
    if (source === '') continue;
    // Syntax this matcher does not implement would silently match nothing.
    if (/[\s\\[\]{}!"'\p{Cc}]/u.test(source) || source.startsWith('/') || source.endsWith('/')) {
      throw new Error(
        `unparseable pattern on line ${String(index + 1)}: ${JSON.stringify(source)}`,
      );
    }
    patterns.push({ source, regex: toRegex(source) });
  }
  if (patterns.length === 0) throw new Error('the pattern file has no pattern');
  return patterns;
}

async function readPaths(): Promise<string[]> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  const paths = text.split('\n').filter((line) => line !== '');
  for (const path of paths) {
    // A quoted (git's escaping), absolute or dot-segmented path would slip past the patterns.
    if (/\p{Cc}/u.test(path) || /^["/]|(^|\/)\.\.?(\/|$)/.test(path)) {
      throw new Error(`malformed path: ${JSON.stringify(path)}`);
    }
  }
  return paths;
}

try {
  const patterns = readPatterns(process.argv[2] ?? join(import.meta.dirname, 'critical-paths.txt'));
  const matches = (await readPaths()).flatMap((path) => {
    const match = patterns.find(({ regex }) => regex.test(path));
    return match ? [{ path, pattern: match.source }] : [];
  });
  process.stdout.write(`${JSON.stringify({ critical: matches.length > 0, matches })}\n`);
} catch (error) {
  console.error(`classify-critical: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
