/**
 * Boundary / DTO types for Chronicle.
 *
 * These are the contract shared between source repositories, the synthesis
 * service, and downstream consumers. Never duplicate these as local interfaces.
 */

/**
 * Marker appended to a session summary whose title was derived from a fallback
 * heuristic rather than a distilled title. Part of the wire contract: the
 * producing repository appends it and sets `reviewNeeded`, and the render layer
 * strips it. Kept in one place so producer and consumer can never drift.
 */
export const NEEDS_REVIEW_MARKER = '[needs-review]';

/** The activity sources v0.1 Daily Chronicle could observe. Frozen — do not add members. */
export type ActivitySource =
  | 'git'
  | 'jira'
  | 'claude-code'
  | 'cursor'
  | 'notes'
  | 'calendar';

// `chatgpt-export` is not a member and must not become one. Phase 2 persists
// a source graph, not Activity. This union is frozen (Build Charter).
/**
 * v0.1 Daily Chronicle tag taxonomy (see docs/mvp.md). Frozen with that MVP.
 */
export type Tag =
  | 'DELIVERY'
  | 'RELIABILITY'
  | 'PERFORMANCE'
  | 'CROSS-TEAM'
  | 'ARCH'
  | 'OBSERVABILITY'
  | 'SECURITY'
  | 'DEV'
  | 'LEVERAGE';

/** A reference back to the source artifact that justifies a statement. */
export interface Evidence {
  /** Which source this evidence came from. */
  source: ActivitySource;
  /** Stable identifier within the source (commit SHA, ticket key, message id, …). */
  ref: string;
  /** Human-readable description of the evidence. */
  description: string;
  /** Optional link to the artifact. */
  url?: string;
}

/**
 * v0.1 Daily Chronicle activity event. **Deprecated / frozen** — not the
 * capture contract for new work. One timestamp + summary cannot honestly
 * represent conversational source graphs. Do not add sources. See the
 * Build Charter.
 */
export interface Activity {
  source: ActivitySource;
  /** Stable identifier within the source. */
  id: string;
  /** ISO-8601 timestamp of when the activity occurred. */
  timestamp: string;
  /** Short summary of the activity. */
  summary: string;
  /** Supporting evidence for this activity. */
  evidence: Evidence[];
  /**
   * When true, the activity's summary was derived from a fallback heuristic
   * (e.g. truncated first prompt) rather than a high-quality distilled title.
   * Render layers should surface these in a "needs review" subsection.
   */
  reviewNeeded?: boolean;
  /**
   * For git activity, the slug (directory basename) of the repository this
   * activity originated from. Lets the render layer group commits by repo when
   * a Chronicle spans multiple repositories discovered under a workspace root.
   */
  repo?: string;
}

/** Options controlling git repository discovery under a root directory. */
export interface DiscoveryOptions {
  /** Maximum directory depth to walk below the root. */
  maxDepth?: number;
  /** Directory names to skip while walking (e.g. `node_modules`). */
  ignore?: string[];
  /**
   * Include merge commits in git activity. Never hardcoded — threaded through to
   * `git log`. Defaults to false (merge commits are noise in a daily activity log).
   */
  includeMerges?: boolean;
}

/** The window a chronicle covers. v0.1 is a single day. */
export interface ChronicleWindow {
  /** ISO-8601 date (inclusive). */
  start: string;
  /** ISO-8601 date (inclusive). */
  end: string;
}

/** Inputs required to generate a v0.1 Daily Chronicle (frozen; see docs/mvp.md). */
export interface DailyChronicleInput {
  window: ChronicleWindow;
  /**
   * Absolute path to a single git repository to inspect. When
   * `workspaceRoot` is also set, this repo is unioned with the discovered ones.
   */
  gitRepoPath: string;
  /**
   * Absolute path to a workspace root under which every git repository is
   * discovered and its in-window commits included. When set, git activity is
   * aggregated across all discovered repos (plus `gitRepoPath`), each attributed
   * to its origin repo. When omitted, only `gitRepoPath` is inspected.
   */
  workspaceRoot?: string;
  /** Options controlling repository discovery when `workspaceRoot` is set. */
  discovery?: DiscoveryOptions;
  /** Jira ticket keys in scope for the day. */
  jiraTicketKeys: string[];
  /**
   * Absolute path of the project to scope Claude Code session extraction to.
   * Matched against the session cwd prefix, so a workspace root naturally
   * captures cross-repo sessions. When omitted, Claude Code activity is not
   * included.
   */
  claudeCodeProjectPath?: string;
  /**
   * Absolute path of the project to scope Cursor agent session extraction to.
   * Matched against the Cursor per-project directory slug prefix, so a
   * workspace root naturally captures cross-repo sessions. When omitted,
   * Cursor activity is not included.
   */
  cursorProjectPath?: string;
  /**
   * Absolute path to an iCalendar (`.ics`) export to read the day's meetings
   * from (PRD-0003 Phase 2). When omitted, calendar activity is not included.
   */
  calendarIcsPath?: string;
  /** Free-form manual notes for the day. */
  notes?: string;
  /**
   * Absolute path to the personal Chronicle repository to persist the generated
   * document into. When omitted, the Chronicle is generated but not written.
   */
  outputRepoPath?: string;
  /**
   * Raw Markdown of the existing Chronicle for this window, if one has already
   * been committed. Retained only as a migration fallback for pre-PRD-0002-Phase-2
   * days that have no structured sidecar — `priorTags` is preferred.
   * Populated by the handler before calling the service.
   */
  existingMarkdown?: string;
  /**
   * Tags carried over from a prior run, read by the handler from the structured
   * sidecar (the source of truth). When present, the service unions these with
   * freshly inferred tags instead of scraping them from `existingMarkdown`.
   */
  priorTags?: Tag[];
  /**
   * Bypass the regeneration clobber guard (PRD-0005) and persist even when the
   * freshly-collected activity is a strict subset of a prior run's — i.e. when
   * activity would be dropped. Use for legitimately-shrinking regenerations.
   */
  force?: boolean;
  /**
   * Do not persist a Chronicle for a day with zero collected activity, unless
   * a prior Chronicle already exists for that day. Set by range operations
   * (backfill, the catch-up sweep) so quiet days — weekends, vacations — never
   * commit empty documents.
   */
  skipEmpty?: boolean;
}

/** The result of persisting a generated Chronicle to a repository. */
export interface PersistedChronicle {
  /** Absolute path of the written Markdown file. */
  path: string;
  /** True when the write was committed to git. */
  committed: boolean;
}

/** A single synthesized section of the Daily Chronicle document. */
export interface ChronicleSection {
  heading: string;
  body: string;
  evidence: Evidence[];
}

/** The synthesized v0.1 Daily Chronicle output. Frozen with that MVP. */
export interface DailyChronicle {
  window: ChronicleWindow;
  sections: ChronicleSection[];
  tags: Tag[];
  /** Rendered Markdown document. */
  markdown: string;
  /**
   * The structured activity behind the render, grouped for the durable sidecar.
   * This — not the Markdown — is the source of truth a regeneration reads back
   * (PRD-0002 Phase 2), so tags and activity are never recovered by re-parsing
   * rendered output.
   */
  data: DailyChronicleData;
}

/**
 * Durable structured record of a day's Chronicle, persisted as JSON alongside
 * the rendered Markdown. The synthesis reads this back on regeneration instead
 * of scraping the rendered document.
 */
