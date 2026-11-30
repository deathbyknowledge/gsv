import type {
  AiSkillIndexMode,
  ProcessIdentity,
} from "@humansandmachines/gsv/protocol";
import { accountHomeRepoRef } from "../fs/ripgit/repos";
import { RipgitClient, type RipgitRepoRef } from "../fs/ripgit/client";
import type { KernelContext } from "./context";
import { principalOf } from "./context";
import { BUILTIN_SKILL_NAMES, SYSTEM_SKILLS_ROOT, systemSkillsReader } from "./sys/builtin-skills";

const TEXT_DECODER = new TextDecoder();
const MAX_SKILL_WALK_DEPTH = 4;
const MAX_DESCRIPTION_LENGTH = 220;

export type SkillSourceKind = "system" | "home";

export type SkillSource = {
  kind: SkillSourceKind;
  label: string;
  writable: boolean;
};

export type SkillDocument = {
  id: string;
  name: string;
  description: string;
  aliases: string[];
  parentId?: string;
  depth: number;
  content: string;
  path: string;
  source: SkillSource;
};

export type SkillIndexEntry = Pick<SkillDocument, "id" | "name" | "description" | "source">;

export type SkillValidationResult = {
  ok: true;
  name: string;
  description: string;
} | {
  ok: false;
  errors: string[];
};
type ParsedSkillMetadata = { name: string; description: string; aliases: string[] };
type ParsedFrontmatter = { frontmatter: Map<string, string>; body: string };

type SkillFile = {
  idBase: string;
  fallbackName: string;
  content: string;
  path: string;
  source: SkillSource;
  parentId?: string;
  depth: number;
  idPrefix?: string;
};

type ParsedSkillFile = SkillFile & ReturnType<typeof parseSkillMarkdown>;

type SkillRoot = {
  rootPath: string;
  source: SkillSource;
  idPrefix?: string;
};

type SkillCollectionOptions = {
  includeNested: boolean;
  strictReads?: boolean;
};

const SYSTEM_SKILL_SOURCE: SkillSource = { kind: "system", label: "system", writable: false };

type SkillHomeLayer = {
  identity: ProcessIdentity;
  label: string;
};

type FsReader = {
  readdir(path: string): Promise<string[]>;
  stat(path: string): Promise<{ isFile: boolean; isDirectory: boolean }>;
  readFile(path: string): Promise<string>;
};

export async function collectPromptSkillIndex(
  ctx: KernelContext,
): Promise<SkillIndexEntry[]> {
  const docs = await collectKernelSkillDocuments(ctx, {
    includeNested: false,
    strictReads: true,
  });
  return docs.map(skillIndexEntry);
}

/** The prompt index without any home: the built-ins, which no home read can take away. */
export async function collectSystemSkillIndex(): Promise<SkillIndexEntry[]> {
  return buildSkillDocuments(await collectSystemSkillFiles({ includeNested: false })).map(skillIndexEntry);
}

function skillIndexEntry({ id, name, description, source }: SkillDocument): SkillIndexEntry {
  return { id, name, description, source };
}

export async function collectKernelSkillDocuments(
  ctx: KernelContext,
  options: SkillCollectionOptions = { includeNested: true },
): Promise<SkillDocument[]> {
  const files = await collectSystemSkillFiles(options);

  const ripgit = ctx.env.RIPGIT ? new RipgitClient(ctx.env.RIPGIT) : null;
  const runAsIdentity = principalOf(ctx)?.account;
  if (ripgit && runAsIdentity) {
    files.push(...await collectRipgitRuntimeSkillFiles(
      ripgit,
      resolveSkillHomeLayers(ctx, runAsIdentity),
      options,
    ));
  }

  return buildSkillDocuments(files);
}

export async function collectFilesystemSkillDocuments(
  fs: FsReader,
  ctx: KernelContext,
  identity: ProcessIdentity,
  options: SkillCollectionOptions = { includeNested: true },
): Promise<SkillDocument[]> {
  const roots = filesystemSkillRoots(resolveSkillHomeLayers(ctx, identity));
  const files = await collectSystemSkillFiles(options);
  for (const root of roots) {
    files.push(...await collectFsSkillFiles(fs, root.rootPath, root.source, root.idPrefix, options));
  }
  return buildSkillDocuments(files);
}

