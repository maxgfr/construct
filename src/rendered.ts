import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { dirname, join, posix, sep } from "node:path";
import { writeFileAtomic } from "./engine.js";
import { BUNDLE_TITLE } from "./templates.js";

// Which files of a run folder a render wrote.
//
// A render must drop the files it no longer emits (an ADR that was renamed, a
// design/ tree switched off). It used to do that by deleting whole directories,
// and took whatever the user kept in them. The record below is what lets it
// delete exactly what it wrote: a path, and the hash of the bytes put there.
const RECORD = ".construct/rendered.json";

/** The places whose content changes from one render to the next. */
const VARIABLE = ["architecture/decisions", "design", "prd", "requirements/prd", "SRD.md"];

/** Relative path → content, in the order the files are listed to the user. */
export type Tree = Map<string, string>;

const sha256 = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");

/** What earlier renders wrote here, or null when they left no record. */
export function recordedFiles(out: string): Map<string, string> | null {
  try {
    const { files } = JSON.parse(readFileSync(join(out, RECORD), "utf8")) as { files: Record<string, unknown> };
    // The record is a file like any other: a path in it that leaves the run is not ours.
    return new Map(
      Object.entries(files).filter(
        (e): e is [string, string] => typeof e[1] === "string" && posix.normalize(e[0]) === e[0] && !/^(?:\/|\.\.(?:\/|$))/.test(e[0]),
      ),
    );
  } catch {
    return null;
  }
}

/** Whether `rel`, symlinks resolved, stays inside the run folder. */
function inside(out: string, rel: string): boolean {
  let dir = dirname(join(out, rel));
  while (!existsSync(dir)) dir = dirname(dir);
  const root = realpathSync(out);
  const real = realpathSync(dir);
  return real === root || real.startsWith(root + sep);
}

/** Whether a file can be put at `rel`: no folder sits there, and nothing but folders leads to it. */
function writable(out: string, rel: string): boolean {
  let dir = dirname(join(out, rel));
  while (!existsSync(dir)) dir = dirname(dir);
  return statSync(dir).isDirectory() && !lstatSync(join(out, rel), { throwIfNoEntry: false })?.isDirectory();
}

const isFile = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

function filesUnder(out: string, rel: string): string[] {
  const abs = join(out, rel);
  const st = lstatSync(abs, { throwIfNoEntry: false });
  if (!st) return [];
  if (!st.isDirectory()) return [rel];
  return readdirSync(abs)
    .sort()
    .flatMap((name) => filesUnder(out, `${rel}/${name}`));
}

/**
 * Whether a render of an earlier version, which kept no record, may have written
 * `rel`: the SRD.json it left emits that file and, since nothing says whether
 * --merge was passed, a bundle must read like one. An empty tree means that
 * SRD.json cannot be read, so nothing tells the files apart.
 */
function earlierWrote(out: string, rel: string, earlier: Tree): boolean {
  if (rel === "SRD.md") return readFileSync(join(out, rel), "utf8").startsWith(BUNDLE_TITLE);
  return !earlier.size || earlier.has(rel);
}

/**
 * Write `tree` into `out`, then remove what earlier renders wrote and this one
 * does not. Everything is checked before the first byte is written.
 *
 * `earlier` is the tree a render made before this record existed must have
 * written: a file identical to it is ours too. Without a record and without it,
 * the folder has never been rendered, and a file already sitting where the render
 * wants to write is somebody else's.
 *
 * Returns the files left in the places a render manages that it did not write, or
 * that were edited since: they are the user's to keep or delete.
 */
export function writeTree(out: string, tree: Tree, earlier: Tree | null): string[] {
  mkdirSync(out, { recursive: true });
  const recorded = recordedFiles(out);
  const outside = [...tree.keys()].filter((rel) => !inside(out, rel));
  if (outside.length)
    throw new Error(`${outside.join(", ")} would be written outside ${out} (a symbolic link, or an id with a path in it) — nothing was written.`);
  const blocked = [...tree.keys()].filter((rel) => !writable(out, rel));
  if (blocked.length)
    throw new Error(
      `${blocked.join(", ")} cannot be written in ${out}: a file stands where a folder is needed, or a folder where the file goes — nothing was written.`,
    );
  const foreign = [...tree].filter(([rel, content]) => {
    const abs = join(out, rel);
    if (!existsSync(abs) || recorded?.has(rel) || (!recorded && earlier && earlierWrote(out, rel, earlier))) return false;
    return !isFile(abs) || readFileSync(abs, "utf8") !== content;
  });
  if (foreign.length) {
    throw new Error(
      `${foreign.map(([rel]) => rel).join(", ")} already exist(s) in ${out} and construct did not write it — nothing was written. ` +
        `Move the file(s) away, or render into another folder.`,
    );
  }

  const ours = recorded ?? new Map([...(earlier ?? [])].map(([rel, content]) => [rel, sha256(content)]));
  const next = new Map([...tree].map(([rel, content]) => [rel, sha256(content)]));
  const obsolete = [...ours].filter(([rel, hash]) => {
    if (next.has(rel) || !inside(out, rel) || !isFile(join(out, rel))) return false;
    return sha256(readFileSync(join(out, rel))) === hash;
  });

  // The record names the new files before they exist and the old ones until they
  // are gone, so a render cut short is finished by the next one.
  const record = (files: Map<string, string>): void => {
    mkdirSync(dirname(join(out, RECORD)), { recursive: true });
    writeFileAtomic(join(out, RECORD), `${JSON.stringify({ files: Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b))) }, null, 2)}\n`);
  };
  record(new Map([...obsolete, ...next]));
  for (const [rel, content] of tree) {
    mkdirSync(dirname(join(out, rel)), { recursive: true });
    writeFileAtomic(join(out, rel), content);
  }
  for (const [rel] of obsolete) {
    unlinkSync(join(out, rel));
    for (let dir = dirname(rel); dir !== "." && !readdirSync(join(out, dir)).length; dir = dirname(dir)) rmdirSync(join(out, dir));
  }
  record(next);
  return VARIABLE.flatMap((rel) => filesUnder(out, rel)).filter((rel) => !next.has(rel));
}