export interface DailyChronicleData {
  window: ChronicleWindow;
  /** Union of inferred + carried-over tags, in taxonomy order. */
  tags: Tag[];
  /** All activity that fed the render, across every source and repo. */
  activities: Activity[];
}

// ─── Personal Work Queue (PRD-0007) ──────────────────────────────────────────

/** External reference linking a queue item to a source system. */
export interface QueueRef {
  /** The source system type. */
  type: 'jira' | 'prd' | 'pr' | 'follow-up' | 'idea' | 'slack';
  /** External id: Jira key, PRD phase id (e.g. "0007/1"), PR number, etc. */
  key: string;
  /** Optional URL for linking. */
  url?: string;
}

/** A priority or sequencing signal attached to a queue item. */
export interface QueueSignal {
  type: 'due' | 'blocked' | 'momentum' | 'dependency';
  /** ISO date, blocking reason, repo name, or dependency item id. */
  value: string;
}

/** Lifecycle state of a queue item. */
export type QueueState = 'active' | 'next' | 'inbox' | 'done';

// ─── ChatGPT export inventory (PRD-0027 Phase 1) ─────────────────────────────

/** How the export was presented to the inventory command. */
export type ChatGptExportKind = 'directory' | 'archive';

/** Outcome of a read-only inventory. Never writes a Chronicle. */
export type ChatGptInventoryStatus = 'ok' | 'missing' | 'invalid';

/** Input to the ChatGPT export inventory handler. */
export interface ChatGptInventoryInput {
  /** Absolute path to an export directory or `.zip` archive. */
  exportPath: string;
  /**
   * Ingestion time (ISO-8601). Distinct from event time derived from the
   * export. Tests pass a fixed value; the handler defaults to now.
   */
  ingestedAt?: string;
}

/** Structural shape of one content part — never the part payload. */
export interface ChatGptPartShape {
  kind: 'string' | 'object' | 'null' | 'other';
  /** For object parts, `content_type` or `type` when present. */
  objectType?: string;
}

/** Attachment metadata kept after source content is stripped. */
export interface ChatGptAttachmentRef {
  id?: string;
  mimeType?: string;
  size?: number;
  libraryFileId?: string;
  presentInArchive: boolean;
}

/** One structurally-unsupported or unreadable record. */
export interface ChatGptUnsupportedRecord {
  conversationId?: string;
  nodeId?: string;
  reason: string;
}

/** Per-conversation structural inventory. No titles or message text. */
export interface ChatGptConversationInventory {
  sourceId: string;
  nodeCount: number;
  messageNodeCount: number;
  nullMessageNodeCount: number;
  roleCounts: Record<string, number>;
  contentTypes: string[];
  attachmentRefCount: number;
  /** True when any parent has more than one child (source or reconstructed). */
  branched: boolean;
  currentNodeId?: string;
  createTime?: string;
  updateTime?: string;
  hasMissingMessageTimestamps: boolean;
  archived: boolean;
}

/**
 * Stripped conversation node passed from the export repository to the
 * inventory service. Source text and titles are never included.
 */
export interface ChatGptRawNode {
  id?: string;
  parentId?: string | null;
  /** Source `children` array when present; otherwise empty. */
  sourceChildIds: string[];
  hasMessage: boolean;
  role?: string;
  createTime?: number;
  updateTime?: number;
  contentType?: string;
  partShapes: ChatGptPartShape[];
  hasParts: boolean;
  attachmentRefs: Omit<ChatGptAttachmentRef, 'presentInArchive'>[];
  malformedReasons: string[];
}

/** Stripped conversation. Title and message text are discarded at read time. */
export interface ChatGptRawConversation {
  sourceId?: string;
  createTime?: number;
  updateTime?: number;
  currentNodeId?: string;
  archived: boolean;
  nodes: ChatGptRawNode[];
  malformedReasons: string[];
}

/** Filesystem read of an export after content stripping. */
export interface ChatGptRawExport {
  kind: ChatGptExportKind;
  contentHash: string;
  shardNames: string[];
  sidecarFiles: string[];
  archiveFiles: string[];
  conversations: ChatGptRawConversation[];
  unsupported: ChatGptUnsupportedRecord[];
}

/** Repository result: missing/invalid stay explicit, never thrown as inventory. */
export type ChatGptExportReadResult =
  | { ok: true; export: ChatGptRawExport }
  | { ok: false; reason: 'missing' | 'invalid'; message: string };

// ─── ChatGPT source graph (PRD-0027 Phase 2) ─────────────────────────────────

/** Attachment ref on a durable source-graph node. No display filename. */
export interface ChatGptSourceAttachmentRef {
  id?: string;
  presentInArchive: boolean;
  mimeType?: string;
  size?: number;
  libraryFileId?: string;
}

/**
 * Durable node in the normalized conversation graph. Topology and type only —
 * no message text. `sourceChildIds` is what the vendor wrote;
 * `reconstructedChildIds` is inferred from parent links.
 */
export interface ChatGptSourceNode {
  id: string;
  parentId?: string | null;
  sourceChildIds: string[];
  reconstructedChildIds: string[];
  hasMessage: boolean;
  role?: string;
  contentType?: string;
  createTime?: string;
  updateTime?: string;
  attachments: ChatGptSourceAttachmentRef[];
}

/** Durable conversation. Title is not stored. */
export interface ChatGptSourceConversation {
  sourceId: string;
  currentNodeId?: string;
  createTime?: string;
  updateTime?: string;
  archived: boolean;
  nodes: ChatGptSourceNode[];
}

/**
 * Archive identity for a persisted graph. Bytes stay outside the repository
 * in this phase; hash is the idempotency key.
 */
export interface ChatGptSourceArchive {
  contentHash: string;
  kind: ChatGptExportKind;
  importedAt: string;
  shardNames: string[];
  sidecarFiles: string[];
}

/**
 * Normalized ChatGPT conversation graph (PRD-0027 Phase 2). Source record,
 * not Activity. No titles, parts, or attachment bytes.
 */
export interface ChatGptSourceGraph {
  archive: ChatGptSourceArchive;
  conversations: ChatGptSourceConversation[];
  unsupported: ChatGptUnsupportedRecord[];
}

/** Input to the ChatGPT source-graph import handler. */
export interface ChatGptImportInput {
  exportPath: string;
  /**
   * Directory that will hold `<contentHash>.json`. Caller-chosen — the
   * engine does not encode a personal Chronicle layout.
   */
  outputDir: string;
  ingestedAt?: string;
  /** Build the graph and do not write. */
  dryRun?: boolean;
}

export type ChatGptImportStatus =
  | 'imported'
  | 'already-present'
  | 'missing'
  | 'invalid';

/** Result of a source-graph import. Never includes source text. */
export interface ChatGptImportResult {
  status: ChatGptImportStatus;
  contentHash?: string;
  path?: string;
  conversationCount: number;
  nodeCount: number;
  importedAt?: string;
  error?: string;
}

/**
 * Mechanical comparison of one conversation across source-graph
 * snapshots. Not a judgment of significance.
 */
export type ConversationChangeKind =
  | 'new-in-latest'
  | 'absent-from-latest'
  | 'grew'
  | 'shrank'
  | 'tip-moved'
  | 'unchanged';

export type ConversationViewStatus =
  | 'ok'
  | 'partial'
  | 'not-found'
  | 'invalid';