export function resolveSkillDocument(
  docs: SkillDocument[],
  rawName: string | undefined,
): { ok: true; doc: SkillDocument } | { ok: false; error: string } {
  const query = normalizeLookup(rawName ?? "");
  if (!query) {
    return { ok: false, error: "skill name is required" };
  }

  const exact = docs.filter((doc) => normalizeLookup(doc.id) === query);
  if (exact.length === 1) {
    return { ok: true, doc: exact[0] };
  }

  const byName = docs.filter((doc) => normalizeLookup(doc.name) === query);
  if (byName.length === 1) {
    return { ok: true, doc: byName[0] };
  }
  if (byName.length > 1) {
    return {
      ok: false,
      error: `ambiguous skill '${rawName}'. Use one of: ${byName.map((doc) => doc.id).join(", ")}`,
    };
  }

  const byAlias = docs.filter((doc) => doc.aliases.some((alias) => normalizeLookup(alias) === query));
  if (byAlias.length === 1) {
    return { ok: true, doc: byAlias[0] };
  }
  if (byAlias.length > 1) {
    return {
      ok: false,
      error: `ambiguous skill alias '${rawName}'. Use one of: ${byAlias.map((doc) => doc.id).join(", ")}`,
    };
  }

  return {
    ok: false,
    error: `skill '${rawName}' not found`,
  };
}

export async function listSkillFiles(
  fs: FsReader,
  doc: SkillDocument,
): Promise<string[]> {
  if (doc.path.endsWith(".md") && !doc.path.endsWith("/SKILL.md")) {
    return [];
  }
  const root = doc.path.endsWith("/SKILL.md")
    ? doc.path.slice(0, -"/SKILL.md".length)
    : doc.path.replace(/\/+$/, "");
  const files: string[] = [];
  await walkFsSupportingFiles(skillReader(fs, doc), root, "", files, 0);
  return files.sort((left, right) => left.localeCompare(right));
}

export function parseSkillMarkdown(content: string, fallbackName: string): ParsedSkillMetadata {
  const { frontmatter, body } = parseFrontmatter(content);
  const name = normalizeSkillName(frontmatter.get("name") ?? fallbackName);
  const description = truncateDescription(
    frontmatter.get("description") ?? firstBodyDescription(body),
  );
  const aliases = parseAliases(frontmatter.get("aliases"));
  return {
    name,
    description,
    aliases,
  };
}

/** Validate the persisted GSV skill contract for authoring and inspection tools. */
export function validateSkillMarkdown(
  content: string,
  expectedName?: string,
): SkillValidationResult {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const errors: string[] = [];

  if (normalized.includes("\0")) {
    errors.push("SKILL.md must be UTF-8 text without NUL bytes");
  }

  if (lines[0] !== "---") {
    return {
      ok: false,
      errors: ["SKILL.md must start with a YAML frontmatter delimiter (`---`)"],
    };
  }

  const closingIndex = lines.indexOf("---", 1);
  if (closingIndex === -1) {
    return {
      ok: false,
      errors: ["SKILL.md frontmatter must end with a delimiter (`---`) on its own line"],
    };
  }

  const frontmatterLines = lines.slice(1, closingIndex);
  const duplicateKeys = ["name", "description"].filter((key) =>
    frontmatterLines.filter((line) => new RegExp(`^${key}:`).test(line)).length > 1
  );
  for (const key of duplicateKeys) {
    errors.push(`frontmatter field '${key}' must appear exactly once`);
  }

  const { frontmatter, body } = parseFrontmatter(normalized);
  const rawName = frontmatter.get("name")?.trim() ?? "";
  const description = (frontmatter.get("description") ?? "").replace(/\s+/g, " ").trim();

  if (!frontmatter.has("name") || !rawName) {
    errors.push("frontmatter field 'name' is required");
  } else {
    if (rawName.length >= 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(rawName)) {
      errors.push("frontmatter field 'name' must be under 64 characters and use lowercase letters, digits, and single hyphens");
    }
    if (expectedName && rawName !== expectedName) {
      errors.push(`frontmatter name '${rawName}' must match skill path name '${expectedName}'`);
    }
  }

  if (!frontmatter.has("description") || !description) {
    errors.push("frontmatter field 'description' is required");
  } else if (description.length > MAX_DESCRIPTION_LENGTH) {
    errors.push(`frontmatter field 'description' must be at most ${MAX_DESCRIPTION_LENGTH} characters`);
  }

  if (!body.trim()) {
    errors.push("SKILL.md must include non-empty workflow instructions after frontmatter");
  }

  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, name: rawName, description };
}

