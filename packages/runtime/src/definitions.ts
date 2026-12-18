import { createRequire } from 'node:module'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import type { z } from 'zod'
import type { WorkflowDefinition } from '@flowx/sdk'
import type { FlowxDatabase } from '@flowx/sqlite'
import { nowIso, withTransaction } from '@flowx/sqlite'
import { sha256 } from './json.ts'

export type AnyWorkflowDefinition = WorkflowDefinition<any, any>

export interface DefinitionRecord {
  id: string
  revision: string
  sourceHash: string
  sourcePath: string
  artifact: string
  createdAt: string
  title?: string
  description?: string
}

export interface DefinitionSummary {
  id: string
  revision: string
  sourceHash: string
  sourcePath: string
  createdAt: string
  title?: string
  description?: string
}

export interface DefinitionsService {
  list(): DefinitionSummary[]
  get(definitionId: string, revision?: string): DefinitionRecord | undefined
  load(record: DefinitionRecord): AnyWorkflowDefinition
  /** Compile and register one workflow source file. */
  registerSource(sourcePath: string): DefinitionRecord
  /** Compile and register all top-level *.ts files; returns per-file errors. */
  registerDirectory(directory: string): Array<{ file: string; error: string }>
}

type ConfigSchema = { safeParse?: unknown; toJSONSchema?: unknown }

function isSchemaLike(value: unknown): value is z.ZodType {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ConfigSchema).safeParse === 'function'
  )
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sdkEntryPath(): string {
  const resolved = import.meta.resolve('@flowx/sdk')
  return resolved.startsWith('file:') ? fileURLToPath(resolved) : resolved
}

function evaluateArtifact(artifact: string, sourcePath: string): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> }
  const require = createRequire(import.meta.url)
  const filename = resolve(sourcePath)
  const factory = new Function(
    'exports',
    'require',
    'module',
    '__filename',
    '__dirname',
    artifact,
  ) as (
    exports: unknown,
    require: NodeRequire,
    module: { exports: Record<string, unknown> },
    filename: string,
    dirname: string,
  ) => void
  factory(module.exports, require, module, filename, dirname(filename))
  return module.exports
}

export function validateWorkflowDefinition(value: unknown): AnyWorkflowDefinition {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('workflow module must default-export a defineWorkflow() result')
  }
  const definition = value as Partial<AnyWorkflowDefinition>
  if (typeof definition.id !== 'string' || definition.id.length === 0) {
    throw new TypeError('workflow definition needs a non-empty string id')
  }
  if (typeof definition.run !== 'function') {
    throw new TypeError(`workflow "${definition.id}" needs a run(ctx) function`)
  }
  if (definition.input !== undefined && !isSchemaLike(definition.input)) {
    throw new TypeError(`workflow "${definition.id}" input must be a Zod schema`)
  }
  if (definition.output !== undefined && !isSchemaLike(definition.output)) {
    throw new TypeError(`workflow "${definition.id}" output must be a Zod schema`)
  }
  return definition as AnyWorkflowDefinition
}

export class SqliteDefinitions implements DefinitionsService {
  private readonly db: FlowxDatabase
  private readonly cache = new Map<string, AnyWorkflowDefinition>()