/** One archive appearance of a vendor conversation. Topology only. */
export interface ConversationArchiveAppearance {
  contentHash: string;
  importedAt: string;
  nodeCount: number;
  messageNodeCount: number;
  currentNodeId?: string;
  archived: boolean;
  updateTime?: string;
}

/**
 * Rebuildable row keyed by vendor conversation id. No title, text,
 * or interpretation.
 */
export interface ConversationViewRow {
  sourceId: string;
  archives: ConversationArchiveAppearance[];
  firstSeenArchive: string;
  latestArchive: string;
  nodeDelta: number;
  attachmentRefCount: number;
  missingAttachmentCount: number;
  changeKind: ConversationChangeKind;
}

/**
 * Read-only conversation-level view over source-graph snapshots.
 * Rebuildable. Not canonical evidence. Not Activity.
 */
export interface ConversationView {
  status: ConversationViewStatus;
  generatedAt: string;
  archiveCount: number;
  conversationCount: number;
  changeKinds: Record<ConversationChangeKind, number>;
  conversations: ConversationViewRow[];
  failures: StoreInventoryFailure[];
}

export interface ConversationViewInput {
  graphsDir: string;
  generatedAt?: string;
}

/** Path of one source-graph snapshot that contains a conversation. */
export interface ConversationGraphFile {
  contentHash: string;
  path: string;
}

export interface ConversationLocateInput {
  graphsDir: string;
  sourceId: string;
  generatedAt?: string;
}

/**
 * One vendor conversation across snapshots. Rebuildable. Graph file
 * hashes are not vault object hashes.
 */
export interface ConversationLocateView {
  status: ConversationViewStatus;
  generatedAt: string;
  sourceId: string;
  conversation?: ConversationViewRow;
  graphFiles: ConversationGraphFile[];
  failures: StoreInventoryFailure[];
}

// ─── Derived records (PRD-0027 transformation layer) ─────────────────────────

/**
 * Kind of transformation. Caller-supplied kinds persist caller content.
 * `candidate-observation` is produced only by interpret-source.
 */
export type DerivedTransformationType =
  | 'human-note'
  | 'reflection'
  | 'summary'
  | 'insight'
  | 'decision'
  | 'activity-candidate'
  | 'revision'
  | 'candidate-observation';

/** Evaluation seed on a derived record. Full evaluation history is later. */
export type DerivedReviewState =
  | 'unreviewed'
  | 'recognized'
  | 'rejected'
  | 'corrected'
  | 'uncertain';

export type DerivedProducerType = 'human' | 'agent';

/** Who produced the transformation. Agent records require a model. */
export interface DerivedProducer {
  type: DerivedProducerType;
  name: string;
  model?: string;
  promptVersion?: string;
}

/**
 * Why this derived record exists. Points at source-graph structure, not
 * at Activity.
 */
export interface DerivedSourceRef {
  sourceGraphHash: string;
  conversationId?: string;
  nodeIds: string[];
}

/**
 * Inspectable transformation from a source graph. Not Activity, not a
 * graph backup. `id` is an immutable transformation *event* (this
 * producer, this content, these refs, this type/version) — not a
 * persistent conceptual artifact that can be edited in place. Content
 * is optional so a private store can hold the body while `contentRef`
 * remains the durable handle.
 */
export interface DerivedRecord {
  /** Immutable event id; not a living conceptual identity. */
  id: string;
  sourceRefs: DerivedSourceRef[];
  transformationType: DerivedTransformationType;
  transformationVersion: string;
  createdAt: string;
  createdBy: DerivedProducer;
  contentRef: string;
  content?: string;
  confidence?: number;
  reviewState: DerivedReviewState;
  /**
   * Link to the execution that produced this event. Not part of `id`.
   * Absent when the record was written with `record-derived` only.
   */
  executionId?: string;
}

/** Input to the derived-record handler. */
export interface DerivedRecordInput {
  outputDir: string;
  sourceGraphHash: string;
  conversationId?: string;
  nodeIds: string[];
  transformationType: DerivedTransformationType;
  createdBy: DerivedProducer;
  content: string;
  createdAt?: string;
  confidence?: number;
  reviewState?: DerivedReviewState;
  /** Optional source-graph JSON to validate refs against. */
  graphPath?: string;
  dryRun?: boolean;
}

export type DerivedRecordStatus =
  | 'recorded'
  | 'already-present'
  | 'invalid';

/** Result of recording a derived transformation. */
export interface DerivedRecordResult {
  status: DerivedRecordStatus;
  id?: string;
  path?: string;
  contentRef?: string;
  createdAt?: string;
  reviewState?: DerivedReviewState;
  error?: string;
}

// ─── Transformation registry / execution (PRD-0027) ──────────────────────────

/**
 * Epistemic specialization of a recipe. Optional on caller-supplied
 * recipes. When present it is hashed into definition identity.
 * Owns what claims are allowed, not how the model is sampled.
 */
export interface InterpretationPolicy {
  id: string;
  version: string;
  maxObservations: number;
  epistemicClasses: string[];
  outputSchemaId: string;
  promptTemplateId: string;
  promptTemplateHash: string;
}

/**
 * In-memory bootstrap recipe. Not a run and not an output.
 * Recipe `version` is independent of `DerivedRecord.transformationVersion`.
 */
export interface TransformationRecipe {
  type: DerivedTransformationType;
  version: string;
  description: string;
  deterministic: boolean;
  allowedProducerTypes: DerivedProducerType[];
  policy?: InterpretationPolicy;
}

/**
 * Persisted immutable recipe artifact. Identity is the content hash of
 * the recipe fields — not the execution that later cites it.
 */
export interface TransformationDefinition extends TransformationRecipe {
  id: string;
  createdAt: string;
  contentHash: string;
}

/**
 * One immutable run of a registered transformation. Owns process
 * identity, configuration, and output handles — not derived content or
 * review state. `definitionId` is the exact recipe artifact used.
 */
export interface TransformationExecution {
  id: string;
  definitionId: string;
  transformationType: DerivedTransformationType;
  transformationVersion: string;
  sourceRefs: DerivedSourceRef[];
  producer: DerivedProducer;
  createdAt: string;
  configuration: Record<string, unknown>;
  deterministic: boolean;
  outputRefs: string[];
  outputContentRefs: string[];
}

/** Input to the named-transformation handler. */
export interface TransformRecordInput {
  outputDir: string;
  executionsDir: string;
  definitionsDir: string;
  sourceGraphHash: string;
  conversationId?: string;
  nodeIds: string[];
  transformationType: DerivedTransformationType;
  transformationVersion: string;
  createdBy: DerivedProducer;
  content: string;
  /** Extra derived bodies from the same execution. CLI sends one. */
  extraContents?: string[];
  configuration?: Record<string, unknown>;
  createdAt?: string;
  confidence?: number;
  reviewState?: DerivedReviewState;
  graphPath?: string;
  dryRun?: boolean;
}

export type TransformRecordStatus =
  | 'recorded'
  | 'already-present'
  | 'invalid';

/** Result of running a named transformation. */
export interface TransformRecordResult {
  status: TransformRecordStatus;
  executionId?: string;
  executionPath?: string;
  definitionId?: string;
  definitionPath?: string;
  derivedIds?: string[];
  derivedPaths?: string[];
  createdAt?: string;
  error?: string;
}

// ─── Candidate observation (E4 machine interpretation) ───────────────────────

/**
 * One durable observation body. Never an array of observations.
 * `directly-supported` is a machine classification of support, not source.
 */
