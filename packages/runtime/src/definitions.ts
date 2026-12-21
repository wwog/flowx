import { createRequire } from 'node:module'
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import type { z } from 'zod'
import {
  FlowxError,
  analyzeWorkflowGraph,
  type WorkflowDefinition,
  type WorkflowGraph,
  type WorkflowGraphEdge,
  type WorkflowGraphNode,
} from '@flowx/sdk'
import type { FlowxDatabase } from '@flowx/sqlite'
import { nowIso, withTransaction } from '@flowx/sqlite'
import { canonicalJson, sha256 } from './json.ts'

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
  triggersEnabled(id: string): boolean
  setTriggersEnabled(id: string, enabled: boolean): void
  setDisplayTitle(id: string, title: string): void
  get(definitionId: string, revision?: string): DefinitionRecord | undefined
  load(record: DefinitionRecord): AnyWorkflowDefinition
  /** Compile and register one workflow source file. */
  registerSource(sourcePath: string): DefinitionRecord
  /** Compile and register all top-level *.ts files; returns per-file errors. */
  registerDirectory(directory: string): Array<{ file: string; error: string }>
  /**
   * Create or update a linear graph workflow by writing a generated
   * *.ts definition into the configured workflow directory.  Returns the
   * newly registered revision.
   */
  saveGraph(spec: SaveGraphSpec): DefinitionRecord
}

export interface SaveGraphSpec {
  id: string
  title?: string
  description?: string
  nodes: WorkflowGraphNode[]
  edges: WorkflowGraphEdge[]
}

export interface SqliteDefinitionsOptions {
  /** Directory where generated graph workflows are written. */
  workflowDir?: string
  /** Called after a graph workflow is successfully saved. */
  onGraphSaved?: (record: DefinitionRecord) => void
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
  const raw = value as Record<string, unknown>
  if (raw.graph !== undefined) {
    try {
      analyzeWorkflowGraph(raw.graph as WorkflowGraph)
    } catch (error) {
      throw new TypeError(
        `workflow "${definition.id}" has an invalid graph: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }
  if (raw.triggers !== undefined) {
    if (!Array.isArray(raw.triggers)) {
      throw new TypeError(`workflow "${definition.id}" triggers must be an array`)
    }
    raw.triggers.forEach((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new TypeError(`workflow "${definition.id}" triggers[${index}] must be an object`)
      }
      const trigger = entry as Record<string, unknown>
      if (typeof trigger.type !== 'string' || trigger.type.length === 0) {
        throw new TypeError(
          `workflow "${definition.id}" triggers[${index}].type must be a non-empty string`,
        )
      }
      if (trigger.id !== undefined && (typeof trigger.id !== 'string' || trigger.id.length === 0)) {
        throw new TypeError(
          `workflow "${definition.id}" triggers[${index}].id must be a non-empty string when present`,
        )
      }
      try {
        canonicalJson(trigger.config === undefined ? null : trigger.config)
      } catch (error) {
        throw new TypeError(
          `workflow "${definition.id}" triggers[${index}].config must be JSON: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    })
  }
  return definition as AnyWorkflowDefinition
}

export class SqliteDefinitions implements DefinitionsService {
  private readonly db: FlowxDatabase
  private readonly cache = new Map<string, AnyWorkflowDefinition>()
  private readonly workflowDir?: string
  private readonly onGraphSaved?: (record: DefinitionRecord) => void

  constructor(db: FlowxDatabase, options: SqliteDefinitionsOptions = {}) {
    this.db = db
    this.workflowDir = options.workflowDir === undefined ? undefined : resolve(options.workflowDir)
    this.onGraphSaved = options.onGraphSaved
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
    // The switch belongs to the workflow, independent of its source revisions.
    this.db.exec('CREATE TABLE IF NOT EXISTS workflow_titles (id TEXT PRIMARY KEY, title TEXT NOT NULL)')
    this.db.exec('CREATE TABLE IF NOT EXISTS disabled_workflow_triggers (id TEXT PRIMARY KEY)')
  }

  // A display name can also be set for a hand-written script. Historical
  // revisions always retain the title from their original source.
  setDisplayTitle(id: string, title: string): void {
    if (!this.get(id)) throw new FlowxError('DEFINITION_NOT_FOUND', `workflow "${id}" was not found`)
    this.db.prepare('INSERT OR REPLACE INTO workflow_titles (id, title) VALUES (?, ?)').run(id, title)
  }

  triggersEnabled(id: string): boolean {
    return !this.db.prepare('SELECT 1 FROM disabled_workflow_triggers WHERE id = ?').get(id)
  }

  setTriggersEnabled(id: string, enabled: boolean): void {
    if (!this.get(id)) throw new FlowxError('DEFINITION_NOT_FOUND', `workflow "${id}" was not found`)
    const sql = enabled
      ? 'DELETE FROM disabled_workflow_triggers WHERE id = ?'
      : 'INSERT OR IGNORE INTO disabled_workflow_triggers (id) VALUES (?)'
    this.db.prepare(sql).run(id)
  }

