import { randomUUID } from 'node:crypto'
import {
  accessSync, chmodSync, constants, copyFileSync, existsSync, linkSync, lstatSync,
  readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
  FlowxError,
  defineGraphWorkflow,
  parseWorkflowCanvas,
  type GraphWorkflowSpec,
  type WorkflowDefinition,
  type WorkflowGraph,
  type WorkflowGraphEdge,
  type WorkflowGraphNode,
} from '@flowx/sdk'
import type { FlowxDatabase } from '@flowx/sqlite'
import { nowIso, withTransaction } from '@flowx/sqlite'
import { canonicalJson, sha256 } from './json.ts'

const GRAPH_SUFFIX = '.flowx.json'

// Never truncate a published canvas. A new name must also reject a competing create.
function publishSource(file: string, source: string, replaceMode?: number) {
  const temp = join(dirname(file), `.${randomUUID()}.tmp`)
  if (replaceMode !== undefined) accessSync(file, constants.W_OK)
  try {
    writeFileSync(temp, source, { flag: 'wx', mode: replaceMode, flush: true })
    if (replaceMode !== undefined) {
      chmodSync(temp, replaceMode)
      return renameSync(temp, file)
    }
    try { linkSync(temp, file) }
    catch (error) {
      // Removable volumes may not support hard links. Still never overwrite.
      if (!['ENOTSUP', 'EPERM', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      copyFileSync(temp, file, constants.COPYFILE_EXCL)
    }
  } finally {
    // A cleanup failure must not undo a successful publication in SQLite.
    try { if (existsSync(temp)) unlinkSync(temp) }
    catch (error) { console.warn('Cannot remove staged workflow', temp, error) }
  }
}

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

export interface TriggerPause {
  kind: 'app' | 'plugin'
  name: string
}

export interface DefinitionsService {
  list(): DefinitionSummary[]
  /** Stable across saves and restarts, retired when the workflow is deleted. */
  instanceId(id: string): string | undefined
  /** Counts and a bounded, metadata-only sample. A zero limit requests counts alone. */
  catalog?(query: string, limit: number): {
    total: number
    workflows: { id: string; title: string | null; triggersEnabled: boolean }[]
  }
  triggersEnabled(id: string): boolean
  setTriggersEnabled(id: string, enabled: boolean): void
  pauseTriggers(id: string, source: TriggerPause): void
  triggerPauses(): Map<string, TriggerPause & { reminded: boolean }>
  takeTriggerReminder(id: string): boolean
  setDisplayTitle(id: string, title: string): void
  get(definitionId: string, revision?: string): DefinitionRecord | undefined
  load(record: DefinitionRecord): WorkflowDefinition
  registerDirectory(directory: string): Array<{ file: string; error: string }>
  saveGraph(spec: SaveGraphSpec, options?: { disableTriggers?: boolean }): DefinitionRecord
  /** Pin a run-only revision without publishing a canvas or enabling triggers. */
  archiveBuiltin(spec: GraphWorkflowSpec): DefinitionRecord
  archiveTemporary(graph: WorkflowGraph): DefinitionRecord
  cloneGraph(id: string): DefinitionRecord
  importGraph(spec: GraphWorkflowSpec): DefinitionRecord
  deleteGraph(id: string): void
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
  onGraphDeleted?: (id: string) => void
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function graphRecord(sourcePath: string, source: string, spec: GraphWorkflowSpec): DefinitionRecord {
  parseWorkflowCanvas(spec)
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

const currentDefinitions = `FROM definition_current c
  JOIN definitions d ON d.id=c.id AND d.revision=c.revision
  LEFT JOIN workflow_titles t ON t.id=c.id`
const metadata = `d.id, d.revision, d.source_hash AS sourceHash, d.source_path AS sourcePath,
  d.description, d.created_at AS createdAt`

function summary(row: Record<string, unknown>): DefinitionSummary {
  return {
    id: String(row.id), revision: String(row.revision), sourceHash: String(row.sourceHash),
    sourcePath: String(row.sourcePath), createdAt: String(row.createdAt),
    ...(typeof row.title === 'string' && { title: row.title }),
    ...(typeof row.description === 'string' && { description: row.description }),
  }
}

export class SqliteDefinitions implements DefinitionsService {
  private readonly db: FlowxDatabase
  private readonly cache = new Map<string, { revision: string; definition: WorkflowDefinition }>()
  private readonly workflowDir?: string
  private readonly onGraphSaved?: (record: DefinitionRecord) => void
  private readonly onGraphDeleted?: (id: string) => void

  constructor(db: FlowxDatabase, options: SqliteDefinitionsOptions = {}) {
    this.db = db
    this.workflowDir = options.workflowDir === undefined ? undefined : resolve(options.workflowDir)
    this.onGraphSaved = options.onGraphSaved
    this.onGraphDeleted = options.onGraphDeleted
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
    this.db.exec(`CREATE TABLE IF NOT EXISTS workflow_instances (
      id TEXT PRIMARY KEY REFERENCES definition_current(id) ON DELETE CASCADE,
      instance_id TEXT NOT NULL
    )`)
    // The switch belongs to the workflow, independent of its source revisions.
    this.db.exec('CREATE TABLE IF NOT EXISTS workflow_titles (id TEXT PRIMARY KEY, title TEXT NOT NULL)')
    this.db.exec('CREATE TABLE IF NOT EXISTS disabled_workflow_triggers (id TEXT PRIMARY KEY)')
    this.db.exec(`CREATE TABLE IF NOT EXISTS workflow_trigger_pauses (
      id TEXT PRIMARY KEY REFERENCES disabled_workflow_triggers(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      name TEXT NOT NULL
    )`)
    this.db.exec(`CREATE TABLE IF NOT EXISTS workflow_trigger_reminders (
      id TEXT PRIMARY KEY REFERENCES workflow_trigger_pauses(id) ON DELETE CASCADE
    )`)
  }

  private requireCurrent(id: string): DefinitionRecord {
    const record = this.get(id)
    if (!record) throw new FlowxError('DEFINITION_NOT_FOUND', `workflow "${id}" was not found`)
    return record
  }

  // Renaming leaves the graph and historical titles intact.
  setDisplayTitle(id: string, title: string): void {
    this.requireCurrent(id)
    this.db.prepare('INSERT OR REPLACE INTO workflow_titles (id, title) VALUES (?, ?)').run(id, title)
  }

  instanceId(id: string): string | undefined {
    const row = this.db.prepare('SELECT instance_id FROM workflow_instances WHERE id = ?').get(id)
    return row && String(row.instance_id)
  }

  triggersEnabled(id: string): boolean {
    return !this.db.prepare('SELECT 1 FROM disabled_workflow_triggers WHERE id = ?').get(id)
  }

  setTriggersEnabled(id: string, enabled: boolean): void {
    this.requireCurrent(id)
    // An explicit switch change supersedes any earlier automatic pause.
    const sql = enabled
      ? 'DELETE FROM disabled_workflow_triggers WHERE id = ?'
      : 'INSERT OR REPLACE INTO disabled_workflow_triggers (id) VALUES (?)'
    this.db.prepare(sql).run(id)
  }

  pauseTriggers(id: string, source: TriggerPause): void {
    this.requireCurrent(id)
    withTransaction(this.db, () => {
      const { changes } = this.db.prepare('INSERT OR IGNORE INTO disabled_workflow_triggers (id) VALUES (?)').run(id)
      if (changes) this.db.prepare('INSERT INTO workflow_trigger_pauses (id, kind, name) VALUES (?, ?, ?)')
        .run(id, source.kind, source.name)
    })
  }

  triggerPauses() {
    const rows = this.db.prepare(`
      SELECT p.id, p.kind, p.name, r.id IS NOT NULL AS reminded
      FROM workflow_trigger_pauses p LEFT JOIN workflow_trigger_reminders r ON r.id = p.id
      ORDER BY p.id
    `).all()
    return new Map(rows.map(row => [String(row.id), {
      kind: row.kind as TriggerPause['kind'], name: String(row.name), reminded: Boolean(row.reminded),
    }]))
  }

  // Claim the dialog once. The sidebar still needs the pause until the user changes the switch.
  takeTriggerReminder(id: string) {
    return !!this.db.prepare(`INSERT OR IGNORE INTO workflow_trigger_reminders (id)
      SELECT id FROM workflow_trigger_pauses WHERE id = ?`).run(id).changes
  }

  catalog(query: string, limit: number) {
    if (!Number.isInteger(limit) || limit < 0 || limit > 5) throw new RangeError('Invalid workflow sample size')
    const from = currentDefinitions
      + (query ? ' WHERE (instr(lower(c.id), lower(?)) OR instr(lower(coalesce(t.title,d.title)), lower(?)))' : '')
    const args = query ? [query, query] : []
    const total = Number(this.db.prepare('SELECT count(*) AS n ' + from).get(...args)!.n)
    if (!limit) return { total, workflows: [] }
    const rows = this.db.prepare(`SELECT substr(c.id,1,128) AS id, substr(coalesce(t.title,d.title),1,64) AS title,
      NOT EXISTS(SELECT 1 FROM disabled_workflow_triggers x WHERE x.id=c.id) AS enabled
      ${from} ORDER BY c.id LIMIT ?`).all(...args, limit)
    return { total, workflows: rows.map(row => ({
      id: String(row.id), title: row.title === null ? null : String(row.title), triggersEnabled: Boolean(row.enabled),
    })) }
  }

  list(): DefinitionSummary[] {
    return this.db.prepare(`SELECT ${metadata}, COALESCE(t.title, d.title) AS title
      ${currentDefinitions} ORDER BY d.id`).all().map(summary)
  }

  get(definitionId: string, revision?: string): DefinitionRecord | undefined {
    // A display title applies only to the current version.
    const row = revision === undefined
      ? this.db.prepare(`SELECT ${metadata}, d.artifact, COALESCE(t.title, d.title) AS title
          ${currentDefinitions} WHERE d.id = ?`).get(definitionId)
      : this.db.prepare(`SELECT ${metadata}, d.artifact, d.title FROM definitions d
          WHERE d.id = ? AND d.revision = ?`).get(definitionId, revision)
    if (row) return { ...summary(row), artifact: String(row.artifact) }
  }

  load(record: DefinitionRecord): WorkflowDefinition {
    const cached = this.cache.get(record.id)
    if (cached?.revision === record.revision) return cached.definition
    const definition = parseWorkflowCanvas(JSON.parse(record.artifact))
    if (definition.id !== record.id) throw new Error('graph id does not match its definition')
    if (record.sourcePath) this.cache.set(record.id, { revision: record.revision, definition })
    return definition
  }

  archiveTemporary(graph: WorkflowGraph): DefinitionRecord {
    const spec = { id: 'temporary-' + randomUUID(), title: '临时工作流', graph }
    const definition = defineGraphWorkflow(spec)
    if (definition.triggers.length) throw new FlowxError('INVALID_GRAPH', 'Temporary workflows cannot have triggers')
    return this.archiveGraph(spec)
  }

  // Bundled definitions never enter the user file catalog or its mutable current pointers.
  archiveBuiltin(spec: GraphWorkflowSpec): DefinitionRecord {
    if (!/^builtin:[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/.test(spec.id)) throw new FlowxError('INVALID_GRAPH', 'Invalid built-in workflow id')
    defineGraphWorkflow(spec)
    return this.archiveGraph(spec)
  }

  private archiveGraph(spec: GraphWorkflowSpec) {
    const artifact = canonicalJson(spec)
    const revision = sha256(artifact)
    const known = spec.id.startsWith('builtin:') && this.get(spec.id, revision)
    if (known) return known
    const record = { id: spec.id, title: spec.title, description: spec.description, artifact, revision, sourcePath: '', sourceHash: revision, createdAt: nowIso() }
    this.archive(record)
    return record
  }

  private archive(record: DefinitionRecord) {
    const { id, revision, sourcePath, sourceHash, artifact, title, description, createdAt } = record
    this.db.prepare(
      `INSERT INTO definitions
         (id, revision, source_hash, source_path, artifact, title, description, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id, revision) DO UPDATE SET
         source_hash = excluded.source_hash,
         source_path = excluded.source_path,
         title = excluded.title,
         description = excluded.description`,
    ).run(id, revision, sourceHash, sourcePath, artifact, title ?? null, description ?? null, createdAt)
  }

  private persist(record: DefinitionRecord, options: { clearTitle?: boolean; disableTriggers?: boolean } = {}): DefinitionRecord {
    const { id, revision } = record
    if (id.startsWith('builtin:')) throw new FlowxError('INVALID_GRAPH', 'Reserved built-in workflow id')
    withTransaction(this.db, () => {
      this.archive(record)
      this.db
        .prepare(
          `INSERT INTO definition_current (id, revision) VALUES (?, ?)
           ON CONFLICT(id) DO UPDATE SET revision = excluded.revision`,
        )
        .run(id, revision)
      // An identical graph can be recreated with the same ID and revision.
      this.db.prepare('INSERT OR IGNORE INTO workflow_instances (id, instance_id) VALUES (?, ?)').run(id, randomUUID())
      if (options.clearTitle) this.db.prepare('DELETE FROM workflow_titles WHERE id = ?').run(id)
      if (options.disableTriggers) this.db.prepare('INSERT OR IGNORE INTO disabled_workflow_triggers (id) VALUES (?)').run(id)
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
    // An absolute source path from a different data root must never become a write target.
    // Keep the immutable revisions for running and historical workflows.
    if (this.workflowDir === dir) {
      const outside = this.list().filter(item => dirname(item.sourcePath) !== dir)
      if (outside.length) {
        const remove = this.db.prepare('DELETE FROM definition_current WHERE id = ?')
        withTransaction(this.db, () => {
          for (const { id } of outside) remove.run(id)
        })
      }
    }
    return errors
  }

  cloneGraph(id: string): DefinitionRecord {
    const current = this.requireCurrent(id)
    return this.saveCopy(this.load(current), current.title || id, '副本')
  }

  importGraph(spec: GraphWorkflowSpec): DefinitionRecord {
    const definition = parseWorkflowCanvas(spec)
    return this.saveCopy(definition, definition.title || definition.id, '导入')
  }

  private saveCopy({ graph, triggers, description }: WorkflowDefinition, name: string, kind: '副本' | '导入'): DefinitionRecord {
    const titles = new Set(this.list().map((item) => item.title || item.id))
    let title = kind === '导入' && !titles.has(name) ? name : `${name}（${kind}）`
    for (let index = 2; titles.has(title); index++) title = `${name}（${kind} ${index}）`
    return this.saveGraph({
      id: `workflow-${randomUUID()}`, title, description,
      nodes: graph.nodes, edges: graph.edges,
    }, { disableTriggers: triggers.some((trigger) => trigger.type !== 'manual') })
  }

  private readCurrentSource(current: DefinitionRecord) {
    const file = current.sourcePath
    if (this.workflowDir && dirname(file) !== this.workflowDir) {
      throw new FlowxError('INVALID_STATE', 'workflow file is outside the configured workflow directory')
    }
    try {
      const stat = lstatSync(file)
      if (!stat.isFile()) throw new FlowxError('INVALID_STATE', 'workflow path must be a regular file')
      const source = readFileSync(file, 'utf8')
      if (sha256(source) !== current.sourceHash) {
        throw new FlowxError('INVALID_STATE', 'workflow file has changed on disk, reload definitions before editing')
      }
      return { source, mode: stat.mode & 0o777 }
    } catch (error) {
      // A missing file can be recreated or unregistered.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  deleteGraph(id: string): void {
    const current = this.requireCurrent(id)
    const file = current.sourcePath
    const previous = this.readCurrentSource(current)
    // Runs still need their pinned revisions, including after a restart.
    let removed = false
    try {
      withTransaction(this.db, () => {
        this.db.prepare('DELETE FROM definition_current WHERE id = ?').run(id)
        this.db.prepare('DELETE FROM workflow_titles WHERE id = ?').run(id)
        this.db.prepare('DELETE FROM disabled_workflow_triggers WHERE id = ?').run(id)
        if (previous !== undefined) {
          unlinkSync(file)
          removed = true
        }
      })
    } catch (error) {
      if (removed && previous) writeFileSync(file, previous.source, { flag: 'wx', mode: previous.mode })
      throw error
    }
    this.cache.delete(id)
    try {
      this.onGraphDeleted?.(id)
    } catch {
      // The deletion has already committed.
    }
  }

  saveGraph(spec: SaveGraphSpec, options: { disableTriggers?: boolean } = {}): DefinitionRecord {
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
    const previous = existing && this.readCurrentSource(existing)
    let published = false
    let record: DefinitionRecord
    try {
      record = withTransaction(this.db, () => {
        const saved = this.persist(next, { clearTitle: true, disableTriggers: options.disableTriggers })
        publishSource(file, source, previous?.mode)
        published = true
        return saved
      })
    } catch (error) {
      // Only a failed COMMIT can require undoing a successful publication.
      if (published) {
        if (previous) publishSource(file, previous.source, previous.mode)
        else unlinkSync(file)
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