export type CandidateObservationPayload =
  | {
      schemaVersion: 'candidate-observation/1';
      result: 'observation';
      statement: string;
      epistemicClass: 'directly-supported' | 'inferred';
      citedNodeIds: string[];
      supportNote?: string;
    }
  | {
      schemaVersion: 'candidate-observation/1';
      result: 'insufficient-evidence';
      citedNodeIds: string[];
      supportNote?: string;
    };

/** What happened to the physical provider call. */
export type ProviderStatus = 'succeeded' | 'failed' | 'uncertain';

/** Epistemic result. Set only when the provider produced a schema-valid body. */
export type ExecutionOccurrenceOutcome =
  | 'observations'
  | 'insufficient-evidence';

export type ProviderFailureClass =
  | 'unavailable'
  | 'timeout'
  | 'refused'
  | 'invalid-output';

export type PersistenceStatus = 'committed' | 'not-committed';

/**
 * One physical provider invocation, written once at a terminal state.
 * Not a belief — TransformationExecution + DerivedRecord are the
 * epistemic artifacts. Persistence is a second axis: the provider can
 * succeed while Chronicle has not yet accepted the output as memory.
 */
export interface ExecutionOccurrence {
  id: string;
  definitionId: string;
  sourceRefs: DerivedSourceRef[];
  producer: DerivedProducer;
  configuration: Record<string, unknown>;
  startedAt: string;
  endedAt: string;
  nonce: string;
  providerStatus: ProviderStatus;
  outcome?: ExecutionOccurrenceOutcome;
  providerFailureClass?: ProviderFailureClass;
  persistenceStatus: PersistenceStatus;
  persistenceFailureClass?: 'persist-failed';
  executionId?: string;
  derivedIds?: string[];
  providerRequestId?: string;
  /** Concrete model/version the provider reported for this invoke. */
  modelVersion?: string;
}

/** Input to machine interpretation. Content is never caller-supplied. */
export interface InterpretSourceInput {
  exportPath: string;
  graphPath: string;
  sourceGraphHash: string;
  conversationId: string;
  nodeIds: string[];
  outputDir: string;
  executionsDir: string;
  definitionsDir: string;
  occurrencesDir: string;
  provider: string;
  model: string;
  temperature?: number;
  dryRun?: boolean;
  createdAt?: string;
  startedAt?: string;
  endedAt?: string;
  nonce?: string;
}

export type InterpretSourceStatus =
  | 'dry-run'
  | 'recorded'
  | 'already-present'
  | 'invalid'
  | 'unavailable'
  | 'uncertain'
  | 'refused'
  | 'invalid-output'
  | 'persist-failed'
  | 'occurrence-persist-failed';

/**
 * Result of interpret-source. Never includes source text or observation
 * statements — those paraphrase private material.
 */
export interface InterpretSourceResult {
  status: InterpretSourceStatus;
  definitionId?: string;
  executionId?: string;
  derivedIds?: string[];
  occurrenceId?: string;
  observationCount?: number;
  epistemicClasses?: string[];
  reviewState?: DerivedReviewState;
  providerStatus?: ProviderStatus;
  persistenceStatus?: PersistenceStatus;
  outcome?: ExecutionOccurrenceOutcome;
  providerFailureClass?: ProviderFailureClass;
  resolvedNodeCount?: number;
  error?: string;
}

/** In-memory resolved source node. Never persisted. */
export interface ResolvedSourceNode {
  nodeId: string;
  role?: string;
  contentType?: string;
  text: string;
  attachments: Array<{
    id?: string;
    presentInArchive: boolean;
    mimeType?: string;
  }>;
}

export type SourceResolveResult =
  | { ok: true; contentHash: string; nodes: ResolvedSourceNode[] }
  | { ok: false; error: string };

export interface ModelInvokeRequest {
  provider: string;
  model: string;
  prompt: string;
  temperature?: number;
}

export type ModelInvokeResult =
  | {
      ok: true;
      text: string;
      modelVersion?: string;
      providerRequestId?: string;
    }
  | {
      ok: false;
      failureClass: ProviderFailureClass;
    };

// ─── Derived evaluation (E5 human review) ────────────────────────────────────

/**
 * Whether the cited source supports the interpretation as classified.
 * Independent of {@link PersonalRecognition}.
 */
export type EvidenceSupport = 'supported' | 'not-supported' | 'uncertain';

/**
 * The evaluator's present relationship to the interpretation — not an
 * objective truth judgment. Independent of {@link EvidenceSupport}.
 */
export type PersonalRecognition = 'recognized' | 'rejected' | 'uncertain';

/** Who performed the evaluation act. E5 accepts human only. */
export interface EvaluationActor {
  type: 'human';
  name: string;
}

/**
 * Append-only human evaluation of one DerivedRecord.
 *
 * Does not mutate the evaluated record. `evaluatedAt` is the event time
 * of the human judgment and participates in identity. `recordedAt` is
 * when Chronicle persisted that judgment and does not participate in
 * identity. Those timestamps may differ; equality is not required.
 */
export interface DerivedEvaluation {
  schemaVersion: 'derived-evaluation/1';
  id: string;
  evaluatedRecordId: string;
  evaluator: EvaluationActor;
  evaluatedAt: string;
  recordedAt: string;
  evidenceSupport?: EvidenceSupport;
  personalRecognition?: PersonalRecognition;
  noteRef?: string;
  note?: string;
  suppliedRecordId?: string;
  /**
   * Optional cite of an earlier evaluation *act*, not necessarily of
   * the same DerivedRecord. "This evaluation responds to that one."
   */
  precedingEvaluationId?: string;
}

/** Input to evaluate-derived. Dimensions are optional but at least one. */
export interface EvaluateDerivedInput {
  outputDir: string;
  evaluationsDir: string;
  evaluatedRecordId: string;
  evaluatorName: string;
  evidenceSupport?: EvidenceSupport;
  personalRecognition?: PersonalRecognition;
  note?: string;
  suppliedRecordId?: string;
  precedingEvaluationId?: string;
  evaluatedAt?: string;
  recordedAt?: string;
  dryRun?: boolean;
}

export type EvaluateDerivedStatus =
  | 'recorded'
  | 'already-present'
  | 'dry-run'
  | 'invalid'
  | 'not-found';

/**
 * Result of evaluate-derived. Never includes evaluation note prose —
 * that may be private derived material.
 */
export interface EvaluateDerivedResult {
  status: EvaluateDerivedStatus;
  id?: string;
  path?: string;
  evaluatedRecordId?: string;
  evaluatedAt?: string;
  evidenceSupport?: EvidenceSupport;
  personalRecognition?: PersonalRecognition;
  suppliedRecordId?: string;
  error?: string;
}

/**
 * One structurally invalid store file discovered by `listResolved`.
 * Silent `list()` omission is not enough for current-understanding
 * integrity: an unreferenced corrupt sibling must be observable.
 */
export interface StoreInventoryFailure {
  filename: string;
  id?: string;
  status: 'invalid';
}

/**
 * Diagnostic enumeration of a content-addressed JSON store.
 * `present` is false when the directory itself is missing.
 */
export interface StoreInventory<T> {
  present: boolean;
  records: T[];
  failures: StoreInventoryFailure[];
}

// ─── Current understanding (E6 computed view) ────────────────────────────────