export function renderSkillMarkdown(input: {
  name: string;
  description: string;
  body: string;
}): string {
  const description = input.description.replace(/\s+/g, " ").trim();
  return [
    "---",
    `name: ${input.name}`,
    "description: >",
    `  ${description}`,
    "---",
    "",
    input.body.trim(),
    "",
  ].join("\n");
}

export function renderSkillIndex(
  entries: Pick<SkillIndexEntry, "id" | "description">[],
  mode: Exclude<AiSkillIndexMode, "off"> = "summary",
): string {
  if (entries.length === 0) {
    return [
      "Available skills are top-level only. Use `skills list <skill>` or `skills tree <skill>` to inspect nested skills.",
      "Use `skills show <skill>` before relying on a reusable workflow.",
    ].join("\n");
  }

  const lines = [
    "Available skills are top-level only. Use `skills list <skill>` or `skills tree <skill>` to inspect nested skills.",
    "Use `skills show <skill>` before relying on a reusable workflow.",
    "",
  ];
  for (const entry of entries) {
    lines.push(formatPromptSkillEntry(entry, mode));
  }
  return lines.join("\n");
}

function formatPromptSkillEntry(
  entry: Pick<SkillIndexEntry, "id" | "description">,
  mode: Exclude<AiSkillIndexMode, "off">,
): string {
  return [
    "<skill>",
    `<name>${escapePromptText(entry.id)}</name>`,
    ...(mode === "summary"
      ? [`<description>${escapePromptText(entry.description || "No description.")}</description>`]
      : []),
    "</skill>",
  ].join("\n");
}

/** Built-in skills are read from the deployed bundle, never from a home. */
async function collectSystemSkillFiles(options: SkillCollectionOptions): Promise<ParsedSkillFile[]> {
  return await collectFsSkillFiles(systemSkillsReader, SYSTEM_SKILLS_ROOT, SYSTEM_SKILL_SOURCE, undefined, options);
}

/** The reader that holds a skill's own files: the bundle for a built-in skill. */
export function skillReader<T extends FsReader>(fs: T, doc: Pick<SkillDocument, "source">): FsReader {
  return doc.source.kind === "system" ? systemSkillsReader : fs;
}

async function collectRipgitRuntimeSkillFiles(
  ripgit: RipgitClient,
  homeLayers: SkillHomeLayer[],
  options: SkillCollectionOptions,
): Promise<ParsedSkillFile[]> {
  // Homes are separate repositories, so read them together; layer order still decides precedence.
  const layers = await Promise.all(homeLayers.map((layer) => collectRipgitSkillFiles(
    ripgit,
    accountHomeRepoRef(layer.identity.username),
    "skills.d",
    {
      kind: "home",
      label: layer.label,
      writable: true,
    },
    `${layer.identity.home}/skills.d`,
    undefined,
    options,
  )));

  return layers.flat();
}

function filesystemSkillRoots(
  homeLayers: SkillHomeLayer[],
): SkillRoot[] {
  const roots: SkillRoot[] = [];

  for (const layer of homeLayers) {
    roots.push({
      rootPath: `${layer.identity.home}/skills.d`,
      source: {
        kind: "home",
        label: layer.label,
        writable: true,
      },
    });
  }

  return roots;
}

function resolveSkillHomeLayers(ctx: KernelContext, runAsIdentity: ProcessIdentity): SkillHomeLayer[] {
  const ownerUid = resolveSkillOwnerUid(ctx, runAsIdentity);
  if (ownerUid === runAsIdentity.uid) {
    return [{ identity: runAsIdentity, label: "home" }];
  }

  const entry = ctx.auth.getPasswdByUid(ownerUid);
  if (!entry) {
    return [{ identity: runAsIdentity, label: "home" }];
  }

  const ownerIdentity: ProcessIdentity = {
    uid: entry.uid,
    gid: entry.gid,
    gids: ctx.auth.resolveGids(entry.username, entry.gid),
    username: entry.username,
    home: entry.home,
    cwd: entry.home,
  };

  return [
    { identity: ownerIdentity, label: "user" },
    { identity: runAsIdentity, label: "agent" },
  ];
}

function resolveSkillOwnerUid(ctx: KernelContext, runAsIdentity: ProcessIdentity): number {
  if (ctx.callerOwnerUid !== undefined && Number.isFinite(ctx.callerOwnerUid)) {
    return ctx.callerOwnerUid;
  }

  if (ctx.processId) {
    const ownerUid = ctx.procs.getOwnerUid(ctx.processId);
    if (ownerUid != null) {
      return ownerUid;
    }
  }

  return runAsIdentity.uid;
}