  list(): DefinitionSummary[] {
    const rows = this.db
      .prepare(
        `SELECT d.id AS id, d.revision AS revision, d.source_hash AS sourceHash,
                d.source_path AS sourcePath, COALESCE(t.title, d.title) AS title,
                d.description AS description, d.created_at AS createdAt
           FROM definitions d
           JOIN definition_current c ON c.id = d.id AND c.revision = d.revision
           LEFT JOIN workflow_titles t ON t.id = d.id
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
                  d.source_path AS sourcePath, d.artifact AS artifact, COALESCE(t.title, d.title) AS title,
                  d.description AS description, d.created_at AS createdAt
             FROM definitions d
             JOIN definition_current c ON c.id = d.id AND c.revision = d.revision
             LEFT JOIN workflow_titles t ON t.id = d.id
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

  /**
   * Persist a graph workflow as a generated TS source file, compile it and
   * make the new revision current.  Existing workflows keep their source
   * path; a brand-new workflow gets `<workflowDir>/<id>.ts`.
   *
   * The file write is rolled back if compilation/registration fails, so a
   * rejected editor save never corrupts the previous source file.
   */
  saveGraph(spec: SaveGraphSpec): DefinitionRecord {
    if (typeof spec.id !== 'string' || spec.id.length === 0) {
      throw new FlowxError('INVALID_GRAPH', 'workflow id must be a non-empty string')
    }
    const graph: WorkflowGraph = {
      nodes: Array.isArray(spec.nodes) ? spec.nodes : [],
      edges: Array.isArray(spec.edges) ? spec.edges : [],
    }
    // Validates topology and throws FlowxError(INVALID_GRAPH) with a useful
    // message before touching any file.
    analyzeWorkflowGraph(graph)
    if (spec.title !== undefined && typeof spec.title !== 'string') {
      throw new FlowxError('INVALID_GRAPH', 'workflow title must be a string')
    }
    if (spec.description !== undefined && typeof spec.description !== 'string') {
      throw new FlowxError('INVALID_GRAPH', 'workflow description must be a string')
    }

    const existing = this.get(spec.id)
    const title = spec.title ?? existing?.title
    const description = spec.description ?? existing?.description
    let file: string
    if (existing) {
      const existingDefinition = this.load(existing)
      if (existingDefinition.graph === undefined) {
        throw new FlowxError(
          'NOT_A_GRAPH_WORKFLOW',
          `workflow "${spec.id}" is a TS-script workflow; save it in its source file or create a new graph workflow instead`,
        )
      }
      file = existing.sourcePath
    } else {
      if (!this.workflowDir) {
        throw new FlowxError(
          'GRAPH_STORAGE_UNAVAILABLE',
          'flowx-definitions has no workflowDir configured; cannot save new graph workflows',
        )
      }
      if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(spec.id)) {
        throw new FlowxError(
          'INVALID_GRAPH',
          'new workflow ids must start with a letter and contain only letters, digits, "_" or "-"',
        )
      }
      file = join(this.workflowDir, `${spec.id}.ts`)
      if (existsSync(file)) {
        throw new FlowxError(
          'GRAPH_FILE_EXISTS',
          `a workflow source file already exists at ${file} but is not registered`,
        )
      }
    }

    const source = renderGraphSource({
      id: spec.id,
      ...(title === undefined ? {} : { title }),
      ...(description === undefined ? {} : { description }),
      graph,
    })
    const previous = existsSync(file) ? readFileSync(file, 'utf8') : undefined
    writeFileSync(file, source)
    let record: DefinitionRecord
    try {
      record = this.registerSource(file)
    } catch (error) {
      try {
        if (previous === undefined) unlinkSync(file)
        else writeFileSync(file, previous)
      } catch {
        // Keep the original registration error; rollback is best effort.
      }
      throw new FlowxError(
        'INVALID_GRAPH',
        `graph workflow "${spec.id}" could not be compiled: ${errorText(error)}`,
      )
    }
    // The generated source now carries the chosen title.
    this.db.prepare('DELETE FROM workflow_titles WHERE id = ?').run(spec.id)
    try {
      this.onGraphSaved?.(record)
    } catch {
      // A listener must not turn a successful save into a failed request.
    }
    return record
  }
}

function renderGraphSource(spec: {
  id: string
  title?: string
  description?: string
  graph: WorkflowGraph
}): string {
  const graph = JSON.stringify(spec.graph, null, 2)
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n')
  const lines = [
    '// Generated by the flowx visual flow editor.',
    "import { defineGraphWorkflow } from '@flowx/sdk'",
    '',
    'export default defineGraphWorkflow({',
    `  id: ${JSON.stringify(spec.id)},`,
  ]
  if (spec.title !== undefined) lines.push(`  title: ${JSON.stringify(spec.title)},`)
  if (spec.description !== undefined) {
    lines.push(`  description: ${JSON.stringify(spec.description)},`)
  }
  lines.push(`  graph: ${graph},`, '})', '')
  return lines.join('\n')
}

declare module '@flowx/kernel' {
  interface Context {
    definitions: DefinitionsService
  }
}