/**
 * Historical provenance class of a derived record. Independent of
 * later evaluation. A machine interpretation that a human later
 * recognizes remains `machine-interpretation`.
 */
export type InterpretationKind =
  | 'machine-interpretation'
  | 'human-interpretation'
  | 'insufficient-evidence'
  | 'unclassified';

export type EvidenceState =
  | 'unassessed'
  | 'supported'
  | 'not-supported'
  | 'uncertain'
  | 'conflict';

export type RecognitionState =
  | 'unassessed'
  | 'recognized'
  | 'rejected'
  | 'uncertain'
  | 'conflict';

export type CurrentUnderstandingStatus =
  | 'ok'
  | 'partial'
  | 'not-found'
  | 'invalid';

export type CurrentUnderstandingPerspective =
  | { kind: 'evaluator'; name: string }
  | { kind: 'all' };

/**
 * Reduced state for one observed evaluator on one interpretation.
 * Required on entries when perspective is `all`.
 */
export interface EvaluatorProjection {
  evaluator: EvaluationActor;
  evidenceState: EvidenceState;
  recognitionState: RecognitionState;
  contributingEvaluationIds: string[];
}

export interface CurrentUnderstandingFlag {
  code: string;
  derivedRecordIds: string[];
  evaluationIds: string[];
  dimension?: 'evidenceSupport' | 'personalRecognition';
}

export interface CurrentUnderstandingFailure {
  code: string;
  ref?: { kind: string; id?: string };
}

export interface CurrentUnderstandingExplanation {
  evaluatedRecordId: string;
  evaluationIds: string[];
  executionId?: string;
  /** Full refs in the service model. Default CLI redacts node/conversation ids. */
  sourceRefs: Array<{
    sourceGraphHash: string;
    conversationId?: string;
    nodeIds?: string[];
  }>;
}

export interface CurrentUnderstandingEntry {
  derivedRecordId: string;
  kind: InterpretationKind;
  currentEvidenceState: EvidenceState;
  currentRecognitionState: RecognitionState;
  contributingEvaluationIds: string[];
  candidateSuccessorIds: string[];
  perspectiveStates?: EvaluatorProjection[];
  explanation: CurrentUnderstandingExplanation;
}

/**
 * Read-only projection over immutable interpretation and evaluation
 * history. Not a durable memory object. `asOfSemantics` is effective
 * event-time over history currently available, not known-at-T.
 */
export interface CurrentUnderstandingView {
  status: CurrentUnderstandingStatus;
  asOf: string;
  generatedAt: string;
  asOfSemantics: 'effective-event-time';
  perspective: CurrentUnderstandingPerspective;
  policy: { id: 'current-understanding'; version: '1' };
  entries: CurrentUnderstandingEntry[];
  unresolved: CurrentUnderstandingFlag[];
  conflicts: CurrentUnderstandingFlag[];
  failures: CurrentUnderstandingFailure[];
}

/** Input to current-understanding. Exactly one perspective form. */
export interface CurrentUnderstandingInput {
  outputDir: string;
  evaluationsDir: string;
  evaluatorName?: string;
  perspectiveAll?: boolean;
  asOf?: string;
  generatedAt?: string;
}

/**
 * Provenance query. Exactly one of derived / execution / source /
 * definition / compare is set by the CLI.
 */
export interface ProvenanceQuery {
  executionsDir: string;
  definitionsDir?: string;
  outputDir?: string;
  derivedId?: string;
  executionId?: string;
  definitionId?: string;
  sourceGraphHash?: string;
  compareId?: string;
  withId?: string;
}

export interface ProvenanceDifference {
  field: string;
  a: unknown;
  b: unknown;
}

export type ProvenanceStatus = 'ok' | 'not-found' | 'invalid';

/** Backward, forward, or compare walk over execution history. */
export interface ProvenanceResult {
  status: ProvenanceStatus;
  derivedId?: string;
  executionId?: string;
  definitionId?: string;
  sourceRefs?: DerivedSourceRef[];
  executionIds?: string[];
  derivedIds?: string[];
  execution?: TransformationExecution;
  definition?: TransformationDefinition;
  difference?: ProvenanceDifference[];
  error?: string;
}

// ─── Provenance graph traversal (PRD-0027) ───────────────────────────────────

/**
 * Artifact kinds the provenance graph can name. Closed union for this
 * phase — extend here when a new durable record type joins the path.
 */
export type ProvenanceNodeKind =
  | 'source-archive'
  | 'source-conversation'
  | 'source-node'
  | 'transformation-definition'
  | 'transformation-execution'
  | 'derived-record'
  | 'evaluation';

/**
 * Canonical directed edge types. An execution *cites* a definition and
 * source material; it *produces* derived records. A source graph
 * *contains* conversations and nodes. Direct derived records *cite*
 * source material without an execution. An evaluation *evaluates* a
 * derived record and may *cite* a supplied correction record.
 */
export type ProvenanceEdgeType =
  | 'contains'
  | 'cites'
  | 'produces'
  | 'evaluates';

export type ProvenanceDirection = 'backward' | 'forward';

export type ProvenanceTraverseStatus =
  | 'ok'
  | 'partial'
  | 'not-found'
  | 'invalid';

/** Handle for one artifact. Does not copy domain state. */
export interface ProvenanceRef {
  kind: ProvenanceNodeKind;
  id: string;
}

/** Graph node. `resolved` is false when a cited id could not be loaded. */
export interface ProvenanceNode extends ProvenanceRef {
  resolved: boolean;
}

export interface ProvenanceEdge {
  type: ProvenanceEdgeType;
  from: ProvenanceRef;
  to: ProvenanceRef;
}

/** One simple walk from the start in the requested direction. */
export interface ProvenancePath {
  nodes: ProvenanceRef[];
}

export interface ProvenanceFailure {
  code: string;
  ref: ProvenanceRef;
  citedBy?: ProvenanceRef;
}

/** Input to the first-class provenance traversal handler. */
export interface ProvenanceTraverseInput {
  start: ProvenanceRef;
  direction: ProvenanceDirection;
  graphsDir: string;
  outputDir: string;
  executionsDir: string;
  definitionsDir: string;
  /** Optional. Required when `--from evaluation:` is used. */
  evaluationsDir?: string;
}

/** Structured subgraph plus ordered paths and explicit integrity holes. */
export interface ProvenanceTraverseResult {
  status: ProvenanceTraverseStatus;
  start: ProvenanceRef;
  direction: ProvenanceDirection;
  nodes: ProvenanceNode[];
  edges: ProvenanceEdge[];
  paths: ProvenancePath[];
  failures: ProvenanceFailure[];
  error?: string;
}

/** Derived inventory of a ChatGPT export. Contains no source message text. */
export interface ChatGptExportInventory {
  status: ChatGptInventoryStatus;
  sourceKind?: ChatGptExportKind;
  sourcePath: string;
  /** SHA-256 of the archive file, or of sorted conversation shards. */
  contentHash?: string;
  /** When this inventory ran — not when the underlying events occurred. */
  ingestedAt: string;
  /** Min/max event time from conversation and message timestamps. */
  eventTimeRange?: { start: string; end: string };
  conversationCount: number;
  nodeCount: number;
  messageNodeCount: number;
  roleCounts: Record<string, number>;
  contentTypes: string[];
  attachmentRefCount: number;
  attachmentsPresent: number;
  attachmentsMissing: number;
  conversationsWithBranches: number;
  shardCount: number;
  sidecarFiles: string[];
  privacySignals: string[];
  unsupported: ChatGptUnsupportedRecord[];
  conversations: ChatGptConversationInventory[];
  error?: string;
}