async function collectFsSkillFiles(
  fs: FsReader,
  rootPath: string,
  source: SkillSource,
  idPrefix?: string,
  options: SkillCollectionOptions = { includeNested: true },
): Promise<ParsedSkillFile[]> {
  const files: ParsedSkillFile[] = [];
  await walkFsSkillRoot(
    fs,
    rootPath.replace(/\/+$/, ""),
    "",
    source,
    files,
    undefined,
    0,
    idPrefix,
    options,
  );
  return files;
}

async function walkFsSkillRoot(
  fs: FsReader,
  absolutePath: string,
  relativePath: string,
  source: SkillSource,
  files: ParsedSkillFile[],
  parentId: string | undefined,
  depth: number,
  idPrefix?: string,
  options: SkillCollectionOptions = { includeNested: true },
): Promise<void> {
  if (depth > MAX_SKILL_WALK_DEPTH) {
    return;
  }

  let names: string[];
  try {
    names = await fs.readdir(absolutePath);
  } catch {
    return;
  }

  for (const name of names.sort((left, right) => left.localeCompare(right))) {
    const path = `${absolutePath}/${name}`;
    const rel = relativePath ? `${relativePath}/${name}` : name;
    let stat: { isFile: boolean; isDirectory: boolean };
    try {
      stat = await fs.stat(path);
    } catch {
      continue;
    }
    if (stat.isFile && name.endsWith(".md") && name !== "DESCRIPTION.md" && name !== "SKILL.md") {
      const content = await readFsText(fs, path);
      if (content !== null) {
        const file = createSkillFile({
          fallbackName: fallbackSkillName(rel),
          content,
          path,
          source,
          parentId,
          depth,
          idPrefix,
        });
        if (file) {
          files.push(file);
        }
      }
      continue;
    }
    if (stat.isDirectory) {
      const skillPath = `${path}/SKILL.md`;
      const content = await readFsText(fs, skillPath);
      if (content === null) {
        continue;
      }

      const file = createSkillFile({
        fallbackName: fallbackSkillName(`${rel}/SKILL.md`),
        content,
        path: skillPath,
        source,
        parentId,
        depth,
        idPrefix,
      });
      if (!file) {
        continue;
      }
      files.push(file);

      if (options.includeNested) {
        await walkFsSkillRoot(
          fs,
          `${path}/skills.d`,
          `${rel}/skills.d`,
          source,
          files,
          file.idBase,
          depth + 1,
          idPrefix,
          options,
        );
      }
    }
  }
}

async function collectRipgitSkillFiles(
  ripgit: RipgitClient,
  repo: RipgitRepoRef,
  rootPath: string,
  source: SkillSource,
  virtualRoot: string,
  idPrefix?: string,
  options: SkillCollectionOptions = { includeNested: true },
): Promise<ParsedSkillFile[]> {
  return walkRipgitSkillRoot(
    ripgit,
    repo,
    trimSlashes(rootPath),
    "",
    source,
    trimTrailingSlash(virtualRoot),
    undefined,
    0,
    idPrefix,
    options,
  );
}

