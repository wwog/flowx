import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  FlowxError,
  defineGraphWorkflow,
  type GraphWorkflowSpec,
  type WorkflowDefinition,
  type WorkflowGraphEdge,
  type WorkflowGraphNode,
} from '@flowx/sdk'
import type { FlowxDatabase } from '@flowx/sqlite'
import { nowIso, withTransaction } from '@flowx/sqlite'
import { canonicalJson, sha256 } from './json.ts'

const GRAPH_SUFFIX = '.flowx.json'

export interface DefinitionRecord extends DefinitionSummary {
  /** Canonical graph data for this immutable revision. */
  artifact: string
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
  load(record: DefinitionRecord): WorkflowDefinition
  registerDirectory(directory: string): Array<{ file: string; error: string }>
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
  /** Directory for canvas workflow files. */
  workflowDir?: string
  /** Called after a graph workflow is successfully saved. */
  onGraphSaved?: (record: DefinitionRecord) => void
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function graphRecord(sourcePath: string, source: string, spec: GraphWorkflowSpec): DefinitionRecord {
  defineGraphWorkflow(spec)
  const artifact = canonicalJson(spec)
  return {
    id: spec.id,
    title: spec.title,
    description: spec.description,
    sourcePath,
    sourceHash: sha256(source),
    revision: sha256(artifact),
    artifact,
    createdAt: nowIso(),
  }
}

export class SqliteDefinitions implements DefinitionsService {
  private readonly db: FlowxDatabase
  private readonly cache = new Map<string, { revision: string; definition: WorkflowDefinition }>()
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

  // Renaming leaves the graph and historical titles intact.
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
          WHERE d.source_path GLOB '*${GRAPH_SUFFIX}'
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
             FROM definitions WHERE id = ? AND revision = ? AND source_path GLOB '*${GRAPH_SUFFIX}'`,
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
            WHERE d.id = ? AND d.source_path GLOB '*${GRAPH_SUFFIX}'`,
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

  load(record: DefinitionRecord): WorkflowDefinition {
    const cached = this.cache.get(record.id)
    if (cached?.revision === record.revision) return cached.definition
    const definition = defineGraphWorkflow(JSON.parse(record.artifact))
    if (definition.id !== record.id) throw new Error('graph id does not match its definition')
    this.cache.set(record.id, { revision: record.revision, definition })
    return definition
  }

  private persist(record: DefinitionRecord, clearTitle = false): DefinitionRecord {
    const { id, revision, sourcePath, sourceHash, artifact, title, description, createdAt } = record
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
        .run(id, revision, sourceHash, sourcePath, artifact, title ?? null, description ?? null, createdAt)
      this.db
        .prepare(
          `INSERT INTO definition_current (id, revision) VALUES (?, ?)
           ON CONFLICT(id) DO UPDATE SET revision = excluded.revision`,
        )
        .run(id, revision)
      if (clearTitle) this.db.prepare('DELETE FROM workflow_titles WHERE id = ?').run(id)
    })
    return this.get(id, revision)!
  }

  registerDirectory(directory: string): Array<{ file: string; error: string }> {
    const dir = resolve(directory)
    const errors: Array<{ file: string; error: string }> = []
    const byId = new Map<string, DefinitionRecord[]>()
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith(GRAPH_SUFFIX)) continue
      const file = join(dir, name)
      try {
        const source = readFileSync(file, 'utf8')
        const record = graphRecord(file, source, JSON.parse(source))
        const group = byId.get(record.id) ?? []
        group.push(record)
        byId.set(record.id, group)
      } catch (error) {
        errors.push({ file, error: errorText(error) })
      }
    }
    for (const [id, group] of byId) {
      if (group.length > 1) {
        for (const record of group) {
          errors.push({ file: record.sourcePath, error: `definition id "${id}" is used by multiple workflow files` })
        }
        continue
      }
      const record = group[0]!
      try {
        this.persist(record)
      } catch (error) {
        errors.push({ file: record.sourcePath, error: errorText(error) })
      }
    }
    return errors
  }

  saveGraph(spec: SaveGraphSpec): DefinitionRecord {
    if (typeof spec.id !== 'string' || !spec.id.trim()) {
      throw new FlowxError('INVALID_GRAPH', 'invalid workflow id')
    }
    const existing = this.get(spec.id)
    if (!existing && !/^[A-Za-z][A-Za-z0-9_-]*$/.test(spec.id)) {
      throw new FlowxError('INVALID_GRAPH', 'new workflow ids must start with a letter and contain only letters, digits, "_" or "-"')
    }
    if (!existing && !this.workflowDir) {
      throw new FlowxError('GRAPH_STORAGE_UNAVAILABLE', 'workflowDir is required to create a workflow')
    }
    const file = existing?.sourcePath ?? join(this.workflowDir!, spec.id + GRAPH_SUFFIX)
    if (!existing && existsSync(file)) {
      throw new FlowxError('GRAPH_FILE_EXISTS', `an unregistered workflow file already exists at ${file}`)
    }
    const graph = { nodes: spec.nodes, edges: spec.edges }
    const title = spec.title === undefined ? existing?.title : spec.title
    const description = spec.description === undefined ? existing?.description : spec.description
    const data = {
      id: spec.id,
      ...(title === undefined ? {} : { title }),
      ...(description === undefined ? {} : { description }),
      graph,
    }
    const source = JSON.stringify(data, null, 2) + '\n'
    const next = graphRecord(file, source, data)
    const previous = existsSync(file) ? readFileSync(file, 'utf8') : undefined
    let record: DefinitionRecord
    try {
      writeFileSync(file, source)
      record = this.persist(next, true)
    } catch (error) {
      if (previous === undefined) {
        if (existsSync(file)) unlinkSync(file)
      } else {
        writeFileSync(file, previous)
      }
      throw error
    }
    try {
      this.onGraphSaved?.(record)
    } catch {
      // A listener must not turn a successful save into a failed request.
    }
    return record
  }
}

declare module '@flowx/kernel' {
  interface Context {
    definitions: DefinitionsService
  }
}