/** A single item in the personal work queue. */
export interface QueueItem {
  /** Stable id (content-hash of title, or sourced from a ref key). */
  id: string;
  /** One-line description of the work. */
  title: string;
  /** Current state in the queue. */
  state: QueueState;
  /** External references for dedup and eventual auto-close. */
  refs: QueueRef[];
  /** Priority signals attached to this item. */
  signals: QueueSignal[];
  /** ISO-8601 timestamp when the item was added. */
  addedAt: string;
  /** ISO-8601 timestamp when moved to done. */
  closedAt?: string;
  /** Activity id (from the Chronicle sidecar) that closed it. */
  closedBy?: string;
}

/** V1 allowlisted file or directory scope. Paths are locators, not identity. */
export interface ObserveScope {
  id: string;
  kind: 'file' | 'directory';
  path: string;
  stopped: boolean;
  forgotten: boolean;
}

/** Operator-controlled observe config. Lives beside the private vault. */
export interface ObserveConfig {
  version: 1;
  stopped: boolean;
  scopes: ObserveScope[];
}

/**
 * Honest observation receipt. `capturedAt` is observe time, not authored
 * event time. `contentHash` is artifact identity.
 */
export interface ObservationReceipt {
  observationId: string;
  scopeId: string;
  sourceKind: 'file';
  sourcePath: string;
  capturedAt: string;
  contentHash: string;
  bytes: number;
  clockClass: 'meta';
  duplicate: boolean;
}

export type ObserveStatus =
  | 'stored'
  | 'duplicate'
  | 'skipped-stopped'
  | 'skipped-forgotten'
  | 'missing-source';

export interface ObserveFileResult {
  status: ObserveStatus;
  receipt?: ObservationReceipt;
}

export interface ObserveRun {
  scopeId: string;
  results: ObserveFileResult[];
}

export type ObserveCommand =
  | {
      op: 'init';
      dataDir: string;
      scopeId: string;
      filePath: string;
    }
  | { op: 'observe'; dataDir: string; scopeId: string; capturedAt?: string }
  | { op: 'watch-once'; dataDir: string; capturedAt?: string }
  | { op: 'stop'; dataDir: string; scopeId?: string }
  | { op: 'resume'; dataDir: string; scopeId?: string }
  | { op: 'forget-scope'; dataDir: string; scopeId: string }
  | { op: 'status'; dataDir: string }
  | {
      op: 'resolve';
      dataDir: string;
      contentHash: string;
      outputPath: string;
    };

export interface ObserveVaultStatus {
  stopped: boolean;
  scopeCount: number;
  objectCount: number;
  receiptCount: number;
  scopes: ObserveScope[];
}

/**
 * Lexical conversation-body search over vaulted ChatGPT shards and
 * primary Cursor session transcripts. Scan-per-query. Not an index.
 * Not interpret-source.
 */
export type LexicalSearchStatus =
  | 'ok'
  | 'invalid'
  | 'not-found'
  | 'no-config';

/**
 * How source structure is treated. ChatGPT searches every mapping
 * node. Cursor JSONL searches indexable line/block text. Mixed scans
 * report both policies without inventing a vendor graph.
 */
export type LexicalSearchBranchPolicy =
  | 'all-mapping-nodes'
  | 'cursor-jsonl-lines'
  | 'mixed-sources';

/** Vendor author role filter. Other roles are not a V1 CLI surface. */
export type LexicalSearchRole = 'user' | 'assistant';

/**
 * `raw` is the locked baseline (literal substring). `normalized` is a
 * second inspectable mode, not a silent redefinition of `raw`.
 */
export type LexicalSearchMatchMode = 'raw' | 'normalized';

export interface LexicalSearchInput {
  dataDir: string;
  query: string;
  scopeId?: string;
  role?: LexicalSearchRole;
  matchMode?: LexicalSearchMatchMode;
  limit: number;
  snippetChars: number;
}

export interface LexicalSearchHit {
  scopeId: string;
  conversationId: string;
  nodeId: string;
  role?: string;
  eventTime?: string;
  contentHash: string;
  snippet: string;
  /** 1-based JSONL line. Present for Cursor transcript hits. */
  line?: number;
  /** Content-block index on that line. Present for Cursor hits. */
  block?: number;
}

export interface LexicalSearchResult {
  status: LexicalSearchStatus;
  query: string;
  matchMode: LexicalSearchMatchMode;
  normalizedQuery?: string;
  branchPolicy: LexicalSearchBranchPolicy;
  hitCount: number;
  hits: LexicalSearchHit[];
  shardsScanned: number;
  nodesScanned: number;
  scopesSkippedForgotten: number;
  elapsedMs: number;
  /** Cursor JSONL lines that failed to parse. ChatGPT scans report 0. */
  malformedLineCount: number;
  /** True when a Cursor transcript ended with an incomplete JSON line. */
  partialFinalLine: boolean;
  /** False when Cursor JSONL coverage has a malformed or partial hole. */
  scanComplete: boolean;
  error?: string;
}

/**
 * Bounded disposable evidence packet. Access artifact, not a person
 * model or concept registry. Schema is a DTO version, not a durable
 * domain noun.
 */
export const CONTEXT_PACKET_SCHEMA_VERSION = 'context-packet/1';
export const CONTEXT_PACKET_POLICY_ID = 'lexical-context-packet';
export const CONTEXT_PACKET_POLICY_VERSION = '1';

export type ContextPacketStatus =
  | 'ok'
  | 'partial'
  | 'withheld'
  | 'invalid'
  | 'no-config'
  | 'not-found'
  | 'stale-scope';

export type ContextPacketMatchMode = LexicalSearchMatchMode;

export type ContextPacketSelectionReason =
  | 'literal-match'
  | 'normalized-match'
  | 'structural-neighbor';

export type ContextPacketBranch = 'current-path' | 'off-path' | 'unknown';

export type ContextPacketExcerptKind = 'raw' | 'transformed';

export type ContextPacketEventTimeStatus = 'dated' | 'unknown' | 'invalid';

export interface ContextPacketBudgets {
  maxEvidenceItems: number;
  maxExcerptChars: number;
  maxPacketBytes: number;
  maxScanBytes: number;
  maxShards: number;
  maxElapsedMs: number;
  maxReceipts: number;
  maxCandidates: number;
}

// Read-only subset of the Codex v1 boundary. No capture operation is expressible.
export interface RecallCoordinate {
  sequence: number;
  line: number;
  block: number;
  contentHash: string;
}

export type RecallRead = {
  version: 1;
  dataDir: string;
  scopeId: string;
} & (
  | {
      op: 'scan';
      terms: string[];
      limit: number;
      expectedBytes: number;
      receiptIds: string[];
    }
  | { op: 'resolve'; ref: RecallCoordinate }
);

export interface RecallHit extends RecallCoordinate {
  observationId: string;
  scopeId: string;
  sessionId: string;
  role: 'user' | 'assistant';
  text: string;
  eventTime: string | null;
  eventTimeStatus: ContextPacketEventTimeStatus;
}

export interface RecallReply {
  version: 1;
  status: string;
  hits?: RecallHit[];
  scanComplete?: boolean;
  truncated?: boolean;
  malformedLines?: number;
}