async function walkRipgitSkillRoot(
  ripgit: RipgitClient,
  repo: RipgitRepoRef,
  absolutePath: string,
  relativePath: string,
  source: SkillSource,
  virtualRoot: string,
  parentId: string | undefined,
  depth: number,
  idPrefix?: string,
  options: SkillCollectionOptions = { includeNested: true },
): Promise<ParsedSkillFile[]> {
  if (depth > MAX_SKILL_WALK_DEPTH) {
    return [];
  }

  const tree = await readRipgitSkillPath(ripgit, repo, absolutePath, options);
  if (tree.kind !== "tree") {
    return [];
  }

  // Every skill is its own read, so read them together; name order still decides precedence.
  const entries = tree.entries.sort((left, right) => left.name.localeCompare(right.name));
  const collected = await Promise.all(entries.map(async (entry): Promise<ParsedSkillFile[]> => {
    const path = joinPath(absolutePath, entry.name);
    const rel = relativePath ? `${relativePath}/${entry.name}` : entry.name;
    if (entry.type === "blob" && entry.name.endsWith(".md") && entry.name !== "DESCRIPTION.md" && entry.name !== "SKILL.md") {
      const file = await readRipgitSkillPath(ripgit, repo, path, options);
      if (file.kind !== "file") {
        return [];
      }
      const content = decodeTextFile(file.bytes);
      if (content === null) {
        return [];
      }
      const skillFile = createSkillFile({
        fallbackName: fallbackSkillName(rel),
        content,
        path: `${virtualRoot}/${rel}`,
        source,
        parentId,
        depth,
        idPrefix,
      });
      return skillFile ? [skillFile] : [];
    }
    if (entry.type !== "tree") {
      return [];
    }
    const skillPath = joinPath(path, "SKILL.md");
    const file = await readRipgitSkillPath(ripgit, repo, skillPath, options);
    if (file.kind !== "file") {
      return [];
    }
    const content = decodeTextFile(file.bytes);
    if (content === null) {
      return [];
    }

    const skillFile = createSkillFile({
      fallbackName: fallbackSkillName(`${rel}/SKILL.md`),
      content,
      path: `${virtualRoot}/${rel}/SKILL.md`,
      source,
      parentId,
      depth,
      idPrefix,
    });
    if (!skillFile) {
      return [];
    }
    if (!options.includeNested) {
      return [skillFile];
    }
    return [
      skillFile,
      ...await walkRipgitSkillRoot(
        ripgit,
        repo,
        joinPath(path, "skills.d"),
        `${rel}/skills.d`,
        source,
        virtualRoot,
        skillFile.idBase,
        depth + 1,
        idPrefix,
        options,
      ),
    ];
  }));
  return collected.flat();
}

async function readRipgitSkillPath(
  ripgit: RipgitClient,
  repo: RipgitRepoRef,
  path: string,
  options: SkillCollectionOptions,
) {
  if (options.strictReads) {
    return await ripgit.readPath(repo, path);
  }
  return await ripgit.readPath(repo, path).catch(() => ({ kind: "missing" as const }));
}

async function walkFsSupportingFiles(
  fs: FsReader,
  root: string,
  rel: string,
  files: string[],
  depth: number,
): Promise<void> {
  if (depth > MAX_SKILL_WALK_DEPTH) {
    return;
  }
  const path = rel ? `${root}/${rel}` : root;
  let names: string[];
  try {
    names = await fs.readdir(path);
  } catch {
    return;
  }

  for (const name of names.sort((left, right) => left.localeCompare(right))) {
    if (name === "SKILL.md" || name === "skills.d") {
      continue;
    }
    const childRel = rel ? `${rel}/${name}` : name;
    const childPath = `${root}/${childRel}`;
    let stat: { isFile: boolean; isDirectory: boolean };
    try {
      stat = await fs.stat(childPath);
    } catch {
      continue;
    }
    if (stat.isFile) {
      files.push(childRel);
    } else if (stat.isDirectory) {
      await walkFsSupportingFiles(fs, root, childRel, files, depth + 1);
    }
  }
}

async function readFsText(fs: FsReader, path: string): Promise<string | null> {
  try {
    const content = await fs.readFile(path);
    return content.trim().length > 0 ? content : null;
  } catch {
    return null;
  }
}

function createSkillFile(args: Omit<SkillFile, "idBase">): ParsedSkillFile | null {
  const skill = parseSkillMarkdown(args.content, args.fallbackName);
  if (!skill.name) {
    return null;
  }
  return {
    ...args,
    ...skill,
    idBase: args.parentId ? `${args.parentId}/${skill.name}` : skill.name,
  };
}