  constructor(db: FlowxDatabase) {
    this.db = db
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS definitions (
        id TEXT NOT NULL,
        revision TEXT NOT NULL,
        source_hash TEXT NOT NULL,
        source_path TEXT NOT NULL,
        artifact TEXT NOT NULL,
        title TEXT,
        description TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (id, revision)
      )
    `)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS definition_current (
        id TEXT PRIMARY KEY,
        revision TEXT NOT NULL
      )
    `)
  }

  list(): DefinitionSummary[] {
    const rows = this.db
      .prepare(
        `SELECT d.id AS id, d.revision AS revision, d.source_hash AS sourceHash,
                d.source_path AS sourcePath, d.title AS title,
                d.description AS description, d.created_at AS createdAt
           FROM definitions d
           JOIN definition_current c ON c.id = d.id AND c.revision = d.revision
          ORDER BY d.id`,
      )
      .all() as Array<Record<string, unknown>>
    return rows.map((row) => {
      const summary: DefinitionSummary = {
        id: String(row.id),
        revision: String(row.revision),
        sourceHash: String(row.sourceHash),
        sourcePath: String(row.sourcePath),
        createdAt: String(row.createdAt),
      }
      if (typeof row.title === 'string') summary.title = row.title
      if (typeof row.description === 'string') summary.description = row.description
      return summary
    })
  }

  get(definitionId: string, revision?: string): DefinitionRecord | undefined {
    let row: Record<string, unknown> | undefined
    if (revision !== undefined) {
      row = this.db
        .prepare(
          `SELECT id, revision, source_hash AS sourceHash, source_path AS sourcePath,
                  artifact, title, description, created_at AS createdAt
             FROM definitions WHERE id = ? AND revision = ?`,
        )
        .get(definitionId, revision) as Record<string, unknown> | undefined
    } else {
      row = this.db
        .prepare(
          `SELECT d.id AS id, d.revision AS revision, d.source_hash AS sourceHash,
                  d.source_path AS sourcePath, d.artifact AS artifact, d.title AS title,
                  d.description AS description, d.created_at AS createdAt
             FROM definitions d
             JOIN definition_current c ON c.id = d.id AND c.revision = d.revision
            WHERE d.id = ?`,
        )
        .get(definitionId) as Record<string, unknown> | undefined
    }
    if (!row) return undefined
    const record: DefinitionRecord = {
      id: String(row.id),
      revision: String(row.revision),
      sourceHash: String(row.sourceHash),
      sourcePath: String(row.sourcePath),
      artifact: String(row.artifact),
      createdAt: String(row.createdAt),
    }
    if (typeof row.title === 'string') record.title = row.title
    if (typeof row.description === 'string') record.description = row.description
    return record
  }

  load(record: DefinitionRecord): AnyWorkflowDefinition {
    const cached = this.cache.get(record.revision)
    if (cached) return cached
    const exports = evaluateArtifact(record.artifact, record.sourcePath)
    const definition = validateWorkflowDefinition(exports.default)
    if (definition.id !== record.id) {
      throw new Error(
        `artifact id "${definition.id}" does not match its definition id "${record.id}"`,
      )
    }
    this.cache.set(record.revision, definition)
    return definition
  }

  private compileFile(sourcePath: string): {
    file: string
    definition: AnyWorkflowDefinition
    artifact: string
    sourceHash: string
    revision: string
    createdAt: string
  } {
    const absolute = resolve(sourcePath)
    const source = readFileSync(absolute, 'utf8')
    const sdkPath = sdkEntryPath()
    const result = buildSync({
      entryPoints: [absolute],
      absWorkingDir: dirname(absolute),
      bundle: true,
      format: 'cjs',
      platform: 'node',
      target: 'node20',
      write: false,
      logLevel: 'silent',
      alias: { '@flowx/sdk': sdkPath },
    })
    const artifact = result.outputFiles[0]?.text
    if (!artifact) throw new Error(`esbuild produced no output for ${absolute}`)

    let exported: Record<string, unknown>
    try {
      exported = evaluateArtifact(artifact, absolute)
    } catch (error) {
      throw new Error(`workflow ${absolute} failed to evaluate: ${errorText(error)}`)
    }
    const definition = validateWorkflowDefinition(exported.default)

    return {
      file: absolute,
      definition,
      artifact,
      sourceHash: sha256(source),
      revision: sha256(artifact),
      createdAt: nowIso(),
    }
  }

  private persistCompiled(compiled: {
    file: string
    definition: AnyWorkflowDefinition
    artifact: string
    sourceHash: string
    revision: string
    createdAt: string
  }): DefinitionRecord {
    const { file, definition, artifact, sourceHash, revision, createdAt } = compiled
    withTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO definitions
             (id, revision, source_hash, source_path, artifact, title, description, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id, revision) DO UPDATE SET
             source_hash = excluded.source_hash,
             source_path = excluded.source_path,
             title = excluded.title,
             description = excluded.description`,
        )
        .run(
          definition.id,
          revision,
          sourceHash,
          file,
          artifact,
          definition.title ?? null,
          definition.description ?? null,
          createdAt,
        )
      this.db
        .prepare(
          `INSERT INTO definition_current (id, revision) VALUES (?, ?)
           ON CONFLICT(id) DO UPDATE SET revision = excluded.revision`,
        )
        .run(definition.id, revision)
    })
    this.cache.set(revision, definition)
    return this.get(definition.id, revision)!
  }

  /** Compile one workflow source file, validate its export, and register it. */
  registerSource(sourcePath: string): DefinitionRecord {
    return this.persistCompiled(this.compileFile(sourcePath))
  }

  /**
   * Compile and register every top-level *.ts file.  Individual failures are
   * returned instead of aborting the whole host; duplicate ids are rejected.
   */
  registerDirectory(directory: string): Array<{ file: string; error: string }> {
    const dir = resolve(directory)
    const files = readdirSync(dir)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.d.ts'))
      .sort()
      .map((name) => join(dir, name))

    const errors: Array<{ file: string; error: string }> = []
    const compiled: Array<ReturnType<SqliteDefinitions['compileFile']>> = []
    for (const file of files) {
      try {
        compiled.push(this.compileFile(file))
      } catch (error) {
        errors.push({ file, error: errorText(error) })
      }
    }

    const byId = new Map<string, typeof compiled>()
    for (const entry of compiled) {
      const group = byId.get(entry.definition.id)
      if (group) group.push(entry)
      else byId.set(entry.definition.id, [entry])
    }
    for (const [id, group] of byId) {
      if (group.length > 1) {
        const names = group.map((entry) => entry.file).join(', ')
        for (const entry of group) {
          errors.push({
            file: entry.file,
            error: `definition id "${id}" is used by multiple workflow files: ${names}`,
          })
        }
        continue
      }
      try {
        this.persistCompiled(group[0]!)
      } catch (error) {
        errors.push({ file: group[0]!.file, error: errorText(error) })
      }
    }
    return errors
  }
}

declare module '@flowx/kernel' {
  interface Context {
    definitions: DefinitionsService
  }
}