/** Ephemeral exchange between a local recall consumer and Chronicle. */
export const RECALL_VERSION = 'recall/1';

export interface RecallRequest {
  schemaVersion: typeof RECALL_VERSION;
  dataDir: string;
  scopes: string[];
  budgets?: Partial<ContextPacketBudgets>;
  query?: string;
  selectors?: string[];
  seen?: string[];
  markers?: RecallMarker[];
  neighbors?: boolean;
  ref?: ContextPacketVaultNodeRef;
  offset?: number;
}

/** A literal heading in the message, never a ruling on its meaning. */
export const RECALL_MARKERS = [
  'correction',
  'decision',
  'open question',
  'question',
  'suggestion',
  'proposal',
  'hypothesis',
] as const;
export type RecallMarker = (typeof RECALL_MARKERS)[number];

export interface RecallEvidence {
  eventId: string;
  source: 'chatgpt' | 'cursor' | 'codex';
  ref: ContextPacketVaultNodeRef;
  role: string;
  eventTime: string | null;
  eventTimeStatus: ContextPacketEventTimeStatus;
  capturedAt: string;
  branch: ContextPacketBranch;
  marker: RecallMarker | null;
  reason: 'selector' | 'terms' | 'neighbor' | 'reopen';
  matchedIndexes: number[];
  relatedTo?: string;
  excerpt: string;
  start: number;
  end: number;
  hasMore: boolean;
  excerptTruncated: boolean;
}

export interface RecallResult {
  schemaVersion: typeof RECALL_VERSION;
  status: ContextPacketStatus;
  evidence: RecallEvidence[];
  limitations: string[];
  terms?: string[];
  coverage?: {
    scannedBytes: number;
    scannedObjects: number;
    scannedNodes: number;
    scanComplete: boolean;
    candidateCount: number;
    seenCount: number;
    omittedCount: number;
  };
}

/**
 * Caller request for one packet. `dataDir` and `scopes` are required;
 * this surface does not inherit the live default data-dir.
 */
export interface ContextPacketInput {
  dataDir: string;
  scopes: string[];
  selectors: string[];
  utterance?: string;
  matchMode?: ContextPacketMatchMode;
  conversationIds?: string[];
  beforeEventTime?: string;
  budgets?: Partial<ContextPacketBudgets>;
  now?: string;
  isCancelled?: () => boolean;
}

export interface ContextPacketOccurrenceRef {
  scopeId: string;
  observationId: string;
  contentHash: string;
}

export interface ContextPacketVaultNodeRef extends ContextPacketOccurrenceRef {
  kind: 'vault-node';
  conversationId: string;
  nodeId: string;
}

export interface ContextPacketEvidenceItem {
  handle: string;
  ref: ContextPacketVaultNodeRef;
  alternateOccurrences: ContextPacketOccurrenceRef[];
  role: string;
  eventTime: string | null;
  eventTimeStatus: ContextPacketEventTimeStatus;
  capturedAt: string;
  branch: ContextPacketBranch;
  excerpt: string;
  excerptKind: ContextPacketExcerptKind;
  excerptTruncated: boolean;
  partIndex?: number;
  rawStart?: number;
  rawEnd?: number;
  reasons: ContextPacketSelectionReason[];
  selectorIndexes: number[];
}

export interface ContextPacketCoverage {
  discoveredReceipts: number;
  invalidReceipts: number;
  receiptEnumerationComplete: boolean;
  eligibleOccurrences: number;
  discoveredShards: number;
  verifiedShards: number;
  scannedShards: number;
  failedShards: number;
  scannedBytes: number;
  scannedNodes: number;
  candidateCount: number;
  selectedCount: number;
  omittedCount: number;
  unsupportedContentCount: number;
  undatedCount: number;
  scanComplete: boolean;
  selectionComplete: boolean;
  earlyExitReasons: string[];
}

export interface ContextPacketLimitation {
  code: string;
  message: string;
}

export interface ContextPacketUnresolved {
  code: string;
  message: string;
}

export interface ContextPacketFailure {
  class: string;
  code: string;
}

export interface ContextPacketAudit {
  complete: boolean;
  policyId: string;
  policyVersion: string;
  selectorCount: number;
  matchMode: ContextPacketMatchMode;
  scopeCount: number;
  stageCounts: Record<string, number>;
  omissionCounts: Record<string, number>;
  selectedReasons: Record<string, number>;
}

export interface ContextPacket {
  schemaVersion: string;
  policy: { id: string; version: string };
  status: ContextPacketStatus;
  generatedAt: string;
  sourceTimeSemantics: 'vendor-create-time' | 'absent' | 'mixed';
  identityResolution: 'not-performed';
  conceptOrigin: 'not-established';
  scopes: string[];
  matchMode: ContextPacketMatchMode;
  selectors: string[];
  normalizedSelectors?: string[];
  utterance?: string;
  evidence: ContextPacketEvidenceItem[];
  coverage: ContextPacketCoverage;
  limitations: ContextPacketLimitation[];
  unresolved: ContextPacketUnresolved[];
  failures: ContextPacketFailure[];
  audit: ContextPacketAudit;
  error?: string;
}

/**
 * Reopen one previously returned Cursor search hit from vaulted
 * bytes. Coordinates match `LexicalSearchHit` fields. Not a search
 * and not a raw vault dump.
 */
export type SearchCiteStatus =
  | 'ok'
  | 'invalid'
  | 'not-found'
  | 'no-config'
  | 'withheld'
  | 'integrity'
  | 'stale-scope';

export interface SearchCiteInput {
  dataDir: string;
  scopeId: string;
  /** Cursor session id. Same value as search hit `conversationId`. */
  conversationId: string;
  contentHash: string;
  line: number;
  block: number;
  /** When true, attach previous/next indexable blocks in the same object. */
  neighbors?: boolean;
}

export interface SearchCiteNeighbor {
  line: number;
  block: number;
  nodeId: string;
  role: 'user' | 'assistant';
  text: string;
}

export interface SearchCiteResult {
  status: SearchCiteStatus;
  error?: string;
  scopeId?: string;
  conversationId?: string;
  contentHash?: string;
  line?: number;
  block?: number;
  nodeId?: string;
  role?: 'user' | 'assistant';
  /** Indexable conversational text after wrapper filtering. */
  text?: string;
  neighbors?: {
    previous?: SearchCiteNeighbor;
    next?: SearchCiteNeighbor;
  };
  /** Cursor JSONL lines that failed to parse. Present on success. */
  malformedLineCount?: number;
  /** True when the vaulted transcript ended with an incomplete JSON line. */
  partialFinalLine?: boolean;
  /** False when Cursor JSONL coverage has a malformed or partial hole. */
  scanComplete?: boolean;
}

/**
 * Portable local backup of explicitly selected vault evidence.
 * Original object bytes plus observation receipts. Not Activity.
 */
export type EvidenceBackupStatus =
  | 'ok'
  | 'invalid'
  | 'not-found'
  | 'no-config'
  | 'withheld'
  | 'integrity'
  | 'conflict';

export interface EvidenceBackupFailure {
  status: Exclude<EvidenceBackupStatus, 'ok'>;
  error: string;
  hint: string;
}

export interface EvidenceBackupInput {
  dataDir: string;
  outputDir: string;
  scopeIds: string[];
  contentHashes?: string[];
  createdAt?: string;
}

export interface EvidenceBackupSuccess {
  status: 'ok';
  scopeCount: number;
  objectCount: number;
  receiptCount: number;
  bytes: number;
}