function buildSkillDocuments(files: ParsedSkillFile[]): SkillDocument[] {
  // Built-in names are reserved: a home skill claiming one, and its nested
  // skills, stay hidden so every process sees the same built-in skill.
  const parsed = files.filter((file) =>
    file.source.kind === "system" || !isBuiltinSkillName(file.idBase.split("/")[0])
  ).sort((left, right) => {
    const source = sourceRank(left.source) - sourceRank(right.source);
    if (source !== 0) {
      return source;
    }
    const label = left.source.label.localeCompare(right.source.label);
    if (label !== 0) {
      return label;
    }
    return left.name.localeCompare(right.name);
  });

  const counts = new Map<string, number>();
  for (const file of parsed) {
    const key = normalizeLookup(file.idBase);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const documents = parsed.map((file) => ({
    file,
    id: skillId(file.idBase, file.source, counts.get(normalizeLookup(file.idBase)) ?? 0),
  }));
  const idsBySourceSkill = new Map<string, string>();
  for (const document of documents) {
    idsBySourceSkill.set(sourceSkillKey(document.file), document.id);
  }

  return documents.map(({ file, id }) => {
    const document: SkillDocument = {
      id,
      name: file.name,
      description: file.description,
      aliases: file.aliases,
      depth: file.depth,
      content: file.content.trimEnd(),
      path: file.path,
      source: file.source,
    };
    if (file.parentId) {
      document.parentId = idsBySourceSkill.get(sourceSkillKey(file, file.parentId)) ?? file.parentId;
    }
    return document;
  });
}

function skillId(name: string, source: SkillSource, count: number): string {
  if (count <= 1) {
    return name;
  }
  return `${normalizeSkillSourceLabel(source.label)}:${name}`;
}

function sourceSkillKey(file: SkillFile, idBase = file.idBase): string {
  return [
    file.source.kind,
    file.source.label,
    file.idPrefix ?? "",
    normalizeLookup(idBase),
  ].join("\0");
}

export function isBuiltinSkillName(name: string): boolean {
  return BUILTIN_SKILL_NAMES.has(normalizeLookup(name));
}

function sourceRank(source: SkillSource): number {
  if (source.kind === "system") return -1;
  switch (source.label) {
    case "home": return 0;
    case "user": return 0;
    case "agent": return 1;
    default: return 2;
  }
}

function parseFrontmatter(content: string): ParsedFrontmatter {
  const frontmatter = new Map<string, string>();
  if (!content.startsWith("---")) {
    return { frontmatter, body: content };
  }

  const end = content.indexOf("\n---", 3);
  if (end === -1) {
    return { frontmatter, body: content };
  }

  const raw = content.slice(3, end);
  const body = content.slice(end + 4).replace(/^\r?\n/, "");
  const lines = raw.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const match = line.match(/^([A-Za-z0-9_.-]+):\s*(.*)$/);
    if (!match) {
      continue;
    }
    const key = match[1];
    const value = match[2].trim();
    if (value === ">" || value === "|") {
      const block: string[] = [];
      while (index + 1 < lines.length && /^(?:\s+|$)/.test(lines[index + 1])) {
        index += 1;
        block.push(lines[index].trim());
      }
      frontmatter.set(key, value === ">" ? block.join(" ") : block.join("\n"));
      continue;
    }
    frontmatter.set(key, unquoteYamlScalar(value));
  }
  return { frontmatter, body };
}

function firstBodyDescription(body: string): string {
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("---")) {
      continue;
    }
    return trimmed;
  }
  return "";
}

function unquoteYamlScalar(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function normalizeSkillName(value: string): string {
  return value.trim().replace(/\s+/g, "-").toLowerCase();
}

function normalizeLookup(value: string): string {
  return value.trim().toLowerCase();
}

function parseAliases(value: string | undefined): string[] {
  if (!value) {
    return [];
  }
  return [...new Set(
    value
      .split(/[,\n]/g)
      .map((alias) => alias.trim())
      .filter((alias) => alias.length > 0),
  )];
}

function escapePromptText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function normalizeSkillSourceLabel(value: string): string {
  return normalizeLookup(value).replace(/[^a-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "") || "home";
}

function truncateDescription(value: string): string {
  const oneLine = value.replace(/\s+/g, " ").trim();
  if (oneLine.length <= MAX_DESCRIPTION_LENGTH) {
    return oneLine;
  }
  return `${oneLine.slice(0, MAX_DESCRIPTION_LENGTH - 3).trimEnd()}...`;
}

function fallbackSkillName(path: string): string {
  const parts = path.split("/").filter(Boolean);
  if (parts.at(-1) === "SKILL.md" && parts.length >= 2) {
    return parts[parts.length - 2];
  }
  const last = parts.at(-1) ?? "skill";
  return last.replace(/\.md$/i, "");
}

function decodeTextFile(bytes: Uint8Array): string | null {
  for (const byte of bytes) {
    if (byte === 0) {
      return null;
    }
  }
  const text = TEXT_DECODER.decode(bytes).trim();
  return text.length > 0 ? text : null;
}

function joinPath(base: string, child: string): string {
  const normalizedBase = trimSlashes(base);
  const normalizedChild = trimSlashes(child);
  if (!normalizedBase) {
    return normalizedChild;
  }
  if (!normalizedChild) {
    return normalizedBase;
  }
  return `${normalizedBase}/${normalizedChild}`;
}

function trimSlashes(path: string): string {
  return path.trim().replace(/^\/+|\/+$/g, "");
}

function trimTrailingSlash(path: string): string {
  return path.replace(/\/+$/g, "");
}