export type EvidenceBackupResult =
  | EvidenceBackupSuccess
  | EvidenceBackupFailure;

export interface EvidenceRestoreInput {
  backupDir: string;
  dataDir: string;
}

export interface EvidenceRestoreSuccess {
  status: 'ok';
  objectCount: number;
  receiptCount: number;
  objectsWritten: number;
  objectsAlreadyPresent: number;
  receiptsWritten: number;
  receiptsAlreadyPresent: number;
}

export type EvidenceRestoreResult =
  | EvidenceRestoreSuccess
  | EvidenceBackupFailure;

export interface EvidenceRecoverInput {
  dataDir: string;
  scopeId: string;
  contentHash: string;
  outputPath: string;
}

export interface EvidenceRecoverSuccess {
  status: 'ok';
  contentHash: string;
  bytes: number;
  observationCount: number;
}

export type EvidenceRecoverResult =
  | EvidenceRecoverSuccess
  | EvidenceBackupFailure;

export type EvidenceBackupCommand =
  | ({ op: 'backup' } & EvidenceBackupInput)
  | ({ op: 'restore' } & EvidenceRestoreInput)
  | ({ op: 'recover' } & EvidenceRecoverInput);

export type EvidenceBackupCommandResult =
  | EvidenceBackupResult
  | EvidenceRestoreResult
  | EvidenceRecoverResult;

/** Portable backup scope row. Live source paths are omitted. */
export interface PortableEvidenceScope {
  id: string;
  kind: 'file' | 'directory';
  stopped: boolean;
  forgotten: boolean;
}

export interface PortableEvidenceObjectRef {
  contentHash: string;
  bytes: number;
}

export interface PortableEvidenceReceiptRef {
  observationId: string;
  scopeId: string;
  contentHash: string;
  bytes: number;
  sha256: string;
}

/**
 * Backup bundle manifest. Counts and hashes only. Receipt bodies
 * stay in `receipts/`; object bytes stay in `objects/sha256/`.
 */
export interface PortableEvidenceManifest {
  version: 1;
  kind: 'chronicle-portable-evidence-backup';
  createdAt: string;
  selection: {
    scopeIds: string[];
    contentHashes: string[] | null;
  };
  scopes: PortableEvidenceScope[];
  objects: PortableEvidenceObjectRef[];
  receipts: PortableEvidenceReceiptRef[];
}

/** One explicitly allowlisted primary rollout per file scope. */
export type CodexRequestV1 = {
  version: 1;
  dataDir: string;
  scopeId: string;
} & (
  | { op: 'capture' }
  | {
      op: 'scan';
      terms: string[];
      limit: number;
      expectedBytes: number;
      receiptIds: string[];
    }
  | { op: 'search'; query: string; limit?: number; after?: CodexCoordinateV1 }
  | { op: 'resolve'; ref: CodexCoordinateV1 }
);

/** Sequence orders observations, line is one-based within its source generation. */
export interface CodexCoordinateV1 {
  sequence: number;
  contentHash: string;
  line: number;
  block: number;
}

/** Additive receipt extension. Hashes address raw bytes including delimiters. */
export interface CodexReceiptV1 extends ObservationReceipt {
  codex: {
    version: 1;
    sessionId: string;
    sequence: number;
    generation: number;
    offset: number;
    prefixHash: string;
    previous: string | null;
  };
}

export interface CodexMessageV1 extends CodexCoordinateV1 {
  personalOrigin?: {
    workspace: string | null;
    turnId: string | null;
    itemId: string | null;
  };
  scopeId: string;
  sessionId: string;
  generation: number;
  observationId: string;
  capturedAt: string;
  byteStart: number;
  byteEnd: number;
  lineHash: string;
  role: 'user' | 'assistant';
  source: 'user_message' | 'agent_message' | 'UserMessage' | 'AgentMessage';
  eventTime: string | null;
  eventTimeStatus: 'dated' | 'unknown' | 'invalid';
  text: string;
}

export type CodexResultV1 = { version: 1 } & (
  | { status: 'invalid' | 'withheld' | 'unavailable' | 'stopped' | 'not-found' | 'unstable' }
  | {
      status: 'stored' | 'unchanged';
      bytesAdded: number;
      partialFinalLine: boolean;
      recovered: boolean;
    }
  | {
      status: 'ok';
      hits: CodexMessageV1[];
      malformedLines: number;
      compactions: number;
      truncated: boolean;
      scanComplete: boolean;
    }
);

/** Clock-only observations. Missing source times are never derived from capture. */
export interface TemporalRequest {
  schemaVersion: 'temporal/1';
  now: string;
  timeZone: string;
  previousPrompt?: string | null;
  previousResponse?: string | null;
}
export type TemporalGap =
  | { status: 'unknown' | 'invalid' }
  | { status: 'dated' | 'future'; instant: string; elapsedMs: number; calendarDays: number };
export interface TemporalFrame {
  schemaVersion: 'temporal/1';
  status: 'ok';
  now: string;
  timeZone: string;
  localDate: string;
  localTime: string;
  weekday: string;
  offset: string;
  previousPrompt: TemporalGap;
  previousResponse: TemporalGap;
}

// Turn origin. An enrollment comes from the trusted host, never from a message.
export type OriginField =
  | 'creator'
  | 'submittedBy'
  | 'device'
  | 'inputMethod'
  | 'interface'
  | 'host'
  | 'assistant'
  | 'room'
  | 'session'
  | 'account'
  | 'eventTime'
  | 'relayTime'
  | 'receivedAt'
  | 'readAt'
  | 'capture'
  | 'audience'
  | 'retention'
  | 'publication';
export interface OriginClaim {
  field: OriginField;
  value: string;
  evidence: string;
}
export interface OriginSpan {
  start: number;
  end: number;
  source: string;
  author?: string;
  transform:
    | 'quote'
    | 'suggestion'
    | 'edit'
    | 'transcript'
    | 'summary'
    | 'relay'
    | 'correction'
    | 'paraphrase'
    | 'interpretation'
    | 'inspiration';
}
export interface OriginTurn {
  id: string;
  textHash: string;
  room: string;
  session: string;
  account: string;
  enrollment: string;
  eventTime: string;
  claims: OriginClaim[];
  spans: OriginSpan[];
  hops: { via: string; at: string }[];
}
export interface OriginEnrollment {
  active: boolean;
  account: string;
  room: string;
  session: string;
  enrollment: string;
  device: string;
  publicKey: string;
}
export interface OriginReceipt {
  turn: OriginTurn;
  signature: string;
  receivedAt: string;
}

/** Private projection. A submitted role is not a verified identity. */
export type ArchiveTurn = {
  readonly id: string;
  readonly text: string;
  readonly role: 'user' | 'assistant';
  readonly at: string | null;
};

export type QuoteSourceHit = {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly start: number;
  readonly end: number;
};

export type PersonalReport = { scopeId: string; status: string; complete: boolean };
export type PersonalEvidence = CodexMessageV1 & {
  id: string;
  account: null;
  device: null;
  draftedBy: null;
  inputMethod: null;
  readAt: null;
  submittedBy: null;
};
export type PersonalResult = {
  status: 'invalid' | 'withheld' | 'partial' | 'ok';
  reports?: PersonalReport[];
  hits?: PersonalEvidence[];
  priorMatches?: QuoteSourceHit[];
  preview?: { text: string };
};
